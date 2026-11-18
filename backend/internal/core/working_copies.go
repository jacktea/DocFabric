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
	var versions, body []byte
	err := s.tx.QueryRow(s.ctx, `SELECT w.version,w.title,w.audience,w.applicable_product_version_ids,w.body,v.approved_revision
 FROM document_working_copies w JOIN document_variants v USING(document_id,locale)
 WHERE w.document_id=$1 AND w.locale=$2 FOR UPDATE OF w,v`, id, locale).
		Scan(&nonce, &w.Title, &w.Audience, &versions, &body, &approved)
	if err != nil {
		return w, err
	}
	w.DocumentId, w.Locale = id, locale
	w.ApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	if approved != nil {
		w.ApprovedRevision = nullable.NewNullableWithValue(*approved)
	}
	if err = json.Unmarshal(versions, &w.ApplicableProductVersionIds); err != nil {
		return w, err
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
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1", id).Scan(&project)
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
		err = s.tx.QueryRow(s.ctx, "SELECT editorial_state FROM document_variants WHERE document_id=$1 AND locale=$2 FOR UPDATE", id, locale).Scan(&state)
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
	in, reject, err := s.saveInput(project)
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
	versions, _ := json.Marshal(in.ApplicableProductVersionIds)
	body, _ := json.Marshal(in.Body)
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_working_copies SET version=$3,title=$4,audience=$5,
 applicable_product_version_ids=$6,body=$7,updated_at=clock_timestamp() WHERE document_id=$1 AND locale=$2`,
		id, locale, randomSecretToken(), in.Title, in.Audience, versions, body); err != nil {
		return nil, err
	}
	// The Document view includes Locale title/Audience/applicability. Rotate its
	// metadata basis in the same transaction; existing list snapshots stay fixed.
	if _, err = s.tx.Exec(s.ctx, "UPDATE documents SET metadata_version=$2 WHERE id=$1", id, randomSecretToken()); err != nil {
		return nil, err
	}
	updated, err := s.draftRepresentation(id, locale, r.role())
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: updated, etag: strconv.Quote(updated.WorkingCopyVersion)}, nil
}

func (s *projectSession) saveInput(project string) (coreapi.SaveWorkingCopy, *projectResponse, error) {
	var in coreapi.SaveWorkingCopy
	required := []string{"title", "audience", "applicableProductVersionIds", "body", "expectedApprovedRevision"}
	for _, key := range required {
		if _, ok := s.wire.body[key]; !ok {
			return in, invalid("/" + key), nil
		}
	}
	for key := range s.wire.body {
		if !slices.Contains(required, key) {
			return in, invalid(""), nil
		}
	}
	in.Title = field(s.wire.body, "title")
	if in.Title == "" {
		return in, invalid("/title"), nil
	}
	audience := field(s.wire.body, "audience")
	if !slices.Contains([]string{"Public", "Customer", "Partner", "Internal", "Private"}, audience) {
		return in, invalid("/audience"), nil
	}
	in.Audience = coreapi.Audience(audience)
	raw := s.wire.body["expectedApprovedRevision"]
	in.ExpectedApprovedRevision = nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	if string(raw) != "null" {
		var number int64
		if json.Unmarshal(raw, &number) != nil || number < 1 || number > 9007199254740991 {
			return in, invalid("/expectedApprovedRevision"), nil
		}
		in.ExpectedApprovedRevision = nullable.NewNullableWithValue(int(number))
	}
	if json.Unmarshal(s.wire.body["applicableProductVersionIds"], &in.ApplicableProductVersionIds) != nil || in.ApplicableProductVersionIds == nil {
		return in, invalid("/applicableProductVersionIds"), nil
	}
	if reject, err := s.validateDocumentVersions(project, in.ApplicableProductVersionIds); reject != nil || err != nil {
		return in, reject, err
	}
	var body any
	if json.Unmarshal(s.wire.body["body"], &body) != nil {
		return in, invalid("/body"), nil
	}
	if !s.validKDocForWrite(body) {
		return in, invalid("/body"), nil
	}
	if err := json.Unmarshal(s.wire.body["body"], &in.Body); err != nil {
		return in, invalid("/body"), nil
	}
	return in, nil, nil
}

func (s *projectSession) validateDocumentVersions(project string, ids []string) (*projectResponse, error) {
	seen := map[string]bool{}
	for _, id := range ids {
		if !idPattern.MatchString(id) || seen[id] {
			return invalid("/applicableProductVersionIds"), nil
		}
		seen[id] = true
		var exists bool
		if err := s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM project_versions WHERE id=$1 AND project_id=$2)", id, project).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			return invalid("/applicableProductVersionIds"), nil
		}
	}
	return nil, nil
}

func (s *projectSession) draftConflict(w coreapi.WorkingCopy, expected nullable.Nullable[coreapi.NullableRevisionNumber], comparable bool, status int) (*projectResponse, error) {
	// Entry is reachable only after the full Document permission chain and edit
	// action have been checked. Both snapshots inherit that exact Document scope.
	base := nullable.NewNullNullable[coreapi.Revision]()
	if !w.ApprovedRevision.IsNull() {
		approved, _ := w.ApprovedRevision.Get()
		var revision coreapi.Revision
		var versions, body []byte
		err := s.tx.QueryRow(s.ctx, `SELECT document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body
 FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3`, w.DocumentId, w.Locale, approved).
			Scan(&revision.DocumentId, &revision.Locale, &revision.Revision, &revision.SourceWorkingCopyVersion, &revision.Title, &revision.Audience, &versions, &body)
		if err != nil {
			return nil, err
		}
		if err = json.Unmarshal(versions, &revision.ApplicableProductVersionIds); err != nil {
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
