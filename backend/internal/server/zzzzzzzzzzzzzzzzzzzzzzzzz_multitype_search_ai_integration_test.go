package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestMultiTypeSearchAndAIIsolationIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL, HTTP, RustFS, Worker and Meilisearch")
	}
	endpoint := os.Getenv("DOCFABRIC_MEILISEARCH_URL")
	apiKey := os.Getenv("DOCFABRIC_MEILISEARCH_API_KEY")
	if endpoint == "" || apiKey == "" {
		t.Fatal("P2-T176 integration requires DOCFABRIC_MEILISEARCH_URL and DOCFABRIC_MEILISEARCH_API_KEY")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	storeCfg, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatal(err)
	}
	store := storage.New(storeCfg)
	if err = store.EnsureBucket(ctx); err != nil {
		t.Fatal(err)
	}

	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: endpoint, APIKey: apiKey})
	if err != nil {
		t.Fatal(err)
	}
	if err = engine.EnsureAdminIndex(ctx); err != nil {
		t.Fatal(err)
	}
	if err = engine.EnsureReaderIndex(ctx); err != nil {
		t.Fatal(err)
	}

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var out string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&out); e != nil {
			t.Fatalf("%s: %v", sql, e)
		}
		return out
	}

	exec(`INSERT INTO organizations(id,name) VALUES('mtsorg','MTS Org'),('mtsforg','MTS Foreign Org');
 INSERT INTO users(id,display_name) VALUES
  ('mtsa','MTS Admin'),('mtse','MTS Editor'),('mtsr','MTS Reviewer'),('mtsv','MTS Viewer'),('mtsf','MTS Foreign');
 INSERT INTO organization_memberships VALUES
  ('mtsorg','mtsa','administrator'),('mtsorg','mtse','editor'),('mtsorg','mtsr','reviewer'),('mtsorg','mtsv','viewer'),('mtsforg','mtsf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,lifecycle,metadata_version) VALUES
  ('mtsproj','mtsorg','MTS Project','en','active','mtsp1'),
  ('mtsfproj','mtsforg','MTS Foreign Project','en','active','mtsfp1');
 INSERT INTO project_memberships VALUES
  ('mtsproj','mtsa','administrator'),('mtsproj','mtse','editor'),('mtsproj','mtsr','reviewer'),('mtsproj','mtsv','viewer'),('mtsfproj','mtsf','administrator');
 INSERT INTO spaces(id,project_id,name,default_locale,default_audience,permission_mode,lifecycle) VALUES
  ('mtss_pub','mtsproj','Public Docs','en','Public','inherit','active'),
  ('mtss_priv','mtsproj','Private Docs','en','Internal','restricted','active');
 INSERT INTO space_role_grants(space_id,user_id,role) VALUES('mtss_priv','mtsa','administrator'),('mtss_priv','mtse','editor');
 INSERT INTO organization_ai_settings(organization_id,enabled,chat_config,embedding_config,metadata_version)
  VALUES('mtsorg',true,'{"providerType":"openai_compatible","baseUrl":"http://127.0.0.1:9/v1","model":"gpt-mock"}'::jsonb,'{}'::jsonb,'mtsai1');
 INSERT INTO project_ai_settings(project_id,authoring_enabled,knowledge_assistant_enabled,metadata_version)
  VALUES('mtsproj',true,true,'mtspai1');`)

	tokens := map[string]string{}
	for _, user := range []string{"mtsa", "mtse", "mtsr", "mtsv", "mtsf"} {
		token := "mts-token-" + user + strings.Repeat("x", 36)
		tokens[user] = token
		h := sha256.Sum256([]byte(token))
		exec(`INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')`,
			hex.EncodeToString(h[:]), user)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	buildHandler := worker.PublicationBuildHandler(pool, store)
	adminConsumer := worker.AdminSearchProjectionHandler(pool, engine, logger)
	readerConsumer := worker.ReaderSearchProjectionHandler(pool, engine, logger)
	chunkEnqueuer := worker.AdminChunkDelayEnqueueHandler(pool, worker.ChunkProjectionConfig{Logger: logger})
	chunkHandler := worker.AdminChunkProjectionHandler(pool, engine, worker.ChunkProjectionConfig{Logger: logger})
	route := worker.RouteCoreChangeWithChunks(buildHandler, adminConsumer, readerConsumer, chunkEnqueuer, nil)

	drainOutbox := func() {
		t.Helper()
		for round := 0; round < 100; round++ {
			rows, e := pool.Query(ctx, `SELECT id,project_id,event_type,aggregate_id,payload,occurred_at,available_at,attempts
 FROM outbox_events WHERE project_id='mtsproj' AND event_type='core.change.v1' AND processed_at IS NULL ORDER BY id`)
			if e != nil {
				t.Fatal(e)
			}
			var events []worker.Event
			for rows.Next() {
				var ev worker.Event
				if e = rows.Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload, &ev.OccurredAt, &ev.AvailableAt, &ev.Attempts); e != nil {
					rows.Close()
					t.Fatal(e)
				}
				events = append(events, ev)
			}
			if e = rows.Err(); e != nil {
				rows.Close()
				t.Fatal(e)
			}
			rows.Close()
			if len(events) == 0 {
				return
			}
			for _, ev := range events {
				if e = route(ctx, ev); e != nil {
					t.Fatalf("worker route failed on %s/%s: %v", ev.Type, ev.AggregateID, e)
				}
				if e = chunkHandler(ctx, ev); e != nil {
					t.Fatalf("chunk handler failed on %s/%s: %v", ev.Type, ev.AggregateID, e)
				}
				exec(`UPDATE outbox_events SET processed_at=clock_timestamp() WHERE id=$1`, ev.ID)
			}
		}
		t.Fatal("outbox did not drain")
	}

	coreAPI := core.NewWithStorage(pool, store).WithSearch(engine).WithInlineDocumentLinks(true)
	srv := httptest.NewServer(NewRouter(pool, coreAPI))
	defer srv.Close()
	client := &http.Client{Timeout: 30 * time.Second}

	padKey := func(k string) string {
		if len(k) >= 16 {
			return k
		}
		return k + strings.Repeat("0", 16-len(k))
	}

	type resp struct {
		status int
		etag   string
		raw    []byte
		body   map[string]any
	}
	doReq := func(method, path, user, body string, headers map[string]string) resp {
		t.Helper()
		var reader io.Reader
		if body != "" {
			reader = strings.NewReader(body)
		}
		req, e := http.NewRequest(method, srv.URL+"/api/v1"+path, reader)
		if e != nil {
			t.Fatal(e)
		}
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			if strings.EqualFold(k, "Idempotency-Key") {
				v = padKey(v)
			}
			req.Header.Set(k, v)
		}
		res, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		var decoded map[string]any
		_ = json.Unmarshal(raw, &decoded)
		return resp{status: res.StatusCode, etag: res.Header.Get("ETag"), raw: raw, body: decoded}
	}

	uploadFile := func(spaceID, user, filename, title, desc, idem string, content []byte) resp {
		t.Helper()
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fw, e := mw.CreateFormFile("file", filename)
		if e != nil {
			t.Fatal(e)
		}
		_, _ = fw.Write(content)
		_ = mw.WriteField("title", title)
		_ = mw.WriteField("description", desc)
		_ = mw.Close()

		req, e := http.NewRequest(http.MethodPost, srv.URL+"/api/v1/spaces/"+spaceID+"/files", &buf)
		if e != nil {
			t.Fatal(e)
		}
		req.Header.Set("Authorization", "Bearer "+tokens[user])
		req.Header.Set("Content-Type", mw.FormDataContentType())
		req.Header.Set("Idempotency-Key", padKey(idem))
		res, e := client.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		var decoded map[string]any
		_ = json.Unmarshal(raw, &decoded)
		return resp{status: res.StatusCode, etag: res.Header.Get("ETag"), raw: raw, body: decoded}
	}

	// 1. Upload public PDF file and private PDF file.
	pdfBytes := []byte("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n")
	pubFileRes := uploadFile("mtss_pub", "mtse", "failover-guide.pdf", "Cluster Failover Handbook", "Emergency runbook", "mts-pub-file-1", pdfBytes)
	if pubFileRes.status != http.StatusCreated {
		t.Fatalf("upload pub file: %d %s", pubFileRes.status, string(pubFileRes.raw))
	}
	pubFileID := pubFileRes.body["documentId"].(string)

	privFileRes := uploadFile("mtss_priv", "mtse", "secret-budget.pdf", "Secret Budget Sheet", "Confidential numbers", "mts-priv-file-1", pdfBytes)
	if privFileRes.status != http.StatusCreated {
		t.Fatalf("upload priv file: %d %s", privFileRes.status, string(privFileRes.raw))
	}
	privFileID := privFileRes.body["documentId"].(string)

	// 2. Create standalone board with extracted diagram text.
	boardSchema1 := `{"schemaVersion":1,"elements":[{"id":"n1","type":"rectangle","text":"QuantumProxy NodeShard"}],"edges":[]}`
	boardSvg1 := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600"><text>QuantumProxy NodeShard</text></svg>`
	boardCreateBody, _ := json.Marshal(map[string]any{
		"title":       "Gateway Blueprint",
		"description": "Edge routing topology",
		"schemaJson":  boardSchema1,
		"svgContent":  boardSvg1,
		"widthPx":     800,
		"heightPx":    600,
	})
	pubBoardRes := doReq(http.MethodPost, "/spaces/mtss_pub/boards", "mtse", string(boardCreateBody), map[string]string{"Idempotency-Key": "mts-pub-board-1"})
	if pubBoardRes.status != http.StatusCreated {
		t.Fatalf("create pub board: %d %s", pubBoardRes.status, string(pubBoardRes.raw))
	}
	pubBoardID := pubBoardRes.body["documentId"].(string)

	privBoardBody, _ := json.Marshal(map[string]any{
		"title":       "Private Vault Diagram",
		"description": "Internal vault map",
		"schemaJson":  `{"schemaVersion":1,"elements":[{"id":"p1","type":"rectangle","text":"VaultSecretCluster"}],"edges":[]}`,
		"svgContent":  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600"></svg>`,
	})
	privBoardRes := doReq(http.MethodPost, "/spaces/mtss_priv/boards", "mtse", string(privBoardBody), map[string]string{"Idempotency-Key": "mts-priv-board-1"})
	if privBoardRes.status != http.StatusCreated {
		t.Fatalf("create priv board: %d %s", privBoardRes.status, string(privBoardRes.raw))
	}

	// Capture board metadata_version BEFORE autosave draft update.
	metaVerBefore := scalar(`SELECT metadata_version FROM documents WHERE id=$1`, pubBoardID)

	drainOutbox()

	// 3. Admin search hits file by filename, description, extension and board by extracted_text.
	searchAdmin := func(user, q string) resp {
		t.Helper()
		return doReq(http.MethodGet, "/projects/mtsproj/search?q="+strings.ReplaceAll(q, " ", "%20"), user, "", nil)
	}
	assertAdminHit := func(user, q, wantDocID, wantDocKind string) {
		t.Helper()
		r := searchAdmin(user, q)
		if r.status != http.StatusOK {
			t.Fatalf("admin search %q: %d %s", q, r.status, string(r.raw))
		}
		items, _ := r.body["items"].([]any)
		for _, raw := range items {
			hit := raw.(map[string]any)
			if hit["documentId"] == wantDocID {
				if hit["documentKind"] != wantDocKind {
					t.Fatalf("query %q hit %s documentKind=%v, want %s", q, wantDocID, hit["documentKind"], wantDocKind)
				}
				if hit["locale"] != "und" {
					t.Fatalf("query %q hit %s locale=%v, want und", q, wantDocID, hit["locale"])
				}
				return
			}
		}
		t.Fatalf("query %q did not hit %s: %s", q, wantDocID, string(r.raw))
	}

	assertAdminHit("mtsa", "failover-guide.pdf", pubFileID, "file")
	assertAdminHit("mtsa", "Emergency runbook", pubFileID, "file")
	assertAdminHit("mtsa", "pdf", pubFileID, "file")
	assertAdminHit("mtsa", "QuantumProxy", pubBoardID, "board")

	// Update board draft (title/content only) -> emits core.change.v1 WITHOUT changing metadata_version.
	getDraft := doReq(http.MethodGet, "/documents/"+pubBoardID+"/board", "mtse", "", nil)
	if getDraft.status != http.StatusOK {
		t.Fatalf("get board draft: %d %s", getDraft.status, string(getDraft.raw))
	}
	saveDraftBody, _ := json.Marshal(map[string]any{
		"schemaJson": `{"schemaVersion":1,"elements":[{"id":"n2","type":"rectangle","text":"OmegaRelay EdgeMesh"}],"edges":[]}`,
		"svgContent": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600"><text>OmegaRelay EdgeMesh</text></svg>`,
		"widthPx":    800,
		"heightPx":   600,
	})
	saveDraftRes := doReq(http.MethodPut, "/documents/"+pubBoardID+"/board/draft", "mtse", string(saveDraftBody), map[string]string{"If-Match": getDraft.etag})
	if saveDraftRes.status != http.StatusOK {
		t.Fatalf("save board draft: %d %s", saveDraftRes.status, string(saveDraftRes.raw))
	}
	metaVerAfter := scalar(`SELECT metadata_version FROM documents WHERE id=$1`, pubBoardID)
	if metaVerBefore != metaVerAfter {
		t.Fatalf("board draft autosave mutated documents.metadata_version: %s -> %s", metaVerBefore, metaVerAfter)
	}
	drainOutbox()
	assertAdminHit("mtsa", "OmegaRelay", pubBoardID, "board")

	// 4. RBAC zero-leak checks: cross-project 404, unauthorized space 0 hits / 0 counts.
	foreignRes := searchAdmin("mtsf", "failover-guide.pdf")
	if foreignRes.status != http.StatusNotFound {
		t.Fatalf("cross-project search want 404, got %d %s", foreignRes.status, string(foreignRes.raw))
	}
	privFileSearch := searchAdmin("mtsv", "Secret Budget")
	if privFileSearch.status != http.StatusOK || int(privFileSearch.body["total"].(float64)) != 0 {
		t.Fatalf("unauthorized viewer leaked private file: %d %s", privFileSearch.status, string(privFileSearch.raw))
	}
	privBoardSearch := searchAdmin("mtsv", "VaultSecretCluster")
	if privBoardSearch.status != http.StatusOK || int(privBoardSearch.body["total"].(float64)) != 0 {
		t.Fatalf("unauthorized viewer leaked private board: %d %s", privBoardSearch.status, string(privBoardSearch.raw))
	}
	if strings.Contains(string(privFileSearch.raw), privFileID) || strings.Contains(string(privFileSearch.raw), "Secret Budget") {
		t.Fatalf("response leaked private file title or id: %s", string(privFileSearch.raw))
	}

	// 5. Trash immediately removes from admin index; restore re-indexes; rebuild keeps exact set.
	fileMeta := doReq(http.MethodGet, "/documents/"+pubFileID, "mtse", "", nil)
	if fileMeta.status != http.StatusOK {
		t.Fatalf("get file meta: %d %s", fileMeta.status, string(fileMeta.raw))
	}
	delRes := doReq(http.MethodDelete, "/documents/"+pubFileID, "mtse", `{"childrenStrategy":"promote"}`, map[string]string{"If-Match": fileMeta.etag})
	if delRes.status != http.StatusOK {
		t.Fatalf("delete file: %d %s", delRes.status, string(delRes.raw))
	}
	drainOutbox()
	afterDel := searchAdmin("mtsa", "failover-guide.pdf")
	if int(afterDel.body["total"].(float64)) != 0 {
		t.Fatalf("trashed file still searchable: %s", string(afterDel.raw))
	}

	trashRes := doReq(http.MethodGet, "/spaces/mtss_pub/trash", "mtse", "", nil)
	if trashRes.status != http.StatusOK {
		t.Fatalf("get space trash: %d %s", trashRes.status, string(trashRes.raw))
	}
	var trashETag string
	docs, _ := trashRes.body["documents"].([]any)
	for _, raw := range docs {
		item := raw.(map[string]any)
		if item["documentId"] == pubFileID {
			trashETag, _ = item["etag"].(string)
			break
		}
	}
	if trashETag == "" {
		t.Fatalf("trashed file missing from space trash: %s", string(trashRes.raw))
	}
	restoreRes := doReq(http.MethodPost, "/documents/"+pubFileID+"/restore", "mtse", `{}`, map[string]string{"If-Match": trashETag})
	if restoreRes.status != http.StatusOK {
		t.Fatalf("restore file: %d %s", restoreRes.status, string(restoreRes.raw))
	}
	drainOutbox()
	assertAdminHit("mtsa", "failover-guide.pdf", pubFileID, "file")

	if _, _, err := search.ReconcileProject(ctx, pool, engine, "mtsproj"); err != nil {
		t.Fatalf("ReconcileProject: %v", err)
	}
	assertAdminHit("mtsa", "failover-guide.pdf", pubFileID, "file")
	assertAdminHit("mtsa", "OmegaRelay", pubBoardID, "board")

	// 6. Approve file v1 & board v1, then edit board draft to a leak token before publishing.
	fileEd := doReq(http.MethodGet, "/documents/"+pubFileID+"/file/editorial", "mtse", "", nil)
	fileSub := doReq(http.MethodPost, "/documents/"+pubFileID+"/file/editorial", "mtse",
		`{"action":"submit","version":1,"expectedApprovedVersion":null}`,
		map[string]string{"If-Match": fileEd.etag, "Idempotency-Key": "mts-file-sub-1"})
	if fileSub.status != http.StatusOK {
		t.Fatalf("file submit: %d %s", fileSub.status, string(fileSub.raw))
	}
	fileEdRev := doReq(http.MethodGet, "/documents/"+pubFileID+"/file/editorial", "mtsr", "", nil)
	fileApp := doReq(http.MethodPost, "/documents/"+pubFileID+"/file/editorial", "mtsr",
		`{"action":"approve","version":1,"expectedApprovedVersion":null}`,
		map[string]string{"If-Match": fileEdRev.etag, "Idempotency-Key": "mts-file-app-1"})
	if fileApp.status != http.StatusOK {
		t.Fatalf("file approve: %d %s", fileApp.status, string(fileApp.raw))
	}

	boardVer := doReq(http.MethodPost, "/documents/"+pubBoardID+"/board/versions", "mtse", `{"note":"v1 release"}`, map[string]string{"Idempotency-Key": "mts-board-ver-1"})
	if boardVer.status != http.StatusCreated {
		t.Fatalf("board snapshot: %d %s", boardVer.status, string(boardVer.raw))
	}
	boardEd := doReq(http.MethodGet, "/documents/"+pubBoardID+"/board/editorial", "mtse", "", nil)
	boardSub := doReq(http.MethodPost, "/documents/"+pubBoardID+"/board/editorial", "mtse",
		`{"action":"submit","version":1}`,
		map[string]string{"If-Match": boardEd.etag, "Idempotency-Key": "mts-board-sub-1"})
	if boardSub.status != http.StatusOK {
		t.Fatalf("board submit: %d %s", boardSub.status, string(boardSub.raw))
	}
	boardEdRev := doReq(http.MethodGet, "/documents/"+pubBoardID+"/board/editorial", "mtsr", "", nil)
	boardApp := doReq(http.MethodPost, "/documents/"+pubBoardID+"/board/editorial", "mtsr",
		`{"action":"approve","version":1}`,
		map[string]string{"If-Match": boardEdRev.etag, "Idempotency-Key": "mts-board-app-1"})
	if boardApp.status != http.StatusOK {
		t.Fatalf("board approve: %d %s", boardApp.status, string(boardApp.raw))
	}

	// Draft-only edit AFTER approval — must never leak to reader search.
	getDraft2 := doReq(http.MethodGet, "/documents/"+pubBoardID+"/board", "mtse", "", nil)
	leakBody, _ := json.Marshal(map[string]any{
		"schemaJson": `{"schemaVersion":1,"elements":[{"id":"n3","type":"rectangle","text":"OmegaRelay DraftOnlyLeakToken"}],"edges":[]}`,
		"svgContent": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600"><text>OmegaRelay DraftOnlyLeakToken</text></svg>`,
	})
	if res := doReq(http.MethodPut, "/documents/"+pubBoardID+"/board/draft", "mtse", string(leakBody), map[string]string{"If-Match": getDraft2.etag}); res.status != http.StatusOK {
		t.Fatalf("draft leak update: %d %s", res.status, string(res.raw))
	}
	drainOutbox()

	// Create site (default includeNonKdocFiles=true), publish & activate.
	siteRes := doReq(http.MethodPost, "/projects/mtsproj/sites", "mtsa",
		`{"name":"MTS Docs","template":"help-center","ownerUserId":"mtsa"}`,
		map[string]string{"Idempotency-Key": "mts-site-1"})
	if siteRes.status != http.StatusCreated {
		t.Fatalf("create site: %d %s", siteRes.status, string(siteRes.raw))
	}
	siteID := siteRes.body["siteId"].(string)
	srcGet := doReq(http.MethodGet, "/sites/"+siteID+"/sources", "mtsa", "", nil)
	if res := doReq(http.MethodPut, "/sites/"+siteID+"/sources", "mtsa",
		`{"sources":[{"kind":"space","label":"Public","spaceId":"mtss_pub","rootNodeId":null}]}`,
		map[string]string{"If-Match": srcGet.etag}); res.status != http.StatusOK {
		t.Fatalf("put sources: %d %s", res.status, string(res.raw))
	}

	publishAndActivate := func(tag string) {
		t.Helper()
		pub := doReq(http.MethodPost, "/sites/"+siteID+"/publications", "mtsa", `{}`, map[string]string{"Idempotency-Key": "mts-pub-" + tag})
		if pub.status != http.StatusCreated {
			t.Fatalf("create pub %s: %d %s", tag, pub.status, string(pub.raw))
		}
		pubID := pub.body["publicationId"].(string)
		bld := doReq(http.MethodPost, "/sites/"+siteID+"/publications/"+pubID+"/builds", "mtsa", `{"retryOf":null}`, map[string]string{"Idempotency-Key": "mts-bld-" + tag})
		if bld.status != http.StatusCreated && bld.status != http.StatusAccepted {
			t.Fatalf("create build %s: %d %s", tag, bld.status, string(bld.raw))
		}
		buildID := bld.body["buildId"].(string)
		drainOutbox()
		cmp := doReq(http.MethodGet, fmt.Sprintf("/sites/%s/builds/%s/activation", siteID, buildID), "mtsa", "", nil)
		if cmp.status != http.StatusOK {
			t.Fatalf("get activation comparison %s: %d %s", tag, cmp.status, string(cmp.raw))
		}
		act := doReq(http.MethodPost, fmt.Sprintf("/sites/%s/builds/%s/activation", siteID, buildID), "mtsa",
			fmt.Sprintf(`{"confirmed":true,"comparisonToken":%q}`, cmp.body["comparisonToken"].(string)),
			map[string]string{"Idempotency-Key": "mts-act-" + tag})
		if act.status != http.StatusOK && act.status != http.StatusCreated {
			t.Fatalf("activate %s: %d %s", tag, act.status, string(act.raw))
		}
		drainOutbox()
	}

	publishAndActivate("v1")

	searchReader := func(q string) resp {
		t.Helper()
		return doReq(http.MethodGet, "/public/sites/"+siteID+"/search?q="+strings.ReplaceAll(q, " ", "%20"), "", "", nil)
	}
	assertReaderHit := func(q, wantDocID, wantDocKind string) {
		t.Helper()
		r := searchReader(q)
		if r.status != http.StatusOK {
			t.Fatalf("reader search %q: %d %s", q, r.status, string(r.raw))
		}
		for _, raw := range r.body["items"].([]any) {
			hit := raw.(map[string]any)
			if hit["documentId"] == wantDocID {
				if hit["documentKind"] != wantDocKind {
					t.Fatalf("reader %q hit %s documentKind=%v, want %s", q, wantDocID, hit["documentKind"], wantDocKind)
				}
				if _, leaked := hit["editorialState"]; leaked {
					t.Fatalf("reader search leaked editorialState: %+v", hit)
				}
				return
			}
		}
		t.Fatalf("reader search %q did not hit %s: %s", q, wantDocID, string(r.raw))
	}

	assertReaderHit("failover-guide.pdf", pubFileID, "file")
	assertReaderHit("OmegaRelay", pubBoardID, "board")
	if leak := searchReader("DraftOnlyLeakToken"); int(leak.body["total"].(float64)) != 0 {
		t.Fatalf("draft board edit leaked into reader search: %s", string(leak.raw))
	}

	// Disable includeNonKdocFiles and activate a new publication -> old file/board removed!
	siteBeforeOff := doReq(http.MethodGet, "/sites/"+siteID, "mtsa", "", nil)
	if res := doReq(http.MethodPut, "/sites/"+siteID+"/draft", "mtsa",
		`{"name":"MTS Docs","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en","enabledLocales":["en"],"missingLocalePolicy":"hide","fallbackLocale":null,"accessMode":"public","themePreset":"help-center","includeNonKdocFiles":false}`,
		map[string]string{"If-Match": siteBeforeOff.etag}); res.status != http.StatusOK {
		t.Fatalf("disable includeNonKdocFiles: %d %s", res.status, string(res.raw))
	}
	publishAndActivate("v2-off")
	if offFile := searchReader("failover-guide.pdf"); int(offFile.body["total"].(float64)) != 0 {
		t.Fatalf("disabled includeNonKdocFiles still returned file hit: %s", string(offFile.raw))
	}
	if offBoard := searchReader("OmegaRelay"); int(offBoard.body["total"].(float64)) != 0 {
		t.Fatalf("disabled includeNonKdocFiles still returned board hit: %s", string(offBoard.raw))
	}

	// 7. AI & RAG isolation guardrails.
	assertRejectedNonKdoc := func(label string, r resp) {
		t.Helper()
		if r.status != http.StatusUnprocessableEntity {
			t.Fatalf("%s: want 422, got %d %s", label, r.status, string(r.raw))
		}
		if !strings.Contains(string(r.raw), "document_kind_not_supported") {
			t.Fatalf("%s: missing document_kind_not_supported code: %s", label, string(r.raw))
		}
	}
	for _, targetID := range []string{pubFileID, pubBoardID} {
		authoringBody, _ := json.Marshal(map[string]any{
			"targetType": "document",
			"entityId":   targetID,
			"locale":     "en",
			"action":     "rewrite",
			"selectedKdoc": map[string]any{
				"schema":  "kdoc",
				"version": 1,
				"type":    "document",
				"content": []map[string]any{
					{
						"type":    "paragraph",
						"id":      "blk-target-1",
						"content": []map[string]any{{"type": "text", "text": "hello"}},
					},
				},
			},
			"selectedText": "hello",
		})
		assertRejectedNonKdoc("authoring "+targetID, doReq(http.MethodPost, "/projects/mtsproj/ai/authoring/stream", "mtse",
			string(authoringBody), nil))
		assertRejectedNonKdoc("translate "+targetID, doReq(http.MethodPost, "/documents/"+targetID+"/ai/translate-variant", "mtse",
			`{"sourceLocale":"en","targetLocale":"zh-CN","basis":"working_copy"}`,
			map[string]string{"Idempotency-Key": "mts-tr-" + targetID}))
		assertRejectedNonKdoc("translate stream "+targetID, doReq(http.MethodPost, "/documents/"+targetID+"/ai/translate-variant/stream", "mtse",
			`{"sourceLocale":"en","targetLocale":"zh-CN","basis":"working_copy"}`, nil))
		assertRejectedNonKdoc("faq drafts "+targetID, doReq(http.MethodPost, "/projects/mtsproj/ai/generate-faq-drafts", "mtse",
			fmt.Sprintf(`{"sourceDocumentIds":[%q],"locale":"en","basis":"working_copy"}`, targetID),
			map[string]string{"Idempotency-Key": "mts-fq-" + targetID}))
	}

	// Zero dirty chunk queue rows, zero chunk projection errors, zero chunks for file/board.
	if got := scalar(`SELECT count(*)::text FROM admin_chunk_projection_queue WHERE project_id='mtsproj' AND entity_id IN ($1,$2,$3)`, pubFileID, privFileID, pubBoardID); got != "0" {
		t.Fatalf("expected 0 dirty chunk queue rows for file/board, got %s", got)
	}
	if got := scalar(`SELECT count(*)::text FROM ai_chunk_projection_inbox WHERE project_id='mtsproj' AND last_error IS NOT NULL`); got != "0" {
		t.Fatalf("expected 0 chunk inbox errors for file/board, got %s", got)
	}
	adminChunks, err := search.LoadAdminProjectChunks(ctx, pool, "mtsproj", "mock:d384:0", search.ChunkOptions{})
	if err != nil {
		t.Fatalf("LoadAdminProjectChunks: %v", err)
	}
	if len(adminChunks) != 0 {
		t.Fatalf("expected 0 admin chunks for file/board-only project, got %d", len(adminChunks))
	}
	serving, err := search.LoadServingPublication(ctx, pool, siteID)
	if err != nil {
		t.Fatalf("LoadServingPublication: %v", err)
	}
	readerChunks, err := search.BuildReaderChunksForServing(ctx, pool, siteID, serving, "mock:d384:0", search.ChunkOptions{})
	if err != nil {
		t.Fatalf("BuildReaderChunksForServing: %v", err)
	}
	if len(readerChunks) != 0 {
		t.Fatalf("expected 0 reader chunks for file/board-only site, got %d", len(readerChunks))
	}
}
