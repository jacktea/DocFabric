package core

import (
	"encoding/json"
	"errors"
	"net/url"
	"reflect"
	"regexp"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// P1-T009: product versions and the default initial value. A version is
// classification metadata of exactly one Project — never a Git branch,
// inheritance or merge model, and never a content Revision. Every Project
// member reads the whole registry (no per-version ACL); governance follows the
// shared Project-administrator (manage_project) boundary of the other Project
// settings writes (ADR-010/013). Status moves one way and archived is a frozen
// terminal; the default pointer lives only on the Project, so switching it
// never rotates version bases and never rewrites existing applicability.

var versionKeyPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

type versionRow struct {
	id, project, key, name, status, version string
}

const selectVersion = `SELECT v.id,v.project_id,v.key,v.name,v.status::text,v.metadata_version FROM project_versions v`

func scanVersion(row pgx.Row) (versionRow, error) {
	var r versionRow
	err := row.Scan(&r.id, &r.project, &r.key, &r.name, &r.status, &r.version)
	return r, err
}

func versionOf(r versionRow, organization, principal, role string) coreapi.ProjectVersion {
	return coreapi.ProjectVersion{
		VersionId: r.id, ProjectId: r.project, Key: coreapi.VersionKey(r.key),
		Name: r.name, Status: coreapi.VersionStatus(r.status),
		Authorization: coreapi.AuthorizationContext{
			PrincipalId: principal, OrganizationId: organization, ProjectId: r.project,
			SpaceId: nullable.NewNullNullable[string](),
			Role:    coreapi.AuthorizationContextRole(role),
		},
	}
}

func versionETag(v coreapi.ProjectVersion, version string) string {
	b, _ := json.Marshal(v)
	return `"` + digest(version+string(b)) + `"`
}

// versionProject resolves the owning Project of a version by identity only;
// clients cannot steer a version into another Project's scope.
func (s *projectSession) versionProject(id string) (string, *projectResponse, error) {
	if !idPattern.MatchString(id) {
		return "", invalid("/versionId"), nil
	}
	var project string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM project_versions WHERE id=$1", id).Scan(&project)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", problem("NOT_FOUND"), nil
	}
	if err != nil {
		return "", nil, err
	}
	return project, nil, nil
}

// loadVersion resolves one version; loadProject beforehand supplies the
// organization admission and the masked-404 boundary. Write locks the row that
// the status/rename mutation targets.
func (s *projectSession) loadVersion(id string, write bool) (versionRow, *projectResponse, error) {
	var zero versionRow
	if !idPattern.MatchString(id) {
		return zero, invalid("/versionId"), nil
	}
	lock := " FOR SHARE OF v"
	if write {
		lock = " FOR UPDATE OF v"
	}
	r, err := scanVersion(s.tx.QueryRow(s.ctx, selectVersion+" WHERE v.id=$1"+lock, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return zero, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return zero, nil, err
	}
	return r, nil, nil
}

// versionGovernance is the shared write boundary: Project administrators
// govern the registry; an archived Project freezes version writes.
func versionGovernance(p coreapi.Project) *projectResponse {
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN")
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED")
	}
	return nil
}

// validateCreateVersionBody accepts {key, name} only.
func validateCreateVersionBody(body map[string]json.RawMessage) (key, name string, reject *projectResponse) {
	for k := range body {
		if k != "key" && k != "name" {
			return "", "", invalid("")
		}
	}
	if raw, ok := body["key"]; !ok || json.Unmarshal(raw, &key) != nil || !versionKeyPattern.MatchString(key) {
		return "", "", invalid("/key")
	}
	if raw, ok := body["name"]; !ok || json.Unmarshal(raw, &name) != nil || name == "" {
		return "", "", invalid("/name")
	}
	return key, name, nil
}

func (s *projectSession) createVersion(project string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = versionGovernance(p); reject != nil {
		return reject, nil
	}
	key, name, reject := validateCreateVersionBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	idempotency, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := canonicalFingerprint(s.wire.body)
	var storedFingerprint, versionID, storedETag string
	var storedBody []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,version_id,response_body,response_etag FROM project_version_create_requests
 WHERE principal_id=$1 AND project_id=$3 AND request_key=$2 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, idempotency, project).Scan(&storedFingerprint, &versionID, &storedBody, &storedETag)
	if err == nil {
		// Governance and archive checks above already re-ran on the locked rows
		// of this transaction; refresh the represented role like createSpace.
		current, reject, e := s.loadVersion(versionID, false)
		if reject != nil || e != nil {
			return reject, e
		}
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.ProjectVersion
		if err = json.Unmarshal(storedBody, &original); err != nil {
			return nil, err
		}
		now := versionOf(current, p.OrganizationId, s.principal, string(p.Authorization.Role))
		if !reflect.DeepEqual(original.Authorization, now.Authorization) {
			original.Authorization = now.Authorization
			storedETag = versionETag(original, current.version)
		}
		return &projectResponse{status: 201, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM project_version_create_requests WHERE principal_id=$1 AND project_id=$3 AND request_key=$2", s.principal, idempotency, project); err != nil {
		return nil, err
	}
	// Duplicate keys are rejected inside the same Project without disclosing
	// other Projects, where the same key may exist.
	var exists bool
	if err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM project_versions WHERE project_id=$1 AND key=$2)", project, key).Scan(&exists); err != nil {
		return nil, err
	}
	if exists {
		return problem("VERSION_KEY_EXISTS"), nil
	}
	id := newEntityID("pv")
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO project_versions(id,project_id,key,name,status,metadata_version) VALUES($1,$2,$3,$4,'active',$5)`, id, project, key, name, version); err != nil {
		return nil, err
	}
	r, reject, err := s.loadVersion(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	created := versionOf(r, p.OrganizationId, s.principal, string(p.Authorization.Role))
	response := &projectResponse{status: 201, body: created, etag: versionETag(created, version)}
	b, _ := json.Marshal(created)
	_, err = s.tx.Exec(s.ctx, `INSERT INTO project_version_create_requests(principal_id,project_id,request_key,fingerprint,version_id,response_body,response_etag) VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, project, idempotency, fingerprint, id, b, response.etag)
	return response, err
}

func (s *projectSession) listVersions(project string, q url.Values) (*projectResponse, error) {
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
	// Lock the visibility input before reading the generation, mirroring the
	// Space list: no keys from an older authorization state are returned.
	rows, err := s.tx.Query(s.ctx, selectVersion+` WHERE v.project_id=$1 ORDER BY v.id COLLATE "C" FOR SHARE OF v`, project)
	if err != nil {
		return nil, err
	}
	items := []coreapi.ProjectVersion{}
	for rows.Next() {
		r, e := scanVersion(rows)
		if e != nil {
			rows.Close()
			return nil, e
		}
		items = append(items, versionOf(r, p.OrganizationId, s.principal, string(p.Authorization.Role)))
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
		err = s.tx.QueryRow(s.ctx, `SELECT principal_id,project_id,page_limit,permission_generation,items,page_offset,expires_at FROM project_version_list_snapshots WHERE handle=$1 AND expires_at>clock_timestamp()`, cursor[0]).Scan(&savedPrincipal, &savedProject, &savedLimit, &savedGeneration, &data, &offset, &expiry)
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
	result := coreapi.ProjectVersionList{Items: items[offset:end], NextCursor: nullable.NewNullNullable[string]()}
	if end < len(items) {
		handle := randomSecretToken()
		data, _ := json.Marshal(items)
		_, err = s.tx.Exec(s.ctx, `INSERT INTO project_version_list_snapshots(handle,principal_id,project_id,page_limit,permission_generation,items,page_offset,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, handle, s.principal, project, limit, generation, data, end, expiry)
		if err != nil {
			return nil, err
		}
		result.NextCursor = nullable.NewNullableWithValue(handle)
	}
	// Lazy bounded-lifetime cleanup; operational sweeps can also remove rows.
	_, err = s.tx.Exec(s.ctx, "DELETE FROM project_version_list_snapshots WHERE expires_at<clock_timestamp()")
	return &projectResponse{status: 200, body: result}, err
}

func (s *projectSession) getVersion(id string) (*projectResponse, error) {
	project, reject, err := s.versionProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadVersion(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	current := versionOf(r, p.OrganizationId, s.principal, string(p.Authorization.Role))
	return &projectResponse{status: 200, body: current, etag: versionETag(current, r.version)}, nil
}

// allowedStatusAdvance lists the one-way transitions; an archived version is a
// frozen terminal and a same-status write is a value-preserving no-op.
func allowedStatusAdvance(from, to string) bool {
	if from == to {
		return true
	}
	switch {
	case from == "active" && to == "maintenance":
		return true
	case from == "active" && to == "archived":
		return true
	case from == "maintenance" && to == "archived":
		return true
	}
	return false
}

// updateVersion applies rename and/or the one-way status advance under a
// strong If-Match on the version representation. Archiving the Project's
// current default is rejected without mutation: clear or move the default
// first. key, owner Project and existing applicability are never rewritten.
func (s *projectSession) updateVersion(id string) (*projectResponse, error) {
	project, reject, err := s.versionProject(id)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadVersion(id, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject = versionGovernance(p); reject != nil {
		return reject, nil
	}
	if r.status == "archived" {
		return problem("ARCHIVED"), nil
	}
	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	for k := range body {
		if k != "name" && k != "status" {
			return invalid(""), nil
		}
	}
	name := r.name
	if raw, ok := body["name"]; ok {
		if json.Unmarshal(raw, &name) != nil || name == "" {
			return invalid("/name"), nil
		}
	}
	status := r.status
	if raw, ok := body["status"]; ok {
		if json.Unmarshal(raw, &status) != nil || (status != "active" && status != "maintenance" && status != "archived") {
			return invalid("/status"), nil
		}
		if !allowedStatusAdvance(r.status, status) {
			return invalid("/status"), nil
		}
		if status == "archived" {
			var defaultID *string
			if err = s.tx.QueryRow(s.ctx, "SELECT default_product_version_id FROM projects WHERE id=$1", project).Scan(&defaultID); err != nil {
				return nil, err
			}
			if defaultID != nil && *defaultID == r.id {
				return invalid("/status"), nil
			}
		}
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	current := versionOf(r, p.OrganizationId, s.principal, string(p.Authorization.Role))
	if conditions[0] != versionETag(current, r.version) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	r.name = name
	r.status = status
	r.version = randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, "UPDATE project_versions SET name=$2,status=$3,metadata_version=$4 WHERE id=$1", r.id, r.name, r.status, r.version); err != nil {
		return nil, err
	}
	updated := versionOf(r, p.OrganizationId, s.principal, string(p.Authorization.Role))
	return &projectResponse{status: 200, body: updated, etag: versionETag(updated, r.version)}, nil
}
