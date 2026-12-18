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
func (s *projectSession) draftRepresentation(id, locale, role string) (coreapi.WorkingCopy, error) {
	var w coreapi.WorkingCopy
	var nonce string
	var approved *int
	var body []byte
	err := s.tx.QueryRow(s.ctx, `SELECT w.version,w.title,w.audience,w.body,v.approved_revision
 FROM document_working_copies w JOIN document_variants v USING(document_id,locale)
 WHERE w.document_id=$1 AND w.locale=$2 AND v.deleted_at IS NULL FOR UPDATE OF w,v`, id, locale).
		Scan(&nonce, &w.Title, &w.Audience, &body, &approved)
	if err != nil {
		return w, err
	}
	w.DocumentId, w.Locale = id, locale
	w.ApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	if approved != nil {
		w.ApprovedRevision = nullable.NewNullableWithValue(*approved)
	}
	if err = json.Unmarshal(body, &w.Body); err != nil {
		return w, err
	}
	b, err := json.Marshal(w)
	if err != nil {
		return w, err
	}
	w.WorkingCopyVersion = digest(nonce + "|" + s.principal + "|" + role + "|" + string(b))
	return w, nil
}

func (s *projectSession) workingCopy(id, locale string, write bool) (*projectResponse, error) {
	if !idPattern.MatchString(id) {
		return invalid("/documentId"), nil
	}
	var project string
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1 AND deleted_at IS NULL", id).Scan(&project)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	_, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := s.loadDocument(id, write)
	if reject != nil || err != nil {
		return reject, err
	}
	if write && !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if write && (r.projectArchived || r.spaceArchived) {
		return problem("ARCHIVED"), nil
	}
	if !localePattern.MatchString(locale) {
		return invalid("/locale"), nil
	}
	if write {
		var state string
		err = s.tx.QueryRow(s.ctx, "SELECT editorial_state FROM document_variants WHERE document_id=$1 AND locale=$2 AND deleted_at IS NULL FOR UPDATE", id, locale).Scan(&state)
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
	current, err := s.draftRepresentation(id, locale, r.role())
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
	in, reject, err := s.saveInput()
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
		return s.draftConflict(current, in.ExpectedApprovedRevision, comparable, status)
	}
	if reject, err = s.validateInlineDocumentTargets(project, in.Body, "/body"); reject != nil || err != nil {
		return reject, err
	}
	if reject, err = s.validateSnippetRefs(project, locale, in.Body); reject != nil || err != nil {
		return reject, err
	}
	body, err := json.Marshal(in.Body)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_working_copies SET version=$3,title=$4,audience=$5,
 body=$6,updated_at=clock_timestamp() WHERE document_id=$1 AND locale=$2`,
		id, locale, randomSecretToken(), in.Title, in.Audience, body); err != nil {
		return nil, err
	}
	// The Document view includes Locale title/Audience. Rotate its metadata
	// basis in the same transaction; existing list snapshots stay fixed.
	docETag, govETag, err := rotateDocumentMetadataETagsTx(s.ctx, s.tx, s.principal, r.organization, r)
	if err != nil {
		return nil, err
	}
	updated, err := s.draftRepresentation(id, locale, r.role())
	if err != nil {
		return nil, err
	}
	return &projectResponse{
		status: 200,
		body:   updated,
		etag:   strconv.Quote(updated.WorkingCopyVersion),
		headers: map[string]string{
			"X-Document-ETag":            docETag,
			"X-Document-Governance-ETag": govETag,
		},
	}, nil
}

func parseSaveWorkingCopyBody(body map[string]json.RawMessage, inlineDocumentLinks bool) (coreapi.SaveWorkingCopy, *projectResponse) {
	var in coreapi.SaveWorkingCopy
	required := []string{"title", "audience", "body", "expectedApprovedRevision"}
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
	in.Title = field(body, "title")
	if in.Title == "" {
		return in, invalid("/title")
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
	if json.Unmarshal(body["body"], &parsedBody) != nil {
		return in, invalid("/body")
	}
	if !validKDocForWriteTx(inlineDocumentLinks, parsedBody) {
		return in, invalid("/body")
	}
	if err := json.Unmarshal(body["body"], &in.Body); err != nil {
		return in, invalid("/body")
	}
	return in, nil
}

func (s *projectSession) saveInput() (coreapi.SaveWorkingCopy, *projectResponse, error) {
	in, reject := parseSaveWorkingCopyBody(s.wire.body, s.api == nil || s.api.inlineDocumentLinks)
	return in, reject, nil
}

func (s *projectSession) draftConflict(w coreapi.WorkingCopy, expected nullable.Nullable[coreapi.NullableRevisionNumber], comparable bool, status int) (*projectResponse, error) {
	// Entry is reachable only after the full Document permission chain and edit
	// action have been checked. Both snapshots inherit that exact Document scope.
	base := nullable.NewNullNullable[coreapi.Revision]()
	if !w.ApprovedRevision.IsNull() {
		approved, _ := w.ApprovedRevision.Get()
		var revision coreapi.Revision
		var body []byte
		err := s.tx.QueryRow(s.ctx, `SELECT document_id,locale,revision_no,source_working_copy_version,title,audience,body
 FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3`, w.DocumentId, w.Locale, approved).
			Scan(&revision.DocumentId, &revision.Locale, &revision.Revision, &revision.SourceWorkingCopyVersion, &revision.Title, &revision.Audience, &body)
		if err != nil {
			return nil, err
		}
		if err = json.Unmarshal(body, &revision.Body); err != nil {
			return nil, err
		}
		base = nullable.NewNullableWithValue(revision)
	}
	return &projectResponse{status: status, body: coreapi.DocumentConflict{
		Type:    coreapi.DocumentConflictTypeUrnDocfabricProblemDocumentConflict,
		Title:   coreapi.DocumentConflictTitleDocumentChanged,
		Code:    coreapi.DocumentConflictCodeDOCUMENTCONFLICT,
		Status:  coreapi.DocumentConflictStatus(status),
		TraceId: newTraceID(),
		Conflict: coreapi.ConflictContext{
			DocumentId: w.DocumentId, Locale: w.Locale, ExpectedApprovedRevision: expected,
			LatestWorkingCopy: w, LatestETag: strconv.Quote(w.WorkingCopyVersion),
			ApprovedBase: base, Comparable: comparable,
		},
	}}, nil
}
