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
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

func TestSpaceTreeIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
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

	exec(`INSERT INTO organizations(id,name) VALUES('suto','Tree Org'),('sutfo','Foreign Tree Org');
 INSERT INTO users(id,display_name) VALUES
  ('suta','Tree Admin'),('sute','Tree Editor'),('sutr','Tree Reviewer'),('sutv','Tree Viewer'),
  ('sutteam','Team Space Editor'),('sutorg','Org Only'),('sutf','Foreign Admin');
 INSERT INTO organization_memberships VALUES
  ('suto','suta','administrator'),('suto','sute','editor'),('suto','sutr','reviewer'),('suto','sutv','viewer'),
  ('suto','sutteam','viewer'),('suto','sutorg','administrator'),('sutfo','sutf','administrator');
 INSERT INTO teams(id,organization_id,name,description,metadata_version) VALUES('sutt','suto','Space Editors','','tm1');
 INSERT INTO team_memberships(team_id,organization_id,user_id) VALUES('sutt','suto','sutteam');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('sutp','suto','Tree Main','en','m1'),('sutpa','suto','Tree Archive','en','m2'),('sutfp','sutfo','Foreign Tree','en','m3');
 INSERT INTO project_memberships VALUES
  ('sutp','suta','administrator'),('sutp','sute','editor'),('sutp','sutr','reviewer'),('sutp','sutv','viewer'),
  ('sutpa','suta','administrator'),('sutfp','sutf','administrator');
 INSERT INTO spaces(id,project_id,name,default_locale) VALUES
  ('suts','sutp','Main Tree','en'),('suts2','sutp','Second Tree','en'),('sutsr','sutp','Restricted Tree','en'),
  ('sutsa','sutpa','Archive Tree','en'),('sutsf','sutfp','Foreign Tree','en');
 UPDATE spaces SET permission_mode='restricted' WHERE id='sutsr';
 INSERT INTO project_team_role_grants(project_id,organization_id,team_id,role) VALUES('sutp','suto','sutt','viewer');
 INSERT INTO space_team_role_grants(space_id,organization_id,project_id,team_id,role) VALUES('sutsr','suto','sutp','sutt','editor');
 INSERT INTO sites(id,project_id,organization_id,owner_user_id,slug,draft,metadata_version) VALUES('sutsite','sutp','suto','suta','docs-site','{"name":"Docs Site","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"partner-portal"}'::jsonb,'sm1');`)

	tokens := map[string]string{}
	for _, user := range []string{"suta", "sute", "sutr", "sutv", "sutteam", "sutorg", "sutf"} {
		token := "space-tree-token-" + user + strings.Repeat("x", 36)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), user)
	}

	active := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer func() { active.Close() }()
	client := &http.Client{Timeout: 15 * time.Second}

	request := func(method, path, user string, body any, headers map[string]string) liveProjectResult {
		t.Helper()
		var payload string
		switch v := body.(type) {
		case nil:
		case string:
			payload = v
		default:
			b, e := json.Marshal(v)
			if e != nil {
				t.Fatal(e)
			}
			payload = string(b)
		}
		req, e := http.NewRequest(method, active.URL+"/api/v1"+path, strings.NewReader(payload))
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if payload != "" {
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
		data, e := io.ReadAll(res.Body)
		if e != nil {
			t.Fatal(e)
		}
		var decoded map[string]any
		if res.StatusCode != 204 && res.StatusCode != 501 {
			if e = json.Unmarshal(data, &decoded); e != nil {
				t.Fatalf("status %d invalid json: %s", res.StatusCode, data)
			}
			if res.Header.Get("Cache-Control") != "no-store" {
				t.Fatalf("missing no-store on %s %s", method, path)
			}
		} else if res.StatusCode == 204 && res.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("missing no-store on 204 %s %s", method, path)
		}
		route := strings.Split(path, "?")[0]
		operation := "getSpaceTree"
		switch {
		case strings.HasSuffix(route, "/tree"):
			operation = "getSpaceTree"
		case strings.HasSuffix(route, "/folders"):
			operation = "createSpaceFolder"
		case strings.Contains(route, "/nodes/"):
			if method == "PATCH" {
				operation = "updateSpaceNode"
			} else {
				operation = "deleteSpaceFolder"
			}
		case strings.HasSuffix(route, "/documents") && method == "POST":
			operation = "createDocument"
		case strings.HasPrefix(route, "/documents/") && strings.HasSuffix(route, "/draft"):
			if method == "GET" {
				operation = "getWorkingCopy"
			} else {
				operation = "saveWorkingCopy"
			}
		case strings.HasPrefix(route, "/documents/") && strings.HasSuffix(route, "/revisions"):
			operation = "createRevision"
		case strings.HasPrefix(route, "/documents/") && strings.HasSuffix(route, "/editorial"):
			operation = "applyEditorialAction"
		case strings.HasPrefix(route, "/documents/"):
			operation = "getDocument"
		case strings.HasSuffix(route, "/archive") && strings.HasPrefix(route, "/projects/"):
			operation = "archiveProject"
		case strings.HasSuffix(route, "/archive"):
			operation = "archiveSpace"
		}
		if res.StatusCode < 500 && operation != "" {
			h := map[string]string{"content-type": res.Header.Get("Content-Type"), "cache-control": res.Header.Get("Cache-Control")}
			if res.StatusCode == 204 {
				h = map[string]string{"cache-control": res.Header.Get("Cache-Control")}
			}
			for _, k := range []string{"ETag", "WWW-Authenticate"} {
				if v := res.Header.Get(k); v != "" {
					h[strings.ToLower(k)] = v
				}
			}
			var bodyVal any = decoded
			if res.StatusCode == 204 {
				bodyVal = nil
			}
			capture, _ := json.Marshal(map[string]any{"operationId": operation, "status": res.StatusCode, "input": map[string]any{"headers": h, "body": bodyVal}})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{status: res.StatusCode, body: decoded, raw: data, etag: res.Header.Get("ETag")}
	}

	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want %d/%s, got %d: %s", status, code, r.status, r.raw)
		}
	}

	kdocBody := func(text string) map[string]any {
		return map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": text}}}},
		}
	}
	createDoc := func(space, key, user, title string, parent any, position any) liveProjectResult {
		payload := map[string]any{
			"locale":   "en",
			"title":    title,
			"audience": "Public",
			"body":     kdocBody(title),
		}
		if parent != nil {
			payload["parentNodeId"] = parent
		}
		if position != nil {
			payload["position"] = position
		}
		return request("POST", "/spaces/"+space+"/documents", user, payload, map[string]string{"Idempotency-Key": key})
	}

	t.Run("folder_create_slug_idempotency_positioning_and_boundaries", func(t *testing.T) {
		// Auth & masking
		want(request("POST", "/spaces/suts/folders", "", map[string]any{"name": "Guides"}, map[string]string{"Idempotency-Key": "folder-unauth-key-01"}), 401, "UNAUTHENTICATED")
		want(request("POST", "/spaces/suts/folders", "sutv", map[string]any{"name": "Guides"}, map[string]string{"Idempotency-Key": "folder-viewer-key-01"}), 403, "FORBIDDEN")
		for _, path := range []string{"/spaces/sutsr/folders", "/spaces/sutsf/folders", "/spaces/missing/folders"} {
			want(request("POST", path, "sutv", map[string]any{"name": "Hidden"}, map[string]string{"Idempotency-Key": "folder-masked-key-01"}), 404, "NOT_FOUND")
		}
		want(request("POST", "/spaces/suts/folders", "sutorg", map[string]any{"name": "OrgOnly"}, map[string]string{"Idempotency-Key": "folder-orgonly-key01"}), 404, "NOT_FOUND")

		// Team-granted Space editor on restricted space succeeds
		teamFolder := request("POST", "/spaces/sutsr/folders", "sutteam", map[string]any{"name": "Team Folder"}, map[string]string{"Idempotency-Key": "folder-team-grant-01"})
		want(teamFolder, 201, "")
		teamFolderID := teamFolder.body["nodeId"].(string)
		if !strings.HasPrefix(teamFolderID, "f_") {
			t.Fatalf("expected f_ short ID, got %q", teamFolderID)
		}

		// Bad Idempotency-Key & malformed request
		want(request("POST", "/spaces/suts/folders", "sute", map[string]any{"name": "Guides"}, nil), 400, "MALFORMED_REQUEST")
		want(request("POST", "/spaces/suts/folders", "sute", map[string]any{"name": "Guides"}, map[string]string{"Idempotency-Key": "short"}), 400, "MALFORMED_REQUEST")

		// Seed a document in sts2 and a document in sts for boundary tests
		foreignDoc := createDoc("suts2", "tree-doc-sts2-0001", "suta", "Other Space Doc", nil, nil)
		want(foreignDoc, 201, "")
		rootDoc := createDoc("suts", "tree-doc-root-0001", "sute", "Root Doc", nil, nil)
		want(rootDoc, 201, "")
		rootDocID := rootDoc.body["documentId"].(string)

		// Validation rejections (422) leave zero rows and unconsumed key
		for i, bad := range []map[string]any{
			{},
			{"name": ""},
			{"name": "   "},
			{"name": nil},
			{"name": strings.Repeat("x", 201)},
			{"name": "Bad", "unknown": 1},
			{"name": "Bad", "slug": "Invalid Slug"},
			{"name": "Bad", "slug": nil},
			{"name": "Bad", "position": nil},
			{"name": "Bad", "position": 0},
			{"name": "Bad", "position": 99},
			{"name": "Bad", "parentNodeId": "bad id"},
			{"name": "Bad", "parentNodeId": "f_missing"},
			{"name": "Bad", "parentNodeId": foreignDoc.body["documentId"]},
			{"name": "Bad", "parentNodeId": rootDocID}, // Folder CANNOT be placed under a document!
		} {
			want(request("POST", "/spaces/suts/folders", "sute", bad, map[string]string{"Idempotency-Key": fmt.Sprintf("folder-bad-case-%03d", i)}), 422, "VALIDATION_FAILED")
		}
		if count("SELECT count(*) FROM space_nodes WHERE space_id='suts' AND kind='folder'") != 0 {
			t.Fatal("invalid folder creations persisted state")
		}

		// Concurrent Chinese slug allocation
		var wg sync.WaitGroup
		concurrent := make([]liveProjectResult, 2)
		for i := range concurrent {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				concurrent[idx] = request("POST", "/spaces/suts/folders", "sute", map[string]any{"name": "快速上手"}, map[string]string{"Idempotency-Key": fmt.Sprintf("folder-cn-concurrent-%d", idx)})
			}(i)
		}
		wg.Wait()
		slugs := map[string]bool{}
		for _, r := range concurrent {
			want(r, 201, "")
			slugs[r.body["slug"].(string)] = true
		}
		if !slugs["kuai-su-shang-shou"] || !slugs["kuai-su-shang-shou-2"] {
			t.Fatalf("unexpected concurrent folder slugs: %+v", slugs)
		}

		// Duplicate explicit slug -> 422 slug_taken
		dupSlug := request("POST", "/spaces/suts/folders", "sute", map[string]any{"name": "Other", "slug": "kuai-su-shang-shou"}, map[string]string{"Idempotency-Key": "folder-dup-slug-001"})
		want(dupSlug, 422, "VALIDATION_FAILED")
		if !bytes.Contains(dupSlug.raw, []byte("slug_taken")) {
			t.Fatalf("expected slug_taken error: %s", dupSlug.raw)
		}

		// Insert at explicit position 1 -> shifts Root Doc and existing folders
		firstFolder := request("POST", "/spaces/suts/folders", "sute", map[string]any{"name": "Pinned Top", "slug": "pinned-top", "position": 1}, map[string]string{"Idempotency-Key": "folder-insert-pos-01"})
		want(firstFolder, 201, "")
		if firstFolder.body["position"] != float64(1) {
			t.Fatalf("expected position 1, got %v", firstFolder.body["position"])
		}

		// Replay across fresh server instance, key reuse 409, and replay even after deleting empty folder
		tempEmpty := request("POST", "/spaces/suts/folders", "sute", map[string]any{"name": "Ephemeral", "slug": "ephemeral"}, map[string]string{"Idempotency-Key": "folder-ephemeral-001"})
		want(tempEmpty, 201, "")
		tempID := tempEmpty.body["nodeId"].(string)

		active.Close()
		active = httptest.NewServer(NewRouter(pool, core.New(pool)))
		replay := request("POST", "/spaces/suts/folders", "sute", map[string]any{"name": "Ephemeral", "slug": "ephemeral"}, map[string]string{"Idempotency-Key": "folder-ephemeral-001"})
		want(replay, 201, "")
		if !bytes.Equal(replay.raw, tempEmpty.raw) || replay.etag != tempEmpty.etag {
			t.Fatalf("replay mismatch: got %s want %s", replay.raw, tempEmpty.raw)
		}
		want(request("POST", "/spaces/suts/folders", "sute", map[string]any{"name": "Changed"}, map[string]string{"Idempotency-Key": "folder-ephemeral-001"}), 409, "IDEMPOTENCY_KEY_REUSED")

		// Delete ephemeral folder, then replay original creation key -> still 201 without error
		want(request("DELETE", "/spaces/suts/nodes/"+tempID, "sute", nil, map[string]string{"If-Match": tempEmpty.etag}), 204, "")
		replayAfterDelete := request("POST", "/spaces/suts/folders", "sute", map[string]any{"name": "Ephemeral", "slug": "ephemeral"}, map[string]string{"Idempotency-Key": "folder-ephemeral-001"})
		want(replayAfterDelete, 201, "")

		// Depth guard: build folder chain down to depth 10, depth 11 returns 422
		parentID := firstFolder.body["nodeId"].(string) // depth 1
		for d := 2; d <= 10; d++ {
			sub := request("POST", "/spaces/suts/folders", "sute", map[string]any{"name": fmt.Sprintf("Level %d", d), "parentNodeId": parentID}, map[string]string{"Idempotency-Key": fmt.Sprintf("folder-depth-%02d-key", d)})
			want(sub, 201, "")
			parentID = sub.body["nodeId"].(string)
		}
		want(request("POST", "/spaces/suts/folders", "sute", map[string]any{"name": "Level 11", "parentNodeId": parentID}, map[string]string{"Idempotency-Key": "folder-depth-11-key"}), 422, "VALIDATION_FAILED")
		want(createDoc("suts", "doc-depth-11-key01", "sute", "Doc Level 11", parentID, nil), 422, "VALIDATION_FAILED")
	})

	t.Run("tree_read_projection_locale_masking_and_floating", func(t *testing.T) {
		exec(`INSERT INTO spaces(id,project_id,name,default_locale) VALUES('sutmask','sutp','Masked Tree','en');`)
		fTop1 := request("POST", "/spaces/sutmask/folders", "suta", map[string]any{"name": "Top One", "slug": "top-one"}, map[string]string{"Idempotency-Key": "mask-folder-top1-01"})
		want(fTop1, 201, "")
		fTop1ID := fTop1.body["nodeId"].(string)

		dVis1 := createDoc("sutmask", "mask-doc-vis1-0001", "suta", "Visible One", fTop1ID, nil)
		want(dVis1, 201, "")
		dVis1ID := dVis1.body["documentId"].(string)
		// Add zh-CN variant to dVis1 and move it to in_review for locale projection assertion
		exec(`INSERT INTO document_variants(document_id,locale,editorial_state) VALUES($1,'zh-CN','draft')`, dVis1ID)
		exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,'zh-CN','wzh1','可见文档一','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb)`, dVis1ID)
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,'zh-CN',1,'wzh1','可见文档一','Public','{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb)`, dVis1ID)
		exec(`UPDATE document_variants SET editorial_state='in_review',review_revision=1 WHERE document_id=$1 AND locale='zh-CN'`, dVis1ID)

		dSecret1 := createDoc("sutmask", "mask-doc-sec1-0001", "suta", "Secret Parent One", fTop1ID, nil)
		want(dSecret1, 201, "")
		dSecret1ID := dSecret1.body["documentId"].(string)

		dFloatA := createDoc("sutmask", "mask-doc-flta-0001", "suta", "Floated Child A", dSecret1ID, nil)
		want(dFloatA, 201, "")
		dFloatAID := dFloatA.body["documentId"].(string)

		dSecret2 := createDoc("sutmask", "mask-doc-sec2-0001", "suta", "Secret Nested Two", dSecret1ID, nil)
		want(dSecret2, 201, "")
		dSecret2ID := dSecret2.body["documentId"].(string)

		dFloatDeep := createDoc("sutmask", "mask-doc-fltd-0001", "suta", "Floated Grandchild", dSecret2ID, nil)
		want(dFloatDeep, 201, "")
		dFloatDeepID := dFloatDeep.body["documentId"].(string)

		dFloatB := createDoc("sutmask", "mask-doc-fltb-0001", "suta", "Floated Child B", dSecret1ID, nil)
		want(dFloatB, 201, "")
		dFloatBID := dFloatB.body["documentId"].(string)

		dVis2 := createDoc("sutmask", "mask-doc-vis2-0001", "suta", "Visible Two", fTop1ID, nil)
		want(dVis2, 201, "")
		dVis2ID := dVis2.body["documentId"].(string)

		dSecretRoot := createDoc("sutmask", "mask-doc-secr-0001", "suta", "Secret Root", nil, nil)
		want(dSecretRoot, 201, "")
		dSecretRootID := dSecretRoot.body["documentId"].(string)

		dFloatRoot := createDoc("sutmask", "mask-doc-fltr-0001", "suta", "Floated To Root", dSecretRootID, nil)
		want(dFloatRoot, 201, "")
		dFloatRootID := dFloatRoot.body["documentId"].(string)

		fTop2 := request("POST", "/spaces/sutmask/folders", "suta", map[string]any{"name": "Top Two", "slug": "top-two"}, map[string]string{"Idempotency-Key": "mask-folder-top2-01"})
		want(fTop2, 201, "")
		fTop2ID := fTop2.body["nodeId"].(string)

		// Lock secret documents as custom (only sta sees them)
		exec(`UPDATE documents SET permission_mode='custom' WHERE id = ANY($1)`, []string{dSecret1ID, dSecret2ID, dSecretRootID})

		// Auth, bad inputs & masked 404 on GET /tree
		want(request("GET", "/spaces/sutmask/tree", "", nil, nil), 401, "UNAUTHENTICATED")
		want(request("GET", "/spaces/sutsr/tree", "sutv", nil, nil), 404, "NOT_FOUND")
		want(request("GET", "/spaces/sutsf/tree", "suta", nil, nil), 404, "NOT_FOUND")
		want(request("GET", "/spaces/bad%20id/tree", "suta", nil, nil), 422, "VALIDATION_FAILED")
		want(request("GET", "/spaces/sutmask/tree?locale=bad_loc", "suta", nil, nil), 422, "VALIDATION_FAILED")
		want(request("GET", "/spaces/sutmask/tree?unknown=1", "suta", nil, nil), 400, "MALFORMED_REQUEST")

		// Team Space viewer/editor can read restricted space stsr
		want(request("GET", "/spaces/sutsr/tree", "sutteam", nil, nil), 200, "")

		// Admin sees all 11 nodes (2 folders + 9 docs)
		adminTree := request("GET", "/spaces/sutmask/tree", "suta", nil, nil)
		want(adminTree, 200, "")
		adminSummary := adminTree.body["summary"].(map[string]any)
		if adminSummary["totalNodes"] != float64(11) || adminSummary["folderCount"] != float64(2) || adminSummary["documentCount"] != float64(9) {
			t.Fatalf("unexpected admin summary: %+v", adminSummary)
		}

		// Viewer sees 8 nodes (2 folders + 6 docs); ZERO secret IDs/titles/slugs in body
		viewerTree := request("GET", "/spaces/sutmask/tree?locale=zh-CN", "sutv", nil, nil)
		want(viewerTree, 200, "")
		for _, forbidden := range []string{dSecret1ID, dSecret2ID, dSecretRootID, "Secret Parent One", "Secret Nested Two", "Secret Root"} {
			if bytes.Contains(viewerTree.raw, []byte(forbidden)) {
				t.Fatalf("masked tree leaked %q: %s", forbidden, viewerTree.raw)
			}
		}
		vSummary := viewerTree.body["summary"].(map[string]any)
		if vSummary["totalNodes"] != float64(8) || vSummary["folderCount"] != float64(2) || vSummary["documentCount"] != float64(6) {
			t.Fatalf("unexpected viewer summary: %+v", vSummary)
		}
		if viewerTree.body["requestedLocale"] != "zh-CN" {
			t.Fatalf("expected requestedLocale=zh-CN, got %v", viewerTree.body["requestedLocale"])
		}

		nodesByID := map[string]map[string]any{}
		for _, rawNode := range viewerTree.body["nodes"].([]any) {
			n := rawNode.(map[string]any)
			nodesByID[n["nodeId"].(string)] = n
		}
		// Verify floated parent & dense positions under fTop1: dVis1(1), dFloatA(2), dFloatDeep(3), dFloatB(4), dVis2(5)
		expectedUnderTop1 := []string{dVis1ID, dFloatAID, dFloatDeepID, dFloatBID, dVis2ID}
		for idx, id := range expectedUnderTop1 {
			n := nodesByID[id]
			if n["parentNodeId"] != fTop1ID || n["position"] != float64(idx+1) {
				t.Fatalf("expected %s under %s at pos %d, got parent=%v pos=%v", id, fTop1ID, idx+1, n["parentNodeId"], n["position"])
			}
		}
		// Root order: fTop1(1), dFloatRoot(2), fTop2(3)
		if nodesByID[fTop1ID]["parentNodeId"] != nil || nodesByID[fTop1ID]["position"] != float64(1) ||
			nodesByID[dFloatRootID]["parentNodeId"] != nil || nodesByID[dFloatRootID]["position"] != float64(2) ||
			nodesByID[fTop2ID]["parentNodeId"] != nil || nodesByID[fTop2ID]["position"] != float64(3) {
			t.Fatalf("unexpected floated root order: %v %v %v", nodesByID[fTop1ID], nodesByID[dFloatRootID], nodesByID[fTop2ID])
		}
		// Locale projection assertions
		if nodesByID[dVis1ID]["displayTitle"] != "可见文档一" || nodesByID[dVis1ID]["missingRequestedLocale"] != false || nodesByID[dVis1ID]["editorialState"] != "in_review" {
			t.Fatalf("unexpected zh-CN projection on dVis1: %+v", nodesByID[dVis1ID])
		}
		if nodesByID[dVis2ID]["displayTitle"] != "Visible Two" || nodesByID[dVis2ID]["missingRequestedLocale"] != true || nodesByID[dVis2ID]["editorialState"] != "draft" {
			t.Fatalf("unexpected fallback projection on dVis2: %+v", nodesByID[dVis2ID])
		}

		// Verify GET /documents/{dFloatDeepID} ancestorPath masks intermediate secrets for stv, preserves full chain for sta
		viewerDoc := request("GET", "/documents/"+dFloatDeepID, "sutv", nil, nil)
		want(viewerDoc, 200, "")
		if viewerDoc.body["parentNodeId"] != fTop1ID || viewerDoc.body["position"] != float64(3) {
			t.Fatalf("unexpected floated document coordinates for viewer: %+v", viewerDoc.body)
		}
		vAnc := viewerDoc.body["ancestorPath"].([]any)
		if len(vAnc) != 1 || vAnc[0].(map[string]any)["nodeId"] != fTop1ID {
			t.Fatalf("unexpected masked ancestorPath: %+v", vAnc)
		}
		adminDoc := request("GET", "/documents/"+dFloatDeepID, "suta", nil, nil)
		want(adminDoc, 200, "")
		aAnc := adminDoc.body["ancestorPath"].([]any)
		if len(aAnc) != 3 || aAnc[0].(map[string]any)["nodeId"] != fTop1ID || aAnc[1].(map[string]any)["nodeId"] != dSecret1ID || aAnc[2].(map[string]any)["nodeId"] != dSecret2ID {
			t.Fatalf("unexpected admin ancestorPath: %+v", aAnc)
		}
	})

	t.Run("node_update_rename_move_reorder_concurrency_and_guards", func(t *testing.T) {
		exec(`INSERT INTO spaces(id,project_id,name,default_locale) VALUES('sutedit','sutp','Edit Tree','en');`)
		fA := request("POST", "/spaces/sutedit/folders", "sute", map[string]any{"name": "Folder A", "slug": "folder-a"}, map[string]string{"Idempotency-Key": "edit-folder-a-001"})
		want(fA, 201, "")
		fAID := fA.body["nodeId"].(string)

		fB := request("POST", "/spaces/sutedit/folders", "sute", map[string]any{"name": "Folder B", "slug": "folder-b"}, map[string]string{"Idempotency-Key": "edit-folder-b-001"})
		want(fB, 201, "")
		fBID := fB.body["nodeId"].(string)

		fSub := request("POST", "/spaces/sutedit/folders", "sute", map[string]any{"name": "Sub Folder", "slug": "sub-folder", "parentNodeId": fAID}, map[string]string{"Idempotency-Key": "edit-folder-sub-01"})
		want(fSub, 201, "")
		fSubID := fSub.body["nodeId"].(string)

		d1 := createDoc("sutedit", "edit-doc-0001-001", "sute", "Doc One", fAID, nil)
		want(d1, 201, "")
		d1ID := d1.body["documentId"].(string)

		d2 := createDoc("sutedit", "edit-doc-0002-001", "sute", "Doc Two", fAID, nil)
		want(d2, 201, "")
		d2ID := d2.body["documentId"].(string)

		dCustom := createDoc("sutedit", "edit-doc-cust-01", "suta", "Custom Doc", nil, nil)
		want(dCustom, 201, "")
		dCustomID := dCustom.body["documentId"].(string)
		exec(`UPDATE documents SET permission_mode='custom' WHERE id=$1`, dCustomID)

		// Fetch ETags directly from GET /spaces/{spaceId}/tree
		tree := request("GET", "/spaces/sutedit/tree", "sute", nil, nil)
		want(tree, 200, "")
		etags := map[string]string{}
		for _, item := range tree.body["nodes"].([]any) {
			n := item.(map[string]any)
			etags[n["nodeId"].(string)] = n["etag"].(string)
		}

		// Precondition & auth rejections
		want(request("PATCH", "/spaces/sutedit/nodes/"+fAID, "sute", map[string]any{"name": "Renamed"}, nil), 428, "PRECONDITION_REQUIRED")
		want(request("PATCH", "/spaces/sutedit/nodes/"+fAID, "sute", map[string]any{"name": "Renamed"}, map[string]string{"If-Match": "*"}), 400, "MALFORMED_REQUEST")
		want(request("PATCH", "/spaces/sutedit/nodes/"+fAID, "sute", map[string]any{"name": "Renamed"}, map[string]string{"If-Match": `"stale-etag"`}), 412, "RESOURCE_CONFLICT")
		want(request("PATCH", "/spaces/sutedit/nodes/"+fAID, "sutv", map[string]any{"name": "Denied"}, map[string]string{"If-Match": etags[fAID]}), 403, "FORBIDDEN")
		want(request("PATCH", "/spaces/sutedit/nodes/f_missing", "sute", map[string]any{"name": "Missing"}, map[string]string{"If-Match": etags[fAID]}), 404, "NOT_FOUND")
		// Invisible custom document returns masked 404 to editor
		want(request("PATCH", "/spaces/sutedit/nodes/"+dCustomID, "sute", map[string]any{"position": 1}, map[string]string{"If-Match": `"any"`}), 404, "NOT_FOUND")
		// Grant viewer on custom document -> 403 FORBIDDEN on move (requires doc edit!)
		exec(`INSERT INTO document_role_grants(document_id,user_id,role) VALUES($1,'sute','viewer')`, dCustomID)
		steTree := request("GET", "/spaces/sutedit/tree", "sute", nil, nil)
		want(steTree, 200, "")
		var customSteETag string
		for _, item := range steTree.body["nodes"].([]any) {
			n := item.(map[string]any)
			if n["nodeId"] == dCustomID {
				customSteETag = n["etag"].(string)
			}
		}
		want(request("PATCH", "/spaces/sutedit/nodes/"+dCustomID, "sute", map[string]any{"parentNodeId": fAID}, map[string]string{"If-Match": customSteETag}), 403, "FORBIDDEN")

		// Rename + re-slug folder: updates own ETag, leaves sibling fB ETag untouched
		renamed := request("PATCH", "/spaces/sutedit/nodes/"+fAID, "sute", map[string]any{"name": "Folder Alpha", "slug": "folder-alpha"}, map[string]string{"If-Match": etags[fAID]})
		want(renamed, 200, "")
		if renamed.body["name"] != "Folder Alpha" || renamed.body["slug"] != "folder-alpha" || renamed.etag == etags[fAID] {
			t.Fatalf("rename failed: %s", renamed.raw)
		}
		etags[fAID] = renamed.etag

		treeAfterRename := request("GET", "/spaces/sutedit/tree", "sute", nil, nil)
		for _, item := range treeAfterRename.body["nodes"].([]any) {
			n := item.(map[string]any)
			if n["nodeId"] == fBID && n["etag"] != etags[fBID] {
				t.Fatal("rename rotated uninvolved sibling ETag")
			}
		}
		// Duplicate slug on rename -> 422 slug_taken
		dupRename := request("PATCH", "/spaces/sutedit/nodes/"+fAID, "sute", map[string]any{"slug": "folder-b"}, map[string]string{"If-Match": etags[fAID]})
		want(dupRename, 422, "VALIDATION_FAILED")
		if !bytes.Contains(dupRename.raw, []byte("slug_taken")) {
			t.Fatalf("expected slug_taken: %s", dupRename.raw)
		}

		// Semantic 422 guards: document name/slug, folder under doc, self-parent, cycle, cross-space, unreadable doc parent, depth>10
		want(request("PATCH", "/spaces/sutedit/nodes/"+d1ID, "sute", map[string]any{"name": "Nope"}, map[string]string{"If-Match": etags[d1ID]}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/spaces/sutedit/nodes/"+d1ID, "sute", map[string]any{"slug": "nope"}, map[string]string{"If-Match": etags[d1ID]}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/spaces/sutedit/nodes/"+fSubID, "sute", map[string]any{"parentNodeId": d1ID}, map[string]string{"If-Match": etags[fSubID]}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/spaces/sutedit/nodes/"+fAID, "sute", map[string]any{"parentNodeId": fAID}, map[string]string{"If-Match": etags[fAID]}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/spaces/sutedit/nodes/"+fAID, "sute", map[string]any{"parentNodeId": fSubID}, map[string]string{"If-Match": etags[fAID]}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/spaces/sutedit/nodes/"+d1ID, "sute", map[string]any{"position": 99}, map[string]string{"If-Match": etags[d1ID]}), 422, "VALIDATION_FAILED")

		// Remove ste's grant on dCustom so dCustom is unreadable -> moving d1 under dCustom must return 422
		exec(`DELETE FROM document_role_grants WHERE document_id=$1 AND user_id='sute'`, dCustomID)
		want(request("PATCH", "/spaces/sutedit/nodes/"+d1ID, "sute", map[string]any{"parentNodeId": dCustomID}, map[string]string{"If-Match": etags[d1ID]}), 422, "VALIDATION_FAILED")

		// Mixed sibling reorder under fA: [fSub(1), d1(2), d2(3)] -> move d2 to position 1 => [d2(1), fSub(2), d1(3)]
		reordered := request("PATCH", "/spaces/sutedit/nodes/"+d2ID, "sute", map[string]any{"position": 1}, map[string]string{"If-Match": etags[d2ID]})
		want(reordered, 200, "")
		if reordered.body["position"] != float64(1) {
			t.Fatalf("expected d2 at position 1, got %v", reordered.body["position"])
		}
		treeAfterReorder := request("GET", "/spaces/sutedit/tree", "sute", nil, nil)
		for _, item := range treeAfterReorder.body["nodes"].([]any) {
			n := item.(map[string]any)
			id := n["nodeId"].(string)
			switch id {
			case d2ID:
				if n["position"] != float64(1) || n["etag"] == etags[d2ID] {
					t.Fatalf("d2 reorder state invalid: %+v", n)
				}
			case fSubID:
				if n["position"] != float64(2) || n["etag"] == etags[fSubID] {
					t.Fatalf("fSub should have shifted to 2 with rotated ETag: %+v", n)
				}
			case d1ID:
				if n["position"] != float64(3) || n["etag"] == etags[d1ID] {
					t.Fatalf("d1 should have shifted to 3 with rotated ETag: %+v", n)
				}
			}
			etags[id] = n["etag"].(string)
		}

		// Cross-parent move: move d2 under fB (empty -> pos 1); old parent fA shrinks to [fSub(1), d1(2)]
		moved := request("PATCH", "/spaces/sutedit/nodes/"+d2ID, "sute", map[string]any{"parentNodeId": fBID}, map[string]string{"If-Match": etags[d2ID]})
		want(moved, 200, "")
		if moved.body["parentNodeId"] != fBID || moved.body["position"] != float64(1) {
			t.Fatalf("unexpected moved node: %s", moved.raw)
		}
		etags[d2ID] = moved.etag
		// Move d2 under d1 (document under document!)
		nestedDoc := request("PATCH", "/spaces/sutedit/nodes/"+d2ID, "sute", map[string]any{"parentNodeId": d1ID}, map[string]string{"If-Match": etags[d2ID]})
		want(nestedDoc, 200, "")
		if nestedDoc.body["parentNodeId"] != d1ID {
			t.Fatalf("expected document under document: %s", nestedDoc.raw)
		}
		etags[d2ID] = nestedDoc.etag

		// Concurrent move race on same ETag: exactly one 200, one 412
		var wg sync.WaitGroup
		race := make([]liveProjectResult, 2)
		targets := []any{nil, fBID}
		for i := range race {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				race[idx] = request("PATCH", "/spaces/sutedit/nodes/"+d2ID, "sute", map[string]any{"parentNodeId": targets[idx]}, map[string]string{"If-Match": etags[d2ID]})
			}(i)
		}
		wg.Wait()
		statusCounts := map[int]int{}
		for _, r := range race {
			statusCounts[r.status]++
		}
		if statusCounts[200] != 1 || statusCounts[412] != 1 {
			t.Fatalf("expected exactly one 200 and one 412, got %+v", statusCounts)
		}

		// Depth guard on subtree move: create chain of height 2 under fSub, move under depth-9 folder -> 422
		deepParent := fBID // depth 1
		for d := 2; d <= 9; d++ {
			step := request("POST", "/spaces/sutedit/folders", "sute", map[string]any{"name": fmt.Sprintf("Deep %d", d), "parentNodeId": deepParent}, map[string]string{"Idempotency-Key": fmt.Sprintf("edit-deep-folder-%02d", d)})
			want(step, 201, "")
			deepParent = step.body["nodeId"].(string)
		}
		// fSub currently has child? Add child fSubChild so fSub has subtree height 2
		fSubChild := request("POST", "/spaces/sutedit/folders", "sute", map[string]any{"name": "Sub Child", "parentNodeId": fSubID}, map[string]string{"Idempotency-Key": "edit-subchild-key-01"})
		want(fSubChild, 201, "")
		treeNow := request("GET", "/spaces/sutedit/tree", "sute", nil, nil)
		for _, item := range treeNow.body["nodes"].([]any) {
			n := item.(map[string]any)
			etags[n["nodeId"].(string)] = n["etag"].(string)
		}
		want(request("PATCH", "/spaces/sutedit/nodes/"+fSubID, "sute", map[string]any{"parentNodeId": deepParent}, map[string]string{"If-Match": etags[fSubID]}), 422, "VALIDATION_FAILED")

		// Archiving a parent document does NOT block editing or moving its child document
		parentD := createDoc("sutedit", "edit-arch-parent-01", "suta", "Parent To Archive", nil, nil)
		want(parentD, 201, "")
		parentDID := parentD.body["documentId"].(string)
		childD := createDoc("sutedit", "edit-arch-child-001", "sute", "Child Survives", parentDID, nil)
		want(childD, 201, "")
		childDID := childD.body["documentId"].(string)
		exec(`UPDATE document_variants SET editorial_state='archived' WHERE document_id=$1`, parentDID)

		// Child working copy can still be saved, and child node can be moved out to Space root
		childDraft := request("GET", "/documents/"+childDID+"/draft?locale=en", "sute", nil, nil)
		if childDraft.status != 200 {
			t.Fatalf("failed reading child draft under archived parent: %d %s", childDraft.status, childDraft.raw)
		}
		want(request("PUT", "/documents/"+childDID+"/draft?locale=en", "sute", map[string]any{
			"expectedApprovedRevision": nil,
			"title":                    "Child Edited",
			"audience":                 "Public",
			"body":                     kdocBody("still editable"),
		}, map[string]string{"If-Match": childDraft.etag}), 200, "")
		tAfter := request("GET", "/spaces/sutedit/tree", "sute", nil, nil)
		var childETag string
		for _, item := range tAfter.body["nodes"].([]any) {
			n := item.(map[string]any)
			if n["nodeId"] == childDID {
				childETag = n["etag"].(string)
			}
		}
		want(request("PATCH", "/spaces/sutedit/nodes/"+childDID, "sute", map[string]any{"parentNodeId": nil}, map[string]string{"If-Match": childETag}), 200, "")
	})

	t.Run("folder_delete_guards_site_refs_and_archive", func(t *testing.T) {
		exec(`INSERT INTO spaces(id,project_id,name,default_locale) VALUES('sutdel','sutp','Delete Tree','en');`)
		fKeep := request("POST", "/spaces/sutdel/folders", "sute", map[string]any{"name": "Keep", "slug": "keep"}, map[string]string{"Idempotency-Key": "del-keep-key-0001"})
		want(fKeep, 201, "")
		fKeepID := fKeep.body["nodeId"].(string)

		fHiddenChild := request("POST", "/spaces/sutdel/folders", "sute", map[string]any{"name": "Has Secret", "slug": "has-secret"}, map[string]string{"Idempotency-Key": "del-secret-key-0001"})
		want(fHiddenChild, 201, "")
		fHiddenID := fHiddenChild.body["nodeId"].(string)
		dSecret := createDoc("sutdel", "del-secret-doc-001", "suta", "Hidden Doc", fHiddenID, nil)
		want(dSecret, 201, "")
		exec(`UPDATE documents SET permission_mode='custom' WHERE id=$1`, dSecret.body["documentId"])

		fRef := request("POST", "/spaces/sutdel/folders", "sute", map[string]any{"name": "Referenced", "slug": "referenced"}, map[string]string{"Idempotency-Key": "del-ref-key-0001"})
		want(fRef, 201, "")
		fRefID := fRef.body["nodeId"].(string)

		fLast := request("POST", "/spaces/sutdel/folders", "sute", map[string]any{"name": "Last", "slug": "last"}, map[string]string{"Idempotency-Key": "del-last-key-0001"})
		want(fLast, 201, "")
		fLastID := fLast.body["nodeId"].(string)

		dRoot := createDoc("sutdel", "del-doc-root-0001", "sute", "Root Doc", nil, nil)
		want(dRoot, 201, "")
		dRootID := dRoot.body["documentId"].(string)

		tree := request("GET", "/spaces/sutdel/tree", "sute", nil, nil)
		etags := map[string]string{}
		for _, item := range tree.body["nodes"].([]any) {
			n := item.(map[string]any)
			etags[n["nodeId"].(string)] = n["etag"].(string)
		}

		// Preconditions, auth, masked 404 & document-delete 422
		want(request("DELETE", "/spaces/sutdel/nodes/"+fRefID, "sute", nil, nil), 428, "PRECONDITION_REQUIRED")
		want(request("DELETE", "/spaces/sutdel/nodes/"+fRefID, "sute", nil, map[string]string{"If-Match": "weak"}), 400, "MALFORMED_REQUEST")
		want(request("DELETE", "/spaces/sutdel/nodes/"+fRefID, "sute", nil, map[string]string{"If-Match": `"stale"`}), 412, "RESOURCE_CONFLICT")
		want(request("DELETE", "/spaces/sutdel/nodes/"+fRefID, "sutv", nil, map[string]string{"If-Match": etags[fRefID]}), 403, "FORBIDDEN")
		want(request("DELETE", "/spaces/sutdel/nodes/f_absent", "sute", nil, map[string]string{"If-Match": etags[fRefID]}), 404, "NOT_FOUND")
		want(request("DELETE", "/spaces/sutdel/nodes/"+dSecret.body["documentId"].(string), "sute", nil, map[string]string{"If-Match": `"any"`}), 404, "NOT_FOUND")
		want(request("DELETE", "/spaces/sutdel/nodes/"+dRootID, "sute", nil, map[string]string{"If-Match": etags[dRootID]}), 422, "VALIDATION_FAILED")

		// Non-empty folder (even when child is hidden custom document!) -> 409 FOLDER_NOT_EMPTY
		want(request("DELETE", "/spaces/sutdel/nodes/"+fHiddenID, "sute", nil, map[string]string{"If-Match": etags[fHiddenID]}), 409, "FOLDER_NOT_EMPTY")

		// Referenced by site_sources -> 409 NODE_IN_USE
		srcJSON, _ := json.Marshal([]map[string]any{{"kind": "subtree", "label": "Ref", "spaceId": "sutdel", "rootNodeId": fRefID}})
		exec(`INSERT INTO site_sources(site_id,sources,metadata_version) VALUES('sutsite',$1::jsonb,'ss1') ON CONFLICT (site_id) DO UPDATE SET sources=excluded.sources`, string(srcJSON))
		want(request("DELETE", "/spaces/sutdel/nodes/"+fRefID, "sute", nil, map[string]string{"If-Match": etags[fRefID]}), 409, "NODE_IN_USE")

		// Remove from site_sources, reference inside nested site_navigation -> still 409 NODE_IN_USE
		exec(`UPDATE site_sources SET sources='[]'::jsonb WHERE site_id='sutsite'`)
		navJSON, _ := json.Marshal([]map[string]any{{
			"kind": "group", "nodeId": "g1", "label": "Group", "route": "/group",
			"documentId": nil, "spaceId": nil, "rootNodeId": nil,
			"children": []map[string]any{{
				"kind": "subtree", "nodeId": "s1", "label": "Sub", "route": "/sub",
				"documentId": nil, "spaceId": "sutdel", "rootNodeId": fRefID, "children": nil,
			}},
		}})
		exec(`INSERT INTO site_navigation(site_id,nodes,metadata_version) VALUES('sutsite',$1::jsonb,'sn1') ON CONFLICT (site_id) DO UPDATE SET nodes=excluded.nodes`, string(navJSON))
		want(request("DELETE", "/spaces/sutdel/nodes/"+fRefID, "sute", nil, map[string]string{"If-Match": etags[fRefID]}), 409, "NODE_IN_USE")

		// Remove from site_navigation -> 204 and remaining siblings densely renumbered (fLast was 4 -> now 3)
		exec(`UPDATE site_navigation SET nodes='[]'::jsonb WHERE site_id='sutsite'`)
		want(request("DELETE", "/spaces/sutdel/nodes/"+fRefID, "sute", nil, map[string]string{"If-Match": etags[fRefID]}), 204, "")
		if count("SELECT count(*) FROM space_nodes WHERE id=$1", fRefID) != 0 {
			t.Fatal("deleted folder still exists")
		}
		treeAfterDel := request("GET", "/spaces/sutdel/tree", "sute", nil, nil)
		for _, item := range treeAfterDel.body["nodes"].([]any) {
			n := item.(map[string]any)
			if n["nodeId"] == fLastID && n["position"] != float64(3) {
				t.Fatalf("expected fLast position renumbered to 3, got %v", n["position"])
			}
			if n["nodeId"] == fKeepID && n["etag"] != etags[fKeepID] {
				t.Fatal("delete rotated earlier unaffected sibling ETag")
			}
		}

		// Archive freeze: Space archive then Project archive return 409 ARCHIVED on mutations, keep GET /tree 200
		fArch := request("POST", "/spaces/sutsa/folders", "suta", map[string]any{"name": "Before Archive"}, map[string]string{"Idempotency-Key": "del-arch-init-001"})
		want(fArch, 201, "")
		fArchID := fArch.body["nodeId"].(string)
		want(request("POST", "/spaces/sutsa/archive", "suta", nil, map[string]string{"Idempotency-Key": "archive-space-stsa-1"}), 200, "")
		want(request("GET", "/spaces/sutsa/tree", "suta", nil, nil), 200, "")
		want(request("POST", "/spaces/sutsa/folders", "suta", map[string]any{"name": "Frozen"}, map[string]string{"Idempotency-Key": "del-arch-post-001"}), 409, "ARCHIVED")
		want(request("PATCH", "/spaces/sutsa/nodes/"+fArchID, "suta", map[string]any{"name": "Frozen"}, map[string]string{"If-Match": fArch.etag}), 409, "ARCHIVED")
		want(request("DELETE", "/spaces/sutsa/nodes/"+fArchID, "suta", nil, map[string]string{"If-Match": fArch.etag}), 409, "ARCHIVED")

		want(request("POST", "/projects/sutpa/archive", "suta", nil, map[string]string{"Idempotency-Key": "archive-proj-stpa-01"}), 200, "")
		want(request("POST", "/spaces/sutsa/folders", "suta", map[string]any{"name": "Proj Frozen"}, map[string]string{"Idempotency-Key": "del-arch-proj-001"}), 409, "ARCHIVED")
	})

	t.Run("folder_localized_labels_and_tree_projection", func(t *testing.T) {
		exec(`INSERT INTO spaces(id,project_id,name,default_locale) VALUES('suti18n','sutp','Localized Space','zh-CN');`)
		created := request("POST", "/spaces/suti18n/folders", "sute", map[string]any{
			"name":   "快速上手",
			"slug":   "quick-start",
			"labels": map[string]any{"en-us": "  Quick Start  ", "ja": "クイックスタート"},
		}, map[string]string{"Idempotency-Key": "folder-i18n-0001"})
		want(created, 201, "")
		fid := created.body["nodeId"].(string)
		labelsMap, ok := created.body["labels"].(map[string]any)
		if !ok || labelsMap["en-US"] != "Quick Start" || labelsMap["ja"] != "クイックスタート" {
			t.Fatalf("unexpected folder labels on create: %s", created.raw)
		}

		// Untranslated sibling folder
		plain := request("POST", "/spaces/suti18n/folders", "sute", map[string]any{
			"name": "进阶指南",
			"slug": "advanced",
		}, map[string]string{"Idempotency-Key": "folder-i18n-0002"})
		want(plain, 201, "")
		plainID := plain.body["nodeId"].(string)

		// GET /tree?locale=en-US projects localized displayTitle and missingRequestedLocale
		enTree := request("GET", "/spaces/suti18n/tree?locale=en-US", "sute", nil, nil)
		want(enTree, 200, "")
		byID := map[string]map[string]any{}
		for _, item := range enTree.body["nodes"].([]any) {
			n := item.(map[string]any)
			byID[n["nodeId"].(string)] = n
		}
		if byID[fid]["displayTitle"] != "Quick Start" || byID[fid]["missingRequestedLocale"] != false {
			t.Fatalf("expected translated folder displayTitle=Quick Start, got %+v", byID[fid])
		}
		if byID[plainID]["displayTitle"] != "进阶指南" || byID[plainID]["missingRequestedLocale"] != true {
			t.Fatalf("expected untranslated folder fallback=进阶指南 with missingRequestedLocale=true, got %+v", byID[plainID])
		}

		// PATCH updates labels and rotates ETag; stale If-Match returns 412; clearing with {} removes labels
		updated := request("PATCH", "/spaces/suti18n/nodes/"+fid, "sute", map[string]any{
			"labels": map[string]any{"en-US": "Getting Started"},
		}, map[string]string{"If-Match": created.etag})
		want(updated, 200, "")
		if updated.etag == created.etag {
			t.Fatal("updating folder labels must rotate ETag")
		}
		want(request("PATCH", "/spaces/suti18n/nodes/"+fid, "sute", map[string]any{
			"labels": map[string]any{"en-US": "Stale"},
		}, map[string]string{"If-Match": created.etag}), 412, "RESOURCE_CONFLICT")

		// Invalid labels (blank value / duplicate normalized locale) -> 422
		want(request("PATCH", "/spaces/suti18n/nodes/"+fid, "sute", map[string]any{
			"labels": map[string]any{"en-US": "   "},
		}, map[string]string{"If-Match": updated.etag}), 422, "VALIDATION_FAILED")
		want(request("PATCH", "/spaces/suti18n/nodes/"+fid, "sute", map[string]any{
			"labels": map[string]any{"en-us": "A", "en-US": "B"},
		}, map[string]string{"If-Match": updated.etag}), 422, "VALIDATION_FAILED")

		// Clearing with {} removes labels
		cleared := request("PATCH", "/spaces/suti18n/nodes/"+fid, "sute", map[string]any{
			"labels": map[string]any{},
		}, map[string]string{"If-Match": updated.etag})
		want(cleared, 200, "")
		if _, hasLabels := cleared.body["labels"]; hasLabels {
			t.Fatalf("expected labels omitted after clearing with {}, got %s", cleared.raw)
		}

		// Labels on document node -> 422
		d := createDoc("suti18n", "i18n-doc-0000001", "sute", "Doc", nil, nil)
		want(d, 201, "")
		dID := d.body["documentId"].(string)
		docTree := request("GET", "/spaces/suti18n/tree", "sute", nil, nil)
		want(docTree, 200, "")
		var docETag string
		for _, item := range docTree.body["nodes"].([]any) {
			n := item.(map[string]any)
			if n["nodeId"] == dID {
				docETag = n["etag"].(string)
			}
		}
		want(request("PATCH", "/spaces/suti18n/nodes/"+dID, "sute", map[string]any{
			"labels": map[string]any{"en-US": "Nope"},
		}, map[string]string{"If-Match": docETag}), 422, "VALIDATION_FAILED")
	})

	t.Run("outbox_events_and_paired_audit", func(t *testing.T) {
		for _, op := range []string{"space-folder-create", "space-node-update", "space-folder-delete", "document-create"} {
			events := count(`SELECT count(*) FROM outbox_events WHERE project_id='sutp' AND event_type='core.change.v1' AND payload->>'operation'=$1 AND payload->'target'->>'kind'='space_node'`, op)
			if events == 0 {
				t.Fatalf("missing space_node outbox event for operation %s", op)
			}
		}
		if mismatch := count(`SELECT count(*) FROM outbox_events o LEFT JOIN core_change_audit a ON a.event_id=o.id WHERE o.project_id='sutp' AND a.event_id IS NULL`); mismatch != 0 {
			t.Fatalf("found %d outbox events without paired audit rows", mismatch)
		}
	})
}
