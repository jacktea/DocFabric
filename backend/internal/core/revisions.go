package core

import (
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
	err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1", id).Scan(&project)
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

func (s *projectSession) editorialRepresentation(id, locale, role string) (coreapi.Editorial, string, error) {
	var e coreapi.Editorial
	var approved, review *int
	var version string
	err := s.tx.QueryRow(s.ctx, `SELECT editorial_state,approved_revision,review_revision,editorial_version
 FROM document_variants WHERE document_id=$1 AND locale=$2 FOR UPDATE`, id, locale).
		Scan(&e.EditorialState, &approved, &review, &version)
	if err != nil {
		return e, "", err
	}
	e.DocumentId, e.Locale = id, locale
	e.ApprovedRevision, e.ReviewRevision = revisionNullable(approved), revisionNullable(review)
	e.Decisions = []coreapi.EditorialDecision{}
	rows, err := s.tx.Query(s.ctx, `SELECT d.sequence_no,d.action,d.revision_no,d.actor_id,
 COALESCE((SELECT NULLIF(btrim(u.display_name),'') FROM organization_memberships om JOIN projects pr ON pr.id=doc.project_id JOIN users u ON u.id=om.user_id WHERE om.organization_id=pr.organization_id AND om.user_id=d.actor_id), '已移除成员'),
 d.reason,d.created_at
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
	b, _ := json.Marshal(e)
	return e, strconv.Quote(digest(version + "|" + s.principal + "|" + role + "|" + string(b))), rows.Err()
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
	raw, _ := json.Marshal(s.wire.body)
	var v any
	_ = json.Unmarshal(raw, &v)
	canonical, _ := json.Marshal(v)
	basis := ""
	if op == "editorial-action" {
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
	versions, _ := json.Marshal(w.ApplicableProductVersionIds)
	body, _ := json.Marshal(w.Body)
	_, err = s.tx.Exec(s.ctx, `INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, id, locale, n, token, w.Title, w.Audience, versions, body)
	if err != nil {
		return nil, err
	}
	revision := coreapi.Revision{DocumentId: id, Locale: locale, Revision: n, SourceWorkingCopyVersion: token, Title: w.Title, Audience: w.Audience, ApplicableProductVersionIds: w.ApplicableProductVersionIds, Body: w.Body}
	return s.rememberRevisionResponse(id, locale, "revision-create", key, fingerprint, &projectResponse{status: 201, body: revision})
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
		if !slices.Contains([]string{"action", "revision", "expectedApprovedRevision", "reason"}, k) {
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
	_, err = s.tx.Exec(s.ctx, `INSERT INTO document_editorial_decisions(id,document_id,locale,sequence_no,action,revision_no,actor_id,reason)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, newEntityID("ed"), e.DocumentId, e.Locale, len(e.Decisions)+1, action, revision, s.principal, reason)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, `UPDATE document_variants SET editorial_state=$3,review_revision=$4,approved_revision=$5
 WHERE document_id=$1 AND locale=$2`, e.DocumentId, e.Locale, state, review, approved)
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
	var generation int64
	if err = s.tx.QueryRow(s.ctx, "SELECT permission_generation FROM organizations WHERE id=$1", org).Scan(&generation); err != nil {
		return nil, err
	}
	items := []coreapi.Revision{}
	offset := 0
	expiry := time.Now().Add(15 * time.Minute)
	if cursors, ok := q["cursor"]; ok {
		var actor, doc, loc, savedFilter string
		var pageLimit int
		var gen int64
		var data []byte
		err = s.tx.QueryRow(s.ctx, `SELECT principal_id,document_id,locale,revision_filter,page_limit,permission_generation,items,page_offset,expires_at
 FROM revision_list_snapshots WHERE handle=$1 AND expires_at>clock_timestamp()`, cursors[0]).Scan(&actor, &doc, &loc, &savedFilter, &pageLimit, &gen, &data, &offset, &expiry)
		if errors.Is(err, pgx.ErrNoRows) {
			return problem("INVALID_CURSOR"), nil
		}
		if err != nil {
			return nil, err
		}
		if actor != s.principal || doc != id || loc != locale || savedFilter != filter || pageLimit != limit || gen != generation {
			return problem("INVALID_CURSOR"), nil
		}
		if err = json.Unmarshal(data, &items); err != nil {
			return nil, err
		}
	} else {
		rows, e := s.tx.Query(s.ctx, `SELECT revision_no,source_working_copy_version,title,audience,applicable_product_version_ids,body
 FROM document_revisions WHERE document_id=$1 AND locale=$2 AND ($3='' OR revision_no::text=$3) ORDER BY revision_no`, id, locale, filter)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			r := coreapi.Revision{DocumentId: id, Locale: locale}
			var versions, body []byte
			if err = rows.Scan(&r.Revision, &r.SourceWorkingCopyVersion, &r.Title, &r.Audience, &versions, &body); err != nil {
				break
			}
			if err = json.Unmarshal(versions, &r.ApplicableProductVersionIds); err != nil {
				break
			}
			if err = json.Unmarshal(body, &r.Body); err != nil {
				break
			}
			items = append(items, r)
		}
		if err == nil {
			err = rows.Err()
		}
		rows.Close()
		if err != nil {
			return nil, err
		}
	}
	if offset < 0 || offset > len(items) {
		return problem("INVALID_CURSOR"), nil
	}
	end := min(offset+limit, len(items))
	result := coreapi.RevisionList{Items: items[offset:end], NextCursor: nullable.NewNullNullable[string]()}
	if end < len(items) {
		handle := randomSecretToken()
		data, _ := json.Marshal(items)
		_, err = s.tx.Exec(s.ctx, `INSERT INTO revision_list_snapshots(handle,principal_id,document_id,locale,revision_filter,page_limit,permission_generation,items,page_offset,expires_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, handle, s.principal, id, locale, filter, limit, generation, data, end, expiry)
		if err != nil {
			return nil, err
		}
		result.NextCursor = nullable.NewNullableWithValue(handle)
	}
	_, err = s.tx.Exec(s.ctx, "DELETE FROM revision_list_snapshots WHERE expires_at<clock_timestamp()")
	return &projectResponse{status: 200, body: result}, err
}

func (p *projectResponse) VisitCreateRevisionResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitListRevisionsResponse(w http.ResponseWriter) error  { return p.write(w) }
func (p *projectResponse) VisitGetEditorialResponse(w http.ResponseWriter) error   { return p.write(w) }
func (p *projectResponse) VisitApplyEditorialActionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
