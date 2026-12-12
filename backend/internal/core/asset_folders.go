package core

import (
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// metadataVersionPattern accepts every stored library metadata basis, including
// rows migrated before P1-T007 whose token is 'migrated'.
var metadataVersionPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// P2-T039: Project-scoped, flat Asset folders and the all-or-nothing move.
//
// A folder is library metadata only. It is not an ACL, not Collection
// membership and not publication navigation, so the same Project-scope read
// (any member, archived included) and write (edit action, unarchived) rules as
// the rest of the Asset library apply. Moving an Asset changes the nullable
// folder reference and rotates the library metadata basis; the identity, the
// immutable versions, object keys, previews, AltText, references and pinned
// Publication versions are untouched. The database additionally guarantees,
// through the composite foreign key, that an Asset can only reference a folder
// of its own Project and that a non-empty folder cannot be deleted under a
// concurrent upload or move.

const maxAssetFolderName = 120

const selectAssetFolder = `SELECT f.id,f.project_id,f.name,f.metadata_version,f.created_at,f.updated_at FROM asset_folders f`

type assetFolderRow struct {
	id, project, name, version string
	created, updated           time.Time
}

func scanAssetFolder(row pgx.Row) (assetFolderRow, error) {
	var f assetFolderRow
	err := row.Scan(&f.id, &f.project, &f.name, &f.version, &f.created, &f.updated)
	return f, err
}

func assetFolderOf(f assetFolderRow) coreapi.AssetFolder {
	return coreapi.AssetFolder{
		AssetFolderId: f.id, ProjectId: f.project, Name: f.name,
		CreatedAt: f.created.UTC(), UpdatedAt: f.updated.UTC(),
	}
}

func assetFolderETag(f assetFolderRow) string {
	return `"` + digest(f.version+f.id+f.name) + `"`
}

// assetFolderProject resolves the owning Project by identity only, mirroring
// assetProject: a client cannot steer a folder lookup into another Project.
func (s *projectSession) assetFolderProject(id string) (string, *projectResponse, error) {
	if !idPattern.MatchString(id) {
		return "", invalid("/folderId"), nil
	}
	var project string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM asset_folders WHERE id=$1", id).Scan(&project)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return "", nil, err
	}
	return project, nil, nil
}

// loadAssetFolder reads one folder of the resolved Project. The write lock
// serializes rename and delete against a concurrent move into the same folder.
func (s *projectSession) loadAssetFolder(project, id string, write bool) (assetFolderRow, *projectResponse, error) {
	lock := " FOR SHARE OF f"
	if write {
		lock = " FOR UPDATE OF f"
	}
	f, err := scanAssetFolder(s.tx.QueryRow(s.ctx, selectAssetFolder+" WHERE f.id=$1 AND f.project_id=$2"+lock, id, project))
	if errors.Is(err, pgx.ErrNoRows) {
		return f, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return f, nil, err
	}
	return f, nil, nil
}

// folderName is the single normalization point: surrounding Unicode whitespace
// is trimmed, the stored value must be non-empty, at most 120 characters and
// free of NUL. Uniqueness itself is the database's lower(name) per Project.
func folderName(raw json.RawMessage) (string, *projectResponse) {
	var name string
	if string(raw) == "null" || json.Unmarshal(raw, &name) != nil {
		return "", invalid("/name")
	}
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > maxAssetFolderName || strings.ContainsRune(name, 0) {
		return "", invalid("/name")
	}
	return name, nil
}

func folderBody(body map[string]json.RawMessage) (string, *projectResponse) {
	if len(body) != 1 {
		return "", invalid("")
	}
	raw, ok := body["name"]
	if !ok {
		return "", invalid("")
	}
	return folderName(raw)
}

// folderConflict maps the per-Project name uniqueness index onto the contract's
// 409. Any other unique violation stays an internal error.
func folderConflict(err error) *projectResponse {
	var pgerr *pgconn.PgError
	if errors.As(err, &pgerr) && pgerr.Code == "23505" && pgerr.ConstraintName == "asset_folders_name_unique" {
		return problem("ASSET_FOLDER_NAME_CONFLICT")
	}
	return nil
}

func (s *projectSession) listAssetFolders(project string) (*projectResponse, error) {
	if _, _, reject, err := s.loadProject(project, false); reject != nil || err != nil {
		return reject, err
	}
	rows, err := s.tx.Query(s.ctx, `SELECT f.id,f.name,count(a.id) FROM asset_folders f
 LEFT JOIN assets a ON a.project_id=f.project_id AND a.folder_id=f.id
 WHERE f.project_id=$1
 GROUP BY f.id,f.name ORDER BY lower(f.name) COLLATE "C", f.id`, project)
	if err != nil {
		return nil, err
	}
	page := coreapi.AssetFolderList{Items: []coreapi.AssetFolderSummary{}}
	for rows.Next() {
		var item coreapi.AssetFolderSummary
		if err = rows.Scan(&item.AssetFolderId, &item.Name, &item.AssetCount); err != nil {
			rows.Close()
			return nil, err
		}
		page.Items = append(page.Items, item)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	// The "未分组" count uses the same authorized Project scope as queryAssets.
	if err = s.tx.QueryRow(s.ctx, "SELECT count(*) FROM assets WHERE project_id=$1 AND folder_id IS NULL", project).Scan(&page.UngroupedAssetCount); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: page}, nil
}

// getAssetFolder reads one folder of a visible Project and returns the ETag
// renameAssetFolder requires. It carries no Asset list: the page stays in
// queryAssets, so the read is one row.
func (s *projectSession) getAssetFolder(id string) (*projectResponse, error) {
	project, reject, err := s.assetFolderProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	if _, _, reject, err = s.loadProject(project, false); reject != nil || err != nil {
		return reject, err
	}
	folder, reject, err := s.loadAssetFolder(project, id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	return &projectResponse{status: 200, body: assetFolderOf(folder), etag: assetFolderETag(folder)}, nil
}

func (s *projectSession) createAssetFolder(project string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = assetEdit(p); reject != nil {
		return reject, nil
	}
	name, reject := folderBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	idempotency, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	var storedFingerprint, folderID, storedETag string
	var storedBody []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,folder_id,response_body,response_etag FROM asset_folder_create_requests
 WHERE principal_id=$1 AND project_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, idempotency, project).Scan(&storedFingerprint, &folderID, &storedBody, &storedETag)
	if err == nil {
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		// An exact replay returns the original creation; a folder deleted since
		// then is masked like any other absent folder rather than recreated.
		if _, reject, e := s.loadAssetFolder(project, folderID, false); reject != nil || e != nil {
			return reject, e
		}
		var original coreapi.AssetFolder
		if err = json.Unmarshal(storedBody, &original); err != nil {
			return nil, err
		}
		return &projectResponse{status: 201, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM asset_folder_create_requests WHERE principal_id=$1 AND project_id=$3 AND request_key=$2", s.principal, idempotency, project); err != nil {
		return nil, err
	}
	id := newEntityID("af")
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO asset_folders(id,project_id,name,metadata_version) VALUES($1,$2,$3,$4)`, id, project, name, version); err != nil {
		if reject = folderConflict(err); reject != nil {
			return reject, nil
		}
		return nil, err
	}
	created, reject, err := s.loadAssetFolder(project, id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	response := &projectResponse{status: 201, body: assetFolderOf(created), etag: assetFolderETag(created)}
	b, err := json.Marshal(response.body)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO asset_folder_create_requests(principal_id,project_id,request_key,fingerprint,folder_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, project, idempotency, fingerprint, id, b, response.etag)
	return response, err
}

func (s *projectSession) renameAssetFolder(id string) (*projectResponse, error) {
	project, reject, err := s.assetFolderProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	current, reject, err := s.loadAssetFolder(project, id, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = assetEdit(p); reject != nil {
		return reject, nil
	}
	name, reject := folderBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	if conditions[0] != assetFolderETag(current) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE asset_folders SET name=$2,metadata_version=$3,updated_at=clock_timestamp() WHERE id=$1`, id, name, randomSecretToken()); err != nil {
		if reject = folderConflict(err); reject != nil {
			return reject, nil
		}
		return nil, err
	}
	renamed, reject, err := s.loadAssetFolder(project, id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	return &projectResponse{status: 200, body: assetFolderOf(renamed), etag: assetFolderETag(renamed)}, nil
}

func (s *projectSession) deleteAssetFolder(id string) (*projectResponse, error) {
	project, reject, err := s.assetFolderProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if _, reject, err = s.loadAssetFolder(project, id, true); reject != nil || err != nil {
		return reject, err
	}
	if reject = assetEdit(p); reject != nil {
		return reject, nil
	}
	var count int
	if err = s.tx.QueryRow(s.ctx, "SELECT count(*) FROM assets WHERE project_id=$1 AND folder_id=$2", project, id).Scan(&count); err != nil {
		return nil, err
	}
	if count > 0 {
		return problem("ASSET_FOLDER_NOT_EMPTY"), nil
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM asset_folders WHERE id=$1 AND project_id=$2", id, project); err != nil {
		// A concurrent move or upload may win the race after the count above;
		// the composite foreign key then refuses to orphan the Asset.
		var pgerr *pgconn.PgError
		if errors.As(err, &pgerr) && pgerr.Code == "23503" {
			return problem("ASSET_FOLDER_NOT_EMPTY"), nil
		}
		return nil, err
	}
	return &projectResponse{status: 204}, nil
}

// assetFolderTarget resolves the requested move destination. A folder of
// another Project and an absent folder share the masked 404.
func (s *projectSession) assetFolderTarget(project string, raw json.RawMessage) (any, *projectResponse, error) {
	switch string(raw) {
	case "null":
		return nil, nil, nil
	case "":
		return nil, invalid(""), nil
	}
	var id string
	if json.Unmarshal(raw, &id) != nil || !idPattern.MatchString(id) {
		return nil, invalid("/folderId"), nil
	}
	var found string
	err := s.tx.QueryRow(s.ctx, "SELECT id FROM asset_folders WHERE id=$1 AND project_id=$2 FOR SHARE", id, project).Scan(&found)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, nil, err
	}
	return found, nil, nil
}

// moveAssets reads the exact requested identities, verifies every supplied
// library metadata basis, and then rewrites the folder reference of every named
// Asset in one transaction. Nothing is written when any item is absent,
// cross-Project or concurrently modified.
func (s *projectSession) moveAssets(project string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = assetEdit(p); reject != nil {
		return reject, nil
	}
	body := s.wire.body
	if len(body) != 2 {
		return invalid(""), nil
	}
	rawFolder, ok := body["folderId"]
	if !ok {
		return invalid(""), nil
	}
	rawItems, ok := body["items"]
	if !ok {
		return invalid(""), nil
	}
	var items []coreapi.AssetLocation
	if json.Unmarshal(rawItems, &items) != nil || len(items) == 0 || len(items) > 100 {
		return invalid("/items"), nil
	}
	ids := make([]string, 0, len(items))
	seen := make(map[string]bool, len(items))
	for _, item := range items {
		if !idPattern.MatchString(string(item.AssetId)) || !metadataVersionPattern.MatchString(item.MetadataVersion) {
			return invalid("/items"), nil
		}
		if seen[item.AssetId] {
			return invalid("/items"), nil
		}
		seen[item.AssetId] = true
		ids = append(ids, item.AssetId)
	}
	idempotency, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(body)
	var storedFingerprint string
	var storedBody []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body FROM asset_move_requests
 WHERE principal_id=$1 AND project_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, idempotency, project).Scan(&storedFingerprint, &storedBody)
	if err == nil {
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.MoveAssetsResult
		if err = json.Unmarshal(storedBody, &original); err != nil {
			return nil, err
		}
		return &projectResponse{status: 200, body: original}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM asset_move_requests WHERE principal_id=$1 AND project_id=$3 AND request_key=$2", s.principal, idempotency, project); err != nil {
		return nil, err
	}
	target, reject, err := s.assetFolderTarget(project, rawFolder)
	if reject != nil || err != nil {
		return reject, err
	}
	// Lock the identities in one deterministic order so concurrent moves cannot
	// deadlock and a concurrent replacement is visible before the basis check.
	rows, err := s.tx.Query(s.ctx, `SELECT id,metadata_version FROM assets
 WHERE project_id=$1 AND id = ANY($2) ORDER BY id FOR UPDATE`, project, ids)
	if err != nil {
		return nil, err
	}
	basis := make(map[string]string, len(items))
	for rows.Next() {
		var id, version string
		if err = rows.Scan(&id, &version); err != nil {
			rows.Close()
			return nil, err
		}
		basis[id] = version
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	var conflicts []map[string]string
	for i, item := range items {
		version, present := basis[item.AssetId]
		if !present {
			// Absent, retired or cross-Project identities are one masked 404.
			return problem("NOT_FOUND"), nil
		}
		if version != item.MetadataVersion {
			conflicts = append(conflicts, map[string]string{"pointer": "/items/" + strconv.Itoa(i), "code": "asset_metadata_changed"})
		}
	}
	if len(conflicts) > 0 {
		reject := problem("RESOURCE_CONFLICT")
		reject.body.(map[string]any)["errors"] = conflicts
		return reject, nil
	}
	for _, item := range items {
		if _, err = s.tx.Exec(s.ctx, `UPDATE assets SET folder_id=$2,metadata_version=$3 WHERE id=$1`, item.AssetId, target, randomSecretToken()); err != nil {
			return nil, err
		}
	}
	result := coreapi.MoveAssetsResult{
		MovedCount: len(items), FolderId: nullable.NewNullNullable[coreapi.Id](), AssetIds: make([]coreapi.Id, 0, len(items)),
	}
	if target != nil {
		result.FolderId = nullable.NewNullableWithValue(target.(string))
	}
	for _, item := range items {
		result.AssetIds = append(result.AssetIds, item.AssetId)
	}
	b, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO asset_move_requests(principal_id,project_id,request_key,fingerprint,response_body) VALUES($1,$2,$3,$4,$5)`, s.principal, project, idempotency, fingerprint, b); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: result}, nil
}

// folderFilter resolves the query-scope filters and verifies that a named
// folder belongs to this Project before any row is read.
func (s *projectSession) folderFilter(project string, q url.Values) (string, bool, *projectResponse, error) {
	folder := ""
	if q.Has("folderId") {
		folder = q.Get("folderId")
		if !idPattern.MatchString(folder) {
			return "", false, invalid("/folderId"), nil
		}
		var found string
		err := s.tx.QueryRow(s.ctx, "SELECT id FROM asset_folders WHERE id=$1 AND project_id=$2 FOR SHARE", folder, project).Scan(&found)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, problem("NOT_FOUND"), nil
		}
		if err != nil {
			return "", false, nil, err
		}
	}
	ungrouped := false
	if q.Has("scope") {
		if q.Has("folderId") {
			return "", false, invalid("/scope"), nil
		}
		switch q.Get("scope") {
		case "all":
		case "ungrouped":
			ungrouped = true
		default:
			return "", false, invalid("/scope"), nil
		}
	}
	return folder, ungrouped, nil, nil
}
