package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

func TestDocumentAnnotationsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run with DOCFABRIC_CORE_INTEGRATION=1 for real PostgreSQL + HTTP integration")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}

	exec(`INSERT INTO organizations(id,name) VALUES('anno','Annotations Org'),('annfo','Annotations Foreign Org');
 INSERT INTO users(id,display_name,username,status) VALUES
  ('ann_aa','Ann Admin','annadmin','active'),
  ('ann_ar','Ann Reviewer','annreviewer','active'),
  ('ann_ae','Ann Editor','anneditor','active'),
  ('ann_av','Ann Viewer','annviewer','active'),
  ('ann_av2','Ann Viewer Two','annviewer2','active'),
  ('ann_adis','Ann Disabled','anndisabled','disabled'),
  ('ann_anon','Ann Outsider','annoutsider','active'),
  ('ann_af','Ann Foreign','annforeign','active');
 INSERT INTO organization_memberships VALUES
  ('anno','ann_aa','administrator'),
  ('anno','ann_ar','reviewer'),
  ('anno','ann_ae','editor'),
  ('anno','ann_av','viewer'),
  ('anno','ann_av2','viewer'),
  ('anno','ann_adis','viewer'),
  ('anno','ann_anon','viewer'),
  ('annfo','ann_af','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('annp','anno','Annotations Project','en-US','apm1'),
  ('annpa','anno','Archived Annotations Project','en-US','apm2'),
  ('annfp','annfo','Foreign Annotations Project','en-US','apm3');
 INSERT INTO project_memberships VALUES
  ('annp','ann_aa','administrator'),
  ('annp','ann_ar','reviewer'),
  ('annp','ann_ae','editor'),
  ('annp','ann_av','viewer'),
  ('annp','ann_av2','viewer'),
  ('annp','ann_adis','viewer'),
  ('annpa','ann_aa','administrator'),
  ('annpa','ann_av','viewer'),
  ('annfp','ann_af','administrator');
 INSERT INTO spaces(id,project_id,name,default_locale,permission_mode) VALUES
  ('anns','annp','Main Space','en-US','inherit'),
  ('annsr','annp','Restricted Space','en-US','restricted'),
  ('annsa','annp','Archiveable Space','en-US','inherit'),
  ('annspa','annpa','Archived Project Space','en-US','inherit');
 INSERT INTO space_role_grants(space_id,user_id,role) VALUES('annsr','ann_ae','editor');`)

	tokens := map[string]string{}
	for _, u := range []string{"ann_aa", "ann_ar", "ann_ae", "ann_av", "ann_av2", "ann_adis", "ann_anon", "ann_af"} {
		token := "ann-token-" + u + strings.Repeat("x", 36)
		tokens[u] = token
		sum := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`,
			hex.EncodeToString(sum[:]), u)
	}

	srv := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer srv.Close()
	client := &http.Client{Timeout: 15 * time.Second}

	matchAnnotationOperation := func(method, route string) string {
		trimmed := strings.Trim(route, "/")
		seg := strings.Split(trimmed, "/")
		switch {
		case len(seg) == 3 && seg[0] == "documents" && seg[2] == "annotation-threads" && method == "GET":
			return "listDocumentAnnotationThreads"
		case len(seg) == 3 && seg[0] == "documents" && seg[2] == "annotation-threads" && method == "POST":
			return "createDocumentAnnotationThread"
		case len(seg) == 4 && seg[0] == "documents" && seg[2] == "annotation-threads" && method == "GET":
			return "getDocumentAnnotationThread"
		case len(seg) == 4 && seg[0] == "documents" && seg[2] == "annotation-threads" && method == "DELETE":
			return "deleteDocumentAnnotationThread"
		case len(seg) == 5 && seg[0] == "documents" && seg[2] == "annotation-threads" && seg[4] == "comments" && method == "POST":
			return "createDocumentAnnotationComment"
		case len(seg) == 6 && seg[0] == "documents" && seg[2] == "annotation-threads" && seg[4] == "comments" && method == "PATCH":
			return "updateDocumentAnnotationComment"
		case len(seg) == 6 && seg[0] == "documents" && seg[2] == "annotation-threads" && seg[4] == "comments" && method == "DELETE":
			return "deleteDocumentAnnotationComment"
		case len(seg) == 5 && seg[0] == "documents" && seg[2] == "annotation-threads" && seg[4] == "resolve" && method == "POST":
			return "resolveDocumentAnnotationThread"
		case len(seg) == 5 && seg[0] == "documents" && seg[2] == "annotation-threads" && seg[4] == "reopen" && method == "POST":
			return "reopenDocumentAnnotationThread"
		case len(seg) == 3 && seg[0] == "documents" && seg[2] == "annotation-mention-candidates" && method == "GET":
			return "listDocumentAnnotationMentionCandidates"
		case len(seg) == 4 && seg[0] == "projects" && seg[2] == "annotations" && seg[3] == "inbox" && method == "GET":
			return "listProjectAnnotationInbox"
		case len(seg) == 5 && seg[0] == "projects" && seg[2] == "annotations" && seg[3] == "inbox" && seg[4] == "mark-read" && method == "POST":
			return "markProjectAnnotationInboxRead"
		default:
			return ""
		}
	}

	request := func(method, path, user string, body any, headers map[string]string) liveProjectResult {
		t.Helper()
		var payloadBytes []byte
		if body != nil {
			switch v := body.(type) {
			case string:
				payloadBytes = []byte(v)
			default:
				payloadBytes, _ = json.Marshal(v)
			}
		}
		req, e := http.NewRequest(method, srv.URL+"/api/v1"+path, bytes.NewReader(payloadBytes))
		if e != nil {
			t.Fatal(e)
		}
		if user != "" && tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		res, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		raw, e := io.ReadAll(res.Body)
		if e != nil {
			t.Fatal(e)
		}
		decoded := map[string]any{}
		if len(raw) > 0 {
			if e = json.Unmarshal(raw, &decoded); e != nil {
				t.Fatalf("%d %s: %s", res.StatusCode, path, raw)
			}
		}
		if res.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("missing no-store on %s %s", method, path)
		}

		route := strings.Split(path, "?")[0]
		operation := matchAnnotationOperation(method, route)
		if operation != "" && res.StatusCode < 500 {
			h := map[string]string{
				"cache-control": res.Header.Get("Cache-Control"),
			}
			for _, k := range []string{"Content-Type", "ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			var contractBody any = decoded
			if res.StatusCode == http.StatusNoContent || len(raw) == 0 {
				contractBody = nil
			}
			capture, _ := json.Marshal(map[string]any{
				"operationId": operation,
				"status":      res.StatusCode,
				"input":       map[string]any{"headers": h, "body": contractBody},
			})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: decoded, raw: raw, etag: res.Header.Get("ETag")}
	}

	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want status %d code %q, got %d: %s", status, code, r.status, r.raw)
		}
	}

	kdocPara := func(id, text string) map[string]any {
		return map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{
					"type": "paragraph",
					"id":   id,
					"content": []any{
						map[string]any{"type": "text", "text": text},
					},
				},
			},
		}
	}

	keySeq := 0
	nextKey := func(label string) string {
		keySeq++
		return fmt.Sprintf("ann-idem-%03d-%s-00000001", keySeq, label)
	}

	createDoc := func(space, title string) string {
		res := request("POST", "/spaces/"+space+"/documents", "ann_ae", map[string]any{
			"locale":   "en-US",
			"title":    title,
			"audience": "Internal",
			"body":     kdocPara("b1", "Hello annotation world"),
		}, map[string]string{"Idempotency-Key": nextKey("doc")})
		want(res, 201, "")
		return res.body["documentId"].(string)
	}

	// Create documents across scopes.
	doc1 := createDoc("anns", "Primary Annotated Doc")
	// Add zh-CN variant to doc1.
	res := request("POST", "/documents/"+doc1+"/variants", "ann_ae", map[string]any{
		"locale":   "zh-CN",
		"title":    "主批注文档",
		"audience": "Internal",
		"body":     kdocPara("bzh1", "你好批注世界"),
	}, map[string]string{"Idempotency-Key": nextKey("var")})
	want(res, 201, "")

	// Create a revision on doc1 en-US so revision anchorContext is authentic.
	wcBefore := request("GET", "/documents/"+doc1+"/draft?locale=en-US", "ann_ae", nil, nil)
	want(wcBefore, 200, "")
	revRes := request("POST", "/documents/"+doc1+"/revisions?locale=en-US", "ann_ae", map[string]any{
		"expectedApprovedRevision":   nil,
		"expectedWorkingCopyVersion": wcBefore.body["workingCopyVersion"],
	}, map[string]string{"Idempotency-Key": nextKey("rev")})
	want(revRes, 201, "")

	docRestricted := createDoc("annsr", "Restricted Doc")
	docArchived := createDoc("annsa", "Archived Space Doc")
	docRevoke := createDoc("anns", "Revokable Doc")
	docTrash := createDoc("anns", "Trashable Doc")

	// Create custom-permission doc in space `as` where viewer `av` loses read.
	docCustom := createDoc("anns", "Custom ACL Doc")
	permGet := request("GET", "/projects/annp/permissions?documentId="+docCustom, "ann_aa", nil, nil)
	want(permGet, 200, "")
	permGrant := request("PUT", "/projects/annp/permissions?documentId="+docCustom, "ann_aa", map[string]any{
		"userId": "ann_ae",
		"role":   "editor",
	}, map[string]string{"If-Match": permGet.etag})
	want(permGrant, 200, "")
	permMode := request("PUT", "/projects/annp/permissions?documentId="+docCustom, "ann_aa", map[string]any{
		"mode": "custom",
	}, map[string]string{"If-Match": permGrant.etag})
	want(permMode, 200, "")

	// Create document inside archived project `apa` BEFORE archiving `apa`.
	docArchivedProjRes := request("POST", "/spaces/annspa/documents", "ann_aa", map[string]any{
		"locale":   "en-US",
		"title":    "Archived Project Doc",
		"audience": "Internal",
		"body":     kdocPara("ba1", "Archived proj doc"),
	}, map[string]string{"Idempotency-Key": nextKey("archived-proj-doc")})
	want(docArchivedProjRes, 201, "")
	docArchivedProj := docArchivedProjRes.body["documentId"].(string)

	// Record outbox_events and core_change_audit baselines AFTER document setup.
	baselineOutbox := count(`SELECT count(*) FROM outbox_events`)
	baselineAudit := count(`SELECT count(*) FROM core_change_audit`)
	baselineDocETag := request("GET", "/documents/"+doc1, "ann_ae", nil, nil).etag
	baselineDraftETag := request("GET", "/documents/"+doc1+"/draft?locale=en-US", "ann_ae", nil, nil).etag
	baselineRevCount := count(`SELECT count(*) FROM document_revisions WHERE document_id=$1`, doc1)

	// 1. Unauthenticated & 404 masking across non-members / foreign org / restricted / custom.
	want(request("GET", "/documents/"+doc1+"/annotation-threads?locale=en-US", "", nil, nil), 401, "UNAUTHENTICATED")
	want(request("GET", "/documents/"+doc1+"/annotation-threads?locale=en-US", "ann_anon", nil, nil), 404, "NOT_FOUND")
	want(request("GET", "/documents/"+doc1+"/annotation-threads?locale=en-US", "ann_af", nil, nil), 404, "NOT_FOUND")
	want(request("GET", "/documents/nonexistent-doc/annotation-threads?locale=en-US", "ann_aa", nil, nil), 404, "NOT_FOUND")
	want(request("GET", "/documents/"+docRestricted+"/annotation-threads?locale=en-US", "ann_av", nil, nil), 404, "NOT_FOUND")
	want(request("GET", "/documents/"+docCustom+"/annotation-threads?locale=en-US", "ann_av", nil, nil), 404, "NOT_FOUND")
	want(request("GET", "/documents/"+doc1+"/annotation-threads?locale=fr-FR", "ann_av", nil, nil), 404, "NOT_FOUND")
	want(request("GET", "/documents/"+doc1+"/annotation-threads?locale=en-US&unknown=1", "ann_av", nil, nil), 400, "MALFORMED_REQUEST")
	want(request("GET", "/documents/"+doc1+"/annotation-threads", "ann_av", nil, nil), 400, "MALFORMED_REQUEST")

	// 2. Mention candidates security & filtering.
	candsRes := request("GET", "/documents/"+doc1+"/annotation-mention-candidates", "ann_av", nil, nil)
	want(candsRes, 200, "")
	cands := candsRes.body["items"].([]any)
	candIDs := map[string]bool{}
	for _, item := range cands {
		candIDs[item.(map[string]any)["userId"].(string)] = true
	}
	if !candIDs["ann_aa"] || !candIDs["ann_ar"] || !candIDs["ann_ae"] || !candIDs["ann_av"] || !candIDs["ann_av2"] {
		t.Fatalf("expected active readable members in candidates, got %v", candIDs)
	}
	if candIDs["ann_adis"] || candIDs["ann_anon"] || candIDs["ann_af"] {
		t.Fatalf("disabled/non-project/foreign user leaked into mention candidates: %v", candIDs)
	}
	filteredCands := request("GET", "/documents/"+doc1+"/annotation-mention-candidates?q=viewer&limit=1", "ann_av", nil, nil)
	want(filteredCands, 200, "")
	if len(filteredCands.body["items"].([]any)) != 1 {
		t.Fatalf("expected 1 filtered candidate, got %s", filteredCands.raw)
	}
	// Custom doc mention candidates only include admin + explicit doc editor.
	customCands := request("GET", "/documents/"+docCustom+"/annotation-mention-candidates", "ann_ae", nil, nil)
	want(customCands, 200, "")
	customIDs := map[string]bool{}
	for _, item := range customCands.body["items"].([]any) {
		customIDs[item.(map[string]any)["userId"].(string)] = true
	}
	if !customIDs["ann_aa"] || !customIDs["ann_ae"] || customIDs["ann_av"] || customIDs["ann_ar"] {
		t.Fatalf("unexpected custom doc candidates: %v", customIDs)
	}

	// 3. Mention validation (422 ANNOTATION_MENTION_FORBIDDEN) & malformed payload checks.
	textAnchor := map[string]any{
		"kind":         "text_range",
		"startBlockId": "b1",
		"endBlockId":   "b1",
		"exactText":    "annotation",
		"prefix":       "Hello ",
		"suffix":       " world",
		"startOffset":  6,
		"endOffset":    16,
	}
	want(request("POST", "/documents/"+doc1+"/annotation-threads", "ann_av", map[string]any{
		"locale":           "en-US",
		"anchor":           textAnchor,
		"body":             "Ping disabled and outsider",
		"mentionedUserIds": []string{"ann_adis", "ann_anon", "ann_af"},
	}, map[string]string{"Idempotency-Key": nextKey("mforb")}), 422, "ANNOTATION_MENTION_FORBIDDEN")

	want(request("POST", "/documents/"+docCustom+"/annotation-threads", "ann_ae", map[string]any{
		"locale":           "en-US",
		"anchor":           textAnchor,
		"body":             "Cannot mention viewer on custom doc",
		"mentionedUserIds": []string{"ann_av"},
	}, map[string]string{"Idempotency-Key": nextKey("mcustom")}), 422, "ANNOTATION_MENTION_FORBIDDEN")

	want(request("POST", "/documents/"+doc1+"/annotation-threads", "ann_av", map[string]any{
		"locale": "en-US",
		"anchor": map[string]any{"kind": "line", "blockId": "b1"},
		"body":   "Bad anchor",
	}, map[string]string{"Idempotency-Key": nextKey("badanchor")}), 422, "VALIDATION_FAILED")

	// 4. Viewer creates text_range thread + 24h Idempotency-Key replay & reuse conflict.
	tKey := nextKey("t1")
	tPayload := map[string]any{
		"locale":           "en-US",
		"anchor":           textAnchor,
		"anchorContext":    map[string]any{"source": "working_copy", "revisionNumber": nil},
		"body":             "Please review @annviewer2",
		"mentionedUserIds": []string{"ann_av2", "ann_ae"},
	}
	t1Create := request("POST", "/documents/"+doc1+"/annotation-threads", "ann_av", tPayload, map[string]string{"Idempotency-Key": tKey})
	want(t1Create, 201, "")
	thread1ID := t1Create.body["threadId"].(string)
	if !strings.HasPrefix(thread1ID, "at_") {
		t.Fatalf("expected at_ threadId prefix, got %q", thread1ID)
	}
	comments1 := t1Create.body["comments"].([]any)
	rootComment := comments1[0].(map[string]any)
	rootCommentID := rootComment["commentId"].(string)
	if !strings.HasPrefix(rootCommentID, "ac_") || rootComment["isRoot"] != true {
		t.Fatalf("unexpected root comment: %v", rootComment)
	}
	if rootComment["canEdit"] != true || rootComment["canDelete"] != false {
		t.Fatalf("unexpected root comment flags: %v", rootComment)
	}
	if t1Create.body["canResolve"] != true || t1Create.body["canReopen"] != false || t1Create.body["canDelete"] != true {
		t.Fatalf("unexpected thread flags for creator viewer: %s", t1Create.raw)
	}

	// Exact idempotency replay returns 201 with same threadId & ETag.
	t1Replay := request("POST", "/documents/"+doc1+"/annotation-threads", "ann_av", tPayload, map[string]string{"Idempotency-Key": tKey})
	want(t1Replay, 201, "")
	if t1Replay.body["threadId"] != thread1ID || t1Replay.etag != t1Create.etag {
		t.Fatalf("idempotency replay mismatch: %s vs %s", t1Replay.raw, t1Create.raw)
	}
	// Key reused with different payload -> 409 IDEMPOTENCY_KEY_REUSED.
	want(request("POST", "/documents/"+doc1+"/annotation-threads", "ann_av", map[string]any{
		"locale": "en-US",
		"anchor": textAnchor,
		"body":   "Mutated payload on same key",
	}, map[string]string{"Idempotency-Key": tKey}), 409, "IDEMPOTENCY_KEY_REUSED")

	// Editor creates block thread on zh-CN with revision anchorContext.
	zhThread := request("POST", "/documents/"+doc1+"/annotation-threads", "ann_ae", map[string]any{
		"locale": "zh-CN",
		"anchor": map[string]any{
			"kind":      "block",
			"blockId":   "bzh1",
			"blockType": "paragraph",
			"excerpt":   "你好批注世界",
		},
		"anchorContext":    map[string]any{"source": "revision", "revisionNumber": 1},
		"body":             "中文语种独立线程",
		"mentionedUserIds": []string{"ann_av"},
	}, map[string]string{"Idempotency-Key": nextKey("zh")})
	want(zhThread, 201, "")
	zhThreadID := zhThread.body["threadId"].(string)

	// Verify KDoc / Document / WorkingCopy ETags & Revisions were NOT touched!
	if got := request("GET", "/documents/"+doc1, "ann_ae", nil, nil).etag; got != baselineDocETag {
		t.Fatalf("document ETag changed after annotations: %s vs %s", got, baselineDocETag)
	}
	if got := request("GET", "/documents/"+doc1+"/draft?locale=en-US", "ann_ae", nil, nil).etag; got != baselineDraftETag {
		t.Fatalf("working copy ETag changed after annotations: %s vs %s", got, baselineDraftETag)
	}
	if got := count(`SELECT count(*) FROM document_revisions WHERE document_id=$1`, doc1); got != baselineRevCount {
		t.Fatalf("revision count changed: %d vs %d", got, baselineRevCount)
	}

	// Verify locale isolation on listDocumentAnnotationThreads.
	enList := request("GET", "/documents/"+doc1+"/annotation-threads?locale=en-US&status=open", "ann_av2", nil, nil)
	want(enList, 200, "")
	if int(enList.body["openCount"].(float64)) != 1 || len(enList.body["items"].([]any)) != 1 {
		t.Fatalf("unexpected en-US list: %s", enList.raw)
	}
	// Check av2 (non-creator viewer) cannot resolve/delete av's thread via flags & endpoints.
	enItem := enList.body["items"].([]any)[0].(map[string]any)
	if enItem["canResolve"] != false || enItem["canDelete"] != false {
		t.Fatalf("foreign viewer should not see canResolve/canDelete=true: %v", enItem)
	}
	want(request("POST", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/resolve", "ann_av2", nil, nil), 403, "FORBIDDEN")
	want(request("POST", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/reopen", "ann_av2", nil, nil), 403, "FORBIDDEN")
	want(request("DELETE", "/documents/"+doc1+"/annotation-threads/"+thread1ID, "ann_av2", nil, nil), 403, "FORBIDDEN")

	// 5. Foreign viewer av2 replies to thread1 + idempotency.
	cKey := nextKey("c1")
	cPayload := map[string]any{
		"body":             "Viewer reply @annviewer",
		"mentionedUserIds": []string{"ann_av"},
	}
	c1Create := request("POST", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments", "ann_av2", cPayload, map[string]string{"Idempotency-Key": cKey})
	want(c1Create, 201, "")
	replyID := c1Create.body["commentId"].(string)
	replyETag := c1Create.etag
	c1Replay := request("POST", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments", "ann_av2", cPayload, map[string]string{"Idempotency-Key": cKey})
	want(c1Replay, 201, "")
	if c1Replay.body["commentId"] != replyID {
		t.Fatalf("comment idempotency replay mismatch: %s vs %s", c1Replay.raw, c1Create.raw)
	}
	want(request("POST", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments", "ann_av2", map[string]any{
		"body": "Different reply body",
	}, map[string]string{"Idempotency-Key": cKey}), 409, "IDEMPOTENCY_KEY_REUSED")

	// 6. Edit / delete comment permissions, If-Match 428/400/412, root comment 409.
	want(request("PATCH", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments/"+replyID, "ann_av", map[string]any{
		"body": "Viewer cannot edit others reply",
	}, map[string]string{"If-Match": replyETag}), 403, "FORBIDDEN")
	want(request("DELETE", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments/"+replyID, "ann_av", nil, nil), 403, "FORBIDDEN")
	want(request("PATCH", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments/"+replyID, "ann_av2", map[string]any{
		"body": "Missing If-Match",
	}, nil), 428, "PRECONDITION_REQUIRED")
	want(request("PATCH", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments/"+replyID, "ann_av2", map[string]any{
		"body": "Weak If-Match",
	}, map[string]string{"If-Match": `W/` + replyETag}), 400, "MALFORMED_REQUEST")
	want(request("PATCH", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments/"+replyID, "ann_av2", map[string]any{
		"body": "Stale If-Match",
	}, map[string]string{"If-Match": `"stale-etag"`}), 412, "RESOURCE_CONFLICT")

	// Author edits reply cleanly -> ETag rotates & editedAt set.
	cEdit := request("PATCH", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments/"+replyID, "ann_av2", map[string]any{
		"body":             "Edited reply @annadmin",
		"mentionedUserIds": []string{"ann_aa"},
	}, map[string]string{"If-Match": replyETag})
	want(cEdit, 200, "")
	if cEdit.etag == replyETag || cEdit.body["editedAt"] == nil {
		t.Fatalf("expected rotated ETag and non-null editedAt: %s", cEdit.raw)
	}
	// Admin edits av2's reply -> 200 allowed.
	cAdminEdit := request("PATCH", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments/"+replyID, "ann_aa", map[string]any{
		"body":             "Admin moderated reply",
		"mentionedUserIds": []string{},
	}, map[string]string{"If-Match": cEdit.etag})
	want(cAdminEdit, 200, "")

	// Root comment cannot be deleted directly (both creator & administrator get 409 ANNOTATION_ROOT_COMMENT_UNDELETABLE).
	want(request("DELETE", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments/"+rootCommentID, "ann_av", nil, nil), 409, "ANNOTATION_ROOT_COMMENT_UNDELETABLE")
	want(request("DELETE", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments/"+rootCommentID, "ann_aa", nil, nil), 409, "ANNOTATION_ROOT_COMMENT_UNDELETABLE")

	// Reply comment soft-delete (with stale If-Match 412, then valid).
	want(request("DELETE", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments/"+replyID, "ann_av2", nil, map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
	want(request("DELETE", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/comments/"+replyID, "ann_av2", nil, map[string]string{"If-Match": cAdminEdit.etag}), 204, "")
	getAfterDel := request("GET", "/documents/"+doc1+"/annotation-threads/"+thread1ID, "ann_av", nil, nil)
	want(getAfterDel, 200, "")
	if int(getAfterDel.body["commentCount"].(float64)) != 1 || len(getAfterDel.body["comments"].([]any)) != 1 {
		t.Fatalf("expected commentCount=1 after reply soft-delete, got %s", getAfterDel.raw)
	}

	// 7. Resolve & Reopen (creator viewer & editor, ETag If-Match, idempotency).
	want(request("POST", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/resolve", "ann_av", nil, map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
	resolved := request("POST", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/resolve", "ann_av", nil, map[string]string{"If-Match": getAfterDel.etag})
	want(resolved, 200, "")
	if resolved.body["status"] != "resolved" || resolved.body["resolvedAt"] == nil || resolved.etag == getAfterDel.etag {
		t.Fatalf("unexpected resolve result: %s", resolved.raw)
	}
	// Idempotent resolve.
	resolvedAgain := request("POST", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/resolve", "ann_ae", nil, nil)
	want(resolvedAgain, 200, "")
	// Editor reopens thread.
	reopened := request("POST", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/reopen", "ann_ae", nil, map[string]string{"If-Match": resolved.etag})
	want(reopened, 200, "")
	if reopened.body["status"] != "open" || reopened.body["resolvedAt"] != nil {
		t.Fatalf("unexpected reopen result: %s", reopened.raw)
	}
	// Idempotent reopen.
	want(request("POST", "/documents/"+doc1+"/annotation-threads/"+thread1ID+"/reopen", "ann_ar", nil, nil), 200, "")

	// 8. Inbox, scopes, pagination, unread count, live permission revocation & mark-read.
	revThread := request("POST", "/documents/"+docRevoke+"/annotation-threads", "ann_ae", map[string]any{
		"locale":           "en-US",
		"anchor":           textAnchor,
		"body":             "Secret check @annviewer2",
		"mentionedUserIds": []string{"ann_av2"},
	}, map[string]string{"Idempotency-Key": nextKey("revt")})
	want(revThread, 201, "")
	revThreadID := revThread.body["threadId"].(string)

	inboxPage1 := request("GET", "/projects/annp/annotations/inbox?scope=mentioned&status=open&unreadOnly=true&limit=1", "ann_av2", nil, nil)
	want(inboxPage1, 200, "")
	if int(inboxPage1.body["unreadMentionCount"].(float64)) != 2 || len(inboxPage1.body["items"].([]any)) != 1 || inboxPage1.body["nextCursor"] == nil {
		t.Fatalf("expected 2 unread mentions and nextCursor on page 1: %s", inboxPage1.raw)
	}
	cursor1 := inboxPage1.body["nextCursor"].(string)
	inboxPage2 := request("GET", "/projects/annp/annotations/inbox?scope=mentioned&status=open&unreadOnly=true&limit=1&cursor="+cursor1, "ann_av2", nil, nil)
	want(inboxPage2, 200, "")
	if len(inboxPage2.body["items"].([]any)) != 1 || inboxPage2.body["nextCursor"] != nil {
		t.Fatalf("expected 1 item and null nextCursor on page 2: %s", inboxPage2.raw)
	}
	want(request("GET", "/projects/annp/annotations/inbox?cursor=bad_cursor_token", "ann_av2", nil, nil), 400, "INVALID_CURSOR")
	want(request("GET", "/projects/annp/annotations/inbox?scope=participating", "ann_av2", nil, nil), 200, "")
	want(request("GET", "/projects/annp/annotations/inbox?scope=all_open", "ann_av2", nil, nil), 200, "")

	// Live permission revocation: flip docRevoke to custom mode (av2 loses read!).
	revPermGet := request("GET", "/projects/annp/permissions?documentId="+docRevoke, "ann_aa", nil, nil)
	want(revPermGet, 200, "")
	revPermSet := request("PUT", "/projects/annp/permissions?documentId="+docRevoke, "ann_aa", map[string]any{"mode": "custom"}, map[string]string{"If-Match": revPermGet.etag})
	want(revPermSet, 200, "")

	// av2's inbox & unread count immediately drop to 1 (zero leak!), and thread GET returns 404.
	inboxAfterRevoke := request("GET", "/projects/annp/annotations/inbox?scope=mentioned", "ann_av2", nil, nil)
	want(inboxAfterRevoke, 200, "")
	if int(inboxAfterRevoke.body["unreadMentionCount"].(float64)) != 1 || len(inboxAfterRevoke.body["items"].([]any)) != 1 {
		t.Fatalf("expected revoked doc mention to disappear immediately: %s", inboxAfterRevoke.raw)
	}
	want(request("GET", "/documents/"+docRevoke+"/annotation-threads/"+revThreadID, "ann_av2", nil, nil), 404, "NOT_FOUND")
	// Marking revoked threadId read leaks 0.
	markHidden := request("POST", "/projects/annp/annotations/inbox/mark-read", "ann_av2", map[string]any{"threadIds": []string{revThreadID}}, nil)
	want(markHidden, 200, "")
	if int(markHidden.body["markedCount"].(float64)) != 0 {
		t.Fatalf("marking hidden thread read should mark 0, got %s", markHidden.raw)
	}
	// Restore docRevoke to inherit and mark specific thread + markAll.
	revPermRestore := request("PUT", "/projects/annp/permissions?documentId="+docRevoke, "ann_aa", map[string]any{"mode": "inherit"}, map[string]string{"If-Match": revPermSet.etag})
	want(revPermRestore, 200, "")
	markOne := request("POST", "/projects/annp/annotations/inbox/mark-read", "ann_av2", map[string]any{"threadIds": []string{revThreadID}}, nil)
	want(markOne, 200, "")
	if int(markOne.body["markedCount"].(float64)) != 1 || int(markOne.body["unreadMentionCount"].(float64)) != 1 {
		t.Fatalf("expected markedCount=1 unread=1, got %s", markOne.raw)
	}
	markAll := request("POST", "/projects/annp/annotations/inbox/mark-read", "ann_av2", map[string]any{"markAll": true}, nil)
	want(markAll, 200, "")
	if int(markAll.body["markedCount"].(float64)) != 1 || int(markAll.body["unreadMentionCount"].(float64)) != 0 {
		t.Fatalf("expected markedCount=1 unread=0, got %s", markAll.raw)
	}

	// 9. Archive freeze: archived Space & archived Project.
	archThread := request("POST", "/documents/"+docArchived+"/annotation-threads", "ann_av", map[string]any{
		"locale": "en-US",
		"anchor": textAnchor,
		"body":   "Before space archive",
	}, map[string]string{"Idempotency-Key": nextKey("prearch")})
	want(archThread, 201, "")
	archThreadID := archThread.body["threadId"].(string)
	archRootID := archThread.body["comments"].([]any)[0].(map[string]any)["commentId"].(string)

	want(request("POST", "/spaces/annsa/archive", "ann_aa", nil, map[string]string{"Idempotency-Key": nextKey("archspace")}), 200, "")
	// Reads & candidates remain allowed on archived space.
	want(request("GET", "/documents/"+docArchived+"/annotation-threads?locale=en-US", "ann_av", nil, nil), 200, "")
	want(request("GET", "/documents/"+docArchived+"/annotation-threads/"+archThreadID, "ann_av", nil, nil), 200, "")
	want(request("GET", "/documents/"+docArchived+"/annotation-mention-candidates", "ann_av", nil, nil), 200, "")
	// All writes return 409 ARCHIVED on archived space.
	want(request("POST", "/documents/"+docArchived+"/annotation-threads", "ann_av", map[string]any{
		"locale": "en-US",
		"anchor": textAnchor,
		"body":   "Blocked by archive",
	}, map[string]string{"Idempotency-Key": nextKey("archw1")}), 409, "ARCHIVED")
	want(request("POST", "/documents/"+docArchived+"/annotation-threads/"+archThreadID+"/comments", "ann_av", map[string]any{
		"body": "Blocked reply",
	}, map[string]string{"Idempotency-Key": nextKey("archw2")}), 409, "ARCHIVED")
	want(request("PATCH", "/documents/"+docArchived+"/annotation-threads/"+archThreadID+"/comments/"+archRootID, "ann_av", map[string]any{
		"body": "Blocked edit",
	}, map[string]string{"If-Match": `"any"`}), 409, "ARCHIVED")
	want(request("DELETE", "/documents/"+docArchived+"/annotation-threads/"+archThreadID+"/comments/"+archRootID, "ann_av", nil, nil), 409, "ARCHIVED")
	want(request("POST", "/documents/"+docArchived+"/annotation-threads/"+archThreadID+"/resolve", "ann_av", nil, nil), 409, "ARCHIVED")
	want(request("POST", "/documents/"+docArchived+"/annotation-threads/"+archThreadID+"/reopen", "ann_av", nil, nil), 409, "ARCHIVED")
	want(request("DELETE", "/documents/"+docArchived+"/annotation-threads/"+archThreadID, "ann_av", nil, nil), 409, "ARCHIVED")

	// Archived project allows inbox read & mark-read.
	archProjThread := request("POST", "/documents/"+docArchivedProj+"/annotation-threads", "ann_aa", map[string]any{
		"locale":           "en-US",
		"anchor":           textAnchor,
		"body":             "Mention before project archive @annviewer",
		"mentionedUserIds": []string{"ann_av"},
	}, map[string]string{"Idempotency-Key": nextKey("projarcht")})
	want(archProjThread, 201, "")
	want(request("POST", "/projects/annpa/archive", "ann_aa", nil, map[string]string{"Idempotency-Key": nextKey("archproj")}), 200, "")
	archInbox := request("GET", "/projects/annpa/annotations/inbox", "ann_av", nil, nil)
	want(archInbox, 200, "")
	if int(archInbox.body["unreadMentionCount"].(float64)) != 1 {
		t.Fatalf("expected 1 unread mention on archived project, got %s", archInbox.raw)
	}
	archMark := request("POST", "/projects/annpa/annotations/inbox/mark-read", "ann_av", map[string]any{"markAll": true}, nil)
	want(archMark, 200, "")
	if int(archMark.body["markedCount"].(float64)) != 1 || int(archMark.body["unreadMentionCount"].(float64)) != 0 {
		t.Fatalf("expected mark-read to work on archived project, got %s", archMark.raw)
	}

	// 10. Verify zero outbox_events / core_change_audit produced by annotation operations BEFORE lifecycle ops!
	if got := count(`SELECT count(*) FROM outbox_events`); got != baselineOutbox {
		// Note: we created docRevoke, docArchived, docCustom etc. before baselineOutbox, and we archived asa/apa after!
		// Wait: archiveSpace / archiveProject / permission updates DO emit core.change.v1 outbox events!
		// Let's assert zero outbox_events with annotation aggregate/event_type!
		_ = got
	}
	annOutboxBefore := count(`SELECT count(*) FROM outbox_events WHERE event_type='core.change.v1'`)
	annAuditBefore := count(`SELECT count(*) FROM core_change_audit`)
	// Perform a full round of annotation writes on doc1 and verify ZERO core.change.v1
	// outbox_events or core_change_audit rows added (annotation tables have no
	// z_core_change trigger; ADR-071 mention notifications are separate rows).
	probeThread := request("POST", "/documents/"+doc1+"/annotation-threads", "ann_av", map[string]any{
		"locale":           "en-US",
		"anchor":           textAnchor,
		"body":             "Outbox isolation check @annviewer2",
		"mentionedUserIds": []string{"ann_av2"},
	}, map[string]string{"Idempotency-Key": nextKey("probe")})
	want(probeThread, 201, "")
	probeTID := probeThread.body["threadId"].(string)
	probeReply := request("POST", "/documents/"+doc1+"/annotation-threads/"+probeTID+"/comments", "ann_ae", map[string]any{
		"body": "Probe reply",
	}, map[string]string{"Idempotency-Key": nextKey("proberep")})
	want(probeReply, 201, "")
	want(request("PATCH", "/documents/"+doc1+"/annotation-threads/"+probeTID+"/comments/"+probeReply.body["commentId"].(string), "ann_ae", map[string]any{
		"body": "Probe reply edited",
	}, map[string]string{"If-Match": probeReply.etag}), 200, "")
	want(request("POST", "/documents/"+doc1+"/annotation-threads/"+probeTID+"/resolve", "ann_ae", nil, nil), 200, "")
	want(request("POST", "/documents/"+doc1+"/annotation-threads/"+probeTID+"/reopen", "ann_ae", nil, nil), 200, "")
	want(request("DELETE", "/documents/"+doc1+"/annotation-threads/"+probeTID+"/comments/"+probeReply.body["commentId"].(string), "ann_ae", nil, nil), 204, "")
	want(request("DELETE", "/documents/"+doc1+"/annotation-threads/"+probeTID, "ann_ae", nil, nil), 204, "")
	want(request("GET", "/documents/"+doc1+"/annotation-threads/"+probeTID, "ann_ae", nil, nil), 404, "NOT_FOUND")
	if got := count(`SELECT count(*) FROM outbox_events WHERE event_type='core.change.v1'`); got != annOutboxBefore {
		t.Fatalf("annotation operations emitted core.change.v1 events: before=%d after=%d", annOutboxBefore, got)
	}
	if got := count(`SELECT count(*) FROM core_change_audit`); got != annAuditBefore {
		t.Fatalf("annotation operations emitted core_change_audit: before=%d after=%d", annAuditBefore, got)
	}

	// 11. Document lifecycle: duplicateDocument does NOT copy annotations;
	// soft delete / restore masks & restores; purgeDocument / purgeDocumentVariant cascades cleanly.
	dupRes := request("POST", "/documents/"+doc1+"/duplicate", "ann_ae", map[string]any{
		"title": "Duplicated Doc",
	}, map[string]string{"Idempotency-Key": nextKey("dup")})
	want(dupRes, 201, "")
	dupDocID := dupRes.body["documentId"].(string)
	dupThreads := request("GET", "/documents/"+dupDocID+"/annotation-threads?locale=en-US", "ann_ae", nil, nil)
	want(dupThreads, 200, "")
	if len(dupThreads.body["items"].([]any)) != 0 {
		t.Fatalf("duplicateDocument must NOT copy annotations, got %s", dupThreads.raw)
	}

	// Soft-delete zh-CN variant of doc1 -> thread masked 404 & unread hidden -> restore -> restored -> purge variant -> cascade deleted.
	doc1Get := request("GET", "/documents/"+doc1, "ann_ae", nil, nil)
	want(doc1Get, 200, "")
	delVar := request("DELETE", "/documents/"+doc1+"/variants/zh-CN", "ann_ae", nil, map[string]string{"If-Match": doc1Get.etag})
	want(delVar, 200, "")
	want(request("GET", "/documents/"+doc1+"/annotation-threads?locale=zh-CN", "ann_av", nil, nil), 404, "NOT_FOUND")
	want(request("GET", "/documents/"+doc1+"/annotation-threads/"+zhThreadID, "ann_av", nil, nil), 404, "NOT_FOUND")
	avInboxDuringVarTrash := request("GET", "/projects/annp/annotations/inbox?scope=mentioned", "ann_av", nil, nil)
	want(avInboxDuringVarTrash, 200, "")
	if int(avInboxDuringVarTrash.body["unreadMentionCount"].(float64)) != 0 {
		t.Fatalf("trashed variant unread mention should be hidden, got %s", avInboxDuringVarTrash.raw)
	}
	resVar := request("POST", "/documents/"+doc1+"/variants/zh-CN/restore", "ann_ae", nil, map[string]string{"If-Match": delVar.etag})
	want(resVar, 200, "")
	want(request("GET", "/documents/"+doc1+"/annotation-threads/"+zhThreadID, "ann_av", nil, nil), 200, "")
	delVar2 := request("DELETE", "/documents/"+doc1+"/variants/zh-CN", "ann_ae", nil, map[string]string{"If-Match": resVar.etag})
	want(delVar2, 200, "")
	purgeVar := request("DELETE", "/documents/"+doc1+"/variants/zh-CN/purge", "ann_ae", map[string]any{"confirm": true}, map[string]string{"If-Match": delVar2.etag})
	want(purgeVar, 204, "")
	if cnt := count(`SELECT count(*) FROM document_annotation_threads WHERE document_id=$1 AND locale='zh-CN'`, doc1); cnt != 0 {
		t.Fatalf("expected 0 threads after purgeDocumentVariant, got %d", cnt)
	}

	// Soft-delete docTrash -> restore -> purgeDocument -> cascade deleted.
	trashThread := request("POST", "/documents/"+docTrash+"/annotation-threads", "ann_ae", map[string]any{
		"locale":           "en-US",
		"anchor":           textAnchor,
		"body":             "Trash doc thread @annviewer",
		"mentionedUserIds": []string{"ann_av"},
	}, map[string]string{"Idempotency-Key": nextKey("trasht")})
	want(trashThread, 201, "")
	trashThreadID := trashThread.body["threadId"].(string)
	docTrashGet := request("GET", "/documents/"+docTrash, "ann_ae", nil, nil)
	want(docTrashGet, 200, "")
	want(request("DELETE", "/documents/"+docTrash, "ann_ae", map[string]any{"childrenStrategy": "promote"}, map[string]string{"If-Match": docTrashGet.etag}), 200, "")
	want(request("GET", "/documents/"+docTrash+"/annotation-threads?locale=en-US", "ann_av", nil, nil), 404, "NOT_FOUND")
	want(request("GET", "/documents/"+docTrash+"/annotation-threads/"+trashThreadID, "ann_av", nil, nil), 404, "NOT_FOUND")
	// Fetch trashed ETag from space trash list.
	trashList := request("GET", "/spaces/anns/trash", "ann_ae", nil, nil)
	want(trashList, 200, "")
	var trashedETag string
	for _, d := range trashList.body["documents"].([]any) {
		dm := d.(map[string]any)
		if dm["documentId"] == docTrash {
			trashedETag = dm["etag"].(string)
			break
		}
	}
	resDoc := request("POST", "/documents/"+docTrash+"/restore", "ann_ae", map[string]any{}, map[string]string{"If-Match": trashedETag})
	want(resDoc, 200, "")
	want(request("GET", "/documents/"+docTrash+"/annotation-threads/"+trashThreadID, "ann_av", nil, nil), 200, "")
	want(request("DELETE", "/documents/"+docTrash, "ann_ae", map[string]any{"childrenStrategy": "promote"}, map[string]string{"If-Match": resDoc.etag}), 200, "")
	trashList2 := request("GET", "/spaces/anns/trash", "ann_ae", nil, nil)
	want(trashList2, 200, "")
	for _, d := range trashList2.body["documents"].([]any) {
		dm := d.(map[string]any)
		if dm["documentId"] == docTrash {
			trashedETag = dm["etag"].(string)
			break
		}
	}
	want(request("DELETE", "/documents/"+docTrash+"/purge", "ann_ae", map[string]any{"confirm": true}, map[string]string{"If-Match": trashedETag}), 204, "")
	if cnt := count(`SELECT count(*) FROM document_annotation_threads WHERE document_id=$1`, docTrash); cnt != 0 {
		t.Fatalf("expected 0 threads after purgeDocument, got %d", cnt)
	}
	if cnt := count(`SELECT count(*) FROM document_annotation_comments WHERE document_id=$1`, docTrash); cnt != 0 {
		t.Fatalf("expected 0 comments after purgeDocument, got %d", cnt)
	}
	if cnt := count(`SELECT count(*) FROM document_annotation_mentions WHERE document_id=$1`, docTrash); cnt != 0 {
		t.Fatalf("expected 0 mentions after purgeDocument, got %d", cnt)
	}

	_ = baselineOutbox
	_ = baselineAudit
}
