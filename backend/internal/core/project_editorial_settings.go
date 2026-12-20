package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

const (
	opProjectEditorialSettingsGet    = "project-editorial-settings-get"
	opProjectEditorialSettingsUpdate = "project-editorial-settings-update"
	opBulkOperateDocuments           = "document-bulk"
)

type projectEditorialSettingsRow struct {
	policy    string
	templates []coreapi.RejectionTemplate
	version   string
	updatedAt *time.Time
}

func defaultProjectEditorialSettingsRow() projectEditorialSettingsRow {
	return projectEditorialSettingsRow{
		policy:    string(coreapi.UnresolvedAnnotationPolicyWarn),
		templates: []coreapi.RejectionTemplate{},
		version:   "empty",
	}
}

func (s *projectSession) loadProjectEditorialSettingsRow(projectID string, write bool) (projectEditorialSettingsRow, error) {
	lock := ""
	if write {
		lock = " FOR UPDATE"
	}
	row := defaultProjectEditorialSettingsRow()
	var rawTemplates []byte
	var updatedAt time.Time
	err := s.tx.QueryRow(s.ctx, `SELECT unresolved_annotation_policy,rejection_templates,metadata_version,updated_at
 FROM project_editorial_settings WHERE project_id=$1`+lock, projectID).Scan(
		&row.policy, &rawTemplates, &row.version, &updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return row, nil
	}
	if err != nil {
		return row, err
	}
	if len(rawTemplates) > 0 {
		if err = json.Unmarshal(rawTemplates, &row.templates); err != nil {
			return row, err
		}
	}
	if row.templates == nil {
		row.templates = []coreapi.RejectionTemplate{}
	}
	row.updatedAt = &updatedAt
	return row, nil
}

func projectEditorialSettingsDTO(projectID string, row projectEditorialSettingsRow) coreapi.ProjectEditorialSettings {
	dto := coreapi.ProjectEditorialSettings{
		ProjectId:                  coreapi.Id(projectID),
		UnresolvedAnnotationPolicy: coreapi.UnresolvedAnnotationPolicy(row.policy),
		RejectionTemplates:         append([]coreapi.RejectionTemplate(nil), row.templates...),
		UpdatedAt:                  nullable.NewNullNullable[time.Time](),
	}
	if dto.RejectionTemplates == nil {
		dto.RejectionTemplates = []coreapi.RejectionTemplate{}
	}
	if row.updatedAt != nil {
		dto.UpdatedAt = nullable.NewNullableWithValue(row.updatedAt.UTC())
	}
	return dto
}

func projectEditorialSettingsETag(dto coreapi.ProjectEditorialSettings, version string) string {
	return `"` + etagFromJSON(version, dto) + `"`
}

func (s *projectSession) getProjectEditorialSettings(projectID string) (*projectResponse, error) {
	if _, _, reject, err := s.loadProject(projectID, false); reject != nil || err != nil {
		return reject, err
	}
	row, err := s.loadProjectEditorialSettingsRow(projectID, false)
	if err != nil {
		return nil, err
	}
	dto := projectEditorialSettingsDTO(projectID, row)
	return &projectResponse{status: http.StatusOK, body: dto, etag: projectEditorialSettingsETag(dto, row.version)}, nil
}

func parseProjectEditorialSettingsBody(body map[string]json.RawMessage) (string, []coreapi.RejectionTemplate, *projectResponse) {
	for k := range body {
		if k != "unresolvedAnnotationPolicy" && k != "rejectionTemplates" {
			return "", nil, invalid("")
		}
	}
	rawPolicy, hasPolicy := body["unresolvedAnnotationPolicy"]
	if !hasPolicy || string(rawPolicy) == "null" {
		return "", nil, invalid("/unresolvedAnnotationPolicy")
	}
	var policy string
	if json.Unmarshal(rawPolicy, &policy) != nil {
		return "", nil, invalid("/unresolvedAnnotationPolicy")
	}
	switch coreapi.UnresolvedAnnotationPolicy(policy) {
	case coreapi.UnresolvedAnnotationPolicyOff, coreapi.UnresolvedAnnotationPolicyWarn, coreapi.UnresolvedAnnotationPolicyBlock:
	default:
		return "", nil, invalid("/unresolvedAnnotationPolicy")
	}
	rawTemplates, hasTemplates := body["rejectionTemplates"]
	if !hasTemplates || string(rawTemplates) == "null" {
		return "", nil, invalid("/rejectionTemplates")
	}
	var items []json.RawMessage
	if json.Unmarshal(rawTemplates, &items) != nil || items == nil {
		return "", nil, invalid("/rejectionTemplates")
	}
	if len(items) > 20 {
		return "", nil, invalid("/rejectionTemplates")
	}
	templates := make([]coreapi.RejectionTemplate, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	for _, item := range items {
		var fields map[string]json.RawMessage
		if json.Unmarshal(item, &fields) != nil || fields == nil || len(fields) != 3 {
			return "", nil, invalid("/rejectionTemplates")
		}
		for _, key := range []string{"id", "title", "body"} {
			if _, ok := fields[key]; !ok {
				return "", nil, invalid("/rejectionTemplates")
			}
		}
		rawID, rawTitle, rawBody := fields["id"], fields["title"], fields["body"]
		if string(rawID) == "null" || string(rawTitle) == "null" || string(rawBody) == "null" {
			return "", nil, invalid("/rejectionTemplates")
		}
		var id, title, body string
		if json.Unmarshal(rawID, &id) != nil || !idPattern.MatchString(id) {
			return "", nil, invalid("/rejectionTemplates")
		}
		if _, duplicate := seen[id]; duplicate {
			return "", nil, invalid("/rejectionTemplates")
		}
		if json.Unmarshal(rawTitle, &title) != nil || json.Unmarshal(rawBody, &body) != nil {
			return "", nil, invalid("/rejectionTemplates")
		}
		title = strings.TrimSpace(title)
		body = strings.TrimSpace(body)
		if strings.ContainsRune(title, 0) || strings.ContainsRune(body, 0) ||
			utf8.RuneCountInString(title) < 1 || utf8.RuneCountInString(title) > 60 ||
			utf8.RuneCountInString(body) < 1 || utf8.RuneCountInString(body) > 1000 {
			return "", nil, invalid("/rejectionTemplates")
		}
		seen[id] = struct{}{}
		templates = append(templates, coreapi.RejectionTemplate{Id: coreapi.Id(id), Title: title, Body: body})
	}
	return policy, templates, nil
}

func editorialTemplatesEqual(a, b []coreapi.RejectionTemplate) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func (s *projectSession) updateProjectEditorialSettings(projectID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if reject := projectAdminGovernance(p); reject != nil {
		return reject, nil
	}
	row, err := s.loadProjectEditorialSettingsRow(projectID, true)
	if err != nil {
		return nil, err
	}
	currentDTO := projectEditorialSettingsDTO(projectID, row)
	currentTag := projectEditorialSettingsETag(currentDTO, row.version)
	if reject := s.checkIfMatchETag(currentTag); reject != nil {
		return reject, nil
	}
	policy, templates, reject := parseProjectEditorialSettingsBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	if row.policy == policy && editorialTemplatesEqual(row.templates, templates) {
		return &projectResponse{status: http.StatusOK, body: currentDTO, etag: currentTag}, nil
	}
	rawTemplates, err := json.Marshal(templates)
	if err != nil {
		return nil, err
	}
	newVersion := randomSecretToken()
	var updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `INSERT INTO project_editorial_settings(project_id,unresolved_annotation_policy,rejection_templates,metadata_version,updated_at)
 VALUES($1,$2,$3::jsonb,$4,clock_timestamp())
 ON CONFLICT (project_id) DO UPDATE SET
  unresolved_annotation_policy=EXCLUDED.unresolved_annotation_policy,
  rejection_templates=EXCLUDED.rejection_templates,
  metadata_version=EXCLUDED.metadata_version,
  updated_at=clock_timestamp()
 RETURNING updated_at`, projectID, policy, string(rawTemplates), newVersion).Scan(&updatedAt)
	if err != nil {
		var pgerr *pgconn.PgError
		if errors.As(err, &pgerr) && pgerr.Code == "23514" {
			return invalid("/rejectionTemplates"), nil
		}
		return nil, err
	}
	next := projectEditorialSettingsRow{policy: policy, templates: templates, version: newVersion, updatedAt: &updatedAt}
	dto := projectEditorialSettingsDTO(projectID, next)
	return &projectResponse{status: http.StatusOK, body: dto, etag: projectEditorialSettingsETag(dto, newVersion)}, nil
}

func (a *API) GetProjectEditorialSettings(ctx context.Context, r coreapi.GetProjectEditorialSettingsRequestObject) (coreapi.GetProjectEditorialSettingsResponseObject, error) {
	return a.projectOperation(ctx, opProjectEditorialSettingsGet, r.ProjectId, r)
}

func (a *API) UpdateProjectEditorialSettings(ctx context.Context, r coreapi.UpdateProjectEditorialSettingsRequestObject) (coreapi.UpdateProjectEditorialSettingsResponseObject, error) {
	return a.projectOperation(ctx, opProjectEditorialSettingsUpdate, r.ProjectId, r)
}

func (p *projectResponse) VisitGetProjectEditorialSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitUpdateProjectEditorialSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

// projectEditorialPolicyTx reads the effective Project policy inside any
// explicit transaction (REST projectSession, DomainRuntime or bulk item).
func projectEditorialPolicyTx(ctx context.Context, tx pgx.Tx, projectID string) (coreapi.UnresolvedAnnotationPolicy, error) {
	var policy string
	err := tx.QueryRow(ctx, `SELECT unresolved_annotation_policy FROM project_editorial_settings WHERE project_id=$1`, projectID).Scan(&policy)
	if errors.Is(err, pgx.ErrNoRows) {
		return coreapi.UnresolvedAnnotationPolicyWarn, nil
	}
	if err != nil {
		return "", err
	}
	switch coreapi.UnresolvedAnnotationPolicy(policy) {
	case coreapi.UnresolvedAnnotationPolicyOff, coreapi.UnresolvedAnnotationPolicyWarn, coreapi.UnresolvedAnnotationPolicyBlock:
		return coreapi.UnresolvedAnnotationPolicy(policy), nil
	default:
		return coreapi.UnresolvedAnnotationPolicyWarn, nil
	}
}

func unresolvedAnnotationCountTx(ctx context.Context, tx pgx.Tx, docID, locale string) (int, error) {
	var count int
	err := tx.QueryRow(ctx, `SELECT count(*)::int FROM document_annotation_threads
 WHERE document_id=$1 AND locale=$2 AND status='open' AND deleted_at IS NULL`, docID, locale).Scan(&count)
	return count, err
}
