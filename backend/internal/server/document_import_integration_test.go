package server

// P2-T111 (ADR-061 D5): real PostgreSQL integration for the in-document
// overwrite (preview + strong If-Match apply). It proves the ETag contract
// (428 / 400 / 412), that apply replaces only the body and never creates a
// Revision, and that the Image pipeline deduplicates by SHA-256.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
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
	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

func TestDocumentImportIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	storeConfig, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatalf("object storage environment: %v", err)
	}
	store := storage.New(storeConfig)
	if err := store.EnsureBucket(ctx); err != nil {
		t.Fatalf("object storage bucket: %v", err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatalf("%s: %v", sql, e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var v string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&v); e != nil {
			t.Fatalf("%s: %v", sql, e)
		}
		return v
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatalf("%s: %v", sql, e)
		}
		return n
	}

	body := func(title, text string) string {
		raw, _ := json.Marshal(map[string]any{
			"schema": "kdoc", "version": 1, "type": "document",
			"content": []any{
				map[string]any{"type": "heading", "id": "h1", "attrs": map[string]any{"level": 1},
					"content": []any{map[string]any{"type": "text", "text": title}}},
				map[string]any{"type": "paragraph", "id": "p1",
					"content": []any{map[string]any{"type": "text", "text": text}}},
			},
		})
		return string(raw)
	}
	exec(`INSERT INTO organizations(id,name) VALUES('dio','Doc Import Org');
 INSERT INTO users(id,display_name) VALUES
  ('dia','Doc Import Admin'),('die','Doc Import Editor'),('dir','Doc Import Reviewer'),('div','Doc Import Viewer');
 INSERT INTO organization_memberships VALUES
  ('dio','dia','administrator'),('dio','die','editor'),('dio','dir','reviewer'),('dio','div','viewer');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('dip','dio','Doc Import','en','di1');
 INSERT INTO project_memberships VALUES
  ('dip','dia','administrator'),('dip','die','editor'),('dip','dir','reviewer'),('dip','div','viewer');
 INSERT INTO spaces(id,project_id,name) VALUES('dis','dip','Doc Import Space');
 INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
  ('did','dip','dis','didv','existing-doc'),('dida','dip','dis','didav','archived-variant');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
  ('did','dis','document',NULL,1,'did','din1'),('dida','dis','document',NULL,2,'dida','din2');`)
	exec(`INSERT INTO document_variants(document_id,locale) VALUES('did','en'),('did','zh-CN'),('dida','en')`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES('did','en','dwc-en','Existing Doc','Internal',$1::jsonb),
        ('did','zh-CN','dwc-zh','已有文档','Internal',$2::jsonb),
        ('dida','en','dwc-a','Archived Variant','Internal',$3::jsonb)`,
		body("Existing Doc", "Original body."), body("已有文档", "原始正文。"), body("Archived Variant", "Archived body."))
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES('did','en',1,'wc0','Existing Doc','Internal',$1::jsonb)`,
		body("Existing Doc", "Original body."))
	exec(`UPDATE document_variants SET approved_revision=1 WHERE document_id='did' AND locale='en'`)
	exec(`UPDATE document_variants SET editorial_state='archived' WHERE document_id='dida' AND locale='en'`)
	exec(`INSERT INTO spaces(id,project_id,name,lifecycle) VALUES('disarch','dip','Doc Import Archived','archived')`)
	exec(`INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES('didarch','dip','disarch','didaarchv','archived-space-doc')`)
	exec(`INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES('didarch','disarch','document',NULL,1,'didarch','din3')`)
	exec(`INSERT INTO document_variants(document_id,locale) VALUES('didarch','en')`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES('didarch','en','dwc-as','Archived Space Doc','Internal',$1::jsonb)`, body("Archived Space Doc", "Archived body."))
	t.Cleanup(func() {
		for _, sql := range []string{
			`DELETE FROM outbox_events WHERE project_id='dip'`,
			`DELETE FROM core_change_audit WHERE project_id='dip'`,
			`DELETE FROM document_transfer_jobs WHERE project_id='dip'`,
			`DELETE FROM asset_content_references WHERE project_id='dip'`,
			`DELETE FROM document_revisions WHERE document_id IN ('did','dida','didarch')`,
			`DELETE FROM document_working_copies WHERE document_id IN ('did','dida','didarch')`,
			`DELETE FROM document_variants WHERE document_id IN ('did','dida','didarch')`,
			`DELETE FROM space_nodes WHERE space_id IN ('dis','disarch')`,
			`DELETE FROM documents WHERE project_id='dip'`,
			`DELETE FROM asset_versions WHERE asset_id IN (SELECT id FROM assets WHERE project_id='dip')`,
			`DELETE FROM assets WHERE project_id='dip'`,
			`DELETE FROM spaces WHERE project_id='dip'`,
			`DELETE FROM project_memberships WHERE project_id='dip'`,
			`DELETE FROM projects WHERE id='dip'`,
			`DELETE FROM identity_credentials WHERE user_id IN ('dia','die','dir','div')`,
			`DELETE FROM organization_memberships WHERE organization_id='dio'`,
			`DELETE FROM users WHERE id IN ('dia','die','dir','div')`,
			`DELETE FROM organizations WHERE id='dio'`,
		} {
			_, _ = pool.Exec(ctx, sql)
		}
	})

	tokens := map[string]string{}
	for _, user := range []string{"dia", "die", "dir", "div"} {
		token := "dimport-" + user + strings.Repeat("j", 40)
		tokens[user] = token
		sum := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')",
			hex.EncodeToString(sum[:]), user)
	}
	// The documented test seam permits loopback, so the external transfer path is
	// exercised end to end; an injected client is always explicit test wiring.
	imageBytes := mustDecodeImportBase64(t, importTestPNG)
	imageServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/diagram.png" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(imageBytes)
	}))
	defer imageServer.Close()
	server := httptest.NewServer(NewRouter(pool,
		core.NewWithStorage(pool, store).WithAssetFetchHTTPClient(&http.Client{Timeout: 30 * time.Second}), store))
	defer server.Close()
	client := &http.Client{Timeout: 60 * time.Second}

	type result struct {
		status  int
		body    []byte
		headers http.Header
	}
	upload := func(path, user, key string, fields map[string]string, file []byte, filename string, headers map[string]string) result {
		t.Helper()
		var buf bytes.Buffer
		writer := multipart.NewWriter(&buf)
		if file != nil {
			part, err := writer.CreateFormFile("file", filename)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := part.Write(file); err != nil {
				t.Fatal(err)
			}
		}
		for name, value := range fields {
			if err := writer.WriteField(name, value); err != nil {
				t.Fatal(err)
			}
		}
		if err := writer.Close(); err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(http.MethodPost, server.URL+"/api/v1"+path, &buf)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", writer.FormDataContentType())
		if token := tokens[user]; token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		for name, value := range headers {
			req.Header.Set(name, value)
		}
		response, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		data, err := io.ReadAll(response.Body)
		if err != nil {
			t.Fatal(err)
		}
		if response.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: missing Cache-Control no-store", path)
		}
		return result{status: response.StatusCode, body: data, headers: response.Header}
	}
	problemCode := func(r result) string {
		var problem struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(r.body, &problem)
		return problem.Code
	}
	// capture emits one LIVE_CONTRACT response for the Node contract runner.
	capture := func(operation string, status int, r result) {
		t.Helper()
		var decoded map[string]any
		if json.Unmarshal(r.body, &decoded) != nil {
			t.Fatalf("capture %s: body is not a JSON object: %s", operation, r.body)
		}
		headers := map[string]string{
			"content-type":  r.headers.Get("Content-Type"),
			"cache-control": r.headers.Get("Cache-Control"),
		}
		if etag := r.headers.Get("ETag"); etag != "" {
			headers["etag"] = etag
		}
		encoded, _ := json.Marshal(map[string]any{
			"operationId": operation,
			"status":      status,
			"input": map[string]any{
				"headers": headers,
				"body":    decoded,
			},
		})
		t.Logf("LIVE_CONTRACT %s", encoded)
	}

	png := imageBytes
	mdBody := "# Imported\n\nReplaced body.\n\n![diagram](" + imageServer.URL + "/diagram.png)\n"

	// 1) Preview: 200 with the current draft version as its ETag.
	preview := upload("/documents/did/import/preview?locale=en", "die", "doc-import-preview-01",
		map[string]string{}, []byte(mdBody), "import.md", nil)
	if preview.status != 200 {
		t.Fatalf("document preview = %d %s", preview.status, preview.body)
	}
	var previewBody struct {
		DocumentId         string `json:"documentId"`
		Locale             string `json:"locale"`
		Format             string `json:"format"`
		SourceSha256       string `json:"sourceSha256"`
		WorkingCopyVersion string `json:"workingCopyVersion"`
		Images             []struct {
			Kind string `json:"kind"`
		} `json:"images"`
	}
	if err := json.Unmarshal(preview.body, &previewBody); err != nil {
		t.Fatalf("preview body %s: %v", preview.body, err)
	}
	if previewBody.DocumentId != "did" || previewBody.Locale != "en" || previewBody.Format != "markdown" {
		t.Fatalf("preview identity = %+v", previewBody)
	}
	if previewBody.SourceSha256 != transfer.SHA256Hex([]byte(mdBody)) || previewBody.WorkingCopyVersion == "" {
		t.Fatalf("preview digest/version = %+v", previewBody)
	}
	etag := preview.headers.Get("ETag")
	if etag == "" || !strings.HasPrefix(etag, "\"") {
		t.Fatalf("preview ETag = %q, want a quoted workingCopyVersion", etag)
	}
	capture("previewDocumentImport", 200, preview)
	if count("SELECT count(*) FROM document_revisions WHERE document_id='did'") != 1 {
		t.Fatal("a preview must not create a Revision")
	}
	if !strings.Contains(scalar("SELECT body::text FROM document_working_copies WHERE document_id='did' AND locale='en'"), "Original body.") {
		t.Fatal("a preview must not modify the draft")
	}
	// A Viewer and a Reviewer are both 403; a missing Locale is a masked 404;
	// an archived variant and an archived Space are both 409.
	for _, user := range []string{"div", "dir"} {
		if r := upload("/documents/did/import/preview?locale=en", user, "doc-import-preview-denied-"+user,
			map[string]string{}, []byte(mdBody), "import.md", nil); r.status != 403 || problemCode(r) != "FORBIDDEN" {
			t.Fatalf("%s preview = %d %s", user, r.status, r.body)
		}
	}
	if r := upload("/documents/did/import/preview?locale=fr", "die", "doc-import-preview-missing",
		map[string]string{}, []byte(mdBody), "import.md", nil); r.status != 404 || problemCode(r) != "NOT_FOUND" {
		t.Fatalf("missing Locale preview = %d %s", r.status, r.body)
	}
	if r := upload("/documents/dida/import/preview?locale=en", "die", "doc-import-preview-archived",
		map[string]string{}, []byte(mdBody), "import.md", nil); r.status != 409 || problemCode(r) != "ARCHIVED" {
		t.Fatalf("archived variant preview = %d %s", r.status, r.body)
	}
	if r := upload("/documents/didarch/import/preview?locale=en", "die", "doc-import-preview-space-archived",
		map[string]string{}, []byte(mdBody), "import.md", nil); r.status != 409 || problemCode(r) != "ARCHIVED" {
		t.Fatalf("archived Space preview = %d %s", r.status, r.body)
	}
	// A ZIP is never a single-document overwrite.
	archive := importArchiveBytes(t, mdBody, map[string][]byte{"assets/diagram.png": png})
	if r := upload("/documents/did/import/preview?locale=en", "die", "doc-import-preview-zip",
		map[string]string{}, archive, "guide.zip", nil); r.status != 422 || problemCode(r) != "IMPORT_UNSUPPORTED_FORMAT" {
		t.Fatalf("archive preview = %d %s", r.status, r.body)
	}

	// 2) Apply: missing If-Match is 428, a weak/list/wildcard tag is 400, and a
	//    stale tag is the 412 DOCUMENT_CONFLICT the editor conflict dialog reads.
	applyFields := map[string]string{
		"fileName":     "import.md",
		"sourceSha256": transfer.SHA256Hex([]byte(mdBody)),
	}
	if r := upload("/documents/did/import/apply?locale=en", "die", "doc-import-apply-428",
		applyFields, []byte(mdBody), "import.md", nil); r.status != 428 || problemCode(r) != "PRECONDITION_REQUIRED" {
		t.Fatalf("missing If-Match = %d %s", r.status, r.body)
	}
	for _, tag := range []string{"W/\"weak\"", "*", "\"a\",\"b\"", "bad", "\"\""} {
		if r := upload("/documents/did/import/apply?locale=en", "die", "doc-import-apply-400",
			applyFields, []byte(mdBody), "import.md", map[string]string{"If-Match": tag}); r.status != 400 || problemCode(r) != "MALFORMED_REQUEST" {
			t.Fatalf("If-Match %q = %d %s", tag, r.status, r.body)
		}
	}
	if r := upload("/documents/did/import/apply?locale=en", "die", "doc-import-apply-412",
		applyFields, []byte(mdBody), "import.md", map[string]string{"If-Match": "\"stale-token\""}); r.status != 412 || problemCode(r) != "DOCUMENT_CONFLICT" {
		t.Fatalf("stale If-Match = %d %s", r.status, r.body)
	}
	var conflict struct {
		Conflict struct {
			DocumentId        string `json:"documentId"`
			LatestETag        string `json:"latestETag"`
			LatestWorkingCopy struct {
				Title string `json:"title"`
			} `json:"latestWorkingCopy"`
		} `json:"conflict"`
	}
	if err := json.Unmarshal(upload("/documents/did/import/apply?locale=en", "die", "doc-import-apply-412b",
		applyFields, []byte(mdBody), "import.md", map[string]string{"If-Match": "\"stale-token\""}).body, &conflict); err != nil {
		t.Fatalf("conflict body: %v", err)
	}
	if conflict.Conflict.DocumentId != "did" || conflict.Conflict.LatestETag != etag || conflict.Conflict.LatestWorkingCopy.Title != "Existing Doc" {
		t.Fatalf("conflict context = %+v", conflict.Conflict)
	}
	// A sourceSha256 that does not describe the uploaded bytes is 422.
	badDigest := map[string]string{"fileName": "import.md", "sourceSha256": strings.Repeat("0", 64)}
	if r := upload("/documents/did/import/apply?locale=en", "die", "doc-import-apply-digest",
		badDigest, []byte(mdBody), "import.md", map[string]string{"If-Match": etag}); r.status != 422 {
		t.Fatalf("mismatched sourceSha256 = %d %s", r.status, r.body)
	}

	// 3) Apply succeeds: 200, the body replaced, the title/audience preserved, the
	//    ETag rotated, an Asset stored, no new Revision and no Publication change.
	applied := upload("/documents/did/import/apply?locale=en", "die", "doc-import-apply-000001",
		applyFields, []byte(mdBody), "import.md", map[string]string{"If-Match": etag})
	if applied.status != 200 {
		t.Fatalf("apply = %d %s", applied.status, applied.body)
	}
	var appliedBody struct {
		WorkingCopy struct {
			DocumentId         string `json:"documentId"`
			Locale             string `json:"locale"`
			Title              string `json:"title"`
			Audience           string `json:"audience"`
			WorkingCopyVersion string `json:"workingCopyVersion"`
		} `json:"workingCopy"`
		Warnings []struct {
			Code string `json:"code"`
		} `json:"warnings"`
		RevisionCreated bool `json:"revisionCreated"`
	}
	if err := json.Unmarshal(applied.body, &appliedBody); err != nil {
		t.Fatalf("apply body %s: %v", applied.body, err)
	}
	capture("applyDocumentImport", 200, applied)
	if appliedBody.WorkingCopy.DocumentId != "did" || appliedBody.WorkingCopy.Locale != "en" {
		t.Fatalf("applied identity = %+v", appliedBody.WorkingCopy)
	}
	if appliedBody.WorkingCopy.Title != "Existing Doc" || appliedBody.WorkingCopy.Audience != "Internal" {
		t.Fatalf("apply changed title/audience: %+v", appliedBody.WorkingCopy)
	}
	if appliedBody.WorkingCopy.WorkingCopyVersion == previewBody.WorkingCopyVersion {
		t.Fatal("apply did not rotate the WorkingCopy version")
	}
	if appliedBody.RevisionCreated {
		t.Fatal("revisionCreated must always be false for an import apply")
	}
	if rotated := applied.headers.Get("ETag"); rotated != `"`+appliedBody.WorkingCopy.WorkingCopyVersion+`"` {
		t.Fatalf("apply ETag = %q, want the rotated version", rotated)
	}
	if count("SELECT count(*) FROM document_revisions WHERE document_id='did'") != 1 {
		t.Fatal("apply must not create a Revision")
	}
	if state := scalar("SELECT editorial_state::text FROM document_variants WHERE document_id='did' AND locale='en'"); state != "draft" {
		t.Fatalf("apply changed the editorial state to %q", state)
	}
	if count("SELECT count(*) FROM assets WHERE project_id='dip'") != 1 {
		t.Fatal("apply did not store exactly one imported image")
	}
	if digest := scalar(`SELECT v.sha256 FROM asset_versions v JOIN assets a ON a.id=v.asset_id WHERE a.project_id='dip'`); digest != transfer.SHA256Hex(png) {
		t.Fatalf("applied asset digest = %s", digest)
	}
	draftText := scalar("SELECT body::text FROM document_working_copies WHERE document_id='did' AND locale='en'")
	if !strings.Contains(draftText, "Replaced body.") || strings.Contains(draftText, "Original body.") {
		t.Fatalf("apply did not replace the body: %s", draftText)
	}
	appliedAssetID := scalar("SELECT id FROM assets WHERE project_id='dip'")
	if !strings.Contains(draftText, appliedAssetID) || !strings.Contains(draftText, `"type": "image"`) {
		t.Fatalf("apply did not substitute the real Asset id %s: %s", appliedAssetID, draftText)
	}
	// The other Locale variant is untouched.
	if zh := scalar("SELECT body::text FROM document_working_copies WHERE document_id='did' AND locale='zh-CN'"); !strings.Contains(zh, "原始正文。") {
		t.Fatalf("apply leaked into the zh-CN variant: %s", zh)
	}
	if event := scalar(`SELECT payload->>'operation' FROM outbox_events
 WHERE event_type='core.change.v1' AND payload->'target'->>'kind'='document_working_copy'
   AND aggregate_id='did' AND payload->'target'->>'locale'='en' ORDER BY id DESC LIMIT 1`); event != "draft-save" {
		t.Fatalf("apply event operation = %q, want draft-save", event)
	}

	// 4) A second apply with the now-stale original tag is 412 again, so a lost
	//    concurrent write is never silently overwritten.
	staleApply := upload("/documents/did/import/apply?locale=en", "die", "doc-import-apply-000002",
		applyFields, []byte(mdBody), "import.md", map[string]string{"If-Match": etag})
	if staleApply.status != 412 || problemCode(staleApply) != "DOCUMENT_CONFLICT" {
		t.Fatalf("second apply with a stale tag = %d %s", staleApply.status, staleApply.body)
	}

	_ = base64.StdEncoding
	_ = time.Now
}
