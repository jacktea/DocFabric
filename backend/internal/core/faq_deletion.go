package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func (a *API) ListProjectFaqTrash(ctx context.Context, r coreapi.ListProjectFaqTrashRequestObject) (coreapi.ListProjectFaqTrashResponseObject, error) {
	return a.projectOperation(ctx, "project-faq-trash-list", r.ProjectId, r)
}

func (a *API) EmptyProjectFaqTrash(ctx context.Context, r coreapi.EmptyProjectFaqTrashRequestObject) (coreapi.EmptyProjectFaqTrashResponseObject, error) {
	return a.projectOperation(ctx, "project-faq-trash-empty", r.ProjectId, r)
}

func (a *API) DeleteFaq(ctx context.Context, r coreapi.DeleteFaqRequestObject) (coreapi.DeleteFaqResponseObject, error) {
	return a.projectOperation(ctx, "faq-delete", r.FaqId, r)
}

func (a *API) RestoreFaq(ctx context.Context, r coreapi.RestoreFaqRequestObject) (coreapi.RestoreFaqResponseObject, error) {
	return a.projectOperation(ctx, "faq-restore", r.FaqId, r)
}

func (a *API) PurgeFaq(ctx context.Context, r coreapi.PurgeFaqRequestObject) (coreapi.PurgeFaqResponseObject, error) {
	return a.projectOperation(ctx, "faq-purge", r.FaqId, r)
}

func (a *API) CreateFaqVariant(ctx context.Context, r coreapi.CreateFaqVariantRequestObject) (coreapi.CreateFaqVariantResponseObject, error) {
	return a.projectOperation(ctx, "faq-variant-create", r.FaqId, r)
}

func (a *API) DeleteFaqVariant(ctx context.Context, r coreapi.DeleteFaqVariantRequestObject) (coreapi.DeleteFaqVariantResponseObject, error) {
	return a.projectOperation(ctx, "faq-variant-delete", r.FaqId, string(r.Locale))
}

func (a *API) RestoreFaqVariant(ctx context.Context, r coreapi.RestoreFaqVariantRequestObject) (coreapi.RestoreFaqVariantResponseObject, error) {
	return a.projectOperation(ctx, "faq-variant-restore", r.FaqId, string(r.Locale))
}

func (a *API) PurgeFaqVariant(ctx context.Context, r coreapi.PurgeFaqVariantRequestObject) (coreapi.PurgeFaqVariantResponseObject, error) {
	return a.projectOperation(ctx, "faq-variant-purge", r.FaqId, string(r.Locale))
}

type faqRow struct {
	id, project, version string
	deletedAt            *time.Time
	deletedBy            *string
}

type faqVariantState struct {
	locale      string
	deletedAt   *time.Time
	activeCount int
}

func (s *projectSession) loadFaqRowIncludingTrashed(faqID string, lock bool) (faqRow, error) {
	q := `SELECT id, project_id, metadata_version, deleted_at, deleted_by FROM faqs WHERE id=$1`
	if lock {
		q += ` FOR UPDATE`
	}
	var row faqRow
	err := s.tx.QueryRow(s.ctx, q, faqID).Scan(&row.id, &row.project, &row.version, &row.deletedAt, &row.deletedBy)
	return row, err
}

func (s *projectSession) authorizeFaqMutation(faqID string, allowTrashed, write bool) (coreapi.Project, faqRow, *projectResponse, error) {
	var p coreapi.Project
	var row faqRow
	if !idPattern.MatchString(faqID) {
		return p, row, invalid("/faqId"), nil
	}
	// Lock order is Organization, Project, FAQ: locking the FAQ row first let
	// this transaction wait for a writer that held the Project row FOR UPDATE
	// (for example the category assignment) and then wanted the FAQ row.
	project, organization, err := s.lockOrganizationThrough(`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN faqs f ON f.project_id=p.id WHERE f.id=$1`, faqID)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, row, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return p, row, nil, err
	}
	p, _, reject, err := s.loadProjectOfOrganization(project, organization, write)
	if reject != nil || err != nil {
		return p, row, reject, err
	}
	row, err = s.loadFaqRowIncludingTrashed(faqID, write)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, row, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return p, row, nil, err
	}
	if !allowTrashed && row.deletedAt != nil {
		return p, row, problem("NOT_FOUND"), nil
	}
	if write && !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("edit")) {
		return p, row, problem("FORBIDDEN"), nil
	}
	if !write && !slices.Contains(actionsFor(string(p.Authorization.Role)), coreapi.PermissionAction("read")) {
		return p, row, problem("FORBIDDEN"), nil
	}
	return p, row, nil, nil
}

func (s *projectSession) trashedFaqETag(row faqRow, organization, principal, role string) (string, error) {
	rows, err := s.tx.Query(s.ctx, `SELECT locale FROM faq_variants WHERE faq_id=$1 ORDER BY locale COLLATE "C" ASC`, row.id)
	if err != nil {
		return "", err
	}
	locales, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return "", err
	}
	return trashedFaqETagWithLocales(row, locales, organization, principal, role), nil
}

// trashedFaqETagWithLocales is trashedFaqETag for callers that already hold
// every Locale of the FAQ (deleted ones included) in "C" order.
func trashedFaqETagWithLocales(row faqRow, locales []string, organization, principal, role string) string {
	deletedAt := ""
	if row.deletedAt != nil {
		deletedAt = row.deletedAt.UTC().Format(time.RFC3339Nano)
	}
	raw := strings.Join([]string{
		row.id,
		row.project,
		row.version,
		deletedAt,
		stringOrEmpty(row.deletedBy),
		strings.Join(locales, ","),
		organization,
		principal,
		role,
	}, "|")
	return `"` + digest(raw) + `"`
}

func (s *projectSession) activeFaqETag(faqID string, p coreapi.Project) (string, error) {
	f, version, err := s.faqRepresentationWithVersion(faqID, p)
	if err != nil {
		return "", err
	}
	return faqETag(f, version), nil
}

func (s *projectSession) lookupFaqVariant(faqID, rawLocale string, lock bool) (faqVariantState, bool, error) {
	q := `SELECT locale, deleted_at FROM faq_variants
 WHERE faq_id=$1 AND (locale=$2 OR lower(locale)=lower($2))
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC LIMIT 1`
	if lock {
		q += ` FOR UPDATE`
	}
	var st faqVariantState
	err := s.tx.QueryRow(s.ctx, q, faqID, rawLocale).Scan(&st.locale, &st.deletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return st, false, nil
	}
	if err != nil {
		return st, false, err
	}
	if err = s.tx.QueryRow(s.ctx, `SELECT count(*) FROM faq_variants WHERE faq_id=$1 AND deleted_at IS NULL`, faqID).Scan(&st.activeCount); err != nil {
		return st, false, err
	}
	return st, true, nil
}

func (s *projectSession) createFaqVariant(faqID string) (*projectResponse, error) {
	p, _, reject, err := s.authorizeFaqMutation(faqID, false, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	replay, key, fp, err := s.faqReplay(faqID, "faq-variant-create")
	if err != nil {
		return nil, err
	}
	if replay != nil {
		if replay.status == http.StatusCreated {
			raw, err := json.Marshal(replay.body)
			if err != nil {
				return nil, err
			}
			var old coreapi.Faq
			if err = json.Unmarshal(raw, &old); err != nil {
				return nil, err
			}
			var stillActive bool
			if err = s.tx.QueryRow(s.ctx, "SELECT deleted_at IS NULL FROM faqs WHERE id=$1", old.FaqId).Scan(&stillActive); err != nil {
				return nil, err
			}
			if !stillActive {
				return problem("NOT_FOUND"), nil
			}
			if !reflect.DeepEqual(old.Authorization, p.Authorization) {
				old.Authorization = p.Authorization
				var ver string
				if err = s.tx.QueryRow(s.ctx, "SELECT metadata_version FROM faqs WHERE id=$1", old.FaqId).Scan(&ver); err != nil {
					return nil, err
				}
				replay.body = old
				replay.etag = faqETag(old, ver)
			}
		}
		return replay, nil
	}

	body := s.wire.body
	for k := range body {
		if !slices.Contains([]string{"locale", "copyFromLocale", "copyBasis", "question", "audience", "answer"}, k) {
			return invalid(""), nil
		}
	}

	targetLocale, reject := parseRequiredLocale(body["locale"], "/locale")
	if reject != nil {
		return reject, nil
	}

	var copyFromLocale *string
	if rawCopyFrom, hasCopyFrom := body["copyFromLocale"]; hasCopyFrom && string(rawCopyFrom) != "null" {
		parsedFrom, fromReject := parseRequiredLocale(rawCopyFrom, "/copyFromLocale")
		if fromReject != nil {
			return fromReject, nil
		}
		copyFromLocale = &parsedFrom
	}

	var copyBasis *string
	if rawBasis, hasBasis := body["copyBasis"]; hasBasis {
		if rawBasis == nil || string(rawBasis) == "null" {
			return invalid("/copyBasis"), nil
		}
		var parsedBasis string
		if json.Unmarshal(rawBasis, &parsedBasis) != nil || (parsedBasis != "working_copy" && parsedBasis != "approved_revision") {
			return invalid("/copyBasis"), nil
		}
		copyBasis = &parsedBasis
		if copyFromLocale == nil {
			return invalid("/copyFromLocale"), nil
		}
	}

	var existingLocale string
	var existingDeletedAt *time.Time
	err = s.tx.QueryRow(s.ctx, `SELECT locale, deleted_at FROM faq_variants
 WHERE faq_id=$1 AND (locale=$2 OR lower(locale)=lower($2))
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC LIMIT 1 FOR UPDATE`, faqID, targetLocale).Scan(&existingLocale, &existingDeletedAt)
	if err == nil {
		if existingDeletedAt == nil {
			return problem("VARIANT_ALREADY_EXISTS"), nil
		}
		targetLocale = existingLocale
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	var question, audience string
	var answer any

	if copyFromLocale != nil {
		var srcLocale string
		var approvedRev *int
		err = s.tx.QueryRow(s.ctx, `SELECT locale, approved_revision FROM faq_variants
 WHERE faq_id=$1 AND deleted_at IS NULL AND (locale=$2 OR lower(locale)=lower($2))
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC LIMIT 1`, faqID, *copyFromLocale).Scan(&srcLocale, &approvedRev)
		if errors.Is(err, pgx.ErrNoRows) {
			return invalid("/copyFromLocale"), nil
		}
		if err != nil {
			return nil, err
		}

		basis := "working_copy"
		if copyBasis != nil {
			basis = *copyBasis
		}
		var rawAnswer []byte
		if basis == "approved_revision" {
			if approvedRev == nil {
				return invalid("/copyBasis"), nil
			}
			err = s.tx.QueryRow(s.ctx, `SELECT question, audience, answer
 FROM faq_revisions WHERE faq_id=$1 AND locale=$2 AND revision_no=$3`,
				faqID, srcLocale, *approvedRev).Scan(&question, &audience, &rawAnswer)
		} else {
			err = s.tx.QueryRow(s.ctx, `SELECT question, audience, answer
 FROM faq_working_copies WHERE faq_id=$1 AND locale=$2`,
				faqID, srcLocale).Scan(&question, &audience, &rawAnswer)
		}
		if err != nil {
			return nil, err
		}
		if err = json.Unmarshal(rawAnswer, &answer); err != nil {
			return nil, err
		}

		if rawQuestion, hasQuestion := body["question"]; hasQuestion {
			overrideQuestion, qReject := parseRequiredText(rawQuestion, "/question")
			if qReject != nil || !faqQuestionValid(overrideQuestion) {
				if qReject != nil {
					return qReject, nil
				}
				return invalid("/question"), nil
			}
			question = overrideQuestion
		}
		if rawAud, hasAud := body["audience"]; hasAud {
			if rawAud == nil || string(rawAud) == "null" {
				return invalid("/audience"), nil
			}
			var parsedAud string
			if json.Unmarshal(rawAud, &parsedAud) != nil || !slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, parsedAud) {
				return invalid("/audience"), nil
			}
			audience = parsedAud
		}
		if rawOverrideAnswer, hasOverrideAnswer := body["answer"]; hasOverrideAnswer {
			if rawOverrideAnswer == nil || string(rawOverrideAnswer) == "null" || json.Unmarshal(rawOverrideAnswer, &answer) != nil {
				return invalid("/answer"), nil
			}
			if !s.validKDocForWrite(answer) {
				return invalid("/answer"), nil
			}
			if reject, err = s.validateFaqAnswerRefs(p.ProjectId, targetLocale, answer); reject != nil || err != nil {
				return reject, err
			}
		} else {
			if verdict, _ := documentValidator.Validate(answer); verdict != kdoc.VerdictValid {
				return invalid("/answer"), nil
			}
		}
	} else {
		var qReject *projectResponse
		question, qReject = parseRequiredText(body["question"], "/question")
		if qReject != nil {
			return qReject, nil
		}
		if !faqQuestionValid(question) {
			return invalid("/question"), nil
		}
		rawAud, hasAud := body["audience"]
		if !hasAud || rawAud == nil || string(rawAud) == "null" {
			return invalid("/audience"), nil
		}
		if json.Unmarshal(rawAud, &audience) != nil || !slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, audience) {
			return invalid("/audience"), nil
		}
		rawAnswer, hasAnswer := body["answer"]
		if !hasAnswer || rawAnswer == nil || string(rawAnswer) == "null" || json.Unmarshal(rawAnswer, &answer) != nil {
			return invalid("/answer"), nil
		}
		if !s.validKDocForWrite(answer) {
			return invalid("/answer"), nil
		}
		if reject, err = s.validateFaqAnswerRefs(p.ProjectId, targetLocale, answer); reject != nil || err != nil {
			return reject, err
		}
	}

	answerJSON, err := json.Marshal(answer)
	if err != nil {
		return nil, err
	}
	if existingDeletedAt != nil {
		if _, err = s.tx.Exec(s.ctx, `UPDATE faq_variants
 SET deleted_at=NULL, deleted_by=NULL, editorial_state='draft', review_revision=NULL, approved_revision=NULL
 WHERE faq_id=$1 AND locale=$2`, faqID, targetLocale); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
 VALUES($1,$2,$3,$4,$5,$6)
 ON CONFLICT (faq_id,locale) DO UPDATE
 SET version=excluded.version, question=excluded.question, audience=excluded.audience, answer=excluded.answer, updated_at=clock_timestamp()`,
			faqID, targetLocale, randomSecretToken(), question, audience, answerJSON); err != nil {
			return nil, err
		}
	} else {
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO faq_variants(faq_id,locale) VALUES($1,$2)`, faqID, targetLocale); err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO faq_working_copies(faq_id,locale,version,question,audience,answer)
 VALUES($1,$2,$3,$4,$5,$6)`, faqID, targetLocale, randomSecretToken(), question, audience, answerJSON); err != nil {
			return nil, err
		}
	}

	if _, err = s.tx.Exec(s.ctx, `UPDATE faqs SET metadata_version=$2 WHERE id=$1`, faqID, randomSecretToken()); err != nil {
		return nil, err
	}

	f, ver, err := s.faqRepresentationWithVersion(faqID, p)
	if err != nil {
		return nil, err
	}
	return s.rememberFaq(faqID, "faq-variant-create", key, fp, &projectResponse{status: http.StatusCreated, body: f, etag: faqETag(f, ver)})
}

func (s *projectSession) deleteFaq(faqID string) (*projectResponse, error) {
	p, row, reject, err := s.authorizeFaqMutation(faqID, true, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	var currentETag string
	if row.deletedAt != nil {
		currentETag, err = s.trashedFaqETag(row, p.OrganizationId, s.principal, string(p.Authorization.Role))
	} else {
		currentETag, err = s.activeFaqETag(faqID, p)
	}
	if err != nil {
		return nil, err
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	if row.deletedAt != nil {
		return problem("ALREADY_IN_TRASH"), nil
	}

	var deletedAt time.Time
	if err = s.tx.QueryRow(s.ctx, `SELECT clock_timestamp()`).Scan(&deletedAt); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE faqs SET deleted_at=$2, deleted_by=$3, metadata_version=$4 WHERE id=$1`,
		faqID, deletedAt, s.principal, randomSecretToken()); err != nil {
		return nil, err
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.DeleteFaqResult{
			FaqId:     faqID,
			DeletedAt: deletedAt,
		},
	}, nil
}

func (s *projectSession) restoreFaq(faqID string) (*projectResponse, error) {
	p, row, reject, err := s.authorizeFaqMutation(faqID, true, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	var currentETag string
	if row.deletedAt != nil {
		currentETag, err = s.trashedFaqETag(row, p.OrganizationId, s.principal, string(p.Authorization.Role))
	} else {
		currentETag, err = s.activeFaqETag(faqID, p)
	}
	if err != nil {
		return nil, err
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	if row.deletedAt == nil {
		return problem("NOT_IN_TRASH"), nil
	}

	if _, err = s.tx.Exec(s.ctx, `UPDATE faqs SET deleted_at=NULL, deleted_by=NULL, metadata_version=$2 WHERE id=$1`,
		faqID, randomSecretToken()); err != nil {
		return nil, err
	}

	f, ver, err := s.faqRepresentationWithVersion(faqID, p)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: f, etag: faqETag(f, ver)}, nil
}

func (s *projectSession) purgeTrashedFaqRows(faqID string) error {
	if _, err := s.tx.Exec(s.ctx, `SELECT set_config('docfabric.purge_confirmed', 'true', true)`); err != nil {
		return err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE faq_variants
 SET editorial_state='draft', review_revision=NULL, approved_revision=NULL
 WHERE faq_id=$1`, faqID); err != nil {
		return err
	}
	queries := []string{
		`DELETE FROM faq_revision_action_requests WHERE faq_id=$1`,
		`DELETE FROM faq_editorial_decisions WHERE faq_id=$1`,
		`DELETE FROM faq_working_copies WHERE faq_id=$1`,
		`DELETE FROM faq_revisions WHERE faq_id=$1`,
		`DELETE FROM faq_variants WHERE faq_id=$1`,
		`DELETE FROM faq_category_assignments WHERE faq_id=$1`,
		`DELETE FROM faqs WHERE id=$1`,
	}
	for _, q := range queries {
		if _, err := s.tx.Exec(s.ctx, q, faqID); err != nil {
			return err
		}
	}
	return nil
}

func (s *projectSession) purgeFaq(faqID string) (*projectResponse, error) {
	p, row, reject, err := s.authorizeFaqMutation(faqID, true, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	var currentETag string
	if row.deletedAt != nil {
		currentETag, err = s.trashedFaqETag(row, p.OrganizationId, s.principal, string(p.Authorization.Role))
	} else {
		currentETag, err = s.activeFaqETag(faqID, p)
	}
	if err != nil {
		return nil, err
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	if reject = parseConfirmBody(s.wire.body); reject != nil {
		return reject, nil
	}
	if row.deletedAt == nil {
		return problem("NOT_IN_TRASH"), nil
	}

	if _, err = s.tx.Exec(s.ctx, `DELETE FROM faq_requests WHERE scope=$1 OR scope LIKE $2`, faqID, faqID+"|%"); err != nil {
		return nil, err
	}
	if err = s.purgeTrashedFaqRows(faqID); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusNoContent}, nil
}

func (s *projectSession) deleteFaqVariant(faqID, rawLocale string) (*projectResponse, error) {
	p, _, reject, err := s.authorizeFaqMutation(faqID, false, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !localePattern.MatchString(rawLocale) {
		return invalid("/locale"), nil
	}
	v, found, err := s.lookupFaqVariant(faqID, rawLocale, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	currentETag, err := s.activeFaqETag(faqID, p)
	if err != nil {
		return nil, err
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	if v.deletedAt != nil {
		return problem("ALREADY_IN_TRASH"), nil
	}
	if v.activeCount <= 1 {
		return problem("LAST_ACTIVE_VARIANT"), nil
	}

	if _, err = s.tx.Exec(s.ctx, `UPDATE faq_variants SET deleted_at=clock_timestamp(), deleted_by=$3 WHERE faq_id=$1 AND locale=$2`,
		faqID, v.locale, s.principal); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE faqs SET metadata_version=$2 WHERE id=$1`, faqID, randomSecretToken()); err != nil {
		return nil, err
	}

	f, ver, err := s.faqRepresentationWithVersion(faqID, p)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: f, etag: faqETag(f, ver)}, nil
}

func (s *projectSession) restoreFaqVariant(faqID, rawLocale string) (*projectResponse, error) {
	p, _, reject, err := s.authorizeFaqMutation(faqID, false, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !localePattern.MatchString(rawLocale) {
		return invalid("/locale"), nil
	}
	v, found, err := s.lookupFaqVariant(faqID, rawLocale, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	currentETag, err := s.activeFaqETag(faqID, p)
	if err != nil {
		return nil, err
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	if v.deletedAt == nil {
		return problem("NOT_IN_TRASH"), nil
	}

	if _, err = s.tx.Exec(s.ctx, `UPDATE faq_variants
 SET deleted_at=NULL, deleted_by=NULL, editorial_state='draft', review_revision=NULL, approved_revision=NULL
 WHERE faq_id=$1 AND locale=$2`, faqID, v.locale); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE faqs SET metadata_version=$2 WHERE id=$1`, faqID, randomSecretToken()); err != nil {
		return nil, err
	}

	f, ver, err := s.faqRepresentationWithVersion(faqID, p)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: f, etag: faqETag(f, ver)}, nil
}

func (s *projectSession) purgeTrashedFaqVariantRows(faqID, locale string) error {
	if _, err := s.tx.Exec(s.ctx, `SELECT set_config('docfabric.purge_confirmed', 'true', true)`); err != nil {
		return err
	}
	if _, err := s.tx.Exec(s.ctx, `UPDATE faq_variants
 SET editorial_state='draft', review_revision=NULL, approved_revision=NULL
 WHERE faq_id=$1 AND locale=$2`, faqID, locale); err != nil {
		return err
	}
	queries := []string{
		`DELETE FROM faq_revision_action_requests WHERE faq_id=$1 AND locale=$2`,
		`DELETE FROM faq_editorial_decisions WHERE faq_id=$1 AND locale=$2`,
		`DELETE FROM faq_working_copies WHERE faq_id=$1 AND locale=$2`,
		`DELETE FROM faq_revisions WHERE faq_id=$1 AND locale=$2`,
		`DELETE FROM faq_variants WHERE faq_id=$1 AND locale=$2`,
	}
	for _, q := range queries {
		if _, err := s.tx.Exec(s.ctx, q, faqID, locale); err != nil {
			return err
		}
	}
	if _, err := s.tx.Exec(s.ctx, `DELETE FROM faq_requests WHERE scope=$1`, faqID+"|"+locale); err != nil {
		return err
	}
	return nil
}

func (s *projectSession) purgeFaqVariant(faqID, rawLocale string) (*projectResponse, error) {
	p, _, reject, err := s.authorizeFaqMutation(faqID, false, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !localePattern.MatchString(rawLocale) {
		return invalid("/locale"), nil
	}
	v, found, err := s.lookupFaqVariant(faqID, rawLocale, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}
	if p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	currentETag, err := s.activeFaqETag(faqID, p)
	if err != nil {
		return nil, err
	}
	if reject = s.checkIfMatchETag(currentETag); reject != nil {
		return reject, nil
	}
	if reject = parseConfirmBody(s.wire.body); reject != nil {
		return reject, nil
	}
	if v.deletedAt == nil {
		return problem("NOT_IN_TRASH"), nil
	}

	if err = s.purgeTrashedFaqVariantRows(faqID, v.locale); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE faqs SET metadata_version=$2 WHERE id=$1`, faqID, randomSecretToken()); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusNoContent}, nil
}

func (s *projectSession) listProjectFaqTrash(projectID string) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	role := string(p.Authorization.Role)
	if !slices.Contains(actionsFor(role), coreapi.PermissionAction("read")) {
		return problem("FORBIDDEN"), nil
	}

	frows, err := s.tx.Query(s.ctx, `SELECT id, project_id, metadata_version, deleted_at, deleted_by
 FROM faqs
 WHERE project_id=$1 AND deleted_at IS NOT NULL
 ORDER BY deleted_at DESC, id COLLATE "C" ASC`, projectID)
	if err != nil {
		return nil, err
	}
	var trashedFaqs []faqRow
	for frows.Next() {
		var row faqRow
		if e := frows.Scan(&row.id, &row.project, &row.version, &row.deletedAt, &row.deletedBy); e != nil {
			frows.Close()
			return nil, e
		}
		trashedFaqs = append(trashedFaqs, row)
	}
	if err = frows.Err(); err != nil {
		frows.Close()
		return nil, err
	}
	frows.Close()

	trashedIDs := make([]string, len(trashedFaqs))
	for i, row := range trashedFaqs {
		trashedIDs[i] = row.id
	}
	// Every Variant of every trashed FAQ in one statement: the active ones give
	// the Locale list and the question, all of them (deleted included) feed the
	// ETag exactly like trashedFaqETag.
	type trashedFaqVariant struct {
		locale   string
		question string
		active   bool
	}
	variantsByFaq := make(map[string][]trashedFaqVariant, len(trashedFaqs))
	vrows, err := s.tx.Query(s.ctx, `SELECT v.faq_id,v.locale,(v.deleted_at IS NULL AND w.faq_id IS NOT NULL),w.question
 FROM faq_variants v
 LEFT JOIN faq_working_copies w ON w.faq_id=v.faq_id AND w.locale=v.locale
 WHERE v.faq_id = ANY($1)
 ORDER BY v.faq_id COLLATE "C", v.locale COLLATE "C"`, trashedIDs)
	if err != nil {
		return nil, err
	}
	localesByFaq := make(map[string][]string, len(trashedFaqs))
	for vrows.Next() {
		var faqID string
		var variant trashedFaqVariant
		if e := vrows.Scan(&faqID, &variant.locale, &variant.active, &variant.question); e != nil {
			vrows.Close()
			return nil, e
		}
		variantsByFaq[faqID] = append(variantsByFaq[faqID], variant)
		localesByFaq[faqID] = append(localesByFaq[faqID], variant.locale)
	}
	if err = vrows.Err(); err != nil {
		vrows.Close()
		return nil, err
	}
	vrows.Close()

	// A trashed FAQ without any active Locale falls back to its first stored
	// question; only those FAQs need the extra lookup.
	var fallbackIDs []string
	for _, row := range trashedFaqs {
		if !slices.ContainsFunc(variantsByFaq[row.id], func(variant trashedFaqVariant) bool { return variant.active }) {
			fallbackIDs = append(fallbackIDs, row.id)
		}
	}
	fallbackQuestions := map[string]string{}
	if len(fallbackIDs) > 0 {
		qrows, e := s.tx.Query(s.ctx, `SELECT DISTINCT ON (faq_id) faq_id,question FROM faq_working_copies
 WHERE faq_id = ANY($1) ORDER BY faq_id, locale COLLATE "C" ASC`, fallbackIDs)
		if e != nil {
			return nil, e
		}
		for qrows.Next() {
			var faqID, question string
			if e = qrows.Scan(&faqID, &question); e != nil {
				qrows.Close()
				return nil, e
			}
			fallbackQuestions[faqID] = question
		}
		if e = qrows.Err(); e != nil {
			qrows.Close()
			return nil, e
		}
		qrows.Close()
	}

	deletedByIDs := make([]string, 0, len(trashedFaqs))
	for _, row := range trashedFaqs {
		if row.deletedBy != nil {
			deletedByIDs = append(deletedByIDs, *row.deletedBy)
		}
	}
	names, err := s.userDisplayNames(p.OrganizationId, deletedByIDs)
	if err != nil {
		return nil, err
	}

	faqItems := make([]coreapi.TrashedFaqItem, 0, len(trashedFaqs))
	for _, row := range trashedFaqs {
		locales := []coreapi.Locale{}
		question := coreapi.Name(row.id)
		for _, variant := range variantsByFaq[row.id] {
			if !variant.active {
				continue
			}
			locales = append(locales, coreapi.Locale(variant.locale))
			if len(locales) == 1 {
				// The first Locale in "C" order names the FAQ, as before.
				question = coreapi.Name(variant.question)
			}
		}
		if fallback, ok := fallbackQuestions[row.id]; ok && len(locales) == 0 {
			question = coreapi.Name(fallback)
		}
		deletedBy := stringOrEmpty(row.deletedBy)
		faqItems = append(faqItems, coreapi.TrashedFaqItem{
			FaqId:         row.id,
			ProjectId:     row.project,
			Question:      question,
			LocaleCount:   len(locales),
			Locales:       locales,
			DeletedAt:     *row.deletedAt,
			DeletedBy:     deletedBy,
			DeletedByName: displayNameOf(names, deletedBy),
			Etag:          trashedFaqETagWithLocales(row, localesByFaq[row.id], p.OrganizationId, s.principal, role),
			Authorization: p.Authorization,
		})
	}

	arows, err := s.tx.Query(s.ctx, `SELECT id FROM faqs f
 WHERE f.project_id=$1 AND f.deleted_at IS NULL
   AND EXISTS(SELECT 1 FROM faq_variants v WHERE v.faq_id=f.id AND v.deleted_at IS NOT NULL)
 ORDER BY f.id COLLATE "C" ASC`, projectID)
	if err != nil {
		return nil, err
	}
	faqIDsWithDeletedVariants, err := pgx.CollectRows(arows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}

	// The parent ETag is the active FAQ's own ETag, so every parent needs its
	// full representation: one batch covers them all instead of 5 + 1 + N
	// statements per FAQ.
	parentETags := map[string]string{}
	parentQuestions := map[string]coreapi.Name{}
	if len(faqIDsWithDeletedVariants) > 0 {
		vrows, e := s.tx.Query(s.ctx, `SELECT id,metadata_version FROM faqs WHERE id = ANY($1) AND deleted_at IS NULL`, faqIDsWithDeletedVariants)
		if e != nil {
			return nil, e
		}
		versions := map[string]string{}
		for vrows.Next() {
			var id, version string
			if e = vrows.Scan(&id, &version); e != nil {
				vrows.Close()
				return nil, e
			}
			versions[id] = version
		}
		if e = vrows.Err(); e != nil {
			vrows.Close()
			return nil, e
		}
		vrows.Close()
		reps, e := s.faqRepresentations(faqIDsWithDeletedVariants, p)
		if e != nil {
			return nil, e
		}
		for _, rep := range reps {
			parentETags[rep.FaqId] = faqETag(rep, versions[rep.FaqId])
			parentQuestions[rep.FaqId] = coreapi.Name(rep.FaqId)
			if rep.Variants != nil && len(*rep.Variants) > 0 {
				parentQuestions[rep.FaqId] = (*rep.Variants)[0].Question
			}
		}
	}

	type trashedFaqVar struct {
		faqID     string
		locale    string
		question  string
		deletedAt time.Time
		deletedBy string
	}
	var tvs []trashedFaqVar
	variantItems := []coreapi.TrashedFaqVariantItem{}
	deletedVariantUsers := []string{}
	if len(faqIDsWithDeletedVariants) > 0 {
		tvrows, e := s.tx.Query(s.ctx, `SELECT v.faq_id,v.locale,w.question,v.deleted_at,v.deleted_by
 FROM faq_variants v
 JOIN faq_working_copies w ON w.faq_id=v.faq_id AND w.locale=v.locale
 WHERE v.faq_id = ANY($1) AND v.deleted_at IS NOT NULL
 ORDER BY v.faq_id COLLATE "C", v.deleted_at DESC, v.locale COLLATE "C" ASC`, faqIDsWithDeletedVariants)
		if e != nil {
			return nil, e
		}
		for tvrows.Next() {
			var tv trashedFaqVar
			if e = tvrows.Scan(&tv.faqID, &tv.locale, &tv.question, &tv.deletedAt, &tv.deletedBy); e != nil {
				tvrows.Close()
				return nil, e
			}
			tvs = append(tvs, tv)
			deletedVariantUsers = append(deletedVariantUsers, tv.deletedBy)
		}
		if e = tvrows.Err(); e != nil {
			tvrows.Close()
			return nil, e
		}
		tvrows.Close()
	}
	variantNames, err := s.userDisplayNames(p.OrganizationId, deletedVariantUsers)
	if err != nil {
		return nil, err
	}
	for _, tv := range tvs {
		variantItems = append(variantItems, coreapi.TrashedFaqVariantItem{
			FaqId:         tv.faqID,
			ProjectId:     projectID,
			FaqQuestion:   parentQuestions[tv.faqID],
			Locale:        coreapi.Locale(tv.locale),
			Question:      coreapi.Name(tv.question),
			DeletedAt:     tv.deletedAt,
			DeletedBy:     tv.deletedBy,
			DeletedByName: displayNameOf(variantNames, tv.deletedBy),
			Etag:          parentETags[tv.faqID],
		})
	}

	slices.SortStableFunc(variantItems, func(a, b coreapi.TrashedFaqVariantItem) int {
		if !a.DeletedAt.Equal(b.DeletedAt) {
			if a.DeletedAt.After(b.DeletedAt) {
				return -1
			}
			return 1
		}
		if a.FaqId != b.FaqId {
			return strings.Compare(a.FaqId, b.FaqId)
		}
		return strings.Compare(string(a.Locale), string(b.Locale))
	})

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.ProjectFaqTrashList{
			ProjectId: projectID,
			Faqs:      faqItems,
			Variants:  variantItems,
		},
	}, nil
}

func (s *projectSession) emptyProjectFaqTrash(projectID string) (*projectResponse, error) {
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
	if reject = parseConfirmBody(s.wire.body); reject != nil {
		return reject, nil
	}

	frows, err := s.tx.Query(s.ctx, `SELECT id FROM faqs WHERE project_id=$1 AND deleted_at IS NOT NULL ORDER BY id COLLATE "C" ASC FOR UPDATE`, projectID)
	if err != nil {
		return nil, err
	}
	purgedFaqs, err := pgx.CollectRows(frows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}

	if len(purgedFaqs) > 0 {
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation', 'faq-purge', true)`); err != nil {
			return nil, err
		}
		for _, faqID := range purgedFaqs {
			if _, err = s.tx.Exec(s.ctx, `DELETE FROM faq_requests WHERE scope=$1 OR scope LIKE $2`, faqID, faqID+"|%"); err != nil {
				return nil, err
			}
			if err = s.purgeTrashedFaqRows(faqID); err != nil {
				return nil, err
			}
		}
	}

	type faqVarTarget struct {
		faqID  string
		locale string
	}
	purgedVariants := []faqVarTarget{}
	arows, err := s.tx.Query(s.ctx, `SELECT id FROM faqs f
 WHERE f.project_id=$1 AND f.deleted_at IS NULL
   AND EXISTS(SELECT 1 FROM faq_variants v WHERE v.faq_id=f.id AND v.deleted_at IS NOT NULL)
 ORDER BY f.id COLLATE "C" ASC FOR UPDATE OF f`, projectID)
	if err != nil {
		return nil, err
	}
	candidateFaqs, err := pgx.CollectRows(arows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	for _, faqID := range candidateFaqs {
		lrows, err := s.tx.Query(s.ctx, `SELECT locale FROM faq_variants WHERE faq_id=$1 AND deleted_at IS NOT NULL ORDER BY locale COLLATE "C" ASC FOR UPDATE`, faqID)
		if err != nil {
			return nil, err
		}
		locales, err := pgx.CollectRows(lrows, pgx.RowTo[string])
		if err != nil {
			return nil, err
		}
		for _, loc := range locales {
			purgedVariants = append(purgedVariants, faqVarTarget{faqID: faqID, locale: loc})
		}
	}

	if len(purgedVariants) > 0 {
		if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation', 'faq-variant-purge', true)`); err != nil {
			return nil, err
		}
		touchedFaqs := map[string]bool{}
		for _, tv := range purgedVariants {
			if err = s.purgeTrashedFaqVariantRows(tv.faqID, tv.locale); err != nil {
				return nil, err
			}
			touchedFaqs[tv.faqID] = true
		}
		for faqID := range touchedFaqs {
			if _, err = s.tx.Exec(s.ctx, `UPDATE faqs SET metadata_version=$2 WHERE id=$1`, faqID, randomSecretToken()); err != nil {
				return nil, err
			}
		}
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.EmptyProjectFaqTrashResult{
			ProjectId:      projectID,
			PurgedFaqs:     len(purgedFaqs),
			PurgedVariants: len(purgedVariants),
		},
	}, nil
}
