package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

func makeTinyPNGBase64() string {
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: 255, G: 255, B: 255, A: 255})
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

func TestBoardDocumentsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + RustFS + HTTP")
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

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}

	exec(`INSERT INTO organizations(id,name) VALUES('mbdo','Board Org'),('mbdfo','Foreign Board Org');
 INSERT INTO users(id,display_name) VALUES
  ('mbda','Board Admin'),('mbde','Board Editor'),('mbdr','Board Reviewer'),('mbdv','Board Viewer'),('mbdf','Foreign User');
 INSERT INTO organization_memberships VALUES
  ('mbdo','mbda','administrator'),('mbdo','mbde','editor'),('mbdo','mbdr','reviewer'),('mbdo','mbdv','viewer'),('mbdfo','mbdf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,lifecycle,metadata_version) VALUES
  ('mbdp','mbdo','Board Project','en','active','mbdp1'),
  ('mbdpa','mbdo','Archived Board Project','en','archived','mbdpa1'),
  ('mbdfp','mbdfo','Foreign Board Project','en','active','mbdfp1');
 INSERT INTO project_memberships VALUES
  ('mbdp','mbda','administrator'),('mbdp','mbde','editor'),('mbdp','mbdr','reviewer'),('mbdp','mbdv','viewer'),
  ('mbdpa','mbda','administrator'),('mbdfp','mbdf','administrator');
 INSERT INTO spaces(id,project_id,name,default_locale,lifecycle) VALUES
  ('mbds','mbdp','Main Board Space','en','active'),
  ('mbds2','mbdp','Second Board Space','en','active'),
  ('mbdsa','mbdp','Archived Board Space','en','archived'),
  ('mbdspa','mbdpa','Space in Archived Proj','en','active'),
  ('mbdsf','mbdfp','Foreign Board Space','en','active');
 INSERT INTO documents(id,project_id,space_id,metadata_version,slug,document_kind) VALUES
  ('mbdkdoc','mbdp','mbds','mbdk1','parent-guide','kdoc'),
  ('mbdfile','mbdp','mbds','mbdf1','spec-pdf','file');
 INSERT INTO document_variants(document_id,locale) VALUES('mbdkdoc','en');
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
  ('mbdkdoc','en','mbdwc1','Parent Guide','Internal','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"b_1","content":[{"type":"text","text":"hi"}]}]}'::jsonb);
 INSERT INTO document_file_states(document_id,project_id,title,current_version,editorial_state)
  VALUES('mbdfile','mbdp','Spec PDF',1,'draft');
 INSERT INTO document_file_versions(document_id,version,project_id,object_key,original_filename,extension,declared_media_type,media_type,byte_size,sha256,note,created_by_user_id)
  VALUES('mbdfile',1,'mbdp','files/mbdp/mbdfile/v1','spec.pdf','.pdf','application/pdf','application/octet-stream',12,repeat('f',64),'','mbde');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version) VALUES
  ('mbdfld','mbds','folder',NULL,1,'Diagrams','mbdfn1');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
  ('mbdkdoc','mbds','document','mbdfld',1,'mbdkdoc','mbdknode1'),
  ('mbdfile','mbds','document',NULL,2,'mbdfile','mbdfnode1');`)

	tokens := map[string]string{}
	for _, user := range []string{"mbda", "mbde", "mbdr", "mbdv", "mbdf"} {
		token := "board-docs-token-" + user + strings.Repeat("y", 36)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), user)
	}

	srv := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store).WithInlineDocumentLinks(true)))
	defer srv.Close()
	client := &http.Client{Timeout: 20 * time.Second}

	captureContract := func(op string, res *http.Response, raw []byte) {
		t.Helper()
		if res.StatusCode >= 500 && res.StatusCode != 503 {
			return
		}
		h := map[string]string{"cache-control": res.Header.Get("Cache-Control")}
		if ct := res.Header.Get("Content-Type"); ct != "" {
			h["content-type"] = ct
		}
		for _, k := range []string{"ETag", "WWW-Authenticate", "Content-Disposition", "X-Content-Type-Options", "Content-Security-Policy"} {
			if v := res.Header.Get(k); v != "" {
				h[strings.ToLower(k)] = v
			}
		}
		var bodyVal any
		if res.StatusCode == 304 || res.StatusCode == 204 {
			bodyVal = nil
		} else if strings.HasPrefix(res.Header.Get("Content-Type"), "image/svg+xml") {
			bodyVal = base64.StdEncoding.EncodeToString(raw)
		} else if strings.HasPrefix(res.Header.Get("Content-Type"), "image/png") {
			bodyVal = base64.StdEncoding.EncodeToString(raw)
		} else if len(raw) > 0 {
			var decoded any
			if json.Unmarshal(raw, &decoded) == nil {
				bodyVal = decoded
			}
		}
		capture, _ := json.Marshal(map[string]any{
			"operationId": op,
			"status":      res.StatusCode,
			"input":       map[string]any{"headers": h, "body": bodyVal},
		})
		t.Logf("LIVE_CONTRACT %s", capture)
	}

	doJSON := func(op, method, path, user string, headers map[string]string, body any) (*http.Response, []byte, map[string]any) {
		t.Helper()
		var reader io.Reader
		if body != nil {
			b, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			reader = bytes.NewReader(b)
		}
		req, err := http.NewRequest(method, srv.URL+path, reader)
		if err != nil {
			t.Fatal(err)
		}
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		if op != "" {
			captureContract(op, res, raw)
		}
		var parsed map[string]any
		if strings.Contains(res.Header.Get("Content-Type"), "json") && len(raw) > 0 {
			_ = json.Unmarshal(raw, &parsed)
		}
		return res, raw, parsed
	}

	// 1. Create board at root, under folder, and under kdoc; reject under file/board.
	res, raw, boardDoc := doJSON("createSpaceBoard", http.MethodPost, "/api/v1/spaces/mbds/boards", "mbde",
		map[string]string{"Idempotency-Key": "board-create-key-0001"},
		map[string]any{"title": "System Architecture", "description": "Main system diagram"},
	)
	if res.StatusCode != 201 {
		t.Fatalf("createSpaceBoard status=%d body=%s", res.StatusCode, raw)
	}
	boardID := boardDoc["documentId"].(string)
	if boardDoc["documentKind"] != "board" {
		t.Fatalf("expected documentKind=board, got %v", boardDoc["documentKind"])
	}
	if variants, ok := boardDoc["variants"].([]any); !ok || len(variants) != 0 {
		t.Fatalf("expected empty variants array for board, got %v", boardDoc["variants"])
	}
	if boardDoc["board"] == nil {
		t.Fatalf("expected board summary on Document response")
	}

	// Idempotent replay returns same document; reused key with different body returns 409.
	resReplay, _, replayDoc := doJSON("", http.MethodPost, "/api/v1/spaces/mbds/boards", "mbde",
		map[string]string{"Idempotency-Key": "board-create-key-0001"},
		map[string]any{"title": "System Architecture", "description": "Main system diagram"},
	)
	if resReplay.StatusCode != 201 || replayDoc["documentId"] != boardID {
		t.Fatalf("idempotency replay failed: status=%d doc=%v", resReplay.StatusCode, replayDoc)
	}
	resReuse, _, _ := doJSON("", http.MethodPost, "/api/v1/spaces/mbds/boards", "mbde",
		map[string]string{"Idempotency-Key": "board-create-key-0001"},
		map[string]any{"title": "Different Title"},
	)
	if resReuse.StatusCode != 409 {
		t.Fatalf("expected 409 for reused idempotency key, got %d", resReuse.StatusCode)
	}

	// Duplicate title auto-avoids slug; placing under folder & kdoc succeeds.
	resFolder, rawFolder, _ := doJSON("", http.MethodPost, "/api/v1/spaces/mbds/boards", "mbde",
		map[string]string{"Idempotency-Key": "board-create-key-0002"},
		map[string]any{"title": "System Architecture", "parentNodeId": "mbdfld"},
	)
	if resFolder.StatusCode != 201 {
		t.Fatalf("create board in folder failed: %d %s", resFolder.StatusCode, rawFolder)
	}
	resKdocChild, rawKdocChild, _ := doJSON("", http.MethodPost, "/api/v1/spaces/mbds/boards", "mbde",
		map[string]string{"Idempotency-Key": "board-create-key-0003"},
		map[string]any{"title": "Child Diagram", "parentNodeId": "mbdkdoc"},
	)
	if resKdocChild.StatusCode != 201 {
		t.Fatalf("create board under kdoc failed: %d %s", resKdocChild.StatusCode, rawKdocChild)
	}
	// Leaf constraint: reject mounting under file or board.
	for _, parent := range []string{"mbdfile", boardID} {
		rLeaf, _, _ := doJSON("", http.MethodPost, "/api/v1/spaces/mbds/boards", "mbde",
			map[string]string{"Idempotency-Key": "board-leaf-key-" + parent},
			map[string]any{"title": "Illegal", "parentNodeId": parent},
		)
		if rLeaf.StatusCode != 422 {
			t.Fatalf("expected 422 mounting board under %s, got %d", parent, rLeaf.StatusCode)
		}
	}

	// Permissions & archive boundaries on create.
	if r, _, _ := doJSON("", http.MethodPost, "/api/v1/spaces/mbds/boards", "mbdv",
		map[string]string{"Idempotency-Key": "board-viewer-create-01"}, map[string]any{"title": "Denied"}); r.StatusCode != 403 {
		t.Fatalf("viewer create expected 403, got %d", r.StatusCode)
	}
	if r, _, _ := doJSON("", http.MethodPost, "/api/v1/spaces/mbds/boards", "mbdf",
		map[string]string{"Idempotency-Key": "board-foreign-create-01"}, map[string]any{"title": "Foreign"}); r.StatusCode != 404 {
		t.Fatalf("foreign create expected 404, got %d", r.StatusCode)
	}
	if r, _, _ := doJSON("", http.MethodPost, "/api/v1/spaces/mbdsa/boards", "mbda",
		map[string]string{"Idempotency-Key": "board-arch-space-01"}, map[string]any{"title": "Archived"}); r.StatusCode != 409 {
		t.Fatalf("archived space create expected 409, got %d", r.StatusCode)
	}

	// 2. Read draft & draft SVG (+ conditional GET 304 + sandbox CSP headers).
	resGet, rawGet, draft := doJSON("getBoardDraft", http.MethodGet, "/api/v1/documents/"+boardID+"/board", "mbdv", nil, nil)
	if resGet.StatusCode != 200 {
		t.Fatalf("getBoardDraft status=%d body=%s", resGet.StatusCode, rawGet)
	}
	draftETag := resGet.Header.Get("ETag")
	if draftETag == "" || draft["currentVersion"] != nil {
		t.Fatalf("unexpected draft metadata: etag=%s currentVersion=%v", draftETag, draft["currentVersion"])
	}
	if r304, _, _ := doJSON("getBoardDraft", http.MethodGet, "/api/v1/documents/"+boardID+"/board", "mbdv", map[string]string{"If-None-Match": draftETag}, nil); r304.StatusCode != 304 {
		t.Fatalf("expected 304 for getBoardDraft, got %d", r304.StatusCode)
	}

	resSvg, rawSvg, _ := doJSON("getBoardDraftSvg", http.MethodGet, "/api/v1/documents/"+boardID+"/board/draft/svg", "mbdv", nil, nil)
	if resSvg.StatusCode != 200 {
		t.Fatalf("getBoardDraftSvg status=%d body=%s", resSvg.StatusCode, rawSvg)
	}
	if !strings.HasPrefix(resSvg.Header.Get("Content-Type"), "image/svg+xml") ||
		resSvg.Header.Get("Content-Security-Policy") != "sandbox" ||
		resSvg.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing SVG sandbox headers: %v", resSvg.Header)
	}
	svgETag := resSvg.Header.Get("ETag")
	if r304, _, _ := doJSON("getBoardDraftSvg", http.MethodGet, "/api/v1/documents/"+boardID+"/board/draft/svg", "mbdv", map[string]string{"If-None-Match": svgETag}, nil); r304.StatusCode != 304 {
		t.Fatalf("expected 304 for getBoardDraftSvg, got %d", r304.StatusCode)
	}

	// 3. High-frequency mutable draft saves: 428 missing If-Match, 412 stale If-Match,
	// SVG XSS rejections, and no milestone version bump / PNG / review trigger.
	if r, _, _ := doJSON("saveBoardDraft", http.MethodPut, "/api/v1/documents/"+boardID+"/board/draft", "mbde", nil, map[string]any{"title": "No Match"}); r.StatusCode != 428 {
		t.Fatalf("expected 428 missing If-Match, got %d", r.StatusCode)
	}
	schemaV2 := `{"schemaVersion":1,"elements":[{"id":"n1","type":"rect","label":"Gateway Service"}],"edges":[]}`
	svgV2 := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 500" width="900" height="500"><rect x="10" y="10" width="100" height="60"/></svg>`
	for _, badSvg := range []string{
		`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
		`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>`,
		`<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject></svg>`,
		`<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/a.png"/></svg>`,
	} {
		rBad, _, _ := doJSON("", http.MethodPut, "/api/v1/documents/"+boardID+"/board/draft", "mbde",
			map[string]string{"If-Match": draftETag},
			map[string]any{"schemaJson": schemaV2, "svgContent": badSvg, "widthPx": 900, "heightPx": 500},
		)
		if rBad.StatusCode != 422 {
			t.Fatalf("expected 422 for unsafe SVG %q, got %d", badSvg, rBad.StatusCode)
		}
	}

	resSave, rawSave, savedDraft := doJSON("saveBoardDraft", http.MethodPut, "/api/v1/documents/"+boardID+"/board/draft", "mbde",
		map[string]string{"If-Match": draftETag},
		map[string]any{"title": "System Architecture v2", "description": "Updated desc", "schemaJson": schemaV2, "svgContent": svgV2, "widthPx": 900, "heightPx": 500},
	)
	if resSave.StatusCode != 200 {
		t.Fatalf("saveBoardDraft status=%d body=%s", resSave.StatusCode, rawSave)
	}
	if savedDraft["currentVersion"] != nil || savedDraft["editorialState"] != "draft" {
		t.Fatalf("draft save must not create version or trigger review: %v", savedDraft)
	}
	if !strings.Contains(savedDraft["extractedText"].(string), "Gateway Service") {
		t.Fatalf("expected extractedText to contain Gateway Service, got %q", savedDraft["extractedText"])
	}
	// Stale ETag returns 412.
	if r412, _, _ := doJSON("", http.MethodPut, "/api/v1/documents/"+boardID+"/board/draft", "mbde",
		map[string]string{"If-Match": draftETag},
		map[string]any{"title": "Stale"},
	); r412.StatusCode != 412 {
		t.Fatalf("expected 412 for stale If-Match, got %d", r412.StatusCode)
	}
	draftETag = resSave.Header.Get("ETag")

	// Cannot submit review before saving a milestone snapshot.
	resEd0, _, _ := doJSON("getBoardEditorial", http.MethodGet, "/api/v1/documents/"+boardID+"/board/editorial", "mbde", nil, nil)
	if resEd0.StatusCode != 200 {
		t.Fatalf("getBoardEditorial status=%d", resEd0.StatusCode)
	}
	edETag := resEd0.Header.Get("ETag")
	if rNoSnap, _, _ := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/board/editorial", "mbde",
		map[string]string{"If-Match": edETag},
		map[string]any{"action": "submit"},
	); rNoSnap.StatusCode != 409 {
		t.Fatalf("expected 409 submitting board with no snapshot, got %d", rNoSnap.StatusCode)
	}

	// 4. Freeze milestone snapshots (v1 from draft with PNG, v2 inline), list history, export SVG/PNG, restore v1 -> v3.
	resV1, rawV1, v1 := doJSON("createBoardVersion", http.MethodPost, "/api/v1/documents/"+boardID+"/board/versions", "mbde",
		map[string]string{"Idempotency-Key": "board-snap-key-0001"},
		map[string]any{"note": "Initial architecture", "pngBase64": makeTinyPNGBase64()},
	)
	if resV1.StatusCode != 201 || int(v1["version"].(float64)) != 1 || v1["hasPng"] != true {
		t.Fatalf("createBoardVersion v1 failed: status=%d body=%s", resV1.StatusCode, rawV1)
	}
	// Verify snapshot did not trigger review.
	var edStateAfterSnap string
	_ = pool.QueryRow(ctx, `SELECT editorial_state::text FROM document_board_states WHERE document_id=$1`, boardID).Scan(&edStateAfterSnap)
	if edStateAfterSnap != "draft" {
		t.Fatalf("snapshot must not trigger review, got %s", edStateAfterSnap)
	}

	schemaV3 := `{"schemaVersion":1,"elements":[{"id":"n1","type":"rect","label":"Gateway v2"}],"edges":[]}`
	svgV3 := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 920 520" width="920" height="520"><circle cx="40" cy="40" r="20"/></svg>`
	resV2, rawV2, v2 := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/board/versions", "mbde",
		map[string]string{"Idempotency-Key": "board-snap-key-0002"},
		map[string]any{"note": "Second milestone", "schemaJson": schemaV3, "svgContent": svgV3, "widthPx": 920, "heightPx": 520},
	)
	if resV2.StatusCode != 201 || int(v2["version"].(float64)) != 2 {
		t.Fatalf("createBoardVersion v2 failed: status=%d body=%s", resV2.StatusCode, rawV2)
	}

	// Restore v1 -> creates v3 pointing to v1's immutable drawing artifacts and updates draft.
	resV3, rawV3, v3 := doJSON("restoreBoardVersion", http.MethodPost, "/api/v1/documents/"+boardID+"/board/versions/1/restore", "mbde",
		map[string]string{"Idempotency-Key": "board-restore-key-0001"},
		map[string]any{"note": "Rollback to v1"},
	)
	if resV3.StatusCode != 201 || int(v3["version"].(float64)) != 3 || int(v3["restoredFromVersion"].(float64)) != 1 {
		t.Fatalf("restoreBoardVersion failed: status=%d body=%s", resV3.StatusCode, rawV3)
	}

	resList, _, verList := doJSON("listBoardVersions", http.MethodGet, "/api/v1/documents/"+boardID+"/board/versions", "mbdv", nil, nil)
	if resList.StatusCode != 200 || len(verList["items"].([]any)) != 3 {
		t.Fatalf("listBoardVersions failed: status=%d body=%v", resList.StatusCode, verList)
	}

	// Export version 1 SVG & PNG with sandbox headers + 304.
	resExpSvg, _, _ := doJSON("getBoardVersionContent", http.MethodGet, "/api/v1/documents/"+boardID+"/board/versions/1/content?format=svg&download=true", "mbdv", nil, nil)
	if resExpSvg.StatusCode != 200 || resExpSvg.Header.Get("Content-Security-Policy") != "sandbox" || !strings.HasPrefix(resExpSvg.Header.Get("Content-Disposition"), "attachment;") {
		t.Fatalf("export version svg failed: status=%d headers=%v", resExpSvg.StatusCode, resExpSvg.Header)
	}
	if r304, _, _ := doJSON("getBoardVersionContent", http.MethodGet, "/api/v1/documents/"+boardID+"/board/versions/1/content?format=svg", "mbdv", map[string]string{"If-None-Match": resExpSvg.Header.Get("ETag")}, nil); r304.StatusCode != 304 {
		t.Fatalf("expected 304 for version content, got %d", r304.StatusCode)
	}
	resExpPng, rawExpPng, _ := doJSON("", http.MethodGet, "/api/v1/documents/"+boardID+"/board/versions/1/content?format=png", "mbdv", nil, nil)
	if resExpPng.StatusCode != 200 || !strings.HasPrefix(resExpPng.Header.Get("Content-Type"), "image/png") || len(rawExpPng) == 0 {
		t.Fatalf("export version png failed: status=%d ct=%s", resExpPng.StatusCode, resExpPng.Header.Get("Content-Type"))
	}

	// 5. Low-frequency four-state editorial workflow: submit -> return (reason required) -> submit -> approve -> draft save keeps approvedVersion!
	resEd, _, _ := doJSON("", http.MethodGet, "/api/v1/documents/"+boardID+"/board/editorial", "mbde", nil, nil)
	edETag = resEd.Header.Get("ETag")
	resSub, rawSub, subBody := doJSON("actOnBoardEditorial", http.MethodPost, "/api/v1/documents/"+boardID+"/board/editorial", "mbde",
		map[string]string{"If-Match": edETag},
		map[string]any{"action": "submit", "version": 3, "reviewerUserId": "mbdr"},
	)
	if resSub.StatusCode != 200 || subBody["editorialState"] != "in_review" || int(subBody["reviewVersion"].(float64)) != 3 {
		t.Fatalf("submit failed: status=%d body=%s", resSub.StatusCode, rawSub)
	}
	edETag = resSub.Header.Get("ETag")

	// assignedReviewerUserId=me matches the board for mbdr.
	resMine, _, mineList := doJSON("", http.MethodGet, "/api/v1/projects/mbdp/documents?assignedReviewerUserId=me", "mbdr", nil, nil)
	if resMine.StatusCode != 200 || int(mineList["total"].(float64)) < 1 {
		t.Fatalf("expected board in reviewer assigned queue: status=%d body=%v", resMine.StatusCode, mineList)
	}

	// Editor cannot approve or return; return requires reason.
	if r, _, _ := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/board/editorial", "mbde", map[string]string{"If-Match": edETag}, map[string]any{"action": "approve"}); r.StatusCode != 403 {
		t.Fatalf("editor approve expected 403, got %d", r.StatusCode)
	}
	if r, _, _ := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/board/editorial", "mbdr", map[string]string{"If-Match": edETag}, map[string]any{"action": "return"}); r.StatusCode != 422 {
		t.Fatalf("return without reason expected 422, got %d", r.StatusCode)
	}

	resRet, _, retBody := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/board/editorial", "mbdr",
		map[string]string{"If-Match": edETag}, map[string]any{"action": "return", "reason": "Need legend labels"},
	)
	if resRet.StatusCode != 200 || retBody["editorialState"] != "draft" {
		t.Fatalf("return failed: status=%d body=%v", resRet.StatusCode, retBody)
	}
	edETag = resRet.Header.Get("ETag")

	resSub2, _, _ := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/board/editorial", "mbde",
		map[string]string{"If-Match": edETag}, map[string]any{"action": "submit", "version": 3},
	)
	edETag = resSub2.Header.Get("ETag")
	resApp, _, appBody := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/board/editorial", "mbdr",
		map[string]string{"If-Match": edETag}, map[string]any{"action": "approve", "version": 3},
	)
	if resApp.StatusCode != 200 || appBody["editorialState"] != "approved" || int(appBody["approvedVersion"].(float64)) != 3 {
		t.Fatalf("approve failed: status=%d body=%v", resApp.StatusCode, appBody)
	}
	edETag = resApp.Header.Get("ETag")

	// Subsequent draft edit does NOT alter approvedVersion or editorialState!
	resFresh, _, _ := doJSON("", http.MethodGet, "/api/v1/documents/"+boardID+"/board", "mbde", nil, nil)
	resDraftAfterApp, _, afterApp := doJSON("", http.MethodPut, "/api/v1/documents/"+boardID+"/board/draft", "mbde",
		map[string]string{"If-Match": resFresh.Header.Get("ETag")},
		map[string]any{"schemaJson": schemaV3, "svgContent": svgV3, "widthPx": 920, "heightPx": 520},
	)
	if resDraftAfterApp.StatusCode != 200 || afterApp["editorialState"] != "approved" || int(afterApp["approvedVersion"].(float64)) != 3 || afterApp["hasUnapprovedChanges"] != true {
		t.Fatalf("draft edit after approval broke invariants: status=%d body=%v", resDraftAfterApp.StatusCode, afterApp)
	}

	// 6. KDoc exclusions (variant create, save-as-template, annotations, documentRef) & documentLink allowed!
	if r, _, _ := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/variants", "mbde",
		map[string]string{"Idempotency-Key": "board-var-deny-0001"}, map[string]any{"locale": "zh-CN", "mode": "blank", "title": "x", "audience": "Internal"}); r.StatusCode != 404 {
		t.Fatalf("expected 404 creating variant on board, got %d", r.StatusCode)
	}
	if r, raw, _ := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/save-as-template", "mbde",
		map[string]string{"Idempotency-Key": "board-tpl-deny-0001"}, map[string]any{"name": "Bad", "category": "custom", "locale": "en", "scope": "project"}); r.StatusCode != 422 || !bytes.Contains(raw, []byte("document_kind_not_supported")) {
		t.Fatalf("expected 422 document_kind_not_supported saving board as template, got %d %s", r.StatusCode, raw)
	}
	if r, raw, _ := doJSON("", http.MethodGet, "/api/v1/documents/"+boardID+"/annotation-threads?locale=en", "mbde", nil, nil); r.StatusCode != 400 {
		t.Fatalf("expected 400 listing annotation threads on board, got %d %s", r.StatusCode, raw)
	}
	if r, raw, _ := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/annotation-threads", "mbde",
		map[string]string{"Idempotency-Key": "board-annot-deny-0001"}, map[string]any{
			"locale": "en",
			"anchor": map[string]any{"kind": "block", "blockId": "b_1", "blockType": "paragraph", "excerpt": "hello"},
			"body":   "Annotations are not supported on board documents",
		}); r.StatusCode != 422 || !bytes.Contains(raw, []byte("document_kind_not_supported")) {
		t.Fatalf("expected 422 document_kind_not_supported creating annotation on board, got %d %s", r.StatusCode, raw)
	}

	// KDoc inline documentLink to board succeeds; block-level documentRef to board is rejected (422).
	resWc, _, wc := doJSON("", http.MethodGet, "/api/v1/documents/mbdkdoc/draft?locale=en", "mbde", nil, nil)
	if resWc.StatusCode != 200 {
		t.Fatalf("get working copy failed: %d", resWc.StatusCode)
	}
	linkBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{map[string]any{
			"type": "paragraph", "id": "b_1",
			"content": []any{map[string]any{
				"type": "text", "text": "View Board",
				"marks": []any{map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ_board_1", "documentId": boardID}}},
			}},
		}},
	}
	resSaveLink, rawSaveLink, _ := doJSON("", http.MethodPut, "/api/v1/documents/mbdkdoc/draft?locale=en", "mbde",
		map[string]string{"If-Match": resWc.Header.Get("ETag")},
		map[string]any{"title": wc["title"], "audience": wc["audience"], "expectedApprovedRevision": wc["approvedRevision"], "body": linkBody},
	)
	if resSaveLink.StatusCode != 200 {
		t.Fatalf("expected KDoc documentLink to board to succeed, got %d %s", resSaveLink.StatusCode, rawSaveLink)
	}
	refBody := map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{map[string]any{
			"type": "documentRef", "id": "b_ref_1", "attrs": map[string]any{"documentId": boardID, "blockId": "b_1"},
		}},
	}
	resSaveRef, _, _ := doJSON("", http.MethodPut, "/api/v1/documents/mbdkdoc/draft?locale=en", "mbde",
		map[string]string{"If-Match": resSaveLink.Header.Get("ETag")},
		map[string]any{"title": wc["title"], "audience": wc["audience"], "expectedApprovedRevision": wc["approvedRevision"], "body": refBody},
	)
	if resSaveRef.StatusCode != 422 {
		t.Fatalf("expected KDoc documentRef to board rejected with 422, got %d", resSaveRef.StatusCode)
	}

	// 7. Governance, cross-space duplicate, archive freeze, bulk ops, and two-stage trash/purge.
	resGov, _, _ := doJSON("", http.MethodGet, "/api/v1/documents/"+boardID+"/governance", "mbde", nil, nil)
	resGovUpd, _, _ := doJSON("", http.MethodPut, "/api/v1/documents/"+boardID+"/governance", "mbde",
		map[string]string{"If-Match": resGov.Header.Get("ETag")},
		map[string]any{"ownerUserId": "mbde", "reviewDate": "2027-01-01", "expirationDate": "2027-12-31"},
	)
	if resGovUpd.StatusCode != 200 {
		t.Fatalf("board governance update failed: %d", resGovUpd.StatusCode)
	}
	resDup, rawDup, dupDoc := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/duplicate", "mbde",
		map[string]string{"Idempotency-Key": "board-dup-key-0001"},
		map[string]any{"targetSpaceId": "mbds2", "title": "Copied Board"},
	)
	if resDup.StatusCode != 201 || dupDoc["spaceId"] != "mbds2" || dupDoc["documentKind"] != "board" {
		t.Fatalf("duplicate board failed: status=%d body=%s", resDup.StatusCode, rawDup)
	}
	dupID := dupDoc["documentId"].(string)

	// Bulk assign owner & move to folder works on board; bulk audience rejects non-kdoc.
	resBulkOwner, _, _ := doJSON("", http.MethodPost, "/api/v1/projects/mbdp/documents/bulk", "mbda", nil,
		map[string]any{"action": "assign_owner", "documentIds": []string{boardID}, "ownerUserId": "mbda"},
	)
	if resBulkOwner.StatusCode != 200 {
		t.Fatalf("bulk assign_owner failed: %d", resBulkOwner.StatusCode)
	}
	resBulkAud, _, audRes := doJSON("", http.MethodPost, "/api/v1/projects/mbdp/documents/bulk", "mbda", nil,
		map[string]any{"action": "set_audience", "documentIds": []string{boardID}, "audience": "Public", "applyAllVariants": true},
	)
	if resBulkAud.StatusCode != 200 || int(audRes["failed"].(float64)) != 1 {
		t.Fatalf("expected bulk set_audience to fail for board, got %v", audRes)
	}

	// Archive freezes writes.
	resArch, _, archBody := doJSON("", http.MethodPost, "/api/v1/documents/"+boardID+"/board/editorial", "mbda",
		map[string]string{"If-Match": edETag}, map[string]any{"action": "archive"},
	)
	if resArch.StatusCode != 200 || archBody["editorialState"] != "archived" {
		t.Fatalf("archive failed: status=%d body=%v", resArch.StatusCode, archBody)
	}
	resFresh2, _, _ := doJSON("", http.MethodGet, "/api/v1/documents/"+boardID+"/board", "mbda", nil, nil)
	if r, _, _ := doJSON("", http.MethodPut, "/api/v1/documents/"+boardID+"/board/draft", "mbda",
		map[string]string{"If-Match": resFresh2.Header.Get("ETag")}, map[string]any{"title": "Nope"}); r.StatusCode != 409 {
		t.Fatalf("archived board draft write expected 409, got %d", r.StatusCode)
	}

	// Two-stage trash & purge unbinds drawing_content_references.
	var refCountBefore int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM drawing_content_references WHERE source_kind='document_board_versions' AND source_id LIKE $1`, `["`+boardID+`",%`).Scan(&refCountBefore)
	if refCountBefore == 0 {
		t.Fatalf("expected drawing_content_references entries for board versions")
	}
	resDocMeta, rawDocMeta, _ := doJSON("", http.MethodGet, "/api/v1/documents/"+boardID, "mbda", nil, nil)
	if resDocMeta.StatusCode != 200 {
		t.Fatalf("get board doc meta failed: %d %s", resDocMeta.StatusCode, rawDocMeta)
	}
	resDel, rawDel, _ := doJSON("", http.MethodDelete, "/api/v1/documents/"+boardID, "mbda",
		map[string]string{"If-Match": resDocMeta.Header.Get("ETag")},
		map[string]any{"childrenStrategy": "promote"},
	)
	if resDel.StatusCode != 200 {
		t.Fatalf("soft delete board failed (docETag=%s doc=%s): %d %s", resDocMeta.Header.Get("ETag"), rawDocMeta, resDel.StatusCode, rawDel)
	}
	resTrash, _, trashList := doJSON("", http.MethodGet, "/api/v1/spaces/mbds/trash", "mbda", nil, nil)
	if resTrash.StatusCode != 200 {
		t.Fatalf("list trash failed: %d", resTrash.StatusCode)
	}
	var trashedETag string
	for _, rawItem := range trashList["documents"].([]any) {
		item := rawItem.(map[string]any)
		if item["documentId"] == boardID {
			trashedETag = item["etag"].(string)
		}
	}
	if trashedETag == "" {
		t.Fatalf("board not found in space trash list")
	}
	resPurge, rawPurge, _ := doJSON("", http.MethodDelete, "/api/v1/documents/"+boardID+"/purge", "mbda",
		map[string]string{"If-Match": trashedETag}, map[string]any{"confirm": true},
	)
	if resPurge.StatusCode != 204 {
		t.Fatalf("purge board failed: %d %s", resPurge.StatusCode, rawPurge)
	}
	var refCountAfter int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM drawing_content_references WHERE source_kind='document_board_versions' AND source_id LIKE $1`, `["`+boardID+`",%`).Scan(&refCountAfter)
	if refCountAfter != 0 {
		t.Fatalf("expected drawing_content_references cleaned after purge, got %d", refCountAfter)
	}
	_ = dupID
}
