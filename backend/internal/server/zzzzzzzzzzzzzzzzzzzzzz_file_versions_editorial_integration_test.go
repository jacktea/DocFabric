package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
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

func TestFileVersionsEditorialIntegration(t *testing.T) {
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

	exec(`INSERT INTO organizations(id,name) VALUES('fveo','FVE Org'),('fvefo','Foreign FVE Org');
 INSERT INTO users(id,display_name) VALUES
  ('fvea','FVE Admin'),('fvee','FVE Editor'),('fver','FVE Reviewer'),('fvev','FVE Viewer'),('fvef','Foreign FVE User');
 INSERT INTO organization_memberships VALUES
  ('fveo','fvea','administrator'),('fveo','fvee','editor'),('fveo','fver','reviewer'),('fveo','fvev','viewer'),('fvefo','fvef','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,lifecycle,metadata_version) VALUES
  ('fvep','fveo','FVE Project','en','active','fvep1'),('fvefp','fvefo','Foreign FVE Project','en','active','fvefp1');
 INSERT INTO project_memberships VALUES
  ('fvep','fvea','administrator'),('fvep','fvee','editor'),('fvep','fver','reviewer'),('fvep','fvev','viewer'),('fvefp','fvef','administrator');
 INSERT INTO spaces(id,project_id,name,default_locale,lifecycle) VALUES
  ('fves1','fvep','Primary Space','en','active'),
  ('fves2','fvep','Target Space','en','active'),
  ('fvesf','fvefp','Foreign Space','en','active');
 INSERT INTO documents(id,project_id,space_id,metadata_version,slug,document_kind) VALUES
  ('fvekdoc','fvep','fves1','fvek1','main-kdoc','kdoc');
 INSERT INTO document_variants(document_id,locale) VALUES('fvekdoc','en');
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,body) VALUES
  ('fvekdoc','en','fvewc1','Main KDoc','Internal','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"b_1","content":[{"type":"text","text":"hello"}]}]}'::jsonb);
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
  ('fvekdoc','fves1','document',NULL,1,'fvekdoc','fvekn1');`)

	tokens := map[string]string{}
	for _, user := range []string{"fvea", "fvee", "fver", "fvev", "fvef"} {
		token := "fve-token-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		sum := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), user)
	}

	api := core.NewWithStorage(pool, store)
	api.WithInlineDocumentLinks(true)
	srv := httptest.NewServer(NewRouter(pool, api))
	defer srv.Close()
	client := &http.Client{Timeout: 20 * time.Second}

	captureContract := func(op string, res *http.Response, raw []byte) {
		t.Helper()
		if op == "" || (res.StatusCode >= 500 && res.StatusCode != 503) {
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
		fmt.Printf("LIVE_CONTRACT %s\n", string(capture))
	}

	doReq := func(op, method, path, user string, headers map[string]string, body io.Reader) (*http.Response, []byte) {
		t.Helper()
		req, err := http.NewRequest(method, srv.URL+path, body)
		if err != nil {
			t.Fatal(err)
		}
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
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
		captureContract(op, res, raw)
		return res, raw
	}

	doJSON := func(op, method, path, user string, headers map[string]string, payload any) (*http.Response, []byte) {
		t.Helper()
		h := map[string]string{"Content-Type": "application/json"}
		for k, v := range headers {
			h[k] = v
		}
		var reader io.Reader
		if payload != nil {
			b, err := json.Marshal(payload)
			if err != nil {
				t.Fatal(err)
			}
			reader = bytes.NewReader(b)
		}
		return doReq(op, method, path, user, h, reader)
	}

	uploadMultipart := func(op, path, user, ifMatch, idemKey, filename string, data []byte, note string) (*http.Response, []byte) {
		t.Helper()
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fw, err := mw.CreateFormFile("file", filename)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = fw.Write(data); err != nil {
			t.Fatal(err)
		}
		if note != "" {
			if err = mw.WriteField("note", note); err != nil {
				t.Fatal(err)
			}
		}
		if err = mw.Close(); err != nil {
			t.Fatal(err)
		}
		h := map[string]string{"Content-Type": mw.FormDataContentType()}
		if ifMatch != "" {
			h["If-Match"] = ifMatch
		}
		if idemKey != "" {
			h["Idempotency-Key"] = idemKey
		}
		return doReq(op, http.MethodPost, path, user, h, &buf)
	}

	minimalPDF := func(marker string) []byte {
		return []byte("%PDF-1.4\n% " + marker + "\n1 0 obj<<>>endobj\n%%EOF\n")
	}

	// 1. Upload initial v1 PDF file
	pdfV1 := minimalPDF("version-1-payload")
	res, raw := uploadMultipart("uploadSpaceFile", "/api/v1/spaces/fves1/files", "fvee", "", "idem-fve-upload-v1-0001", "manual.pdf", pdfV1, "initial handbook")
	if res.StatusCode != 201 {
		t.Fatalf("uploadSpaceFile v1 status=%d body=%s", res.StatusCode, raw)
	}
	var doc map[string]any
	if err = json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	docID := doc["documentId"].(string)
	docETag := res.Header.Get("ETag")
	if docETag == "" {
		t.Fatal("missing ETag on uploadSpaceFile")
	}

	// 2. Upload v2 via multipart with change note; reject >500 rune note and missing If-Match
	pdfV2 := minimalPDF("version-2-payload-longer")
	res, raw = uploadMultipart("uploadDocumentFileVersion", "/api/v1/documents/"+docID+"/file/versions", "fvee", "", "", "manual-v2.pdf", pdfV2, "missing if-match")
	if res.StatusCode != 428 {
		t.Fatalf("expected 428 missing If-Match, got %d %s", res.StatusCode, raw)
	}
	res, raw = uploadMultipart("uploadDocumentFileVersion", "/api/v1/documents/"+docID+"/file/versions", "fvee", docETag, "", "manual-v2.pdf", pdfV2, strings.Repeat("说", 501))
	if res.StatusCode != 422 {
		t.Fatalf("expected 422 note>500, got %d %s", res.StatusCode, raw)
	}
	res, raw = uploadMultipart("uploadDocumentFileVersion", "/api/v1/documents/"+docID+"/file/versions", "fvee", docETag, "", "evil.exe", []byte("MZ"), "blocked ext")
	if res.StatusCode != 422 {
		t.Fatalf("expected 422 blocked ext, got %d %s", res.StatusCode, raw)
	}
	res, raw = uploadMultipart("uploadDocumentFileVersion", "/api/v1/documents/"+docID+"/file/versions", "fvee", docETag, "", "manual-v2.pdf", pdfV2, "added appendix")
	if res.StatusCode != 201 {
		t.Fatalf("uploadDocumentFileVersion v2 status=%d body=%s", res.StatusCode, raw)
	}
	staleDocETag := docETag
	docETag = res.Header.Get("ETag")

	// Stale If-Match returns 412
	res, raw = uploadMultipart("uploadDocumentFileVersion", "/api/v1/documents/"+docID+"/file/versions", "fvee", staleDocETag, "", "manual-stale.pdf", pdfV2, "stale")
	if res.StatusCode != 412 {
		t.Fatalf("expected 412 stale If-Match, got %d %s", res.StatusCode, raw)
	}

	// Viewer cannot upload version (403); foreign user masked 404
	res, _ = uploadMultipart("uploadDocumentFileVersion", "/api/v1/documents/"+docID+"/file/versions", "fvev", docETag, "", "v.pdf", pdfV2, "viewer")
	if res.StatusCode != 403 {
		t.Fatalf("expected 403 for viewer upload version, got %d", res.StatusCode)
	}
	res, _ = uploadMultipart("uploadDocumentFileVersion", "/api/v1/documents/"+docID+"/file/versions", "fvef", docETag, "", "f.pdf", pdfV2, "foreign")
	if res.StatusCode != 404 {
		t.Fatalf("expected 404 for foreign upload version, got %d", res.StatusCode)
	}

	// Upload v3 as raw application/octet-stream with forged PDF bytes (auto downgrade to none)
	forged := []byte("NOT A REAL PDF FILE CONTENT")
	res, raw = doReq("uploadDocumentFileVersion", http.MethodPost, "/api/v1/documents/"+docID+"/file/versions", "fvee", map[string]string{
		"Content-Type":  "application/octet-stream",
		"If-Match":      docETag,
		"X-File-Name":   "manual-v3.pdf",
		"X-Change-Note": "raw stream upload",
	}, bytes.NewReader(forged))
	if res.StatusCode != 201 {
		t.Fatalf("raw stream v3 upload status=%d body=%s", res.StatusCode, raw)
	}
	var docV3 map[string]any
	_ = json.Unmarshal(raw, &docV3)
	fileV3 := docV3["file"].(map[string]any)
	if int(fileV3["currentVersion"].(float64)) != 3 || fileV3["previewKind"] != "none" || fileV3["previewDowngraded"] != true {
		t.Fatalf("expected v3 downgraded pdf, got %#v", fileV3)
	}
	docETag = res.Header.Get("ETag")

	// 3. List versions, read historical v1 with Range, restore v1 as v4
	res, raw = doReq("listDocumentFileVersions", http.MethodGet, "/api/v1/documents/"+docID+"/file/versions", "fvee", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("listDocumentFileVersions status=%d body=%s", res.StatusCode, raw)
	}
	var verList map[string]any
	_ = json.Unmarshal(raw, &verList)
	verItems := verList["items"].([]any)
	if len(verItems) != 3 {
		t.Fatalf("expected 3 versions, got %d", len(verItems))
	}

	res, raw = doReq("getDocumentFileContent", http.MethodGet, "/api/v1/documents/"+docID+"/file/content?version=1", "fvev", map[string]string{"Range": "bytes=0-7"}, nil)
	if res.StatusCode != 206 || string(raw) != "%PDF-1.4" {
		t.Fatalf("historical v1 Range failed: status=%d body=%q", res.StatusCode, raw)
	}

	// Restore v1 as v4 (appends new row pointing to immutable v1 object)
	res, raw = doJSON("restoreDocumentFileVersion", http.MethodPost, "/api/v1/documents/"+docID+"/file/versions/1/restore", "fvee", map[string]string{"If-Match": docETag}, map[string]any{"note": "rollback to v1"})
	if res.StatusCode != 201 {
		t.Fatalf("restoreDocumentFileVersion status=%d body=%s", res.StatusCode, raw)
	}
	var docV4 map[string]any
	_ = json.Unmarshal(raw, &docV4)
	fileV4 := docV4["file"].(map[string]any)
	if int(fileV4["currentVersion"].(float64)) != 4 || fileV4["editorialState"] != "draft" || fileV4["previewKind"] != "pdf" {
		t.Fatalf("unexpected v4 restored file summary: %#v", fileV4)
	}
	docETag = res.Header.Get("ETag")

	// Direct middle-version delete forbidden via DB trigger
	if _, delErr := pool.Exec(ctx, `DELETE FROM document_file_versions WHERE document_id=$1 AND version=2`, docID); delErr == nil {
		t.Fatal("expected DB trigger to block deleting single historical file version")
	}

	// 4. Lightweight four-state editorial machine
	res, raw = doReq("getDocumentFileEditorial", http.MethodGet, "/api/v1/documents/"+docID+"/file/editorial", "fvee", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("getDocumentFileEditorial status=%d body=%s", res.StatusCode, raw)
	}
	edETag := res.Header.Get("ETag")

	// Conditional GET 304
	res, _ = doReq("getDocumentFileEditorial", http.MethodGet, "/api/v1/documents/"+docID+"/file/editorial", "fvee", map[string]string{"If-None-Match": edETag}, nil)
	if res.StatusCode != 304 {
		t.Fatalf("expected 304 on editorial conditional GET, got %d", res.StatusCode)
	}

	// Submit v2 locking exact version and assigning reviewer
	res, raw = doJSON("actOnDocumentFileEditorial", http.MethodPost, "/api/v1/documents/"+docID+"/file/editorial", "fvee", map[string]string{"If-Match": edETag}, map[string]any{
		"action":                  "submit",
		"version":                 2,
		"expectedApprovedVersion": nil,
		"reviewerUserId":          "fver",
	})
	if res.StatusCode != 200 {
		t.Fatalf("submit v2 status=%d body=%s", res.StatusCode, raw)
	}
	edETag = res.Header.Get("ETag")

	// Stale editorial If-Match returns 412
	res, _ = doJSON("actOnDocumentFileEditorial", http.MethodPost, "/api/v1/documents/"+docID+"/file/editorial", "fver", map[string]string{"If-Match": "\"stale-etag\""}, map[string]any{
		"action":                  "approve",
		"version":                 2,
		"expectedApprovedVersion": nil,
	})
	if res.StatusCode != 412 {
		t.Fatalf("expected 412 stale editorial If-Match, got %d", res.StatusCode)
	}

	// Pending reviews ("assignedReviewerUserId=me") finds the file document
	res, raw = doReq("", http.MethodGet, "/api/v1/projects/fvep/documents?assignedReviewerUserId=me", "fver", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("pending reviews query failed: %d %s", res.StatusCode, raw)
	}
	if !strings.Contains(string(raw), docID) {
		t.Fatalf("expected assigned file document %s in pending reviews list, got %s", docID, raw)
	}

	// Reassign reviewer (reject viewer 422, allow admin fvea)
	res, _ = doJSON("assignDocumentFileReviewer", http.MethodPut, "/api/v1/documents/"+docID+"/file/editorial/reviewer", "fvee", map[string]string{"If-Match": edETag}, map[string]any{"reviewerUserId": "fvev"})
	if res.StatusCode != 422 {
		t.Fatalf("expected 422 assigning viewer as reviewer, got %d", res.StatusCode)
	}
	res, raw = doJSON("assignDocumentFileReviewer", http.MethodPut, "/api/v1/documents/"+docID+"/file/editorial/reviewer", "fvee", map[string]string{"If-Match": edETag}, map[string]any{"reviewerUserId": "fvea"})
	if res.StatusCode != 200 {
		t.Fatalf("reassign reviewer status=%d body=%s", res.StatusCode, raw)
	}
	edETag = res.Header.Get("ETag")

	// Reviewer reads editorial ETag bound to reviewer role, editor cannot approve (403)
	res, _ = doJSON("actOnDocumentFileEditorial", http.MethodPost, "/api/v1/documents/"+docID+"/file/editorial", "fvee", map[string]string{"If-Match": edETag}, map[string]any{
		"action":                  "approve",
		"version":                 2,
		"expectedApprovedVersion": nil,
	})
	if res.StatusCode != 403 {
		t.Fatalf("expected 403 editor approve, got %d", res.StatusCode)
	}
	res, _ = doReq("getDocumentFileEditorial", http.MethodGet, "/api/v1/documents/"+docID+"/file/editorial", "fver", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("reviewer getDocumentFileEditorial status=%d", res.StatusCode)
	}
	reviewerEdETag := res.Header.Get("ETag")
	res, raw = doJSON("actOnDocumentFileEditorial", http.MethodPost, "/api/v1/documents/"+docID+"/file/editorial", "fver", map[string]string{"If-Match": reviewerEdETag}, map[string]any{
		"action":                  "approve",
		"version":                 2,
		"expectedApprovedVersion": nil,
	})
	if res.StatusCode != 200 {
		t.Fatalf("approve v2 status=%d body=%s", res.StatusCode, raw)
	}
	res, _ = doReq("getDocumentFileEditorial", http.MethodGet, "/api/v1/documents/"+docID+"/file/editorial", "fvee", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("editor refresh editorial status=%d", res.StatusCode)
	}
	edETag = res.Header.Get("ETag")
	res, _ = doReq("getDocument", http.MethodGet, "/api/v1/documents/"+docID, "fvee", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("editor refresh document ETag status=%d", res.StatusCode)
	}
	docETag = res.Header.Get("ETag")

	// Uploading v5 after approval MUST NOT alter approvedVersion (still 2) or editorialState (still approved)
	pdfV5 := minimalPDF("version-5-after-approval")
	res, raw = uploadMultipart("uploadDocumentFileVersion", "/api/v1/documents/"+docID+"/file/versions", "fvee", docETag, "", "manual-v5.pdf", pdfV5, "draft update after approval")
	if res.StatusCode != 201 {
		t.Fatalf("upload v5 after approve status=%d body=%s", res.StatusCode, raw)
	}
	var docV5 map[string]any
	_ = json.Unmarshal(raw, &docV5)
	fileV5 := docV5["file"].(map[string]any)
	if fileV5["editorialState"] != "approved" || int(fileV5["approvedVersion"].(float64)) != 2 || int(fileV5["currentVersion"].(float64)) != 5 {
		t.Fatalf("upload after approve mutated editorial pointers: %#v", fileV5)
	}
	docETag = res.Header.Get("ETag")
	res, _ = doReq("getDocumentFileEditorial", http.MethodGet, "/api/v1/documents/"+docID+"/file/editorial", "fvee", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("editor refresh editorial after v5 status=%d", res.StatusCode)
	}
	edETag = res.Header.Get("ETag")

	// Submit v5, return with empty reason fails (422), return with reason keeps approvedVersion=2
	res, raw = doJSON("actOnDocumentFileEditorial", http.MethodPost, "/api/v1/documents/"+docID+"/file/editorial", "fvee", map[string]string{"If-Match": edETag}, map[string]any{
		"action":                  "submit",
		"version":                 5,
		"expectedApprovedVersion": 2,
	})
	if res.StatusCode != 200 {
		t.Fatalf("submit v5 status=%d body=%s", res.StatusCode, raw)
	}
	res, _ = doReq("getDocumentFileEditorial", http.MethodGet, "/api/v1/documents/"+docID+"/file/editorial", "fver", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("reviewer get editorial before return status=%d", res.StatusCode)
	}
	reviewerEdETag = res.Header.Get("ETag")
	res, _ = doJSON("actOnDocumentFileEditorial", http.MethodPost, "/api/v1/documents/"+docID+"/file/editorial", "fver", map[string]string{"If-Match": reviewerEdETag}, map[string]any{
		"action":                  "return",
		"version":                 5,
		"expectedApprovedVersion": 2,
		"reason":                  "   ",
	})
	if res.StatusCode != 422 {
		t.Fatalf("expected 422 blank return reason, got %d", res.StatusCode)
	}
	res, raw = doJSON("actOnDocumentFileEditorial", http.MethodPost, "/api/v1/documents/"+docID+"/file/editorial", "fver", map[string]string{"If-Match": reviewerEdETag}, map[string]any{
		"action":                  "return",
		"version":                 5,
		"expectedApprovedVersion": 2,
		"reason":                  "Please refresh page 3 diagram",
	})
	if res.StatusCode != 200 {
		t.Fatalf("return v5 status=%d body=%s", res.StatusCode, raw)
	}
	var edReturned map[string]any
	_ = json.Unmarshal(raw, &edReturned)
	if edReturned["editorialState"] != "draft" || int(edReturned["approvedVersion"].(float64)) != 2 {
		t.Fatalf("unexpected returned state: %#v", edReturned)
	}
	res, _ = doReq("getDocumentFileEditorial", http.MethodGet, "/api/v1/documents/"+docID+"/file/editorial", "fvee", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("editor refresh editorial before archive status=%d", res.StatusCode)
	}
	edETag = res.Header.Get("ETag")

	// 5. Duplicate file document across spaces (copies current latest object to fresh v1 draft)
	res, raw = doJSON("duplicateDocument", http.MethodPost, "/api/v1/documents/"+docID+"/duplicate", "fvee", map[string]string{"Idempotency-Key": "idem-fve-dup-file-0001"}, map[string]any{
		"targetSpaceId": "fves2",
		"title":         "Manual Copy",
	})
	if res.StatusCode != 201 {
		t.Fatalf("duplicate file status=%d body=%s", res.StatusCode, raw)
	}
	var dupDoc map[string]any
	_ = json.Unmarshal(raw, &dupDoc)
	dupID := dupDoc["documentId"].(string)
	dupFile := dupDoc["file"].(map[string]any)
	if dupDoc["spaceId"] != "fves2" || int(dupFile["currentVersion"].(float64)) != 1 || dupFile["editorialState"] != "draft" {
		t.Fatalf("unexpected duplicate file doc: %#v", dupDoc)
	}
	res, dupBytes := doReq("getDocumentFileContent", http.MethodGet, "/api/v1/documents/"+dupID+"/file/content?download=true", "fvee", nil, nil)
	if res.StatusCode != 200 || !bytes.Equal(dupBytes, pdfV5) {
		t.Fatalf("duplicate file bytes mismatch: status=%d len=%d", res.StatusCode, len(dupBytes))
	}

	// 6. Bulk operations on file (assign_owner, set_governance_dates, set_audience rejected 422, submit_review succeeds)
	res, raw = doJSON("bulkOperateDocuments", http.MethodPost, "/api/v1/projects/fvep/documents/bulk", "fvee", nil, map[string]any{
		"action":      "assign_owner",
		"documentIds": []string{dupID},
		"ownerUserId": "fvee",
	})
	if res.StatusCode != 200 || !strings.Contains(string(raw), `"succeeded":1`) {
		t.Fatalf("bulk assign_owner failed: %d %s", res.StatusCode, raw)
	}
	res, raw = doJSON("bulkOperateDocuments", http.MethodPost, "/api/v1/projects/fvep/documents/bulk", "fvee", nil, map[string]any{
		"action":      "set_audience",
		"documentIds": []string{dupID},
		"locale":      "en",
		"audience":    "Public",
	})
	if res.StatusCode != 200 || !strings.Contains(string(raw), `"failed":1`) {
		t.Fatalf("expected bulk set_audience to reject file item, got %d %s", res.StatusCode, raw)
	}
	res, raw = doJSON("bulkOperateDocuments", http.MethodPost, "/api/v1/projects/fvep/documents/bulk", "fvee", map[string]string{"Idempotency-Key": "idem-fve-bulk-submit-0001"}, map[string]any{
		"action":         "submit_review",
		"documentIds":    []string{dupID},
		"locale":         "en",
		"reviewerUserId": "fver",
	})
	if res.StatusCode != 200 || !strings.Contains(string(raw), `"succeeded":1`) {
		t.Fatalf("bulk submit_review failed for file: %d %s", res.StatusCode, raw)
	}

	// 7. KDoc documentLink allows file; documentRef, save-as-template, and annotations reject file (422)
	res, _ = doReq("getWorkingCopy", http.MethodGet, "/api/v1/documents/fvekdoc/draft?locale=en", "fvee", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("get kdoc draft failed: %d", res.StatusCode)
	}
	var draft map[string]any
	res, raw = doReq("getWorkingCopy", http.MethodGet, "/api/v1/documents/fvekdoc/draft?locale=en", "fvee", nil, nil)
	_ = json.Unmarshal(raw, &draft)
	draftETag := res.Header.Get("ETag")

	// Save with documentLink pointing to readable file succeeds
	res, raw = doJSON("saveWorkingCopy", http.MethodPut, "/api/v1/documents/fvekdoc/draft?locale=en", "fvee", map[string]string{"If-Match": draftETag}, map[string]any{
		"title":                    "Main KDoc",
		"audience":                 "Internal",
		"expectedApprovedRevision": nil,
		"body": map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{
					"type": "paragraph", "id": "b_1",
					"content": []any{
						map[string]any{
							"type": "text", "text": "See manual",
							"marks": []any{
								map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ-file-1", "documentId": docID}},
							},
						},
					},
				},
			},
		},
	})
	if res.StatusCode != 200 {
		t.Fatalf("expected documentLink to readable file to succeed, got %d %s", res.StatusCode, raw)
	}
	draftETag = res.Header.Get("ETag")

	// Save with documentRef pointing to file fails 422
	res, raw = doJSON("saveWorkingCopy", http.MethodPut, "/api/v1/documents/fvekdoc/draft?locale=en", "fvee", map[string]string{"If-Match": draftETag}, map[string]any{
		"title":                    "Main KDoc",
		"audience":                 "Internal",
		"expectedApprovedRevision": nil,
		"body": map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{
					"type": "documentRef", "id": "ref-file-1", "attrs": map[string]any{"documentId": docID, "blockId": "b_1"},
				},
			},
		},
	})
	if res.StatusCode != 422 {
		t.Fatalf("expected 422 documentRef targeting file, got %d %s", res.StatusCode, raw)
	}

	// saveDocumentAsTemplate on file fails 422
	res, raw = doJSON("saveDocumentAsTemplate", http.MethodPost, "/api/v1/documents/"+docID+"/save-as-template", "fvee", nil, map[string]any{
		"name": "Bad Template", "category": "general", "locale": "en",
	})
	if res.StatusCode != 422 {
		t.Fatalf("expected 422 saveDocumentAsTemplate on file, got %d %s", res.StatusCode, raw)
	}

	// Annotations on file are rejected: list endpoint follows its 400 contract, write endpoint returns 422 document_kind_not_supported
	res, raw = doReq("listDocumentAnnotationThreads", http.MethodGet, "/api/v1/documents/"+docID+"/annotation-threads?locale=en", "fvee", nil, nil)
	if res.StatusCode != 400 {
		t.Fatalf("expected 400 list annotations on file, got %d %s", res.StatusCode, raw)
	}
	res, raw = doJSON("createDocumentAnnotationThread", http.MethodPost, "/api/v1/documents/"+docID+"/annotation-threads", "fvee", map[string]string{"Idempotency-Key": "idem-fve-annot-reject-01"}, map[string]any{
		"locale": "en",
		"anchor": map[string]any{
			"kind":      "block",
			"blockId":   "b_1",
			"blockType": "paragraph",
			"excerpt":   "hello",
		},
		"body": "Annotations are not supported on file documents",
	})
	if res.StatusCode != 422 || !bytes.Contains(raw, []byte("document_kind_not_supported")) {
		t.Fatalf("expected 422 document_kind_not_supported create annotation on file, got %d %s", res.StatusCode, raw)
	}

	// 8. Archive freezes writes (409) while keeping read/download alive
	res, raw = doJSON("actOnDocumentFileEditorial", http.MethodPost, "/api/v1/documents/"+docID+"/file/editorial", "fvee", map[string]string{"If-Match": edETag}, map[string]any{
		"action":                  "archive",
		"version":                 nil,
		"expectedApprovedVersion": 2,
	})
	if res.StatusCode != 200 {
		t.Fatalf("archive file status=%d body=%s", res.StatusCode, raw)
	}
	res, _ = uploadMultipart("uploadDocumentFileVersion", "/api/v1/documents/"+docID+"/file/versions", "fvee", docETag, "", "blocked.pdf", pdfV5, "after archive")
	if res.StatusCode != 409 {
		t.Fatalf("expected 409 upload version on archived file, got %d", res.StatusCode)
	}
	res, _ = doJSON("restoreDocumentFileVersion", http.MethodPost, "/api/v1/documents/"+docID+"/file/versions/1/restore", "fvee", map[string]string{"If-Match": docETag}, map[string]any{})
	if res.StatusCode != 409 {
		t.Fatalf("expected 409 restore on archived file, got %d", res.StatusCode)
	}
	res, raw = doReq("getDocumentFileContent", http.MethodGet, "/api/v1/documents/"+docID+"/file/content?version=2&download=true", "fvev", nil, nil)
	if res.StatusCode != 200 || !bytes.Equal(raw, pdfV2) {
		t.Fatalf("expected archived file still readable/downloadable, got %d len=%d", res.StatusCode, len(raw))
	}

	// Non-file (kdoc) returns masked 404 on file version/editorial routes
	res, _ = doReq("listDocumentFileVersions", http.MethodGet, "/api/v1/documents/fvekdoc/file/versions", "fvee", nil, nil)
	if res.StatusCode != 404 {
		t.Fatalf("expected 404 for kdoc on file versions, got %d", res.StatusCode)
	}
	res, _ = doReq("getDocumentFileEditorial", http.MethodGet, "/api/v1/documents/fvekdoc/file/editorial", "fvee", nil, nil)
	if res.StatusCode != 404 {
		t.Fatalf("expected 404 for kdoc on file editorial, got %d", res.StatusCode)
	}

	// Soft-delete clears assigned_reviewer_user_id on duplicate file in review
	res, raw = doReq("getDocument", http.MethodGet, "/api/v1/documents/"+dupID, "fvea", nil, nil)
	dupETag := res.Header.Get("ETag")
	res, raw = doJSON("deleteDocument", http.MethodDelete, "/api/v1/documents/"+dupID, "fvea", map[string]string{"If-Match": dupETag}, map[string]any{"childrenStrategy": "promote"})
	if res.StatusCode != 200 {
		t.Fatalf("delete duplicate file failed: %d %s", res.StatusCode, raw)
	}
	var remainingReviewer *string
	if err = pool.QueryRow(ctx, `SELECT assigned_reviewer_user_id FROM document_file_states WHERE document_id=$1`, dupID).Scan(&remainingReviewer); err != nil {
		t.Fatal(err)
	}
	if remainingReviewer != nil {
		t.Fatalf("expected assigned_reviewer_user_id cleared on trash, got %v", *remainingReviewer)
	}
}
