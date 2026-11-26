package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// FAQ categories are Project-owned organization metadata: ordinary 0..N
// memberships, no Primary, no category ACL and no Space or Collection
// semantics. Every read and write revalidates the current Project identity.
const faqCategoryNameMax = 200
const faqCategoryAssignmentMax = 100

type faqCategoryRow struct {
	id, project, name, lifecycle, version string
	sortOrder                             int
}

func faqCategoryRepresentation(p coreapi.Project, row faqCategoryRow) coreapi.FaqCategory {
	return coreapi.FaqCategory{
		CategoryId:    row.id,
		ProjectId:     row.project,
		Name:          coreapi.Name(row.name),
		SortOrder:     row.sortOrder,
		Lifecycle:     coreapi.FaqCategoryLifecycle(row.lifecycle),
		Authorization: p.Authorization,
	}
}

func faqCategoryETag(c coreapi.FaqCategory, version string) string {
	b, _ := json.Marshal(c)
	return `"` + digest(version+string(b)) + `"`
}

// Unknown, cross-Project and invisible categories share one masked 404 because
// the Project admission chain runs before any representation is built.
func (s *projectSession) loadFaqCategory(id string, write bool) (coreapi.Project, faqCategoryRow, *projectResponse, error) {
	var p coreapi.Project
	var row faqCategoryRow
	if !idPattern.MatchString(id) {
		return p, row, invalid("/categoryId"), nil
	}
	lock := ""
	if write {
		lock = " FOR UPDATE OF c"
	}
	err := s.tx.QueryRow(s.ctx, `SELECT c.id,c.project_id,c.name,c.sort_order,c.lifecycle,c.metadata_version
 FROM faq_categories c WHERE c.id=$1`+lock, id).
		Scan(&row.id, &row.project, &row.name, &row.sortOrder, &row.lifecycle, &row.version)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, row, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return p, row, nil, err
	}
	p, _, reject, err := s.loadProject(row.project, write)
	if reject != nil || err != nil {
		return p, row, reject, err
	}
	return p, row, nil, nil
}

func (s *projectSession) faqCategoryOperation(id string, q url.Values, op string) (*projectResponse, error) {
	if op == "faq-category-create" || op == "faq-category-list" {
		p, _, reject, err := s.loadProject(id, op == "faq-category-create")
		if reject != nil || err != nil {
			return reject, err
		}
		if op == "faq-category-list" {
			return s.listFaqCategories(p, q)
		}
		if !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		if p.Lifecycle == "archived" {
			return problem("ARCHIVED"), nil
		}
		return s.createFaqCategory(p)
	}
	write := op == "faq-category-update" || op == "faq-category-archive"
	p, row, reject, err := s.loadFaqCategory(id, write)
	if reject != nil || err != nil {
		return reject, err
	}
	if write {
		if !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("edit")) {
			return problem("FORBIDDEN"), nil
		}
		if p.Lifecycle == "archived" {
			return problem("ARCHIVED"), nil
		}
	}
	if op == "faq-category-get" {
		body := faqCategoryRepresentation(p, row)
		return &projectResponse{status: 200, body: body, etag: faqCategoryETag(body, row.version)}, nil
	}
	if write && row.lifecycle == "archived" && op == "faq-category-update" {
		return problem("ARCHIVED"), nil
	}
	if op == "faq-category-update" {
		return s.updateFaqCategory(p, row)
	}
	return s.archiveFaqCategory(p, row)
}

func (s *projectSession) listFaqCategories(p coreapi.Project, q url.Values) (*projectResponse, error) {
	includeArchived := false
	if raw, ok := q["includeArchived"]; ok {
		if len(raw) != 1 {
			return problem("MALFORMED_REQUEST"), nil
		}
		switch raw[0] {
		case "true":
			includeArchived = true
		case "false":
		default:
			return invalid("/includeArchived"), nil
		}
	}
	filterKey := "active"
	if includeArchived {
		filterKey = "all"
	}
	limit := 50
	var err error
	if q.Has("limit") {
		limit, err = strconv.Atoi(q.Get("limit"))
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	var generation int64
	if err = s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1", p.OrganizationId).Scan(&generation); err != nil {
		return nil, err
	}
	items := []coreapi.FaqCategory{}
	offset := 0
	expiry := time.Now().Add(15 * time.Minute)
	if q.Has("cursor") {
		var actor, scope, kind, savedFilter string
		var savedLimit int
		var gen int64
		var data []byte
		err = s.tx.QueryRow(s.ctx, `SELECT principal_id,scope,kind,page_limit,permission_generation,filter_key,items,page_offset,expires_at
 FROM faq_list_snapshots WHERE handle=$1 AND expires_at>clock_timestamp()`, q.Get("cursor")).
			Scan(&actor, &scope, &kind, &savedLimit, &gen, &savedFilter, &data, &offset, &expiry)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("INVALID_CURSOR"), nil
		}
		if err != nil {
			return nil, err
		}
		if actor != s.principal || scope != p.ProjectId || kind != "faq_category" || savedLimit != limit || gen != generation || savedFilter != filterKey {
			return problem("INVALID_CURSOR"), nil
		}
		if err = json.Unmarshal(data, &items); err != nil {
			return nil, err
		}
	} else {
		rows, e := s.tx.Query(s.ctx, `SELECT id,name,sort_order,lifecycle,metadata_version
 FROM faq_categories WHERE project_id=$1 AND ($2 OR lifecycle='active')
 ORDER BY id COLLATE "C"`, p.ProjectId, includeArchived)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			var row faqCategoryRow
			if err = rows.Scan(&row.id, &row.name, &row.sortOrder, &row.lifecycle, &row.version); err != nil {
				break
			}
			row.project = p.ProjectId
			items = append(items, faqCategoryRepresentation(p, row))
		}
		if err == nil {
			err = rows.Err()
		}
		rows.Close()
		if err != nil {
			return nil, err
		}
	}
	if offset < 0 || offset > len(items) {
		return problem("INVALID_CURSOR"), nil
	}
	end := min(offset+limit, len(items))
	result := coreapi.FaqCategoryList{Items: items[offset:end], NextCursor: nullable.NewNullNullable[coreapi.CursorToken]()}
	if end < len(items) {
		handle := randomSecretToken()
		data, _ := json.Marshal(items)
		_, err = s.tx.Exec(s.ctx, `INSERT INTO faq_list_snapshots(handle,principal_id,scope,kind,page_limit,permission_generation,filter_key,items,page_offset,expires_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, handle, s.principal, p.ProjectId, "faq_category", limit, generation, filterKey, data, end, expiry)
		if err != nil {
			return nil, err
		}
		result.NextCursor = nullable.NewNullableWithValue(coreapi.CursorToken(handle))
	}
	_, err = s.tx.Exec(s.ctx, "DELETE FROM faq_list_snapshots WHERE expires_at<clock_timestamp()")
	return &projectResponse{status: 200, body: result}, err
}

func faqCategoryName(raw json.RawMessage) (string, bool) {
	var name string
	if json.Unmarshal(raw, &name) != nil {
		return "", false
	}
	name = strings.TrimSpace(name)
	if utf8.RuneCountInString(name) < 1 || utf8.RuneCountInString(name) > faqCategoryNameMax {
		return "", false
	}
	return name, true
}

func faqCategorySortOrder(raw json.RawMessage) (int, bool) {
	var n int64
	// PostgreSQL integer column bound; larger values are invalid input, not 500.
	if json.Unmarshal(raw, &n) != nil || n < 0 || n > 2147483647 {
		return 0, false
	}
	return int(n), true
}

func (s *projectSession) faqCategoryConflict(project, name, exclude string) (bool, error) {
	var taken bool
	err := s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM faq_categories WHERE project_id=$1 AND lower(name)=lower($2) AND ($3='' OR id<>$3))`, project, name, exclude).Scan(&taken)
	return taken, err
}

func (s *projectSession) createFaqCategory(p coreapi.Project) (*projectResponse, error) {
	for k := range s.wire.body {
		if k != "name" && k != "sortOrder" {
			return invalid(""), nil
		}
	}
	raw, ok := s.wire.body["name"]
	if !ok {
		return invalid("/name"), nil
	}
	name, ok := faqCategoryName(raw)
	if !ok {
		return invalid("/name"), nil
	}
	sortOrder := 0
	if raw, ok := s.wire.body["sortOrder"]; ok {
		if sortOrder, ok = faqCategorySortOrder(raw); !ok {
			return invalid("/sortOrder"), nil
		}
	}
	replay, key, fingerprint, err := s.faqReplay(p.ProjectId, "faq-category-create")
	if replay != nil {
		if replay.status != 201 {
			return replay, nil
		}
		var old coreapi.FaqCategory
		payload, _ := json.Marshal(replay.body)
		if err = json.Unmarshal(payload, &old); err != nil {
			return nil, err
		}
		var lifecycle string
		err = s.tx.QueryRow(s.ctx, "SELECT lifecycle FROM faq_categories WHERE id=$1", old.CategoryId).Scan(&lifecycle)
		if err != nil {
			return nil, err
		}
		if lifecycle == "archived" {
			return problem("ARCHIVED"), nil
		}
		old.Authorization = p.Authorization
		replay.body = old
		return replay, nil
	}
	if err != nil {
		return nil, err
	}
	taken, err := s.faqCategoryConflict(p.ProjectId, name, "")
	if err != nil {
		return nil, err
	}
	if taken {
		return invalid("/name"), nil
	}
	id := newEntityID("fct")
	_, err = s.tx.Exec(s.ctx, "INSERT INTO faq_categories(id,project_id,name,sort_order,metadata_version) VALUES($1,$2,$3,$4,$5)", id, p.ProjectId, name, sortOrder, randomSecretToken())
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return invalid("/name"), nil
		}
		return nil, err
	}
	row := faqCategoryRow{id: id, project: p.ProjectId, name: name, sortOrder: sortOrder, lifecycle: "active", version: ""}
	var version string
	if err = s.tx.QueryRow(s.ctx, "SELECT metadata_version FROM faq_categories WHERE id=$1", id).Scan(&version); err != nil {
		return nil, err
	}
	row.version = version
	body := faqCategoryRepresentation(p, row)
	return s.rememberFaq(p.ProjectId, "faq-category-create", key, fingerprint, &projectResponse{status: 201, body: body, etag: faqCategoryETag(body, version)})
}

func (s *projectSession) updateFaqCategory(p coreapi.Project, row faqCategoryRow) (*projectResponse, error) {
	if len(s.wire.body) == 0 {
		return invalid(""), nil
	}
	for k := range s.wire.body {
		if k != "name" && k != "sortOrder" {
			return invalid(""), nil
		}
	}
	name := row.name
	if raw, ok := s.wire.body["name"]; ok {
		var valid bool
		if name, valid = faqCategoryName(raw); !valid {
			return invalid("/name"), nil
		}
	}
	sortOrder := row.sortOrder
	if raw, ok := s.wire.body["sortOrder"]; ok {
		var valid bool
		if sortOrder, valid = faqCategorySortOrder(raw); !valid {
			return invalid("/sortOrder"), nil
		}
	}
	if name != row.name {
		taken, err := s.faqCategoryConflict(row.project, name, row.id)
		if err != nil {
			return nil, err
		}
		if taken {
			return invalid("/name"), nil
		}
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	current := faqCategoryRepresentation(p, row)
	if conditions[0] != faqCategoryETag(current, row.version) {
		return problem("RESOURCE_CONFLICT"), nil
	}
	version := randomSecretToken()
	_, err := s.tx.Exec(s.ctx, "UPDATE faq_categories SET name=$2,sort_order=$3,metadata_version=$4 WHERE id=$1", row.id, name, sortOrder, version)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return invalid("/name"), nil
		}
		return nil, err
	}
	row.name, row.sortOrder, row.version = name, sortOrder, version
	body := faqCategoryRepresentation(p, row)
	return &projectResponse{status: 200, body: body, etag: faqCategoryETag(body, version)}, nil
}

func (s *projectSession) archiveFaqCategory(p coreapi.Project, row faqCategoryRow) (*projectResponse, error) {
	replay, key, fingerprint, err := s.faqReplay(row.id, "faq-category-archive")
	if replay != nil || err != nil {
		return replay, err
	}
	if row.lifecycle == "archived" {
		body := faqCategoryRepresentation(p, row)
		return s.rememberFaq(row.id, "faq-category-archive", key, fingerprint, &projectResponse{status: 200, body: body, etag: faqCategoryETag(body, row.version)})
	}
	version := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `UPDATE faq_categories SET lifecycle='archived',archived_at=clock_timestamp(),metadata_version=$2 WHERE id=$1`, row.id, version); err != nil {
		return nil, err
	}
	// Category archive detaches ordinary memberships in the same transaction.
	// No FAQ content, WorkingCopy or Revision is copied, rewritten or archived.
	if _, err = s.tx.Exec(s.ctx, "DELETE FROM faq_category_assignments WHERE category_id=$1", row.id); err != nil {
		return nil, err
	}
	row.lifecycle, row.version = "archived", version
	body := faqCategoryRepresentation(p, row)
	return s.rememberFaq(row.id, "faq-category-archive", key, fingerprint, &projectResponse{status: 200, body: body, etag: faqCategoryETag(body, version)})
}

func (s *projectSession) faqCategoryAssignments(faqID, project, role string, lock bool) (coreapi.FaqCategoryAssignments, string, error) {
	query := "SELECT organization_version FROM faqs WHERE id=$1 AND deleted_at IS NULL"
	if lock {
		query += " FOR UPDATE"
	}
	var version string
	if err := s.tx.QueryRow(s.ctx, query, faqID).Scan(&version); err != nil {
		return coreapi.FaqCategoryAssignments{}, "", err
	}
	view := coreapi.FaqCategoryAssignments{FaqId: coreapi.Id(faqID), Categories: []coreapi.FaqCategorySummary{}, Version: coreapi.VersionToken(version)}
	rows, err := s.tx.Query(s.ctx, `SELECT c.id,c.name,c.sort_order FROM faq_category_assignments a
 JOIN faq_categories c ON c.id=a.category_id
 WHERE a.faq_id=$1 AND c.lifecycle='active'
 ORDER BY c.sort_order, c.name COLLATE "C", c.id COLLATE "C"`, faqID)
	if err != nil {
		return view, "", err
	}
	defer rows.Close()
	for rows.Next() {
		var item coreapi.FaqCategorySummary
		if err = rows.Scan(&item.CategoryId, &item.Name, &item.SortOrder); err != nil {
			return view, "", err
		}
		view.Categories = append(view.Categories, item)
	}
	if err = rows.Err(); err != nil {
		return view, "", err
	}
	b, _ := json.Marshal(view)
	return view, strconv.Quote(digest(version + "|" + s.principal + "|" + role + "|" + string(b))), nil
}

// The Project admission chain masks unknown and cross-Project FAQs identically
// before any assignment row is read or written.
func (s *projectSession) faqCategoryAssignmentsOperation(faqID string, op string) (*projectResponse, error) {
	if !idPattern.MatchString(faqID) {
		return invalid("/faqId"), nil
	}
	var project string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM faqs WHERE id=$1 AND deleted_at IS NULL", faqID).Scan(&project)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	write := op == "faq-category-assign"
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return reject, err
	}
	role := string(p.Authorization.Role)
	if write && !slices.Contains(actionsFor(role), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if write && p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if write {
		var activeLocales int
		if err = s.tx.QueryRow(s.ctx, "SELECT count(*) FROM faq_variants WHERE faq_id=$1 AND editorial_state<>'archived' AND deleted_at IS NULL", faqID).Scan(&activeLocales); err != nil {
			return nil, err
		}
		if activeLocales == 0 {
			return problem("ARCHIVED"), nil
		}
	}
	if !write {
		view, tag, err := s.faqCategoryAssignments(faqID, project, role, false)
		if err != nil {
			return nil, err
		}
		return &projectResponse{status: 200, body: view, etag: tag}, nil
	}
	return s.replaceFaqCategoryAssignments(faqID, project, role)
}

func (s *projectSession) replaceFaqCategoryAssignments(faqID, project, role string) (*projectResponse, error) {
	if len(s.wire.body) != 1 {
		return invalid(""), nil
	}
	raw, ok := s.wire.body["categoryIds"]
	if !ok || string(raw) == "null" {
		return invalid("/categoryIds"), nil
	}
	var ids []string
	if json.Unmarshal(raw, &ids) != nil || ids == nil {
		return invalid("/categoryIds"), nil
	}
	if len(ids) > faqCategoryAssignmentMax {
		return invalid("/categoryIds"), nil
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if !idPattern.MatchString(id) || seen[id] {
			return invalid("/categoryIds"), nil
		}
		seen[id] = true
	}
	replay, key, fingerprint, err := s.faqReplay(faqID, "faq-category-assign")
	if replay != nil || err != nil {
		return replay, err
	}
	view, tag, err := s.faqCategoryAssignments(faqID, project, role, true)
	if err != nil {
		return nil, err
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	if conditions[0] != tag {
		return problem("RESOURCE_CONFLICT"), nil
	}
	// Unknown, cross-Project or archived categories all fail one existence count
	// and share the same pointer: no category identity or count leaks.
	if len(ids) > 0 {
		var valid int
		if err = s.tx.QueryRow(s.ctx, `SELECT count(*) FROM faq_categories WHERE id=ANY($1) AND project_id=$2 AND lifecycle='active'`, ids, project).Scan(&valid); err != nil {
			return nil, err
		}
		if valid != len(ids) {
			return invalid("/categoryIds"), nil
		}
	}
	existing := map[string]bool{}
	for _, item := range view.Categories {
		existing[string(item.CategoryId)] = true
	}
	for id := range existing {
		if !seen[id] {
			if _, err = s.tx.Exec(s.ctx, "DELETE FROM faq_category_assignments WHERE faq_id=$1 AND category_id=$2", faqID, id); err != nil {
				return nil, err
			}
		}
	}
	for _, id := range ids {
		if !existing[id] {
			if _, err = s.tx.Exec(s.ctx, "INSERT INTO faq_category_assignments(faq_id,category_id) VALUES($1,$2)", faqID, id); err != nil {
				return nil, err
			}
		}
	}
	if _, err = s.tx.Exec(s.ctx, "UPDATE faqs SET organization_version=$2 WHERE id=$1", faqID, randomSecretToken()); err != nil {
		return nil, err
	}
	updated, updatedTag, err := s.faqCategoryAssignments(faqID, project, role, false)
	if err != nil {
		return nil, err
	}
	return s.rememberFaq(faqID, "faq-category-assign", key, fingerprint, &projectResponse{status: 200, body: updated, etag: updatedTag})
}

func (p *projectResponse) VisitListFaqCategoriesResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateFaqCategoryResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetFaqCategoryResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitUpdateFaqCategoryResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitArchiveFaqCategoryResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetFaqCategoryAssignmentsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitReplaceFaqCategoryAssignmentsResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (a *API) ListFaqCategories(ctx context.Context, r coreapi.ListFaqCategoriesRequestObject) (coreapi.ListFaqCategoriesResponseObject, error) {
	return a.projectOperation(ctx, "faq-category-list", r.ProjectId, r)
}

func (a *API) CreateFaqCategory(ctx context.Context, r coreapi.CreateFaqCategoryRequestObject) (coreapi.CreateFaqCategoryResponseObject, error) {
	return a.projectOperation(ctx, "faq-category-create", r.ProjectId, r)
}

func (a *API) GetFaqCategory(ctx context.Context, r coreapi.GetFaqCategoryRequestObject) (coreapi.GetFaqCategoryResponseObject, error) {
	return a.projectOperation(ctx, "faq-category-get", r.CategoryId, r)
}

func (a *API) UpdateFaqCategory(ctx context.Context, r coreapi.UpdateFaqCategoryRequestObject) (coreapi.UpdateFaqCategoryResponseObject, error) {
	return a.projectOperation(ctx, "faq-category-update", r.CategoryId, r)
}

func (a *API) ArchiveFaqCategory(ctx context.Context, r coreapi.ArchiveFaqCategoryRequestObject) (coreapi.ArchiveFaqCategoryResponseObject, error) {
	return a.projectOperation(ctx, "faq-category-archive", r.CategoryId, r)
}

func (a *API) GetFaqCategoryAssignments(ctx context.Context, r coreapi.GetFaqCategoryAssignmentsRequestObject) (coreapi.GetFaqCategoryAssignmentsResponseObject, error) {
	return a.projectOperation(ctx, "faq-category-assignments-get", r.FaqId, r)
}

func (a *API) ReplaceFaqCategoryAssignments(ctx context.Context, r coreapi.ReplaceFaqCategoryAssignmentsRequestObject) (coreapi.ReplaceFaqCategoryAssignmentsResponseObject, error) {
	return a.projectOperation(ctx, "faq-category-assign", r.FaqId, r)
}
