package core

// P6-T001: Project-level API definition identity, explicit product-version
// mapping and immutable definition revisions. API definitions are not owned by
// a Space, do not form ACLs and have no editorial or publication state.

import (
	"encoding/json"
	"errors"
	"net/url"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

var apiDefinitionSlugPattern = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)

func (s *projectSession) apiDefinitionOperation(id string, q url.Values, op string, target int) (*projectResponse, error) {
	project := id
	if op != "api-definition-list" && op != "api-definition-create" {
		if !idPattern.MatchString(id) {
			return invalid("/apiDefinitionId"), nil
		}
		err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM api_definitions WHERE id=$1", id).Scan(&project)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
	}
	write := op == "api-definition-create" || op == "api-definition-update" || op == "api-definition-archive"
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return reject, err
	}
	role := string(p.Authorization.Role)
	action := "read"
	if write {
		action = "edit"
	}
	if !apiDefinitionAction(role, action) {
		return problem("FORBIDDEN"), nil
	}
	if write && p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if op == "api-definition-create" {
		return s.createApiDefinition(p)
	}
	if op == "api-definition-list" {
		return s.listApiDefinitions(p, q)
	}
	n, version, err := s.apiDefinitionRepresentation(id, p)
	if err != nil {
		return nil, err
	}
	tag := apiDefinitionETag(n, version)
	if op == "api-definition-get" {
		return &projectResponse{status: 200, body: n, etag: tag}, nil
	}
	if write && n.Lifecycle == "archived" && op != "api-definition-archive" {
		return problem("ARCHIVED"), nil
	}
	switch op {
	case "api-definition-update":
		return s.updateApiDefinition(id, p, n, tag)
	case "api-definition-archive":
		return s.archiveApiDefinition(id, p, n)
	case "api-definition-revision-list":
		return s.listApiDefinitionRevisions(id, p, q)
	case "api-definition-revision-get":
		if target < 1 || target > 9007199254740991 {
			return invalid("/revision"), nil
		}
		return s.getApiDefinitionRevision(id, target)
	}
	return nil, errors.New("unknown API definition operation")
}

func apiDefinitionAction(role, action string) bool {
	for _, candidate := range actionsFor(role) {
		if string(candidate) == action {
			return true
		}
	}
	return false
}

func (s *projectSession) apiDefinitionRepresentation(id string, p coreapi.Project) (coreapi.ApiDefinition, string, error) {
	var n coreapi.ApiDefinition
	var versions []byte
	var version string
	var latestRevision *int
	var latestVersion, latestOpenAPI, latestFormat, latestState, latestImported *string
	var latestAt *time.Time
	err := s.tx.QueryRow(s.ctx, `SELECT d.id,d.project_id,d.slug,d.name,d.description,d.applicable_product_version_ids,
 d.lifecycle,d.metadata_version,d.created_at,d.updated_at,
 (SELECT count(*) FROM api_definition_revisions r WHERE r.api_definition_id=d.id),
 r.revision_no,r.api_version,r.openapi_version,r.source_format,r.validation->>'state',r.imported_by,r.created_at
 FROM api_definitions d LEFT JOIN LATERAL (
   SELECT revision_no,api_version,openapi_version,source_format,validation,imported_by,created_at
   FROM api_definition_revisions WHERE api_definition_id=d.id
   ORDER BY revision_no DESC LIMIT 1
 ) r ON true
 WHERE d.id=$1`, id).Scan(&n.ApiDefinitionId, &n.ProjectId, &n.Slug, &n.Name, &n.Description, &versions,
		&n.Lifecycle, &version, &n.CreatedAt, &n.UpdatedAt, &n.RevisionCount,
		&latestRevision, &latestVersion, &latestOpenAPI, &latestFormat, &latestState, &latestImported, &latestAt)
	if err != nil {
		return n, "", err
	}
	if err = json.Unmarshal(versions, &n.ApplicableProductVersionIds); err != nil {
		return n, "", err
	}
	if n.ApplicableProductVersionIds == nil {
		n.ApplicableProductVersionIds = []string{}
	}
	n.LatestRevision = nullable.NewNullNullable[coreapi.ApiDefinitionLatestRevision]()
	if latestRevision != nil {
		n.LatestRevision = nullable.NewNullableWithValue(coreapi.ApiDefinitionLatestRevision{
			Revision:        *latestRevision,
			ApiVersion:      *latestVersion,
			OpenapiVersion:  *latestOpenAPI,
			SourceFormat:    coreapi.ApiDefinitionSourceFormat(*latestFormat),
			ValidationState: coreapi.ApiDefinitionLatestRevisionValidationState(*latestState),
			ImportedBy:      *latestImported,
			CreatedAt:       *latestAt,
		})
	}
	n.Authorization = p.Authorization
	return n, version, nil
}

func apiDefinitionETag(n coreapi.ApiDefinition, version string) string {
	b, _ := json.Marshal(n)
	return strconv.Quote(digest(version + string(b)))
}

func apiDefinitionLimit(q url.Values) (int, *projectResponse) {
	n := 50
	var err error
	if raw, ok := q["limit"]; ok {
		n, err = strconv.Atoi(raw[0])
		if err != nil || n < 1 || n > 100 {
			return 0, invalid("/limit")
		}
	}
	return n, nil
}

func apiDefinitionLifecycle(q url.Values) (string, *projectResponse) {
	value := "active"
	if raw, ok := q["lifecycle"]; ok {
		value = raw[0]
	}
	if value != "active" && value != "archived" && value != "all" {
		return "", invalid("/lifecycle")
	}
	return value, nil
}

func (s *projectSession) listApiDefinitions(p coreapi.Project, q url.Values) (*projectResponse, error) {
	limit, reject := apiDefinitionLimit(q)
	if reject != nil {
		return reject, nil
	}
	lifecycle, reject := apiDefinitionLifecycle(q)
	if reject != nil {
		return reject, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT id FROM api_definitions WHERE project_id=$1
 AND ($2='all' OR lifecycle=$2) ORDER BY updated_at DESC,id`, p.ProjectId, lifecycle)
	if err != nil {
		return nil, err
	}
	ids := []string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	items := []coreapi.ApiDefinition{}
	for _, id := range ids {
		n, _, e := s.apiDefinitionRepresentation(id, p)
		if e != nil {
			return nil, e
		}
		items = append(items, n)
	}
	// Lifecycle is part of the snapshot scope so a cursor cannot silently flip filters.
	return s.assetPage(items, "api_definition_list_snapshots", "api_definition_scope", "project|"+p.ProjectId+"|"+lifecycle, p.OrganizationId, q, limit)
}

func (s *projectSession) apiDefinitionReplay(project, scope, op string) (*projectResponse, string, string, error) {
	keys := s.wire.request.Header.Values("Idempotency-Key")
	if len(keys) != 1 || !keyPattern.MatchString(keys[0]) {
		return problem("MALFORMED_REQUEST"), "", "", nil
	}
	key := keys[0]
	var locked bool
	err := s.tx.QueryRow(s.ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", s.principal+"|"+project+"|"+scope+"|"+op+"|"+key).Scan(&locked)
	if err != nil {
		return nil, "", "", err
	}
	if !locked {
		return problem("IDEMPOTENCY_IN_PROGRESS"), "", "", nil
	}
	fp := digest(canonicalFingerprint(s.wire.body) + "|" + s.wire.request.Header.Get("If-Match"))
	var old, tag string
	var data []byte
	var status int
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body,response_etag,response_status
 FROM api_definition_requests WHERE principal_id=$1 AND project_id=$2 AND scope=$3 AND operation=$4 AND request_key=$5
 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, project, scope, op, key).Scan(&old, &data, &tag, &status)
	if err == nil {
		if old != fp {
			return problem("IDEMPOTENCY_KEY_REUSED"), "", "", nil
		}
		var body any
		if err = json.Unmarshal(data, &body); err != nil {
			return nil, "", "", err
		}
		return &projectResponse{status: status, body: body, etag: tag}, "", "", nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, "", "", err
	}
	_, err = s.tx.Exec(s.ctx, `DELETE FROM api_definition_requests
 WHERE principal_id=$1 AND project_id=$2 AND scope=$3 AND operation=$4 AND request_key=$5`, s.principal, project, scope, op, key)
	return nil, key, fp, err
}

func (s *projectSession) rememberApiDefinition(project, scope, op, key, fp string, r *projectResponse) (*projectResponse, error) {
	raw, _ := json.Marshal(r.body)
	_, err := s.tx.Exec(s.ctx, `INSERT INTO api_definition_requests
 (principal_id,project_id,scope,operation,request_key,fingerprint,response_body,response_etag,response_status)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, s.principal, project, scope, op, key, fp, raw, r.etag, r.status)
	return r, err
}

func (s *projectSession) apiDefinitionBody(p coreapi.Project, create bool) (*projectResponse, string, string, string, []string, error) {
	allowed := map[string]bool{"name": true, "description": true, "applicableProductVersionIds": true}
	if create {
		allowed["slug"] = true
	}
	if len(s.wire.body) == 0 || create && (s.wire.body["slug"] == nil || s.wire.body["name"] == nil) {
		return invalid(""), "", "", "", nil, nil
	}
	for k := range s.wire.body {
		if !allowed[k] {
			return invalid(""), "", "", "", nil, nil
		}
	}
	slug, name, description := "", "", ""
	if raw, ok := s.wire.body["slug"]; ok {
		if json.Unmarshal(raw, &slug) != nil {
			return invalid("/slug"), "", "", "", nil, nil
		}
		if !apiDefinitionSlugPattern.MatchString(slug) {
			return invalid("/slug"), "", "", "", nil, nil
		}
	}
	if raw, ok := s.wire.body["name"]; ok {
		if json.Unmarshal(raw, &name) != nil || strings.TrimSpace(name) == "" || len(name) > 200 {
			return invalid("/name"), "", "", "", nil, nil
		}
	}
	if raw, ok := s.wire.body["description"]; ok {
		if json.Unmarshal(raw, &description) != nil || len(description) > 4096 {
			return invalid("/description"), "", "", "", nil, nil
		}
	}
	versions := []string{}
	if raw, ok := s.wire.body["applicableProductVersionIds"]; ok {
		if json.Unmarshal(raw, &versions) != nil || versions == nil {
			return invalid("/applicableProductVersionIds"), "", "", "", nil, nil
		}
	}
	if reject, err := s.validateDocumentVersions(p.ProjectId, versions); reject != nil || err != nil {
		return reject, "", "", "", nil, err
	}
	return nil, slug, name, description, versions, nil
}

func (s *projectSession) createApiDefinition(p coreapi.Project) (*projectResponse, error) {
	reject, slug, name, description, versions, err := s.apiDefinitionBody(p, true)
	if reject != nil || err != nil {
		return reject, err
	}
	replay, key, fp, err := s.apiDefinitionReplay(p.ProjectId, "", "api-definition-create")
	if err != nil {
		return nil, err
	}
	if replay != nil {
		if replay.status == 201 {
			raw, _ := json.Marshal(replay.body)
			var old coreapi.ApiDefinition
			if e := json.Unmarshal(raw, &old); e != nil {
				return nil, e
			}
			current, currentVersion, e := s.apiDefinitionRepresentation(old.ApiDefinitionId, p)
			if e != nil {
				return nil, e
			}
			if current.Lifecycle == "archived" {
				return problem("ARCHIVED"), nil
			}
			if !reflect.DeepEqual(old.Authorization, p.Authorization) {
				replay.body = current
				replay.etag = apiDefinitionETag(current, currentVersion)
			}
		}
		return replay, nil
	}
	id := "api_" + randomToken()
	raw, _ := json.Marshal(versions)
	_, err = s.tx.Exec(s.ctx, `INSERT INTO api_definitions
 (id,project_id,slug,name,description,applicable_product_version_ids,metadata_version)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, id, p.ProjectId, slug, name, description, raw, randomToken())
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return problem("API_DEFINITION_SLUG_EXISTS"), nil
		}
		return nil, err
	}
	n, version, err := s.apiDefinitionRepresentation(id, p)
	if err != nil {
		return nil, err
	}
	return s.rememberApiDefinition(p.ProjectId, "", "api-definition-create", key, fp, &projectResponse{status: 201, body: n, etag: apiDefinitionETag(n, version)})
}

func (s *projectSession) updateApiDefinition(id string, p coreapi.Project, n coreapi.ApiDefinition, tag string) (*projectResponse, error) {
	headers := s.wire.request.Header.Values("If-Match")
	if len(headers) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(headers) != 1 || !etagPattern.MatchString(headers[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	if headers[0] != tag {
		return problem("RESOURCE_CONFLICT"), nil
	}
	reject, _, name, description, versions, err := s.apiDefinitionBody(p, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if raw, ok := s.wire.body["name"]; ok {
		_ = json.Unmarshal(raw, &name)
	} else {
		name = string(n.Name)
	}
	if raw, ok := s.wire.body["description"]; ok {
		_ = json.Unmarshal(raw, &description)
	} else {
		description = n.Description
	}
	if raw, ok := s.wire.body["applicableProductVersionIds"]; ok {
		var current []string
		_ = json.Unmarshal(raw, &current)
		versions = current
	} else {
		versions = n.ApplicableProductVersionIds
	}
	rawVersions, _ := json.Marshal(versions)
	if _, err = s.tx.Exec(s.ctx, `UPDATE api_definitions SET name=$2,description=$3,applicable_product_version_ids=$4,metadata_version=$5,updated_at=now() WHERE id=$1`,
		id, name, description, rawVersions, randomToken()); err != nil {
		return nil, err
	}
	updated, version, err := s.apiDefinitionRepresentation(id, p)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: updated, etag: apiDefinitionETag(updated, version)}, nil
}

func (s *projectSession) archiveApiDefinition(id string, p coreapi.Project, n coreapi.ApiDefinition) (*projectResponse, error) {
	replay, key, fp, err := s.apiDefinitionReplay(p.ProjectId, id, "api-definition-archive")
	if replay != nil || err != nil {
		return replay, err
	}
	if n.Lifecycle != "archived" {
		if _, err = s.tx.Exec(s.ctx, "UPDATE api_definitions SET lifecycle='archived',metadata_version=$2,updated_at=now() WHERE id=$1", id, randomToken()); err != nil {
			return nil, err
		}
	}
	updated, version, err := s.apiDefinitionRepresentation(id, p)
	if err != nil {
		return nil, err
	}
	return s.rememberApiDefinition(p.ProjectId, id, "api-definition-archive", key, fp, &projectResponse{status: 200, body: updated, etag: apiDefinitionETag(updated, version)})
}

func (s *projectSession) listApiDefinitionRevisions(id string, p coreapi.Project, q url.Values) (*projectResponse, error) {
	limit, reject := apiDefinitionLimit(q)
	if reject != nil {
		return reject, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT revision_no FROM api_definition_revisions
 WHERE api_definition_id=$1 ORDER BY revision_no DESC`, id)
	if err != nil {
		return nil, err
	}
	revisions := []int{}
	for rows.Next() {
		var n int
		if err = rows.Scan(&n); err != nil {
			rows.Close()
			return nil, err
		}
		revisions = append(revisions, n)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	items := []coreapi.ApiDefinitionRevisionSummary{}
	for _, n := range revisions {
		revision, e := s.apiDefinitionRevisionSummary(id, n)
		if e != nil {
			return nil, e
		}
		items = append(items, revision)
	}
	return s.assetPage(items, "api_definition_revision_list_snapshots", "api_definition_id", id, p.OrganizationId, q, limit)
}

type apiDefinitionRevisionRow struct {
	revision                                 int
	apiVersion, openapiVersion, sourceFormat string
	document                                 string
	byteSize                                 int
	sha256                                   string
	stats, validation                        []byte
	importedBy                               string
	createdAt                                time.Time
}

func (s *projectSession) apiDefinitionRevisionSummary(id string, revision int) (coreapi.ApiDefinitionRevisionSummary, error) {
	var r coreapi.ApiDefinitionRevisionSummary
	var rawStats []byte
	var state string
	err := s.tx.QueryRow(s.ctx, `SELECT revision_no,api_version,openapi_version,source_format,stats,validation->>'state',
 byte_size,sha256,imported_by,created_at FROM api_definition_revisions
 WHERE api_definition_id=$1 AND revision_no=$2`, id, revision).Scan(
		&r.Revision, &r.ApiVersion, &r.OpenapiVersion, &r.SourceFormat, &rawStats, &state,
		&r.ByteSize, &r.Sha256, &r.ImportedBy, &r.CreatedAt)
	if err != nil {
		return r, err
	}
	r.ApiDefinitionId = id
	r.ValidationState = coreapi.ApiDefinitionRevisionSummaryValidationState(state)
	if err = json.Unmarshal(rawStats, &r.Stats); err != nil {
		return r, err
	}
	return r, nil
}

func (s *projectSession) getApiDefinitionRevision(id string, revision int) (*projectResponse, error) {
	var r coreapi.ApiDefinitionRevision
	var rawStats, rawValidation []byte
	err := s.tx.QueryRow(s.ctx, `SELECT revision_no,api_version,openapi_version,source_format,document,byte_size,
 sha256,stats,validation,imported_by,created_at FROM api_definition_revisions
 WHERE api_definition_id=$1 AND revision_no=$2`, id, revision).Scan(
		&r.Revision, &r.ApiVersion, &r.OpenapiVersion, &r.SourceFormat, &r.Document, &r.ByteSize,
		&r.Sha256, &rawStats, &rawValidation, &r.ImportedBy, &r.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	r.ApiDefinitionId = id
	if err = json.Unmarshal(rawStats, &r.Stats); err != nil {
		return nil, err
	}
	if err = json.Unmarshal(rawValidation, &r.Validation); err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: r}, nil
}
