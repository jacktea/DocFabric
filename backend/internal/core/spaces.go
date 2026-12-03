package core

import (
	"encoding/json"
	"errors"
	"net/url"
	"reflect"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// The four roles form a strict action chain (viewer < editor < reviewer <
// administrator), so the highest applicable source role labels exactly the
// union of effective actions (ADR-010, ADR-011).
var roleRank = map[string]int{"viewer": 1, "editor": 2, "reviewer": 3, "administrator": 4}

func highestRole(roles ...string) string {
	best := ""
	for _, role := range roles {
		if roleRank[role] > roleRank[best] {
			best = role
		}
	}
	return best
}

type spaceMetadata struct {
	name, description, audience    string
	locale, team, user, coverImage *string
}

type spaceRow struct {
	spaceMetadata
	id, project, slug, lifecycle, version, role string
}

// Project admission still applies even if a Space grant row survives a
// membership change. The shared role resolver folds all applicable grants.
const selectSpace = `SELECT s.id,s.project_id,s.name,s.slug,s.description,s.default_audience,
 s.default_locale,s.owner_team_id,s.owner_user_id,s.cover_image_asset_id,s.lifecycle,s.metadata_version,
 CASE WHEN core_project_role(s.project_id,$2) IS NULL THEN ''
      ELSE COALESCE(core_space_role(s.id,$2),'') END
 FROM spaces s`

func scanSpace(row pgx.Row) (spaceRow, error) {
	var r spaceRow
	err := row.Scan(&r.id, &r.project, &r.name, &r.slug, &r.description, &r.audience,
		&r.locale, &r.team, &r.user, &r.coverImage, &r.lifecycle, &r.version, &r.role)
	return r, err
}

func spaceOf(r spaceRow, organization, principal string) coreapi.Space {
	return coreapi.Space{
		SpaceId: r.id, ProjectId: r.project, Name: r.name, Slug: r.slug,
		Description: r.description, DefaultAudience: coreapi.Audience(r.audience),
		DefaultLocale: spaceNullable(r.locale), OwnerTeamId: spaceNullable(r.team), OwnerUserId: spaceNullable(r.user),
		CoverImageAssetId: spaceNullable(r.coverImage),
		Lifecycle:         coreapi.Lifecycle(r.lifecycle),
		Authorization: coreapi.AuthorizationContext{
			PrincipalId: principal, OrganizationId: organization, ProjectId: r.project,
			SpaceId: nullable.NewNullableWithValue(r.id),
			Role:    coreapi.AuthorizationContextRole(r.role),
		},
	}
}

func spaceNullable(s *string) nullable.Nullable[string] {
	if s == nil {
		return nullable.NewNullNullable[string]()
	}
	return nullable.NewNullableWithValue(*s)
}

func spaceETag(s coreapi.Space, version string) string {
	b, _ := json.Marshal(s)
	return `"` + digest(version+string(b)) + `"`
}

// spaceProject resolves the owning Project of a Space by identity only; the
// client cannot steer a Space into another Project's scope.
func (s *projectSession) spaceProject(id string) (string, *projectResponse, error) {
	if !idPattern.MatchString(id) {
		return "", invalid("/spaceId"), nil
	}
	var project string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM spaces WHERE id=$1", id).Scan(&project)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", problem("NOT_FOUND"), nil
	}
	return project, nil, err
}

// loadSpace resolves one Space with locking. loadProject beforehand supplies
// organization admission, the Project row and the masked-404 boundary.
func (s *projectSession) loadSpace(id, project string, write bool) (spaceRow, *projectResponse, error) {
	var zero spaceRow
	if !idPattern.MatchString(id) {
		return zero, invalid("/spaceId"), nil
	}
	lock := " FOR SHARE OF s"
	if write {
		lock = " FOR UPDATE OF s"
	}
	r, err := scanSpace(s.tx.QueryRow(s.ctx, selectSpace+" WHERE s.id=$1 AND s.project_id=$3"+lock, id, s.principal, project))
	if errors.Is(err, pgx.ErrNoRows) {
		return zero, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return zero, nil, err
	}
	if r.role == "" {
		return zero, problem("NOT_FOUND"), nil
	}
	return r, nil, nil
}

func (s *projectSession) space(id string, write bool) (*projectResponse, error) {
	project, reject, err := s.spaceProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadSpace(id, project, write)
	if reject != nil || err != nil {
		return reject, err
	}
	if !write {
		current := spaceOf(r, p.OrganizationId, s.principal)
		return &projectResponse{status: 200, body: current, etag: spaceETag(current, r.version)}, nil
	}
	// Space settings and lifecycle governance belong to Project administrators;
	// Space direct grants never confer them (ADR-010/011).
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || r.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	metadata, _, reject := parseSpaceMetadata(s.wire.body, r.spaceMetadata, false)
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
	current := spaceOf(r, p.OrganizationId, s.principal)
	currentTag := spaceETag(current, r.version)
	if conditions[0] != currentTag {
		return problem("RESOURCE_CONFLICT"), nil
	}
	if reflect.DeepEqual(r.spaceMetadata, metadata) {
		return &projectResponse{status: 200, body: current, etag: currentTag}, nil
	}
	if metadata.coverImage != nil && (r.coverImage == nil || *metadata.coverImage != *r.coverImage) {
		if reject, err := s.validateSpaceCoverAsset(project, metadata.coverImage); reject != nil || err != nil {
			return reject, err
		}
	}
	r.spaceMetadata = metadata
	r.version = randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `UPDATE spaces SET name=$2,description=$3,default_audience=$4,
 default_locale=$5,owner_team_id=$6,owner_user_id=$7,cover_image_asset_id=$8,metadata_version=$9 WHERE id=$1`,
		r.id, r.name, r.description, r.audience, r.locale, r.team, r.user, r.coverImage, r.version); err != nil {
		return spaceMetadataError(err)
	}
	updated := spaceOf(r, p.OrganizationId, s.principal)
	return &projectResponse{status: 200, body: updated, etag: spaceETag(updated, r.version)}, nil
}

func (s *projectSession) validateSpaceCoverAsset(project string, assetID *string) (*projectResponse, error) {
	if assetID == nil {
		return nil, nil
	}
	var mediaType string
	err := s.tx.QueryRow(s.ctx, `SELECT v.media_type
		FROM assets a
		JOIN asset_versions v ON v.asset_id=a.id
		WHERE a.id=$1 AND a.project_id=$2
		  AND NOT EXISTS (
		    SELECT 1 FROM asset_cleanup_candidates c
		    WHERE c.asset_id=a.id AND c.retired_at IS NOT NULL
		  )
		ORDER BY v.version DESC LIMIT 1`, *assetID, project).Scan(&mediaType)
	if errors.Is(err, pgx.ErrNoRows) {
		reject := invalid("/coverImageAssetId")
		reject.body.(map[string]any)["errors"] = []map[string]string{
			{"pointer": "/coverImageAssetId", "code": "asset_unavailable"},
		}
		return reject, nil
	}
	if err != nil {
		return nil, err
	}
	switch mediaType {
	case "image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml":
		return nil, nil
	default:
		reject := invalid("/coverImageAssetId")
		reject.body.(map[string]any)["errors"] = []map[string]string{
			{"pointer": "/coverImageAssetId", "code": "unsupported_media_type"},
		}
		return reject, nil
	}
}

func spaceMetadataError(err error) (*projectResponse, error) {
	var pgerr *pgconn.PgError
	if errors.As(err, &pgerr) {
		switch pgerr.ConstraintName {
		case "spaces_project_slug_key":
			reject := problem("VALIDATION_FAILED")
			reject.body.(map[string]any)["errors"] = []map[string]string{{"pointer": "/slug", "code": "slug_taken"}}
			return reject, nil
		case "spaces_owner_team_eligible":
			return invalid("/ownerTeamId"), nil
		case "spaces_owner_user_eligible":
			return invalid("/ownerUserId"), nil
		}
	}
	return nil, err
}

// idempotencyKey enforces the POST intent header shared by creation and the
// explicit archive commands; PUT/PATCH never carry one (PROTOCOL.md).
func (s *projectSession) idempotencyKey() (string, *projectResponse, error) {
	keys := s.wire.request.Header.Values("Idempotency-Key")
	if len(keys) != 1 || !keyPattern.MatchString(keys[0]) {
		return "", problem("MALFORMED_REQUEST"), nil
	}
	key := keys[0]
	var acquired bool
	err := s.tx.QueryRow(s.ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", s.principal+":"+key).Scan(&acquired)
	if err != nil {
		return "", nil, err
	}
	if !acquired {
		return "", problem("IDEMPOTENCY_IN_PROGRESS"), nil
	}
	return key, nil, nil
}

func canonicalFingerprint(body map[string]json.RawMessage) string {
	// encoding/json deterministically sorts object keys; this DTO has no nesting.
	var canonicalValue any
	encoded, _ := json.Marshal(body)
	_ = json.Unmarshal(encoded, &canonicalValue)
	canonical, _ := json.Marshal(canonicalValue)
	return digest(string(canonical))
}

func (s *projectSession) createSpace(project string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	var storedFingerprint, spaceID, storedETag string
	var storedBody []byte
	var storedVersion *string
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,space_id,response_body,response_etag,response_metadata_version FROM space_create_requests
 WHERE principal_id=$1 AND project_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, key, project).
		Scan(&storedFingerprint, &spaceID, &storedBody, &storedETag, &storedVersion)
	if err == nil {
		// The archived-parent and administrator checks above already re-ran on
		// the locked rows of this transaction; refresh the represented role.
		current, reject, e := s.loadSpace(spaceID, project, false)
		if reject != nil || e != nil {
			return reject, e
		}
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Space
		if err = json.Unmarshal(storedBody, &original); err != nil {
			return nil, err
		}
		now := spaceOf(current, p.OrganizationId, s.principal)
		if storedVersion == nil {
			original.Slug = current.slug
			original.DefaultAudience = "Customer"
			original.DefaultLocale = spaceNullable(nil)
			original.OwnerTeamId = spaceNullable(nil)
			original.OwnerUserId = spaceNullable(nil)
			original.CoverImageAssetId = spaceNullable(nil)
			original.Authorization = now.Authorization
			// A pre-upgrade replay has an augmented historical representation
			// whose original version may no longer exist. Use a replay-only tag.
			storedETag = spaceETag(original, "legacy-space-replay:"+storedETag)
		} else if !reflect.DeepEqual(original.Authorization, now.Authorization) {
			original.Authorization = now.Authorization
			storedETag = spaceETag(original, *storedVersion)
		}
		return &projectResponse{status: 201, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	metadata, slug, reject := parseSpaceMetadata(s.wire.body, spaceMetadata{audience: "Customer"}, true)
	if reject != nil {
		return reject, nil
	}
	if reject, err := s.validateSpaceCoverAsset(project, metadata.coverImage); reject != nil || err != nil {
		return reject, err
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM space_create_requests WHERE principal_id=$1 AND project_id=$3 AND request_key=$2", s.principal, key, project); err != nil {
		return nil, err
	}
	id := newEntityID("s")
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO spaces(id,project_id,name,metadata_version,slug,description,
 default_audience,default_locale,owner_team_id,owner_user_id,cover_image_asset_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
		id, project, metadata.name, version, slug, metadata.description, metadata.audience, metadata.locale, metadata.team, metadata.user, metadata.coverImage); err != nil {
		return spaceMetadataError(err)
	}
	r, reject, err := s.loadSpace(id, project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	created := spaceOf(r, p.OrganizationId, s.principal)
	response := &projectResponse{status: 201, body: created, etag: spaceETag(created, version)}
	b, _ := json.Marshal(created)
	_, err = s.tx.Exec(s.ctx, `INSERT INTO space_create_requests(principal_id,project_id,request_key,fingerprint,space_id,response_body,response_etag,response_metadata_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, s.principal, project, key, fingerprint, id, b, response.etag, version)
	return response, err
}

func (s *projectSession) listSpaces(project string, q url.Values) (*projectResponse, error) {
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
	// Lock current visible inputs before checking the generation, mirroring the
	// Project list: no titles from an older authorization state are returned.
	rows, err := s.tx.Query(s.ctx, selectSpace+` WHERE s.project_id=$1 ORDER BY s.id COLLATE "C" FOR SHARE OF s`, project, s.principal)
	if err != nil {
		return nil, err
	}
	items := []coreapi.Space{}
	for rows.Next() {
		r, e := scanSpace(rows)
		if e != nil {
			rows.Close()
			return nil, e
		}
		if r.role != "" {
			items = append(items, spaceOf(r, p.OrganizationId, s.principal))
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	var generation int64
	err = s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1", p.OrganizationId).Scan(&generation)
	if err != nil {
		return nil, err
	}
	offset := 0
	expiry := time.Now().Add(15 * time.Minute)
	if cursor, present := q["cursor"]; present {
		var savedPrincipal, savedProject string
		var savedLimit int
		var savedGeneration int64
		var data []byte
		err = s.tx.QueryRow(s.ctx, `SELECT principal_id,project_id,page_limit,permission_generation,items,page_offset,expires_at FROM space_list_snapshots WHERE handle=$1 AND expires_at>clock_timestamp()`, cursor[0]).Scan(&savedPrincipal, &savedProject, &savedLimit, &savedGeneration, &data, &offset, &expiry)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("INVALID_CURSOR"), nil
		}
		if err != nil {
			return nil, err
		}
		if savedPrincipal != s.principal || savedProject != project || savedLimit != limit || savedGeneration != generation {
			return problem("INVALID_CURSOR"), nil
		}
		if err = json.Unmarshal(data, &items); err != nil {
			return nil, err
		}
	}
	end := offset + limit
	if end > len(items) {
		end = len(items)
	}
	if offset < 0 || offset > len(items) {
		return problem("INVALID_CURSOR"), nil
	}
	result := coreapi.SpaceList{Items: items[offset:end], NextCursor: nullable.NewNullNullable[string]()}
	if end < len(items) {
		handle := randomSecretToken()
		data, _ := json.Marshal(items)
		_, err = s.tx.Exec(s.ctx, `INSERT INTO space_list_snapshots(handle,principal_id,project_id,page_limit,permission_generation,items,page_offset,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, handle, s.principal, project, limit, generation, data, end, expiry)
		if err != nil {
			return nil, err
		}
		result.NextCursor = nullable.NewNullableWithValue(handle)
	}
	// Lazy bounded-lifetime cleanup; operational sweeps can also remove rows.
	_, err = s.tx.Exec(s.ctx, "DELETE FROM space_list_snapshots WHERE expires_at<clock_timestamp()")
	return &projectResponse{status: 200, body: result}, err
}

// archiveSpace is the explicit one-way lifecycle command. Archiving freezes
// creation/edits and later build resolution; the archived state itself is
// terminal and readable, so repeating the command is an authorized no-op whose
// stable representation replaces a durable replay record (ADR-011).
func (s *projectSession) archiveSpace(id string) (*projectResponse, error) {
	project, reject, err := s.spaceProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadSpace(id, project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if _, reject, err = s.idempotencyKey(); reject != nil || err != nil {
		return reject, err
	}
	if r.lifecycle == "archived" {
		current := spaceOf(r, p.OrganizationId, s.principal)
		return &projectResponse{status: 200, body: current, etag: spaceETag(current, r.version)}, nil
	}
	r.lifecycle = "archived"
	r.version = randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, "UPDATE spaces SET lifecycle='archived',metadata_version=$2 WHERE id=$1", r.id, r.version); err != nil {
		return nil, err
	}
	archived := spaceOf(r, p.OrganizationId, s.principal)
	return &projectResponse{status: 200, body: archived, etag: spaceETag(archived, r.version)}, nil
}

// archiveProject freezes the whole Project. Existing Revisions, Publications
// and live Sites are untouched; deactivation stays a separate explicit
// operation owned by Site management (frozen rule B7).
func (s *projectSession) archiveProject(id string) (*projectResponse, error) {
	p, version, reject, err := s.loadProject(id, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	if _, reject, err = s.idempotencyKey(); reject != nil || err != nil {
		return reject, err
	}
	if p.Lifecycle == "archived" {
		return &projectResponse{status: 200, body: p, etag: etag(p, version)}, nil
	}
	p.Lifecycle = "archived"
	version = randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, "UPDATE projects SET lifecycle='archived',metadata_version=$2 WHERE id=$1", id, version); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: p, etag: etag(p, version)}, nil
}
