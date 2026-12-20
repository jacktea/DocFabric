package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	opDocumentTemplateCategoryList   = "document-template-category-list"
	opDocumentTemplateCategoryCreate = "document-template-category-create"
	opDocumentTemplateCategoryGet    = "document-template-category-get"
	opDocumentTemplateCategoryUpdate = "document-template-category-update"
	opDocumentTemplateCategoryDelete = "document-template-category-delete"
)

type builtinTemplateCategorySpec struct {
	ID        string
	Name      string
	SortOrder int
}

func builtinTemplateCategorySpecs() []builtinTemplateCategorySpec {
	return []builtinTemplateCategorySpec{
		{ID: "prd", Name: "PRD", SortOrder: 0},
		{ID: "sop", Name: "SOP", SortOrder: 1},
		{ID: "postmortem", Name: "故障复盘", SortOrder: 2},
		{ID: "release_notes", Name: "Release Notes", SortOrder: 3},
		{ID: "custom", Name: "自定义", SortOrder: 4},
	}
}

func findBuiltinTemplateCategory(id string) (builtinTemplateCategorySpec, bool) {
	for _, spec := range builtinTemplateCategorySpecs() {
		if spec.ID == id {
			return spec, true
		}
	}
	return builtinTemplateCategorySpec{}, false
}

func isBuiltinTemplateCategoryID(id string) bool {
	_, ok := findBuiltinTemplateCategory(id)
	return ok
}

func builtinTemplateCategoryLabel(id string) string {
	if spec, ok := findBuiltinTemplateCategory(id); ok {
		return spec.Name
	}
	return id
}

func isReservedBuiltinCategoryName(name string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(name))
	if trimmed == "" {
		return false
	}
	for _, spec := range builtinTemplateCategorySpecs() {
		if strings.ToLower(spec.ID) == trimmed || strings.ToLower(spec.Name) == trimmed {
			return true
		}
	}
	return false
}

func (a *API) ListDocumentTemplateCategories(ctx context.Context, r coreapi.ListDocumentTemplateCategoriesRequestObject) (coreapi.ListDocumentTemplateCategoriesResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateCategoryList, r.ProjectId, r)
}

func (a *API) CreateDocumentTemplateCategory(ctx context.Context, r coreapi.CreateDocumentTemplateCategoryRequestObject) (coreapi.CreateDocumentTemplateCategoryResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateCategoryCreate, r.ProjectId, r)
}

func (a *API) GetDocumentTemplateCategory(ctx context.Context, r coreapi.GetDocumentTemplateCategoryRequestObject) (coreapi.GetDocumentTemplateCategoryResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateCategoryGet, r.ProjectId, r)
}

func (a *API) UpdateDocumentTemplateCategory(ctx context.Context, r coreapi.UpdateDocumentTemplateCategoryRequestObject) (coreapi.UpdateDocumentTemplateCategoryResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateCategoryUpdate, r.ProjectId, r)
}

func (a *API) DeleteDocumentTemplateCategory(ctx context.Context, r coreapi.DeleteDocumentTemplateCategoryRequestObject) (coreapi.DeleteDocumentTemplateCategoryResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateCategoryDelete, r.ProjectId, r)
}

func (p *projectResponse) VisitListDocumentTemplateCategoriesResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateDocumentTemplateCategoryResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetDocumentTemplateCategoryResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitUpdateDocumentTemplateCategoryResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteDocumentTemplateCategoryResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func templateCategoryNameConflictProblem() *projectResponse {
	return &projectResponse{status: http.StatusConflict, body: map[string]any{
		"type":    "urn:docfabric:problem:template-category-name-conflict",
		"title":   "Template category name already exists",
		"status":  http.StatusConflict,
		"code":    "TEMPLATE_CATEGORY_NAME_CONFLICT",
		"traceId": newTraceID(),
	}}
}

func builtinTemplateCategoryReadOnlyProblem() *projectResponse {
	return &projectResponse{status: http.StatusConflict, body: map[string]any{
		"type":    "urn:docfabric:problem:builtin-template-category-read-only",
		"title":   "Builtin template category is read-only",
		"status":  http.StatusConflict,
		"code":    "BUILTIN_TEMPLATE_CATEGORY_READ_ONLY",
		"traceId": newTraceID(),
	}}
}

func templateCategoryNameConflictFromError(err error) *projectResponse {
	var pgerr *pgconn.PgError
	if errors.As(err, &pgerr) && pgerr.ConstraintName == "document_template_categories_project_name_uidx" {
		return templateCategoryNameConflictProblem()
	}
	return nil
}

type documentTemplateCategoryRow struct {
	id             string
	organizationID string
	projectID      string
	name           string
	sortOrder      int
	version        string
	createdAt      time.Time
	updatedAt      time.Time
}

func documentTemplateCategoryDTO(row documentTemplateCategoryRow, templateCount int) coreapi.DocumentTemplateCategoryItem {
	return coreapi.DocumentTemplateCategoryItem{
		CategoryId:    coreapi.Id(row.id),
		ProjectId:     coreapi.Id(row.projectID),
		Name:          row.name,
		Source:        coreapi.DocumentTemplateCategorySourceProject,
		SortOrder:     row.sortOrder,
		TemplateCount: templateCount,
		CreatedAt:     row.createdAt.UTC(),
		UpdatedAt:     row.updatedAt.UTC(),
	}
}

func builtinTemplateCategoryDTO(projectID string, spec builtinTemplateCategorySpec, templateCount int) coreapi.DocumentTemplateCategoryItem {
	return coreapi.DocumentTemplateCategoryItem{
		CategoryId:    coreapi.Id(spec.ID),
		ProjectId:     coreapi.Id(projectID),
		Name:          spec.Name,
		Source:        coreapi.DocumentTemplateCategorySourceBuiltin,
		SortOrder:     spec.SortOrder,
		TemplateCount: templateCount,
		CreatedAt:     builtinTemplateTimestamp,
		UpdatedAt:     builtinTemplateTimestamp,
	}
}

func documentTemplateCategoryETag(dto coreapi.DocumentTemplateCategoryItem, version string) string {
	// Strip dynamic templateCount so creating/deleting templates in this category
	// never invalidates an open category manager's If-Match precondition.
	basis := dto
	basis.TemplateCount = 0
	return `"` + etagFromJSON(version, basis) + `"`
}

func normalizeTemplateCategoryName(raw string) (string, *projectResponse) {
	if !utf8.ValidString(raw) || strings.ContainsRune(raw, 0) {
		return "", invalid("/name")
	}
	name := strings.TrimSpace(raw)
	runeLen := utf8.RuneCountInString(name)
	if runeLen < 1 || runeLen > 60 {
		return "", invalid("/name")
	}
	return name, nil
}

func parseTemplateCategoryBody(body map[string]json.RawMessage) (name string, sortOrder int, hasSortOrder bool, reject *projectResponse) {
	for key := range body {
		if key != "name" && key != "sortOrder" {
			return "", 0, false, invalid("/" + key)
		}
	}
	rawName, ok := body["name"]
	if !ok {
		return "", 0, false, invalid("/name")
	}
	var rawNameStr string
	if json.Unmarshal(rawName, &rawNameStr) != nil {
		return "", 0, false, invalid("/name")
	}
	name, reject = normalizeTemplateCategoryName(rawNameStr)
	if reject != nil {
		return "", 0, false, reject
	}
	if rawOrder, has := body["sortOrder"]; has {
		var order int64
		if json.Unmarshal(rawOrder, &order) != nil || order < 0 || order > 2147483647 {
			return "", 0, false, invalid("/sortOrder")
		}
		sortOrder = int(order)
		hasSortOrder = true
	}
	return name, sortOrder, hasSortOrder, nil
}

func (s *projectSession) countVisibleTemplatesByCategory(projectID string) (map[string]int, error) {
	counts := make(map[string]int)
	for _, spec := range builtinTemplateSpecs() {
		counts[spec.Category]++
	}
	rows, err := s.tx.Query(s.ctx, spaceRolesCTE("$1", "$2")+`
 SELECT t.category, COUNT(*)::int
 FROM document_templates t
 WHERE t.project_id=$1
   AND (t.space_id IS NULL OR EXISTS (
     SELECT 1 FROM space_roles sr WHERE sr.space_id=t.space_id AND COALESCE(sr.role,'')<>''
   ))
 GROUP BY t.category`, projectID, s.principal)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var cat string
		var n int
		if err := rows.Scan(&cat, &n); err != nil {
			return nil, err
		}
		counts[cat] += n
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return counts, nil
}

func (s *projectSession) readTemplateCategoryRow(projectID, categoryID string, forUpdate bool) (documentTemplateCategoryRow, *projectResponse, error) {
	var row documentTemplateCategoryRow
	if !idPattern.MatchString(categoryID) {
		return row, invalid("/categoryId"), nil
	}
	query := `SELECT id,organization_id,project_id,name,sort_order,metadata_version,created_at,updated_at
 FROM document_template_categories WHERE id=$1 AND project_id=$2`
	if forUpdate {
		query += ` FOR UPDATE`
	}
	err := s.tx.QueryRow(s.ctx, query, categoryID, projectID).Scan(
		&row.id, &row.organizationID, &row.projectID, &row.name, &row.sortOrder, &row.version, &row.createdAt, &row.updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return row, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return row, nil, err
	}
	return row, nil, nil
}

func (s *projectSession) listDocumentTemplateCategories(projectID string) (*projectResponse, error) {
	if _, _, reject, err := s.loadProject(projectID, false); reject != nil || err != nil {
		return reject, err
	}
	counts, err := s.countVisibleTemplatesByCategory(projectID)
	if err != nil {
		return nil, err
	}
	items := make([]coreapi.DocumentTemplateCategoryItem, 0, 8)
	for _, spec := range builtinTemplateCategorySpecs() {
		items = append(items, builtinTemplateCategoryDTO(projectID, spec, counts[spec.ID]))
	}
	rows, err := s.tx.Query(s.ctx, `SELECT id,organization_id,project_id,name,sort_order,metadata_version,created_at,updated_at
 FROM document_template_categories WHERE project_id=$1 ORDER BY sort_order ASC, id COLLATE "C" ASC`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var row documentTemplateCategoryRow
		if err := rows.Scan(&row.id, &row.organizationID, &row.projectID, &row.name, &row.sortOrder, &row.version, &row.createdAt, &row.updatedAt); err != nil {
			return nil, err
		}
		items = append(items, documentTemplateCategoryDTO(row, counts[row.id]))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: coreapi.DocumentTemplateCategoryList{Items: items}}, nil
}

func (s *projectSession) getDocumentTemplateCategory(projectID, categoryID string) (*projectResponse, error) {
	if _, _, reject, err := s.loadProject(projectID, false); reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(categoryID) {
		return invalid("/categoryId"), nil
	}
	counts, err := s.countVisibleTemplatesByCategory(projectID)
	if err != nil {
		return nil, err
	}
	if spec, ok := findBuiltinTemplateCategory(categoryID); ok {
		dto := builtinTemplateCategoryDTO(projectID, spec, counts[spec.ID])
		return &projectResponse{status: http.StatusOK, body: dto, etag: documentTemplateCategoryETag(dto, "builtin-cat:"+spec.ID)}, nil
	}
	row, reject, err := s.readTemplateCategoryRow(projectID, categoryID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	dto := documentTemplateCategoryDTO(row, counts[row.id])
	return &projectResponse{status: http.StatusOK, body: dto, etag: documentTemplateCategoryETag(dto, row.version)}, nil
}

func (s *projectSession) createDocumentTemplateCategory(projectID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	name, sortOrder, hasSortOrder, reject := parseTemplateCategoryBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	if isReservedBuiltinCategoryName(name) {
		return templateCategoryNameConflictProblem(), nil
	}
	if !hasSortOrder {
		var maxOrder int
		if err := s.tx.QueryRow(s.ctx, `SELECT COALESCE(MAX(sort_order), 9)::int FROM document_template_categories WHERE project_id=$1`, projectID).Scan(&maxOrder); err != nil {
			return nil, err
		}
		sortOrder = maxOrder + 1
	}
	if err := s.setAuditOperation(opDocumentTemplateCategoryCreate); err != nil {
		return nil, err
	}
	id := newEntityID("tcat")
	version := randomSecretToken()
	var createdAt, updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `INSERT INTO document_template_categories(
 id,organization_id,project_id,name,sort_order,metadata_version)
 VALUES($1,$2,$3,$4,$5,$6)
 RETURNING created_at,updated_at`,
		id, p.OrganizationId, p.ProjectId, name, sortOrder, version).Scan(&createdAt, &updatedAt)
	if err != nil {
		if conflict := templateCategoryNameConflictFromError(err); conflict != nil {
			return conflict, nil
		}
		return nil, err
	}
	row := documentTemplateCategoryRow{
		id: id, organizationID: p.OrganizationId, projectID: p.ProjectId,
		name: name, sortOrder: sortOrder, version: version,
		createdAt: createdAt, updatedAt: updatedAt,
	}
	dto := documentTemplateCategoryDTO(row, 0)
	return &projectResponse{status: http.StatusCreated, body: dto, etag: documentTemplateCategoryETag(dto, version)}, nil
}

func (s *projectSession) updateDocumentTemplateCategory(projectID, categoryID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(categoryID) {
		return invalid("/categoryId"), nil
	}
	if isBuiltinTemplateCategoryID(categoryID) {
		return builtinTemplateCategoryReadOnlyProblem(), nil
	}
	if !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	row, reject, err := s.readTemplateCategoryRow(projectID, categoryID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	counts, err := s.countVisibleTemplatesByCategory(projectID)
	if err != nil {
		return nil, err
	}
	currentDTO := documentTemplateCategoryDTO(row, counts[row.id])
	if reject := s.checkIfMatchETag(documentTemplateCategoryETag(currentDTO, row.version)); reject != nil {
		return reject, nil
	}
	name, sortOrder, hasSortOrder, reject := parseTemplateCategoryBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	if isReservedBuiltinCategoryName(name) {
		return templateCategoryNameConflictProblem(), nil
	}
	nextOrder := row.sortOrder
	if hasSortOrder {
		nextOrder = sortOrder
	}
	if err := s.setAuditOperation(opDocumentTemplateCategoryUpdate); err != nil {
		return nil, err
	}
	version := randomSecretToken()
	var updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `UPDATE document_template_categories
 SET name=$2,sort_order=$3,metadata_version=$4,updated_at=clock_timestamp()
 WHERE id=$1 RETURNING updated_at`,
		row.id, name, nextOrder, version).Scan(&updatedAt)
	if err != nil {
		if conflict := templateCategoryNameConflictFromError(err); conflict != nil {
			return conflict, nil
		}
		return nil, err
	}
	row.name, row.sortOrder, row.version, row.updatedAt = name, nextOrder, version, updatedAt
	dto := documentTemplateCategoryDTO(row, counts[row.id])
	return &projectResponse{status: http.StatusOK, body: dto, etag: documentTemplateCategoryETag(dto, version)}, nil
}

func (s *projectSession) deleteDocumentTemplateCategory(projectID, categoryID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(categoryID) {
		return invalid("/categoryId"), nil
	}
	if isBuiltinTemplateCategoryID(categoryID) {
		return builtinTemplateCategoryReadOnlyProblem(), nil
	}
	if !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	row, reject, err := s.readTemplateCategoryRow(projectID, categoryID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	counts, err := s.countVisibleTemplatesByCategory(projectID)
	if err != nil {
		return nil, err
	}
	currentDTO := documentTemplateCategoryDTO(row, counts[row.id])
	if reject := s.checkIfMatchETag(documentTemplateCategoryETag(currentDTO, row.version)); reject != nil {
		return reject, nil
	}
	if err := s.setAuditOperation(opDocumentTemplateCategoryDelete); err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE document_templates
 SET category='custom',custom_category_id=NULL,metadata_version=$3,updated_at=clock_timestamp()
 WHERE project_id=$1 AND custom_category_id=$2`, projectID, row.id, randomSecretToken()); err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `DELETE FROM document_template_categories WHERE id=$1`, row.id); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusNoContent}, nil
}
