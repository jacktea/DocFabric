package core

import (
	"context"
	"encoding/base64"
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

const (
	opAnnotationThreadsList       = "annotation-threads-list"
	opAnnotationThreadCreate      = "annotation-thread-create"
	opAnnotationThreadGet         = "annotation-thread-get"
	opAnnotationThreadDelete      = "annotation-thread-delete"
	opAnnotationCommentCreate     = "annotation-comment-create"
	opAnnotationCommentUpdate     = "annotation-comment-update"
	opAnnotationCommentDelete     = "annotation-comment-delete"
	opAnnotationThreadResolve     = "annotation-thread-resolve"
	opAnnotationThreadReopen      = "annotation-thread-reopen"
	opAnnotationMentionCandidates = "annotation-mention-candidates"
	opAnnotationInboxList         = "annotation-inbox-list"
	opAnnotationInboxMarkRead     = "annotation-inbox-mark-read"
)

const maxAnnotationJSInt = int64(9007199254740991)

func (a *API) ListDocumentAnnotationThreads(ctx context.Context, r coreapi.ListDocumentAnnotationThreadsRequestObject) (coreapi.ListDocumentAnnotationThreadsResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationThreadsList, r.DocumentId, r)
}

func (a *API) CreateDocumentAnnotationThread(ctx context.Context, r coreapi.CreateDocumentAnnotationThreadRequestObject) (coreapi.CreateDocumentAnnotationThreadResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationThreadCreate, r.DocumentId, r)
}

func (a *API) GetDocumentAnnotationThread(ctx context.Context, r coreapi.GetDocumentAnnotationThreadRequestObject) (coreapi.GetDocumentAnnotationThreadResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationThreadGet, r.DocumentId, r.ThreadId)
}

func (a *API) DeleteDocumentAnnotationThread(ctx context.Context, r coreapi.DeleteDocumentAnnotationThreadRequestObject) (coreapi.DeleteDocumentAnnotationThreadResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationThreadDelete, r.DocumentId, r.ThreadId)
}

func (a *API) CreateDocumentAnnotationComment(ctx context.Context, r coreapi.CreateDocumentAnnotationCommentRequestObject) (coreapi.CreateDocumentAnnotationCommentResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationCommentCreate, r.DocumentId, r.ThreadId)
}

func (a *API) UpdateDocumentAnnotationComment(ctx context.Context, r coreapi.UpdateDocumentAnnotationCommentRequestObject) (coreapi.UpdateDocumentAnnotationCommentResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationCommentUpdate, r.DocumentId, [2]string{r.ThreadId, r.CommentId})
}

func (a *API) DeleteDocumentAnnotationComment(ctx context.Context, r coreapi.DeleteDocumentAnnotationCommentRequestObject) (coreapi.DeleteDocumentAnnotationCommentResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationCommentDelete, r.DocumentId, [2]string{r.ThreadId, r.CommentId})
}

func (a *API) ResolveDocumentAnnotationThread(ctx context.Context, r coreapi.ResolveDocumentAnnotationThreadRequestObject) (coreapi.ResolveDocumentAnnotationThreadResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationThreadResolve, r.DocumentId, r.ThreadId)
}

func (a *API) ReopenDocumentAnnotationThread(ctx context.Context, r coreapi.ReopenDocumentAnnotationThreadRequestObject) (coreapi.ReopenDocumentAnnotationThreadResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationThreadReopen, r.DocumentId, r.ThreadId)
}

func (a *API) ListDocumentAnnotationMentionCandidates(ctx context.Context, r coreapi.ListDocumentAnnotationMentionCandidatesRequestObject) (coreapi.ListDocumentAnnotationMentionCandidatesResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationMentionCandidates, r.DocumentId, r)
}

func (a *API) ListProjectAnnotationInbox(ctx context.Context, r coreapi.ListProjectAnnotationInboxRequestObject) (coreapi.ListProjectAnnotationInboxResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationInboxList, r.ProjectId, r)
}

func (a *API) MarkProjectAnnotationInboxRead(ctx context.Context, r coreapi.MarkProjectAnnotationInboxReadRequestObject) (coreapi.MarkProjectAnnotationInboxReadResponseObject, error) {
	return a.projectOperation(ctx, opAnnotationInboxMarkRead, r.ProjectId, r)
}

func (p *projectResponse) VisitListDocumentAnnotationThreadsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateDocumentAnnotationThreadResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetDocumentAnnotationThreadResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteDocumentAnnotationThreadResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCreateDocumentAnnotationCommentResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitUpdateDocumentAnnotationCommentResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitDeleteDocumentAnnotationCommentResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitResolveDocumentAnnotationThreadResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitReopenDocumentAnnotationThreadResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListDocumentAnnotationMentionCandidatesResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListProjectAnnotationInboxResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitMarkProjectAnnotationInboxReadResponse(w http.ResponseWriter) error {
	return p.write(w)
}

type annotationThreadRow struct {
	id              string
	organizationID  string
	projectID       string
	documentID      string
	locale          string
	status          string
	createdByUserID *string
	resolvedByID    *string
	resolvedAt      *time.Time
	anchorKind      string
	anchorPayload   []byte
	anchorContext   []byte
	commentCount    int
	lastActivityAt  time.Time
	metadataVersion string
	createdAt       time.Time
	updatedAt       time.Time
}

type annotationCommentRow struct {
	id              string
	threadID        string
	authorUserID    *string
	isRoot          bool
	body            string
	editedAt        *time.Time
	deletedAt       *time.Time
	metadataVersion string
	createdAt       time.Time
	updatedAt       time.Time
}

func annotationThreadETag(threadID, metadataVersion string) string {
	return `"` + digest("thread:"+threadID+":"+metadataVersion) + `"`
}

func annotationCommentETag(commentID, metadataVersion string) string {
	return `"` + digest("comment:"+commentID+":"+metadataVersion) + `"`
}

func (s *projectSession) checkOptionalIfMatchETag(expected string) *projectResponse {
	conditions := s.wire.request.Header.Values("If-Match")
	if len(conditions) == 0 {
		return nil
	}
	if len(conditions) != 1 || !etagPattern.MatchString(conditions[0]) {
		return problem("MALFORMED_REQUEST")
	}
	if conditions[0] != expected {
		return problem("RESOURCE_CONFLICT")
	}
	return nil
}

func annotationMentionForbidden(ids []string) *projectResponse {
	resp := problem("ANNOTATION_MENTION_FORBIDDEN")
	resp.body.(map[string]any)["forbiddenUserIds"] = ids
	return resp
}

func (s *projectSession) authorizeAnnotationDocument(docID string, write, allow422 bool) (coreapi.Project, documentRow, *projectResponse, error) {
	var p coreapi.Project
	var doc documentRow
	if !idPattern.MatchString(docID) {
		if allow422 {
			return p, doc, invalid("/documentId"), nil
		}
		return p, doc, problem("MALFORMED_REQUEST"), nil
	}
	var projectID string
	err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM documents WHERE id=$1 AND deleted_at IS NULL`, docID).Scan(&projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, doc, problem("NOT_FOUND"), nil
	}
	if err != nil {
		return p, doc, nil, err
	}
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return p, doc, reject, err
	}
	doc, reject, err = s.loadDocument(docID, write)
	if reject != nil || err != nil {
		return p, doc, reject, err
	}
	if !slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("read")) {
		return p, doc, problem("NOT_FOUND"), nil
	}
	return p, doc, nil, nil
}

func (s *projectSession) resolveActiveDocumentVariantLocale(docID, rawLocale string, lock bool) (string, bool, error) {
	clause := ""
	if lock {
		clause = " FOR SHARE"
	}
	var canonical string
	err := s.tx.QueryRow(s.ctx, `SELECT locale FROM document_variants
 WHERE document_id=$1 AND deleted_at IS NULL AND (locale=$2 OR lower(locale)=lower($2))
 ORDER BY (locale=$2) DESC, locale COLLATE "C" ASC
 LIMIT 1`+clause, docID, rawLocale).Scan(&canonical)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return canonical, true, nil
}

func (s *projectSession) loadAnnotationThreadRow(docID, threadID string, lock bool) (annotationThreadRow, bool, error) {
	var r annotationThreadRow
	clause := ""
	if lock {
		clause = " FOR UPDATE OF t"
	}
	err := s.tx.QueryRow(s.ctx, `SELECT t.id, t.organization_id, t.project_id, t.document_id, t.locale, t.status,
 t.created_by_user_id, t.resolved_by_user_id, t.resolved_at, t.anchor_kind, t.anchor_payload, t.anchor_context,
 t.comment_count, t.last_activity_at, t.metadata_version, t.created_at, t.updated_at
 FROM document_annotation_threads t
 JOIN document_variants dv ON dv.document_id=t.document_id AND dv.locale=t.locale
 WHERE t.id=$1 AND t.document_id=$2 AND t.deleted_at IS NULL AND dv.deleted_at IS NULL`+clause, threadID, docID).
		Scan(&r.id, &r.organizationID, &r.projectID, &r.documentID, &r.locale, &r.status,
			&r.createdByUserID, &r.resolvedByID, &r.resolvedAt, &r.anchorKind, &r.anchorPayload, &r.anchorContext,
			&r.commentCount, &r.lastActivityAt, &r.metadataVersion, &r.createdAt, &r.updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return r, false, nil
	}
	if err != nil {
		return r, false, err
	}
	return r, true, nil
}

func parseStrictString(raw json.RawMessage, pointer string) (string, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return "", invalid(pointer)
	}
	var value string
	if json.Unmarshal(raw, &value) != nil || !utf8.ValidString(value) || strings.ContainsRune(value, 0) {
		return "", invalid(pointer)
	}
	return value, nil
}

func parseStrictInt64(raw json.RawMessage, minVal, maxVal int64, pointer string) (int64, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return 0, invalid(pointer)
	}
	var value int64
	if json.Unmarshal(raw, &value) != nil || value < minVal || value > maxVal {
		return 0, invalid(pointer)
	}
	return value, nil
}

func parseAnnotationBodyText(raw json.RawMessage, pointer string) (string, *projectResponse) {
	value, reject := parseStrictString(raw, pointer)
	if reject != nil {
		return "", reject
	}
	runes := utf8.RuneCountInString(value)
	if runes < 1 || runes > 4000 || strings.TrimSpace(value) == "" {
		return "", invalid(pointer)
	}
	return value, nil
}

func parseMentionedUserIDs(body map[string]json.RawMessage) ([]string, bool, *projectResponse) {
	raw, exists := body["mentionedUserIds"]
	if !exists {
		return nil, false, nil
	}
	if raw == nil || string(raw) == "null" {
		return nil, false, invalid("/mentionedUserIds")
	}
	var rawList []json.RawMessage
	if json.Unmarshal(raw, &rawList) != nil || rawList == nil || len(rawList) > 20 {
		return nil, false, invalid("/mentionedUserIds")
	}
	seen := make(map[string]bool, len(rawList))
	ids := make([]string, 0, len(rawList))
	for _, item := range rawList {
		uid, reject := parseStrictString(item, "/mentionedUserIds")
		if reject != nil || !idPattern.MatchString(uid) || seen[uid] {
			return nil, false, invalid("/mentionedUserIds")
		}
		seen[uid] = true
		ids = append(ids, uid)
	}
	return ids, true, nil
}

func parseAnnotationAnchor(raw json.RawMessage) (string, []byte, *projectResponse) {
	if raw == nil || string(raw) == "null" {
		return "", nil, invalid("/anchor")
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal(raw, &obj) != nil || obj == nil {
		return "", nil, invalid("/anchor")
	}
	kind, reject := parseStrictString(obj["kind"], "/anchor/kind")
	if reject != nil {
		return "", nil, reject
	}
	switch kind {
	case "text_range":
		required := []string{"kind", "startBlockId", "endBlockId", "exactText", "prefix", "suffix", "startOffset", "endOffset"}
		if len(obj) != len(required) {
			return "", nil, invalid("/anchor")
		}
		for _, k := range required {
			if _, ok := obj[k]; !ok {
				return "", nil, invalid("/anchor/" + k)
			}
		}
		startBlockID, r := parseStrictString(obj["startBlockId"], "/anchor/startBlockId")
		if r != nil || !idPattern.MatchString(startBlockID) {
			return "", nil, invalid("/anchor/startBlockId")
		}
		endBlockID, r := parseStrictString(obj["endBlockId"], "/anchor/endBlockId")
		if r != nil || !idPattern.MatchString(endBlockID) {
			return "", nil, invalid("/anchor/endBlockId")
		}
		exactText, r := parseStrictString(obj["exactText"], "/anchor/exactText")
		if r != nil || utf8.RuneCountInString(exactText) < 1 || utf8.RuneCountInString(exactText) > 1000 {
			return "", nil, invalid("/anchor/exactText")
		}
		prefix, r := parseStrictString(obj["prefix"], "/anchor/prefix")
		if r != nil || utf8.RuneCountInString(prefix) > 64 {
			return "", nil, invalid("/anchor/prefix")
		}
		suffix, r := parseStrictString(obj["suffix"], "/anchor/suffix")
		if r != nil || utf8.RuneCountInString(suffix) > 64 {
			return "", nil, invalid("/anchor/suffix")
		}
		startOffset, r := parseStrictInt64(obj["startOffset"], 0, maxAnnotationJSInt, "/anchor/startOffset")
		if r != nil {
			return "", nil, r
		}
		endOffset, r := parseStrictInt64(obj["endOffset"], 0, maxAnnotationJSInt, "/anchor/endOffset")
		if r != nil {
			return "", nil, r
		}
		payload, _ := json.Marshal(coreapi.DocumentAnnotationTextRangeAnchor{
			Kind:         coreapi.TextRange,
			StartBlockId: startBlockID,
			EndBlockId:   endBlockID,
			ExactText:    exactText,
			Prefix:       prefix,
			Suffix:       suffix,
			StartOffset:  int(startOffset),
			EndOffset:    int(endOffset),
		})
		return "text_range", payload, nil
	case "block":
		required := []string{"kind", "blockId", "blockType", "excerpt"}
		if len(obj) != len(required) {
			return "", nil, invalid("/anchor")
		}
		for _, k := range required {
			if _, ok := obj[k]; !ok {
				return "", nil, invalid("/anchor/" + k)
			}
		}
		blockID, r := parseStrictString(obj["blockId"], "/anchor/blockId")
		if r != nil || !idPattern.MatchString(blockID) {
			return "", nil, invalid("/anchor/blockId")
		}
		blockType, r := parseStrictString(obj["blockType"], "/anchor/blockType")
		if r != nil || utf8.RuneCountInString(blockType) < 1 || utf8.RuneCountInString(blockType) > 64 {
			return "", nil, invalid("/anchor/blockType")
		}
		excerpt, r := parseStrictString(obj["excerpt"], "/anchor/excerpt")
		if r != nil || utf8.RuneCountInString(excerpt) > 200 {
			return "", nil, invalid("/anchor/excerpt")
		}
		payload, _ := json.Marshal(coreapi.DocumentAnnotationBlockAnchor{
			Kind:      coreapi.Block,
			BlockId:   blockID,
			BlockType: blockType,
			Excerpt:   excerpt,
		})
		return "block", payload, nil
	default:
		return "", nil, invalid("/anchor/kind")
	}
}

func parseAnnotationAnchorContext(body map[string]json.RawMessage) ([]byte, *projectResponse) {
	raw, exists := body["anchorContext"]
	if !exists || raw == nil || string(raw) == "null" {
		return []byte("{}"), nil
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal(raw, &obj) != nil || obj == nil {
		return nil, invalid("/anchorContext")
	}
	for k := range obj {
		if k != "source" && k != "revisionNumber" {
			return nil, invalid("/anchorContext")
		}
	}
	source, r := parseStrictString(obj["source"], "/anchorContext/source")
	if r != nil || (source != "working_copy" && source != "revision") {
		return nil, invalid("/anchorContext/source")
	}
	out := map[string]any{"source": source}
	if revRaw, hasRev := obj["revisionNumber"]; hasRev {
		if revRaw == nil || string(revRaw) == "null" {
			out["revisionNumber"] = nil
		} else {
			rev, revReject := parseStrictInt64(revRaw, 1, maxAnnotationJSInt, "/anchorContext/revisionNumber")
			if revReject != nil {
				return nil, revReject
			}
			out["revisionNumber"] = int(rev)
		}
	}
	encoded, _ := json.Marshal(out)
	return encoded, nil
}

func decodeAnnotationAnchor(raw []byte) (coreapi.DocumentAnnotationAnchor, error) {
	var anchor coreapi.DocumentAnnotationAnchor
	err := json.Unmarshal(raw, &anchor)
	return anchor, err
}

func decodeAnnotationAnchorContext(raw []byte) (nullable.Nullable[coreapi.DocumentAnnotationAnchorContext], error) {
	if len(raw) == 0 || string(raw) == "{}" || string(raw) == "null" {
		return nullable.NewNullNullable[coreapi.DocumentAnnotationAnchorContext](), nil
	}
	var probe struct {
		Source         string `json:"source"`
		RevisionNumber *int   `json:"revisionNumber"`
	}
	if err := json.Unmarshal(raw, &probe); err != nil {
		return nullable.NewNullNullable[coreapi.DocumentAnnotationAnchorContext](), err
	}
	if probe.Source == "" {
		return nullable.NewNullNullable[coreapi.DocumentAnnotationAnchorContext](), nil
	}
	rev := nullable.NewNullNullable[coreapi.NullableRevisionNumber]()
	if probe.RevisionNumber != nil {
		rev = nullable.NewNullableWithValue(coreapi.NullableRevisionNumber(*probe.RevisionNumber))
	}
	return nullable.NewNullableWithValue(coreapi.DocumentAnnotationAnchorContext{
		Source:         coreapi.DocumentAnnotationAnchorContextSource(probe.Source),
		RevisionNumber: rev,
	}), nil
}

func (s *projectSession) validateMentionedUsers(orgID string, doc documentRow, archived bool, userIDs []string) ([]string, error) {
	if len(userIDs) == 0 {
		return nil, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT om.user_id
 FROM organization_memberships om
 JOIN users u ON u.id=om.user_id
 WHERE om.organization_id=$1 AND u.status='active' AND om.user_id = ANY($2)`, orgID, userIDs)
	if err != nil {
		return nil, err
	}
	activeMembers := map[string]bool{}
	for rows.Next() {
		var uid string
		if err = rows.Scan(&uid); err != nil {
			rows.Close()
			return nil, err
		}
		activeMembers[uid] = true
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	scope := permissionScope{
		project:      doc.project,
		organization: orgID,
		space:        doc.space,
		document:     doc.id,
		spaceMode:    doc.spaceMode,
		documentMode: doc.docMode,
		archived:     archived,
	}
	var forbidden []string
	for _, uid := range userIDs {
		if !activeMembers[uid] {
			forbidden = append(forbidden, uid)
			continue
		}
		view, _, err := s.permissionViewFor(scope, uid)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(view.Actions, coreapi.PermissionAction("read")) {
			forbidden = append(forbidden, uid)
		}
	}
	return forbidden, nil
}

func (s *projectSession) loadUserSummaries(userIDs []string) (map[string]coreapi.DocumentAnnotationUserSummary, error) {
	result := make(map[string]coreapi.DocumentAnnotationUserSummary, len(userIDs))
	if len(userIDs) == 0 {
		return result, nil
	}
	unique := make([]string, 0, len(userIDs))
	seen := make(map[string]bool, len(userIDs))
	for _, id := range userIDs {
		if id != "" && !seen[id] {
			seen[id] = true
			unique = append(unique, id)
		}
	}
	if len(unique) == 0 {
		return result, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT id, display_name, username FROM users WHERE id = ANY($1)`, unique)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, displayName string
		var username *string
		if err = rows.Scan(&id, &displayName, &username); err != nil {
			return nil, err
		}
		uName := nullable.NewNullNullable[coreapi.Username]()
		if username != nil && *username != "" {
			uName = nullable.NewNullableWithValue(coreapi.Username(*username))
		}
		result[id] = coreapi.DocumentAnnotationUserSummary{
			UserId:      id,
			DisplayName: displayName,
			Username:    uName,
		}
	}
	return result, rows.Err()
}

func nullableUserSummary(userID *string, users map[string]coreapi.DocumentAnnotationUserSummary) nullable.Nullable[coreapi.DocumentAnnotationUserSummary] {
	if userID == nil {
		return nullable.NewNullNullable[coreapi.DocumentAnnotationUserSummary]()
	}
	u, ok := users[*userID]
	if !ok {
		return nullable.NewNullNullable[coreapi.DocumentAnnotationUserSummary]()
	}
	return nullable.NewNullableWithValue(u)
}

func (s *projectSession) hydrateAnnotationThreads(doc documentRow, archived bool, threads []annotationThreadRow) ([]coreapi.DocumentAnnotationThread, error) {
	if len(threads) == 0 {
		return []coreapi.DocumentAnnotationThread{}, nil
	}
	threadIDs := make([]string, len(threads))
	userIDs := make([]string, 0, len(threads)*2)
	for i, th := range threads {
		threadIDs[i] = th.id
		if th.createdByUserID != nil {
			userIDs = append(userIDs, *th.createdByUserID)
		}
		if th.resolvedByID != nil {
			userIDs = append(userIDs, *th.resolvedByID)
		}
	}

	crows, err := s.tx.Query(s.ctx, `SELECT id, thread_id, author_user_id, is_root, body, edited_at, deleted_at, metadata_version, created_at, updated_at
 FROM document_annotation_comments
 WHERE thread_id = ANY($1) AND deleted_at IS NULL
 ORDER BY created_at ASC, id ASC`, threadIDs)
	if err != nil {
		return nil, err
	}
	commentsByThread := make(map[string][]annotationCommentRow, len(threads))
	commentIDs := make([]string, 0, len(threads)*2)
	for crows.Next() {
		var c annotationCommentRow
		if err = crows.Scan(&c.id, &c.threadID, &c.authorUserID, &c.isRoot, &c.body, &c.editedAt, &c.deletedAt, &c.metadataVersion, &c.createdAt, &c.updatedAt); err != nil {
			crows.Close()
			return nil, err
		}
		commentsByThread[c.threadID] = append(commentsByThread[c.threadID], c)
		commentIDs = append(commentIDs, c.id)
		if c.authorUserID != nil {
			userIDs = append(userIDs, *c.authorUserID)
		}
	}
	if err = crows.Err(); err != nil {
		crows.Close()
		return nil, err
	}
	crows.Close()

	type mentionRow struct {
		commentID string
		userID    string
		readAt    *time.Time
	}
	mentionsByComment := make(map[string][]mentionRow, len(commentIDs))
	if len(commentIDs) > 0 {
		mrows, err := s.tx.Query(s.ctx, `SELECT comment_id, mentioned_user_id, read_at
 FROM document_annotation_mentions
 WHERE comment_id = ANY($1)
 ORDER BY created_at ASC, mentioned_user_id COLLATE "C" ASC`, commentIDs)
		if err != nil {
			return nil, err
		}
		for mrows.Next() {
			var m mentionRow
			if err = mrows.Scan(&m.commentID, &m.userID, &m.readAt); err != nil {
				mrows.Close()
				return nil, err
			}
			mentionsByComment[m.commentID] = append(mentionsByComment[m.commentID], m)
			userIDs = append(userIDs, m.userID)
		}
		if err = mrows.Err(); err != nil {
			mrows.Close()
			return nil, err
		}
		mrows.Close()
	}

	users, err := s.loadUserSummaries(userIDs)
	if err != nil {
		return nil, err
	}

	hasEdit := slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("edit"))
	isAdmin := doc.role() == "administrator"

	out := make([]coreapi.DocumentAnnotationThread, 0, len(threads))
	for _, th := range threads {
		anchor, err := decodeAnnotationAnchor(th.anchorPayload)
		if err != nil {
			return nil, err
		}
		anchorCtx, err := decodeAnnotationAnchorContext(th.anchorContext)
		if err != nil {
			return nil, err
		}
		resolvedAt := nullable.NewNullNullable[time.Time]()
		if th.resolvedAt != nil {
			resolvedAt = nullable.NewNullableWithValue(th.resolvedAt.UTC())
		}

		cRows := commentsByThread[th.id]
		commentDTOs := make([]coreapi.DocumentAnnotationComment, 0, len(cRows))
		for _, c := range cRows {
			mRows := mentionsByComment[c.id]
			mentionDTOs := make([]coreapi.DocumentAnnotationMentionSummary, 0, len(mRows))
			for _, m := range mRows {
				u := users[m.userID]
				readAt := nullable.NewNullNullable[time.Time]()
				if m.readAt != nil {
					readAt = nullable.NewNullableWithValue(m.readAt.UTC())
				}
				mentionDTOs = append(mentionDTOs, coreapi.DocumentAnnotationMentionSummary{
					UserId:      m.userID,
					DisplayName: u.DisplayName,
					Username:    u.Username,
					ReadAt:      readAt,
				})
			}
			editedAt := nullable.NewNullNullable[time.Time]()
			if c.editedAt != nil {
				editedAt = nullable.NewNullableWithValue(c.editedAt.UTC())
			}
			deletedAt := nullable.NewNullNullable[time.Time]()
			if c.deletedAt != nil {
				deletedAt = nullable.NewNullableWithValue(c.deletedAt.UTC())
			}
			canManageComment := !archived && (isAdmin || (c.authorUserID != nil && *c.authorUserID == s.principal))
			commentDTOs = append(commentDTOs, coreapi.DocumentAnnotationComment{
				CommentId: c.id,
				ThreadId:  c.threadID,
				IsRoot:    c.isRoot,
				Body:      c.body,
				Author:    nullableUserSummary(c.authorUserID, users),
				Mentions:  mentionDTOs,
				EditedAt:  editedAt,
				DeletedAt: deletedAt,
				CreatedAt: c.createdAt.UTC(),
				UpdatedAt: c.updatedAt.UTC(),
				Etag:      annotationCommentETag(c.id, c.metadataVersion),
				CanEdit:   canManageComment,
				CanDelete: canManageComment && !c.isRoot,
			})
		}

		canManageThread := !archived && (hasEdit || (th.createdByUserID != nil && *th.createdByUserID == s.principal))
		out = append(out, coreapi.DocumentAnnotationThread{
			ThreadId:       th.id,
			OrganizationId: th.organizationID,
			ProjectId:      th.projectID,
			DocumentId:     th.documentID,
			Locale:         th.locale,
			Status:         coreapi.DocumentAnnotationThreadStatus(th.status),
			Anchor:         anchor,
			AnchorContext:  anchorCtx,
			CreatedBy:      nullableUserSummary(th.createdByUserID, users),
			ResolvedBy:     nullableUserSummary(th.resolvedByID, users),
			ResolvedAt:     resolvedAt,
			CommentCount:   th.commentCount,
			LastActivityAt: th.lastActivityAt.UTC(),
			CreatedAt:      th.createdAt.UTC(),
			UpdatedAt:      th.updatedAt.UTC(),
			Comments:       commentDTOs,
			Etag:           annotationThreadETag(th.id, th.metadataVersion),
			CanResolve:     canManageThread && th.status == "open",
			CanReopen:      canManageThread && th.status == "resolved",
			CanDelete:      canManageThread,
		})
	}
	return out, nil
}

func (s *projectSession) hydrateAnnotationComment(doc documentRow, archived bool, c annotationCommentRow) (coreapi.DocumentAnnotationComment, error) {
	userIDs := make([]string, 0, 8)
	if c.authorUserID != nil {
		userIDs = append(userIDs, *c.authorUserID)
	}
	type mentionRow struct {
		userID string
		readAt *time.Time
	}
	mrows, err := s.tx.Query(s.ctx, `SELECT mentioned_user_id, read_at
 FROM document_annotation_mentions
 WHERE comment_id=$1
 ORDER BY created_at ASC, mentioned_user_id COLLATE "C" ASC`, c.id)
	if err != nil {
		return coreapi.DocumentAnnotationComment{}, err
	}
	var mRows []mentionRow
	for mrows.Next() {
		var m mentionRow
		if err = mrows.Scan(&m.userID, &m.readAt); err != nil {
			mrows.Close()
			return coreapi.DocumentAnnotationComment{}, err
		}
		mRows = append(mRows, m)
		userIDs = append(userIDs, m.userID)
	}
	if err = mrows.Err(); err != nil {
		mrows.Close()
		return coreapi.DocumentAnnotationComment{}, err
	}
	mrows.Close()

	users, err := s.loadUserSummaries(userIDs)
	if err != nil {
		return coreapi.DocumentAnnotationComment{}, err
	}
	mentionDTOs := make([]coreapi.DocumentAnnotationMentionSummary, 0, len(mRows))
	for _, m := range mRows {
		u := users[m.userID]
		readAt := nullable.NewNullNullable[time.Time]()
		if m.readAt != nil {
			readAt = nullable.NewNullableWithValue(m.readAt.UTC())
		}
		mentionDTOs = append(mentionDTOs, coreapi.DocumentAnnotationMentionSummary{
			UserId:      m.userID,
			DisplayName: u.DisplayName,
			Username:    u.Username,
			ReadAt:      readAt,
		})
	}
	editedAt := nullable.NewNullNullable[time.Time]()
	if c.editedAt != nil {
		editedAt = nullable.NewNullableWithValue(c.editedAt.UTC())
	}
	deletedAt := nullable.NewNullNullable[time.Time]()
	if c.deletedAt != nil {
		deletedAt = nullable.NewNullableWithValue(c.deletedAt.UTC())
	}
	isAdmin := doc.role() == "administrator"
	canManageComment := !archived && (isAdmin || (c.authorUserID != nil && *c.authorUserID == s.principal))
	return coreapi.DocumentAnnotationComment{
		CommentId: c.id,
		ThreadId:  c.threadID,
		IsRoot:    c.isRoot,
		Body:      c.body,
		Author:    nullableUserSummary(c.authorUserID, users),
		Mentions:  mentionDTOs,
		EditedAt:  editedAt,
		DeletedAt: deletedAt,
		CreatedAt: c.createdAt.UTC(),
		UpdatedAt: c.updatedAt.UTC(),
		Etag:      annotationCommentETag(c.id, c.metadataVersion),
		CanEdit:   canManageComment,
		CanDelete: canManageComment && !c.isRoot,
	}, nil
}

func (s *projectSession) listDocumentAnnotationThreads(docID string, q url.Values) (*projectResponse, error) {
	p, doc, reject, err := s.authorizeAnnotationDocument(docID, false, false)
	if reject != nil || err != nil {
		return reject, err
	}
	rawLocale := q.Get("locale")
	if !q.Has("locale") || !localePattern.MatchString(rawLocale) {
		return problem("MALFORMED_REQUEST"), nil
	}
	statusFilter := "all"
	if q.Has("status") {
		statusFilter = q.Get("status")
		if statusFilter != "open" && statusFilter != "resolved" && statusFilter != "all" {
			return problem("MALFORMED_REQUEST"), nil
		}
	}
	canonicalLocale, found, err := s.resolveActiveDocumentVariantLocale(docID, rawLocale, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}

	var openCount, resolvedCount int
	if err = s.tx.QueryRow(s.ctx, `SELECT
 COUNT(*) FILTER (WHERE status='open'),
 COUNT(*) FILTER (WHERE status='resolved')
 FROM document_annotation_threads
 WHERE document_id=$1 AND locale=$2 AND deleted_at IS NULL`, docID, canonicalLocale).Scan(&openCount, &resolvedCount); err != nil {
		return nil, err
	}

	rows, err := s.tx.Query(s.ctx, `SELECT id, organization_id, project_id, document_id, locale, status,
 created_by_user_id, resolved_by_user_id, resolved_at, anchor_kind, anchor_payload, anchor_context,
 comment_count, last_activity_at, metadata_version, created_at, updated_at
 FROM document_annotation_threads
 WHERE document_id=$1 AND locale=$2 AND deleted_at IS NULL AND ($3='all' OR status=$3)
 ORDER BY last_activity_at DESC, id DESC`, docID, canonicalLocale, statusFilter)
	if err != nil {
		return nil, err
	}
	var threadRows []annotationThreadRow
	for rows.Next() {
		var r annotationThreadRow
		if err = rows.Scan(&r.id, &r.organizationID, &r.projectID, &r.documentID, &r.locale, &r.status,
			&r.createdByUserID, &r.resolvedByID, &r.resolvedAt, &r.anchorKind, &r.anchorPayload, &r.anchorContext,
			&r.commentCount, &r.lastActivityAt, &r.metadataVersion, &r.createdAt, &r.updatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		threadRows = append(threadRows, r)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	archived := p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived
	items, err := s.hydrateAnnotationThreads(doc, archived, threadRows)
	if err != nil {
		return nil, err
	}
	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.DocumentAnnotationThreadList{
			DocumentId:    docID,
			Locale:        canonicalLocale,
			OpenCount:     openCount,
			ResolvedCount: resolvedCount,
			Items:         items,
		},
	}, nil
}

func (s *projectSession) createDocumentAnnotationThread(docID string) (*projectResponse, error) {
	p, doc, reject, err := s.authorizeAnnotationDocument(docID, false, true)
	if reject != nil || err != nil {
		return reject, err
	}
	archived := p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived
	if archived {
		return problem("ARCHIVED"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	body := s.wire.body
	fingerprint := canonicalFingerprint(body)

	var existingID, existingFP string
	var existingCreatedAt time.Time
	var existingDeletedAt *time.Time
	err = s.tx.QueryRow(s.ctx, `SELECT id, idempotency_fingerprint, created_at, deleted_at
 FROM document_annotation_threads
 WHERE document_id=$1 AND idempotency_principal_id=$2 AND idempotency_key=$3`, docID, s.principal, key).
		Scan(&existingID, &existingFP, &existingCreatedAt, &existingDeletedAt)
	if err == nil {
		if time.Since(existingCreatedAt) < 24*time.Hour {
			if existingFP != fingerprint {
				return problem("IDEMPOTENCY_KEY_REUSED"), nil
			}
			if existingDeletedAt != nil {
				return problem("NOT_FOUND"), nil
			}
			th, found, loadErr := s.loadAnnotationThreadRow(docID, existingID, false)
			if loadErr != nil {
				return nil, loadErr
			}
			if !found {
				return problem("NOT_FOUND"), nil
			}
			items, hydErr := s.hydrateAnnotationThreads(doc, archived, []annotationThreadRow{th})
			if hydErr != nil {
				return nil, hydErr
			}
			return &projectResponse{status: http.StatusCreated, body: items[0], etag: items[0].Etag}, nil
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_annotation_threads
 SET idempotency_principal_id=NULL, idempotency_key=NULL, idempotency_fingerprint=NULL
 WHERE id=$1`, existingID); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	for k := range body {
		if !slices.Contains([]string{"locale", "anchor", "anchorContext", "body", "mentionedUserIds"}, k) {
			return invalid(""), nil
		}
	}
	rawLocale, reject := parseStrictString(body["locale"], "/locale")
	if reject != nil || !localePattern.MatchString(rawLocale) {
		return invalid("/locale"), nil
	}
	anchorKind, anchorPayload, reject := parseAnnotationAnchor(body["anchor"])
	if reject != nil {
		return reject, nil
	}
	anchorContext, reject := parseAnnotationAnchorContext(body)
	if reject != nil {
		return reject, nil
	}
	commentBody, reject := parseAnnotationBodyText(body["body"], "/body")
	if reject != nil {
		return reject, nil
	}
	mentionedIDs, _, reject := parseMentionedUserIDs(body)
	if reject != nil {
		return reject, nil
	}

	canonicalLocale, found, err := s.resolveActiveDocumentVariantLocale(docID, rawLocale, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}

	forbiddenIDs, err := s.validateMentionedUsers(p.OrganizationId, doc, archived, mentionedIDs)
	if err != nil {
		return nil, err
	}
	if len(forbiddenIDs) > 0 {
		return annotationMentionForbidden(forbiddenIDs), nil
	}

	threadID := newEntityID("at")
	commentID := newEntityID("ac")
	threadMeta := randomSecretToken()
	commentMeta := randomSecretToken()

	var now time.Time
	if err = s.tx.QueryRow(s.ctx, `SELECT clock_timestamp()`).Scan(&now); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_annotation_threads
 (id, organization_id, project_id, document_id, locale, status, created_by_user_id,
  anchor_kind, anchor_payload, anchor_context, comment_count, last_activity_at,
  metadata_version, idempotency_principal_id, idempotency_key, idempotency_fingerprint,
  created_at, updated_at)
 VALUES ($1,$2,$3,$4,$5,'open',$6,$7,$8::jsonb,$9::jsonb,1,$10,$11,$6,$12,$13,$10,$10)`,
		threadID, p.OrganizationId, doc.project, docID, canonicalLocale, s.principal,
		anchorKind, string(anchorPayload), string(anchorContext), now,
		threadMeta, key, fingerprint); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_annotation_comments
 (id, thread_id, organization_id, project_id, document_id, author_user_id, is_root, body, metadata_version, created_at, updated_at)
 VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8,$9,$9)`,
		commentID, threadID, p.OrganizationId, doc.project, docID, s.principal, commentBody, commentMeta, now); err != nil {
		return nil, err
	}
	for _, uid := range mentionedIDs {
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_annotation_mentions
 (comment_id, thread_id, organization_id, project_id, document_id, mentioned_user_id, read_at, created_at)
 VALUES ($1,$2,$3,$4,$5,$6,NULL,$7)`,
			commentID, threadID, p.OrganizationId, doc.project, docID, uid, now); err != nil {
			return nil, err
		}
	}

	th, found, err := s.loadAnnotationThreadRow(docID, threadID, false)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, errors.New("inserted annotation thread not found")
	}
	items, err := s.hydrateAnnotationThreads(doc, archived, []annotationThreadRow{th})
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: items[0], etag: items[0].Etag}, nil
}

func (s *projectSession) getDocumentAnnotationThread(docID, threadID string) (*projectResponse, error) {
	p, doc, reject, err := s.authorizeAnnotationDocument(docID, false, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(threadID) {
		return problem("MALFORMED_REQUEST"), nil
	}
	th, found, err := s.loadAnnotationThreadRow(docID, threadID, false)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}
	archived := p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived
	items, err := s.hydrateAnnotationThreads(doc, archived, []annotationThreadRow{th})
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: items[0], etag: items[0].Etag}, nil
}

func (s *projectSession) deleteDocumentAnnotationThread(docID, threadID string) (*projectResponse, error) {
	p, doc, reject, err := s.authorizeAnnotationDocument(docID, false, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(threadID) {
		return invalid("/threadId"), nil
	}
	th, found, err := s.loadAnnotationThreadRow(docID, threadID, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}
	hasEdit := slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("edit"))
	if !hasEdit && (th.createdByUserID == nil || *th.createdByUserID != s.principal) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived {
		return problem("ARCHIVED"), nil
	}
	if reject = s.checkOptionalIfMatchETag(annotationThreadETag(th.id, th.metadataVersion)); reject != nil {
		return reject, nil
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_annotation_threads
 SET deleted_at=clock_timestamp(), updated_at=clock_timestamp(), metadata_version=$2
 WHERE id=$1`, th.id, randomSecretToken()); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusNoContent}, nil
}

func (s *projectSession) createDocumentAnnotationComment(docID, threadID string) (*projectResponse, error) {
	p, doc, reject, err := s.authorizeAnnotationDocument(docID, false, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(threadID) {
		return invalid("/threadId"), nil
	}
	th, found, err := s.loadAnnotationThreadRow(docID, threadID, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}
	archived := p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived
	if archived {
		return problem("ARCHIVED"), nil
	}
	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	body := s.wire.body
	fingerprint := canonicalFingerprint(body)

	var existingID, existingFP string
	var existingCreatedAt time.Time
	var existingDeletedAt *time.Time
	err = s.tx.QueryRow(s.ctx, `SELECT id, idempotency_fingerprint, created_at, deleted_at
 FROM document_annotation_comments
 WHERE thread_id=$1 AND idempotency_principal_id=$2 AND idempotency_key=$3`, th.id, s.principal, key).
		Scan(&existingID, &existingFP, &existingCreatedAt, &existingDeletedAt)
	if err == nil {
		if time.Since(existingCreatedAt) < 24*time.Hour {
			if existingFP != fingerprint {
				return problem("IDEMPOTENCY_KEY_REUSED"), nil
			}
			if existingDeletedAt != nil {
				return problem("NOT_FOUND"), nil
			}
			var c annotationCommentRow
			if err = s.tx.QueryRow(s.ctx, `SELECT id, thread_id, author_user_id, is_root, body, edited_at, deleted_at, metadata_version, created_at, updated_at
 FROM document_annotation_comments WHERE id=$1`, existingID).
				Scan(&c.id, &c.threadID, &c.authorUserID, &c.isRoot, &c.body, &c.editedAt, &c.deletedAt, &c.metadataVersion, &c.createdAt, &c.updatedAt); err != nil {
				return nil, err
			}
			dto, hydErr := s.hydrateAnnotationComment(doc, archived, c)
			if hydErr != nil {
				return nil, hydErr
			}
			return &projectResponse{status: http.StatusCreated, body: dto, etag: dto.Etag}, nil
		}
		if _, err = s.tx.Exec(s.ctx, `UPDATE document_annotation_comments
 SET idempotency_principal_id=NULL, idempotency_key=NULL, idempotency_fingerprint=NULL
 WHERE id=$1`, existingID); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	for k := range body {
		if k != "body" && k != "mentionedUserIds" {
			return invalid(""), nil
		}
	}
	commentBody, reject := parseAnnotationBodyText(body["body"], "/body")
	if reject != nil {
		return reject, nil
	}
	mentionedIDs, _, reject := parseMentionedUserIDs(body)
	if reject != nil {
		return reject, nil
	}
	forbiddenIDs, err := s.validateMentionedUsers(p.OrganizationId, doc, archived, mentionedIDs)
	if err != nil {
		return nil, err
	}
	if len(forbiddenIDs) > 0 {
		return annotationMentionForbidden(forbiddenIDs), nil
	}

	commentID := newEntityID("ac")
	commentMeta := randomSecretToken()
	var now time.Time
	if err = s.tx.QueryRow(s.ctx, `SELECT clock_timestamp()`).Scan(&now); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_annotation_comments
 (id, thread_id, organization_id, project_id, document_id, author_user_id, is_root, body,
  metadata_version, idempotency_principal_id, idempotency_key, idempotency_fingerprint, created_at, updated_at)
 VALUES ($1,$2,$3,$4,$5,$6,false,$7,$8,$6,$9,$10,$11,$11)`,
		commentID, th.id, p.OrganizationId, doc.project, docID, s.principal, commentBody, commentMeta, key, fingerprint, now); err != nil {
		return nil, err
	}
	for _, uid := range mentionedIDs {
		if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_annotation_mentions
 (comment_id, thread_id, organization_id, project_id, document_id, mentioned_user_id, read_at, created_at)
 VALUES ($1,$2,$3,$4,$5,$6,NULL,$7)`,
			commentID, th.id, p.OrganizationId, doc.project, docID, uid, now); err != nil {
			return nil, err
		}
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_annotation_threads
 SET comment_count=comment_count+1, last_activity_at=$2, updated_at=$2, metadata_version=$3
 WHERE id=$1`, th.id, now, randomSecretToken()); err != nil {
		return nil, err
	}

	var c annotationCommentRow
	if err = s.tx.QueryRow(s.ctx, `SELECT id, thread_id, author_user_id, is_root, body, edited_at, deleted_at, metadata_version, created_at, updated_at
 FROM document_annotation_comments WHERE id=$1`, commentID).
		Scan(&c.id, &c.threadID, &c.authorUserID, &c.isRoot, &c.body, &c.editedAt, &c.deletedAt, &c.metadataVersion, &c.createdAt, &c.updatedAt); err != nil {
		return nil, err
	}
	dto, err := s.hydrateAnnotationComment(doc, archived, c)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusCreated, body: dto, etag: dto.Etag}, nil
}

func (s *projectSession) updateDocumentAnnotationComment(docID, threadID, commentID string) (*projectResponse, error) {
	p, doc, reject, err := s.authorizeAnnotationDocument(docID, false, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(threadID) {
		return invalid("/threadId"), nil
	}
	if !idPattern.MatchString(commentID) {
		return invalid("/commentId"), nil
	}
	th, found, err := s.loadAnnotationThreadRow(docID, threadID, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}

	var c annotationCommentRow
	err = s.tx.QueryRow(s.ctx, `SELECT id, thread_id, author_user_id, is_root, body, edited_at, deleted_at, metadata_version, created_at, updated_at
 FROM document_annotation_comments
 WHERE id=$1 AND thread_id=$2 AND deleted_at IS NULL FOR UPDATE`, commentID, th.id).
		Scan(&c.id, &c.threadID, &c.authorUserID, &c.isRoot, &c.body, &c.editedAt, &c.deletedAt, &c.metadataVersion, &c.createdAt, &c.updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}

	isAdmin := doc.role() == "administrator"
	if !isAdmin && (c.authorUserID == nil || *c.authorUserID != s.principal) {
		return problem("FORBIDDEN"), nil
	}
	archived := p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived
	if archived {
		return problem("ARCHIVED"), nil
	}
	if reject = s.checkIfMatchETag(annotationCommentETag(c.id, c.metadataVersion)); reject != nil {
		return reject, nil
	}

	body := s.wire.body
	for k := range body {
		if k != "body" && k != "mentionedUserIds" {
			return invalid(""), nil
		}
	}
	commentBody, reject := parseAnnotationBodyText(body["body"], "/body")
	if reject != nil {
		return reject, nil
	}
	mentionedIDs, hasMentions, reject := parseMentionedUserIDs(body)
	if reject != nil {
		return reject, nil
	}
	if hasMentions {
		forbiddenIDs, err := s.validateMentionedUsers(p.OrganizationId, doc, archived, mentionedIDs)
		if err != nil {
			return nil, err
		}
		if len(forbiddenIDs) > 0 {
			return annotationMentionForbidden(forbiddenIDs), nil
		}
	}

	var now time.Time
	if err = s.tx.QueryRow(s.ctx, `SELECT clock_timestamp()`).Scan(&now); err != nil {
		return nil, err
	}
	newCommentMeta := randomSecretToken()
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_annotation_comments
 SET body=$2, edited_at=$3, updated_at=$3, metadata_version=$4
 WHERE id=$1`, c.id, commentBody, now, newCommentMeta); err != nil {
		return nil, err
	}
	if hasMentions {
		if len(mentionedIDs) == 0 {
			if _, err = s.tx.Exec(s.ctx, `DELETE FROM document_annotation_mentions WHERE comment_id=$1`, c.id); err != nil {
				return nil, err
			}
		} else {
			if _, err = s.tx.Exec(s.ctx, `DELETE FROM document_annotation_mentions WHERE comment_id=$1 AND NOT (mentioned_user_id = ANY($2))`, c.id, mentionedIDs); err != nil {
				return nil, err
			}
			for _, uid := range mentionedIDs {
				if _, err = s.tx.Exec(s.ctx, `INSERT INTO document_annotation_mentions
 (comment_id, thread_id, organization_id, project_id, document_id, mentioned_user_id, read_at, created_at)
 VALUES ($1,$2,$3,$4,$5,$6,NULL,$7)
 ON CONFLICT (comment_id, mentioned_user_id) DO NOTHING`,
					c.id, th.id, p.OrganizationId, doc.project, docID, uid, now); err != nil {
					return nil, err
				}
			}
		}
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_annotation_threads
 SET updated_at=$2, metadata_version=$3
 WHERE id=$1`, th.id, now, randomSecretToken()); err != nil {
		return nil, err
	}

	if err = s.tx.QueryRow(s.ctx, `SELECT id, thread_id, author_user_id, is_root, body, edited_at, deleted_at, metadata_version, created_at, updated_at
 FROM document_annotation_comments WHERE id=$1`, c.id).
		Scan(&c.id, &c.threadID, &c.authorUserID, &c.isRoot, &c.body, &c.editedAt, &c.deletedAt, &c.metadataVersion, &c.createdAt, &c.updatedAt); err != nil {
		return nil, err
	}
	dto, err := s.hydrateAnnotationComment(doc, archived, c)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: dto, etag: dto.Etag}, nil
}

func (s *projectSession) deleteDocumentAnnotationComment(docID, threadID, commentID string) (*projectResponse, error) {
	p, doc, reject, err := s.authorizeAnnotationDocument(docID, false, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(threadID) {
		return invalid("/threadId"), nil
	}
	if !idPattern.MatchString(commentID) {
		return invalid("/commentId"), nil
	}
	th, found, err := s.loadAnnotationThreadRow(docID, threadID, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}

	var c annotationCommentRow
	err = s.tx.QueryRow(s.ctx, `SELECT id, thread_id, author_user_id, is_root, body, edited_at, deleted_at, metadata_version, created_at, updated_at
 FROM document_annotation_comments
 WHERE id=$1 AND thread_id=$2 AND deleted_at IS NULL FOR UPDATE`, commentID, th.id).
		Scan(&c.id, &c.threadID, &c.authorUserID, &c.isRoot, &c.body, &c.editedAt, &c.deletedAt, &c.metadataVersion, &c.createdAt, &c.updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}

	isAdmin := doc.role() == "administrator"
	if !isAdmin && (c.authorUserID == nil || *c.authorUserID != s.principal) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived {
		return problem("ARCHIVED"), nil
	}
	if c.isRoot {
		return problem("ANNOTATION_ROOT_COMMENT_UNDELETABLE"), nil
	}
	if reject = s.checkOptionalIfMatchETag(annotationCommentETag(c.id, c.metadataVersion)); reject != nil {
		return reject, nil
	}

	var now time.Time
	if err = s.tx.QueryRow(s.ctx, `SELECT clock_timestamp()`).Scan(&now); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_annotation_comments
 SET deleted_at=$2, updated_at=$2, metadata_version=$3
 WHERE id=$1`, c.id, now, randomSecretToken()); err != nil {
		return nil, err
	}
	if _, err = s.tx.Exec(s.ctx, `UPDATE document_annotation_threads
 SET comment_count=(SELECT count(*) FROM document_annotation_comments WHERE thread_id=$1 AND deleted_at IS NULL),
     last_activity_at=COALESCE((SELECT max(created_at) FROM document_annotation_comments WHERE thread_id=$1 AND deleted_at IS NULL), created_at),
     updated_at=$2,
     metadata_version=$3
 WHERE id=$1`, th.id, now, randomSecretToken()); err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusNoContent}, nil
}

func (s *projectSession) transitionDocumentAnnotationThreadStatus(docID, threadID, targetStatus string) (*projectResponse, error) {
	p, doc, reject, err := s.authorizeAnnotationDocument(docID, false, true)
	if reject != nil || err != nil {
		return reject, err
	}
	if !idPattern.MatchString(threadID) {
		return invalid("/threadId"), nil
	}
	th, found, err := s.loadAnnotationThreadRow(docID, threadID, true)
	if err != nil {
		return nil, err
	}
	if !found {
		return problem("NOT_FOUND"), nil
	}
	hasEdit := slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("edit"))
	if !hasEdit && (th.createdByUserID == nil || *th.createdByUserID != s.principal) {
		return problem("FORBIDDEN"), nil
	}
	archived := p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived
	if archived {
		return problem("ARCHIVED"), nil
	}
	if reject = s.checkOptionalIfMatchETag(annotationThreadETag(th.id, th.metadataVersion)); reject != nil {
		return reject, nil
	}

	if th.status != targetStatus {
		newMeta := randomSecretToken()
		if targetStatus == "resolved" {
			if _, err = s.tx.Exec(s.ctx, `UPDATE document_annotation_threads
 SET status='resolved', resolved_by_user_id=$2, resolved_at=clock_timestamp(), updated_at=clock_timestamp(), metadata_version=$3
 WHERE id=$1`, th.id, s.principal, newMeta); err != nil {
				return nil, err
			}
		} else {
			if _, err = s.tx.Exec(s.ctx, `UPDATE document_annotation_threads
 SET status='open', resolved_by_user_id=NULL, resolved_at=NULL, updated_at=clock_timestamp(), metadata_version=$2
 WHERE id=$1`, th.id, newMeta); err != nil {
				return nil, err
			}
		}
		th, found, err = s.loadAnnotationThreadRow(docID, threadID, false)
		if err != nil {
			return nil, err
		}
		if !found {
			return problem("NOT_FOUND"), nil
		}
	}
	items, err := s.hydrateAnnotationThreads(doc, archived, []annotationThreadRow{th})
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: http.StatusOK, body: items[0], etag: items[0].Etag}, nil
}

func escapeLikePattern(q string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return "%" + r.Replace(q) + "%"
}

func (s *projectSession) listDocumentAnnotationMentionCandidates(docID string, q url.Values) (*projectResponse, error) {
	p, doc, reject, err := s.authorizeAnnotationDocument(docID, false, false)
	if reject != nil || err != nil {
		return reject, err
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
		parsed, err := strconv.Atoi(q.Get("limit"))
		if err != nil || parsed < 1 || parsed > 50 {
			return problem("MALFORMED_REQUEST"), nil
		}
		limit = parsed
	}

	likePattern := ""
	if searchQ != "" {
		likePattern = escapeLikePattern(searchQ)
	}
	rows, err := s.tx.Query(s.ctx, `SELECT u.id, u.display_name, u.username
 FROM organization_memberships om
 JOIN users u ON u.id=om.user_id
 WHERE om.organization_id=$1 AND u.status='active'
   AND ($2='' OR u.display_name ILIKE $3 ESCAPE '\' OR COALESCE(u.username,'') ILIKE $3 ESCAPE '\')
 ORDER BY u.display_name COLLATE "C" ASC, u.id COLLATE "C" ASC`, p.OrganizationId, searchQ, likePattern)
	if err != nil {
		return nil, err
	}
	type rawUser struct {
		id          string
		displayName string
		username    *string
	}
	var candidates []rawUser
	for rows.Next() {
		var u rawUser
		if err = rows.Scan(&u.id, &u.displayName, &u.username); err != nil {
			rows.Close()
			return nil, err
		}
		candidates = append(candidates, u)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	scope := permissionScope{
		project:      doc.project,
		organization: p.OrganizationId,
		space:        doc.space,
		document:     doc.id,
		spaceMode:    doc.spaceMode,
		documentMode: doc.docMode,
		archived:     p.Lifecycle == "archived" || doc.projectArchived || doc.spaceArchived,
	}
	items := make([]coreapi.DocumentAnnotationMentionCandidate, 0, min(limit, len(candidates)))
	for _, u := range candidates {
		view, _, err := s.permissionViewFor(scope, u.id)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(view.Actions, coreapi.PermissionAction("read")) {
			continue
		}
		uName := nullable.NewNullNullable[coreapi.Username]()
		if u.username != nil && *u.username != "" {
			uName = nullable.NewNullableWithValue(coreapi.Username(*u.username))
		}
		items = append(items, coreapi.DocumentAnnotationMentionCandidate{
			UserId:      u.id,
			DisplayName: u.displayName,
			Username:    uName,
		})
		if len(items) >= limit {
			break
		}
	}
	return &projectResponse{
		status: http.StatusOK,
		body:   coreapi.DocumentAnnotationMentionCandidateList{Items: items},
	}, nil
}

type annotationInboxCursor struct {
	LastActivityAtUnixMicro int64  `json:"t"`
	ThreadID                string `json:"id"`
	ProjectID               string `json:"p"`
	Limit                   int    `json:"l"`
	Scope                   string `json:"s"`
	Status                  string `json:"st"`
	UnreadOnly              bool   `json:"u"`
	Principal               string `json:"pr"`
	PermissionGeneration    int64  `json:"g"`
}

func encodeAnnotationInboxCursor(c annotationInboxCursor) string {
	b, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(b)
}

func decodeAnnotationInboxCursor(token string) (annotationInboxCursor, bool) {
	var c annotationInboxCursor
	if len(token) < 1 || len(token) > 2048 {
		return c, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return c, false
	}
	if json.Unmarshal(raw, &c) != nil || c.ThreadID == "" || c.ProjectID == "" {
		return c, false
	}
	return c, true
}

func formatInboxExcerpt(body string) string {
	collapsed := truncateRunes(body, 300)
	if collapsed == "" {
		collapsed = truncateRunes(strings.TrimSpace(body), 300)
	}
	return collapsed
}

func (s *projectSession) readableProjectDocumentSet(projectID string) (map[string]bool, []string, error) {
	rows, err := s.tx.Query(s.ctx, selectDocument+` WHERE d.project_id=$1 AND d.deleted_at IS NULL`, projectID, s.principal)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	readable := map[string]bool{}
	var ids []string
	for rows.Next() {
		doc, e := scanDocument(rows)
		if e != nil {
			return nil, nil, e
		}
		if slices.Contains(actionsFor(doc.role()), coreapi.PermissionAction("read")) {
			readable[doc.id] = true
			ids = append(ids, doc.id)
		}
	}
	return readable, ids, rows.Err()
}

func (s *projectSession) projectUnreadMentionCount(projectID string, readable map[string]bool) (int, error) {
	if len(readable) == 0 {
		return 0, nil
	}
	rows, err := s.tx.Query(s.ctx, `SELECT m.document_id, count(*)
 FROM document_annotation_mentions m
 JOIN document_annotation_comments c ON c.id=m.comment_id
 JOIN document_annotation_threads t ON t.id=m.thread_id
 JOIN documents d ON d.id=t.document_id
 JOIN document_variants dv ON dv.document_id=t.document_id AND dv.locale=t.locale
 WHERE m.project_id=$1 AND m.mentioned_user_id=$2 AND m.read_at IS NULL
   AND t.deleted_at IS NULL AND c.deleted_at IS NULL AND d.deleted_at IS NULL AND dv.deleted_at IS NULL
 GROUP BY m.document_id`, projectID, s.principal)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	total := 0
	for rows.Next() {
		var docID string
		var cnt int
		if err = rows.Scan(&docID, &cnt); err != nil {
			return 0, err
		}
		if readable[docID] {
			total += cnt
		}
	}
	return total, rows.Err()
}

func (s *projectSession) listProjectAnnotationInbox(projectID string, q url.Values) (*projectResponse, error) {
	if !idPattern.MatchString(projectID) {
		return problem("MALFORMED_REQUEST"), nil
	}
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	scope := "mentioned"
	if q.Has("scope") {
		scope = q.Get("scope")
		if scope != "mentioned" && scope != "participating" && scope != "all_open" {
			return problem("MALFORMED_REQUEST"), nil
		}
	}
	statusFilter := "all"
	if scope == "all_open" {
		statusFilter = "open"
	}
	if q.Has("status") {
		statusFilter = q.Get("status")
		if statusFilter != "open" && statusFilter != "resolved" && statusFilter != "all" {
			return problem("MALFORMED_REQUEST"), nil
		}
	}
	unreadOnly := false
	if q.Has("unreadOnly") {
		switch q.Get("unreadOnly") {
		case "true":
			unreadOnly = true
		case "false":
			unreadOnly = false
		default:
			return problem("MALFORMED_REQUEST"), nil
		}
	}
	limit := 50
	if q.Has("limit") {
		parsed, err := strconv.Atoi(q.Get("limit"))
		if err != nil || parsed < 1 || parsed > 100 {
			return problem("MALFORMED_REQUEST"), nil
		}
		limit = parsed
	}

	var generation int64
	if err = s.tx.QueryRow(s.ctx, `SELECT permission_generation FROM organizations WHERE id=$1`, p.OrganizationId).Scan(&generation); err != nil {
		return nil, err
	}

	var curTime *time.Time
	curID := ""
	if q.Has("cursor") {
		cur, ok := decodeAnnotationInboxCursor(q.Get("cursor"))
		if !ok || cur.ProjectID != projectID || cur.Limit != limit || cur.Scope != scope || cur.Status != statusFilter || cur.UnreadOnly != unreadOnly || cur.Principal != s.principal || cur.PermissionGeneration != generation {
			return problem("INVALID_CURSOR"), nil
		}
		t := time.UnixMicro(cur.LastActivityAtUnixMicro).UTC()
		curTime = &t
		curID = cur.ThreadID
	}

	readable, readableIDs, err := s.readableProjectDocumentSet(projectID)
	if err != nil {
		return nil, err
	}
	totalUnread, err := s.projectUnreadMentionCount(projectID, readable)
	if err != nil {
		return nil, err
	}
	if len(readableIDs) == 0 || (scope == "all_open" && statusFilter == "resolved") {
		return &projectResponse{
			status: http.StatusOK,
			body: coreapi.AnnotationInboxList{
				Items:              []coreapi.AnnotationInboxItem{},
				NextCursor:         nullable.NewNullNullable[coreapi.CursorToken](),
				UnreadMentionCount: totalUnread,
			},
		}, nil
	}

	effectiveStatus := statusFilter
	if scope == "all_open" {
		effectiveStatus = "open"
	}

	rows, err := s.tx.Query(s.ctx, `SELECT
 t.id, t.project_id, d.space_id, sp.name, t.document_id, COALESCE(NULLIF(btrim(wc.title),''), d.id),
 t.locale, t.status, t.anchor_payload,
 lc.id, lc.body, lc.author_user_id,
 t.last_activity_at,
 (SELECT count(*) FROM document_annotation_mentions m
   JOIN document_annotation_comments mc ON mc.id=m.comment_id
   WHERE m.thread_id=t.id AND m.mentioned_user_id=$2 AND m.read_at IS NULL AND mc.deleted_at IS NULL) AS unread_cnt
 FROM document_annotation_threads t
 JOIN documents d ON d.id=t.document_id
 JOIN spaces sp ON sp.id=d.space_id
 JOIN document_variants dv ON dv.document_id=t.document_id AND dv.locale=t.locale
 LEFT JOIN document_working_copies wc ON wc.document_id=t.document_id AND wc.locale=t.locale
 JOIN LATERAL (
   SELECT c.id, c.body, c.author_user_id
   FROM document_annotation_comments c
   WHERE c.thread_id=t.id AND c.deleted_at IS NULL
   ORDER BY c.created_at DESC, c.id DESC
   LIMIT 1
 ) lc ON true
 WHERE t.project_id=$1
   AND t.document_id = ANY($3)
   AND t.deleted_at IS NULL AND d.deleted_at IS NULL AND dv.deleted_at IS NULL
   AND ($4='all' OR t.status=$4)
   AND (
     ($5='mentioned' AND EXISTS (
       SELECT 1 FROM document_annotation_mentions m
       JOIN document_annotation_comments mc ON mc.id=m.comment_id
       WHERE m.thread_id=t.id AND m.mentioned_user_id=$2 AND mc.deleted_at IS NULL
     ))
     OR ($5='participating' AND (
       t.created_by_user_id=$2
       OR EXISTS (
         SELECT 1 FROM document_annotation_comments pc
         WHERE pc.thread_id=t.id AND pc.author_user_id=$2 AND pc.deleted_at IS NULL
       )
       OR EXISTS (
         SELECT 1 FROM document_annotation_mentions m
         JOIN document_annotation_comments mc ON mc.id=m.comment_id
         WHERE m.thread_id=t.id AND m.mentioned_user_id=$2 AND mc.deleted_at IS NULL
       )
     ))
     OR ($5='all_open' AND t.status='open')
   )
   AND (NOT $6 OR EXISTS (
     SELECT 1 FROM document_annotation_mentions m
     JOIN document_annotation_comments mc ON mc.id=m.comment_id
     WHERE m.thread_id=t.id AND m.mentioned_user_id=$2 AND m.read_at IS NULL AND mc.deleted_at IS NULL
   ))
   AND ($7::timestamptz IS NULL OR t.last_activity_at < $7 OR (t.last_activity_at = $7 AND t.id < $8))
 ORDER BY t.last_activity_at DESC, t.id DESC
 LIMIT $9`,
		projectID, s.principal, readableIDs, effectiveStatus, scope, unreadOnly, curTime, curID, limit+1)
	if err != nil {
		return nil, err
	}

	type rawInboxRow struct {
		threadID        string
		projectID       string
		spaceID         string
		spaceName       string
		documentID      string
		documentTitle   string
		locale          string
		status          string
		anchorPayload   []byte
		latestCommentID string
		latestBody      string
		latestAuthorID  *string
		lastActivityAt  time.Time
		unreadCount     int
	}
	var rawItems []rawInboxRow
	var authorIDs []string
	for rows.Next() {
		var r rawInboxRow
		if err = rows.Scan(&r.threadID, &r.projectID, &r.spaceID, &r.spaceName, &r.documentID, &r.documentTitle,
			&r.locale, &r.status, &r.anchorPayload,
			&r.latestCommentID, &r.latestBody, &r.latestAuthorID,
			&r.lastActivityAt, &r.unreadCount); err != nil {
			rows.Close()
			return nil, err
		}
		rawItems = append(rawItems, r)
		if r.latestAuthorID != nil {
			authorIDs = append(authorIDs, *r.latestAuthorID)
		}
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	hasMore := false
	if len(rawItems) > limit {
		hasMore = true
		rawItems = rawItems[:limit]
	}

	users, err := s.loadUserSummaries(authorIDs)
	if err != nil {
		return nil, err
	}

	items := make([]coreapi.AnnotationInboxItem, 0, len(rawItems))
	for _, r := range rawItems {
		anchor, err := decodeAnnotationAnchor(r.anchorPayload)
		if err != nil {
			return nil, err
		}
		items = append(items, coreapi.AnnotationInboxItem{
			ThreadId:             r.threadID,
			ProjectId:            r.projectID,
			SpaceId:              r.spaceID,
			SpaceName:            r.spaceName,
			DocumentId:           r.documentID,
			DocumentTitle:        truncateRunes(r.documentTitle, 200),
			Locale:               r.locale,
			Status:               coreapi.DocumentAnnotationThreadStatus(r.status),
			Anchor:               anchor,
			LatestCommentId:      r.latestCommentID,
			LatestCommentExcerpt: formatInboxExcerpt(r.latestBody),
			LatestCommentAuthor:  nullableUserSummary(r.latestAuthorID, users),
			LatestActivityAt:     r.lastActivityAt.UTC(),
			Unread:               r.unreadCount > 0,
			UnreadMentionCount:   r.unreadCount,
		})
	}

	next := nullable.NewNullNullable[coreapi.CursorToken]()
	if hasMore && len(rawItems) > 0 {
		last := rawItems[len(rawItems)-1]
		token := encodeAnnotationInboxCursor(annotationInboxCursor{
			LastActivityAtUnixMicro: last.lastActivityAt.UTC().UnixMicro(),
			ThreadID:                last.threadID,
			ProjectID:               projectID,
			Limit:                   limit,
			Scope:                   scope,
			Status:                  statusFilter,
			UnreadOnly:              unreadOnly,
			Principal:               s.principal,
			PermissionGeneration:    generation,
		})
		next = nullable.NewNullableWithValue(coreapi.CursorToken(token))
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.AnnotationInboxList{
			Items:              items,
			NextCursor:         next,
			UnreadMentionCount: totalUnread,
		},
	}, nil
}

func (s *projectSession) markProjectAnnotationInboxRead(projectID string) (*projectResponse, error) {
	_, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	for k := range body {
		if k != "threadIds" && k != "markAll" {
			return invalid(""), nil
		}
	}
	markAll := false
	if rawMarkAll, hasMarkAll := body["markAll"]; hasMarkAll {
		parsed, reject := parseStrictBool(rawMarkAll, "/markAll")
		if reject != nil {
			return reject, nil
		}
		markAll = parsed
	}
	var threadIDs []string
	hasThreadIDs := false
	if rawIDs, ok := body["threadIds"]; ok {
		hasThreadIDs = true
		if rawIDs == nil || string(rawIDs) == "null" {
			return invalid("/threadIds"), nil
		}
		var rawList []json.RawMessage
		if json.Unmarshal(rawIDs, &rawList) != nil || len(rawList) < 1 || len(rawList) > 100 {
			return invalid("/threadIds"), nil
		}
		seen := make(map[string]bool, len(rawList))
		threadIDs = make([]string, 0, len(rawList))
		for _, item := range rawList {
			tid, reject := parseStrictString(item, "/threadIds")
			if reject != nil || !idPattern.MatchString(tid) || seen[tid] {
				return invalid("/threadIds"), nil
			}
			seen[tid] = true
			threadIDs = append(threadIDs, tid)
		}
	}

	readable, readableIDs, err := s.readableProjectDocumentSet(projectID)
	if err != nil {
		return nil, err
	}
	markedCount := 0
	if len(readableIDs) > 0 {
		if markAll {
			tag, err := s.tx.Exec(s.ctx, `UPDATE document_annotation_mentions m
 SET read_at=clock_timestamp()
 FROM document_annotation_comments c, document_annotation_threads t, documents d, document_variants dv
 WHERE m.comment_id=c.id AND m.thread_id=t.id AND d.id=t.document_id AND dv.document_id=t.document_id AND dv.locale=t.locale
   AND m.project_id=$1 AND m.mentioned_user_id=$2 AND m.read_at IS NULL
   AND t.document_id = ANY($3)
   AND t.deleted_at IS NULL AND c.deleted_at IS NULL AND d.deleted_at IS NULL AND dv.deleted_at IS NULL`,
				projectID, s.principal, readableIDs)
			if err != nil {
				return nil, err
			}
			markedCount = int(tag.RowsAffected())
		} else if hasThreadIDs {
			tag, err := s.tx.Exec(s.ctx, `UPDATE document_annotation_mentions m
 SET read_at=clock_timestamp()
 FROM document_annotation_comments c, document_annotation_threads t, documents d, document_variants dv
 WHERE m.comment_id=c.id AND m.thread_id=t.id AND d.id=t.document_id AND dv.document_id=t.document_id AND dv.locale=t.locale
   AND m.project_id=$1 AND m.mentioned_user_id=$2 AND m.read_at IS NULL
   AND m.thread_id = ANY($3) AND t.document_id = ANY($4)
   AND t.deleted_at IS NULL AND c.deleted_at IS NULL AND d.deleted_at IS NULL AND dv.deleted_at IS NULL`,
				projectID, s.principal, threadIDs, readableIDs)
			if err != nil {
				return nil, err
			}
			markedCount = int(tag.RowsAffected())
		}
	}

	remaining, err := s.projectUnreadMentionCount(projectID, readable)
	if err != nil {
		return nil, err
	}
	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.MarkProjectAnnotationInboxReadResponse{
			MarkedCount:        markedCount,
			UnreadMentionCount: remaining,
		},
	}, nil
}
