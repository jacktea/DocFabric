package core

import (
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// The stored random version is a nonce, not a wire token. Binding the complete
// representation to the actor and effective role prevents cross-resource,
// cross-Locale, cross-principal and metadata-token reuse.
func (s *projectSession) faqDraftRepresentation(id, locale, role string) (coreapi.FaqWorkingCopy, error) {
	var w coreapi.FaqWorkingCopy
	var nonce string
	var approved *int
	var body []byte
	err := s.tx.QueryRow(s.ctx, `SELECT w.version,w.question,w.audience,w.answer,v.approved_revision
 FROM faq_working_copies w JOIN faq_variants v USING(faq_id,locale)
 WHERE w.faq_id=$1 AND w.locale=$2 AND v.deleted_at IS NULL FOR UPDATE OF w,v`, id, locale).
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
	w.WorkingCopyVersion = digest(nonce + "|" + s.principal + "|" + role + "|" + string(b))
	return w, nil
}

func (s *projectSession) faqWorkingCopy(id, locale string, write bool) (*projectResponse, error) {
	if !idPattern.MatchString(id) {
		return invalid("/faqId"), nil
	}
	var project string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM faqs WHERE id=$1 AND deleted_at IS NULL", id).Scan(&project)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	p, _, reject, err := s.loadProject(project, false)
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
	if !localePattern.MatchString(locale) {
		return invalid("/locale"), nil
	}
	if write {
		var state string
		err = s.tx.QueryRow(s.ctx, "SELECT editorial_state FROM faq_variants WHERE faq_id=$1 AND locale=$2 AND deleted_at IS NULL FOR UPDATE", id, locale).Scan(&state)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		if state == "archived" {
			return problem("ARCHIVED"), nil
		}
	}
	current, err := s.faqDraftRepresentation(id, locale, role)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	currentETag := strconv.Quote(current.WorkingCopyVersion)
	if !write {
		return &projectResponse{status: 200, body: current, etag: currentETag}, nil
	}
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	in, reject, err := s.faqSaveInput()
	if reject != nil || err != nil {
		return reject, err
	}
	comparable := in.ExpectedApprovedRevision.IsNull() == current.ApprovedRevision.IsNull()
	if comparable && !in.ExpectedApprovedRevision.IsNull() {
		expected, _ := in.ExpectedApprovedRevision.Get()
		approved, _ := current.ApprovedRevision.Get()
		comparable = expected == approved
	}
	if conditions[0] != currentETag || !comparable {
		status := http.StatusConflict
		if conditions[0] != currentETag {
			status = http.StatusPreconditionFailed
		}
		return s.faqDraftConflict(current, in.ExpectedApprovedRevision, comparable, status)
	}
	if reject, err = s.validateFaqAnswerRefs(project, locale, in.Answer); reject != nil || err != nil {
		return reject, err
	}
	body, err := json.Marshal(in.Answer)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE faq_working_copies SET version=$3,question=$4,audience=$5,
 answer=$6,updated_at=clock_timestamp() WHERE faq_id=$1 AND locale=$2`,
		id, locale, randomSecretToken(), in.Question, in.Audience, body); err != nil {
		return nil, err
	}
	// The FAQ view includes Locale question/Audience. Rotate its metadata
	// basis in the same transaction; existing list snapshots stay fixed.
	if _, err = s.tx.Exec(s.ctx, "UPDATE faqs SET metadata_version=$2 WHERE id=$1", id, randomSecretToken()); err != nil {
		return nil, err
	}
	updated, err := s.faqDraftRepresentation(id, locale, role)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: updated, etag: strconv.Quote(updated.WorkingCopyVersion)}, nil
}

func parseFaqSaveWorkingCopyBody(body map[string]json.RawMessage, inlineDocumentLinks bool) (coreapi.FaqSaveWorkingCopy, *projectResponse) {
	var in coreapi.FaqSaveWorkingCopy
	required := []string{"question", "audience", "answer", "expectedApprovedRevision"}
	for _, key := range required {
		if _, ok := body[key]; !ok {
			return in, invalid("/" + key)
		}
	}
	for key := range body {
		if !slices.Contains(required, key) {
			return in, invalid("")
		}
	}
	in.Question = field(body, "question")
	if !faqQuestionValid(in.Question) {
		return in, invalid("/question")
	}
	audience := field(body, "audience")
	if !slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, audience) {
		return in, invalid("/audience")
	}
	in.Audience = coreapi.Audience(audience)
	raw := body["expectedApprovedRevision"]
	in.ExpectedApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	if string(raw) != "null" {
		var number int64
		if json.Unmarshal(raw, &number) != nil || number < 1 || number > 9007199254740991 {
			return in, invalid("/expectedApprovedRevision")
		}
		in.ExpectedApprovedRevision = nullable.NewNullableWithValue(int(number))
	}
	var parsedBody any
	if json.Unmarshal(body["answer"], &parsedBody) != nil {
		return in, invalid("/answer")
	}
	if !validKDocForWriteTx(inlineDocumentLinks, parsedBody) {
		return in, invalid("/answer")
	}
	if err := json.Unmarshal(body["answer"], &in.Answer); err != nil {
		return in, invalid("/answer")
	}
	return in, nil
}

func (s *projectSession) faqSaveInput() (coreapi.FaqSaveWorkingCopy, *projectResponse, error) {
	in, reject := parseFaqSaveWorkingCopyBody(s.wire.body, s.api == nil || s.api.inlineDocumentLinks)
	return in, reject, nil
}

func (s *projectSession) faqDraftConflict(w coreapi.FaqWorkingCopy, expected nullable.Nullable[coreapi.NullableRevisionNumber], comparable bool, status int) (*projectResponse, error) {
	// Entry is reachable only after the full Document permission chain and edit
	// action have been checked. Both snapshots inherit that exact Document scope.
	base := nullable.NewNullNullable[coreapi.FaqRevision]()
	if !w.ApprovedRevision.IsNull() {
		approved, _ := w.ApprovedRevision.Get()
		var revision coreapi.FaqRevision
		var body []byte
		err := s.tx.QueryRow(s.ctx, `SELECT faq_id,locale,revision_no,source_working_copy_version,question,audience,answer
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
	return &projectResponse{status: status, body: coreapi.FaqConflict{
		Type:    "urn:docfabric:problem:faq-conflict",
		Title:   "FAQ changed",
		Code:    "FAQ_CONFLICT",
		Status:  coreapi.FaqConflictStatus(status),
		TraceId: newTraceID(),
		Conflict: coreapi.FaqConflictContext{
			FaqId: w.FaqId, Locale: w.Locale, ExpectedApprovedRevision: expected,
			LatestWorkingCopy: w, LatestETag: strconv.Quote(w.WorkingCopyVersion),
			ApprovedBase: base, Comparable: comparable,
		},
	}}, nil
}
