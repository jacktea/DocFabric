package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

// ADR-018: Project library admission and immutable exact Locale snapshots.
// Every operation uses the existing credential/Organization transaction lock.
func (s *projectSession) snippetOperation(id string, q url.Values, op string, target int) (*projectResponse, error) {
	project := id
	if op != "snippet-create" && op != "snippet-list" {
		if !idPattern.MatchString(id) {
			return invalid("/snippetId"), nil
		}
		err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM snippets WHERE id=$1", id).Scan(&project)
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
	role := string(p.Authorization.Role)
	action := "read"
	switch op {
	case "snippet-create", "snippet-save", "snippet-archive":
		action = "edit"
	case "snippet-freeze":
		action = "submit_review"
	case "snippet-approve":
		action = "approve"
	}
	if !slices.Contains(actionsFor(role), coreapi.PermissionAction(action)) {
		return problem("FORBIDDEN"), nil
	}
	if action != "read" && p.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if op == "snippet-create" {
		return s.createSnippet(p)
	}
	if op == "snippet-list" {
		return s.listSnippets(p, q)
	}
	n, version, err := s.snippetRepresentation(id, p)
	if err != nil {
		return nil, err
	}
	if action != "read" && n.Lifecycle == "archived" && op != "snippet-archive" {
		return problem("ARCHIVED"), nil
	}
	tag := snippetETag(n, version)
	switch op {
	case "snippet-get":
		return &projectResponse{status: 200, body: n, etag: tag}, nil
	case "snippet-references":
		return s.snippetReferences(n, p.OrganizationId, q)
	case "snippet-archive":
		if reject = s.snippetCondition(""); reject != nil {
			return reject, nil
		}
		replay, key, fp, e := s.snippetReplay(id, op)
		if replay != nil || e != nil {
			return replay, e
		}
		if s.wire.request.Header.Get("If-Match") != tag {
			return problem("RESOURCE_CONFLICT"), nil
		}
		if n.Lifecycle != "archived" {
			if _, err = s.tx.Exec(s.ctx, "UPDATE snippets SET lifecycle='archived',metadata_version=$2 WHERE id=$1", id, randomSecretToken()); err != nil {
				return nil, err
			}
		}
		n, version, err = s.snippetRepresentation(id, p)
		if err != nil {
			return nil, err
		}
		return s.rememberSnippet(id, op, key, fp, &projectResponse{status: 200, body: n, etag: snippetETag(n, version)})
	}
	locale := q.Get("locale")
	if !localePattern.MatchString(locale) {
		return invalid("/locale"), nil
	}
	// Historical Snippet revisions predate independent WorkingCopies. Reading
	// their exact content must not require a newly introduced mutable row.
	if op == "snippet-revisions" {
		var exists bool
		err = s.tx.QueryRow(s.ctx, "SELECT EXISTS(SELECT 1 FROM snippet_working_copies WHERE snippet_id=$1 AND locale=$2 UNION ALL SELECT 1 FROM snippet_revisions WHERE snippet_id=$1 AND locale=$2)", id, locale).Scan(&exists)
		if err != nil {
			return nil, err
		}
		if !exists {
			return problem("NOT_FOUND"), nil
		}
		return s.listSnippetRevisions(id, locale, p.OrganizationId, q)
	}
	draft, err := s.snippetDraft(id, locale, role)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	scope := id + "|" + locale
	switch op {
	case "snippet-draft":
		return &projectResponse{status: 200, body: draft, etag: strconv.Quote(draft.WorkingCopyVersion)}, nil
	case "snippet-save":
		if reject = s.snippetCondition(""); reject != nil {
			return reject, nil
		}
		if len(s.wire.body) != 2 {
			return invalid(""), nil
		}
		expected, ok := revisionInput(s.wire.body, "expectedApprovedRevision")
		if !ok {
			return invalid("/expectedApprovedRevision"), nil
		}
		body, reject, e := s.snippetBody(project, locale)
		if reject != nil || e != nil {
			return reject, e
		}
		if s.wire.request.Header.Get("If-Match") != strconv.Quote(draft.WorkingCopyVersion) {
			return problem("RESOURCE_CONFLICT"), nil
		}
		if !sameRevision(expected, draft.ApprovedRevision) {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		if _, err = s.tx.Exec(s.ctx, "UPDATE snippet_working_copies SET body=$3,version=$4,updated_at=clock_timestamp() WHERE snippet_id=$1 AND locale=$2", id, locale, raw, randomSecretToken()); err != nil {
			return nil, err
		}
		draft, err = s.snippetDraft(id, locale, role)
		return &projectResponse{status: 200, body: draft, etag: strconv.Quote(draft.WorkingCopyVersion)}, err
	case "snippet-freeze", "snippet-approve":
		size := 2
		if op == "snippet-approve" {
			size = 1
			if reject = s.snippetCondition(""); reject != nil {
				return reject, nil
			}
		}
		if len(s.wire.body) != size {
			return invalid(""), nil
		}
		expected, ok := revisionInput(s.wire.body, "expectedApprovedRevision")
		if !ok {
			return invalid("/expectedApprovedRevision"), nil
		}
		token := field(s.wire.body, "expectedWorkingCopyVersion")
		if op == "snippet-freeze" && (len(token) > 128 || !etagPattern.MatchString(strconv.Quote(token))) {
			return invalid("/expectedWorkingCopyVersion"), nil
		}
		if op == "snippet-approve" && (target < 1 || target > 9007199254740991) {
			return invalid("/revision"), nil
		}
		replay, key, fp, e := s.snippetReplay(scope+"|"+strconv.Itoa(target), op)
		if replay != nil || e != nil {
			return replay, e
		}
		if op == "snippet-approve" && s.wire.request.Header.Get("If-Match") != tag {
			return problem("RESOURCE_CONFLICT"), nil
		}
		if !sameRevision(expected, draft.ApprovedRevision) || op == "snippet-freeze" && token != draft.WorkingCopyVersion {
			return problem("EDITORIAL_CONFLICT"), nil
		}
		status := 200
		if op == "snippet-freeze" {
			if reject, e = s.validateInlineDocumentTargets(project, draft.Body, "/body"); reject != nil || e != nil {
				return reject, e
			}
			if reject, e = s.validateSnippetRefs(project, locale, draft.Body); reject != nil || e != nil {
				return reject, e
			}
			if err = s.tx.QueryRow(s.ctx, "SELECT coalesce(max(revision_no),0)+1 FROM snippet_revisions WHERE snippet_id=$1", id).Scan(&target); err != nil {
				return nil, err
			}
			raw, err := json.Marshal(draft.Body)
			if err != nil {
				return nil, err
			}
			if _, err = s.tx.Exec(s.ctx, "INSERT INTO snippet_revisions(snippet_id,revision_no,locale,body) VALUES($1,$2,$3,$4)", id, target, locale, raw); err != nil {
				return nil, err
			}
			status = 201
		} else {
			revision, e := s.snippetRevision(id, locale, target)
			if errors.Is(e, pgx.ErrNoRows) {
				return problem("NOT_FOUND"), nil
			}
			if e != nil {
				return nil, e
			}
			if !revision.ApprovedAt.IsNull() {
				return problem("EDITORIAL_CONFLICT"), nil
			}
			if reject, e = s.validateInlineDocumentTargets(project, revision.Body, "/body"); reject != nil || e != nil {
				return reject, e
			}
			if reject, e = s.validateSnippetRefs(project, locale, revision.Body); reject != nil || e != nil {
				return reject, e
			}
			if _, err = s.tx.Exec(s.ctx, "UPDATE snippet_revisions SET approved_at=clock_timestamp(),approved_by=$4 WHERE snippet_id=$1 AND locale=$2 AND revision_no=$3", id, locale, target, s.principal); err != nil {
				return nil, err
			}
			if _, err = s.tx.Exec(s.ctx, "UPDATE snippet_working_copies SET approved_revision=$3 WHERE snippet_id=$1 AND locale=$2", id, locale, target); err != nil {
				return nil, err
			}
		}
		revision, e := s.snippetRevision(id, locale, target)
		if e != nil {
			return nil, e
		}
		replayTarget := 0
		if op == "snippet-approve" {
			replayTarget = target
		}
		return s.rememberSnippet(scope+"|"+strconv.Itoa(replayTarget), op, key, fp, &projectResponse{status: status, body: revision})
	}
	return nil, errors.New("unknown Snippet operation")
}

func (s *projectSession) snippetRepresentation(id string, p coreapi.Project) (coreapi.Snippet, string, error) {
	var n coreapi.Snippet
	var version string
	err := s.tx.QueryRow(s.ctx, "SELECT id,project_id,name,lifecycle,metadata_version FROM snippets WHERE id=$1 FOR UPDATE", id).Scan(&n.SnippetId, &n.ProjectId, &n.Name, &n.Lifecycle, &version)
	n.Authorization = p.Authorization
	return n, version, err
}
func snippetETag(n coreapi.Snippet, version string) string {
	return strconv.Quote(etagFromJSON(version, n))
}
func (s *projectSession) snippetDraft(id, locale, role string) (coreapi.SnippetDraft, error) {
	var d coreapi.SnippetDraft
	var raw []byte
	var version string
	var approved *int
	err := s.tx.QueryRow(s.ctx, "SELECT body,version,approved_revision FROM snippet_working_copies WHERE snippet_id=$1 AND locale=$2 FOR UPDATE", id, locale).Scan(&raw, &version, &approved)
	if err != nil {
		return d, err
	}
	d.SnippetId, d.Locale = id, locale
	d.ApprovedRevision = revisionNullable(approved)
	if err = json.Unmarshal(raw, &d.Body); err != nil {
		return d, err
	}
	d.WorkingCopyVersion = etagFromJSON(version+"|"+s.principal+"|"+role+"|", d)
	return d, nil
}
func (s *projectSession) snippetRevision(id, locale string, n int) (coreapi.SnippetRevision, error) {
	var r coreapi.SnippetRevision
	var raw []byte
	var approvedAt *time.Time
	var approvedBy *string
	err := s.tx.QueryRow(s.ctx, "SELECT snippet_id,locale,revision_no,body,approved_at,approved_by,created_at FROM snippet_revisions WHERE snippet_id=$1 AND locale=$2 AND revision_no=$3", id, locale, n).Scan(&r.SnippetId, &r.Locale, &r.Revision, &raw, &approvedAt, &approvedBy, &r.CreatedAt)
	if err != nil {
		return r, err
	}
	r.ApprovedAt = nullable.NewNullNullable[time.Time]()
	r.ApprovedBy = nullable.NewNullNullable[string]()
	if approvedAt != nil {
		r.ApprovedAt = nullable.NewNullableWithValue(*approvedAt)
		r.ApprovedBy = nullable.NewNullableWithValue(*approvedBy)
	}
	err = json.Unmarshal(raw, &r.Body)
	return r, err
}
func (s *projectSession) snippetCondition(expected string) *projectResponse {
	h := s.wire.request.Header.Values("If-Match")
	if len(h) == 0 {
		return problem("PRECONDITION_REQUIRED")
	}
	if len(h) != 1 || !etagPattern.MatchString(h[0]) {
		return problem("MALFORMED_REQUEST")
	}
	if expected != "" && h[0] != expected {
		return problem("RESOURCE_CONFLICT")
	}
	return nil
}
func (s *projectSession) snippetBody(project, locale string) (coreapi.KDoc, *projectResponse, error) {
	var body any
	var typed coreapi.KDoc
	if json.Unmarshal(s.wire.body["body"], &body) != nil {
		return typed, invalid("/body"), nil
	}
	if !s.validKDocForWrite(body) {
		return typed, invalid("/body"), nil
	}
	if err := json.Unmarshal(s.wire.body["body"], &typed); err != nil {
		return typed, invalid("/body"), nil
	}
	if reject, err := s.validateInlineDocumentTargets(project, body, "/body"); reject != nil || err != nil {
		return typed, reject, err
	}
	reject, err := s.validateSnippetRefs(project, locale, body)
	return typed, reject, err
}

// Scope includes target and Locale. Request records and effects commit together.
func (s *projectSession) snippetReplay(scope, op string) (*projectResponse, string, string, error) {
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
	err = s.tx.QueryRow(s.ctx, "SELECT fingerprint,response_body,response_etag,response_status FROM snippet_requests WHERE principal_id=$1 AND scope=$2 AND operation=$3 AND request_key=$4 AND completed_at>clock_timestamp()-interval '24 hours'", s.principal, scope, op, key).Scan(&old, &data, &tag, &status)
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
	_, err = s.tx.Exec(s.ctx, "DELETE FROM snippet_requests WHERE principal_id=$1 AND scope=$2 AND operation=$3 AND request_key=$4", s.principal, scope, op, key)
	return nil, key, fp, err
}
func (s *projectSession) rememberSnippet(scope, op, key, fp string, r *projectResponse) (*projectResponse, error) {
	raw, err := json.Marshal(r.body)
	if err != nil {
		return nil, err
	}
	_, err = s.tx.Exec(s.ctx, "INSERT INTO snippet_requests(principal_id,scope,operation,request_key,fingerprint,response_body,response_etag,response_status) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", s.principal, scope, op, key, fp, raw, r.etag, r.status)
	return r, err
}
func (s *projectSession) createSnippet(p coreapi.Project) (*projectResponse, error) {
	if len(s.wire.body) != 3 {
		return invalid(""), nil
	}
	name, locale := field(s.wire.body, "name"), field(s.wire.body, "locale")
	if name == "" {
		return invalid("/name"), nil
	}
	if !localePattern.MatchString(locale) {
		return invalid("/locale"), nil
	}
	body, reject, err := s.snippetBody(p.ProjectId, locale)
	if reject != nil || err != nil {
		return reject, err
	}
	replay, key, fp, err := s.snippetReplay(p.ProjectId, "snippet-create")
	if err != nil {
		return nil, err
	}
	if replay != nil {
		// Creation replay still checks the resulting identity archive boundary.
		if replay.status == 201 {
			raw, err := json.Marshal(replay.body)
			if err != nil {
				return nil, err
			}
			var old coreapi.Snippet
			if err := json.Unmarshal(raw, &old); err != nil {
				return nil, err
			}
			current, _, e := s.snippetRepresentation(old.SnippetId, p)
			if e != nil {
				return nil, e
			}
			if current.Lifecycle == "archived" {
				return problem("ARCHIVED"), nil
			}
		}
		// Refresh only the acknowledgement's authorization after a role change.
		if replay.status == 201 {
			raw, err := json.Marshal(replay.body)
			if err != nil {
				return nil, err
			}
			var n coreapi.Snippet
			if err = json.Unmarshal(raw, &n); err != nil {
				return nil, err
			}
			if !reflect.DeepEqual(n.Authorization, p.Authorization) {
				n.Authorization = p.Authorization
				replay.body = n
				replay.etag = snippetETag(n, replay.etag)
			}
		}
		return replay, nil
	}
	id := newEntityID("sn")
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, "INSERT INTO snippets(id,project_id,name,metadata_version) VALUES($1,$2,$3,$4)", id, p.ProjectId, name, randomSecretToken()); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, "INSERT INTO snippet_working_copies(snippet_id,locale,version,body) VALUES($1,$2,$3,$4)", id, locale, randomSecretToken(), raw); err != nil {
		return nil, err
	}
	n, version, err := s.snippetRepresentation(id, p)
	if err != nil {
		return nil, err
	}
	return s.rememberSnippet(p.ProjectId, "snippet-create", key, fp, &projectResponse{status: 201, body: n, etag: snippetETag(n, version)})
}
func snippetLimit(q url.Values) (int, *projectResponse) {
	n := 50
	var err error
	if raw, ok := q["limit"]; ok {
		n, err = strconv.Atoi(raw[0])
		if err != nil || n < 1 || n > 100 {
			return 0, invalid("/limit")
		}
	}
	return n, nil
}
func (s *projectSession) listSnippets(p coreapi.Project, q url.Values) (*projectResponse, error) {
	limit, reject := snippetLimit(q)
	if reject != nil {
		return reject, nil
	}
	rawQ := q.Get("q")
	if !utf8.ValidString(rawQ) || utf8.RuneCountInString(rawQ) > 160 || strings.ContainsRune(rawQ, 0) {
		return invalid("/q"), nil
	}
	keyword := strings.TrimSpace(rawQ)
	lifecycle := "all"
	if raw, present := q["lifecycle"]; present {
		switch raw[0] {
		case "active", "archived", "all":
			lifecycle = raw[0]
		default:
			return invalid("/lifecycle"), nil
		}
	}
	includeCounts := false
	if raw, present := q["includeCounts"]; present {
		switch raw[0] {
		case "true":
			includeCounts = true
		case "false":
			includeCounts = false
		default:
			return invalid("/includeCounts"), nil
		}
	}
	sortBy := "id"
	if raw, present := q["sort"]; present {
		switch raw[0] {
		case "id", "name":
			sortBy = raw[0]
		default:
			return invalid("/sort"), nil
		}
	}
	orderDir := "asc"
	if raw, present := q["order"]; present {
		switch raw[0] {
		case "asc", "desc":
			orderDir = raw[0]
		default:
			return invalid("/order"), nil
		}
	}
	generation, err := s.permissionGeneration(p.OrganizationId)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("snippet-list",
		p.ProjectId,
		strconv.FormatBool(q.Has("q")), keyword,
		strconv.FormatBool(q.Has("lifecycle")), lifecycle,
		strconv.FormatBool(q.Has("includeCounts")), strconv.FormatBool(includeCounts),
		sortBy, orderDir,
	)
	expectedKeys := 1
	if sortBy == "name" {
		expectedKeys = 2
	}
	hasCursor := q.Has("cursor")
	var cursorKeys []string
	if hasCursor {
		keys, cursorReject := s.decodeKeysetCursor(q.Get("cursor"), "snippet-list", p.ProjectId, generation, limit, filterDigest, expectedKeys)
		if cursorReject != nil {
			return cursorReject, nil
		}
		cursorKeys = keys
	}
	whereSQL := ` WHERE project_id=$1
	  AND ($2='all' OR lifecycle::text=$2)
	  AND ($3='' OR strpos(lower(id),lower($3))>0 OR strpos(lower(name),lower($3))>0)`
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM snippets`+whereSQL,
		p.ProjectId, lifecycle, keyword).Scan(&total); err != nil {
		return nil, err
	}
	args := []any{p.ProjectId, lifecycle, keyword}
	cursorClause := ""
	if hasCursor {
		if sortBy == "name" {
			args = append(args, cursorKeys[0], cursorKeys[1])
			if orderDir == "desc" {
				cursorClause = ` AND (lower(name), id COLLATE "C") < ($4, $5 COLLATE "C")`
			} else {
				cursorClause = ` AND (lower(name), id COLLATE "C") > ($4, $5 COLLATE "C")`
			}
		} else {
			args = append(args, cursorKeys[0])
			if orderDir == "desc" {
				cursorClause = ` AND id COLLATE "C" < $4 COLLATE "C"`
			} else {
				cursorClause = ` AND id COLLATE "C" > $4 COLLATE "C"`
			}
		}
	}
	orderSQL := ` ORDER BY id COLLATE "C" ASC`
	if sortBy == "id" && orderDir == "desc" {
		orderSQL = ` ORDER BY id COLLATE "C" DESC`
	} else if sortBy == "name" && orderDir == "desc" {
		orderSQL = ` ORDER BY lower(name) DESC, id COLLATE "C" DESC`
	} else if sortBy == "name" {
		orderSQL = ` ORDER BY lower(name) ASC, id COLLATE "C" ASC`
	}
	limitParam := "$" + strconv.Itoa(len(args)+1)
	args = append(args, limit+1)
	// The database lowercased name is the name sort key, so a continuation
	// compares on exactly the collation ORDER BY used.
	rows, err := s.tx.Query(s.ctx, `SELECT id,project_id,name,lifecycle,lower(name) FROM snippets`+whereSQL+cursorClause+orderSQL+` LIMIT `+limitParam, args...)
	if err != nil {
		return nil, err
	}
	items := []coreapi.Snippet{}
	nameKeys := []string{}
	for rows.Next() {
		var n coreapi.Snippet
		var nameKey string
		if err = rows.Scan(&n.SnippetId, &n.ProjectId, &n.Name, &n.Lifecycle, &nameKey); err != nil {
			rows.Close()
			return nil, err
		}
		n.Authorization = p.Authorization
		items = append(items, n)
		nameKeys = append(nameKeys, nameKey)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	if includeCounts && len(items) > 0 {
		ids := make([]string, len(items))
		byID := make(map[string]*coreapi.Snippet, len(items))
		for i := range items {
			ids[i] = items[i].SnippetId
			byID[items[i].SnippetId] = &items[i]
		}
		// referenceCount keeps the snippetReferences policy: only Documents the
		// caller may read contribute, one count per snippetRef occurrence in a
		// working copy or a live Revision. The strict jsonpath walk is the SQL
		// form of snippetOccurrences (lax mode reports nested nodes twice), and
		// the whole Project is walked once for every Snippet on the page.
		docPred := readableDocumentPredicateSQL(p.Authorization.Role == coreapi.AuthorizationContextRoleAdministrator, "$3")
		srows, serr := s.tx.Query(s.ctx, `WITH readable_bodies AS MATERIALIZED (
		  SELECT dw.body FROM document_working_copies dw
		  JOIN document_variants dv ON dv.document_id=dw.document_id AND dv.locale=dw.locale
		  JOIN documents d ON d.id=dw.document_id JOIN spaces s ON s.id=d.space_id
		  WHERE d.project_id=$1 AND d.deleted_at IS NULL AND dv.deleted_at IS NULL AND `+docPred+`
		  UNION ALL
		  SELECT dr.body FROM document_revisions dr
		  JOIN document_variants dv ON dv.document_id=dr.document_id AND dv.locale=dr.locale
		  JOIN documents d ON d.id=dr.document_id JOIN spaces s ON s.id=d.space_id
		  WHERE d.project_id=$1 AND d.deleted_at IS NULL AND dv.deleted_at IS NULL AND `+docPred+`
		), snippet_refs AS MATERIALIZED (
		  SELECT occ->'attrs'->>'snippetId' AS snippet_id, count(*)::int AS n
		  FROM readable_bodies b
		  CROSS JOIN LATERAL jsonb_path_query(b.body, 'strict $.** ? (exists(@.type) && @.type == "snippetRef")') occ
		  WHERE occ->'attrs'->>'snippetId' = ANY($4)
		  GROUP BY 1
		)
		SELECT s.id,
		  COALESCE((SELECT array_agg(w.locale ORDER BY w.locale) FROM snippet_working_copies w WHERE w.snippet_id=s.id), ARRAY[]::text[]),
		  (SELECT MAX(r.revision_no) FROM snippet_revisions r WHERE r.snippet_id=s.id),
		  (SELECT MAX(r.revision_no) FROM snippet_revisions r WHERE r.snippet_id=s.id AND r.approved_at IS NOT NULL),
		  EXISTS(
		    SELECT 1 FROM snippet_working_copies w
		    LEFT JOIN snippet_revisions r ON r.snippet_id=w.snippet_id AND r.locale=w.locale AND r.revision_no=w.approved_revision
		    WHERE w.snippet_id=s.id AND (r.body IS NULL OR w.body IS DISTINCT FROM r.body)
		  ),
		  COALESCE(sr.n, 0)
		  FROM snippets s LEFT JOIN snippet_refs sr ON sr.snippet_id = s.id
		  WHERE s.id = ANY($2)`, p.ProjectId, ids, s.principal, ids)
		if serr != nil {
			return nil, serr
		}
		for srows.Next() {
			var sid string
			var locales []string
			var latestRev, approvedRev *int
			var hasUnapproved bool
			var refCount int
			if se := srows.Scan(&sid, &locales, &latestRev, &approvedRev, &hasUnapproved, &refCount); se != nil {
				srows.Close()
				return nil, se
			}
			if item := byID[sid]; item != nil {
				locs := append([]string(nil), locales...)
				item.Locales = &locs
				if latestRev != nil {
					v := *latestRev
					item.LatestRevision = &v
				}
				if approvedRev != nil {
					v := *approvedRev
					item.ApprovedRevision = &v
				}
				hu := hasUnapproved
				item.HasUnapprovedChanges = &hu
				rc := refCount
				item.ReferenceCount = &rc
			}
		}
		serr = srows.Err()
		srows.Close()
		if serr != nil {
			return nil, serr
		}
	}
	result := coreapi.SnippetList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		if sortBy == "name" {
			result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("snippet-list", p.ProjectId, generation, limit, filterDigest, nameKeys[limit-1], last.SnippetId))
		} else {
			result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("snippet-list", p.ProjectId, generation, limit, filterDigest, last.SnippetId))
		}
	}
	return &projectResponse{status: 200, body: result}, nil
}
func (s *projectSession) listSnippetRevisions(id, locale, org string, q url.Values) (*projectResponse, error) {
	limit, reject := snippetLimit(q)
	if reject != nil {
		return reject, nil
	}
	filter := 0
	if values, ok := q["revision"]; ok {
		n, e := strconv.ParseInt(values[0], 10, 64)
		if e != nil || n < 1 || n > 9007199254740991 {
			return invalid("/revision"), nil
		}
		filter = int(n)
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
	filterDigest := keysetFilterDigest("snippet-revision-list", id, locale, strconv.Itoa(filter), strconv.FormatBool(q.Has("includeBody")), strconv.FormatBool(includeBody))
	afterRev := 0
	if q.Has("cursor") {
		keys, cursorReject := s.decodeKeysetCursor(q.Get("cursor"), "snippet-revision-list", id, generation, limit, filterDigest, 1)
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
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM snippet_revisions WHERE snippet_id=$1 AND locale=$2 AND ($3::bigint=0 OR revision_no=$3)`,
		id, locale, filter).Scan(&total); err != nil {
		return nil, err
	}
	rows, err := s.tx.Query(s.ctx, `SELECT snippet_id,locale,revision_no,CASE WHEN $5 THEN body ELSE '{}'::jsonb END,approved_at,approved_by,created_at
 FROM snippet_revisions WHERE snippet_id=$1 AND locale=$2 AND ($3::bigint=0 OR revision_no=$3) AND revision_no > $4
 ORDER BY revision_no LIMIT $6`, id, locale, filter, afterRev, includeBody, limit+1)
	if err != nil {
		return nil, err
	}
	items := []coreapi.SnippetRevisionListItem{}
	for rows.Next() {
		var r coreapi.SnippetRevision
		var raw []byte
		var approvedAt *time.Time
		var approvedBy *string
		if err = rows.Scan(&r.SnippetId, &r.Locale, &r.Revision, &raw, &approvedAt, &approvedBy, &r.CreatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		r.ApprovedAt = nullable.NewNullNullable[time.Time]()
		r.ApprovedBy = nullable.NewNullNullable[string]()
		if approvedAt != nil {
			r.ApprovedAt = nullable.NewNullableWithValue(*approvedAt)
			r.ApprovedBy = nullable.NewNullableWithValue(*approvedBy)
		}
		if includeBody {
			if err = json.Unmarshal(raw, &r.Body); err != nil {
				rows.Close()
				return nil, err
			}
		}
		items = append(items, toSnippetRevisionListItem(r, includeBody))
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	hasMore := len(items) > limit
	if hasMore {
		items = items[:limit]
	}
	result := coreapi.SnippetRevisionList{Items: items, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("snippet-revision-list", id, generation, limit, filterDigest, strconv.Itoa(last.Revision)))
	}
	return &projectResponse{status: 200, body: result}, nil
}

type snippetOccurrence struct {
	id, block, pointer string
	revision           int
}

func snippetOccurrences(body any) []snippetOccurrence {
	raw, err := json.Marshal(body)
	if err != nil {
		slog.Error("normalize Snippet body", "error", err)
		return nil
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		slog.Error("normalize Snippet body", "error", err)
		return nil
	}
	return walkSnippetOccurrences(value)
}

// walkSnippetOccurrences lists the snippetRef nodes of an already decoded
// KDoc value, in JSON pointer order.
func walkSnippetOccurrences(value any) []snippetOccurrence {
	items := []snippetOccurrence{}
	var walk func(any, string)
	walk = func(v any, path string) {
		switch node := v.(type) {
		case map[string]any:
			if node["type"] == "snippetRef" {
				attrs, _ := node["attrs"].(map[string]any)
				id, _ := attrs["snippetId"].(string)
				n, _ := attrs["revision"].(float64)
				block, _ := node["id"].(string)
				items = append(items, snippetOccurrence{id, block, path, int(n)})
			}
			for key, child := range node {
				walk(child, path+"/"+strings.ReplaceAll(strings.ReplaceAll(key, "~", "~0"), "/", "~1"))
			}
		case []any:
			for i, child := range node {
				walk(child, path+"/"+strconv.Itoa(i))
			}
		}
	}
	walk(value, "")
	slices.SortFunc(items, func(a, b snippetOccurrence) int { return strings.Compare(a.pointer, b.pointer) })
	return items
}
func (s *projectSession) validateSnippetRefs(project, locale string, body any) (*projectResponse, error) {
	return s.validateSnippetRefsAt(project, locale, body, "/body")
}

// validateSnippetRefsAt is the shared exact Snippet revision/Locale check with
// a caller-chosen diagnostic pointer. Translation uses a snippet-specific
// pointer so the console can explain the target-Locale approval requirement.
func (s *projectSession) validateSnippetRefsAt(project, locale string, body any, pointer string) (*projectResponse, error) {
	refs := snippetOccurrences(body)
	if len(refs) == 0 {
		return nil, nil
	}
	ids := make([]string, len(refs))
	revs := make([]int, len(refs))
	for i, ref := range refs {
		ids[i] = ref.id
		revs[i] = ref.revision
	}
	// One round-trip for all references: a save with dozens of snippetRefs used
	// to issue one EXISTS query per ref inside the write transaction.
	var allValid bool
	err := s.tx.QueryRow(s.ctx, `SELECT NOT EXISTS (
		SELECT 1 FROM unnest($1::text[], $2::int[]) AS refs(snippet_id, revision)
		WHERE NOT EXISTS (
			SELECT 1 FROM snippets sn JOIN snippet_revisions r ON r.snippet_id = sn.id
			WHERE sn.id = refs.snippet_id AND sn.project_id = $3
			  AND r.revision_no = refs.revision AND r.locale = $4
			  AND r.approved_at IS NOT NULL AND r.approved_by IS NOT NULL
		)
	)`, ids, revs, project, locale).Scan(&allValid)
	if err != nil {
		return nil, err
	}
	if !allValid {
		return invalid(pointer), nil
	}
	return nil, nil
}
func (s *projectSession) validateConsumerSnippetRefs(document, locale string, body any) (*projectResponse, error) {
	var project string
	if err := s.tx.QueryRow(s.ctx, "SELECT project_id FROM documents WHERE id=$1 AND deleted_at IS NULL", document).Scan(&project); err != nil {
		return nil, err
	}
	if reject, err := s.validateInlineDocumentTargets(project, body, "/body"); reject != nil || err != nil {
		return reject, err
	}
	return s.validateSnippetRefs(project, locale, body)
}
func referenceKey(r coreapi.SnippetReference) string {
	n := 0
	if !r.Revision.IsNull() {
		n, _ = r.Revision.Get()
	}
	return fmt.Sprintf("%s|%s|%s|%016d|%s", r.DocumentId, r.Locale, r.Source, n, r.Pointer)
}
func (s *projectSession) snippetReferences(n coreapi.Snippet, org string, q url.Values) (*projectResponse, error) {
	limit, reject := snippetLimit(q)
	if reject != nil {
		return reject, nil
	}
	generation, err := s.permissionGeneration(org)
	if err != nil {
		return nil, err
	}
	filterDigest := keysetFilterDigest("snippet-references", n.SnippetId)
	afterKey := ""
	if q.Has("cursor") {
		keys, cursorReject := s.decodeKeysetCursor(q.Get("cursor"), "snippet-references", n.SnippetId, generation, limit, filterDigest, 1)
		if cursorReject != nil {
			return cursorReject, nil
		}
		afterKey = keys[0]
	}
	// One statement finds every WorkingCopy and live Revision of the Project
	// that the caller may read and that holds a snippetRef to this Snippet: the
	// read admission is readableByPrincipalSQL instead of loadDocument per
	// Document, and the strict jsonpath filter referenceCount uses keeps bodies
	// without a reference out of the result. Only the matching rows are decoded
	// once, by the same occurrence walk and excerpt extraction as before.
	rows, err := s.tx.Query(s.ctx, principalProjectRoleCTE+`SELECT d.id, b.locale, b.source, b.revision, b.title, b.body
 FROM documents d
 JOIN spaces s ON s.id=d.space_id
 JOIN LATERAL (
   SELECT w.locale,'working_copy'::text AS source,NULL::bigint AS revision,w.title,w.body
   FROM document_working_copies w JOIN document_variants v USING(document_id,locale)
   WHERE w.document_id=d.id AND v.deleted_at IS NULL
   UNION ALL
   SELECT r.locale,'revision'::text,r.revision_no,r.title,r.body
   FROM document_revisions r JOIN document_variants v USING(document_id,locale)
   WHERE r.document_id=d.id AND v.deleted_at IS NULL
 ) b ON TRUE
 WHERE `+readableByPrincipalSQL()+`
   AND EXISTS (SELECT 1 FROM jsonb_path_query(b.body, 'strict $.** ? (exists(@.type) && @.type == "snippetRef")') occ
     WHERE occ->'attrs'->>'snippetId' = $3)`, n.ProjectId, s.principal, n.SnippetId)
	if err != nil {
		return nil, err
	}
	// Hidden titles, counts and locations never enter the result: unreadable
	// Documents are excluded inside the statement.
	items := []coreapi.SnippetReference{}
	for rows.Next() {
		var id, locale, source, title string
		var revision *int
		var raw []byte
		if err = rows.Scan(&id, &locale, &source, &revision, &title, &raw); err != nil {
			rows.Close()
			return nil, err
		}
		var body any
		if err = json.Unmarshal(raw, &body); err != nil {
			rows.Close()
			return nil, err
		}
		for _, ref := range walkSnippetOccurrences(body) {
			if ref.id != n.SnippetId {
				continue
			}
			items = append(items, coreapi.SnippetReference{
				SnippetId: n.SnippetId, SnippetRevision: ref.revision,
				DocumentId: id, DocumentTitle: nullableText(title),
				Locale: locale, Source: coreapi.SnippetReferenceSource(source),
				Revision: revisionNullable(revision),
				BlockId:  ref.block, BlockExcerpt: nullableText(extractBlockExcerpt(body, ref.block, ref.pointer)),
				Pointer: ref.pointer,
			})
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	slices.SortFunc(items, func(a, b coreapi.SnippetReference) int { return strings.Compare(referenceKey(a), referenceKey(b)) })
	total := len(items)
	filtered := make([]coreapi.SnippetReference, 0, min(limit+1, total))
	for _, item := range items {
		if afterKey != "" && referenceKey(item) <= afterKey {
			continue
		}
		filtered = append(filtered, item)
		if len(filtered) > limit {
			break
		}
	}
	hasMore := len(filtered) > limit
	if hasMore {
		filtered = filtered[:limit]
	}
	result := coreapi.SnippetReferenceList{Items: filtered, NextCursor: nullable.NewNullNullable[string](), Total: &total}
	if hasMore && len(filtered) > 0 {
		last := filtered[len(filtered)-1]
		result.NextCursor = nullable.NewNullableWithValue(s.encodeKeysetCursor("snippet-references", n.SnippetId, generation, limit, filterDigest, referenceKey(last)))
	}
	return &projectResponse{status: 200, body: result}, nil
}

func (p *projectResponse) VisitListSnippetsResponse(w http.ResponseWriter) error  { return p.write(w) }
func (p *projectResponse) VisitCreateSnippetResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitGetSnippetResponse(w http.ResponseWriter) error    { return p.write(w) }
func (p *projectResponse) VisitGetSnippetDraftResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitSaveSnippetDraftResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListSnippetRevisionsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateSnippetRevisionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitApproveSnippetRevisionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitArchiveSnippetResponse(w http.ResponseWriter) error { return p.write(w) }
func (p *projectResponse) VisitListSnippetReferencesResponse(w http.ResponseWriter) error {
	return p.write(w)
}
