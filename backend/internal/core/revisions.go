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

func revisionNullable(p *int) nullable.Nullable[coreapi.NullableRevisionNumber] {
	if p == nil {
		return nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	}
	return nullable.NewNullableWithValue(*p)
}

func sameRevision(a, b nullable.Nullable[coreapi.NullableRevisionNumber]) bool {
	if a.IsNull() || b.IsNull() {
		return a.IsNull() == b.IsNull()
	}
	av, _ := a.Get()
	bv, _ := b.Get()
	return av == bv
}

func revisionInput(body map[string]json.RawMessage, name string) (nullable.Nullable[coreapi.NullableRevisionNumber], bool) {
	raw, ok := body[name]
	if !ok {
		return nil, false
	}
	if string(raw) == "null" {
		return revisionNullable(nil), true
	}
	var n int64
	if json.Unmarshal(raw, &n) != nil || n < 1 || n > 9007199254740991 {
		return nil, false
	}
	v := int(n)
	return revisionNullable(&v), true
}

func (s *projectSession) revisionOperation(id string, q url.Values, op string) (*projectResponse, error) {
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
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	write := op == "revision-create" || op == "editorial-action"
	r, reject, err := s.loadDocument(id, write)
	if reject != nil || err != nil {
		return reject, err
	}
	if r.documentKind != "kdoc" {
		return problem("NOT_FOUND"), nil
	}
	action := "read"
	if op == "revision-create" {
		action = "submit_review"
	}
	if op == "editorial-action" {
		action = "submit_review"
		switch field(s.wire.body, "action") {
		case "approve", "return":
			action = "approve"
		case "archive":
			action = "edit"
		}
	}
	if !slices.Contains(actionsFor(r.role()), coreapi.PermissionAction(action)) {
		return problem("FORBIDDEN"), nil
	}
	if write && (r.projectArchived || r.spaceArchived) {
		return problem("ARCHIVED"), nil
	}
	locale := q.Get("locale")
	if !localePattern.MatchString(locale) {
		return invalid("/locale"), nil
	}
	editorial, tag, err := s.editorialRepresentation(id, locale, r.role())
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if write && editorial.EditorialState == "archived" {
		return problem("ARCHIVED"), nil
	}
	switch op {
	case "revision-list":
		return s.listRevisions(id, locale, p.OrganizationId, q)
	case "editorial-get":
		return &projectResponse{status: 200, body: editorial, etag: tag}, nil
	case "editorial-action":
		return s.editorialAction(editorial, tag, r.role())
	default:
		return s.createRevision(id, locale, r.role())
	}
}

func editorialWriteETag(version, principal, role string, e coreapi.Editorial) string {
	stable := e
	stable.AssignedReviewerDisplayName = nil
	stable.UnresolvedAnnotationCount = nil
	stable.UnresolvedAnnotationPolicy = nil
	decisions := make([]coreapi.EditorialDecision, len(e.Decisions))
	copy(decisions, e.Decisions)
	for i := range decisions {
		decisions[i].ActorDisplayName = nil
	}
	stable.Decisions = decisions
	return strconv.Quote(etagFromJSON(version+"|"+principal+"|"+role+"|", stable))
}

func editorialRepresentationWithTx(ctx context.Context, tx pgx.Tx, id, locale, principal, role string) (coreapi.Editorial, string, error) {
	var e coreapi.Editorial
	var approved, review *int
	var version string
	var assignedID *string
	var assignedAt *time.Time
	var policy string
	var assignedDisplay *string
	var unresolved int
	err := tx.QueryRow(ctx, `SELECT v.editorial_state,v.approved_revision,v.review_revision,v.editorial_version,
 v.assigned_reviewer_user_id,v.assigned_at,
 COALESCE((SELECT s.unresolved_annotation_policy FROM project_editorial_settings s WHERE s.project_id=d.project_id),'warn'),
 (SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN users u ON u.id=om.user_id
  WHERE om.organization_id=p.organization_id AND om.user_id=v.assigned_reviewer_user_id),
 (SELECT count(*)::int FROM document_annotation_threads t
  WHERE t.document_id=v.document_id AND t.locale=v.locale AND t.status='open' AND t.deleted_at IS NULL)
 FROM document_variants v
 JOIN documents d ON d.id=v.document_id
 JOIN projects p ON p.id=d.project_id
 WHERE v.document_id=$1 AND v.locale=$2 AND v.deleted_at IS NULL
 FOR UPDATE OF v`, id, locale).Scan(
		&e.EditorialState, &approved, &review, &version,
		&assignedID, &assignedAt, &policy, &assignedDisplay, &unresolved,
	)
	if err != nil {
		return e, "", err
	}
	e.DocumentId, e.Locale = id, locale
	e.ApprovedRevision, e.ReviewRevision = revisionNullable(approved), revisionNullable(review)
	e.AssignedReviewerUserId = nullable.NewNullNullable[coreapi.NullableId]()
	if assignedID != nil {
		e.AssignedReviewerUserId = nullable.NewNullableWithValue(coreapi.NullableId(*assignedID))
	}
	e.AssignedReviewerDisplayName = nullable.NewNullNullable[string]()
	if assignedID != nil {
		if assignedDisplay != nil {
			e.AssignedReviewerDisplayName = nullable.NewNullableWithValue(*assignedDisplay)
		} else {
			e.AssignedReviewerDisplayName = nullable.NewNullableWithValue("已移除成员")
		}
	}
	e.AssignedAt = nullable.NewNullNullable[time.Time]()
	if assignedAt != nil {
		e.AssignedAt = nullable.NewNullableWithValue(assignedAt.UTC())
	}
	e.UnresolvedAnnotationCount = &unresolved
	policyValue := coreapi.UnresolvedAnnotationPolicy(policy)
	e.UnresolvedAnnotationPolicy = &policyValue
	e.Decisions = []coreapi.EditorialDecision{}
	rows, err := tx.Query(ctx, `SELECT d.sequence_no,d.action,d.revision_no,d.actor_id,
 COALESCE((SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN projects pr ON pr.id=doc.project_id JOIN users u ON u.id=om.user_id WHERE om.organization_id=pr.organization_id AND om.user_id=d.actor_id), '已移除成员'),
 d.reason,d.created_at,d.reviewer_user_id
 FROM document_editorial_decisions d JOIN documents doc ON doc.id=d.document_id
 WHERE d.document_id=$1 AND d.locale=$2 ORDER BY d.sequence_no`, id, locale)
	if err != nil {
		return e, "", err
	}
	defer rows.Close()
	for rows.Next() {
		var d coreapi.EditorialDecision
		var revision *int
		var actorDisplayName string
		var reason *string
		var reviewerID *string
		if err = rows.Scan(&d.Sequence, &d.Action, &revision, &d.ActorId, &actorDisplayName, &reason, &d.CreatedAt, &reviewerID); err != nil {
			return e, "", err
		}
		d.ActorDisplayName = nullable.NewNullableWithValue(actorDisplayName)
		d.Revision = revisionNullable(revision)
		d.Reason = nullable.NewNullNullable[string]()
		if reason != nil {
			d.Reason = nullable.NewNullableWithValue(*reason)
		}
		d.ReviewerUserId = nullable.NewNullNullable[coreapi.NullableId]()
		if reviewerID != nil {
			d.ReviewerUserId = nullable.NewNullableWithValue(coreapi.NullableId(*reviewerID))
		}
		e.Decisions = append(e.Decisions, d)
	}
	if err = rows.Err(); err != nil {
		return e, "", err
	}
	return e, editorialWriteETag(version, principal, role, e), nil
}

func (s *projectSession) editorialRepresentation(id, locale, role string) (coreapi.Editorial, string, error) {
	return editorialRepresentationWithTx(s.ctx, s.tx, id, locale, s.principal, role)
}

// reviewerRoleRankExprSQL computes the ADR-010/ADR-039 effective Document role
// rank for the active Organization member bound to alias u over aliases
// d (documents), s (spaces) and pr (core_project_role lateral).
const reviewerRoleRankExprSQL = `GREATEST(
  CASE WHEN pr.project_role IS NOT NULL AND (pr.project_role='administrator' OR (s.permission_mode='inherit' AND d.permission_mode<>'custom'))
       THEN core_role_rank(pr.project_role) ELSE 0 END,
  CASE WHEN d.permission_mode<>'custom' THEN COALESCE((
    SELECT max(core_role_rank(gr.role_name)) FROM (
      SELECT g.role::text AS role_name FROM space_role_grants g WHERE g.space_id=d.space_id AND g.user_id=u.id
      UNION ALL
      SELECT tg.role::text FROM space_team_role_grants tg JOIN team_memberships tm ON tm.team_id=tg.team_id
       WHERE tg.space_id=d.space_id AND tm.user_id=u.id
    ) gr),0) ELSE 0 END,
  COALESCE((SELECT core_role_rank(dg.role::text) FROM document_role_grants dg
    WHERE dg.document_id=d.id AND dg.user_id=u.id),0)
)`

func reviewerEligibleTx(ctx context.Context, tx pgx.Tx, doc documentRow, userID string) (bool, error) {
	var eligible bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(
 SELECT 1 FROM organization_memberships om
 JOIN users u ON u.id=om.user_id AND u.status='active'
 JOIN documents d ON d.id=$2 AND d.deleted_at IS NULL
 JOIN spaces s ON s.id=d.space_id
 JOIN LATERAL (SELECT core_project_role(d.project_id,om.user_id) AS project_role) pr ON TRUE
 WHERE om.organization_id=$3 AND om.user_id=$1
   AND pr.project_role IS NOT NULL
   AND `+reviewerRoleRankExprSQL+` >= 3
)`, userID, doc.id, doc.organization).Scan(&eligible)
	return eligible, err
}

func (s *projectSession) reviewerEligibleForDocument(doc documentRow, userID string) (bool, error) {
	return reviewerEligibleTx(s.ctx, s.tx, doc, userID)
}

func parseNullableReviewerUserID(body map[string]json.RawMessage) (*string, *projectResponse) {
	raw, ok := body["reviewerUserId"]
	if !ok {
		return nil, invalid("/reviewerUserId")
	}
	if string(raw) == "null" {
		return nil, nil
	}
	var id string
	if json.Unmarshal(raw, &id) != nil || !idPattern.MatchString(id) {
		return nil, invalid("/reviewerUserId")
	}
	return &id, nil
}

const opEditorialReviewerCandidates = "editorial-reviewer-candidates"
const opAssignEditorialReviewer = "document-assign-reviewer"

func (s *projectSession) listEditorialReviewerCandidates(docID string, q url.Values) (*projectResponse, error) {
	if !idPattern.MatchString(docID) {
		return problem("MALFORMED_REQUEST"), nil
	}
	scope, reject, err := s.openProjectThrough(
		`SELECT p.organization_id,d.project_id FROM documents d JOIN projects p ON p.id=d.project_id WHERE d.id=$1 AND d.deleted_at IS NULL`,
		docID, "", AccessRead,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	p := scope.Project
	doc, reject, err := scope.OpenDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	actions := actionsFor(doc.role())
	if !slices.Contains(actions, coreapi.PermissionAction("submit_review")) && !slices.Contains(actions, coreapi.PermissionAction("approve")) {
		return problem("FORBIDDEN"), nil
	}
	searchQ := ""
	if q.Has("q") {
		searchQ = q.Get("q")
		runes := utf8.RuneCountInString(searchQ)
		if runes < 1 || runes > 100 || !utf8.ValidString(searchQ) || strings.ContainsRune(searchQ, 0) {
			return problem("MALFORMED_REQUEST"), nil
		}
	}
	limit := 10
	if q.Has("limit") {
		parsed, parseErr := strconv.Atoi(q.Get("limit"))
		if parseErr != nil || parsed < 1 || parsed > 50 {
			return problem("MALFORMED_REQUEST"), nil
		}
		limit = parsed
	}
	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("editorial-reviewer-candidates", docID, strconv.FormatBool(q.Has("q")), searchQ, strconv.Itoa(limit))
	hasCursor := false
	cursorName, cursorID := "", ""
	if q.Has("cursor") {
		keys, cursorReject := s.decodeKeysetCursor(q.Get("cursor"), opEditorialReviewerCandidates, docID, generation, limit, filterDigest, 2)
		if cursorReject != nil {
			return cursorReject, nil
		}
		hasCursor = true
		cursorName, cursorID = keys[0], keys[1]
	}
	likePattern := ""
	if searchQ != "" {
		likePattern = escapeLikePattern(searchQ)
	}
	rows, err := s.tx.Query(s.ctx, `SELECT u.id,u.display_name,u.username
 FROM organization_memberships om
 JOIN users u ON u.id=om.user_id AND u.status='active'
 JOIN documents d ON d.id=$8 AND d.deleted_at IS NULL
 JOIN spaces s ON s.id=d.space_id
 JOIN LATERAL (SELECT core_project_role(d.project_id,om.user_id) AS project_role) pr ON TRUE
 WHERE om.organization_id=$1
   AND ($2='' OR u.display_name ILIKE $3 ESCAPE '\' OR COALESCE(u.username,'') ILIKE $3 ESCAPE '\')
   AND pr.project_role IS NOT NULL
   AND `+reviewerRoleRankExprSQL+` >= 3
   AND (NOT $4::boolean OR u.display_name COLLATE "C" > $5 COLLATE "C"
        OR (u.display_name COLLATE "C" = $5 COLLATE "C" AND u.id COLLATE "C" > $6 COLLATE "C"))
 ORDER BY u.display_name COLLATE "C" ASC, u.id COLLATE "C" ASC
 LIMIT $7`, p.OrganizationId, searchQ, likePattern, hasCursor, cursorName, cursorID, limit+1, doc.id)
	if err != nil {
		return nil, err
	}
	items := make([]coreapi.EditorialReviewerCandidate, 0, limit)
	for rows.Next() {
		var id, displayName string
		var username *string
		if err = rows.Scan(&id, &displayName, &username); err != nil {
			rows.Close()
			return nil, err
		}
		name := nullable.NewNullNullable[coreapi.Username]()
		if username != nil && *username != "" {
			name = nullable.NewNullableWithValue(coreapi.Username(*username))
		}
		items = append(items, coreapi.EditorialReviewerCandidate{
			UserId:      coreapi.Id(id),
			DisplayName: coreapi.Name(displayName),
			Username:    name,
		})
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	list := coreapi.EditorialReviewerCandidateList{Items: items, NextCursor: nullable.NewNullNullable[coreapi.CursorToken]()}
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		token := s.encodeKeysetCursor(opEditorialReviewerCandidates, docID, generation, limit, filterDigest, string(last.DisplayName), string(last.UserId))
		list.NextCursor = nullable.NewNullableWithValue(coreapi.CursorToken(token))
	}
	return &projectResponse{status: http.StatusOK, body: list}, nil
}

func (s *projectSession) assignEditorialReviewer(docID string, q url.Values) (*projectResponse, error) {
	if !idPattern.MatchString(docID) {
		return invalid("/documentId"), nil
	}
	rawLocale := q.Get("locale")
	if !localePattern.MatchString(rawLocale) {
		return invalid("/locale"), nil
	}
	locale := normalizeLocale(rawLocale)
	scope, reject, err := s.openProjectThrough(
		`SELECT p.organization_id,d.project_id FROM documents d JOIN projects p ON p.id=d.project_id WHERE d.id=$1 AND d.deleted_at IS NULL`,
		docID, "", AccessWrite,
	)
	if reject != nil || err != nil {
		return reject, err
	}
	p := scope.Project
	doc, reject, err := scope.OpenDocument(docID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("submit_review")) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived {
		return problem("ARCHIVED"), nil
	}
	var canonicalLocale string
	err = s.tx.QueryRow(s.ctx, `SELECT locale FROM document_variants
 WHERE document_id=$1 AND deleted_at IS NULL AND lower(locale)=lower($2)
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC LIMIT 1`, docID, locale).Scan(&canonicalLocale)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	locale = canonicalLocale
	e, tag, err := s.editorialRepresentation(docID, locale, doc.role())
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if e.EditorialState == "archived" {
		return problem("ARCHIVED"), nil
	}
	headers := s.wire.request.Header.Values("If-Match")
	if len(headers) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(headers) != 1 || !etagPattern.MatchString(headers[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	for k := range s.wire.body {
		if k != "reviewerUserId" {
			return invalid(""), nil
		}
	}
	target, bodyReject := parseNullableReviewerUserID(s.wire.body)
	if bodyReject != nil {
		return bodyReject, nil
	}
	replay, key, fingerprint, err := s.revisionReplay(docID, locale, "assign-reviewer")
	if replay != nil || err != nil {
		return replay, err
	}
	if headers[0] != tag {
		return problem("RESOURCE_CONFLICT"), nil
	}
	if e.EditorialState != "in_review" {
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
		return s.rememberRevisionResponse(docID, locale, "assign-reviewer", key, fingerprint, &projectResponse{status: http.StatusOK, body: e, etag: tag})
	}
	if target != nil {
		eligible, err := s.reviewerEligibleForDocument(doc, *target)
		if err != nil {
			return nil, err
		}
		if !eligible {
			return invalid("/reviewerUserId"), nil
		}
	}
	var revision *int
	if !e.ReviewRevision.IsNull() && e.ReviewRevision.IsSpecified() {
		n, _ := e.ReviewRevision.Get()
		rev := int(n)
		revision = &rev
	} else {
		return problem("EDITORIAL_CONFLICT"), nil
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reviewer_user_id,reason)
 VALUES($1,$2,$3,$4,'assign_reviewer',$5,$6,$7,NULL)`,
		newEntityID("ed"), docID, locale, len(e.Decisions)+1, revision, s.principal, target); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_variants
 SET assigned_reviewer_user_id=$3,
     assigned_at=CASE WHEN $3::public.core_id IS NULL THEN NULL ELSE clock_timestamp() END
 WHERE document_id=$1 AND locale=$2`, docID, locale, target); err != nil {
		return nil, err
	}
	updated, newTag, err := s.editorialRepresentation(docID, locale, doc.role())
	if err != nil {
		return nil, err
	}
	return s.rememberRevisionResponse(docID, locale, "assign-reviewer", key, fingerprint, &projectResponse{status: http.StatusOK, body: updated, etag: newTag})
}

func (a *API) ListEditorialReviewerCandidates(ctx context.Context, r coreapi.ListEditorialReviewerCandidatesRequestObject) (coreapi.ListEditorialReviewerCandidatesResponseObject, error) {
	return a.projectOperation(ctx, opEditorialReviewerCandidates, r.DocumentId, r)
}

func (a *API) AssignEditorialReviewer(ctx context.Context, r coreapi.AssignEditorialReviewerRequestObject) (coreapi.AssignEditorialReviewerResponseObject, error) {
	return a.projectOperation(ctx, opAssignEditorialReviewer, r.DocumentId, r)
}

func (p *projectResponse) VisitListEditorialReviewerCandidatesResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (p *projectResponse) VisitAssignEditorialReviewerResponse(w http.ResponseWriter) error {
	return p.write(w)
}

// Called only after current authorization and archive checks. Protocol rows and
// the business effect share the owning transaction; no failed request consumes a key.
func (s *projectSession) revisionReplay(id, locale, op string) (*projectResponse, string, string, error) {
	keys := s.wire.request.Header.Values("Idempotency-Key")
	if len(keys) != 1 || !keyPattern.MatchString(keys[0]) {
		return problem("MALFORMED_REQUEST"), "", "", nil
	}
	key := keys[0]
	var locked bool
	err := s.tx.QueryRow(s.ctx, "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))", s.principal+"|"+id+"|"+locale+"|"+op+"|"+key).Scan(&locked)
	if err != nil {
		return nil, "", "", err
	}
	if !locked {
		return problem("IDEMPOTENCY_IN_PROGRESS"), "", "", nil
	}
	canonical, err := canonicalJSONBytes(s.wire.body)
	if err != nil {
		return nil, "", "", err
	}
	basis := ""
	if op == "editorial-action" || op == "assign-reviewer" {
		basis = s.wire.request.Header.Get("If-Match")
	}
	fingerprint := digest(string(canonical) + "|" + basis)
	var stored, tag string
	var body []byte
	err = s.tx.QueryRow(s.ctx, `SELECT fingerprint,response_body,response_etag FROM revision_action_requests
 WHERE principal_id=$1 AND document_id=$2 AND locale=$3 AND operation=$4 AND request_key=$5
 AND completed_at>clock_timestamp()-interval '24 hours'`, s.principal, id, locale, op, key).Scan(&stored, &body, &tag)
	if err == nil {
		if stored != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), "", "", nil
		}
		var result any
		if err = json.Unmarshal(body, &result); err != nil {
			return nil, "", "", err
		}
		status := 200
		if op == "revision-create" {
			status = 201
		}
		return &projectResponse{status: status, body: result, etag: tag}, "", "", nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, "", "", err
	}
	_, err = s.tx.Exec(s.ctx, `DELETE FROM revision_action_requests WHERE principal_id=$1 AND document_id=$2 AND locale=$3 AND operation=$4 AND request_key=$5`, s.principal, id, locale, op, key)
	return nil, key, fingerprint, err
}

func (s *projectSession) rememberRevisionResponse(id, locale, op, key, fingerprint string, r *projectResponse) (*projectResponse, error) {
	b, err := json.Marshal(r.body)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO revision_action_requests(principal_id,document_id,locale,operation,request_key,fingerprint,response_body,response_etag)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, s.principal, id, locale, op, key, fingerprint, b, r.etag)
	return r, err
}

func (s *projectSession) createRevision(id, locale, role string) (*projectResponse, error) {
	if len(s.wire.body) != 2 {
		return invalid(""), nil
	}
	expected, ok := revisionInput(s.wire.body, "expectedApprovedRevision")
	if !ok {
		return invalid("/expectedApprovedRevision"), nil
	}
	token := field(s.wire.body, "expectedWorkingCopyVersion")
	if len(token) < 1 || len(token) > 128 || !etagPattern.MatchString(strconv.Quote(token)) {
		return invalid("/expectedWorkingCopyVersion"), nil
	}
	replay, key, fingerprint, err := s.revisionReplay(id, locale, "revision-create")
	if replay != nil || err != nil {
		return replay, err
	}
	w, err := s.draftRepresentation(id, locale, role)
	if err != nil {
		return nil, err
	}
	comparable := sameRevision(expected, w.ApprovedRevision)
	if token != w.WorkingCopyVersion || !comparable {
		return s.draftConflict(w, expected, comparable, 409)
	}
	if reject, err := s.validateConsumerSnippetRefs(id, locale, w.Body); reject != nil || err != nil {
		return reject, err
	}
	var n int
	err = s.tx.QueryRow(s.ctx, "SELECT coalesce(max(revision_no),0)+1 FROM document_revisions WHERE document_id=$1 AND locale=$2", id, locale).Scan(&n)
	if err != nil {
		return nil, err
	}
	body, err := json.Marshal(w.Body)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,$2,$3,$4,$5,$6,$7)`, id, locale, n, token, w.Title, w.Audience, body)
	if err != nil {
		return nil, err
	}
	revision := coreapi.Revision{DocumentId: id, Locale: locale, Revision: n, SourceWorkingCopyVersion: token, Title: w.Title, Audience: w.Audience, Body: w.Body}
	return s.rememberRevisionResponse(id, locale, "revision-create", key, fingerprint, &projectResponse{status: 201, body: revision})
}

func editorialUnresolvedBlockResponse(count int) *projectResponse {
	resp := problem("UNRESOLVED_ANNOTATIONS_BLOCK_APPROVAL")
	resp.body.(map[string]any)["unresolvedCount"] = count
	return resp
}

func (s *projectSession) editorialAction(e coreapi.Editorial, tag, role string) (*projectResponse, error) {
	headers := s.wire.request.Header.Values("If-Match")
	if len(headers) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(headers) != 1 || !etagPattern.MatchString(headers[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	for k := range s.wire.body {
		if !slices.Contains([]string{"action", "revision", "expectedApprovedRevision", "reason", "reviewerUserId"}, k) {
			return invalid(""), nil
		}
	}
	action := field(s.wire.body, "action")
	if !slices.Contains([]string{"submit", "approve", "return", "archive"}, action) {
		return invalid("/action"), nil
	}
	target, ok := revisionInput(s.wire.body, "revision")
	if !ok || (action == "archive") != target.IsNull() {
		return invalid("/revision"), nil
	}
	expected, ok := revisionInput(s.wire.body, "expectedApprovedRevision")
	if !ok {
		return invalid("/expectedApprovedRevision"), nil
	}
	var reason *string
	if raw, has := s.wire.body["reason"]; has {
		var text string
		if json.Unmarshal(raw, &text) != nil || strings.TrimSpace(text) == "" || utf8.RuneCountInString(text) > 4000 {
			return invalid("/reason"), nil
		}
		reason = &text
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
	replay, key, fingerprint, err := s.revisionReplay(e.DocumentId, e.Locale, "editorial-action")
	if replay != nil || err != nil {
		return replay, err
	}
	if headers[0] != tag {
		return problem("RESOURCE_CONFLICT"), nil
	}
	if !sameRevision(expected, e.ApprovedRevision) {
		return problem("EDITORIAL_CONFLICT"), nil
	}
	var revision *int
	if !target.IsNull() {
		n, _ := target.Get()
		revision = &n
		var exists bool
		err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3)", e.DocumentId, e.Locale, n).Scan(&exists)
		if err != nil {
			return nil, err
		}
		if !exists {
			return problem("NOT_FOUND"), nil
		}
	}
	if (action == "submit" || action == "approve") && revision != nil {
		var raw []byte
		if err := s.tx.QueryRow(s.ctx, "SELECT body FROM document_revisions WHERE document_id=$1 AND locale=$2 AND revision_no=$3", e.DocumentId, e.Locale, *revision).Scan(&raw); err != nil {
			return nil, err
		}
		var body any
		if err := json.Unmarshal(raw, &body); err != nil {
			return nil, err
		}
		if reject, err := s.validateConsumerSnippetRefs(e.DocumentId, e.Locale, body); reject != nil || err != nil {
			return reject, err
		}
	}
	if action == "submit" && reviewerID != nil {
		doc, docReject, docErr := s.loadDocument(e.DocumentId, false)
		if docReject != nil || docErr != nil {
			return docReject, docErr
		}
		eligible, err := s.reviewerEligibleForDocument(doc, *reviewerID)
		if err != nil {
			return nil, err
		}
		if !eligible {
			return invalid("/reviewerUserId"), nil
		}
	}
	state := string(e.EditorialState)
	var review, approved *int
	if !e.ApprovedRevision.IsNull() {
		n, _ := e.ApprovedRevision.Get()
		approved = &n
	}
	switch action {
	case "submit":
		if state != "draft" && state != "approved" {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		state = "in_review"
		review = revision
	case "approve", "return":
		if state != "in_review" || !sameRevision(target, e.ReviewRevision) {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		state = "draft"
		if action == "approve" {
			state = "approved"
			approved = revision
		}
	case "archive":
		state = "archived"
	}
	if action == "approve" {
		doc, docReject, docErr := s.loadDocument(e.DocumentId, false)
		if docReject != nil || docErr != nil {
			return docReject, docErr
		}
		policy, err := projectEditorialPolicyTx(s.ctx, s.tx, doc.project)
		if err != nil {
			return nil, err
		}
		if policy == coreapi.UnresolvedAnnotationPolicyBlock {
			count, err := unresolvedAnnotationCountTx(s.ctx, s.tx, e.DocumentId, e.Locale)
			if err != nil {
				return nil, err
			}
			if count > 0 {
				return editorialUnresolvedBlockResponse(count), nil
			}
		}
	}
	var decisionReviewer *string
	if action == "submit" {
		decisionReviewer = reviewerID
	}
	_, err = s.tx.Exec(s.ctx, `INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reviewer_user_id,reason)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, newEntityID("ed"), e.DocumentId, e.Locale, len(e.Decisions)+1, action, revision, s.principal, decisionReviewer, reason)
	if err != nil {
		return nil, err
	}
	var assignedReviewer *string
	if action == "submit" {
		assignedReviewer = reviewerID
	}
	_, err = s.tx.Exec(s.ctx, `UPDATE document_variants
 SET editorial_state=$3,review_revision=$4,approved_revision=$5,
     assigned_reviewer_user_id=$6,
     assigned_at=CASE WHEN $6::public.core_id IS NULL THEN NULL ELSE clock_timestamp() END
 WHERE document_id=$1 AND locale=$2`, e.DocumentId, e.Locale, state, review, approved, assignedReviewer)
	if err != nil {
		return nil, err
	}
	updated, newTag, err := s.editorialRepresentation(e.DocumentId, e.Locale, role)
	if err != nil {
		return nil, err
	}
	return s.rememberRevisionResponse(e.DocumentId, e.Locale, "editorial-action", key, fingerprint, &projectResponse{status: 200, body: updated, etag: newTag})
}

func (s *projectSession) listRevisions(id, locale, org string, q url.Values) (*projectResponse, error) {
	limit := 50
	var err error
	if values, ok := q["limit"]; ok {
		limit, err = strconv.Atoi(values[0])
		if err != nil || limit < 1 || limit > 100 {
			return invalid("/limit"), nil
		}
	}
	filter := ""
	if values, ok := q["revision"]; ok {
		n, e := strconv.ParseInt(values[0], 10, 64)
		if e != nil || n < 1 || n > 9007199254740991 {
			return invalid("/revision"), nil
		}
		filter = strconv.FormatInt(n, 10)
	}
	includeBody := true
	if values, ok := q["includeBody"]; ok {
		switch values[0] {
		case "true":
			includeBody = true
		case "false":
			includeBody = false
		default:
			return invalid("/includeBody"), nil
		}
	}
	generation, err := s.permissionGeneration(org)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("revision-list", id, locale, filter, strconv.FormatBool(q.Has("includeBody")), strconv.FormatBool(includeBody))
	afterRev := 0
	if cursors, ok := q["cursor"]; ok {
		keys, cursorReject := s.decodeKeysetCursor(cursors[0], "revision-list", id, generation, limit, filterDigest, 1)
		if cursorReject != nil {
			return cursorReject, nil
		}
		parsedRev, parseErr := strconv.Atoi(keys[0])
		if parseErr != nil || parsedRev < 1 {
			return problem("INVALID_CURSOR"), nil
		}
		afterRev = parsedRev
	}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM document_revisions WHERE document_id=$1 AND locale=$2 AND ($3='' OR revision_no::text=$3)`,
		id, locale, filter).Scan(&total); err != nil {
		return nil, err
	}
	rows, e := s.tx.Query(s.ctx, `SELECT revision_no,source_working_copy_version,title,audience,CASE WHEN $5 THEN body ELSE '{}'::jsonb END
 FROM document_revisions WHERE document_id=$1 AND locale=$2 AND ($3='' OR revision_no::text=$3) AND revision_no > $4
 ORDER BY revision_no LIMIT $6`, id, locale, filter, afterRev, includeBody, limit+1)
	if e != nil {
		return nil, e
	}
	items := []coreapi.RevisionListItem{}
	for rows.Next() {
		r := coreapi.Revision{DocumentId: id, Locale: locale}
		var body []byte
		if err = rows.Scan(&r.Revision, &r.SourceWorkingCopyVersion, &r.Title, &r.Audience, &body); err != nil {
			break
		}
		if includeBody {
			if err = json.Unmarshal(body, &r.Body); err != nil {
				break
			}
		}
		items = append(items, toRevisionListItem(r, includeBody))
	}
	if err == nil {
		err = rows.Err()
	}
	rows.Close()
	if err != nil {
		return nil, err
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	result := coreapi.RevisionList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("revision-list", id, generation, limit, filterDigest, strconv.Itoa(last.Revision)))
	}
	return &projectResponse{status: 200, body: result}, nil
}

func (p *projectResponse) VisitCreateRevisionResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitListRevisionsResponse(w http.ResponseWriter) error  { return p.write(w) }
func (p *projectResponse) VisitGetEditorialResponse(w http.ResponseWriter) error   { return p.write(w) }
func (p *projectResponse) VisitApplyEditorialActionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
