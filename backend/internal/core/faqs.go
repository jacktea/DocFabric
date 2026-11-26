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

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// FAQ authorization is Project-scoped; neither Space nor Audience grants access.
func (s *projectSession) faqOperation(id string, q url.Values, op string) (*projectResponse, error) {
	project := id
	if op != "faq-create" && op != "faq-list" {
		if !idPattern.MatchString(id) {
			return invalid("/faqId"), nil
		}
		err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM faqs WHERE id=$1 AND deleted_at IS NULL", id).Scan(&project)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	write := op == "faq-create" || op == "faq-locale-create"
	if write && !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if write && p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	switch op {
	case "faq-create", "faq-locale-create":
		return s.createFaq(p, id, op)
	case "faq-list":
		return s.listFaqs(p, q)
	default:
		f, version, err := s.faqRepresentationWithVersion(id, p)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		return &projectResponse{status: 200, body: f, etag: faqETag(f, version)}, nil
	}
}
func faqETag(f coreapi.Faq, version string) string {
	b, _ := json.Marshal(f)
	return strconv.Quote(digest(version + string(b)))
}

func (s *projectSession) faqRepresentation(id string, p coreapi.Project) (coreapi.Faq, error) {
	f, _, err := s.faqRepresentationWithVersion(id, p)
	return f, err
}

func (s *projectSession) faqRepresentationWithVersion(id string, p coreapi.Project) (coreapi.Faq, string, error) {
	f := coreapi.Faq{FaqId: id, ProjectId: p.ProjectId, Authorization: p.Authorization, Locales: []string{}, Categories: &[]coreapi.FaqCategorySummary{}, Variants: &[]coreapi.FaqVariantSummary{}}
	var version string
	if err := s.tx.QueryRow(s.ctx, "SELECT metadata_version FROM faqs WHERE id=$1 AND deleted_at IS NULL", id).Scan(&version); err != nil {
		return f, "", err
	}
	rows, err := s.tx.Query(s.ctx, "SELECT locale FROM faq_variants WHERE faq_id=$1 AND deleted_at IS NULL ORDER BY locale COLLATE \"C\"", id)
	if err != nil {
		return f, "", err
	}
	defer rows.Close()
	for rows.Next() {
		var locale string
		if err = rows.Scan(&locale); err != nil {
			return f, "", err
		}
		f.Locales = append(f.Locales, locale)
	}
	if err = rows.Err(); err != nil {
		return f, "", err
	}
	rows.Close()
	// P5-T003: additive read-only per-Locale editorial summary. The WorkingCopy
	// row is created in the same transaction as the variant, so the join is
	// total; every active locale of f.Locales yields exactly one summary entry.
	variants := []coreapi.FaqVariantSummary{}
	vrows, err := s.tx.Query(s.ctx, `SELECT v.locale,v.editorial_state,v.approved_revision,v.review_revision,w.question,w.audience
 FROM faq_variants v
 JOIN faq_working_copies w ON w.faq_id=v.faq_id AND w.locale=v.locale
 WHERE v.faq_id=$1 AND v.deleted_at IS NULL
 ORDER BY v.locale COLLATE "C"`, id)
	if err != nil {
		return f, "", err
	}
	defer vrows.Close()
	for vrows.Next() {
		var item coreapi.FaqVariantSummary
		var approved, review *int
		var audience string
		if err = vrows.Scan(&item.Locale, &item.EditorialState, &approved, &review, &item.Question, &audience); err != nil {
			return f, "", err
		}
		item.ApprovedRevision = revisionNullable(approved)
		item.ReviewRevision = revisionNullable(review)
		if coreapi.Audience(audience).Valid() {
			item.Audience = (*coreapi.Audience)(&audience)
		}
		variants = append(variants, item)
	}
	if err = vrows.Err(); err != nil {
		return f, "", err
	}
	vrows.Close()
	f.Variants = &variants
	drows, err := s.tx.Query(s.ctx, `SELECT v.locale,w.question,v.deleted_at,v.deleted_by,
 NULLIF(btrim(u.display_name),'')
 FROM faq_variants v
 JOIN faq_working_copies w ON w.faq_id=v.faq_id AND w.locale=v.locale
 LEFT JOIN organization_memberships om ON om.organization_id=$2 AND om.user_id=v.deleted_by
 LEFT JOIN users u ON u.id=om.user_id
 WHERE v.faq_id=$1 AND v.deleted_at IS NOT NULL
 ORDER BY v.deleted_at DESC, v.locale COLLATE "C"`, id, p.OrganizationId)
	if err != nil {
		return f, "", err
	}
	defer drows.Close()
	deletedVariants := []coreapi.DeletedFaqVariantSummary{}
	for drows.Next() {
		var dv coreapi.DeletedFaqVariantSummary
		var deletedByName *string
		if err = drows.Scan(&dv.Locale, &dv.Question, &dv.DeletedAt, &dv.DeletedBy, &deletedByName); err != nil {
			return f, "", err
		}
		if deletedByName != nil {
			dv.DeletedByName = nullable.NewNullableWithValue(*deletedByName)
		} else {
			dv.DeletedByName = nullable.NewNullNullable[string]()
		}
		deletedVariants = append(deletedVariants, dv)
	}
	if err = drows.Err(); err != nil {
		return f, "", err
	}
	drows.Close()
	if len(deletedVariants) > 0 {
		f.DeletedVariants = &deletedVariants
	}
	categories := []coreapi.FaqCategorySummary{}
	crows, err := s.tx.Query(s.ctx, `SELECT c.id,c.name,c.sort_order FROM faq_category_assignments a
 JOIN faq_categories c ON c.id=a.category_id
 WHERE a.faq_id=$1 AND c.lifecycle='active'
 ORDER BY c.sort_order, c.name COLLATE "C", c.id COLLATE "C"`, id)
	if err != nil {
		return f, "", err
	}
	defer crows.Close()
	for crows.Next() {
		var item coreapi.FaqCategorySummary
		if err = crows.Scan(&item.CategoryId, &item.Name, &item.SortOrder); err != nil {
			return f, "", err
		}
		categories = append(categories, item)
	}
	f.Categories = &categories
	return f, version, crows.Err()
}
func (s *projectSession) createFaq(p coreapi.Project, id, op string) (*projectResponse, error) {
	locale := field(s.wire.body, "locale")
	if !localePattern.MatchString(locale) {
		return invalid("/locale"), nil
	}
	for k := range s.wire.body {
		if !slices.Contains([]string{"locale", "question", "answer", "audience"}, k) {
			return invalid(""), nil
		}
	}
	original := s.wire.body
	input := map[string]json.RawMessage{}
	for k, v := range original {
		if k != "locale" {
			input[k] = v
		}
	}
	input["expectedApprovedRevision"] = json.RawMessage("null")
	s.wire.body = input
	in, reject, err := s.faqSaveInput()
	s.wire.body = original
	if reject != nil || err != nil {
		return reject, err
	}
	if reject, err = s.validateFaqAnswerRefs(p.ProjectId, locale, in.Answer); reject != nil || err != nil {
		return reject, err
	}
	scope := id
	if op == "faq-locale-create" {
		scope += "|" + locale
	}
	replay, key, fp, err := s.faqReplay(scope, op)
	if err != nil {
		return nil, err
	}
	if replay != nil {
		if replay.status == 201 {
			raw, _ := json.Marshal(replay.body)
			var old coreapi.Faq
			if err = json.Unmarshal(raw, &old); err != nil {
				return nil, err
			}
			var state string
			err = s.tx.QueryRow(s.ctx, "SELECT v.editorial_state FROM faq_variants v JOIN faqs f ON f.id=v.faq_id WHERE v.faq_id=$1 AND v.locale=$2 AND f.deleted_at IS NULL AND v.deleted_at IS NULL", old.FaqId, locale).Scan(&state)
			if errors.Is(err, pgx.ErrNoRows) {
				return problem("NOT_FOUND"), nil
			}
			if err != nil {
				return nil, err
			}
			if state == "archived" {
				return problem("ARCHIVED"), nil
			}
			old.Authorization = p.Authorization
			replay.body = old
		}
		return replay, nil
	}
	if op == "faq-create" {
		id = newEntityID("faq")
		if _, err = s.tx.Exec(s.ctx, "INSERT INTO faqs(id,project_id,metadata_version) VALUES($1,$2,$3)", id, p.ProjectId, randomSecretToken()); err != nil {
			return nil, err
		}
	} else {
		var exists bool
		if err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM faq_variants WHERE faq_id=$1 AND locale=$2)", id, locale).Scan(&exists); err != nil {
			return nil, err
		}
		if exists {
			return problem("EDITORIAL_CONFLICT"), nil
		}
	}
	if _, err = s.tx.Exec(s.ctx, "INSERT INTO faq_variants(faq_id,locale) VALUES($1,$2)", id, locale); err != nil {
		return nil, err
	}
	answer, _ := json.Marshal(in.Answer)
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES($1,$2,$3,$4,$5,$6)`, id, locale, randomSecretToken(), in.Question, in.Audience, answer); err != nil {
		return nil, err
	}
	f, err := s.faqRepresentation(id, p)
	if err != nil {
		return nil, err
	}
	return s.rememberFaq(scope, op, key, fp, &projectResponse{status: 201, body: f})
}
func (s *projectSession) listFaqs(p coreapi.Project, q url.Values) (*projectResponse, error) {
	limit := 50
	var err error
	if q.Has("limit") {
		limit, err = strconv.Atoi(q.Get("limit"))
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	categoryID := ""
	if q.Has("categoryId") {
		if q.Has("uncategorized") {
			return invalid("/categoryId"), nil
		}
		categoryID = q.Get("categoryId")
		if !idPattern.MatchString(categoryID) {
			return invalid("/categoryId"), nil
		}
	}
	uncategorized := false
	if q.Has("uncategorized") {
		if q.Get("uncategorized") != "true" {
			return invalid("/uncategorized"), nil
		}
		uncategorized = true
	}
	filterKey := ""
	if categoryID != "" {
		filterKey = "category:" + categoryID
	} else if uncategorized {
		filterKey = "uncategorized"
	}
	var generation int64
	if err = s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1", p.OrganizationId).Scan(&generation); err != nil {
		return nil, err
	}
	items := []coreapi.Faq{}
	offset := 0
	expiry := time.Now().Add(15 * time.Minute)
	if q.Has("cursor") {
		var actor, scope, kind, savedFilter string
		var savedLimit int
		var gen int64
		var data []byte
		err = s.tx.QueryRow(s.ctx, `SELECT principal_id,scope,kind,page_limit,permission_generation,filter_key,items,page_offset,expires_at FROM faq_list_snapshots WHERE handle=$1 AND expires_at>clock_timestamp()`, q.Get("cursor")).Scan(&actor, &scope, &kind, &savedLimit, &gen, &savedFilter, &data, &offset, &expiry)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("INVALID_CURSOR"), nil
		}
		if err != nil {
			return nil, err
		}
		if actor != s.principal || scope != p.ProjectId || kind != "faq" || savedLimit != limit || gen != generation || savedFilter != filterKey {
			return problem("INVALID_CURSOR"), nil
		}
		if err = json.Unmarshal(data, &items); err != nil {
			return nil, err
		}
	} else {
		// A fresh page validates the filter; a continuation is decided entirely
		// by the saved scope and filter, even if the category no longer exists.
		if categoryID != "" {
			var active bool
			if err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM faq_categories WHERE id=$1 AND project_id=$2 AND lifecycle='active')", categoryID, p.ProjectId).Scan(&active); err != nil {
				return nil, err
			}
			if !active {
				return invalid("/categoryId"), nil
			}
		}
		var rows pgx.Rows
		switch {
		case categoryID != "":
			rows, err = s.tx.Query(s.ctx, `SELECT f.id FROM faqs f
 JOIN faq_category_assignments a ON a.faq_id=f.id
 JOIN faq_categories c ON c.id=a.category_id
 WHERE f.project_id=$1 AND f.deleted_at IS NULL AND a.category_id=$2 AND c.lifecycle='active'
 ORDER BY f.id COLLATE "C"`, p.ProjectId, categoryID)
		case uncategorized:
			rows, err = s.tx.Query(s.ctx, `SELECT f.id FROM faqs f
 WHERE f.project_id=$1 AND f.deleted_at IS NULL AND NOT EXISTS (
   SELECT 1 FROM faq_category_assignments a JOIN faq_categories c ON c.id=a.category_id
   WHERE a.faq_id=f.id AND c.lifecycle='active')
 ORDER BY f.id COLLATE "C"`, p.ProjectId)
		default:
			rows, err = s.tx.Query(s.ctx, "SELECT id FROM faqs WHERE project_id=$1 AND deleted_at IS NULL ORDER BY id COLLATE \"C\"", p.ProjectId)
		}
		if err != nil {
			return nil, err
		}
		ids := []string{}
		for rows.Next() {
			var id string
			if err = rows.Scan(&id); err != nil {
				break
			}
			ids = append(ids, id)
		}
		if err == nil {
			err = rows.Err()
		}
		rows.Close()
		if err != nil {
			return nil, err
		}
		for _, id := range ids {
			f, e := s.faqRepresentation(id, p)
			if e != nil {
				return nil, e
			}
			items = append(items, f)
		}
	}
	if offset < 0 || offset > len(items) {
		return problem("INVALID_CURSOR"), nil
	}
	end := min(offset+limit, len(items))
	result := coreapi.FaqList{Items: items[offset:end], NextCursor: nullable.NewNullNullable[string]()}
	if end < len(items) {
		handle := randomSecretToken()
		data, _ := json.Marshal(items)
		_, err = s.tx.Exec(s.ctx, `INSERT INTO faq_list_snapshots(handle,principal_id,scope,kind,page_limit,permission_generation,filter_key,items,page_offset,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, handle, s.principal, p.ProjectId, "faq", limit, generation, filterKey, data, end, expiry)
		if err != nil {
			return nil, err
		}
		result.NextCursor = nullable.NewNullableWithValue(handle)
	}
	return &projectResponse{status: 200, body: result}, nil
}
func (p *projectResponse) VisitCreateFaqResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitCreateFaqLocaleResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetFaqResponse(w http.ResponseWriter) error   { return p.write(w) }
func (p *projectResponse) VisitListFaqsResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitGetFaqWorkingCopyResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitSaveFaqWorkingCopyResponse(w http.ResponseWriter) error {
	return p.write(w)
}

// Prevent accidental acceptance of a blank question despite valid JSON type.
func faqQuestionValid(question string) bool { return strings.TrimSpace(question) != "" }
func (s *projectSession) faqReplay(scope, op string) (*projectResponse, string, string, error) {
	keys := s.wire.request.Header.Values("Idempotency-Key")
	if len(keys) != 1 || !keyPattern.MatchString(keys[0]) {
		return problem("MALFORMED_REQUEST"), "", "", nil
	}
	key := keys[0]
	var locked bool
	err := s.tx.QueryRow(s.ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", s.principal+"|"+scope+"|"+op+"|"+key).Scan(&locked)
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
	err = s.tx.QueryRow(s.ctx, "SELECT fingerprint,response_body,response_etag,response_status FROM faq_requests WHERE principal_id=$1 AND scope=$2 AND operation=$3 AND request_key=$4 AND completed_at>clock_timestamp()-interval '24 hours'", s.principal, scope, op, key).Scan(&old, &data, &tag, &status)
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
	_, err = s.tx.Exec(s.ctx, "DELETE FROM faq_requests WHERE principal_id=$1 AND scope=$2 AND operation=$3 AND request_key=$4", s.principal, scope, op, key)
	return nil, key, fp, err
}
func (s *projectSession) rememberFaq(scope, op, key, fp string, r *projectResponse) (*projectResponse, error) {
	raw, _ := json.Marshal(r.body)
	_, err := s.tx.Exec(s.ctx, "INSERT INTO faq_requests(principal_id,scope,operation,request_key,fingerprint,response_body,response_etag,response_status) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", s.principal, scope, op, key, fp, raw, r.etag, r.status)
	return r, err
}

func (a *API) CreateFaq(ctx context.Context, r coreapi.CreateFaqRequestObject) (coreapi.CreateFaqResponseObject, error) {
	return a.projectOperation(ctx, "faq-create", r.ProjectId, r)
}

func (a *API) ListFaqs(ctx context.Context, r coreapi.ListFaqsRequestObject) (coreapi.ListFaqsResponseObject, error) {
	return a.projectOperation(ctx, "faq-list", r.ProjectId, r)
}

func (a *API) GetFaq(ctx context.Context, r coreapi.GetFaqRequestObject) (coreapi.GetFaqResponseObject, error) {
	return a.projectOperation(ctx, "faq-get", r.FaqId, r)
}

func (a *API) CreateFaqLocale(ctx context.Context, r coreapi.CreateFaqLocaleRequestObject) (coreapi.CreateFaqLocaleResponseObject, error) {
	return a.projectOperation(ctx, "faq-locale-create", r.FaqId, r)
}

func (a *API) GetFaqWorkingCopy(ctx context.Context, r coreapi.GetFaqWorkingCopyRequestObject) (coreapi.GetFaqWorkingCopyResponseObject, error) {
	return a.projectOperation(ctx, "faq-draft-get", r.FaqId, r)
}

func (a *API) SaveFaqWorkingCopy(ctx context.Context, r coreapi.SaveFaqWorkingCopyRequestObject) (coreapi.SaveFaqWorkingCopyResponseObject, error) {
	return a.projectOperation(ctx, "faq-draft-save", r.FaqId, r)
}

func (a *API) CreateFaqRevision(ctx context.Context, r coreapi.CreateFaqRevisionRequestObject) (coreapi.CreateFaqRevisionResponseObject, error) {
	return a.projectOperation(ctx, "faq-revision-create", r.FaqId, r)
}

func (a *API) ListFaqRevisions(ctx context.Context, r coreapi.ListFaqRevisionsRequestObject) (coreapi.ListFaqRevisionsResponseObject, error) {
	return a.projectOperation(ctx, "faq-revision-list", r.FaqId, r)
}

func (a *API) GetFaqEditorial(ctx context.Context, r coreapi.GetFaqEditorialRequestObject) (coreapi.GetFaqEditorialResponseObject, error) {
	return a.projectOperation(ctx, "faq-editorial-get", r.FaqId, r)
}

func (a *API) ApplyFaqEditorialAction(ctx context.Context, r coreapi.ApplyFaqEditorialActionRequestObject) (coreapi.ApplyFaqEditorialActionResponseObject, error) {
	return a.projectOperation(ctx, "faq-editorial-action", r.FaqId, r)
}
