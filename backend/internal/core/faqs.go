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
	return strconv.Quote(etagFromJSON(version, f))
}

func (s *projectSession) faqRepresentation(id string, p coreapi.Project) (coreapi.Faq, error) {
	f, _, err := s.faqRepresentationWithVersion(id, p)
	return f, err
}

func (s *projectSession) faqRepresentationWithVersion(id string, p coreapi.Project) (coreapi.Faq, string, error) {
	var version string
	if err := s.tx.QueryRow(s.ctx, "SELECT metadata_version FROM faqs WHERE id=$1 AND deleted_at IS NULL", id).Scan(&version); err != nil {
		return coreapi.Faq{}, "", err
	}
	items, err := s.faqRepresentations([]string{id}, p)
	if err != nil {
		return coreapi.Faq{}, "", err
	}
	return items[0], version, nil
}

// faqRepresentations assembles the identity views of the given FAQs with four
// statements whatever their number: Locales, Variant summaries, deleted
// Variants and active category assignments. The result keeps the input order
// and matches faqRepresentationWithVersion row for row.
func (s *projectSession) faqRepresentations(ids []string, p coreapi.Project) ([]coreapi.Faq, error) {
	out := make([]coreapi.Faq, len(ids))
	index := make(map[string]int, len(ids))
	categories := make(map[string][]coreapi.FaqCategorySummary, len(ids))
	variantsByFaq := make(map[string][]coreapi.FaqVariantSummary, len(ids))
	deletedByFaq := make(map[string][]coreapi.DeletedFaqVariantSummary, len(ids))
	for i, id := range ids {
		index[id] = i
		out[i] = coreapi.Faq{FaqId: id, ProjectId: p.ProjectId, Authorization: p.Authorization, Locales: []string{}, Categories: &[]coreapi.FaqCategorySummary{}, Variants: &[]coreapi.FaqVariantSummary{}}
	}
	if len(ids) == 0 {
		return out, nil
	}

	rows, err := s.tx.Query(s.ctx, `SELECT faq_id,locale FROM faq_variants WHERE faq_id = ANY($1) AND deleted_at IS NULL
 ORDER BY faq_id COLLATE "C", locale COLLATE "C"`, ids)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var faqID, locale string
		if err = rows.Scan(&faqID, &locale); err != nil {
			break
		}
		out[index[faqID]].Locales = append(out[index[faqID]].Locales, locale)
	}
	if err == nil {
		err = rows.Err()
	}
	rows.Close()
	if err != nil {
		return nil, err
	}

	// P5-T003: additive read-only per-Locale editorial summary. The WorkingCopy
	// row is created in the same transaction as the variant, so the join is
	// total; every active locale yields exactly one summary entry.
	vrows, err := s.tx.Query(s.ctx, `SELECT v.faq_id,v.locale,v.editorial_state,v.approved_revision,v.review_revision,w.question,w.audience
 FROM faq_variants v
 JOIN faq_working_copies w ON w.faq_id=v.faq_id AND w.locale=v.locale
 WHERE v.faq_id = ANY($1) AND v.deleted_at IS NULL
 ORDER BY v.faq_id COLLATE "C", v.locale COLLATE "C"`, ids)
	if err != nil {
		return nil, err
	}
	for vrows.Next() {
		var faqID string
		var item coreapi.FaqVariantSummary
		var approved, review *int
		var audience string
		if err = vrows.Scan(&faqID, &item.Locale, &item.EditorialState, &approved, &review, &item.Question, &audience); err != nil {
			break
		}
		item.ApprovedRevision = revisionNullable(approved)
		item.ReviewRevision = revisionNullable(review)
		if coreapi.Audience(audience).Valid() {
			item.Audience = (*coreapi.Audience)(&audience)
		}
		variantsByFaq[faqID] = append(variantsByFaq[faqID], item)
	}
	if err == nil {
		err = vrows.Err()
	}
	vrows.Close()
	if err != nil {
		return nil, err
	}

	drows, err := s.tx.Query(s.ctx, `SELECT v.faq_id,v.locale,w.question,v.deleted_at,v.deleted_by,
 NULLIF(btrim(u.display_name),'')
 FROM faq_variants v
 JOIN faq_working_copies w ON w.faq_id=v.faq_id AND w.locale=v.locale
 LEFT JOIN organization_memberships om ON om.organization_id=$2 AND om.user_id=v.deleted_by
 LEFT JOIN users u ON u.id=om.user_id
 WHERE v.faq_id = ANY($1) AND v.deleted_at IS NOT NULL
 ORDER BY v.faq_id COLLATE "C", v.deleted_at DESC, v.locale COLLATE "C"`, ids, p.OrganizationId)
	if err != nil {
		return nil, err
	}
	for drows.Next() {
		var faqID string
		var dv coreapi.DeletedFaqVariantSummary
		var deletedByName *string
		if err = drows.Scan(&faqID, &dv.Locale, &dv.Question, &dv.DeletedAt, &dv.DeletedBy, &deletedByName); err != nil {
			break
		}
		if deletedByName != nil {
			dv.DeletedByName = nullable.NewNullableWithValue(*deletedByName)
		} else {
			dv.DeletedByName = nullable.NewNullNullable[string]()
		}
		deletedByFaq[faqID] = append(deletedByFaq[faqID], dv)
	}
	if err == nil {
		err = drows.Err()
	}
	drows.Close()
	if err != nil {
		return nil, err
	}

	crows, err := s.tx.Query(s.ctx, `SELECT a.faq_id,c.id,c.name,c.sort_order FROM faq_category_assignments a
 JOIN faq_categories c ON c.id=a.category_id
 WHERE a.faq_id = ANY($1) AND c.lifecycle='active'
 ORDER BY a.faq_id COLLATE "C", c.sort_order, c.name COLLATE "C", c.id COLLATE "C"`, ids)
	if err != nil {
		return nil, err
	}
	for crows.Next() {
		var faqID string
		var item coreapi.FaqCategorySummary
		if err = crows.Scan(&faqID, &item.CategoryId, &item.Name, &item.SortOrder); err != nil {
			break
		}
		categories[faqID] = append(categories[faqID], item)
	}
	if err == nil {
		err = crows.Err()
	}
	crows.Close()
	if err != nil {
		return nil, err
	}

	for i, id := range ids {
		if list := variantsByFaq[id]; len(list) > 0 {
			out[i].Variants = &list
		}
		if list := deletedByFaq[id]; len(list) > 0 {
			out[i].DeletedVariants = &list
		}
		if list := categories[id]; len(list) > 0 {
			out[i].Categories = &list
		}
	}
	return out, nil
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
			raw, err := json.Marshal(replay.body)
			if err != nil {
				return nil, err
			}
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
	answer, err := json.Marshal(in.Answer)
	if err != nil {
		return nil, err
	}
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
	rawQ := q.Get("q")
	if !utf8.ValidString(rawQ) || utf8.RuneCountInString(rawQ) > 160 || strings.ContainsRune(rawQ, 0) {
		return invalid("/q"), nil
	}
	keyword := strings.TrimSpace(rawQ)
	editorialState := q.Get("editorialState")
	if q.Has("editorialState") && editorialState != "draft" && editorialState != "in_review" && editorialState != "approved" {
		return invalid("/editorialState"), nil
	}
	audience := q.Get("audience")
	if q.Has("audience") {
		switch audience {
		case "Customer", "Partner", "Internal", "Public", "Private":
		default:
			return invalid("/audience"), nil
		}
	}
	locale := ""
	if q.Has("locale") {
		rawLoc := q.Get("locale")
		if !localePattern.MatchString(rawLoc) {
			return invalid("/locale"), nil
		}
		locale = normalizeLocale(rawLoc)
	}
	sortBy := "id"
	if q.Has("sort") {
		switch q.Get("sort") {
		case "id", "updated_at", "created_at":
			sortBy = q.Get("sort")
		default:
			return invalid("/sort"), nil
		}
	}
	orderDir := "asc"
	if q.Has("order") {
		switch q.Get("order") {
		case "asc", "desc":
			orderDir = q.Get("order")
		default:
			return invalid("/order"), nil
		}
	}
	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("faq-list",
		p.ProjectId,
		strconv.FormatBool(q.Has("categoryId")), categoryID,
		strconv.FormatBool(uncategorized),
		strconv.FormatBool(q.Has("q")), keyword,
		strconv.FormatBool(q.Has("editorialState")), editorialState,
		strconv.FormatBool(q.Has("audience")), audience,
		strconv.FormatBool(q.Has("locale")), locale,
		sortBy, orderDir,
	)
	expectedKeys := 1
	if sortBy != "id" {
		expectedKeys = 2
	}
	hasCursor := q.Has("cursor")
	var cursorKeys []string
	var cursorTS time.Time
	if hasCursor {
		keys, cursorReject := s.decodeKeysetCursor(q.Get("cursor"), "faq-list", p.ProjectId, generation, limit, filterDigest, expectedKeys)
		if cursorReject != nil {
			return cursorReject, nil
		}
		if expectedKeys == 2 {
			parsed, parseErr := time.Parse(time.RFC3339Nano, keys[0])
			if parseErr != nil {
				return problem("INVALID_CURSOR"), nil
			}
			cursorTS = parsed
		}
		cursorKeys = keys
	} else if categoryID != "" {
		var active bool
		if err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM faq_categories WHERE id=$1 AND project_id=$2 AND lifecycle='active')", categoryID, p.ProjectId).Scan(&active); err != nil {
			return nil, err
		}
		if !active {
			return invalid("/categoryId"), nil
		}
	}
	updatedExpr := `COALESCE((SELECT MAX(fw.updated_at) FROM faq_working_copies fw JOIN faq_variants fv ON fv.faq_id=fw.faq_id AND fv.locale=fw.locale WHERE fw.faq_id=f.id AND fv.deleted_at IS NULL), f.created_at)`
	whereSQL := ` WHERE f.project_id=$1 AND f.deleted_at IS NULL
	  AND ($2='' OR EXISTS (SELECT 1 FROM faq_category_assignments a JOIN faq_categories c ON c.id=a.category_id WHERE a.faq_id=f.id AND a.category_id=$2 AND c.lifecycle='active'))
	  AND ($3=FALSE OR NOT EXISTS (SELECT 1 FROM faq_category_assignments a JOIN faq_categories c ON c.id=a.category_id WHERE a.faq_id=f.id AND c.lifecycle='active'))
	  AND ($4='' OR strpos(lower(f.id),lower($4))>0 OR EXISTS (SELECT 1 FROM faq_working_copies fw JOIN faq_variants fv ON fv.faq_id=fw.faq_id AND fv.locale=fw.locale WHERE fw.faq_id=f.id AND fv.deleted_at IS NULL AND strpos(lower(fw.question),lower($4))>0))
	  AND ($5='' OR EXISTS (SELECT 1 FROM faq_variants fv WHERE fv.faq_id=f.id AND fv.deleted_at IS NULL AND fv.editorial_state::text=$5))
	  AND ($6='' OR EXISTS (SELECT 1 FROM faq_working_copies fw JOIN faq_variants fv ON fv.faq_id=fw.faq_id AND fv.locale=fw.locale WHERE fw.faq_id=f.id AND fv.deleted_at IS NULL AND fw.audience::text=$6))
	  AND ($7='' OR EXISTS (SELECT 1 FROM faq_variants fv WHERE fv.faq_id=f.id AND fv.deleted_at IS NULL AND lower(fv.locale)=lower($7)))`
	baseArgs := []any{p.ProjectId, categoryID, uncategorized, keyword, editorialState, audience, locale}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM faqs f`+whereSQL, baseArgs...).Scan(&total); err != nil {
		return nil, err
	}
	args := append([]any(nil), baseArgs...)
	cursorClause := ""
	if hasCursor {
		if sortBy == "id" {
			args = append(args, cursorKeys[0])
			if orderDir == "desc" {
				cursorClause = ` AND f.id COLLATE "C" < $8 COLLATE "C"`
			} else {
				cursorClause = ` AND f.id COLLATE "C" > $8 COLLATE "C"`
			}
		} else {
			tsExpr := updatedExpr
			if sortBy == "created_at" {
				tsExpr = "f.created_at"
			}
			args = append(args, cursorTS, cursorKeys[1])
			if orderDir == "desc" {
				cursorClause = ` AND (` + tsExpr + `, f.id COLLATE "C") < ($8, $9 COLLATE "C")`
			} else {
				cursorClause = ` AND (` + tsExpr + `, f.id COLLATE "C") > ($8, $9 COLLATE "C")`
			}
		}
	}
	orderSQL := ` ORDER BY f.id COLLATE "C" ASC`
	switch {
	case sortBy == "id" && orderDir == "desc":
		orderSQL = ` ORDER BY f.id COLLATE "C" DESC`
	case sortBy == "updated_at" && orderDir == "desc":
		orderSQL = ` ORDER BY ` + updatedExpr + ` DESC, f.id COLLATE "C" DESC`
	case sortBy == "updated_at":
		orderSQL = ` ORDER BY ` + updatedExpr + ` ASC, f.id COLLATE "C" ASC`
	case sortBy == "created_at" && orderDir == "desc":
		orderSQL = ` ORDER BY f.created_at DESC, f.id COLLATE "C" DESC`
	case sortBy == "created_at":
		orderSQL = ` ORDER BY f.created_at ASC, f.id COLLATE "C" ASC`
	}
	limitParam := "$" + strconv.Itoa(len(args)+1)
	args = append(args, limit+1)
	rows, err := s.tx.Query(s.ctx, `SELECT f.id, `+updatedExpr+`, f.created_at FROM faqs f`+whereSQL+cursorClause+orderSQL+` LIMIT `+limitParam, args...)
	if err != nil {
		return nil, err
	}
	type faqSortRow struct {
		id                 string
		updatedAt, created time.Time
	}
	picked := []faqSortRow{}
	for rows.Next() {
		var r faqSortRow
		if err = rows.Scan(&r.id, &r.updatedAt, &r.created); err != nil {
			break
		}
		picked = append(picked, r)
	}
	if err == nil {
		err = rows.Err()
	}
	rows.Close()
	if err != nil {
		return nil, err
	}
	hasMore := len(picked) > limit
	if hasMore {
		picked = picked[:limit]
	}
	ids := make([]string, len(picked))
	for i, r := range picked {
		ids[i] = r.id
	}
	// One batch for the whole page instead of five statements per FAQ.
	items, err := s.faqRepresentations(ids, p)
	if err != nil {
		return nil, err
	}
	result := coreapi.FaqList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(picked) > 0 {
		last := picked[len(picked)-1]
		if sortBy == "updated_at" {
			result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("faq-list", p.ProjectId, generation, limit, filterDigest, last.updatedAt.UTC().Format(time.RFC3339Nano), last.id))
		} else if sortBy == "created_at" {
			result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("faq-list", p.ProjectId, generation, limit, filterDigest, last.created.UTC().Format(time.RFC3339Nano), last.id))
		} else {
			result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("faq-list", p.ProjectId, generation, limit, filterDigest, last.id))
		}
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
	raw, err := json.Marshal(r.body)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, "INSERT INTO faq_requests(principal_id,scope,operation,request_key,fingerprint,response_body,response_etag,response_status) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", s.principal, scope, op, key, fp, raw, r.etag, r.status)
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
