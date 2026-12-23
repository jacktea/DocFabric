package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

const (
	opGetDocumentFileEditorial   = "document-file-editorial-get"
	opActOnDocumentFileEditorial = "document-file-editorial-action"
	opAssignDocumentFileReviewer = "document-file-assign-reviewer"
)

func fileEditorialWriteETag(version, principal, role string, e coreapi.FileEditorial) string {
	stable := e
	stable.AssignedReviewerDisplayName = nullable.NewNullNullable[string]()
	decisions := make([]coreapi.EditorialDecision, len(e.Decisions))
	copy(decisions, e.Decisions)
	for i := range decisions {
		decisions[i].ActorDisplayName = nil
	}
	stable.Decisions = decisions
	return strconv.Quote(etagFromJSON(version+"|"+principal+"|"+role+"|file|", stable))
}

func fileEditorialRepresentationTx(
	ctx context.Context,
	tx pgx.Tx,
	docID, organizationID, principal, role string,
	lock bool,
) (coreapi.FileEditorial, string, error) {
	var e coreapi.FileEditorial
	var currentVersion int
	var state, editorialVersion string
	var reviewVer, approvedVer *int
	var assignedID, assignedDisplay *string
	var assignedAt *time.Time
	lockClause := ""
	if lock {
		lockClause = " FOR UPDATE OF fs"
	}
	err := tx.QueryRow(ctx, `SELECT fs.current_version, fs.editorial_state::text, fs.review_version,
  fs.approved_version, fs.editorial_version, fs.assigned_reviewer_user_id, fs.assigned_at,
  (SELECT NULLIF(btrim(u.display_name),'')
     FROM organization_memberships om
     JOIN users u ON u.id=om.user_id
    WHERE om.organization_id=$2 AND om.user_id=fs.assigned_reviewer_user_id)
FROM document_file_states fs
WHERE fs.document_id=$1`+lockClause, docID, organizationID).Scan(
		&currentVersion, &state, &reviewVer, &approvedVer, &editorialVersion,
		&assignedID, &assignedAt, &assignedDisplay,
	)
	if err != nil {
		return e, "", err
	}
	e = coreapi.FileEditorial{
		DocumentId:                  docID,
		CurrentVersion:              currentVersion,
		EditorialState:              coreapi.EditorialState(state),
		ReviewVersion:               revisionNullable(reviewVer),
		ApprovedVersion:             revisionNullable(approvedVer),
		AssignedReviewerUserId:      nullable.NewNullNullable[coreapi.NullableId](),
		AssignedReviewerDisplayName: nullable.NewNullNullable[string](),
		AssignedAt:                  nullable.NewNullNullable[time.Time](),
		Decisions:                   []coreapi.EditorialDecision{},
	}
	if assignedID != nil {
		e.AssignedReviewerUserId = nullable.NewNullableWithValue(coreapi.NullableId(*assignedID))
		if assignedDisplay != nil {
			e.AssignedReviewerDisplayName = nullable.NewNullableWithValue(*assignedDisplay)
		} else {
			e.AssignedReviewerDisplayName = nullable.NewNullableWithValue("已移除成员")
		}
	}
	if assignedAt != nil {
		e.AssignedAt = nullable.NewNullableWithValue(assignedAt.UTC())
	}

	rows, err := tx.Query(ctx, `SELECT d.sequence_no, d.action, d.version, d.actor_id,
  COALESCE((SELECT NULLIF(btrim(u.display_name),'')
              FROM organization_memberships om
              JOIN users u ON u.id=om.user_id
             WHERE om.organization_id=$2 AND om.user_id=d.actor_id), '已移除成员'),
  d.reason, d.created_at, d.reviewer_user_id
FROM document_file_editorial_decisions d
WHERE d.document_id=$1
ORDER BY d.sequence_no ASC`, docID, organizationID)
	if err != nil {
		return e, "", err
	}
	defer rows.Close()
	for rows.Next() {
		var d coreapi.EditorialDecision
		var version *int
		var actorDisplayName string
		var reason, reviewerID *string
		if err = rows.Scan(&d.Sequence, &d.Action, &version, &d.ActorId, &actorDisplayName, &reason, &d.CreatedAt, &reviewerID); err != nil {
			return e, "", err
		}
		d.ActorDisplayName = nullable.NewNullableWithValue(actorDisplayName)
		d.Revision = revisionNullable(version)
		d.Reason = nullable.NewNullNullable[string]()
		if reason != nil {
			d.Reason = nullable.NewNullableWithValue(*reason)
		}
		d.ReviewerUserId = nullable.NewNullNullable[coreapi.NullableId]()
		if reviewerID != nil {
			d.ReviewerUserId = nullable.NewNullableWithValue(coreapi.NullableId(*reviewerID))
		}
		d.CreatedAt = d.CreatedAt.UTC()
		e.Decisions = append(e.Decisions, d)
	}
	if err = rows.Err(); err != nil {
		return e, "", err
	}
	return e, fileEditorialWriteETag(editorialVersion, principal, role, e), nil
}

func (s *projectSession) getDocumentFileEditorial(docID string) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessRead,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if r.documentKind != "file" || !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	e, tag, err := fileEditorialRepresentationTx(s.ctx, s.tx, docID, scope.Project.OrganizationId, s.principal, r.role(), false)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: e, etag: tag}, nil
}

func (s *projectSession) actOnDocumentFileEditorial(docID string) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessWrite,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := scope.OpenDocument(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if r.documentKind != "file" || !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	action := field(s.wire.body, "action")
	requiredPerm := "submit_review"
	switch action {
	case "approve", "return":
		requiredPerm = "approve"
	case "archive":
		requiredPerm = "edit"
	}
	if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction(requiredPerm)) {
		return problem("FORBIDDEN"), nil
	}
	e, tag, err := fileEditorialRepresentationTx(s.ctx, s.tx, docID, scope.Project.OrganizationId, s.principal, r.role(), true)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if r.projectArchived || r.spaceArchived || e.EditorialState == coreapi.EditorialStateArchived {
		return problem("ARCHIVED"), nil
	}
	if reject = s.checkIfMatchETag(tag); reject != nil {
		return reject, nil
	}
	for k := range s.wire.body {
		if !slices.Contains([]string{"action", "version", "expectedApprovedVersion", "reason", "reviewerUserId"}, k) {
			return invalid("/" + k), nil
		}
	}
	if !slices.Contains([]string{"submit", "approve", "return", "archive"}, action) {
		return invalid("/action"), nil
	}
	target, ok := revisionInput(s.wire.body, "version")
	if !ok || (action == "archive") != target.IsNull() {
		return invalid("/version"), nil
	}
	expected, ok := revisionInput(s.wire.body, "expectedApprovedVersion")
	if !ok {
		return invalid("/expectedApprovedVersion"), nil
	}
	var reason *string
	if raw, has := s.wire.body["reason"]; has {
		var text string
		if json.Unmarshal(raw, &text) != nil || strings.TrimSpace(text) == "" || utf8.RuneCountInString(text) > 4000 {
			return invalid("/reason"), nil
		}
		trimmed := strings.TrimSpace(text)
		reason = &trimmed
	}
	if action == "return" && reason == nil {
		return invalid("/reason"), nil
	}
	var reviewerID *string
	if raw, has := s.wire.body["reviewerUserId"]; has {
		if action != "submit" && string(raw) != "null" {
			return invalid("/reviewerUserId"), nil
		}
		if action == "submit" {
			parsed, bodyReject := parseNullableReviewerUserID(s.wire.body)
			if bodyReject != nil {
				return bodyReject, nil
			}
			reviewerID = parsed
		}
	}
	if !sameRevision(expected, e.ApprovedVersion) {
		return problem("EDITORIAL_CONFLICT"), nil
	}
	var targetVer *int
	if !target.IsNull() {
		n, _ := target.Get()
		targetVer = &n
		var exists bool
		if err = s.tx.QueryRow(s.ctx, `SELECT EXISTS(SELECT 1 FROM document_file_versions WHERE document_id=$1 AND version=$2)`, docID, n).Scan(&exists); err != nil {
			return nil, err
		}
		if !exists {
			return problem("NOT_FOUND"), nil
		}
	}
	if action == "submit" && reviewerID != nil {
		eligible, eligErr := s.reviewerEligibleForDocument(r, *reviewerID)
		if eligErr != nil {
			return nil, eligErr
		}
		if !eligible {
			return invalid("/reviewerUserId"), nil
		}
	}
	nextState := string(e.EditorialState)
	var nextReview, nextApproved *int
	if !e.ApprovedVersion.IsNull() {
		n, _ := e.ApprovedVersion.Get()
		nextApproved = &n
	}
	var assignedReviewer *string
	switch action {
	case "submit":
		if nextState != "draft" && nextState != "approved" {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		nextState = "in_review"
		nextReview = targetVer
		assignedReviewer = reviewerID
	case "approve":
		if nextState != "in_review" || !sameRevision(target, e.ReviewVersion) {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		nextState = "approved"
		nextApproved = targetVer
	case "return":
		if nextState != "in_review" || !sameRevision(target, e.ReviewVersion) {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		nextState = "draft"
	case "archive":
		nextState = "archived"
	}
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','update',true)`); err != nil {
		return nil, err
	}
	var decisionReviewer *string
	if action == "submit" {
		decisionReviewer = reviewerID
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_file_editorial_decisions(id,document_id,sequence_no,action,version,actor_id,reviewer_user_id,reason)
VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, newEntityID("fed"), docID, len(e.Decisions)+1, action, targetVer, s.principal, decisionReviewer, reason); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_file_states
SET editorial_state=$2, review_version=$3, approved_version=$4,
    assigned_reviewer_user_id=$5,
    assigned_at=CASE WHEN $5::public.core_id IS NULL THEN NULL ELSE clock_timestamp() END
WHERE document_id=$1`, docID, nextState, nextReview, nextApproved, assignedReviewer); err != nil {
		return nil, err
	}
	// Touch documents.updated_at (without changing metadata_version) so the
	// existing z_core_change trigger emits an admitted admin search event.
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET updated_at = clock_timestamp() WHERE id=$1`, docID); err != nil {
		return nil, err
	}
	updated, newTag, err := fileEditorialRepresentationTx(s.ctx, s.tx, docID, scope.Project.OrganizationId, s.principal, r.role(), false)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: updated, etag: newTag}, nil
}

func (s *projectSession) assignDocumentFileReviewer(docID string) (*projectResponse, error) {
	scope, reject, err := s.openProjectThroughScoped(
		`SELECT p.organization_id,p.id AS project_id FROM projects p JOIN documents d ON d.project_id=p.id WHERE d.id=$1`,
		docID, "", "", AccessWrite,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	r, reject, err := scope.OpenDocument(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if r.documentKind != "file" || !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("read")) {
		return problem("NOT_FOUND"), nil
	}
	if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction("submit_review")) {
		return problem("FORBIDDEN"), nil
	}
	e, tag, err := fileEditorialRepresentationTx(s.ctx, s.tx, docID, scope.Project.OrganizationId, s.principal, r.role(), true)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if r.projectArchived || r.spaceArchived || e.EditorialState == coreapi.EditorialStateArchived {
		return problem("ARCHIVED"), nil
	}
	if reject = s.checkIfMatchETag(tag); reject != nil {
		return reject, nil
	}
	for k := range s.wire.body {
		if k != "reviewerUserId" {
			return invalid("/" + k), nil
		}
	}
	target, bodyReject := parseNullableReviewerUserID(s.wire.body)
	if bodyReject != nil {
		return bodyReject, nil
	}
	if e.EditorialState != coreapi.EditorialStateInReview {
		return problem("EDITORIAL_CONFLICT"), nil
	}
	current := ""
	if !e.AssignedReviewerUserId.IsNull() && e.AssignedReviewerUserId.IsSpecified() {
		id, _ := e.AssignedReviewerUserId.Get()
		current = string(id)
	}
	targetValue := ""
	if target != nil {
		targetValue = *target
	}
	if current == targetValue {
		return &projectResponse{status: http.StatusOK, body: e, etag: tag}, nil
	}
	if target != nil {
		eligible, eligErr := s.reviewerEligibleForDocument(r, *target)
		if eligErr != nil {
			return nil, eligErr
		}
		if !eligible {
			return invalid("/reviewerUserId"), nil
		}
	}
	var reviewVer *int
	if !e.ReviewVersion.IsNull() && e.ReviewVersion.IsSpecified() {
		n, _ := e.ReviewVersion.Get()
		reviewVer = &n
	} else {
		return problem("EDITORIAL_CONFLICT"), nil
	}
	if _, err = s.tx.Exec(s.ctx, `SELECT set_config('docfabric.operation','update',true)`); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_file_editorial_decisions(id,document_id,sequence_no,action,version,actor_id,reviewer_user_id,reason)
VALUES($1,$2,$3,'assign_reviewer',$4,$5,$6,NULL)`, newEntityID("fed"), docID, len(e.Decisions)+1, reviewVer, s.principal, target); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_file_states
SET assigned_reviewer_user_id=$2,
    assigned_at=CASE WHEN $2::public.core_id IS NULL THEN NULL ELSE clock_timestamp() END
WHERE document_id=$1`, docID, target); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE documents SET updated_at = clock_timestamp() WHERE id=$1`, docID); err != nil {
		return nil, err
	}
	updated, newTag, err := fileEditorialRepresentationTx(s.ctx, s.tx, docID, scope.Project.OrganizationId, s.principal, r.role(), false)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: updated, etag: newTag}, nil
}

func (a *API) GetDocumentFileEditorial(ctx context.Context, request coreapi.GetDocumentFileEditorialRequestObject) (coreapi.GetDocumentFileEditorialResponseObject, error) {
	return a.projectOperation(ctx, opGetDocumentFileEditorial, request.DocumentId, nil)
}

func (a *API) ActOnDocumentFileEditorial(ctx context.Context, request coreapi.ActOnDocumentFileEditorialRequestObject) (coreapi.ActOnDocumentFileEditorialResponseObject, error) {
	return a.projectOperation(ctx, opActOnDocumentFileEditorial, request.DocumentId, nil)
}

func (a *API) AssignDocumentFileReviewer(ctx context.Context, request coreapi.AssignDocumentFileReviewerRequestObject) (coreapi.AssignDocumentFileReviewerResponseObject, error) {
	return a.projectOperation(ctx, opAssignDocumentFileReviewer, request.DocumentId, nil)
}

func (p *projectResponse) VisitGetDocumentFileEditorialResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitActOnDocumentFileEditorialResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitAssignDocumentFileReviewerResponse(w http.ResponseWriter) error {
	return p.write(w)
}
