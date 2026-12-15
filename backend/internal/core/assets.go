package core

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// P1-T007: Project-owned Assets with append-only immutable versions. The
// Asset identity carries library metadata (name, default AltText) and belongs
// to exactly one Project for life; every stored version keeps its own object
// key, media type, size and digest so a Publication that pinned (assetId,
// version) keeps resolving the same bytes after any replacement (ADR-001/003/
// 017). PostgreSQL is the only metadata source; bytes live in S3-compatible
// storage. Writes follow the Project-scope edit action of ADR-010 and the
// Project archive freeze; reads are open to every Project member.
//
// Failure recovery: the object is written before the metadata insert and the
// durable replay record commit together; a storage failure returns 503 with
// no metadata, and a database failure after the write deletes the new object
// through the session cleanup. No pseudo-success metadata ever becomes
// visible, and an unconsumed Idempotency-Key may be retried.

// ObjectStore is the storage capability the Core needs (ADR-002 module
// boundary); *storage.Client satisfies it against any S3-compatible service.
// Implementations may additionally satisfy ObjectStreamStore/ObjectStatStore
// so large immutable artifacts are streamed instead of buffered.
type ObjectStore interface {
	Key(relative string) string
	Put(ctx context.Context, key string, body []byte, mediaType string) error
	Get(ctx context.Context, key string) ([]byte, error)
	Delete(ctx context.Context, key string) error
}

// ObjectStreamStore is the optional streaming surface used by large artifact
// builders. GetStream fails with ErrBodyTooLarge when limit > 0 and the object
// exceeds it; PutStream signs the caller's precomputed SHA-256 so written
// bytes are never read back and hashed in memory.
type ObjectStreamStore interface {
	GetStream(ctx context.Context, key string, limit int64) (io.ReadCloser, error)
	PutStream(ctx context.Context, key string, body io.Reader, size int64, sha256Hex, mediaType string) error
}

// ObjectStatStore is the optional HEAD surface used to verify a just-written
// artifact by length without downloading it again.
type ObjectStatStore interface {
	StatMeta(ctx context.Context, key string) (string, int64, error)
}

// ObjectRangeStore is the optional HTTP Range read surface used for random-access
// ZIP Central Directory inspection and single-entry extraction without downloading
// the entire archive.
type ObjectRangeStore interface {
	GetRange(ctx context.Context, key string, offset, length int64) (io.ReadCloser, error)
}

// ObjectMultipartStore is the optional multipart upload surface used when
// streaming large or unknown-length payloads into object storage.
type ObjectMultipartStore interface {
	PutMultipart(ctx context.Context, key string, body io.Reader, mediaType string) (int64, string, error)
}

const maxAssetBytes = 8 << 20

var mediaTypePattern = regexp.MustCompile(`^[a-z0-9.+-]+/[a-z0-9.+-]+$`)
var base64Pattern = regexp.MustCompile(`^[A-Za-z0-9+/]+={0,2}$`)

type assetRow struct {
	id, project, name, altText, version string
	current                             int
}

const selectAsset = `SELECT a.id,a.project_id,a.name,a.default_alt_text,a.metadata_version,
 (SELECT max(v.version) FROM asset_versions v WHERE v.asset_id=a.id) FROM assets a`

func scanAsset(row pgx.Row) (assetRow, error) {
	var r assetRow
	var current *int
	err := row.Scan(&r.id, &r.project, &r.name, &r.altText, &r.version, &current)
	if err != nil {
		return r, err
	}
	// Creation commits identity and version 1 together; a version-less row
	// can only come from outside the API and is an integrity error, not data.
	if current == nil {
		return r, errors.New("asset " + r.id + " has no stored version")
	}
	r.current = *current
	return r, nil
}

func assetOf(r assetRow, organization, principal, role string) coreapi.Asset {
	return coreapi.Asset{
		AssetId: r.id, ProjectId: r.project, Name: r.name, DefaultAltText: r.altText, CurrentVersion: r.current,
		Authorization: coreapi.AuthorizationContext{
			PrincipalId: principal, OrganizationId: organization, ProjectId: r.project,
			SpaceId: nullable.NewNullNullable[string](),
			Role:    coreapi.AuthorizationContextRole(role),
		},
	}
}

func assetETag(a coreapi.Asset, version string) string {
	return `"` + etagFromJSON(version, a) + `"`
}

const selectAssetVersion = `SELECT asset_id,version,media_type,byte_size,sha256,created_at,object_key FROM asset_versions`

func scanAssetVersion(row pgx.Row) (coreapi.AssetVersion, string, error) {
	var v coreapi.AssetVersion
	var key string
	err := row.Scan(&v.AssetId, &v.Version, &v.MediaType, &v.ByteSize, &v.Sha256, &v.CreatedAt, &key)
	return v, key, err
}

// assetProject resolves the owning Project by identity only; clients cannot
// steer an Asset into another Project's scope.
func (s *projectSession) assetProject(id string) (string, *projectResponse, error) {
	if !idPattern.MatchString(id) {
		return "", invalid("/assetId"), nil
	}
	var project string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM assets WHERE id=$1", id).Scan(&project)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return "", nil, err
	}
	return project, nil, nil
}

// loadAsset resolves one Asset after loadProject supplied admission and the
// masked-404 boundary. Write locks the identity row, which also serializes
// version allocation among concurrent replacements.
func (s *projectSession) loadAsset(id string, write bool) (assetRow, *projectResponse, error) {
	var zero assetRow
	if !idPattern.MatchString(id) {
		return zero, invalid("/assetId"), nil
	}
	if write {
		var r assetRow
		err := s.tx.QueryRow(s.ctx, `SELECT a.id,a.project_id,a.name,a.default_alt_text,a.metadata_version FROM assets a WHERE a.id=$1 FOR UPDATE OF a`, id).
			Scan(&r.id, &r.project, &r.name, &r.altText, &r.version)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, problem("NOT_FOUND"), nil
		}
		if err != nil {
			return zero, nil, err
		}
		// Read max(version) in a fresh statement AFTER acquiring FOR UPDATE OF a so
		// concurrent replacements wait for the lock and then observe committed versions.
		var current *int
		if err := s.tx.QueryRow(s.ctx, `SELECT max(version) FROM asset_versions WHERE asset_id=$1`, id).Scan(&current); err != nil {
			return zero, nil, err
		}
		if current == nil {
			return zero, nil, errors.New("asset " + r.id + " has no stored version")
		}
		r.current = *current
		return r, nil, nil
	}
	r, err := scanAsset(s.tx.QueryRow(s.ctx, selectAsset+" WHERE a.id=$1 FOR SHARE OF a", id))
	if errors.Is(err, pgx.ErrNoRows) {
		return zero, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return zero, nil, err
	}
	return r, nil, nil
}

// assetEdit is the shared write boundary: the Project-scope edit action
// (administrator, editor, reviewer) and an unarchived Project. Space and
// Document grants do not reach Project-level library resources.
func assetEdit(p coreapi.Project) *projectResponse {
	if !slices.Contains(actionsFor(string(p.Authorization.Role)), "edit") {
		return problem("FORBIDDEN")
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED")
	}
	return nil
}

type assetUpload struct {
	name, altText, mediaType, sha, validation string
	body                                      []byte
}

// validateAssetInput accepts {name, defaultAltText?, folderId?, mediaType,
// content, validation?} for creation and {mediaType, content, validation?} for
// replacement. The content is strict standard base64 decoding to 1..8 MiB;
// byteSize/sha256 are derived here. folderId is resolved (and masked) by the
// caller before any object is written, because it names a Project-scoped
// resource. `validation=adminMedia` additionally confirms the five management
// media types and their content before any object is written (P2-T040); its
// absence keeps the legacy generic contract.
func validateAssetInput(body map[string]json.RawMessage, create bool) (assetUpload, *projectResponse) {
	var in assetUpload
	allowed := map[string]bool{"mediaType": true, "content": true}
	allowed["validation"] = true
	if create {
		allowed["name"], allowed["defaultAltText"], allowed["folderId"] = true, true, true
	}
	for k := range body {
		if !allowed[k] {
			return in, invalid("")
		}
	}
	if create {
		if raw, ok := body["name"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &in.name) != nil || in.name == "" {
			return in, invalid("/name")
		}
		// json.Unmarshal leaves the target untouched on null; the contract does
		// not accept null here, so it is rejected explicitly.
		if raw, ok := body["defaultAltText"]; ok {
			if string(raw) == "null" || json.Unmarshal(raw, &in.altText) != nil || len(in.altText) > 2000 {
				return in, invalid("/defaultAltText")
			}
		}
	}
	if raw, ok := body["mediaType"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &in.mediaType) != nil || len(in.mediaType) > 255 || !mediaTypePattern.MatchString(in.mediaType) {
		return in, invalid("/mediaType")
	}
	var encoded string
	if raw, ok := body["content"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &encoded) != nil || len(encoded) < 4 || len(encoded)%4 != 0 || !base64Pattern.MatchString(encoded) {
		return in, invalid("/content")
	}
	decoded, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil || len(decoded) == 0 || len(decoded) > maxAssetBytes {
		return in, invalid("/content")
	}
	if raw, ok := body["validation"]; ok {
		if string(raw) == "null" || json.Unmarshal(raw, &in.validation) != nil || in.validation != adminMediaValidation {
			return in, invalid("/validation")
		}
	}
	sum := sha256.Sum256(decoded)
	in.body, in.sha = decoded, hex.EncodeToString(sum[:])
	if in.validation == adminMediaValidation {
		if reject := validateAdminMedia(decoded, in.mediaType); reject != nil {
			return in, reject
		}
	}
	return in, nil
}

// store makes the bytes exist before any metadata and registers the
// compensating delete, which runs only if this transaction later fails to
// commit. Inside projectOperation the bytes are written between the validation
// and the authoritative transaction, never while one is open.
func (s *projectSession) store(key string, in assetUpload) (*projectResponse, error) {
	if s.storage == nil {
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	if err := s.put(key, in.body, in.mediaType); err != nil {
		if errors.Is(err, errStagedObjectsChanged) {
			return nil, err
		}
		slog.Default().Warn("asset object write failed; no metadata committed", "operation", "put", "error", err.Error())
		return problem("STORAGE_UNAVAILABLE"), nil
	}
	s.stageObjectCleanup(key)
	return nil, nil
}

func (s *projectSession) createAsset(project string) (*projectResponse, error) {
	// FOR SHARE on the Project lets uploads proceed concurrently while an
	// archive command (FOR UPDATE) waits for in-flight writes to commit.
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = assetEdit(p); reject != nil {
		return reject, nil
	}
	in, reject := validateAssetInput(s.wire.body, true)
	if reject != nil {
		return reject, nil
	}
	// The destination folder is validated in the same transaction as the
	// upload, so an absent or cross-Project folder writes no bytes and no
	// metadata; the composite foreign key re-checks it at insert time.
	var folder any
	if raw, ok := s.wire.body["folderId"]; ok {
		var e error
		folder, reject, e = s.assetFolderTarget(project, raw)
		if reject != nil || e != nil {
			return reject, e
		}
	}
	idempotency, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	var storedFingerprint, assetID, storedETag string
	var storedBody []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,asset_id,response_body,response_etag FROM asset_create_requests
 WHERE principal_id=$1 AND project_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, idempotency, project).Scan(&storedFingerprint, &assetID, &storedBody, &storedETag)
	if err == nil {
		current, reject, e := s.loadAsset(assetID, false)
		if reject != nil || e != nil {
			return reject, e
		}
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Asset
		if err = json.Unmarshal(storedBody, &original); err != nil {
			return nil, err
		}
		// The replay returns the original success; only the represented role
		// is refreshed, like every other creation replay.
		now := assetOf(current, p.OrganizationId, s.principal, string(p.Authorization.Role))
		if !reflect.DeepEqual(original.Authorization, now.Authorization) {
			original.Authorization = now.Authorization
			storedETag = assetETag(original, current.version)
		}
		return &projectResponse{status: 201, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM asset_create_requests WHERE principal_id=$1 AND project_id=$3 AND request_key=$2", s.principal, idempotency, project); err != nil {
		return nil, err
	}
	id := s.plannedID("asset-create", "a")
	key := s.storageKey(project, id, 1, in.sha)
	if reject, err = s.store(key, in); reject != nil || err != nil {
		return reject, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO assets(id,project_id,name,default_alt_text,metadata_version,folder_id) VALUES($1,$2,$3,$4,$5,$6)`, id, project, in.name, in.altText, randomSecretToken(), folder); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES($1,1,$2,$3,$4,$5)`, id, key, in.mediaType, len(in.body), in.sha); err != nil {
		return nil, err
	}
	// The version insert rotated the identity's concurrency basis; read the
	// committed representation rather than the pre-insert token.
	r, reject, err := s.loadAsset(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	created := assetOf(r, p.OrganizationId, s.principal, string(p.Authorization.Role))
	response := &projectResponse{status: 201, body: created, etag: assetETag(created, r.version)}
	b, err := json.Marshal(created)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO asset_create_requests(principal_id,project_id,request_key,fingerprint,asset_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, project, idempotency, fingerprint, id, b, response.etag)
	return response, err
}

// storageKey is version-specific and self-describing: the Project and Asset
// identities, the version number and the content digest. No version ever
// reuses another version's key, so replacement cannot overwrite history.
func (s *projectSession) storageKey(project, asset string, version int, sha string) string {
	return s.storage.Key("projects/" + project + "/assets/" + asset + "/" + strconv.Itoa(version) + "-" + sha)
}

func (s *projectSession) listAssets(project string, q url.Values) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	limit := 50
	if raw, ok := q["limit"]; ok {
		limit, err = strconv.Atoi(raw[0])
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("asset-list", project)
	afterID := ""
	if cursor, present := q["cursor"]; present {
		keys, cursorReject := s.decodeKeysetCursor(cursor[0], "asset-list", project, generation, limit, filterDigest, 1)
		if cursorReject != nil {
			return cursorReject, nil
		}
		afterID = keys[0]
	}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM assets WHERE project_id=$1`, project).Scan(&total); err != nil {
		return nil, err
	}
	// Identities are mixed-case tokens: order by bytes ("C"), not the database
	// locale, so keyset order matches the protocol's ASCII identity order.
	rows, err := s.tx.Query(s.ctx, selectAsset+` WHERE a.project_id=$1 AND ($2='' OR a.id COLLATE "C" > $2 COLLATE "C") ORDER BY a.id COLLATE "C" LIMIT $3 FOR SHARE OF a`, project, afterID, limit+1)
	if err != nil {
		return nil, err
	}
	items := []coreapi.Asset{}
	for rows.Next() {
		r, e := scanAsset(rows)
		if e != nil {
			rows.Close()
			return nil, e
		}
		items = append(items, assetOf(r, p.OrganizationId, s.principal, string(p.Authorization.Role)))
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	result := coreapi.AssetList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("asset-list", project, generation, limit, filterDigest, last.AssetId))
	}
	return &projectResponse{status: 200, body: result}, nil
}

func (s *projectSession) getAsset(id string) (*projectResponse, error) {
	project, reject, err := s.assetProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadAsset(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	current := assetOf(r, p.OrganizationId, s.principal, string(p.Authorization.Role))
	return &projectResponse{status: 200, body: current, etag: assetETag(current, r.version)}, nil
}

// updateAsset changes library metadata only, under a strong If-Match on the
// Asset representation. No version, Document reference, Revision or
// Publication is rewritten; a per-reference override stays independent.
func (s *projectSession) updateAsset(id string) (*projectResponse, error) {
	project, reject, err := s.assetProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadAsset(id, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = assetEdit(p); reject != nil {
		return reject, nil
	}
	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	for k := range body {
		if k != "name" && k != "defaultAltText" {
			return invalid(""), nil
		}
	}
	name, altText := r.name, r.altText
	// Explicit null would leave the prior value in place through json.Unmarshal
	// and turn the write into a silent no-op; the contract rejects it.
	if raw, ok := body["name"]; ok {
		if string(raw) == "null" || json.Unmarshal(raw, &name) != nil || name == "" {
			return invalid("/name"), nil
		}
	}
	if raw, ok := body["defaultAltText"]; ok {
		if string(raw) == "null" || json.Unmarshal(raw, &altText) != nil || len(altText) > 2000 {
			return invalid("/defaultAltText"), nil
		}
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	current := assetOf(r, p.OrganizationId, s.principal, string(p.Authorization.Role))
	if conditions[0] != assetETag(current, r.version) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	r.name, r.altText, r.version = name, altText, randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, "UPDATE assets SET name=$2,default_alt_text=$3,metadata_version=$4 WHERE id=$1", r.id, r.name, r.altText, r.version); err != nil {
		return nil, err
	}
	updated := assetOf(r, p.OrganizationId, s.principal, string(p.Authorization.Role))
	return &projectResponse{status: 200, body: updated, etag: assetETag(updated, r.version)}, nil
}

func (s *projectSession) listAssetVersions(id string, q url.Values) (*projectResponse, error) {
	project, reject, err := s.assetProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if _, reject, err = s.loadAsset(id, false); reject != nil || err != nil {
		return reject, err
	}
	limit := 50
	if raw, ok := q["limit"]; ok {
		limit, err = strconv.Atoi(raw[0])
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("asset-version-list", id)
	afterVersion := 0
	if cursor, present := q["cursor"]; present {
		keys, cursorReject := s.decodeKeysetCursor(cursor[0], "asset-version-list", id, generation, limit, filterDigest, 1)
		if cursorReject != nil {
			return cursorReject, nil
		}
		parsedVer, parseErr := strconv.Atoi(keys[0])
		if parseErr != nil || parsedVer < 1 {
			return problem("INVALID_CURSOR"), nil
		}
		afterVersion = parsedVer
	}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM asset_versions WHERE asset_id=$1`, id).Scan(&total); err != nil {
		return nil, err
	}
	rows, err := s.tx.Query(s.ctx, selectAssetVersion+" WHERE asset_id=$1 AND version > $2 ORDER BY version LIMIT $3", id, afterVersion, limit+1)
	if err != nil {
		return nil, err
	}
	items := []coreapi.AssetVersion{}
	for rows.Next() {
		v, _, e := scanAssetVersion(rows)
		if e != nil {
			rows.Close()
			return nil, e
		}
		items = append(items, v)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	result := coreapi.AssetVersionList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("asset-version-list", id, generation, limit, filterDigest, strconv.Itoa(last.Version)))
	}
	return &projectResponse{status: 200, body: result}, nil
}

// replaceAsset appends exactly currentVersion + 1 with its own object key.
// Previous versions, the library metadata and every existing reference stay
// untouched; the identity's concurrency basis rotates through the trigger.
func (s *projectSession) replaceAsset(id string) (*projectResponse, error) {
	project, reject, err := s.assetProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadAsset(id, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = assetEdit(p); reject != nil {
		return reject, nil
	}
	in, reject := validateAssetInput(s.wire.body, false)
	if reject != nil {
		return reject, nil
	}
	idempotency, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	var storedFingerprint string
	var storedBody []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body FROM asset_version_create_requests
 WHERE principal_id=$1 AND asset_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, idempotency, id).Scan(&storedFingerprint, &storedBody)
	if err == nil {
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.AssetVersion
		if err = json.Unmarshal(storedBody, &original); err != nil {
			return nil, err
		}
		return &projectResponse{status: 201, body: original}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM asset_version_create_requests WHERE principal_id=$1 AND asset_id=$3 AND request_key=$2", s.principal, idempotency, id); err != nil {
		return nil, err
	}
	next := r.current + 1
	key := s.storageKey(project, id, next, in.sha)
	if reject, err = s.store(key, in); reject != nil || err != nil {
		return reject, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO asset_versions(asset_id,version,object_key,media_type,byte_size,sha256) VALUES($1,$2,$3,$4,$5,$6)`, id, next, key, in.mediaType, len(in.body), in.sha); err != nil {
		return nil, err
	}
	created, _, err := scanAssetVersion(s.tx.QueryRow(s.ctx, selectAssetVersion+" WHERE asset_id=$1 AND version=$2", id, next))
	if err != nil {
		return nil, err
	}
	b, err := json.Marshal(created)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO asset_version_create_requests(principal_id,asset_id,request_key,fingerprint,version,response_body) VALUES($1,$2,$3,$4,$5,$6)`, s.principal, id, idempotency, fingerprint, next, b)
	return &projectResponse{status: 201, body: created}, err
}

// assetVersion reads one exact version; with content it also fetches the
// bytes and refuses to serve anything whose size or digest differs from the
// committed metadata.
func (s *projectSession) assetVersion(id string, version int, content bool) (*projectResponse, error) {
	v, key, reject, err := s.loadExactAssetVersion(id, version)
	if reject != nil || err != nil {
		return reject, err
	}
	if !content {
		image, _, _, err := s.readAssetImage(id, version, "")
		if err != nil {
			return nil, err
		}
		return &projectResponse{status: 200, body: coreapi.AssetVersionDetails{
			AssetId: v.AssetId, Version: v.Version, MediaType: v.MediaType, ByteSize: v.ByteSize,
			Sha256: v.Sha256, CreatedAt: v.CreatedAt, Image: image,
		}}, nil
	}
	// The bytes are content-addressed by the committed digest, so a caller
	// holding them is answered before object storage is read.
	if notModified, done := s.notModifiedObject(v.Sha256); done {
		return notModified, nil
	}
	// The bytes are read once the transaction has committed.
	return s.deferredRead(func(ctx context.Context, storage ObjectStore) (*projectResponse, error) {
		bytes, err := storage.Get(ctx, key)
		if err != nil {
			slog.Default().Warn("asset object read failed", "operation", "get", "error", err.Error())
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		sum := sha256.Sum256(bytes)
		if len(bytes) != v.ByteSize || hex.EncodeToString(sum[:]) != v.Sha256 {
			return nil, errors.New("asset " + id + " version " + strconv.Itoa(version) + " bytes differ from committed metadata")
		}
		return &projectResponse{status: 200, body: coreapi.AssetVersionContent{
			AssetId: v.AssetId, Version: v.Version, MediaType: v.MediaType, ByteSize: v.ByteSize, Sha256: v.Sha256,
			CreatedAt: v.CreatedAt, Content: base64.StdEncoding.EncodeToString(bytes),
		}, etag: objectETag(v.Sha256), cacheControl: immutableCacheControl}, nil
	})
}

func (s *projectSession) loadExactAssetVersion(id string, version int) (coreapi.AssetVersion, string, *projectResponse, error) {
	var empty coreapi.AssetVersion
	if !idPattern.MatchString(id) {
		return empty, "", invalid("/assetId"), nil
	}
	if version < 1 {
		return empty, "", invalid("/version"), nil
	}
	project, reject, err := s.assetProject(id)
	if reject != nil || err != nil {
		return empty, "", reject, err
	}
	if _, _, reject, err = s.loadProject(project, false); reject != nil || err != nil {
		return empty, "", reject, err
	}
	if _, reject, err = s.loadAsset(id, false); reject != nil || err != nil {
		return empty, "", reject, err
	}
	v, key, err := scanAssetVersion(s.tx.QueryRow(s.ctx, selectAssetVersion+" WHERE asset_id=$1 AND version=$2", id, version))
	if errors.Is(err, pgx.ErrNoRows) {
		return empty, "", problem("NOT_FOUND"), nil
	}
	return v, key, nil, err
}
