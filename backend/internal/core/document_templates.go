package core

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/nativepkg"
	"github.com/oapi-codegen/nullable"
)

const (
	opDocumentTemplateList           = "document-template-list"
	opDocumentTemplateCreate         = "document-template-create"
	opDocumentTemplateGet            = "document-template-get"
	opDocumentTemplateUpdate         = "document-template-update"
	opDocumentTemplateDelete         = "document-template-delete"
	opDocumentTemplateCreateDocument = "document-template-create-document"
	opDocumentTemplateSaveAs         = "document-template-save-as"
	opDocumentTemplateExport         = "document-template-export"
	opDocumentTemplateImport         = "document-template-import"

	templateCreatedEventOp = "document-template-create"
)

func (a *API) ListDocumentTemplates(ctx context.Context, r coreapi.ListDocumentTemplatesRequestObject) (coreapi.ListDocumentTemplatesResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateList, r.ProjectId, r)
}

func (a *API) CreateDocumentTemplate(ctx context.Context, r coreapi.CreateDocumentTemplateRequestObject) (coreapi.CreateDocumentTemplateResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateCreate, r.ProjectId, r)
}

func (a *API) GetDocumentTemplate(ctx context.Context, r coreapi.GetDocumentTemplateRequestObject) (coreapi.GetDocumentTemplateResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateGet, r.ProjectId, r)
}

func (a *API) UpdateDocumentTemplate(ctx context.Context, r coreapi.UpdateDocumentTemplateRequestObject) (coreapi.UpdateDocumentTemplateResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateUpdate, r.ProjectId, r)
}

func (a *API) DeleteDocumentTemplate(ctx context.Context, r coreapi.DeleteDocumentTemplateRequestObject) (coreapi.DeleteDocumentTemplateResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateDelete, r.ProjectId, r)
}

func (a *API) CreateDocumentFromTemplate(ctx context.Context, r coreapi.CreateDocumentFromTemplateRequestObject) (coreapi.CreateDocumentFromTemplateResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateCreateDocument, r.ProjectId, r)
}

func (a *API) SaveDocumentAsTemplate(ctx context.Context, r coreapi.SaveDocumentAsTemplateRequestObject) (coreapi.SaveDocumentAsTemplateResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateSaveAs, r.DocumentId, r)
}

func (a *API) ExportDocumentTemplatePackage(ctx context.Context, r coreapi.ExportDocumentTemplatePackageRequestObject) (coreapi.ExportDocumentTemplatePackageResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateExport, r.ProjectId, r)
}

func (a *API) ImportDocumentTemplatePackage(ctx context.Context, r coreapi.ImportDocumentTemplatePackageRequestObject) (coreapi.ImportDocumentTemplatePackageResponseObject, error) {
	return a.projectOperation(ctx, opDocumentTemplateImport, r.ProjectId, r)
}

func (p *projectResponse) VisitListDocumentTemplatesResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateDocumentTemplateResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetDocumentTemplateResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitUpdateDocumentTemplateResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteDocumentTemplateResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateDocumentFromTemplateResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitSaveDocumentAsTemplateResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitExportDocumentTemplatePackageResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitImportDocumentTemplatePackageResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func templateNameConflictProblem() *projectResponse {
	return &projectResponse{status: http.StatusConflict, body: map[string]any{
		"type":    "urn:docfabric:problem:template-name-conflict",
		"title":   "Template name already exists",
		"status":  http.StatusConflict,
		"code":    "TEMPLATE_NAME_CONFLICT",
		"traceId": newTraceID(),
	}}
}

func builtinTemplateReadOnlyProblem() *projectResponse {
	return &projectResponse{status: http.StatusConflict, body: map[string]any{
		"type":    "urn:docfabric:problem:builtin-template-read-only",
		"title":   "Builtin template is read-only",
		"status":  http.StatusConflict,
		"code":    "BUILTIN_TEMPLATE_READ_ONLY",
		"traceId": newTraceID(),
	}}
}

func validTemplateCategory(value string) bool {
	return idPattern.MatchString(value)
}

func (s *projectSession) resolveTemplateCategoryForProject(projectID, rawCategory string) (string, *string, string, *projectResponse, error) {
	cat := strings.TrimSpace(rawCategory)
	if cat == "" {
		return "custom", nil, builtinTemplateCategoryLabel("custom"), nil, nil
	}
	if !validTemplateCategory(cat) {
		return "", nil, "", invalid("/category"), nil
	}
	if isBuiltinTemplateCategoryID(cat) {
		return cat, nil, builtinTemplateCategoryLabel(cat), nil, nil
	}
	var id, name string
	err := s.tx.QueryRow(s.ctx, `SELECT id,name FROM document_template_categories WHERE project_id=$1 AND id=$2`, projectID, cat).Scan(&id, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, "", invalid("/category"), nil
	}
	if err != nil {
		return "", nil, "", nil, err
	}
	return id, &id, name, nil, nil
}

func (s *projectSession) resolveImportedTemplateCategory(projectID string, opts templateImportOptions, manifestMeta *nativepkg.TemplateMeta) (string, *string, string, *projectResponse, error) {
	if opts.category != nil {
		return s.resolveTemplateCategoryForProject(projectID, *opts.category)
	}
	if manifestMeta == nil {
		return "custom", nil, builtinTemplateCategoryLabel("custom"), nil, nil
	}
	candidate := strings.TrimSpace(manifestMeta.Category)
	if candidate == "" {
		return "custom", nil, builtinTemplateCategoryLabel("custom"), nil, nil
	}
	if isBuiltinTemplateCategoryID(candidate) {
		return candidate, nil, builtinTemplateCategoryLabel(candidate), nil, nil
	}
	var id, name string
	err := s.tx.QueryRow(s.ctx, `SELECT id,name FROM document_template_categories
 WHERE project_id=$1 AND (id=$2 OR lower(name)=lower($2))
 ORDER BY (id=$2) DESC, id COLLATE "C" ASC LIMIT 1`, projectID, candidate).Scan(&id, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return "custom", nil, builtinTemplateCategoryLabel("custom"), nil, nil
	}
	if err != nil {
		return "", nil, "", nil, err
	}
	return id, &id, name, nil, nil
}

func normalizeTemplateName(raw string) (string, *projectResponse) {
	if !utf8.ValidString(raw) || strings.ContainsRune(raw, 0) {
		return "", invalid("/name")
	}
	name := strings.TrimSpace(raw)
	runeLen := utf8.RuneCountInString(name)
	if runeLen < 1 || runeLen > 120 {
		return "", invalid("/name")
	}
	return name, nil
}

func validateTemplateText(raw string, maxRunes int, pointer string) (string, *projectResponse) {
	if !utf8.ValidString(raw) || strings.ContainsRune(raw, 0) || utf8.RuneCountInString(raw) > maxRunes {
		return "", invalid(pointer)
	}
	return raw, nil
}

func validateTemplateLocale(raw string, pointer string) (string, *projectResponse) {
	if !localePattern.MatchString(raw) {
		return "", invalid(pointer)
	}
	return normalizeLocale(raw), nil
}

func validateTemplateAudience(raw string, pointer string) (string, *projectResponse) {
	if !audienceAllowed(raw) {
		return "", invalid(pointer)
	}
	return raw, nil
}

func parseTemplateBody(raw json.RawMessage, pointer string) (map[string]any, *projectResponse) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, invalid(pointer)
	}
	var decoded any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return nil, invalid(pointer)
	}
	normalized := normalizeKDoc(decoded)
	body, ok := normalized.(map[string]any)
	if !ok {
		return nil, invalid(pointer)
	}
	if verdict, _ := documentValidator.Validate(body); verdict != kdoc.VerdictValid {
		return nil, invalid(pointer)
	}
	transfer.NormalizeKDocArrays(body)
	return body, nil
}

type documentTemplateRow struct {
	id               string
	organizationID   string
	projectID        string
	spaceID          *string
	name             string
	description      string
	category         string
	customCategoryID *string
	categoryName     string
	locale           string
	defaultAudience  string
	titlePattern     string
	body             []byte
	version          string
	createdBy        *string
	createdAt        time.Time
	updatedAt        time.Time
	scopeRole        string
}

const selectDocumentTemplate = `SELECT t.id,t.organization_id,t.project_id,t.space_id,t.name,t.description,t.category,t.custom_category_id,
 COALESCE(c.name,''),t.locale::text,
 t.default_audience::text,t.title_pattern,t.body,t.metadata_version,t.created_by_user_id,t.created_at,t.updated_at,
 CASE WHEN t.space_id IS NULL THEN '' ELSE COALESCE(core_space_role(t.space_id,$2),'') END
 FROM document_templates t
 LEFT JOIN document_template_categories c ON c.project_id=t.project_id AND c.id=t.custom_category_id`

func scanDocumentTemplate(row pgx.Row) (documentTemplateRow, error) {
	var r documentTemplateRow
	err := row.Scan(&r.id, &r.organizationID, &r.projectID, &r.spaceID, &r.name, &r.description, &r.category,
		&r.customCategoryID, &r.categoryName,
		&r.locale, &r.defaultAudience, &r.titlePattern, &r.body, &r.version, &r.createdBy, &r.createdAt, &r.updatedAt, &r.scopeRole)
	return r, err
}

func (s *projectSession) readTemplateRow(projectID, templateID string, forUpdate bool) (documentTemplateRow, *projectResponse, error) {
	var row documentTemplateRow
	if !idPattern.MatchString(templateID) {
		return row, invalid("/templateId"), nil
	}
	query := selectDocumentTemplate + ` WHERE t.id=$1 AND t.project_id=$3`
	if forUpdate {
		query += ` FOR UPDATE OF t`
	}
	row, err := scanDocumentTemplate(s.tx.QueryRow(s.ctx, query, templateID, s.principal, projectID))
	if errors.Is(err, pgx.ErrNoRows) {
		return row, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return row, nil, err
	}
	return row, nil, nil
}

func (s *projectSession) loadReadableTemplateRow(projectID, templateID string) (documentTemplateRow, *projectResponse, error) {
	row, reject, err := s.readTemplateRow(projectID, templateID, false)
	if reject != nil || err != nil {
		return row, reject, err
	}
	if row.spaceID != nil && row.scopeRole == "" {
		return documentTemplateRow{}, problem("NOT_FOUND"), nil
	}
	return row, nil, nil
}

func documentTemplateETag(dto coreapi.DocumentTemplate, version string) string {
	// Canonicalize nested union bytes (KDocBlock RawMessage) and strip joined
	// display label / import warnings so renaming a category never breaks an
	// open template editor's If-Match precondition.
	basis := dto
	basis.CategoryName = nil
	basis.Warnings = nil
	canonical, err := canonicalJSONBytes(basis)
	if err != nil {
		return `"` + digest(version+"!unencodable") + `"`
	}
	return `"` + digest(version+"|"+string(canonical)) + `"`
}

func nullableTemplateID(value *string) nullable.Nullable[coreapi.NullableId] {
	if value == nil || *value == "" {
		return nullable.NewNullNullable[coreapi.NullableId]()
	}
	return nullable.NewNullableWithValue(coreapi.NullableId(*value))
}

func templateBodyMap(row documentTemplateRow) (map[string]any, error) {
	var body map[string]any
	if err := json.Unmarshal(row.body, &body); err != nil {
		return nil, err
	}
	transfer.NormalizeKDocArrays(body)
	return body, nil
}

func templateDTOFromRow(row documentTemplateRow) (coreapi.DocumentTemplate, error) {
	var body coreapi.EditorialKDoc
	if err := json.Unmarshal(row.body, &body); err != nil {
		return coreapi.DocumentTemplate{}, err
	}
	source := coreapi.DocumentTemplateSourceProject
	if row.spaceID != nil {
		source = coreapi.DocumentTemplateSourceSpace
	}
	var createdBy nullable.Nullable[coreapi.NullableId]
	if row.createdBy != nil {
		createdBy = nullable.NewNullableWithValue(coreapi.NullableId(*row.createdBy))
	} else {
		createdBy = nullable.NewNullNullable[coreapi.NullableId]()
	}
	categoryLabel := row.categoryName
	if categoryLabel == "" {
		categoryLabel = builtinTemplateCategoryLabel(row.category)
	}
	return coreapi.DocumentTemplate{
		TemplateId:      coreapi.Id(row.id),
		ProjectId:       coreapi.Id(row.projectID),
		SpaceId:         nullableTemplateID(row.spaceID),
		Name:            row.name,
		Description:     row.description,
		Category:        coreapi.DocumentTemplateCategory(row.category),
		CategoryName:    &categoryLabel,
		Locale:          coreapi.Locale(row.locale),
		DefaultAudience: coreapi.Audience(row.defaultAudience),
		TitlePattern:    row.titlePattern,
		Source:          source,
		Body:            body,
		CreatedByUserId: createdBy,
		CreatedAt:       row.createdAt.UTC(),
		UpdatedAt:       row.updatedAt.UTC(),
	}, nil
}

func templateSummaryFromRow(row documentTemplateRow) coreapi.DocumentTemplateSummary {
	var createdBy nullable.Nullable[coreapi.NullableId]
	if row.createdBy != nil {
		createdBy = nullable.NewNullableWithValue(coreapi.NullableId(*row.createdBy))
	} else {
		createdBy = nullable.NewNullNullable[coreapi.NullableId]()
	}
	source := coreapi.DocumentTemplateSourceProject
	if row.spaceID != nil {
		source = coreapi.DocumentTemplateSourceSpace
	}
	categoryLabel := row.categoryName
	if categoryLabel == "" {
		categoryLabel = builtinTemplateCategoryLabel(row.category)
	}
	return coreapi.DocumentTemplateSummary{
		TemplateId:      coreapi.Id(row.id),
		ProjectId:       coreapi.Id(row.projectID),
		SpaceId:         nullableTemplateID(row.spaceID),
		Name:            row.name,
		Description:     row.description,
		Category:        coreapi.DocumentTemplateCategory(row.category),
		CategoryName:    &categoryLabel,
		Locale:          coreapi.Locale(row.locale),
		DefaultAudience: coreapi.Audience(row.defaultAudience),
		TitlePattern:    row.titlePattern,
		Source:          source,
		CreatedByUserId: createdBy,
		CreatedAt:       row.createdAt.UTC(),
		UpdatedAt:       row.updatedAt.UTC(),
	}
}

func builtinTemplateDTO(projectID string, spec builtinTemplateSpec) (coreapi.DocumentTemplate, error) {
	body, err := source.ToCoreAPIKDoc(spec.Body())
	if err != nil {
		return coreapi.DocumentTemplate{}, err
	}
	categoryLabel := builtinTemplateCategoryLabel(spec.Category)
	return coreapi.DocumentTemplate{
		TemplateId:      coreapi.Id(spec.ID),
		ProjectId:       coreapi.Id(projectID),
		SpaceId:         nullable.NewNullNullable[coreapi.NullableId](),
		Name:            spec.Name,
		Description:     spec.Description,
		Category:        coreapi.DocumentTemplateCategory(spec.Category),
		CategoryName:    &categoryLabel,
		Locale:          coreapi.Locale(spec.Locale),
		DefaultAudience: coreapi.Audience(spec.Audience),
		TitlePattern:    spec.TitlePattern,
		Source:          coreapi.DocumentTemplateSourceBuiltin,
		Body:            body,
		CreatedByUserId: nullable.NewNullNullable[coreapi.NullableId](),
		CreatedAt:       builtinTemplateTimestamp,
		UpdatedAt:       builtinTemplateTimestamp,
	}, nil
}

func builtinTemplateSummary(projectID string, spec builtinTemplateSpec) coreapi.DocumentTemplateSummary {
	categoryLabel := builtinTemplateCategoryLabel(spec.Category)
	return coreapi.DocumentTemplateSummary{
		TemplateId:      coreapi.Id(spec.ID),
		ProjectId:       coreapi.Id(projectID),
		SpaceId:         nullable.NewNullNullable[coreapi.NullableId](),
		Name:            spec.Name,
		Description:     spec.Description,
		Category:        coreapi.DocumentTemplateCategory(spec.Category),
		CategoryName:    &categoryLabel,
		Locale:          coreapi.Locale(spec.Locale),
		DefaultAudience: coreapi.Audience(spec.Audience),
		TitlePattern:    spec.TitlePattern,
		Source:          coreapi.DocumentTemplateSourceBuiltin,
		CreatedByUserId: nullable.NewNullNullable[coreapi.NullableId](),
		CreatedAt:       builtinTemplateTimestamp,
		UpdatedAt:       builtinTemplateTimestamp,
	}
}

func templateNameConflictFromError(err error) *projectResponse {
	var pgerr *pgconn.PgError
	if errors.As(err, &pgerr) && (pgerr.ConstraintName == "document_templates_project_name_uidx" ||
		pgerr.ConstraintName == "document_templates_space_name_uidx") {
		return templateNameConflictProblem()
	}
	return nil
}

type templateWriteInput struct {
	spaceID         *string
	name            string
	description     string
	category        string
	locale          string
	defaultAudience string
	titlePattern    string
	body            map[string]any
}

type templateCommonFields struct {
	name            string
	description     string
	category        string
	locale          string
	defaultAudience string
	hasAudience     bool
	titlePattern    string
}

func parseTemplateCommonFields(body map[string]json.RawMessage, requireAll bool) (templateCommonFields, *projectResponse) {
	var out templateCommonFields
	if requireAll {
		for _, key := range []string{"name", "description", "category", "locale", "defaultAudience", "titlePattern"} {
			if _, ok := body[key]; !ok {
				return out, invalid("/" + key)
			}
		}
	}
	rawName, ok := body["name"]
	if !ok {
		return out, invalid("/name")
	}
	var name string
	if json.Unmarshal(rawName, &name) != nil {
		return out, invalid("/name")
	}
	var reject *projectResponse
	if out.name, reject = normalizeTemplateName(name); reject != nil {
		return out, reject
	}
	rawLocale, ok := body["locale"]
	if !ok || string(rawLocale) == "null" {
		return out, invalid("/locale")
	}
	var locale string
	if json.Unmarshal(rawLocale, &locale) != nil {
		return out, invalid("/locale")
	}
	if out.locale, reject = validateTemplateLocale(locale, "/locale"); reject != nil {
		return out, reject
	}
	out.category = "custom"
	if raw, has := body["category"]; has && (requireAll || string(raw) != "null") {
		var category string
		if json.Unmarshal(raw, &category) != nil || !validTemplateCategory(category) {
			return out, invalid("/category")
		}
		out.category = category
	}
	if raw, has := body["defaultAudience"]; has && (requireAll || string(raw) != "null") {
		var audience string
		if json.Unmarshal(raw, &audience) != nil {
			return out, invalid("/defaultAudience")
		}
		if out.defaultAudience, reject = validateTemplateAudience(audience, "/defaultAudience"); reject != nil {
			return out, reject
		}
		out.hasAudience = true
	}
	if raw, has := body["description"]; has && (requireAll || string(raw) != "null") {
		var description string
		if json.Unmarshal(raw, &description) != nil {
			return out, invalid("/description")
		}
		if out.description, reject = validateTemplateText(description, 500, "/description"); reject != nil {
			return out, reject
		}
	}
	if raw, has := body["titlePattern"]; has && (requireAll || string(raw) != "null") {
		var pattern string
		if json.Unmarshal(raw, &pattern) != nil {
			return out, invalid("/titlePattern")
		}
		if out.titlePattern, reject = validateTemplateText(pattern, 200, "/titlePattern"); reject != nil {
			return out, reject
		}
	}
	return out, nil
}

func parseCreateTemplateBody(body map[string]json.RawMessage) (templateWriteInput, *projectResponse) {
	var in templateWriteInput
	allowed := map[string]bool{
		"spaceId": true, "name": true, "description": true, "category": true,
		"locale": true, "defaultAudience": true, "titlePattern": true, "body": true,
	}
	for key := range body {
		if !allowed[key] {
			return in, invalid("/" + key)
		}
	}
	common, reject := parseTemplateCommonFields(body, false)
	if reject != nil {
		return in, reject
	}
	rawBody, ok := body["body"]
	if !ok {
		return in, invalid("/body")
	}
	if in.body, reject = parseTemplateBody(rawBody, "/body"); reject != nil {
		return in, reject
	}
	in.name = common.name
	in.description = common.description
	in.category = common.category
	in.locale = common.locale
	in.defaultAudience = "Internal"
	if common.hasAudience {
		in.defaultAudience = common.defaultAudience
	}
	in.titlePattern = common.titlePattern
	if raw, has := body["spaceId"]; has && string(raw) != "null" {
		var spaceID string
		if json.Unmarshal(raw, &spaceID) != nil || !idPattern.MatchString(spaceID) {
			return in, invalid("/spaceId")
		}
		in.spaceID = &spaceID
	}
	return in, nil
}

func parseReplaceTemplateBody(body map[string]json.RawMessage) (templateWriteInput, *projectResponse) {
	var in templateWriteInput
	allowed := map[string]bool{
		"name": true, "description": true, "category": true,
		"locale": true, "defaultAudience": true, "titlePattern": true, "body": true,
	}
	for key := range body {
		if !allowed[key] {
			return in, invalid("/" + key)
		}
	}
	common, reject := parseTemplateCommonFields(body, true)
	if reject != nil {
		return in, reject
	}
	rawBody, ok := body["body"]
	if !ok {
		return in, invalid("/body")
	}
	if in.body, reject = parseTemplateBody(rawBody, "/body"); reject != nil {
		return in, reject
	}
	in.name = common.name
	in.description = common.description
	in.category = common.category
	in.locale = common.locale
	in.defaultAudience = common.defaultAudience
	in.titlePattern = common.titlePattern
	return in, nil
}

func (s *projectSession) authorizeTemplateWriteScope(p coreapi.Project, projectID string, spaceID *string) (string, *spaceRow, *projectResponse, error) {
	if spaceID == nil {
		if !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("edit")) {
			return "", nil, problem("FORBIDDEN"), nil
		}
		if p.Lifecycle == "archived" {
			return "", nil, problem("ARCHIVED"), nil
		}
		return string(p.Authorization.Role), nil, nil, nil
	}
	space, reject, err := s.loadSpace(*spaceID, projectID, true)
	if reject != nil || err != nil {
		return "", nil, reject, err
	}
	if !slices.Contains(actionsFor(space.role), coreapi.PermissionAction("edit")) {
		return "", nil, problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || space.lifecycle == "archived" {
		return "", nil, problem("ARCHIVED"), nil
	}
	return space.role, &space, nil, nil
}

func (s *projectSession) insertDocumentTemplate(p coreapi.Project, spaceID *string, in templateWriteInput, body map[string]any, auditOp string) (*projectResponse, error) {
	resolvedCategory, customCategoryID, categoryName, reject, err := s.resolveTemplateCategoryForProject(p.ProjectId, in.category)
	if reject != nil || err != nil {
		return reject, err
	}
	bodyRaw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	if auditOp != "" {
		if err := s.setAuditOperation(auditOp); err != nil {
			return nil, err
		}
	}
	id := newEntityID("tpl")
	version := randomSecretToken()
	var createdAt, updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `INSERT INTO document_templates(
 id,organization_id,project_id,space_id,name,description,category,custom_category_id,locale,default_audience,title_pattern,body,metadata_version,created_by_user_id)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)
 RETURNING created_at,updated_at`,
		id, p.OrganizationId, p.ProjectId, spaceID, in.name, in.description, resolvedCategory, customCategoryID, in.locale,
		in.defaultAudience, in.titlePattern, string(bodyRaw), version, s.principal).Scan(&createdAt, &updatedAt)
	if err != nil {
		if conflict := templateNameConflictFromError(err); conflict != nil {
			return conflict, nil
		}
		return nil, err
	}
	row := documentTemplateRow{
		id: id, organizationID: p.OrganizationId, projectID: p.ProjectId, spaceID: spaceID,
		name: in.name, description: in.description, category: resolvedCategory, customCategoryID: customCategoryID, categoryName: categoryName, locale: in.locale,
		defaultAudience: in.defaultAudience, titlePattern: in.titlePattern, body: bodyRaw,
		version: version, createdBy: &s.principal, createdAt: createdAt, updatedAt: updatedAt,
	}
	dto, err := templateDTOFromRow(row)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: dto, etag: documentTemplateETag(dto, version)}, nil
}

func (s *projectSession) createDocumentTemplate(projectID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	in, reject := parseCreateTemplateBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	if _, _, reject, err = s.authorizeTemplateWriteScope(p, projectID, in.spaceID); reject != nil || err != nil {
		return reject, err
	}
	return s.insertDocumentTemplate(p, in.spaceID, in, in.body, templateCreatedEventOp)
}

func (s *projectSession) getDocumentTemplate(projectID, templateID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	_ = p
	if !idPattern.MatchString(templateID) {
		return invalid("/templateId"), nil
	}
	if spec, ok := findBuiltinTemplate(templateID); ok {
		dto, err := builtinTemplateDTO(projectID, spec)
		if err != nil {
			return nil, err
		}
		return &projectResponse{status: http.StatusOK, body: dto, etag: documentTemplateETag(dto, "builtin:"+spec.ID)}, nil
	}
	row, reject, err := s.loadReadableTemplateRow(projectID, templateID)
	if reject != nil || err != nil {
		return reject, err
	}
	dto, err := templateDTOFromRow(row)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: dto, etag: documentTemplateETag(dto, row.version)}, nil
}

func (s *projectSession) lockCustomTemplate(projectID, templateID string, p coreapi.Project) (documentTemplateRow, *spaceRow, string, *projectResponse, error) {
	row, reject, err := s.readTemplateRow(projectID, templateID, false)
	if reject != nil || err != nil {
		return row, nil, "", reject, err
	}
	var space *spaceRow
	scopeRole := string(p.Authorization.Role)
	if row.spaceID != nil {
		lockedSpace, reject, err := s.loadSpace(*row.spaceID, projectID, true)
		if reject != nil || err != nil {
			return row, nil, "", reject, err
		}
		space = &lockedSpace
		scopeRole = lockedSpace.role
	}
	locked, reject, err := s.readTemplateRow(projectID, templateID, true)
	if reject != nil || err != nil {
		return row, space, scopeRole, reject, err
	}
	if locked.spaceID != nil && (space == nil || space.role == "") {
		return locked, space, scopeRole, problem("NOT_FOUND"), nil
	}
	return locked, space, scopeRole, nil, nil
}

func (s *projectSession) updateDocumentTemplate(projectID, templateID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(templateID) {
		return invalid("/templateId"), nil
	}
	if isBuiltinTemplateID(templateID) {
		return builtinTemplateReadOnlyProblem(), nil
	}
	row, space, scopeRole, reject, err := s.lockCustomTemplate(projectID, templateID, p)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(scopeRole), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || (space != nil && space.lifecycle == "archived") {
		return problem("ARCHIVED"), nil
	}
	currentDTO, err := templateDTOFromRow(row)
	if err != nil {
		return nil, err
	}
	if reject := s.checkIfMatchETag(documentTemplateETag(currentDTO, row.version)); reject != nil {
		return reject, nil
	}
	in, reject := parseReplaceTemplateBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	resolvedCategory, customCategoryID, categoryName, reject, err := s.resolveTemplateCategoryForProject(projectID, in.category)
	if reject != nil || err != nil {
		return reject, err
	}
	bodyRaw, err := json.Marshal(in.body)
	if err != nil {
		return nil, err
	}
	version := randomSecretToken()
	var updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `UPDATE document_templates
 SET name=$2,description=$3,category=$4,custom_category_id=$5,locale=$6,default_audience=$7,title_pattern=$8,body=$9::jsonb,metadata_version=$10,updated_at=clock_timestamp()
 WHERE id=$1 RETURNING updated_at`,
		row.id, in.name, in.description, resolvedCategory, customCategoryID, in.locale, in.defaultAudience, in.titlePattern, string(bodyRaw), version).Scan(&updatedAt)
	if err != nil {
		if conflict := templateNameConflictFromError(err); conflict != nil {
			return conflict, nil
		}
		return nil, err
	}
	row.name, row.description, row.category, row.customCategoryID, row.categoryName, row.locale = in.name, in.description, resolvedCategory, customCategoryID, categoryName, in.locale
	row.defaultAudience, row.titlePattern, row.body, row.version, row.updatedAt = in.defaultAudience, in.titlePattern, bodyRaw, version, updatedAt
	dto, err := templateDTOFromRow(row)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: dto, etag: documentTemplateETag(dto, version)}, nil
}

func (s *projectSession) deleteDocumentTemplate(projectID, templateID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(templateID) {
		return invalid("/templateId"), nil
	}
	if isBuiltinTemplateID(templateID) {
		return builtinTemplateReadOnlyProblem(), nil
	}
	row, space, scopeRole, reject, err := s.lockCustomTemplate(projectID, templateID, p)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(scopeRole), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || (space != nil && space.lifecycle == "archived") {
		return problem("ARCHIVED"), nil
	}
	isCreator := row.createdBy != nil && *row.createdBy == s.principal
	if !isCreator && string(p.Authorization.Role) != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	currentDTO, err := templateDTOFromRow(row)
	if err != nil {
		return nil, err
	}
	if reject := s.checkIfMatchETag(documentTemplateETag(currentDTO, row.version)); reject != nil {
		return reject, nil
	}
	if _, err := s.tx.Exec(s.ctx, `DELETE FROM document_templates WHERE id=$1`, row.id); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusNoContent}, nil
}

func (s *projectSession) listDocumentTemplates(projectID string, query url.Values) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	spaceIDParam := ""
	if query.Has("spaceId") {
		spaceIDParam = query.Get("spaceId")
		if !idPattern.MatchString(spaceIDParam) {
			return invalid("/spaceId"), nil
		}
		if _, reject, err := s.loadSpace(spaceIDParam, projectID, false); reject != nil || err != nil {
			return reject, err
		}
	}
	category := ""
	if query.Has("category") {
		category = query.Get("category")
		if !validTemplateCategory(category) {
			return invalid("/category"), nil
		}
	}
	scope := "all"
	if query.Has("scope") {
		scope = query.Get("scope")
		if scope != "all" && scope != "project" && scope != "space" {
			return invalid("/scope"), nil
		}
	}
	keyword := ""
	if query.Has("q") {
		raw := query.Get("q")
		if !utf8.ValidString(raw) || strings.ContainsRune(raw, 0) || utf8.RuneCountInString(raw) > 160 {
			return invalid("/q"), nil
		}
		keyword = strings.TrimSpace(raw)
	}
	includeBuiltins := false
	if query.Has("includeBuiltins") {
		raw := query.Get("includeBuiltins")
		if raw != "true" && raw != "false" {
			return invalid("/includeBuiltins"), nil
		}
		includeBuiltins = raw == "true"
	}
	limit := 50
	if query.Has("limit") {
		limit, err = strconv.Atoi(query.Get("limit"))
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("document-templates", projectID, spaceIDParam, category, scope, keyword,
		strconv.FormatBool(includeBuiltins))
	var afterTime time.Time
	afterID := ""
	if query.Has("cursor") {
		keys, reject := s.decodeKeysetCursor(query.Get("cursor"), opDocumentTemplateList, projectID, generation, limit, filterDigest, 2)
		if reject != nil {
			return reject, nil
		}
		afterTime, err = time.Parse(time.RFC3339Nano, keys[0])
		if err != nil {
			return problem("INVALID_CURSOR"), nil
		}
		afterID = keys[1]
	}

	// Push visibility and every filter down to PostgreSQL (ADR-073): never
	// materialize the full project template table into Go memory.
	baseCTE := spaceRolesCTE("$1", "$2")
	whereSQL := ` WHERE t.project_id=$1
   AND (t.space_id IS NULL OR EXISTS (
     SELECT 1 FROM space_roles sr WHERE sr.space_id=t.space_id AND COALESCE(sr.role,'')<>''
   ))
   AND ($3='' OR t.space_id=$3)
   AND ($4<>'space' OR t.space_id IS NOT NULL)
   AND ($4<>'project' OR t.space_id IS NULL)
   AND ($5='' OR t.category=$5)
   AND ($6='' OR strpos(lower(t.name),lower($6))>0 OR strpos(lower(t.description),lower($6))>0)`
	baseArgs := []any{projectID, s.principal, spaceIDParam, scope, category, keyword}
	var customTotal int
	if err = s.tx.QueryRow(s.ctx, baseCTE+`SELECT COUNT(*)::int FROM document_templates t`+whereSQL, baseArgs...).Scan(&customTotal); err != nil {
		return nil, err
	}

	pageArgs := append([]any(nil), baseArgs...)
	cursorClause := ""
	if !afterTime.IsZero() {
		cursorClause = ` AND (t.updated_at < $7 OR (t.updated_at = $7 AND t.id COLLATE "C" > $8 COLLATE "C"))`
		pageArgs = append(pageArgs, afterTime.UTC(), afterID)
	}
	limitParam := strconv.Itoa(len(pageArgs) + 1)
	pageArgs = append(pageArgs, limit+1)
	rows, err := s.tx.Query(s.ctx, baseCTE+`SELECT t.id,t.organization_id,t.project_id,t.space_id,t.name,t.description,t.category,t.custom_category_id,COALESCE(c.name,''),t.locale::text,
 t.default_audience::text,t.title_pattern,t.metadata_version,t.created_by_user_id,t.created_at,t.updated_at
 FROM document_templates t
 LEFT JOIN document_template_categories c ON c.project_id=t.project_id AND c.id=t.custom_category_id`+whereSQL+cursorClause+`
 ORDER BY t.updated_at DESC, t.id COLLATE "C" ASC
 LIMIT $`+limitParam, pageArgs...)
	if err != nil {
		return nil, err
	}
	type mergedEntry struct {
		summary coreapi.DocumentTemplateSummary
		updated time.Time
	}
	merged := make([]mergedEntry, 0, limit+5)
	for rows.Next() {
		var row documentTemplateRow
		if err = rows.Scan(&row.id, &row.organizationID, &row.projectID, &row.spaceID, &row.name, &row.description,
			&row.category, &row.customCategoryID, &row.categoryName, &row.locale, &row.defaultAudience, &row.titlePattern, &row.version, &row.createdBy,
			&row.createdAt, &row.updatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		merged = append(merged, mergedEntry{summary: templateSummaryFromRow(row), updated: row.updatedAt.UTC()})
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	matchedBuiltins := make([]mergedEntry, 0, 4)
	if includeBuiltins && scope != "space" {
		needle := strings.ToLower(keyword)
		for _, spec := range builtinTemplateSpecs() {
			if category != "" && spec.Category != category {
				continue
			}
			if needle != "" &&
				!strings.Contains(strings.ToLower(spec.Name), needle) &&
				!strings.Contains(strings.ToLower(spec.Description), needle) {
				continue
			}
			matchedBuiltins = append(matchedBuiltins, mergedEntry{
				summary: builtinTemplateSummary(projectID, spec),
				updated: builtinTemplateTimestamp,
			})
		}
	}
	total := customTotal + len(matchedBuiltins)
	for _, entry := range matchedBuiltins {
		if afterTime.IsZero() ||
			entry.updated.Before(afterTime) ||
			(entry.updated.Equal(afterTime) && string(entry.summary.TemplateId) > afterID) {
			merged = append(merged, entry)
		}
	}
	slices.SortFunc(merged, func(a, b mergedEntry) int {
		if !a.updated.Equal(b.updated) {
			if a.updated.After(b.updated) {
				return -1
			}
			return 1
		}
		return strings.Compare(string(a.summary.TemplateId), string(b.summary.TemplateId))
	})
	page := merged
	if len(page) > limit {
		page = page[:limit]
	}
	items := make([]coreapi.DocumentTemplateSummary, 0, len(page))
	for _, entry := range page {
		items = append(items, entry.summary)
	}
	result := coreapi.DocumentTemplateList{Items: items, NextCursor: nullable.NewNullNullable[coreapi.CursorToken](), Total: &total}
	if len(merged) > limit {
		last := page[len(page)-1]
		result.NextCursor = nullable.NewNullableWithValue(coreapi.CursorToken(s.encodeKeysetCursor(
			opDocumentTemplateList, projectID, generation, limit, filterDigest,
			last.updated.UTC().Format(time.RFC3339Nano), string(last.summary.TemplateId),
		)))
	}
	return &projectResponse{status: http.StatusOK, body: result}, nil
}

type createDocumentFromTemplateInput struct {
	targetSpaceID string
	title         string
	locale        *string
	audience      *string
	slug          *string
	ownerUserID   *string
	parentNodeID  *string
	position      *int
}

func parseCreateDocumentFromTemplateBody(body map[string]json.RawMessage) (createDocumentFromTemplateInput, *projectResponse) {
	var in createDocumentFromTemplateInput
	allowed := map[string]bool{
		"targetSpaceId": true, "title": true, "locale": true, "audience": true,
		"slug": true, "ownerUserId": true, "parentNodeId": true, "position": true,
	}
	for key := range body {
		if !allowed[key] {
			return in, invalid("/" + key)
		}
	}
	rawTarget, ok := body["targetSpaceId"]
	if !ok || string(rawTarget) == "null" {
		return in, invalid("/targetSpaceId")
	}
	if json.Unmarshal(rawTarget, &in.targetSpaceID) != nil || !idPattern.MatchString(in.targetSpaceID) {
		return in, invalid("/targetSpaceId")
	}
	rawTitle, ok := body["title"]
	if !ok || string(rawTitle) == "null" {
		return in, invalid("/title")
	}
	if json.Unmarshal(rawTitle, &in.title) != nil || !utf8.ValidString(in.title) ||
		strings.TrimSpace(in.title) == "" || strings.ContainsRune(in.title, 0) {
		return in, invalid("/title")
	}
	if raw, has := body["locale"]; has && string(raw) != "null" {
		var locale string
		if json.Unmarshal(raw, &locale) != nil || !localePattern.MatchString(locale) {
			return in, invalid("/locale")
		}
		norm := normalizeLocale(locale)
		in.locale = &norm
	}
	if raw, has := body["audience"]; has && string(raw) != "null" {
		var audience string
		if json.Unmarshal(raw, &audience) != nil || !audienceAllowed(audience) {
			return in, invalid("/audience")
		}
		in.audience = &audience
	}
	if raw, has := body["ownerUserId"]; has && string(raw) != "null" {
		var owner string
		if json.Unmarshal(raw, &owner) != nil || !idPattern.MatchString(owner) {
			return in, invalid("/ownerUserId")
		}
		in.ownerUserID = &owner
	}
	parentID, reject := parseOptionalParentNodeID(body["parentNodeId"])
	if reject != nil {
		return in, reject
	}
	in.parentNodeID = parentID
	if raw, has := body["position"]; has {
		pos, reject := parseSpacePosition(raw)
		if reject != nil {
			return in, reject
		}
		in.position = &pos
	}
	slug, reject := requestedContentSlug(body)
	if reject != nil {
		return in, reject
	}
	in.slug = slug
	return in, nil
}

func templateBodyForProjectAndLocale(template coreapi.DocumentTemplate) (map[string]any, *projectResponse) {
	raw, err := json.Marshal(template.Body)
	if err != nil {
		return nil, nil
	}
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil, nil
	}
	transfer.NormalizeKDocArrays(body)
	return body, nil
}

func (s *projectSession) createDocumentFromTemplate(projectID, templateID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(templateID) {
		return invalid("/templateId"), nil
	}
	var template coreapi.DocumentTemplate
	if spec, ok := findBuiltinTemplate(templateID); ok {
		dto, err := builtinTemplateDTO(projectID, spec)
		if err != nil {
			return nil, err
		}
		template = dto
	} else {
		row, reject, err := s.loadReadableTemplateRow(projectID, templateID)
		if reject != nil || err != nil {
			return reject, err
		}
		dto, err := templateDTOFromRow(row)
		if err != nil {
			return nil, err
		}
		template = dto
	}
	in, reject := parseCreateDocumentFromTemplateBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	targetSpace, reject, err := s.loadSpace(in.targetSpaceID, projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(targetSpace.role), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || targetSpace.lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := digest("template-create|" + templateID + "|" + canonicalFingerprint(s.wire.body))
	var storedFingerprint, id, storedETag string
	var data []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,document_id,response_body,response_etag FROM document_create_requests
 WHERE principal_id=$1 AND space_id=$2 AND request_key=$3 AND completed_at>clock_timestamp()-interval '24 hours'`,
		s.principal, in.targetSpaceID, key).Scan(&storedFingerprint, &id, &data, &storedETag)
	if err == nil {
		r, reject, e := s.loadDocument(id, false)
		if reject != nil || e != nil {
			return reject, e
		}
		if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		if storedFingerprint != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var original coreapi.Document
		if err = json.Unmarshal(data, &original); err != nil {
			return nil, err
		}
		now := documentOf(r, p.OrganizationId, s.principal, original.ParentNodeId, original.Position, original.AncestorPath, original.Variants)
		if !reflect.DeepEqual(original.Authorization, now.Authorization) {
			original.Authorization = now.Authorization
			storedETag = documentETag(original, r.version)
		}
		return &projectResponse{status: http.StatusCreated, body: original, etag: storedETag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	locale := string(template.Locale)
	if in.locale != nil {
		locale = *in.locale
	}
	audience := string(template.DefaultAudience)
	if in.audience != nil {
		audience = *in.audience
	}
	if !audienceAllowed(audience) {
		audience = "Internal"
	}
	var owner *string
	if in.ownerUserID != nil {
		exists, err := s.projectMemberExists(projectID, *in.ownerUserID)
		if err != nil {
			return nil, err
		}
		if !exists {
			return invalid("/ownerUserId"), nil
		}
		owner = in.ownerUserID
	}
	if reject, err := s.validateTargetParent(in.targetSpaceID, "", "document", in.parentNodeID, 1); reject != nil || err != nil {
		return reject, err
	}
	sourceBody, _ := templateBodyForProjectAndLocale(template)
	cloned, err := cloneKDocMap(sourceBody)
	if err != nil {
		return invalid("/body"), nil
	}
	id = newEntityID("d")
	remapped, _, err := remapKDocForDuplicate(cloned, "", id, nil, nil)
	if err != nil {
		return invalid("/body"), nil
	}
	if !s.validKDocForWrite(remapped) {
		return invalid("/body"), nil
	}
	if reject, err := s.validateInlineDocumentTargets(projectID, remapped, "/body"); reject != nil || err != nil {
		if reject != nil {
			return invalid("/body"), nil
		}
		return nil, err
	}
	if reject, err := s.validateSnippetRefs(projectID, locale, remapped); reject != nil || err != nil {
		if reject != nil {
			return invalid("/body"), nil
		}
		return nil, err
	}
	siblings, err := s.listSiblingNodes(in.targetSpaceID, in.parentNodeID, "")
	if err != nil {
		return nil, err
	}
	pos := len(siblings) + 1
	if in.position != nil {
		if *in.position > len(siblings)+1 {
			return invalid("/position"), nil
		}
		pos = *in.position
	}
	if _, err = s.tx.Exec(s.ctx, `DELETE FROM document_create_requests WHERE principal_id=$1 AND space_id=$2 AND request_key=$3`,
		s.principal, in.targetSpaceID, key); err != nil {
		return nil, err
	}
	slug, err := s.allocateContentSlug(in.targetSpaceID, in.title, "document", in.slug)
	if err != nil {
		return nil, err
	}
	if err := s.setAuditOperation("document-create"); err != nil {
		return nil, err
	}
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO documents(id,project_id,space_id,owner_user_id,metadata_version,slug) VALUES($1,$2,$3,$4,$5,$6)`,
		id, projectID, in.targetSpaceID, owner, version, slug); err != nil {
		return contentSlugWriteError(err)
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_variants(document_id,locale) VALUES($1,$2)`, id, locale); err != nil {
		return nil, err
	}
	bodyRaw, err := json.Marshal(remapped)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
		id, locale, randomSecretToken(), in.title, audience, string(bodyRaw)); err != nil {
		return nil, err
	}
	if pos <= len(siblings) {
		if err = s.insertAndRenumberSiblings(in.targetSpaceID, in.parentNodeID, pos); err != nil {
			return nil, err
		}
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES($1,$2,'document',$3,$4,$1,$5)`,
		id, in.targetSpaceID, in.parentNodeID, pos, randomSecretToken()); err != nil {
		return nil, err
	}
	r, reject, err := s.loadDocument(id, false)
	if reject != nil || err != nil {
		return reject, err
	}
	created, err := s.documentRepresentation(r, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	response := &projectResponse{status: http.StatusCreated, body: created, etag: documentETag(created, version)}
	data, err = json.Marshal(created)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_create_requests(principal_id,space_id,request_key,fingerprint,document_id,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, s.principal, in.targetSpaceID, key, fingerprint, id, data, response.etag); err != nil {
		return nil, err
	}
	return response, nil
}

func appendTemplateWarning(list *[]coreapi.DocumentTemplateWarning, code coreapi.DocumentTemplateWarningCode, message, targetID string) {
	if list == nil || len(*list) >= 200 {
		return
	}
	message = strings.TrimSpace(message)
	if message == "" {
		message = string(code)
	}
	if utf8.RuneCountInString(message) > 500 {
		message = string([]rune(message)[:500])
	}
	w := coreapi.DocumentTemplateWarning{Code: code, Message: message}
	if idPattern.MatchString(targetID) {
		w.TargetId = nullable.NewNullableWithValue(coreapi.NullableId(targetID))
	}
	*list = append(*list, w)
}

func degradeDocumentLinks(body map[string]any, readable map[string]bool) []coreapi.DocumentTemplateWarning {
	warnings := make([]coreapi.DocumentTemplateWarning, 0)
	seen := make(map[string]bool)
	var walk func(any)
	walk = func(value any) {
		switch typed := value.(type) {
		case map[string]any:
			if typed["type"] == "text" {
				if marks, ok := typed["marks"].([]any); ok {
					kept := make([]any, 0, len(marks))
					modified := false
					for _, raw := range marks {
						mark, ok := raw.(map[string]any)
						if !ok || mark["type"] != "documentLink" {
							kept = append(kept, raw)
							continue
						}
						attrs, _ := mark["attrs"].(map[string]any)
						docID, _ := attrs["documentId"].(string)
						if docID != "" && readable[docID] {
							kept = append(kept, raw)
							continue
						}
						modified = true
						key := docID
						if key == "" {
							key = "<invalid>"
						}
						if !seen[key] {
							seen[key] = true
							appendTemplateWarning(&warnings, coreapi.DocumentTemplateWarningDocumentLinkUnavailable,
								"document link target is unavailable and was degraded to plain text", docID)
						}
					}
					if modified {
						if len(kept) == 0 {
							delete(typed, "marks")
						} else {
							typed["marks"] = kept
						}
					}
				}
			}
			for _, child := range typed {
				walk(child)
			}
		case []any:
			for _, child := range typed {
				walk(child)
			}
		}
	}
	walk(body)
	return warnings
}

func (s *projectSession) readableDocumentIDsForLinks(projectID string, body map[string]any) (map[string]bool, error) {
	readable := make(map[string]bool)
	refs := nativepkg.InspectReferences(body)
	if len(refs.DocumentLinkDocIDs) == 0 {
		return readable, nil
	}
	ids := make([]string, 0, len(refs.DocumentLinkDocIDs))
	for _, id := range refs.DocumentLinkDocIDs {
		if idPattern.MatchString(id) {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return readable, nil
	}
	rows, err := s.tx.Query(s.ctx, selectDocument+` WHERE d.id = ANY($1) AND d.project_id=$3 AND d.deleted_at IS NULL`, ids, s.principal, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		row, scanErr := scanDocument(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		if row.role() != "" {
			readable[row.id] = true
		}
	}
	return readable, rows.Err()
}

type saveDocumentAsTemplateInput struct {
	name            string
	description     string
	category        string
	locale          string
	spaceID         *string
	defaultAudience *string
	titlePattern    string
}

func parseSaveDocumentAsTemplateBody(body map[string]json.RawMessage) (saveDocumentAsTemplateInput, *projectResponse) {
	var in saveDocumentAsTemplateInput
	allowed := map[string]bool{
		"name": true, "description": true, "category": true, "locale": true,
		"spaceId": true, "defaultAudience": true, "titlePattern": true,
	}
	for key := range body {
		if !allowed[key] {
			return in, invalid("/" + key)
		}
	}
	common, reject := parseTemplateCommonFields(body, false)
	if reject != nil {
		return in, reject
	}
	in.name = common.name
	in.description = common.description
	in.category = common.category
	in.locale = common.locale
	in.titlePattern = common.titlePattern
	if common.hasAudience {
		audience := common.defaultAudience
		in.defaultAudience = &audience
	}
	if raw, has := body["spaceId"]; has && string(raw) != "null" {
		var spaceID string
		if json.Unmarshal(raw, &spaceID) != nil || !idPattern.MatchString(spaceID) {
			return in, invalid("/spaceId")
		}
		in.spaceID = &spaceID
	}
	return in, nil
}

func (s *projectSession) saveDocumentAsTemplate(documentID string) (*projectResponse, error) {
	if !idPattern.MatchString(documentID) {
		return invalid("/documentId"), nil
	}
	scope, reject, err := s.openProjectThrough(
		`SELECT p.organization_id,d.project_id FROM documents d JOIN projects p ON p.id=d.project_id WHERE d.id=$1 AND d.deleted_at IS NULL`,
		documentID, "", AccessWrite)
	if reject != nil || err != nil {
		return reject, err
	}
	p := scope.Project
	doc, err := scanDocument(s.tx.QueryRow(s.ctx, selectDocument+` WHERE d.id=$1 AND d.deleted_at IS NULL`, documentID, s.principal))
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if doc.role() == "" || !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	if doc.documentKind != "kdoc" {
		if doc.documentKind == "file" {
			return documentKindNotSupportedProblem("/documentId"), nil
		}
		return problem("NOT_FOUND"), nil
	}
	in, reject := parseSaveDocumentAsTemplateBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}
	if _, _, reject, err := s.authorizeTemplateWriteScope(p, p.ProjectId, in.spaceID); reject != nil || err != nil {
		return reject, err
	}
	var sourceTitle, sourceAudience string
	var sourceBodyRaw []byte
	err = s.tx.QueryRow(s.ctx, `SELECT w.title,w.audience::text,w.body
 FROM document_working_copies w JOIN document_variants v ON v.document_id=w.document_id AND v.locale=w.locale
 WHERE w.document_id=$1 AND v.deleted_at IS NULL AND (w.locale=$2 OR lower(w.locale)=lower($2))
 ORDER BY (w.locale=$2) DESC, w.locale COLLATE "C" ASC LIMIT 1`, documentID, in.locale).
		Scan(&sourceTitle, &sourceAudience, &sourceBodyRaw)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	_ = sourceTitle
	var sourceBody map[string]any
	if err := json.Unmarshal(sourceBodyRaw, &sourceBody); err != nil {
		return invalid("/body"), nil
	}
	transfer.NormalizeKDocArrays(sourceBody)
	cloned, err := cloneKDocMap(sourceBody)
	if err != nil {
		return invalid("/body"), nil
	}
	readable, err := s.readableDocumentIDsForLinks(p.ProjectId, cloned)
	if err != nil {
		return nil, err
	}
	warnings := degradeDocumentLinks(cloned, readable)
	remapped, _, err := remapKDocForDuplicate(cloned, "", "", nil, nil)
	if err != nil {
		return invalid("/body"), nil
	}
	if verdict, _ := documentValidator.Validate(remapped); verdict != "valid" {
		return invalid("/body"), nil
	}
	transfer.NormalizeKDocArrays(remapped)
	audience := sourceAudience
	if !audienceAllowed(audience) {
		audience = "Internal"
	}
	if in.defaultAudience != nil {
		audience = *in.defaultAudience
	}
	writeIn := templateWriteInput{
		spaceID: in.spaceID, name: in.name, description: in.description, category: in.category,
		locale: in.locale, defaultAudience: audience, titlePattern: in.titlePattern, body: remapped,
	}
	response, err := s.insertDocumentTemplate(p, in.spaceID, writeIn, remapped, templateCreatedEventOp)
	if err != nil || response == nil || response.status >= 400 {
		return response, err
	}
	if len(warnings) > 0 {
		dto := response.body.(coreapi.DocumentTemplate)
		warningsCopy := append([]coreapi.DocumentTemplateWarning(nil), warnings...)
		dto.Warnings = &warningsCopy
		response.body = dto
	}
	return response, nil
}

func (s *projectSession) exportDocumentTemplatePackage(projectID, templateID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(templateID) {
		return invalid("/templateId"), nil
	}
	meta := source.NativeTemplatePackageMeta{TemplateID: templateID}
	if spec, ok := findBuiltinTemplate(templateID); ok {
		body := spec.Body()
		transfer.NormalizeKDocArrays(body)
		meta.Name, meta.Description, meta.Category, meta.Locale = spec.Name, spec.Description, spec.Category, spec.Locale
		meta.DefaultAudience, meta.TitlePattern, meta.Body = spec.Audience, spec.TitlePattern, body
	} else {
		row, reject, err := s.loadReadableTemplateRow(projectID, templateID)
		if reject != nil || err != nil {
			return reject, err
		}
		body, err := templateBodyMap(row)
		if err != nil {
			return nil, err
		}
		exportCategory := row.category
		if row.customCategoryID != nil && row.categoryName != "" {
			exportCategory = row.categoryName
		}
		meta.Name, meta.Description, meta.Category, meta.Locale = row.name, row.description, exportCategory, row.locale
		meta.DefaultAudience, meta.TitlePattern, meta.Body = row.defaultAudience, row.titlePattern, body
	}
	orgID := p.OrganizationId
	db := s.api.db
	return s.deferredRead(func(ctx context.Context, storage ObjectStore) (*projectResponse, error) {
		tmpFile, tmpErr := os.CreateTemp("", "docfabric-template-*.dfpkg")
		if tmpErr != nil {
			return nil, tmpErr
		}
		tmpPath := tmpFile.Name()
		cleanup := func() {
			_ = tmpFile.Close()
			_ = os.Remove(tmpPath)
		}
		loader := source.New(db, storage, projectID, s.principal, meta.Locale, transfer.ContentModeLatestDraft)
		result, writeErr := loader.WriteNativeTemplatePackage(ctx, tmpFile, meta, orgID)
		if writeErr != nil {
			cleanup()
			if errors.Is(writeErr, nativepkg.ErrLimitExceeded) || errors.Is(writeErr, nativepkg.ErrAssetTooLarge) ||
				errors.Is(writeErr, nativepkg.ErrValidationFailed) || errors.Is(writeErr, nativepkg.ErrInvalidStructure) ||
				errors.Is(writeErr, nativepkg.ErrIntegrityFailed) {
				return invalid(""), nil
			}
			if errors.Is(writeErr, transfer.ErrInvalidKDoc) {
				return invalid(""), nil
			}
			return nil, writeErr
		}
		stat, statErr := tmpFile.Stat()
		if statErr != nil {
			cleanup()
			return nil, statErr
		}
		if _, seekErr := tmpFile.Seek(0, io.SeekStart); seekErr != nil {
			cleanup()
			return nil, seekErr
		}
		return &projectResponse{
			status:       http.StatusOK,
			stream:       &tempFileReadCloser{file: tmpFile, path: tmpPath},
			streamLength: stat.Size(),
			contentType:  nativepkg.MIMEType,
			headers: map[string]string{
				"Content-Disposition": contentDisposition(result.Filename),
			},
		}, nil
	})
}

func (a *API) importDocumentTemplateHTTP(w http.ResponseWriter, r *http.Request) {
	wire := &projectWire{request: r}
	defer wire.cleanup()
	ctx := context.WithValue(r.Context(), projectWireKey{}, wire)
	reader, err := r.MultipartReader()
	if err != nil {
		_ = problem("MALFORMED_REQUEST").write(w)
		return
	}
	res, callErr := a.ImportDocumentTemplatePackage(ctx, coreapi.ImportDocumentTemplatePackageRequestObject{
		ProjectId: coreapi.ProjectId(r.PathValue("projectId")),
		Body:      reader,
	})
	if callErr != nil {
		slog.Default().Error("template import failed", "error", callErr.Error())
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	pr, ok := res.(*projectResponse)
	if !ok || pr == nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	_ = pr.write(w)
}

type templateImportOptions struct {
	locale                *string
	spaceID               *string
	name                  *string
	description           *string
	category              *string
	defaultAudience       *string
	titlePattern          *string
	inlineMissingSnippets bool
	fileName              string
}

func parseTemplateImportOptions(upload importMultipart) (templateImportOptions, *projectResponse) {
	var opts templateImportOptions
	opts.fileName = strings.TrimSpace(upload.fileName)
	if opts.fileName == "" || utf8.RuneCountInString(opts.fileName) > 255 {
		return opts, invalid("/fileName")
	}
	value := func(name string) (string, bool) {
		v, ok := upload.fields[name]
		return strings.TrimSpace(v), ok
	}
	if v, ok := value("locale"); ok {
		if v == "" {
			return opts, invalid("/locale")
		}
		norm, reject := validateTemplateLocale(v, "/locale")
		if reject != nil {
			return opts, reject
		}
		opts.locale = &norm
	}
	if v, ok := value("spaceId"); ok {
		if v != "" {
			if !idPattern.MatchString(v) {
				return opts, invalid("/spaceId")
			}
			opts.spaceID = &v
		}
	}
	if v, ok := value("name"); ok {
		trimmed, reject := normalizeTemplateName(v)
		if reject != nil {
			return opts, reject
		}
		opts.name = &trimmed
	}
	if v, ok := value("description"); ok {
		validated, reject := validateTemplateText(v, 500, "/description")
		if reject != nil {
			return opts, reject
		}
		opts.description = &validated
	}
	if v, ok := value("category"); ok {
		if v == "" || !validTemplateCategory(v) {
			return opts, invalid("/category")
		}
		opts.category = &v
	}
	if v, ok := value("defaultAudience"); ok {
		if v == "" || !audienceAllowed(v) {
			return opts, invalid("/defaultAudience")
		}
		opts.defaultAudience = &v
	}
	if v, ok := value("titlePattern"); ok {
		validated, reject := validateTemplateText(v, 200, "/titlePattern")
		if reject != nil {
			return opts, reject
		}
		opts.titlePattern = &validated
	}
	if v, ok := value("inlineMissingSnippets"); ok {
		switch {
		case strings.EqualFold(v, "true"):
			opts.inlineMissingSnippets = true
		case strings.EqualFold(v, "false"), v == "":
			opts.inlineMissingSnippets = false
		default:
			return opts, invalid("/inlineMissingSnippets")
		}
	}
	return opts, nil
}

func truncateTemplateRunes(value string, limit int) string {
	if limit <= 0 {
		return ""
	}
	runes := []rune(strings.TrimSpace(value))
	if len(runes) > limit {
		runes = runes[:limit]
	}
	return strings.TrimSpace(string(runes))
}

func resolveImportedTemplateMeta(opts templateImportOptions, manifestMeta *nativepkg.TemplateMeta, variant nativepkg.Variant) (name, description, category, titlePattern string, fallbackWarning string) {
	if opts.name != nil {
		name = *opts.name
	} else if manifestMeta != nil {
		candidate := strings.TrimSpace(manifestMeta.Name)
		if candidate != "" && utf8.ValidString(candidate) && utf8.RuneCountInString(candidate) <= 120 {
			name = candidate
		}
	}
	if name == "" {
		candidate := strings.TrimSpace(variant.Title)
		if candidate == "" {
			candidate = "Imported template"
		}
		name = truncateTemplateRunes(candidate, 120)
		if name == "" {
			name = "Imported template"
		}
		fallbackWarning = "manifest.templateMeta is missing or invalid; template metadata fell back to the packaged variant"
	}
	if opts.description != nil {
		description = *opts.description
	} else if manifestMeta != nil {
		description = truncateTemplateRunes(manifestMeta.Description, 500)
	}
	if opts.category != nil {
		category = *opts.category
	} else if manifestMeta != nil && validTemplateCategory(manifestMeta.Category) {
		category = manifestMeta.Category
	} else {
		category = "custom"
	}
	if opts.titlePattern != nil {
		titlePattern = *opts.titlePattern
	} else if manifestMeta != nil {
		titlePattern = truncateTemplateRunes(manifestMeta.TitlePattern, 200)
	}
	return
}

func (s *projectSession) importDocumentTemplatePackage(projectID string, reader *multipart.Reader) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	cfg := s.api.transferConfig()
	upload, reject, err := s.readImportMultipart(reader, map[string]bool{
		"file": true, "fileName": true, "locale": true, "spaceId": true, "name": true,
		"description": true, "category": true, "defaultAudience": true, "titlePattern": true,
		"inlineMissingSnippets": true,
	}, cfg.ImportArchiveMaxBytes, "template_upload")
	if reject != nil || err != nil {
		return reject, err
	}
	if !upload.hasFile() {
		return invalid("/file"), nil
	}
	opts, reject := parseTemplateImportOptions(upload)
	if reject != nil {
		return reject, nil
	}
	if importFormatOfUpload(opts.fileName, upload) != "native_package" {
		return importUnsupportedFormatFor("native_package"), nil
	}
	if _, _, reject, err = s.authorizeTemplateWriteScope(p, projectID, opts.spaceID); reject != nil || err != nil {
		return reject, err
	}
	arch, closer, pkgReject := s.openNativeUploadArchive(upload)
	if pkgReject != nil {
		return pkgReject, nil
	}
	if closer != nil {
		defer func() { _ = closer.Close() }()
	}
	if arch.Manifest.Kind != nativepkg.KindDocument || len(arch.Documents) != 1 {
		return problem("INVALID_PACKAGE_KIND"), nil
	}
	bundle := arch.Documents[0]
	varByLower := make(map[string]nativepkg.Variant, len(bundle.Variants))
	for _, v := range bundle.Variants {
		norm := normalizeLocale(v.Locale)
		key := strings.ToLower(norm)
		if _, dup := varByLower[key]; dup {
			return invalid("/file"), nil
		}
		varByLower[key] = v
	}
	var selected nativepkg.Variant
	switch {
	case opts.locale != nil:
		v, ok := varByLower[strings.ToLower(*opts.locale)]
		if !ok {
			return invalid("/locale"), nil
		}
		selected = v
	case len(bundle.Variants) == 1:
		selected = bundle.Variants[0]
	default:
		return invalid("/locale"), nil
	}
	templateLocale := normalizeLocale(selected.Locale)
	name, description, _, titlePattern, fallbackWarning := resolveImportedTemplateMeta(opts, arch.Manifest.TemplateMeta, selected)
	category, _, _, catReject, catErr := s.resolveImportedTemplateCategory(projectID, opts, arch.Manifest.TemplateMeta)
	if catReject != nil || catErr != nil {
		return catReject, catErr
	}
	audience := "Internal"
	if v := strings.TrimSpace(selected.Audience); audienceAllowed(v) {
		audience = v
	}
	if opts.defaultAudience != nil {
		audience = *opts.defaultAudience
	}
	// Early duplicate-name probe before any object staging; the unique index
	// remains the authoritative race guard at insert time.
	var duplicate bool
	var spaceArg any
	if opts.spaceID != nil {
		spaceArg = *opts.spaceID
	}
	if err := s.tx.QueryRow(s.ctx, `SELECT EXISTS(
 SELECT 1 FROM document_templates
 WHERE project_id=$1 AND lower(name)=lower($2)
   AND (($3::text IS NULL AND space_id IS NULL) OR space_id=$3::text)
)`, projectID, name, spaceArg).Scan(&duplicate); err != nil {
		return nil, err
	}
	if duplicate {
		return templateNameConflictProblem(), nil
	}

	pkgAssets, pkgDrawings, pkgSnippets := filterNativeResourcesForVariants(arch, []nativepkg.Variant{selected})
	filteredArch := *arch
	filteredArch.Documents = []nativepkg.DocumentBundle{{
		Document: bundle.Document,
		Variants: []nativepkg.Variant{selected},
	}}
	filteredArch.Assets = pkgAssets
	filteredArch.Drawings = pkgDrawings
	filteredArch.Snippets = pkgSnippets

	assetDedup, err := findNativeAssetDedups(s.ctx, s.tx, projectID, pkgAssets)
	if err != nil {
		return nil, err
	}
	drawingDedup, err := findNativeDrawingDedups(s.ctx, s.tx, projectID, pkgDrawings)
	if err != nil {
		return nil, err
	}
	validatedDrawings, valErr := validateNativePackageAssetsAndDrawings(&filteredArch, false, drawingDedup.DrawingMap)
	if valErr != nil {
		return invalid("/file"), nil
	}
	projectRole, err := projectRoleFor(s.ctx, s.tx, projectID, s.principal)
	if err != nil {
		return nil, err
	}
	snippetDedup, err := resolveNativeSnippets(s.ctx, s.tx, projectID, pkgSnippets)
	if err != nil {
		return nil, err
	}
	if len(snippetDedup.Missing) > 0 && !canApproveSnippets(projectRole) && !opts.inlineMissingSnippets {
		return invalid("/file"), nil
	}

	var stagedAssets []stagedNativeAsset
	seenNewAssetSHA := make(map[string]bool)
	assetBytesByKey := make(map[string][]byte)
	for _, a := range pkgAssets {
		if _, hit := assetDedup.ExistingBySHA[a.SHA256]; hit || seenNewAssetSHA[a.SHA256] {
			continue
		}
		seenNewAssetSHA[a.SHA256] = true
		if s.storage == nil {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		data, readErr := arch.ReadBlobBytes(a.SHA256)
		if readErr != nil {
			return nativePkgErrorProblem(readErr), nil
		}
		if int64(len(data)) > MaxImportImageBytes {
			return invalid("/file"), nil
		}
		assetID := s.plannedID("template-asset-"+a.SHA256, "a")
		mediaType := normalizeTransferMediaType(a.MediaType)
		key := importAssetObjectKey(s.storage, projectID, assetID, 1, a.SHA256)
		assetBytesByKey[key] = data
		stagedAssets = append(stagedAssets, stagedNativeAsset{
			Entry: a, AssetID: assetID, MediaType: mediaType, ByteSize: int64(len(data)),
			ObjectKey: key, FolderName: a.FolderName,
		})
	}
	var stagedDrawings []stagedNativeDrawing
	seenDrawing := make(map[nativepkg.DrawingRef]bool)
	for _, d := range pkgDrawings {
		ref := nativepkg.DrawingRef{DrawingID: d.OriginalID, Version: d.Version}
		if _, hit := drawingDedup.DrawingMap[ref]; hit || seenDrawing[ref] {
			continue
		}
		seenDrawing[ref] = true
		vd, ok := validatedDrawings[ref]
		if !ok {
			continue
		}
		if s.storage == nil {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		drawingID := s.plannedID("template-drawing-"+d.OriginalID+":"+strconv.Itoa(d.Version), "drw")
		pngSHA := ""
		if d.PNGSHA256 != nil {
			pngSHA = *d.PNGSHA256
		}
		relSchema, relSVG, relPNG := drawingObjectKeys(projectID, drawingID, 1, d.SchemaSHA256, d.SVGSHA256, pngSHA, vd.HasPNG)
		stagedDrawings = append(stagedDrawings, stagedNativeDrawing{
			Ref: ref, Validated: vd, DrawingID: drawingID,
			SchemaKey: s.storage.Key(relSchema),
			SVGKey:    s.storage.Key(relSVG),
			PNGKey:    condStoreKey(s.storage, relPNG, vd.HasPNG),
		})
	}
	assetUploadFn := func(_ context.Context, sa stagedNativeAsset) error {
		if err := s.put(sa.ObjectKey, assetBytesByKey[sa.ObjectKey], sa.MediaType); err != nil {
			return err
		}
		s.stageObjectCleanup(sa.ObjectKey)
		return nil
	}
	drawingUploadFn := func(_ context.Context, sd stagedNativeDrawing) error {
		if err := s.put(sd.SchemaKey, sd.Validated.SchemaBytes, "application/json"); err != nil {
			return err
		}
		s.stageObjectCleanup(sd.SchemaKey)
		if err := s.put(sd.SVGKey, sd.Validated.SVGBytes, "image/svg+xml"); err != nil {
			return err
		}
		s.stageObjectCleanup(sd.SVGKey)
		if sd.Validated.HasPNG {
			if err := s.put(sd.PNGKey, sd.Validated.PNGBytes, "image/png"); err != nil {
				return err
			}
			s.stageObjectCleanup(sd.PNGKey)
		}
		return nil
	}
	fallbackMode := "strict"
	if opts.inlineMissingSnippets {
		fallbackMode = "inline_expand"
	}
	resPersist, err := persistNativeResourcesAndSnippetsTx(
		s.ctx, s.tx, projectID, s.principal, projectRole, nil, fallbackMode,
		&filteredArch, pkgAssets, pkgDrawings, pkgSnippets,
		stagedAssets, stagedDrawings, map[string]bool{}, map[string]string{},
		assetUploadFn, drawingUploadFn,
	)
	if err != nil {
		var snipErr *SnippetApprovalError
		if errors.As(err, &snipErr) {
			return invalid("/file"), nil
		}
		if errors.Is(err, errStagedObjectsChanged) || errors.Is(err, errObjectsStaged) {
			return nil, err
		}
		if errors.Is(err, ErrImportBodyInvalid) {
			return invalid("/file"), nil
		}
		if errors.Is(err, ErrImportImageStorage) {
			return problem("STORAGE_UNAVAILABLE"), nil
		}
		return nil, err
	}
	inlineExpand := opts.inlineMissingSnippets && !canApproveSnippets(projectRole)
	var snippetBodies map[nativepkg.SnippetRef]map[string]any
	if inlineExpand {
		snippetBodies = buildSnippetExpansionMapForLocale(resPersist.MissingSnippets, templateLocale)
	}
	remapped, remapRes, remapErr := nativepkg.RemapKDocBody(selected.Body, nativepkg.RemapOptions{
		DocumentIDMap:          map[string]string{},
		AssetIDMap:             resPersist.AssetIDMap,
		DrawingMap:             resPersist.DrawingMap,
		SnippetMap:             resPersist.SnippetMap,
		ExpandSnippets:         inlineExpand,
		SnippetBodies:          snippetBodies,
		ReadableExternalDocIDs: resPersist.ExternalRefCache.ReadableDocIDs,
		KnownAPIDefinitionIDs:  resPersist.ExternalRefCache.KnownAPIs,
		KnownUserIDs:           resPersist.ExternalRefCache.KnownUsers,
	})
	if remapErr != nil {
		return invalid("/file"), nil
	}
	if err := verifyUnresolvedSnippetRefsTx(s.ctx, s.tx, projectID, templateLocale, remapRes.UnresolvedSnippets); err != nil {
		return invalid("/file"), nil
	}
	if !s.validKDocForWrite(remapped) {
		return invalid("/file"), nil
	}
	if reject, err := s.validateInlineDocumentTargets(projectID, remapped, "/file"); reject != nil || err != nil {
		if reject != nil {
			return invalid("/file"), nil
		}
		return nil, err
	}
	if reject, err := s.validateSnippetRefs(projectID, templateLocale, remapped); reject != nil || err != nil {
		if reject != nil {
			return invalid("/file"), nil
		}
		return nil, err
	}
	warnings := make([]coreapi.DocumentTemplateWarning, 0)
	if fallbackWarning != "" {
		appendTemplateWarning(&warnings, coreapi.DocumentTemplateWarningTemplateMetaFallback, fallbackWarning, "")
	}
	for _, rw := range remapRes.Warnings {
		switch rw.Code {
		case transfer.ImportWarningDanglingDocumentLinkFlattened:
			appendTemplateWarning(&warnings, coreapi.DocumentTemplateWarningDocumentLinkUnavailable, rw.Message, "")
		case transfer.ImportWarningSnippetInlineExpanded:
			appendTemplateWarning(&warnings, coreapi.DocumentTemplateWarningMissingSnippetInlined, rw.Message, "")
		}
	}
	writeIn := templateWriteInput{
		spaceID: opts.spaceID, name: name, description: description, category: category,
		locale: templateLocale, defaultAudience: audience, titlePattern: titlePattern, body: remapped,
	}
	response, err := s.insertDocumentTemplate(p, opts.spaceID, writeIn, remapped, templateCreatedEventOp)
	if err != nil || response == nil || response.status >= 400 {
		return response, err
	}
	if len(warnings) > 0 {
		dto := response.body.(coreapi.DocumentTemplate)
		warningsCopy := append([]coreapi.DocumentTemplateWarning(nil), warnings...)
		dto.Warnings = &warningsCopy
		response.body = dto
	}
	return response, nil
}
