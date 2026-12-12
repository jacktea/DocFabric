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
	"github.com/jacktea/DocFabric/backend/internal/openapiimport"
	"github.com/oapi-codegen/nullable"
)

var apiDefinitionSlugPattern = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)

func (s *projectSession) apiDefinitionOperation(id string, q url.Values, op string, target int) (*projectResponse, error) {
	if op == "api-definition-delete" {
		return s.deleteApiDefinition(id, coreapi.Project{})
	}
	project := id
	if op != "api-definition-list" && op != "api-definition-create" {
		if !idPattern.MatchString(id) {
			return invalid("/apiDefinitionId"), nil
		}
		err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM api_definitions WHERE id=$1 AND deleted_at IS NULL", id).Scan(&project)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
	}
	write := op == "api-definition-create" || op == "api-definition-update" || op == "api-definition-archive" ||
		op == "api-definition-revision-import" || op == "api-definition-revision-preflight"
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
	case "api-definition-revision-contract":
		if target < 1 || target > 9007199254740991 {
			return invalid("/revision"), nil
		}
		return s.getApiDefinitionContract(id, target)
	case "api-definition-revision-preflight":
		return s.preflightApiDefinitionRevision(id, p)
	case "api-definition-revision-import":
		return s.importApiDefinitionRevision(id, p)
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

// apiDefinitionSelect is the one-statement identity view of an API definition:
// the row, its revision count and the latest Revision through a LATERAL pick.
const apiDefinitionSelect = `SELECT d.id,d.project_id,d.slug,d.name,d.description,
 d.lifecycle,d.metadata_version,d.created_at,d.updated_at,d.owner_user_id,d.owner_team_id,
 (SELECT count(*) FROM api_definition_revisions r WHERE r.api_definition_id=d.id),
 r.revision_no,r.api_version,r.openapi_version,r.source_format,r.validation->>'state',r.imported_by,r.created_at
 FROM api_definitions d LEFT JOIN LATERAL (
   SELECT revision_no,api_version,openapi_version,source_format,validation,imported_by,created_at
   FROM api_definition_revisions WHERE api_definition_id=d.id
   ORDER BY revision_no DESC LIMIT 1
 ) r ON true`

func (s *projectSession) apiDefinitionRepresentation(id string, p coreapi.Project) (coreapi.ApiDefinition, string, error) {
	items, err := s.apiDefinitionRepresentations([]string{id}, p)
	if err != nil {
		return coreapi.ApiDefinition{}, "", err
	}
	return items[0].Definition, items[0].Version, nil
}

// apiDefinitionRepresentations is the batch form of apiDefinitionRepresentation:
// one statement assembles every requested API definition. The result keeps the
// input order and reports a missing (or trashed) identity as pgx.ErrNoRows.
func (s *projectSession) apiDefinitionRepresentations(ids []string, p coreapi.Project) ([]apiDefinitionRepresentationRow, error) {
	type entry struct {
		definition coreapi.ApiDefinition
		version    string
	}
	byID := make(map[string]entry, len(ids))
	if len(ids) == 0 {
		return nil, nil
	}
	rows, err := s.tx.Query(s.ctx, apiDefinitionSelect+`
 WHERE d.id = ANY($1) AND d.deleted_at IS NULL ORDER BY d.id COLLATE "C"`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var n coreapi.ApiDefinition
		var version string
		var latestRevision *int
		var latestVersion, latestOpenAPI, latestFormat, latestState, latestImported *string
		var latestAt *time.Time
		var ownerUser, ownerTeam *string
		if err = rows.Scan(&n.ApiDefinitionId, &n.ProjectId, &n.Slug, &n.Name, &n.Description,
			&n.Lifecycle, &version, &n.CreatedAt, &n.UpdatedAt, &ownerUser, &ownerTeam, &n.RevisionCount,
			&latestRevision, &latestVersion, &latestOpenAPI, &latestFormat, &latestState, &latestImported, &latestAt); err != nil {
			return nil, err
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
		n.OwnerUserId = nullable.NewNullNullable[coreapi.NullableId]()
		n.OwnerTeamId = nullable.NewNullNullable[coreapi.NullableId]()
		if ownerUser != nil {
			n.OwnerUserId = nullable.NewNullableWithValue(coreapi.NullableId(*ownerUser))
		}
		if ownerTeam != nil {
			n.OwnerTeamId = nullable.NewNullableWithValue(coreapi.NullableId(*ownerTeam))
		}
		n.Authorization = p.Authorization
		byID[n.ApiDefinitionId] = entry{definition: n, version: version}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	out := make([]apiDefinitionRepresentationRow, len(ids))
	for i, id := range ids {
		item, ok := byID[id]
		if !ok {
			return nil, pgx.ErrNoRows
		}
		out[i] = apiDefinitionRepresentationRow{Definition: item.definition, Version: item.version}
	}
	return out, nil
}

// apiDefinitionRepresentationRow pairs an API definition identity view with
// the metadata version its ETag is derived from.
type apiDefinitionRepresentationRow struct {
	Definition coreapi.ApiDefinition
	Version    string
}

func apiDefinitionETag(n coreapi.ApiDefinition, version string) string {
	return strconv.Quote(etagFromJSON(version, n))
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
	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("api-definition-list", p.ProjectId, strconv.FormatBool(q.Has("lifecycle")), lifecycle)
	hasCursor := q.Has("cursor")
	var cursorTS time.Time
	var cursorID string
	if hasCursor {
		keys, cursorReject := s.decodeKeysetCursor(q.Get("cursor"), "api-definition-list", p.ProjectId, generation, limit, filterDigest, 2)
		if cursorReject != nil {
			return cursorReject, nil
		}
		parsed, parseErr := time.Parse(time.RFC3339Nano, keys[0])
		if parseErr != nil {
			return problem("INVALID_CURSOR"), nil
		}
		cursorTS = parsed
		cursorID = keys[1]
	}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM api_definitions WHERE project_id=$1 AND deleted_at IS NULL AND ($2='all' OR lifecycle=$2)`,
		p.ProjectId, lifecycle).Scan(&total); err != nil {
		return nil, err
	}
	args := []any{p.ProjectId, lifecycle}
	cursorClause := ""
	if hasCursor {
		args = append(args, cursorTS, cursorID)
		cursorClause = ` AND (updated_at < $3 OR (updated_at = $3 AND id COLLATE "C" > $4 COLLATE "C"))`
	}
	limitParam := "$" + strconv.Itoa(len(args)+1)
	args = append(args, limit+1)
	rows, err := s.tx.Query(s.ctx, `SELECT id, updated_at FROM api_definitions WHERE project_id=$1 AND deleted_at IS NULL
 AND ($2='all' OR lifecycle=$2)`+cursorClause+` ORDER BY updated_at DESC, id COLLATE "C" ASC LIMIT `+limitParam, args...)
	if err != nil {
		return nil, err
	}
	type apiRowKey struct {
		id        string
		updatedAt time.Time
	}
	picked := []apiRowKey{}
	for rows.Next() {
		var r apiRowKey
		if err = rows.Scan(&r.id, &r.updatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		picked = append(picked, r)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	hasMore := len(picked) > limit
	if hasMore {
		picked = picked[:limit]
	}
	items := make([]coreapi.ApiDefinition, 0, len(picked))
	// One statement assembles the whole page instead of one per API definition.
	ids := make([]string, len(picked))
	for i, r := range picked {
		ids[i] = r.id
	}
	reps, err := s.apiDefinitionRepresentations(ids, p)
	if err != nil {
		return nil, err
	}
	for i := range picked {
		items = append(items, reps[i].Definition)
	}
	result := coreapi.ApiDefinitionList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(picked) > 0 {
		last := picked[len(picked)-1]
		result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("api-definition-list", p.ProjectId, generation, limit, filterDigest, last.updatedAt.UTC().Format(time.RFC3339Nano), last.id))
	}
	return &projectResponse{status: 200, body: result}, nil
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
	raw, err := json.Marshal(r.body)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO api_definition_requests
 (principal_id,project_id,scope,operation,request_key,fingerprint,response_body,response_etag,response_status)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, s.principal, project, scope, op, key, fp, raw, r.etag, r.status)
	return r, err
}

type apiDefinitionInput struct {
	slug, name, description string
	ownerUser, ownerTeam    *string
}

func (s *projectSession) apiDefinitionBody(p coreapi.Project, create bool) (*projectResponse, apiDefinitionInput, error) {
	var in apiDefinitionInput
	allowed := map[string]bool{"name": true, "description": true,
		"ownerUserId": true, "ownerTeamId": true}
	if create {
		allowed["slug"] = true
	}
	if len(s.wire.body) == 0 || create && (s.wire.body["slug"] == nil || s.wire.body["name"] == nil) {
		return invalid(""), in, nil
	}
	for k := range s.wire.body {
		if !allowed[k] {
			return invalid(""), in, nil
		}
	}
	if raw, ok := s.wire.body["slug"]; ok {
		if json.Unmarshal(raw, &in.slug) != nil {
			return invalid("/slug"), in, nil
		}
		if !apiDefinitionSlugPattern.MatchString(in.slug) {
			return invalid("/slug"), in, nil
		}
	}
	if raw, ok := s.wire.body["name"]; ok {
		if json.Unmarshal(raw, &in.name) != nil || strings.TrimSpace(in.name) == "" || len(in.name) > 200 {
			return invalid("/name"), in, nil
		}
	}
	if raw, ok := s.wire.body["description"]; ok {
		if json.Unmarshal(raw, &in.description) != nil || len(in.description) > 4096 {
			return invalid("/description"), in, nil
		}
	}
	if raw, ok := s.wire.body["ownerUserId"]; ok && string(raw) != "null" {
		var owner string
		if json.Unmarshal(raw, &owner) != nil || !idPattern.MatchString(owner) {
			return invalid("/ownerUserId"), in, nil
		}
		in.ownerUser = &owner
	}
	if raw, ok := s.wire.body["ownerTeamId"]; ok && string(raw) != "null" {
		var owner string
		if json.Unmarshal(raw, &owner) != nil || !idPattern.MatchString(owner) {
			return invalid("/ownerTeamId"), in, nil
		}
		in.ownerTeam = &owner
	}
	if reject, err := s.validateApiDefinitionOwner(p, in.ownerUser, in.ownerTeam); reject != nil || err != nil {
		return reject, in, err
	}
	return nil, in, nil
}

func (s *projectSession) validateApiDefinitionOwner(p coreapi.Project, user, team *string) (*projectResponse, error) {
	if user != nil {
		var accessible bool
		if err := s.tx.QueryRow(s.ctx, "SELECT core_project_role($1,$2) IS NOT NULL", p.ProjectId, *user).Scan(&accessible); err != nil {
			return nil, err
		}
		if !accessible {
			return invalid("/ownerUserId"), nil
		}
	}
	if team != nil {
		var owned bool
		if err := s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM teams WHERE id=$1 AND organization_id=$2)", *team, p.OrganizationId).Scan(&owned); err != nil {
			return nil, err
		}
		if !owned {
			return invalid("/ownerTeamId"), nil
		}
	}
	return nil, nil
}

func (s *projectSession) createApiDefinition(p coreapi.Project) (*projectResponse, error) {
	reject, in, err := s.apiDefinitionBody(p, true)
	if reject != nil || err != nil {
		return reject, err
	}
	replay, key, fp, err := s.apiDefinitionReplay(p.ProjectId, "", "api-definition-create")
	if err != nil {
		return nil, err
	}
	if replay != nil {
		if replay.status == 201 {
			raw, err := json.Marshal(replay.body)
			if err != nil {
				return nil, err
			}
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
	id := newEntityID("api")
	_, err = s.tx.Exec(s.ctx, `INSERT INTO api_definitions
 (id,project_id,slug,name,description,owner_user_id,owner_team_id,metadata_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, id, p.ProjectId, in.slug, in.name, in.description, in.ownerUser, in.ownerTeam, randomSecretToken())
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
	reject, in, err := s.apiDefinitionBody(p, false)
	if reject != nil || err != nil {
		return reject, err
	}
	name, description := string(n.Name), n.Description
	var ownerUser, ownerTeam *string
	if err := s.tx.QueryRow(s.ctx, "SELECT owner_user_id,owner_team_id FROM api_definitions WHERE id=$1 AND deleted_at IS NULL", id).Scan(&ownerUser, &ownerTeam); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	if raw, ok := s.wire.body["name"]; ok {
		if err := json.Unmarshal(raw, &name); err != nil {
			return invalid("/name"), nil
		}
	}
	if raw, ok := s.wire.body["description"]; ok {
		if err := json.Unmarshal(raw, &description); err != nil {
			return invalid("/description"), nil
		}
	}
	if raw, ok := s.wire.body["ownerUserId"]; ok {
		ownerUser = in.ownerUser
		if string(raw) != "null" && in.ownerUser == nil {
			return nil, errors.New("owner user parse mismatch")
		}
	}
	if raw, ok := s.wire.body["ownerTeamId"]; ok {
		ownerTeam = in.ownerTeam
		if string(raw) != "null" && in.ownerTeam == nil {
			return nil, errors.New("owner team parse mismatch")
		}
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE api_definitions SET name=$2,description=$3,owner_user_id=$4,owner_team_id=$5,metadata_version=$6,updated_at=now() WHERE id=$1`,
		id, name, description, ownerUser, ownerTeam, randomSecretToken()); err != nil {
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
		if _, err = s.tx.Exec(s.ctx, "UPDATE api_definitions SET lifecycle='archived',metadata_version=$2,updated_at=now() WHERE id=$1", id, randomSecretToken()); err != nil {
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
	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("api-definition-revision-list", id)
	hasCursor := q.Has("cursor")
	beforeRev := 0
	if hasCursor {
		keys, cursorReject := s.decodeKeysetCursor(q.Get("cursor"), "api-definition-revision-list", id, generation, limit, filterDigest, 1)
		if cursorReject != nil {
			return cursorReject, nil
		}
		parsed, parseErr := strconv.Atoi(keys[0])
		if parseErr != nil || parsed < 1 {
			return problem("INVALID_CURSOR"), nil
		}
		beforeRev = parsed
	}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM api_definition_revisions WHERE api_definition_id=$1`, id).Scan(&total); err != nil {
		return nil, err
	}
	// The page query selects the whole summary so a page costs one statement
	// instead of one per Revision.
	picked := make([]coreapi.ApiDefinitionRevisionSummary, 0, limit+1)
	rows, err := s.tx.Query(s.ctx, `SELECT revision_no,api_version,openapi_version,source_format,stats,validation->>'state',
 byte_size,sha256,imported_by,created_at FROM api_definition_revisions
 WHERE api_definition_id=$1 AND ($2=0 OR revision_no < $2) ORDER BY revision_no DESC LIMIT $3`, id, beforeRev, limit+1)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		revision, e := scanApiDefinitionRevisionSummary(rows, id)
		if e != nil {
			rows.Close()
			return nil, e
		}
		picked = append(picked, revision)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	hasMore := len(picked) > limit
	if hasMore {
		picked = picked[:limit]
	}
	items := picked
	result := coreapi.ApiDefinitionRevisionList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("api-definition-revision-list", id, generation, limit, filterDigest, strconv.Itoa(last.Revision)))
	}
	return &projectResponse{status: 200, body: result}, nil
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

// scanApiDefinitionRevisionSummary reads one ApiDefinitionRevisionSummary row
// of the summary projection the list read selects for the whole page.
func scanApiDefinitionRevisionSummary(row pgx.Row, id string) (coreapi.ApiDefinitionRevisionSummary, error) {
	var r coreapi.ApiDefinitionRevisionSummary
	var rawStats []byte
	var state string
	if err := row.Scan(
		&r.Revision, &r.ApiVersion, &r.OpenapiVersion, &r.SourceFormat, &rawStats, &state,
		&r.ByteSize, &r.Sha256, &r.ImportedBy, &r.CreatedAt); err != nil {
		return r, err
	}
	r.ApiDefinitionId = id
	r.ValidationState = coreapi.ApiDefinitionRevisionSummaryValidationState(state)
	if err := json.Unmarshal(rawStats, &r.Stats); err != nil {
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

// P6-T004: derived read model of one exact revision. Nothing is persisted or
// cached; the stored document remains the only source of truth.
func (s *projectSession) getApiDefinitionContract(id string, revision int) (*projectResponse, error) {
	var document, apiVersion, openapiVersion string
	err := s.tx.QueryRow(s.ctx, `SELECT document,api_version,openapi_version FROM api_definition_revisions
 WHERE api_definition_id=$1 AND revision_no=$2`, id, revision).Scan(&document, &apiVersion, &openapiVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	contract, err := openapiimport.Contract(document)
	if err != nil {
		return nil, err
	}
	contract.ApiDefinitionId = coreapi.Id(id)
	contract.Revision = coreapi.RevisionNumber(revision)
	if apiVersion != "" {
		contract.ApiVersion = apiVersion
	}
	if openapiVersion != "" {
		contract.OpenapiVersion = openapiVersion
	}
	return &projectResponse{status: 200, body: *contract}, nil
}

// P6-T002: OpenAPI import. Preflight is strictly read-only; import re-parses
// the same text inside one transaction and appends exactly one immutable
// revision. Blocking findings never create a revision or leave a number gap.

func (s *projectSession) preflightApiDefinitionRevision(id string, p coreapi.Project) (*projectResponse, error) {
	document, reject := s.apiDefinitionImportDocument()
	if reject != nil {
		return reject, nil
	}
	assessment := openapiimport.Assess(document)
	next, err := s.nextApiDefinitionRevision(id)
	if err != nil {
		return nil, err
	}
	comparison, err := s.apiDefinitionImportComparison(id, assessment.Stats)
	if err != nil {
		return nil, err
	}
	body := coreapi.ApiDefinitionImportPreflight{
		SourceFormat:   coreapi.ApiDefinitionSourceFormat(assessment.SourceFormat),
		ByteSize:       assessment.ByteSize,
		Sha256:         assessment.Sha256,
		ApiVersion:     nullableString(assessment.ApiVersion),
		OpenapiVersion: nullableString(assessment.OpenapiVersion),
		Stats:          nullableStats(assessment.Stats),
		Validation:     apiDefinitionValidation(assessment.Validation),
		Blocking:       assessment.Blocking,
		CanImport:      assessment.CanImport,
		NextRevision:   next,
		Comparison:     comparison,
	}
	return &projectResponse{status: 200, body: body}, nil
}

func (s *projectSession) importApiDefinitionRevision(id string, p coreapi.Project) (*projectResponse, error) {
	document, reject := s.apiDefinitionImportDocument()
	if reject != nil {
		return reject, nil
	}
	replay, key, fingerprint, err := s.apiDefinitionReplay(p.ProjectId, id, "api-definition-revision-import")
	if err != nil {
		return nil, err
	}
	if replay != nil {
		return replay, nil
	}
	assessment := openapiimport.Assess(document)
	if !assessment.CanImport {
		return apiDefinitionImportBlocked(assessment), nil
	}
	var locked string
	if err := s.tx.QueryRow(s.ctx, "SELECT id FROM api_definitions WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", id).Scan(&locked); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// A concurrent zero-revision delete may win after the initial lookup.
			return problem("NOT_FOUND"), nil
		}
		return nil, err
	}
	next, err := s.nextApiDefinitionRevision(id)
	if err != nil {
		return nil, err
	}
	stats, err := json.Marshal(apiDefinitionStatsValue(assessment.Stats))
	if err != nil {
		return nil, err
	}
	validation, err := json.Marshal(apiDefinitionValidation(assessment.Validation))
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO api_definition_revisions
 (api_definition_id,revision_no,api_version,openapi_version,source_format,document,byte_size,sha256,stats,validation,imported_by)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
		id, next, assessment.ApiVersion, assessment.OpenapiVersion, assessment.SourceFormat,
		document, assessment.ByteSize, assessment.Sha256, stats, validation, s.principal)
	if err != nil {
		return nil, err
	}
	stored, err := s.getApiDefinitionRevision(id, next)
	if err != nil {
		return nil, err
	}
	if stored.status != 200 {
		return nil, errors.New("imported revision could not be read back")
	}
	revision := stored.body.(coreapi.ApiDefinitionRevision)
	return s.rememberApiDefinition(p.ProjectId, id, "api-definition-revision-import", key, fingerprint,
		&projectResponse{status: 201, body: revision})
}

// apiDefinitionImportBlocked is the 422 problem body for blocking import
// findings.
func apiDefinitionImportBlocked(assessment openapiimport.Assessment) *projectResponse {
	return &projectResponse{status: 422, body: map[string]any{
		"type":       "urn:docfabric:problem:api-definition-import-blocked",
		"title":      "API definition import blocked",
		"status":     422,
		"code":       "API_DEFINITION_IMPORT_BLOCKED",
		"traceId":    newTraceID(),
		"validation": apiDefinitionValidation(assessment.Validation),
	}}
}

func (s *projectSession) apiDefinitionImportDocument() (string, *projectResponse) {
	if len(s.wire.body) != 1 {
		return "", invalid("")
	}
	raw, ok := s.wire.body["document"]
	if !ok || len(raw) == 0 {
		return "", invalid("")
	}
	var document string
	if err := json.Unmarshal(raw, &document); err != nil {
		return "", invalid("/document")
	}
	if document == "" || len(document) > openapiimport.MaxDocumentBytes {
		return "", invalid("/document")
	}
	return document, nil
}

func (s *projectSession) nextApiDefinitionRevision(id string) (int, error) {
	var next int
	err := s.tx.QueryRow(s.ctx,
		"SELECT coalesce(max(revision_no),0)+1 FROM api_definition_revisions WHERE api_definition_id=$1", id).Scan(&next)
	return next, err
}

func (s *projectSession) apiDefinitionImportComparison(id string, candidate *openapiimport.Stats) (coreapi.ApiDefinitionImportComparison, error) {
	comparison := coreapi.ApiDefinitionImportComparison{
		BaseRevision:   nullable.NewNullNullable[int](),
		BaseApiVersion: nullable.NewNullNullable[string](),
		BaseStats:      nullable.NewNullNullable[coreapi.ApiDefinitionStats](),
		StatsDelta:     nullable.NewNullNullable[coreapi.ApiDefinitionStatsDelta](),
	}
	var revision int
	var apiVersion string
	var rawStats []byte
	err := s.tx.QueryRow(s.ctx,
		"SELECT revision_no,api_version,stats FROM api_definition_revisions WHERE api_definition_id=$1 ORDER BY revision_no DESC LIMIT 1",
		id).Scan(&revision, &apiVersion, &rawStats)
	if errors.Is(err, pgx.ErrNoRows) {
		return comparison, nil
	}
	if err != nil {
		return comparison, err
	}
	var baseStats coreapi.ApiDefinitionStats
	if err := json.Unmarshal(rawStats, &baseStats); err != nil {
		return comparison, err
	}
	comparison.BaseRevision = nullable.NewNullableWithValue(revision)
	comparison.BaseApiVersion = nullable.NewNullableWithValue(apiVersion)
	comparison.BaseStats = nullable.NewNullableWithValue(baseStats)
	if candidate != nil {
		comparison.StatsDelta = nullable.NewNullableWithValue(coreapi.ApiDefinitionStatsDelta{
			Operations: candidate.Operations - baseStats.Operations,
			Tags:       candidate.Tags - baseStats.Tags,
			Schemas:    candidate.Schemas - baseStats.Schemas,
		})
	}
	return comparison, nil
}

func apiDefinitionValidation(v openapiimport.Validation) coreapi.ApiDefinitionValidation {
	out := coreapi.ApiDefinitionValidation{
		State:           coreapi.ApiDefinitionValidationState(v.State),
		ErrorCount:      v.ErrorCount,
		WarningCount:    v.WarningCount,
		SuggestionCount: v.SuggestionCount,
		Diagnostics:     make([]coreapi.ApiDefinitionValidationDiagnostic, 0, len(v.Diagnostics)),
	}
	for _, diag := range v.Diagnostics {
		item := coreapi.ApiDefinitionValidationDiagnostic{
			Severity: coreapi.ApiDefinitionValidationDiagnosticSeverity(diag.Severity),
			Path:     diag.Path,
			Message:  diag.Message,
		}
		if diag.Blocking {
			blocking := true
			item.Blocking = &blocking
		}
		if diag.Line > 0 {
			line := diag.Line
			item.Line = &line
		}
		if diag.Column > 0 {
			column := diag.Column
			item.Column = &column
		}
		out.Diagnostics = append(out.Diagnostics, item)
	}
	return out
}

func apiDefinitionStatsValue(stats *openapiimport.Stats) coreapi.ApiDefinitionStats {
	if stats == nil {
		return coreapi.ApiDefinitionStats{}
	}
	return coreapi.ApiDefinitionStats{Operations: stats.Operations, Tags: stats.Tags, Schemas: stats.Schemas}
}

func nullableStats(stats *openapiimport.Stats) nullable.Nullable[coreapi.ApiDefinitionStats] {
	if stats == nil {
		return nullable.NewNullNullable[coreapi.ApiDefinitionStats]()
	}
	return nullable.NewNullableWithValue(apiDefinitionStatsValue(stats))
}

func nullableString(value string) nullable.Nullable[string] {
	if value == "" {
		return nullable.NewNullNullable[string]()
	}
	return nullable.NewNullableWithValue(value)
}
