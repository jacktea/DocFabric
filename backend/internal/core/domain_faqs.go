package core

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// FaqResult holds a Project FAQ representation + ETag (+ initial WorkingCopy ETag on creation).
type FaqResult struct {
	Faq             coreapi.Faq
	ETag            string
	WorkingCopyETag string
	Locale          string
	Question        string
	Audience        coreapi.Audience
}

// CreateFaqDraftInput creates an FAQ or adds a locale variant draft.
type CreateFaqDraftInput struct {
	ProjectID          string
	FaqID              string // non-empty for faq-locale-create
	IsLocaleCreate     bool
	Locale             string
	UseProjectDefault  bool // true when MCP omits locale
	Question           string
	Audience           string
	Answer             any
	AnswerPointer      string
	ReferencedAssetIDs []string
	IdempotencyKey     string
	HasIdempotency     bool
	Fingerprint        string
	Operation          string
	ParseRESTBody      func() (string, coreapi.FaqSaveWorkingCopy, *DomainError)
	ResolveMCPAnswer   func() (answer any, refAssetIDs []string, err error)
}

// FaqWorkingCopyResult holds an FAQ WorkingCopy + strong ETag.
type FaqWorkingCopyResult struct {
	WorkingCopy coreapi.FaqWorkingCopy
	ETag        string
}

// SaveFaqWorkingCopyInput updates an existing FAQ WorkingCopy via either REST
// If-Match + expectedApprovedRevision OR MCP expectedETag + lossy guard.
type SaveFaqWorkingCopyInput struct {
	ProjectID               *string // optional project guard (MCP)
	FaqID                   string
	Locale                  *string
	IfMatch                 string
	HasIfMatch              bool
	IfMatchCount            int
	UseETagPreconditionOnly bool
	ExpectedETag            string
	ConfirmLossyOverwrite   bool
	Question                string
	Audience                *string
	Answer                  any
	AnswerPointer           string
	ReferencedAssetIDs      []string
	Operation               string
	ParseRESTBody           func() (coreapi.FaqSaveWorkingCopy, *DomainError)
	ResolveMCPAnswer        func() (answer any, refAssetIDs []string, err error)
}

// SaveFaqWorkingCopyResult holds the updated FAQ WorkingCopy + overwritten rich blocks.
type SaveFaqWorkingCopyResult struct {
	WorkingCopy           coreapi.FaqWorkingCopy
	ProjectID             string
	EditorialState        string
	ETag                  string
	OverwrittenRichBlocks []string
}

// FreezeFaqRevisionInput snapshots an FAQ WorkingCopy into faq_revisions.
type FreezeFaqRevisionInput struct {
	FaqID                      string
	Locale                     string
	ExpectedApprovedRevision   nullable.Nullable[coreapi.NullableRevisionNumber]
	ExpectedWorkingCopyVersion string
	IdempotencyKey             string
	Operation                  string
	ParseRESTBody              func() (nullable.Nullable[coreapi.NullableRevisionNumber], string, *DomainError)
}

// ActOnFaqRevisionInput executes FAQ editorial transitions.
type ActOnFaqRevisionInput struct {
	FaqID                    string
	Locale                   string
	IfMatch                  string
	HasIfMatch               bool
	IfMatchCount             int
	Action                   string
	HintAction               string
	Revision                 nullable.Nullable[int]
	ExpectedApprovedRevision nullable.Nullable[coreapi.NullableRevisionNumber]
	Reason                   *string
	IdempotencyKey           string
	Operation                string
	ParseRESTBody            func() (parsedEditorialActionInput, *DomainError)
}

// FreezeAndSubmitFaqInput performs atomic single-tx MCP FAQ freeze + submit.
type FreezeAndSubmitFaqInput struct {
	FaqID     string
	Locale    *string
	ETag      string
	Note      *string
	Operation string
}

// SubmitFaqResult returns the submitted FAQ revision and state.
type SubmitFaqResult struct {
	FaqID          string `json:"faqId"`
	Locale         string `json:"locale"`
	Revision       int    `json:"revision"`
	EditorialState string `json:"editorialState"`
}

func validateFaqDocumentRefsTx(ctx context.Context, tx pgx.Tx, principal, project string, body any, pointer string) error {
	refs := faqDocumentRefsIn(body)
	if len(refs) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(refs))
	ids := make([]string, 0, len(refs))
	for _, ref := range refs {
		if !idPattern.MatchString(ref.documentID) {
			return domainInvalid(pointer)
		}
		if _, dup := seen[ref.documentID]; !dup {
			seen[ref.documentID] = struct{}{}
			ids = append(ids, ref.documentID)
		}
	}
	rows, err := tx.Query(ctx, selectDocument+" WHERE d.id = ANY($1) AND d.project_id=$3 AND d.deleted_at IS NULL", ids, principal, project)
	if err != nil {
		return err
	}
	defer rows.Close()
	found := make(map[string]struct{}, len(ids))
	for rows.Next() {
		r, scanErr := scanDocument(rows)
		if scanErr != nil {
			return scanErr
		}
		found[r.id] = struct{}{}
		if r.role() == "" {
			return domainInvalid(pointer)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if _, ok := found[id]; !ok {
			return domainInvalid(pointer)
		}
	}
	return nil
}

func validateFaqAnswerRefsTx(ctx context.Context, tx pgx.Tx, principal, project, locale string, body any, pointer string) error {
	if err := validateSnippetRefsTx(ctx, tx, project, locale, body, pointer); err != nil {
		return err
	}
	if err := validateInlineDocumentTargetsTx(ctx, tx, principal, project, body, pointer); err != nil {
		return err
	}
	return validateFaqDocumentRefsTx(ctx, tx, principal, project, body, pointer)
}

func resolveFaqLocaleTx(ctx context.Context, tx pgx.Tx, faqID, projectDefault string, requested *string) (string, bool, error) {
	if requested != nil {
		var canonical string
		err := tx.QueryRow(ctx, `SELECT locale FROM faq_variants
  WHERE faq_id=$1 AND deleted_at IS NULL AND (locale=$2 OR lower(locale)=lower($2))
  ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC LIMIT 1`, faqID, *requested).Scan(&canonical)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, nil
		}
		if err != nil {
			return "", false, err
		}
		return canonical, true, nil
	}
	rows, err := tx.Query(ctx, `SELECT locale FROM faq_variants WHERE faq_id=$1 AND deleted_at IS NULL ORDER BY locale COLLATE "C"`, faqID)
	if err != nil {
		return "", false, err
	}
	defer rows.Close()
	var locales []string
	for rows.Next() {
		var loc string
		if err := rows.Scan(&loc); err != nil {
			return "", false, err
		}
		locales = append(locales, loc)
	}
	if err := rows.Err(); err != nil {
		return "", false, err
	}
	if len(locales) == 0 {
		return "", false, nil
	}
	preferred := normalizeLocale(projectDefault)
	for _, loc := range locales {
		if strings.EqualFold(loc, preferred) {
			return loc, true, nil
		}
	}
	return locales[0], true, nil
}

func faqRepresentationsTx(ctx context.Context, tx pgx.Tx, ids []string, p coreapi.Project) ([]coreapi.Faq, error) {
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
	rows, err := tx.Query(ctx, `SELECT faq_id,locale FROM faq_variants WHERE faq_id = ANY($1) AND deleted_at IS NULL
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

	vrows, err := tx.Query(ctx, `SELECT v.faq_id,v.locale,v.editorial_state,v.approved_revision,v.review_revision,w.question,w.audience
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

	drows, err := tx.Query(ctx, `SELECT v.faq_id,v.locale,w.question,v.deleted_at,v.deleted_by,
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

	crows, err := tx.Query(ctx, `SELECT a.faq_id,c.id,c.name,c.sort_order FROM faq_category_assignments a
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
		if deleted := deletedByFaq[id]; len(deleted) > 0 {
			deletedCopy := append([]coreapi.DeletedFaqVariantSummary(nil), deleted...)
			out[i].DeletedVariants = &deletedCopy
		}
		if items := categories[id]; len(items) > 0 {
			out[i].Categories = &items
		}
	}
	return out, nil
}

func faqRepresentationWithVersionTx(ctx context.Context, tx pgx.Tx, id string, p coreapi.Project) (coreapi.Faq, string, error) {
	var version string
	if err := tx.QueryRow(ctx, "SELECT metadata_version FROM faqs WHERE id=$1 AND deleted_at IS NULL", id).Scan(&version); err != nil {
		return coreapi.Faq{}, "", err
	}
	items, err := faqRepresentationsTx(ctx, tx, []string{id}, p)
	if err != nil {
		return coreapi.Faq{}, "", err
	}
	return items[0], version, nil
}

func faqDraftRepresentationTx(ctx context.Context, tx pgx.Tx, id, locale, principal, role string, write bool) (coreapi.FaqWorkingCopy, error) {
	var w coreapi.FaqWorkingCopy
	var nonce string
	var approved *int
	var body []byte
	lock := " FOR SHARE OF w,v"
	if write {
		lock = " FOR UPDATE OF w,v"
	}
	err := tx.QueryRow(ctx, `SELECT w.version,w.question,w.audience,w.answer,v.approved_revision
 FROM faq_working_copies w JOIN faq_variants v USING(faq_id,locale)
 WHERE w.faq_id=$1 AND w.locale=$2 AND v.deleted_at IS NULL`+lock, id, locale).
		Scan(&nonce, &w.Question, &w.Audience, &body, &approved)
	if err != nil {
		return w, err
	}
	w.FaqId, w.Locale = id, locale
	w.ApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	if approved != nil {
		w.ApprovedRevision = nullable.NewNullableWithValue(*approved)
	}
	if err = json.Unmarshal(body, &w.Answer); err != nil {
		return w, err
	}
	b, err := json.Marshal(w)
	if err != nil {
		return w, err
	}
	w.WorkingCopyVersion = digest(nonce + "|" + principal + "|" + role + "|" + string(b))
	return w, nil
}

func faqConflictErr(ctx context.Context, tx pgx.Tx, w coreapi.FaqWorkingCopy, expected nullable.Nullable[coreapi.NullableRevisionNumber], comparable bool, status int) (*DomainError, error) {
	base := nullable.NewNullNullable[coreapi.FaqRevision]()
	if !w.ApprovedRevision.IsNull() {
		approved, _ := w.ApprovedRevision.Get()
		var revision coreapi.FaqRevision
		var body []byte
		err := tx.QueryRow(ctx, `SELECT faq_id,locale,revision_no,source_working_copy_version,question,audience,answer
 FROM faq_revisions WHERE faq_id=$1 AND locale=$2 AND revision_no=$3`, w.FaqId, w.Locale, approved).
			Scan(&revision.FaqId, &revision.Locale, &revision.Revision, &revision.SourceWorkingCopyVersion, &revision.Question, &revision.Audience, &body)
		if err != nil {
			return nil, err
		}
		if err = json.Unmarshal(body, &revision.Answer); err != nil {
			return nil, err
		}
		base = nullable.NewNullableWithValue(revision)
	}
	return &DomainError{
		Code:   "FAQ_CONFLICT",
		Title:  "FAQ changed",
		Status: status,
		FaqConflict: &FaqConflictDetail{
			Status:                   status,
			Comparable:               comparable,
			ExpectedApprovedRevision: expected,
			LatestWorkingCopy:        w,
			ApprovedBase:             base,
		},
	}, nil
}

func faqEditorialRepresentationTx(ctx context.Context, tx pgx.Tx, id, locale, principal, role string) (coreapi.FaqEditorial, string, error) {
	var e coreapi.FaqEditorial
	var approved, review *int
	var version string
	err := tx.QueryRow(ctx, `SELECT editorial_state,approved_revision,review_revision,editorial_version
 FROM faq_variants WHERE faq_id=$1 AND locale=$2 AND deleted_at IS NULL FOR UPDATE`, id, locale).
		Scan(&e.EditorialState, &approved, &review, &version)
	if err != nil {
		return e, "", err
	}
	e.FaqId, e.Locale = id, locale
	e.ApprovedRevision, e.ReviewRevision = revisionNullable(approved), revisionNullable(review)
	e.Decisions = []coreapi.EditorialDecision{}
	rows, err := tx.Query(ctx, `SELECT d.sequence_no,d.action,d.revision_no,d.actor_id,
 COALESCE((SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN projects pr ON pr.id=f.project_id JOIN users u ON u.id=om.user_id WHERE om.organization_id=pr.organization_id AND om.user_id=d.actor_id), '已移除成员'),
 d.reason,d.created_at
 FROM faq_editorial_decisions d JOIN faqs f ON f.id=d.faq_id
 WHERE d.faq_id=$1 AND d.locale=$2 ORDER BY d.sequence_no`, id, locale)
	if err != nil {
		return e, "", err
	}
	defer rows.Close()
	for rows.Next() {
		var d coreapi.EditorialDecision
		var revision *int
		var actorDisplayName string
		var reason *string
		if err = rows.Scan(&d.Sequence, &d.Action, &revision, &d.ActorId, &actorDisplayName, &reason, &d.CreatedAt); err != nil {
			return e, "", err
		}
		d.ActorDisplayName = nullable.NewNullableWithValue(actorDisplayName)
		d.Revision = revisionNullable(revision)
		d.Reason = nullable.NewNullNullable[string]()
		if reason != nil {
			d.Reason = nullable.NewNullableWithValue(*reason)
		}
		e.Decisions = append(e.Decisions, d)
	}
	return e, strconv.Quote(etagFromJSON(version+"|"+principal+"|"+role+"|", e)), rows.Err()
}

// GetFaq reads an FAQ representation + ETag.
func (rt *DomainRuntime) GetFaq(ctx context.Context, auth CallerAuth, faqID, operation string) (FaqResult, error) {
	if operation == "" {
		operation = "faq-get"
	}
	return runDomainRead(ctx, rt, auth, TxSpec{Operation: operation}, func(d *DomainTx) (FaqResult, error) {
		var zero FaqResult
		faq, err := d.OpenFaq(faqID, "", false)
		if err != nil {
			return zero, err
		}
		f, version, err := faqRepresentationWithVersionTx(d.Context(), d.Tx(), faqID, faq.Project)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		return FaqResult{Faq: f, ETag: faqETag(f, version)}, nil
	})
}

// CreateFaqDraft creates an FAQ and initial locale WorkingCopy (or adds a locale
// variant to an existing FAQ), handling REST 24h idempotency replay.
func (rt *DomainRuntime) CreateFaqDraft(ctx context.Context, auth CallerAuth, in CreateFaqDraftInput) (FaqResult, error) {
	op := in.Operation
	if op == "" {
		op = "faq-create"
		if in.IsLocaleCreate {
			op = "faq-locale-create"
		}
	}
	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (FaqResult, error) {
		var zero FaqResult
		var proj *ProjectScope
		var err error
		if in.IsLocaleCreate {
			faqScope, fErr := d.OpenFaq(in.FaqID, "", true)
			if fErr != nil {
				return zero, fErr
			}
			if err := faqScope.RequireAction("edit", true); err != nil {
				return zero, err
			}
			proj = &ProjectScope{tx: d, Project: faqScope.Project}
		} else {
			proj, err = d.OpenProject(in.ProjectID, false)
			if err != nil {
				return zero, err
			}
			if err := proj.RequireFaqEdit(); err != nil {
				return zero, err
			}
		}

		if in.ParseRESTBody != nil {
			loc, parsedSave, pErr := in.ParseRESTBody()
			if pErr != nil {
				return zero, pErr
			}
			in.Locale = loc
			in.Question = parsedSave.Question
			in.Audience = string(parsedSave.Audience)
			in.Answer = parsedSave.Answer
		}

		locale := in.Locale
		if in.UseProjectDefault && locale == "" {
			locale = normalizeLocale(proj.Project.DefaultLocale)
		}
		if !localePattern.MatchString(locale) {
			return zero, domainInvalid("/locale")
		}
		ptr := in.AnswerPointer
		if ptr == "" {
			ptr = "/answer"
		}
		if in.ResolveMCPAnswer != nil {
			ans, refs, rErr := in.ResolveMCPAnswer()
			if rErr != nil {
				return zero, rErr
			}
			in.Answer = ans
			in.ReferencedAssetIDs = refs
		}
		if err := validateProjectAssetsTx(d.Context(), d.Tx(), proj.Project.ProjectId, in.ReferencedAssetIDs); err != nil {
			return zero, err
		}
		if !validKDocForWriteTx(rt.inlineDocumentLinks, in.Answer) {
			return zero, domainInvalid(ptr)
		}
		if err := validateFaqAnswerRefsTx(d.Context(), d.Tx(), d.Principal().UserID, proj.Project.ProjectId, locale, in.Answer, ptr); err != nil {
			return zero, err
		}

		if in.HasIdempotency {
			if !keyPattern.MatchString(in.IdempotencyKey) {
				return zero, domainProblem("MALFORMED_REQUEST")
			}
			scopeKey := in.ProjectID
			faqOp := "faq-create"
			if in.IsLocaleCreate {
				scopeKey = in.FaqID + "|" + locale
				faqOp = "faq-locale-create"
			}
			var locked bool
			if err := d.Tx().QueryRow(d.Context(), "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))",
				d.Principal().UserID+"|faq|"+scopeKey+"|"+faqOp+"|"+in.IdempotencyKey).Scan(&locked); err != nil {
				return zero, err
			}
			if !locked {
				return zero, domainProblem("IDEMPOTENCY_IN_PROGRESS")
			}
			var storedFP, storedETag string
			var rawBody []byte
			var storedStatus int
			err = d.Tx().QueryRow(d.Context(), `SELECT fingerprint,response_body,response_etag,response_status FROM faq_requests
 WHERE principal_id=$1 AND scope=$2 AND operation=$3 AND request_key=$4
 AND completed_at>clock_timestamp()-interval '24 hours'`, d.Principal().UserID, scopeKey, faqOp, in.IdempotencyKey).
				Scan(&storedFP, &rawBody, &storedETag, &storedStatus)
			if err == nil {
				if storedFP != in.Fingerprint {
					return zero, domainProblem("IDEMPOTENCY_KEY_REUSED")
				}
				var old coreapi.Faq
				if uErr := json.Unmarshal(rawBody, &old); uErr != nil {
					return zero, uErr
				}
				var state string
				err = d.Tx().QueryRow(d.Context(), "SELECT v.editorial_state FROM faq_variants v JOIN faqs f ON f.id=v.faq_id WHERE v.faq_id=$1 AND v.locale=$2 AND f.deleted_at IS NULL AND v.deleted_at IS NULL",
					old.FaqId, locale).Scan(&state)
				if errors.Is(err, pgx.ErrNoRows) {
					return zero, domainProblem("NOT_FOUND")
				}
				if err != nil {
					return zero, err
				}
				if state == "archived" {
					return zero, domainProblem("ARCHIVED")
				}
				old.Authorization = proj.Project.Authorization
				return FaqResult{Faq: old, ETag: storedETag}, nil
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return zero, err
			}
			if _, err = d.Tx().Exec(d.Context(), `DELETE FROM faq_requests WHERE principal_id=$1 AND scope=$2 AND operation=$3 AND request_key=$4`,
				d.Principal().UserID, scopeKey, faqOp, in.IdempotencyKey); err != nil {
				return zero, err
			}
		}

		targetID := in.FaqID
		if !in.IsLocaleCreate {
			targetID = newEntityID("faq")
			if _, err = d.Tx().Exec(d.Context(), "INSERT INTO faqs(id,project_id,metadata_version) VALUES($1,$2,$3)",
				targetID, proj.Project.ProjectId, randomSecretToken()); err != nil {
				return zero, err
			}
		} else {
			var exists bool
			if err = d.Tx().QueryRow(d.Context(), "SELECT EXISTS(SELECT 1 FROM faq_variants WHERE faq_id=$1 AND locale=$2)", targetID, locale).Scan(&exists); err != nil {
				return zero, err
			}
			if exists {
				return zero, domainProblem("EDITORIAL_CONFLICT")
			}
		}
		if _, err = d.Tx().Exec(d.Context(), "INSERT INTO faq_variants(faq_id,locale) VALUES($1,$2)", targetID, locale); err != nil {
			return zero, err
		}
		answerBytes, err := json.Marshal(in.Answer)
		if err != nil {
			return zero, err
		}
		aud := in.Audience
		if aud == "" {
			aud = "Customer"
		}
		wcVersion := randomSecretToken()
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer) VALUES($1,$2,$3,$4,$5,$6)`,
			targetID, locale, wcVersion, in.Question, aud, answerBytes); err != nil {
			return zero, err
		}
		f, version, err := faqRepresentationWithVersionTx(d.Context(), d.Tx(), targetID, proj.Project)
		if err != nil {
			return zero, err
		}
		tag := faqETag(f, version)
		if in.HasIdempotency {
			scopeKey := in.ProjectID
			faqOp := "faq-create"
			if in.IsLocaleCreate {
				scopeKey = in.FaqID + "|" + locale
				faqOp = "faq-locale-create"
			}
			raw, mErr := json.Marshal(f)
			if mErr != nil {
				return zero, mErr
			}
			if _, err = d.Tx().Exec(d.Context(), "INSERT INTO faq_requests(principal_id,scope,operation,request_key,fingerprint,response_body,response_etag,response_status) VALUES($1,$2,$3,$4,$5,$6,'',201)",
				d.Principal().UserID, scopeKey, faqOp, in.IdempotencyKey, in.Fingerprint, raw); err != nil {
				return zero, err
			}
		}
		wc, err := faqDraftRepresentationTx(d.Context(), d.Tx(), targetID, locale, d.Principal().UserID, string(proj.Project.Authorization.Role), true)
		if err != nil {
			return zero, err
		}
		return FaqResult{
			Faq:             f,
			ETag:            tag,
			WorkingCopyETag: strconv.Quote(wc.WorkingCopyVersion),
			Locale:          locale,
			Question:        in.Question,
			Audience:        coreapi.Audience(aud),
		}, nil
	})
}

// GetFaqWorkingCopy reads an FAQ WorkingCopy + strong ETag.
func (rt *DomainRuntime) GetFaqWorkingCopy(ctx context.Context, auth CallerAuth, faqID, locale, operation string) (FaqWorkingCopyResult, error) {
	if operation == "" {
		operation = "faq-draft-get"
	}
	return runDomainRead(ctx, rt, auth, TxSpec{Operation: operation}, func(d *DomainTx) (FaqWorkingCopyResult, error) {
		var zero FaqWorkingCopyResult
		faq, err := d.OpenFaq(faqID, "", false)
		if err != nil {
			return zero, err
		}
		if !localePattern.MatchString(locale) {
			return zero, domainInvalid("/locale")
		}
		if _, err := faq.OpenVariant(locale, false); err != nil {
			return zero, err
		}
		w, err := faqDraftRepresentationTx(d.Context(), d.Tx(), faqID, locale, d.Principal().UserID, string(faq.Project.Authorization.Role), false)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		return FaqWorkingCopyResult{WorkingCopy: w, ETag: strconv.Quote(w.WorkingCopyVersion)}, nil
	})
}

// SaveFaqWorkingCopy updates an existing FAQ WorkingCopy draft via REST or MCP.
func (rt *DomainRuntime) SaveFaqWorkingCopy(ctx context.Context, auth CallerAuth, in SaveFaqWorkingCopyInput) (SaveFaqWorkingCopyResult, error) {
	op := in.Operation
	if op == "" {
		op = "faq-draft-save"
	}
	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (SaveFaqWorkingCopyResult, error) {
		var zero SaveFaqWorkingCopyResult
		expectedProject := ""
		if in.ProjectID != nil {
			expectedProject = *in.ProjectID
		}
		faq, err := d.OpenFaq(in.FaqID, expectedProject, true)
		if err != nil {
			return zero, err
		}
		if err := faq.RequireAction("edit", true); err != nil {
			return zero, err
		}
		var targetLocale string
		if in.Locale != nil && !in.UseETagPreconditionOnly {
			if !localePattern.MatchString(*in.Locale) {
				return zero, domainInvalid("/locale")
			}
			targetLocale = *in.Locale
		} else {
			var found bool
			targetLocale, found, err = resolveFaqLocaleTx(d.Context(), d.Tx(), in.FaqID, faq.Project.DefaultLocale, in.Locale)
			if err != nil {
				return zero, err
			}
			if !found {
				return zero, domainProblem("NOT_FOUND")
			}
		}

		if err := d.advanceLock(lockLevelVariant); err != nil {
			return zero, err
		}
		var state string
		err = d.Tx().QueryRow(d.Context(), "SELECT editorial_state FROM faq_variants WHERE faq_id=$1 AND locale=$2 AND deleted_at IS NULL FOR UPDATE",
			in.FaqID, targetLocale).Scan(&state)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		if state == "archived" {
			return zero, domainProblem("ARCHIVED")
		}

		current, err := faqDraftRepresentationTx(d.Context(), d.Tx(), in.FaqID, targetLocale, d.Principal().UserID, string(faq.Project.Authorization.Role), true)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		currentETag := strconv.Quote(current.WorkingCopyVersion)

		var question, audience string
		var saveAnswer any
		var lossy []string
		ptr := in.AnswerPointer
		if ptr == "" {
			ptr = "/answer"
		}

		if in.UseETagPreconditionOnly {
			if in.ExpectedETag != currentETag {
				return zero, domainPreconditionFailed("WorkingCopy etag does not match; re-read get_faq before retrying", currentETag)
			}
			lossy = ScanLossyKDocBlocks(current.Answer)
			if len(lossy) > 0 && !in.ConfirmLossyOverwrite {
				return zero, domainLossyOverwrite(lossy)
			}
			question = in.Question
			audience = string(current.Audience)
			if in.Audience != nil {
				audience = *in.Audience
			}
			saveAnswer = in.Answer
			refAssetIDs := in.ReferencedAssetIDs
			if in.ResolveMCPAnswer != nil {
				ans, refs, rErr := in.ResolveMCPAnswer()
				if rErr != nil {
					return zero, rErr
				}
				saveAnswer = ans
				refAssetIDs = refs
			}
			if err := validateProjectAssetsTx(d.Context(), d.Tx(), faq.Project.ProjectId, refAssetIDs); err != nil {
				return zero, err
			}
			if !validKDocForWriteTx(rt.inlineDocumentLinks, saveAnswer) {
				return zero, domainInvalid(ptr)
			}
		} else {
			if !in.HasIfMatch {
				return zero, domainProblem("PRECONDITION_REQUIRED")
			}
			if in.IfMatchCount != 1 || !etagPattern.MatchString(in.IfMatch) {
				return zero, domainProblem("MALFORMED_REQUEST")
			}
			if in.ParseRESTBody == nil {
				return zero, domainProblem("MALFORMED_REQUEST")
			}
			parsed, pErr := in.ParseRESTBody()
			if pErr != nil {
				return zero, pErr
			}
			comparable := parsed.ExpectedApprovedRevision.IsNull() == current.ApprovedRevision.IsNull()
			if comparable && !parsed.ExpectedApprovedRevision.IsNull() {
				exp, _ := parsed.ExpectedApprovedRevision.Get()
				app, _ := current.ApprovedRevision.Get()
				comparable = exp == app
			}
			if in.IfMatch != currentETag || !comparable {
				status := 409
				if in.IfMatch != currentETag {
					status = 412
				}
				cErr, err := faqConflictErr(d.Context(), d.Tx(), current, parsed.ExpectedApprovedRevision, comparable, status)
				if err != nil {
					return zero, err
				}
				return zero, cErr
			}
			question, audience, saveAnswer = parsed.Question, string(parsed.Audience), parsed.Answer
		}

		if err := validateFaqAnswerRefsTx(d.Context(), d.Tx(), d.Principal().UserID, faq.Project.ProjectId, targetLocale, saveAnswer, ptr); err != nil {
			return zero, err
		}
		answerBytes, err := json.Marshal(saveAnswer)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `UPDATE faq_working_copies SET version=$3,question=$4,audience=$5,
 answer=$6,updated_at=clock_timestamp() WHERE faq_id=$1 AND locale=$2`,
			in.FaqID, targetLocale, randomSecretToken(), question, audience, answerBytes); err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), "UPDATE faqs SET metadata_version=$2 WHERE id=$1", in.FaqID, randomSecretToken()); err != nil {
			return zero, err
		}
		updated, err := faqDraftRepresentationTx(d.Context(), d.Tx(), in.FaqID, targetLocale, d.Principal().UserID, string(faq.Project.Authorization.Role), true)
		if err != nil {
			return zero, err
		}
		return SaveFaqWorkingCopyResult{
			WorkingCopy:           updated,
			ProjectID:             faq.Project.ProjectId,
			EditorialState:        state,
			ETag:                  strconv.Quote(updated.WorkingCopyVersion),
			OverwrittenRichBlocks: lossy,
		}, nil
	})
}

func checkFaqRevisionReplayTx(ctx context.Context, tx pgx.Tx, principal, id, locale, op, key, basis string, body any) (replayed bool, status int, result any, tag string, fingerprint string, err error) {
	if !keyPattern.MatchString(key) {
		return false, 0, nil, "", "", domainProblem("MALFORMED_REQUEST")
	}
	var locked bool
	if err = tx.QueryRow(ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", principal+"|"+id+"|"+locale+"|"+op+"|"+key).Scan(&locked); err != nil {
		return false, 0, nil, "", "", err
	}
	if !locked {
		return false, 0, nil, "", "", domainProblem("IDEMPOTENCY_IN_PROGRESS")
	}
	canonical, err := canonicalJSONBytes(body)
	if err != nil {
		return false, 0, nil, "", "", err
	}
	fingerprint = digest(string(canonical) + "|" + basis)
	var stored string
	var storedTag string
	var rawBody []byte
	err = tx.QueryRow(ctx, `SELECT fingerprint,response_body,response_etag FROM faq_revision_action_requests
 WHERE principal_id=$1 AND faq_id=$2 AND locale=$3 AND operation=$4 AND request_key=$5
 AND completed_at>clock_timestamp()-interval '24 hours'`, principal, id, locale, op, key).Scan(&stored, &rawBody, &storedTag)
	if err == nil {
		if stored != fingerprint {
			return false, 0, nil, "", "", domainProblem("IDEMPOTENCY_KEY_REUSED")
		}
		if uErr := json.Unmarshal(rawBody, &result); uErr != nil {
			return false, 0, nil, "", "", uErr
		}
		st := 200
		if op == "revision-create" {
			st = 201
		}
		return true, st, result, storedTag, fingerprint, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return false, 0, nil, "", "", err
	}
	if _, err = tx.Exec(ctx, `DELETE FROM faq_revision_action_requests WHERE principal_id=$1 AND faq_id=$2 AND locale=$3 AND operation=$4 AND request_key=$5`,
		principal, id, locale, op, key); err != nil {
		return false, 0, nil, "", "", err
	}
	return false, 0, nil, "", fingerprint, nil
}

// FreezeFaqRevision creates an immutable faq_revisions snapshot from WorkingCopy.
func (rt *DomainRuntime) FreezeFaqRevision(ctx context.Context, auth CallerAuth, in FreezeFaqRevisionInput, rawBody any) (any, int, error) {
	op := in.Operation
	if op == "" {
		op = "faq-revision-create"
	}
	type out struct {
		status int
		body   any
	}
	res, err := runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (out, error) {
		var zero out
		faq, err := d.OpenFaq(in.FaqID, "", false)
		if err != nil {
			return zero, err
		}
		if err := faq.RequireAction("submit_review", true); err != nil {
			return zero, err
		}
		if !localePattern.MatchString(in.Locale) {
			return zero, domainInvalid("/locale")
		}
		if err := d.advanceLock(lockLevelVariant); err != nil {
			return zero, err
		}
		e, _, err := faqEditorialRepresentationTx(d.Context(), d.Tx(), in.FaqID, in.Locale, d.Principal().UserID, string(faq.Project.Authorization.Role))
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		if e.EditorialState == "archived" {
			return zero, domainProblem("ARCHIVED")
		}
		if in.ParseRESTBody != nil {
			exp, tok, pErr := in.ParseRESTBody()
			if pErr != nil {
				return zero, pErr
			}
			in.ExpectedApprovedRevision = exp
			in.ExpectedWorkingCopyVersion = tok
		}
		replayed, st, repBody, _, fp, err := checkFaqRevisionReplayTx(d.Context(), d.Tx(), d.Principal().UserID, in.FaqID, in.Locale, "revision-create", in.IdempotencyKey, "", rawBody)
		if err != nil {
			return zero, err
		}
		if replayed {
			return out{status: st, body: repBody}, nil
		}
		w, err := faqDraftRepresentationTx(d.Context(), d.Tx(), in.FaqID, in.Locale, d.Principal().UserID, string(faq.Project.Authorization.Role), true)
		if err != nil {
			return zero, err
		}
		comparable := sameRevision(in.ExpectedApprovedRevision, w.ApprovedRevision)
		if in.ExpectedWorkingCopyVersion != w.WorkingCopyVersion || !comparable {
			cErr, cLoadErr := faqConflictErr(d.Context(), d.Tx(), w, in.ExpectedApprovedRevision, comparable, 409)
			if cLoadErr != nil {
				return zero, cLoadErr
			}
			return zero, cErr
		}
		if err := validateFaqAnswerRefsTx(d.Context(), d.Tx(), d.Principal().UserID, faq.Project.ProjectId, in.Locale, w.Answer, "/answer"); err != nil {
			return zero, err
		}
		var n int
		if err = d.Tx().QueryRow(d.Context(), "SELECT coalesce(max(revision_no),0)+1 FROM faq_revisions WHERE faq_id=$1 AND locale=$2", in.FaqID, in.Locale).Scan(&n); err != nil {
			return zero, err
		}
		b, err := json.Marshal(w.Answer)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, in.FaqID, in.Locale, n, in.ExpectedWorkingCopyVersion, w.Question, w.Audience, b); err != nil {
			return zero, err
		}
		revision := coreapi.FaqRevision{FaqId: in.FaqID, Locale: in.Locale, Revision: n, SourceWorkingCopyVersion: in.ExpectedWorkingCopyVersion, Question: w.Question, Audience: w.Audience, Answer: w.Answer}
		bResp, err := json.Marshal(revision)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO faq_revision_action_requests(principal_id,faq_id,locale,operation,request_key,fingerprint,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7,'')`, d.Principal().UserID, in.FaqID, in.Locale, "revision-create", in.IdempotencyKey, fp, bResp); err != nil {
			return zero, err
		}
		return out{status: 201, body: revision}, nil
	})
	return res.body, res.status, err
}

// ActOnFaqRevision executes FAQ editorial transitions.
func (rt *DomainRuntime) ActOnFaqRevision(ctx context.Context, auth CallerAuth, in ActOnFaqRevisionInput, rawBody any) (any, string, error) {
	op := in.Operation
	if op == "" {
		op = "faq-editorial-action"
	}
	type out struct {
		body any
		etag string
	}
	res, err := runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (out, error) {
		var zero out
		faq, err := d.OpenFaq(in.FaqID, "", true)
		if err != nil {
			return zero, err
		}
		requiredAction := "submit_review"
		actionHint := in.Action
		if in.ParseRESTBody != nil {
			actionHint = in.HintAction
		}
		switch actionHint {
		case "approve", "return":
			requiredAction = "approve"
		case "archive":
			requiredAction = "edit"
		}
		if err := faq.RequireAction(requiredAction, true); err != nil {
			return zero, err
		}
		if !localePattern.MatchString(in.Locale) {
			return zero, domainInvalid("/locale")
		}
		if err := d.advanceLock(lockLevelVariant); err != nil {
			return zero, err
		}
		e, tag, err := faqEditorialRepresentationTx(d.Context(), d.Tx(), in.FaqID, in.Locale, d.Principal().UserID, string(faq.Project.Authorization.Role))
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		if e.EditorialState == "archived" {
			return zero, domainProblem("ARCHIVED")
		}
		if !in.HasIfMatch {
			return zero, domainProblem("PRECONDITION_REQUIRED")
		}
		if in.IfMatchCount != 1 || !etagPattern.MatchString(in.IfMatch) {
			return zero, domainProblem("MALFORMED_REQUEST")
		}
		if in.ParseRESTBody != nil {
			parsed, pErr := in.ParseRESTBody()
			if pErr != nil {
				return zero, pErr
			}
			in.Action, in.Revision, in.ExpectedApprovedRevision, in.Reason = parsed.action, parsed.revision, parsed.expected, parsed.reason
			permAction := "submit_review"
			switch in.Action {
			case "approve", "return":
				permAction = "approve"
			case "archive":
				permAction = "edit"
			}
			if err := faq.RequireAction(permAction, true); err != nil {
				return zero, err
			}
		}
		replayed, _, repBody, repTag, fp, err := checkFaqRevisionReplayTx(d.Context(), d.Tx(), d.Principal().UserID, in.FaqID, in.Locale, "editorial-action", in.IdempotencyKey, in.IfMatch, rawBody)
		if err != nil {
			return zero, err
		}
		if replayed {
			return out{body: repBody, etag: repTag}, nil
		}
		if in.IfMatch != tag {
			return zero, domainProblem("RESOURCE_CONFLICT")
		}
		if !sameRevision(in.ExpectedApprovedRevision, e.ApprovedRevision) {
			return zero, domainProblem("EDITORIAL_CONFLICT")
		}

		var revision *int
		if !in.Revision.IsNull() {
			n, _ := in.Revision.Get()
			revision = &n
			var exists bool
			if err = d.Tx().QueryRow(d.Context(), "SELECT EXISTS(SELECT 1 FROM faq_revisions WHERE faq_id=$1 AND locale=$2 AND revision_no=$3)", e.FaqId, e.Locale, n).Scan(&exists); err != nil {
				return zero, err
			}
			if !exists {
				return zero, domainProblem("NOT_FOUND")
			}
		}
		if (in.Action == "submit" || in.Action == "approve") && revision != nil {
			var raw []byte
			if err := d.Tx().QueryRow(d.Context(), "SELECT answer FROM faq_revisions WHERE faq_id=$1 AND locale=$2 AND revision_no=$3", e.FaqId, e.Locale, *revision).Scan(&raw); err != nil {
				return zero, err
			}
			var body any
			if err := json.Unmarshal(raw, &body); err != nil {
				return zero, err
			}
			if err := validateFaqAnswerRefsTx(d.Context(), d.Tx(), d.Principal().UserID, faq.Project.ProjectId, e.Locale, body, "/answer"); err != nil {
				return zero, err
			}
		}
		state := string(e.EditorialState)
		var review, approved *int
		if !e.ApprovedRevision.IsNull() {
			n, _ := e.ApprovedRevision.Get()
			approved = &n
		}
		switch in.Action {
		case "submit":
			if state != "draft" && state != "approved" {
				return zero, domainProblem("EDITORIAL_CONFLICT")
			}
			state = "in_review"
			review = revision
		case "approve", "return":
			if state != "in_review" || !sameRevision(in.Revision, e.ReviewRevision) {
				return zero, domainProblem("EDITORIAL_CONFLICT")
			}
			state = "draft"
			if in.Action == "approve" {
				state = "approved"
				approved = revision
			}
		case "archive":
			state = "archived"
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO faq_editorial_decisions(id,faq_id,locale,sequence_no,action,revision_no,actor_id,reason)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, newEntityID("ed"), e.FaqId, e.Locale, len(e.Decisions)+1, in.Action, revision, d.Principal().UserID, in.Reason); err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `UPDATE faq_variants SET editorial_state=$3,review_revision=$4,approved_revision=$5
 WHERE faq_id=$1 AND locale=$2`, e.FaqId, e.Locale, state, review, approved); err != nil {
			return zero, err
		}
		updated, newTag, err := faqEditorialRepresentationTx(d.Context(), d.Tx(), e.FaqId, e.Locale, d.Principal().UserID, string(faq.Project.Authorization.Role))
		if err != nil {
			return zero, err
		}
		bResp, err := json.Marshal(updated)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO faq_revision_action_requests(principal_id,faq_id,locale,operation,request_key,fingerprint,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, d.Principal().UserID, e.FaqId, e.Locale, "editorial-action", in.IdempotencyKey, fp, bResp, newTag); err != nil {
			return zero, err
		}
		return out{body: updated, etag: newTag}, nil
	})
	return res.body, res.etag, err
}

// FreezeAndSubmitFaqForReview snapshots an FAQ Revision from WorkingCopy and submits
// it for review in one atomic transaction (MCP submit_faq_for_review).
func (rt *DomainRuntime) FreezeAndSubmitFaqForReview(ctx context.Context, auth CallerAuth, in FreezeAndSubmitFaqInput) (SubmitFaqResult, error) {
	op := in.Operation
	if op == "" {
		op = "mcp.submit_faq_for_review"
	}
	return runDomainWrite(ctx, rt, auth, TxSpec{Operation: op}, func(d *DomainTx) (SubmitFaqResult, error) {
		var zero SubmitFaqResult
		faq, err := d.OpenFaq(in.FaqID, "", true)
		if err != nil {
			return zero, err
		}
		if err := faq.RequireAction("submit_review", true); err != nil {
			return zero, err
		}
		targetLocale, found, err := resolveFaqLocaleTx(d.Context(), d.Tx(), in.FaqID, faq.Project.DefaultLocale, in.Locale)
		if err != nil {
			return zero, err
		}
		if !found {
			return zero, domainProblem("NOT_FOUND")
		}
		if err := d.advanceLock(lockLevelVariant); err != nil {
			return zero, err
		}
		e, _, err := faqEditorialRepresentationTx(d.Context(), d.Tx(), in.FaqID, targetLocale, d.Principal().UserID, string(faq.Project.Authorization.Role))
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		if e.EditorialState == "archived" {
			return zero, domainProblem("ARCHIVED")
		}
		if e.EditorialState != "draft" && e.EditorialState != "approved" {
			return zero, domainProblem("EDITORIAL_CONFLICT")
		}
		w, err := faqDraftRepresentationTx(d.Context(), d.Tx(), in.FaqID, targetLocale, d.Principal().UserID, string(faq.Project.Authorization.Role), true)
		if errors.Is(err, pgx.ErrNoRows) {
			return zero, domainProblem("NOT_FOUND")
		}
		if err != nil {
			return zero, err
		}
		currentETag := strconv.Quote(w.WorkingCopyVersion)
		if in.ETag != currentETag {
			return zero, domainPreconditionFailed("WorkingCopy etag does not match; re-read get_faq before retrying", currentETag)
		}
		if err := validateFaqAnswerRefsTx(d.Context(), d.Tx(), d.Principal().UserID, faq.Project.ProjectId, targetLocale, w.Answer, "/answer"); err != nil {
			return zero, err
		}
		var revNo int
		if err = d.Tx().QueryRow(d.Context(), `SELECT coalesce(max(revision_no),0)+1 FROM faq_revisions WHERE faq_id=$1 AND locale=$2`,
			in.FaqID, targetLocale).Scan(&revNo); err != nil {
			return zero, err
		}
		answerJSON, err := json.Marshal(w.Answer)
		if err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO faq_revisions(faq_id,locale,revision_no,source_working_copy_version,question,audience,answer)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, in.FaqID, targetLocale, revNo, w.WorkingCopyVersion, w.Question, w.Audience, answerJSON); err != nil {
			return zero, err
		}
		if _, err = d.Tx().Exec(d.Context(), `INSERT INTO faq_editorial_decisions(id,faq_id,locale,sequence_no,action,revision_no,actor_id,reason)
 VALUES($1,$2,$3,$4,'submit',$5,$6,$7)`, newEntityID("ed"), in.FaqID, targetLocale, len(e.Decisions)+1, revNo, d.Principal().UserID, in.Note); err != nil {
			return zero, err
		}
		var approved *int
		if !e.ApprovedRevision.IsNull() {
			n, _ := e.ApprovedRevision.Get()
			approved = &n
		}
		if _, err = d.Tx().Exec(d.Context(), `UPDATE faq_variants SET editorial_state='in_review',review_revision=$3,approved_revision=$4
 WHERE faq_id=$1 AND locale=$2`, in.FaqID, targetLocale, revNo, approved); err != nil {
			return zero, err
		}
		return SubmitFaqResult{
			FaqID:          in.FaqID,
			Locale:         targetLocale,
			Revision:       revNo,
			EditorialState: "in_review",
		}, nil
	})
}
