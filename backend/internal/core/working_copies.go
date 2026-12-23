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
	if r.documentKind != "kdoc" {
		return problem("NOT_FOUND"), nil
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
	if !write {
		current, err := s.draftRepresentation(id, locale, r.role())
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("NOT_FOUND"), nil
		}
		if err != nil {
			return nil, err
		}
		return &projectResponse{status: 200, body: current, etag: strconv.Quote(current.WorkingCopyVersion)}, nil
	}
	var (
		approved         *int
		nonce            string
		currentTitle     string
		currentAudience  string
		pgBody           []byte
		oldHasUnapproved bool
	)
	err = s.tx.QueryRow(s.ctx, `SELECT v.approved_revision, w.version, w.title, w.audience, w.body, w.has_unapproved_changes
 FROM document_variants v
 JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
 WHERE w.document_id=$1 AND w.locale=$2 AND v.deleted_at IS NULL FOR UPDATE OF v,w`, id, locale).
		Scan(&approved, &nonce, &currentTitle, &currentAudience, &pgBody, &oldHasUnapproved)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	approvedNullable := nullableApprovedRevision(approved)
	role := r.role()
	currentVersion, err := workingCopyVersionFromPGBytes(
		nonce, s.principal, role,
		approvedNullable, coreapi.Audience(currentAudience),
		pgBody, id, locale, currentTitle,
	)
	if err != nil {
		return nil, err
	}
	currentETag := strconv.Quote(currentVersion)
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	inlineLinks := s.api == nil || s.api.inlineDocumentLinks
	prepped, prepErr := parseAndPrepareSaveWorkingCopyBody(s.wire.body, inlineLinks)
	if prepErr != nil {
		return domainErrToProjectResponse(prepErr), nil
	}
	comparable := prepped.ExpectedApprovedRevision.IsNull() == approvedNullable.IsNull()
	if comparable && !prepped.ExpectedApprovedRevision.IsNull() {
		expected, _ := prepped.ExpectedApprovedRevision.Get()
		appVal, _ := approvedNullable.Get()
		comparable = expected == appVal
	}
	if conditions[0] != currentETag || !comparable {
		status := http.StatusConflict
		if conditions[0] != currentETag {
			status = http.StatusPreconditionFailed
		}
		var currentBody coreapi.EditorialKDoc
		if uErr := json.Unmarshal(pgBody, &currentBody); uErr != nil {
			return nil, uErr
		}
		current := coreapi.WorkingCopy{
			DocumentId:         id,
			Locale:             locale,
			Title:              currentTitle,
			Audience:           coreapi.Audience(currentAudience),
			ApprovedRevision:   approvedNullable,
			Body:               currentBody,
			WorkingCopyVersion: currentVersion,
		}
		return s.draftConflict(current, prepped.ExpectedApprovedRevision, comparable, status)
	}
	if err = validateInlineDocumentTargetIDsTx(s.ctx, s.tx, s.principal, project, prepped.Body.InlineDocIDs, "/body"); err != nil {
		if dErr, ok := asDomainError(err); ok {
			return domainErrToProjectResponse(dErr), nil
		}
		return nil, err
	}
	if err = validateDocumentRefTargetsTx(s.ctx, s.tx, project, prepped.Body.DocumentRefIDs, "/body"); err != nil {
		if dErr, ok := asDomainError(err); ok {
			return domainErrToProjectResponse(dErr), nil
		}
		return nil, err
	}
	if err = validateSnippetRefsListTx(s.ctx, s.tx, project, locale, prepped.Body.SnippetRefs, "/body"); err != nil {
		if dErr, ok := asDomainError(err); ok {
			return domainErrToProjectResponse(dErr), nil
		}
		return nil, err
	}
	updated, docETag, govETag, err := persistWorkingCopyAndETagsTx(s.ctx, s.tx, workingCopyPersistParams{
		DocumentID:       id,
		Locale:           locale,
		Principal:        s.principal,
		Role:             role,
		OrganizationID:   r.organization,
		Document:         r,
		CurrentTitle:     currentTitle,
		CurrentAudience:  currentAudience,
		OldHasUnapproved: oldHasUnapproved,
		Approved:         approvedNullable,
		NewTitle:         prepped.Title,
		NewAudience:      prepped.Audience,
		PreparedBody:     &prepped.Body,
	})
	if err != nil {
		return nil, err
	}
	var headers map[string]string
	if docETag != "" || govETag != "" {
		headers = make(map[string]string, 2)
		if docETag != "" {
			headers["X-Document-ETag"] = docETag
		}
		if govETag != "" {
			headers["X-Document-Governance-ETag"] = govETag
		}
	}
	return &projectResponse{
		status:  200,
		body:    updated,
		etag:    strconv.Quote(updated.WorkingCopyVersion),
		headers: headers,
	}, nil
}

func parseSaveWorkingCopyBody(body map[string]json.RawMessage, inlineDocumentLinks bool) (coreapi.SaveWorkingCopy, *projectResponse) {
	var in coreapi.SaveWorkingCopy
	prepped, dErr := parseAndPrepareSaveWorkingCopyBody(body, inlineDocumentLinks)
	if dErr != nil {
		return in, domainErrToProjectResponse(dErr)
	}
	in.Title = prepped.Title
	in.Audience = prepped.Audience
	in.ExpectedApprovedRevision = prepped.ExpectedApprovedRevision
	in.Body = prepped.Body.KDocBody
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
