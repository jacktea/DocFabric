package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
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

func TestFileDocumentsIntegration(t *testing.T) {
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

	exec(`INSERT INTO organizations(id,name) VALUES('mfdo','File Org'),('mfdfo','Foreign File Org');
 INSERT INTO users(id,display_name) VALUES
  ('mfda','File Admin'),('mfde','File Editor'),('mfdr','File Reviewer'),('mfdv','File Viewer'),('mfdf','Foreign User');
 INSERT INTO organization_memberships VALUES
  ('mfdo','mfda','administrator'),('mfdo','mfde','editor'),('mfdo','mfdr','reviewer'),('mfdo','mfdv','viewer'),('mfdfo','mfdf','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,lifecycle,metadata_version) VALUES
  ('mfdp','mfdo','File Project','en','active','mfdp1'),('mfdpa','mfdo','Archived File Project','en','archived','mfdpa1'),('mfdfp','mfdfo','Foreign File Project','en','active','mfdfp1');
 INSERT INTO project_memberships VALUES
  ('mfdp','mfda','administrator'),('mfdp','mfde','editor'),('mfdp','mfdr','reviewer'),('mfdp','mfdv','viewer'),('mfdpa','mfda','administrator'),('mfdfp','mfdf','administrator');
 INSERT INTO spaces(id,project_id,name,default_locale,lifecycle) VALUES
  ('mfds','mfdp','Main File Space','en','active'),
  ('mfdsa','mfdp','Archived File Space','en','archived'),
  ('mfdspa','mfdpa','Space in Archived Proj','en','active'),
  ('mfdsf','mfdfp','Foreign File Space','en','active');
 INSERT INTO documents(id,project_id,space_id,metadata_version,slug,document_kind) VALUES
  ('mfdkdoc','mfdp','mfds','mfdk1','parent-guide','kdoc'),
  ('mfdboard','mfdp','mfds','mfdb1','arch-board','board');
 INSERT INTO document_variants(document_id,locale) VALUES('mfdkdoc','en');
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
  ('mfdkdoc','en','mfdwc1','Parent Guide','Internal','{"schema":"kdoc","version":1,"type":"doc","content":[{"type":"paragraph","attrs":{"blockId":"b_1"},"content":[{"type":"text","text":"hi"}]}]}'::jsonb);
 INSERT INTO document_board_states(document_id,project_id,title,draft_schema_object_key,draft_schema_sha256,draft_schema_byte_size,draft_svg_object_key,draft_svg_sha256,draft_svg_byte_size,draft_width_px,draft_height_px)
  VALUES('mfdboard','mfdp','Arch Board','boards/mfdp/mfdboard/draft.schema.json',repeat('a',64),10,'boards/mfdp/mfdboard/draft.svg',repeat('b',64),12,100,100);
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,metadata_version) VALUES
  ('mfdfld','mfds','folder',NULL,1,'Specs','mfdfn1');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
  ('mfdkdoc','mfds','document','mfdfld',1,'mfdkdoc','mfdknode1'),
  ('mfdboard','mfds','document',NULL,2,'mfdboard','mfdbnode1');`)

	tokens := map[string]string{}
	for _, user := range []string{"mfda", "mfde", "mfdr", "mfdv", "mfdf"} {
		token := "file-docs-token-" + user + strings.Repeat("z", 36)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(hash[:]), user)
	}

	srv := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store)))
	defer srv.Close()
	client := &http.Client{Timeout: 20 * time.Second}

	captureContract := func(op string, res *http.Response, raw []byte) {
		t.Helper()
		if res.StatusCode >= 500 && res.StatusCode != 503 {
			return
		}
		h := map[string]string{
			"cache-control": res.Header.Get("Cache-Control"),
		}
		if ct := res.Header.Get("Content-Type"); ct != "" {
			h["content-type"] = ct
		}
		for _, k := range []string{"ETag", "WWW-Authenticate", "Accept-Ranges", "Content-Range", "Content-Disposition", "X-Content-Type-Options", "Content-Security-Policy"} {
			if v := res.Header.Get(k); v != "" {
				h[strings.ToLower(k)] = v
			}
		}
		var bodyVal any
		ctBase := strings.SplitN(res.Header.Get("Content-Type"), ";", 2)[0]
		if res.StatusCode == 304 || res.StatusCode == 204 {
			bodyVal = nil
		} else if ctBase == "application/octet-stream" || ctBase == "application/pdf" || strings.HasPrefix(ctBase, "image/") || ctBase == "text/plain" {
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

	uploadFile := func(spaceID, user, idemKey, filename string, content []byte, fields map[string]string) (*http.Response, []byte, map[string]any) {
		t.Helper()
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fw, e := mw.CreateFormFile("file", filename)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = fw.Write(content); e != nil {
			t.Fatal(e)
		}
		for k, v := range fields {
			if e = mw.WriteField(k, v); e != nil {
				t.Fatal(e)
			}
		}
		if e = mw.Close(); e != nil {
			t.Fatal(e)
		}
		req, e := http.NewRequest(http.MethodPost, srv.URL+"/api/v1/spaces/"+spaceID+"/files", &buf)
		if e != nil {
			t.Fatal(e)
		}
		req.Header.Set("Content-Type", mw.FormDataContentType())
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if idemKey != "" {
			req.Header.Set("Idempotency-Key", idemKey)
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
		captureContract("uploadSpaceFile", res, raw)
		var decoded map[string]any
		_ = json.Unmarshal(raw, &decoded)
		return res, raw, decoded
	}

	doJSON := func(op, method, path, user string, body any, headers map[string]string) (*http.Response, []byte, map[string]any) {
		t.Helper()
		var payload []byte
		if body != nil {
			var e error
			payload, e = json.Marshal(body)
			if e != nil {
				t.Fatal(e)
			}
		}
		req, e := http.NewRequest(method, srv.URL+"/api/v1"+path, bytes.NewReader(payload))
		if e != nil {
			t.Fatal(e)
		}
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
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
		if op != "" {
			captureContract(op, res, raw)
		}
		var decoded map[string]any
		_ = json.Unmarshal(raw, &decoded)
		return res, raw, decoded
	}

	downloadFile := func(docID, user string, query string, headers map[string]string) (*http.Response, []byte) {
		t.Helper()
		req, e := http.NewRequest(http.MethodGet, srv.URL+"/api/v1/documents/"+docID+"/file/content"+query, nil)
		if e != nil {
			t.Fatal(e)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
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
		captureContract("getDocumentFileContent", res, raw)
		return res, raw
	}

	// 1. Auth, role matrix, foreign masking, and archived space/project rejection.
	pdfBytes := []byte("%PDF-1.4\n0123456789abcdefghijklmnopqrstuvwxyz\n%%EOF\n")
	pdfHash := sha256.Sum256(pdfBytes)
	pdfSHA := hex.EncodeToString(pdfHash[:])

	res, _, _ := uploadFile("mfds", "", "mfd-unauth-key-0001", "spec.pdf", pdfBytes, nil)
	if res.StatusCode != 401 {
		t.Fatalf("unauth upload=%d, want 401", res.StatusCode)
	}
	res, _, _ = uploadFile("mfds", "mfdv", "mfd-viewer-key-0001", "spec.pdf", pdfBytes, nil)
	if res.StatusCode != 403 {
		t.Fatalf("viewer upload=%d, want 403", res.StatusCode)
	}
	res, _, _ = uploadFile("mfdsf", "mfde", "mfd-foreign-key-0001", "spec.pdf", pdfBytes, nil)
	if res.StatusCode != 404 {
		t.Fatalf("cross-org upload=%d, want 404", res.StatusCode)
	}
	res, raw, _ := uploadFile("mfdsa", "mfda", "mfd-archsp-key-0001", "spec.pdf", pdfBytes, nil)
	if res.StatusCode != 409 {
		t.Fatalf("archived space upload=%d (%s), want 409", res.StatusCode, raw)
	}
	res, raw, _ = uploadFile("mfdspa", "mfda", "mfd-archpr-key-0001", "spec.pdf", pdfBytes, nil)
	if res.StatusCode != 409 {
		t.Fatalf("archived project upload=%d (%s), want 409", res.StatusCode, raw)
	}

	// 2. Blocked dangerous extensions rejected with 422 file_extension_blocked.
	for i, badName := range []string{"dropper.exe", "setup.msi", "script.SH", "double.pdf.bat"} {
		res, raw, body := uploadFile("mfds", "mfde", fmt.Sprintf("mfd-blocked-key-%04d", i), badName, []byte("MZ"), nil)
		if res.StatusCode != 422 || !strings.Contains(string(raw), "file_extension_blocked") {
			t.Fatalf("blocked ext %s got %d %v", badName, res.StatusCode, body)
		}
	}

	// 3. Configurable size ceiling (413 FILE_PAYLOAD_TOO_LARGE).
	t.Setenv("DOCFABRIC_FILE_MAX_BYTES", "32")
	res, raw, body := uploadFile("mfds", "mfde", "mfd-toolarge-key-001", "big.pdf", bytes.Repeat([]byte("A"), 64), nil)
	if res.StatusCode != 413 || body["code"] != "FILE_PAYLOAD_TOO_LARGE" || body["limitBytes"] != float64(32) {
		t.Fatalf("oversize upload got %d %s", res.StatusCode, raw)
	}
	t.Setenv("DOCFABRIC_FILE_MAX_BYTES", "")

	// 4. Upload to Space root, folder, and KDoc document; same-name gets unique slug -2.
	res, raw, doc1 := uploadFile("mfds", "mfde", "mfd-root-key-00001", "Architecture Spec.pdf", pdfBytes, map[string]string{
		"description": "System architecture handbook",
		"note":        "Initial PDF release",
	})
	if res.StatusCode != 201 {
		t.Fatalf("root upload failed %d: %s", res.StatusCode, raw)
	}
	doc1ID := doc1["documentId"].(string)
	doc1ETag := res.Header.Get("ETag")
	if doc1["documentKind"] != "file" || doc1["title"] != "Architecture Spec" || doc1["slug"] != "architecture-spec" {
		t.Fatalf("unexpected doc1: %v", doc1)
	}
	fileMeta := doc1["file"].(map[string]any)
	if fileMeta["originalFilename"] != "Architecture Spec.pdf" || fileMeta["sha256"] != pdfSHA || fileMeta["canConvertToKdoc"] != false {
		t.Fatalf("unexpected file meta: %v", fileMeta)
	}
	// Verify object key is isolated under files/<project>/<doc>/v1 and NOT in assets.
	var storedObjKey string
	if e := pool.QueryRow(ctx, `SELECT object_key FROM document_file_versions WHERE document_id=$1 AND version=1`, doc1ID).Scan(&storedObjKey); e != nil {
		t.Fatal(e)
	}
	expectedSuffix := fmt.Sprintf("files/mfdp/%s/v1", doc1ID)
	if !strings.HasSuffix(storedObjKey, expectedSuffix) {
		t.Fatalf("object key %q must end with %q", storedObjKey, expectedSuffix)
	}
	var assetCount int
	if e := pool.QueryRow(ctx, `SELECT count(*) FROM assets WHERE project_id='mfdp'`).Scan(&assetCount); e != nil {
		t.Fatal(e)
	}
	if assetCount != 0 {
		t.Fatalf("file upload leaked %d rows into assets", assetCount)
	}

	// Idempotent replay returns identical document; changed fingerprint returns 409.
	resReplay, _, doc1Replay := uploadFile("mfds", "mfde", "mfd-root-key-00001", "Architecture Spec.pdf", pdfBytes, map[string]string{
		"description": "System architecture handbook",
		"note":        "Initial PDF release",
	})
	if resReplay.StatusCode != 201 || doc1Replay["documentId"] != doc1ID {
		t.Fatalf("idempotent replay mismatch: %d %v", resReplay.StatusCode, doc1Replay)
	}
	resReuse, _, _ := uploadFile("mfds", "mfde", "mfd-root-key-00001", "Different.pdf", pdfBytes, nil)
	if resReuse.StatusCode != 409 {
		t.Fatalf("expected 409 idempotency reuse, got %d", resReuse.StatusCode)
	}

	// Same-name upload creates a separate independent document with slug -2.
	res2, raw2, doc2 := uploadFile("mfds", "mfde", "mfd-root-key-00002", "Architecture Spec.pdf", pdfBytes, map[string]string{
		"parentNodeId": "mfdfld",
	})
	if res2.StatusCode != 201 {
		t.Fatalf("folder upload failed %d: %s", res2.StatusCode, raw2)
	}
	if doc2["documentId"] == doc1ID || doc2["slug"] != "architecture-spec-2" {
		t.Fatalf("same-name collision handling broken: %v", doc2)
	}

	// Upload convertible .docx and .md under KDoc parent; verify canConvertToKdoc = true.
	resDocx, rawDocx, docDocx := uploadFile("mfds", "mfde", "mfd-docx-key-00001", "Guide.docx", []byte("PK\x03\x04fake"), map[string]string{
		"parentNodeId": "mfdkdoc",
	})
	if resDocx.StatusCode != 201 || docDocx["file"].(map[string]any)["canConvertToKdoc"] != true {
		t.Fatalf("docx upload failed: %d %s", resDocx.StatusCode, rawDocx)
	}
	resHTML, rawHTML, docHTML := uploadFile("mfds", "mfde", "mfd-html-key-00001", "unsafe.html", []byte("<script>alert(1)</script>"), nil)
	if resHTML.StatusCode != 201 {
		t.Fatalf("html upload failed: %d %s", resHTML.StatusCode, rawHTML)
	}
	htmlID := docHTML["documentId"].(string)

	// 5. Leaf constraint enforced at API layer: cannot upload or create child under file or board.
	resUnderFile, _, _ := uploadFile("mfds", "mfde", "mfd-underfile-0001", "child.txt", []byte("hi"), map[string]string{"parentNodeId": doc1ID})
	if resUnderFile.StatusCode != 422 {
		t.Fatalf("upload under file got %d, want 422", resUnderFile.StatusCode)
	}
	resUnderBoard, _, _ := uploadFile("mfds", "mfde", "mfd-underboard-001", "child.txt", []byte("hi"), map[string]string{"parentNodeId": "mfdboard"})
	if resUnderBoard.StatusCode != 422 {
		t.Fatalf("upload under board got %d, want 422", resUnderBoard.StatusCode)
	}

	// 6. Content download: 200 full, 206 range, 416 bad range, 304 ETag, mandatory sandbox headers, zero presigned URL.
	dlRes, dlBytes := downloadFile(doc1ID, "mfdv", "?version=1&download=true", nil)
	if dlRes.StatusCode != 200 || !bytes.Equal(dlBytes, pdfBytes) {
		t.Fatalf("viewer download failed: %d len=%d", dlRes.StatusCode, len(dlBytes))
	}
	for k, wantVal := range map[string]string{
		"Accept-Ranges":           "bytes",
		"X-Content-Type-Options":  "nosniff",
		"Content-Security-Policy": "sandbox",
		"Cache-Control":           "no-store",
	} {
		if got := dlRes.Header.Get(k); got != wantVal {
			t.Fatalf("header %s=%q, want %q", k, got, wantVal)
		}
	}
	if !strings.HasPrefix(dlRes.Header.Get("Content-Disposition"), `attachment; filename="`) {
		t.Fatalf("unexpected Content-Disposition: %q", dlRes.Header.Get("Content-Disposition"))
	}
	if strings.Contains(dlRes.Header.Get("Location"), "X-Amz") || dlRes.Header.Get("Location") != "" {
		t.Fatalf("must not issue presigned redirect")
	}

	rangeRes, rangeBytes := downloadFile(doc1ID, "mfdv", "", map[string]string{"Range": "bytes=0-8"})
	if rangeRes.StatusCode != 206 || string(rangeBytes) != string(pdfBytes[:9]) || rangeRes.Header.Get("Content-Range") != fmt.Sprintf("bytes 0-8/%d", len(pdfBytes)) {
		t.Fatalf("range download mismatch: %d %q %q", rangeRes.StatusCode, rangeBytes, rangeRes.Header.Get("Content-Range"))
	}
	badRangeRes, _ := downloadFile(doc1ID, "mfdv", "", map[string]string{"Range": "bytes=9999-10000"})
	if badRangeRes.StatusCode != 416 || badRangeRes.Header.Get("Content-Range") != fmt.Sprintf("bytes */%d", len(pdfBytes)) {
		t.Fatalf("416 mismatch: %d %q", badRangeRes.StatusCode, badRangeRes.Header.Get("Content-Range"))
	}
	nmRes, nmBytes := downloadFile(doc1ID, "mfdv", "", map[string]string{"If-None-Match": fmt.Sprintf("%q", pdfSHA)})
	if nmRes.StatusCode != 304 || len(nmBytes) != 0 {
		t.Fatalf("304 mismatch: %d len=%d", nmRes.StatusCode, len(nmBytes))
	}
	// HTML upload also enforces sandbox + attachment + nosniff.
	htmlDL, _ := downloadFile(htmlID, "mfdv", "", nil)
	if htmlDL.StatusCode != 200 ||
		!strings.HasPrefix(htmlDL.Header.Get("Content-Disposition"), "attachment;") ||
		htmlDL.Header.Get("X-Content-Type-Options") != "nosniff" ||
		htmlDL.Header.Get("Content-Security-Policy") != "sandbox" {
		t.Fatalf("html sandbox headers missing: %d %v", htmlDL.StatusCode, htmlDL.Header)
	}
	// KDoc / foreign / unauth masked properly.
	if r, _ := downloadFile("mfdkdoc", "mfdv", "", nil); r.StatusCode != 404 {
		t.Fatalf("kdoc content got %d, want 404", r.StatusCode)
	}
	if r, _ := downloadFile(doc1ID, "mfdf", "", nil); r.StatusCode != 404 {
		t.Fatalf("foreign content got %d, want 404", r.StatusCode)
	}
	if r, _ := downloadFile(doc1ID, "", "", nil); r.StatusCode != 401 {
		t.Fatalf("unauth content got %d, want 401", r.StatusCode)
	}

	// 7. Update file metadata (If-Match 428 / 412 / 200, viewer 403, KDoc 404).
	r428, _, _ := doJSON("updateFileDocument", http.MethodPatch, "/documents/"+doc1ID+"/file", "mfde", map[string]any{"title": "New"}, nil)
	if r428.StatusCode != 428 {
		t.Fatalf("missing If-Match got %d, want 428", r428.StatusCode)
	}
	r412, _, _ := doJSON("updateFileDocument", http.MethodPatch, "/documents/"+doc1ID+"/file", "mfde", map[string]any{"title": "New"}, map[string]string{"If-Match": `"stale-etag"`})
	if r412.StatusCode != 412 {
		t.Fatalf("stale If-Match got %d, want 412", r412.StatusCode)
	}
	rViewer, _, _ := doJSON("updateFileDocument", http.MethodPatch, "/documents/"+doc1ID+"/file", "mfdv", map[string]any{"title": "New"}, map[string]string{"If-Match": doc1ETag})
	if rViewer.StatusCode != 403 {
		t.Fatalf("viewer patch got %d, want 403", rViewer.StatusCode)
	}
	rKdoc, _, _ := doJSON("updateFileDocument", http.MethodPatch, "/documents/mfdkdoc/file", "mfde", map[string]any{"title": "New"}, map[string]string{"If-Match": `"etag"`})
	if rKdoc.StatusCode != 404 {
		t.Fatalf("kdoc patch got %d, want 404", rKdoc.StatusCode)
	}
	rUpd, rawUpd, updDoc := doJSON("updateFileDocument", http.MethodPatch, "/documents/"+doc1ID+"/file", "mfde", map[string]any{
		"title":       "Renamed Handbook",
		"description": "Updated summary",
		"slug":        "renamed-handbook",
	}, map[string]string{"If-Match": doc1ETag})
	if rUpd.StatusCode != 200 || updDoc["title"] != "Renamed Handbook" || updDoc["description"] != "Updated summary" || updDoc["slug"] != "renamed-handbook" {
		t.Fatalf("update file failed: %d %s", rUpd.StatusCode, rawUpd)
	}

	// 8. Space tree and document search include file documents.
	rTree, rawTree, treeBody := doJSON("", http.MethodGet, "/spaces/mfds/tree?locale=zh-CN", "mfdv", nil, nil)
	if rTree.StatusCode != 200 {
		t.Fatalf("tree failed: %d %s", rTree.StatusCode, rawTree)
	}
	foundFile := false
	for _, item := range treeBody["nodes"].([]any) {
		n := item.(map[string]any)
		if n["nodeId"] == doc1ID {
			foundFile = true
			if n["documentKind"] != "file" || n["displayTitle"] != "Renamed Handbook" || n["missingRequestedLocale"] != false {
				t.Fatalf("unexpected tree file node: %v", n)
			}
		}
	}
	if !foundFile {
		t.Fatalf("uploaded file missing from space tree")
	}
	rList, rawList, listBody := doJSON("", http.MethodGet, "/projects/mfdp/documents?q=Renamed", "mfdv", nil, nil)
	if rList.StatusCode != 200 || len(listBody["items"].([]any)) != 1 {
		t.Fatalf("project search for renamed file failed: %d %s", rList.StatusCode, rawList)
	}

	// 9. KDoc-only endpoints reject file documents cleanly with 404.
	for _, p := range []string{
		"/documents/" + doc1ID + "/draft?locale=en",
		"/documents/" + doc1ID + "/revisions?locale=en",
	} {
		r, _, _ := doJSON("", http.MethodGet, p, "mfde", nil, nil)
		if r.StatusCode != 404 {
			t.Fatalf("GET %s on file doc got %d, want 404", p, r.StatusCode)
		}
	}

	// 10. Trash lifecycle: soft delete -> list trash -> restore.
	newETag := rUpd.Header.Get("ETag")
	rDel, rawDel, _ := doJSON("", http.MethodDelete, "/documents/"+doc1ID, "mfde", map[string]any{}, map[string]string{"If-Match": newETag})
	if rDel.StatusCode != 200 {
		t.Fatalf("delete file doc failed: %d %s", rDel.StatusCode, rawDel)
	}
	rTrash, rawTrash, trashBody := doJSON("", http.MethodGet, "/spaces/mfds/trash", "mfde", nil, nil)
	if rTrash.StatusCode != 200 || !strings.Contains(string(rawTrash), "Renamed Handbook") {
		t.Fatalf("trash list missing file doc title: %d %v", rTrash.StatusCode, trashBody)
	}
	var trashETag string
	for _, item := range trashBody["documents"].([]any) {
		entry := item.(map[string]any)
		if entry["documentId"] == doc1ID {
			trashETag = entry["etag"].(string)
		}
	}
	if trashETag == "" {
		t.Fatalf("trash item missing etag for %s: %s", doc1ID, rawTrash)
	}
	rRestore, rawRestore, _ := doJSON("", http.MethodPost, "/documents/"+doc1ID+"/restore", "mfde", map[string]any{}, map[string]string{"If-Match": trashETag})
	if rRestore.StatusCode != 200 {
		t.Fatalf("restore file doc failed: %d %s", rRestore.StatusCode, rawRestore)
	}

	// 11. P2-T171: Magic-byte verification, SVG sanitization, safe inline preview,
	// forged/corrupt/oversize text downgrade, and forced attachment for active web/script types.
	if fileMeta["previewKind"] != "pdf" || fileMeta["previewDowngraded"] != false || fileMeta["mediaType"] != "application/pdf" {
		t.Fatalf("valid pdf preview meta mismatch: %v", fileMeta)
	}
	inlinePDF, inlinePDFBytes := downloadFile(doc1ID, "mfdv", "?version=1&disposition=inline", nil)
	if inlinePDF.StatusCode != 200 || !bytes.Equal(inlinePDFBytes, pdfBytes) ||
		inlinePDF.Header.Get("Content-Type") != "application/pdf" ||
		!strings.HasPrefix(inlinePDF.Header.Get("Content-Disposition"), "inline; ") ||
		inlinePDF.Header.Get("X-Content-Type-Options") != "nosniff" ||
		inlinePDF.Header.Get("Content-Security-Policy") != "sandbox" {
		t.Fatalf("inline pdf mismatch: %d %v", inlinePDF.StatusCode, inlinePDF.Header)
	}
	// download=true overrides disposition=inline and forces attachment download.
	overrideDL, _ := downloadFile(doc1ID, "mfdv", "?version=1&disposition=inline&download=true", nil)
	if overrideDL.StatusCode != 200 || overrideDL.Header.Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(overrideDL.Header.Get("Content-Disposition"), "attachment; ") {
		t.Fatalf("download=true must override inline: %d %v", overrideDL.StatusCode, overrideDL.Header)
	}
	// Forged HTML renamed to .pdf downgrades to attachment-only.
	rForgedPDF, rawForgedPDF, forgedPDF := uploadFile("mfds", "mfde", "mfd-forged-pdf-0001", "fake.pdf", []byte("<!doctype html><script>alert(1)</script>"), nil)
	if rForgedPDF.StatusCode != 201 {
		t.Fatalf("forged pdf upload failed: %d %s", rForgedPDF.StatusCode, rawForgedPDF)
	}
	forgedPDFMeta := forgedPDF["file"].(map[string]any)
	if forgedPDFMeta["previewKind"] != "none" || forgedPDFMeta["previewDowngraded"] != true || forgedPDFMeta["mediaType"] != "application/octet-stream" {
		t.Fatalf("forged pdf must downgrade: %v", forgedPDFMeta)
	}
	forgedPDFRes, _ := downloadFile(forgedPDF["documentId"].(string), "mfdv", "?disposition=inline", nil)
	if forgedPDFRes.StatusCode != 200 || forgedPDFRes.Header.Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(forgedPDFRes.Header.Get("Content-Disposition"), "attachment; ") {
		t.Fatalf("forged pdf inline request must stay attachment: %d %v", forgedPDFRes.StatusCode, forgedPDFRes.Header)
	}

	// Valid PNG inline preview vs forged PNG downgrade.
	var pngBuf bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: 12, G: 120, B: 240, A: 255})
	if e := png.Encode(&pngBuf, img); e != nil {
		t.Fatal(e)
	}
	rPNG, rawPNG, docPNG := uploadFile("mfds", "mfde", "mfd-valid-png-00001", "ok.png", pngBuf.Bytes(), nil)
	if rPNG.StatusCode != 201 || docPNG["file"].(map[string]any)["previewKind"] != "image" {
		t.Fatalf("valid png failed: %d %s", rPNG.StatusCode, rawPNG)
	}
	pngInline, _ := downloadFile(docPNG["documentId"].(string), "mfdv", "?disposition=inline", nil)
	if pngInline.StatusCode != 200 || pngInline.Header.Get("Content-Type") != "image/png" ||
		!strings.HasPrefix(pngInline.Header.Get("Content-Disposition"), "inline; ") ||
		pngInline.Header.Get("Content-Security-Policy") != "sandbox" {
		t.Fatalf("inline png mismatch: %d %v", pngInline.StatusCode, pngInline.Header)
	}
	rBadPNG, _, docBadPNG := uploadFile("mfds", "mfde", "mfd-bad-png-000001", "fake.png", []byte("<html>not png</html>"), nil)
	if rBadPNG.StatusCode != 201 || docBadPNG["file"].(map[string]any)["previewDowngraded"] != true {
		t.Fatalf("bad png must downgrade: %d %v", rBadPNG.StatusCode, docBadPNG)
	}

	// Safe SVG inline with sandbox CSP vs unsafe SVG downgrade.
	safeSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="10" fill="#2563eb"/></svg>`)
	rSafeSVG, rawSafeSVG, docSafeSVG := uploadFile("mfds", "mfde", "mfd-safe-svg-00001", "icon.svg", safeSVG, nil)
	if rSafeSVG.StatusCode != 201 || docSafeSVG["file"].(map[string]any)["previewKind"] != "image" {
		t.Fatalf("safe svg failed: %d %s", rSafeSVG.StatusCode, rawSafeSVG)
	}
	svgInline, _ := downloadFile(docSafeSVG["documentId"].(string), "mfdv", "?disposition=inline", nil)
	if svgInline.StatusCode != 200 || svgInline.Header.Get("Content-Type") != "image/svg+xml" ||
		svgInline.Header.Get("X-Content-Type-Options") != "nosniff" ||
		svgInline.Header.Get("Content-Security-Policy") != "sandbox" {
		t.Fatalf("inline safe svg mismatch: %d %v", svgInline.StatusCode, svgInline.Header)
	}
	unsafeSVG := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>xss</div></foreignObject></svg>`)
	rUnsafeSVG, _, docUnsafeSVG := uploadFile("mfds", "mfde", "mfd-unsafe-svg-001", "evil.svg", unsafeSVG, nil)
	if rUnsafeSVG.StatusCode != 201 || docUnsafeSVG["file"].(map[string]any)["previewDowngraded"] != true || docUnsafeSVG["file"].(map[string]any)["previewKind"] != "none" {
		t.Fatalf("unsafe svg must downgrade: %d %v", rUnsafeSVG.StatusCode, docUnsafeSVG)
	}
	unsafeSVGRes, _ := downloadFile(docUnsafeSVG["documentId"].(string), "mfdv", "?disposition=inline", nil)
	if unsafeSVGRes.Header.Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(unsafeSVGRes.Header.Get("Content-Disposition"), "attachment; ") {
		t.Fatalf("unsafe svg must stay attachment: %v", unsafeSVGRes.Header)
	}

	// Safe UTF-8 text inline, .xml/.js forced attachment with text/plain, oversize/non-UTF-8 text downgraded.
	rTxt, _, docTxt := uploadFile("mfds", "mfde", "mfd-safe-txt-00001", "notes.txt", []byte("中文说明\nline 2\n"), nil)
	if rTxt.StatusCode != 201 || docTxt["file"].(map[string]any)["previewKind"] != "text" {
		t.Fatalf("safe txt failed: %d %v", rTxt.StatusCode, docTxt)
	}
	txtInline, _ := downloadFile(docTxt["documentId"].(string), "mfdv", "?disposition=inline", nil)
	if txtInline.StatusCode != 200 || !strings.HasPrefix(txtInline.Header.Get("Content-Type"), "text/plain") ||
		txtInline.Header.Get("X-Content-Type-Options") != "nosniff" ||
		txtInline.Header.Get("Content-Security-Policy") != "sandbox" {
		t.Fatalf("inline txt mismatch: %d %v", txtInline.StatusCode, txtInline.Header)
	}
	rJS, _, docJS := uploadFile("mfds", "mfde", "mfd-safe-js-000001", "sample.js", []byte("console.log('hi');\n"), nil)
	if rJS.StatusCode != 201 || docJS["file"].(map[string]any)["previewKind"] != "text" {
		t.Fatalf("safe js failed: %d %v", rJS.StatusCode, docJS)
	}
	jsInline, _ := downloadFile(docJS["documentId"].(string), "mfdv", "?disposition=inline", nil)
	if jsInline.StatusCode != 200 || !strings.HasPrefix(jsInline.Header.Get("Content-Type"), "text/plain") ||
		!strings.HasPrefix(jsInline.Header.Get("Content-Disposition"), "attachment; ") ||
		jsInline.Header.Get("X-Content-Type-Options") != "nosniff" ||
		jsInline.Header.Get("Content-Security-Policy") != "sandbox" {
		t.Fatalf("js inline must keep attachment + sandbox + nosniff + text/plain: %d %v", jsInline.StatusCode, jsInline.Header)
	}
	rXML, _, docXML := uploadFile("mfds", "mfde", "mfd-safe-xml-00001", "config.xml", []byte("<cfg><k>v</k></cfg>"), nil)
	if rXML.StatusCode != 201 || docXML["file"].(map[string]any)["previewKind"] != "text" {
		t.Fatalf("safe xml failed: %d %v", rXML.StatusCode, docXML)
	}
	xmlInline, _ := downloadFile(docXML["documentId"].(string), "mfdv", "?disposition=inline", nil)
	if xmlInline.StatusCode != 200 || !strings.HasPrefix(xmlInline.Header.Get("Content-Type"), "text/plain") ||
		!strings.HasPrefix(xmlInline.Header.Get("Content-Disposition"), "attachment; ") {
		t.Fatalf("xml inline must keep attachment + text/plain: %d %v", xmlInline.StatusCode, xmlInline.Header)
	}
	rBigTxt, _, docBigTxt := uploadFile("mfds", "mfde", "mfd-big-txt-000001", "huge.txt", bytes.Repeat([]byte("A"), 2*1024*1024+1), nil)
	if rBigTxt.StatusCode != 201 || docBigTxt["file"].(map[string]any)["previewKind"] != "none" || docBigTxt["file"].(map[string]any)["previewDowngraded"] != true {
		t.Fatalf("oversize txt must downgrade: %d %v", rBigTxt.StatusCode, docBigTxt)
	}
	rBadUTF8, _, docBadUTF8 := uploadFile("mfds", "mfde", "mfd-bad-utf8-00001", "binary.txt", []byte{0xff, 0xfe, 0x00, 0x01}, nil)
	if rBadUTF8.StatusCode != 201 || docBadUTF8["file"].(map[string]any)["previewKind"] != "none" || docBadUTF8["file"].(map[string]any)["previewDowngraded"] != true {
		t.Fatalf("invalid utf-8 txt must downgrade: %d %v", rBadUTF8.StatusCode, docBadUTF8)
	}
	// Read-time defense-in-depth: mismatched DB media_type vs forged stored bytes downgrades at read time.
	rTamper, _, docTamper := uploadFile("mfds", "mfde", "mfd-tamper-pdf-001", "tampered.pdf", pdfBytes, nil)
	if rTamper.StatusCode != 201 {
		t.Fatalf("tamper setup failed: %d", rTamper.StatusCode)
	}
	tamperDocID := docTamper["documentId"].(string)
	var tamperKey string
	if e := pool.QueryRow(ctx, `SELECT object_key FROM document_file_versions WHERE document_id=$1 AND version=1`, tamperDocID).Scan(&tamperKey); e != nil {
		t.Fatal(e)
	}
	htmlPayload := []byte("<html><script>alert('tampered')</script></html>")
	if len(htmlPayload) < len(pdfBytes) {
		htmlPayload = append(htmlPayload, bytes.Repeat([]byte(" "), len(pdfBytes)-len(htmlPayload))...)
	} else {
		htmlPayload = htmlPayload[:len(pdfBytes)]
	}
	if e := store.Put(ctx, tamperKey, htmlPayload, "application/pdf"); e != nil {
		t.Fatal(e)
	}
	tamperRes, _ := downloadFile(tamperDocID, "mfdv", "?disposition=inline", nil)
	if tamperRes.StatusCode != 200 || tamperRes.Header.Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(tamperRes.Header.Get("Content-Disposition"), "attachment; ") {
		t.Fatalf("read-time tamper check failed to downgrade: %d %v", tamperRes.StatusCode, tamperRes.Header)
	}
	tamperRangeRes, _ := downloadFile(tamperDocID, "mfdv", "?disposition=inline", map[string]string{"Range": "bytes=10-20"})
	if tamperRangeRes.StatusCode != http.StatusPartialContent ||
		tamperRangeRes.Header.Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(tamperRangeRes.Header.Get("Content-Disposition"), "attachment; ") ||
		tamperRangeRes.Header.Get("Content-Security-Policy") != "sandbox" ||
		tamperRangeRes.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("ranged inline tamper check (offset>0) failed to downgrade: %d %v", tamperRangeRes.StatusCode, tamperRangeRes.Header)
	}
	// Invalid disposition query rejected with 422.
	badDispRes, _ := downloadFile(doc1ID, "mfdv", "?disposition=evil", nil)
	if badDispRes.StatusCode != 422 {
		t.Fatalf("bad disposition got %d, want 422", badDispRes.StatusCode)
	}
}
