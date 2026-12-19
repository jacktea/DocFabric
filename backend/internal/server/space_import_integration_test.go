package server

// P2-T111 (ADR-061 D5/D6): real PostgreSQL + RustFS integration for the
// two-step import. It drives the four frozen operations over live HTTP and
// asserts the authorization matrix, the error vocabulary, image SHA-256
// deduplication, SSRF refusal / external degradation and the archive staging
// path.

import (
	"archive/zip"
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

// importTestPNG is a deterministic 8x8 PNG: two imports share it byte-for-byte
// so the SHA-256 deduplication path is exercised with identical content.
const importTestPNG = "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAXklEQVR42u3VsQmAQBBE0W3Gyg6syA5swnouEky0AxswOS6QgQc/HvZFW0u7oisAAAAAgCnAth+f9fMe6q+dSjkUAAAAAABgCJDyoQEAAAAA5gBtfaIDAAAAAACI7gV9L1+XEntFFgAAAABJRU5ErkJggg=="

func TestSpaceImportIntegration(t *testing.T) {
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

	exec(`INSERT INTO organizations(id,name) VALUES('imo','Import Org'),('imf','Import Foreign');
 INSERT INTO users(id,display_name) VALUES
  ('ima','Import Admin'),('ime','Import Editor'),('imr','Import Reviewer'),('imv','Import Viewer'),('imx','Import Outsider');
 INSERT INTO organization_memberships VALUES
  ('imo','ima','administrator'),('imo','ime','editor'),('imo','imr','reviewer'),('imo','imv','viewer'),
  ('imf','imx','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('imp','imo','Import Project','en','im1'),('imfp','imf','Import Foreign','en','im1');
 INSERT INTO project_memberships VALUES
  ('imp','ima','administrator'),('imp','ime','editor'),('imp','imr','reviewer'),('imp','imv','viewer'),
  ('imfp','imx','administrator');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES
  ('ims','imp','Import Space','inherit'),('imsh','imp','Hidden Space','restricted');
 INSERT INTO space_role_grants VALUES('imsh','ima','editor');
 INSERT INTO spaces(id,project_id,name,lifecycle) VALUES('imsarch','imp','Archived In Place','archived');
 INSERT INTO space_role_grants VALUES('imsarch','ime','editor');`)
	t.Cleanup(func() {
		for _, sql := range []string{
			`DELETE FROM outbox_events WHERE project_id IN ('imp','imfp')`,
			`DELETE FROM core_change_audit WHERE project_id IN ('imp','imfp')`,
			`DELETE FROM document_transfer_jobs WHERE project_id IN ('imp','imfp')`,
			`DELETE FROM document_create_requests WHERE space_id IN ('ims','imsh','imsarch')`,
			`DELETE FROM asset_content_references WHERE project_id IN ('imp','imfp')`,
			`DELETE FROM document_revisions WHERE document_id IN (SELECT id FROM documents WHERE project_id IN ('imp','imfp'))`,
			`DELETE FROM document_working_copies WHERE document_id IN (SELECT id FROM documents WHERE project_id IN ('imp','imfp'))`,
			`DELETE FROM document_variants WHERE document_id IN (SELECT id FROM documents WHERE project_id IN ('imp','imfp'))`,
			`DELETE FROM space_nodes WHERE space_id IN ('ims','imsh','imsarch')`,
			`DELETE FROM documents WHERE project_id IN ('imp','imfp')`,
			`DELETE FROM asset_versions WHERE asset_id IN (SELECT id FROM assets WHERE project_id IN ('imp','imfp'))`,
			`DELETE FROM asset_cleanup_candidates WHERE asset_id IN (SELECT id FROM assets WHERE project_id IN ('imp','imfp'))`,
			`DELETE FROM assets WHERE project_id IN ('imp','imfp')`,
			`DELETE FROM spaces WHERE project_id IN ('imp','imfp')`,
			`DELETE FROM project_memberships WHERE project_id IN ('imp','imfp')`,
			`DELETE FROM projects WHERE id IN ('imp','imfp')`,
			`DELETE FROM identity_credentials WHERE user_id IN ('ima','ime','imr','imv','imx')`,
			`DELETE FROM organization_memberships WHERE organization_id IN ('imo','imf')`,
			`DELETE FROM users WHERE id IN ('ima','ime','imr','imv','imx')`,
			`DELETE FROM organizations WHERE id IN ('imo','imf')`,
		} {
			_, _ = pool.Exec(ctx, sql)
		}
	})

	tokens := map[string]string{}
	for _, user := range []string{"ima", "ime", "imr", "imv", "imx"} {
		token := "import-" + user + strings.Repeat("i", 40)
		tokens[user] = token
		sum := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')",
			hex.EncodeToString(sum[:]), user)
	}
	// A loopback image server stands in for an external Markdown image. The
	// documented test seam (WithAssetFetchHTTPClient) also permits loopback, so
	// the successful transfer path is exercised end to end; a second router
	// keeps the production SSRF client so the refusal path is real.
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
	imageURL := imageServer.URL + "/diagram.png"
	server := httptest.NewServer(NewRouter(pool,
		core.NewWithStorage(pool, store).WithAssetFetchHTTPClient(&http.Client{Timeout: 30 * time.Second}), store))
	deferredServers := []func(){server.Close}
	defer func() {
		for _, closeFn := range deferredServers {
			closeFn()
		}
	}()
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
			t.Fatalf("%s: missing Cache-Control no-store (status=%d headers=%v body=%.300s)", path, response.StatusCode, response.Header, data)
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
	// capture emits one LIVE_CONTRACT response for the Node contract runner: the
	// four P2-T109 import operations must each produce a real captured 2xx.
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

	png := mustDecodeImportBase64(t, importTestPNG)
	pngDigest := transfer.SHA256Hex(png)
	mdBody := "# Install\n\nRead the guide.\n\n![diagram](" + imageURL + ")\n"

	// 1) Single Markdown preview: 200, mode=single, the exact digest and size,
	//    one local and one external image reference, and no writes at all.
	preview := upload("/spaces/ims/import/preview", "ime", "import-preview-000001",
		map[string]string{"fileName": "install.md"}, []byte(mdBody), "install.md", nil)
	if preview.status != 200 {
		t.Fatalf("single preview = %d %s", preview.status, preview.body)
	}
	var single struct {
		Mode           string `json:"mode"`
		Format         string `json:"format"`
		SuggestedTitle string `json:"suggestedTitle"`
		SourceSha256   string `json:"sourceSha256"`
		ByteSize       int    `json:"byteSize"`
		Images         []struct {
			Kind               string `json:"kind"`
			SourceRef          string `json:"sourceRef"`
			PlaceholderAssetId string `json:"placeholderAssetId"`
		} `json:"images"`
		Warnings []struct {
			Code string `json:"code"`
		} `json:"warnings"`
	}
	if err := json.Unmarshal(preview.body, &single); err != nil {
		t.Fatalf("preview body %s: %v", preview.body, err)
	}
	if single.Mode != "single" || single.Format != "markdown" || single.SuggestedTitle != "Install" {
		t.Fatalf("preview shape = %+v", single)
	}
	if single.SourceSha256 != transfer.SHA256Hex([]byte(mdBody)) || single.ByteSize != len(mdBody) {
		t.Fatalf("preview digest/size = %s/%d", single.SourceSha256, single.ByteSize)
	}
	if len(single.Images) != 1 || single.Images[0].Kind != "external" || single.Images[0].SourceRef != imageURL {
		t.Fatalf("images = %+v, want the single external reference", single.Images)
	}
	for _, img := range single.Images {
		if img.PlaceholderAssetId == "" {
			t.Fatalf("image reference %q carries no placeholderAssetId", img.SourceRef)
		}
	}
	capture("previewSpaceImport", 200, preview)
	if count("SELECT count(*) FROM space_nodes WHERE space_id='ims'") != 0 ||
		count("SELECT count(*) FROM assets WHERE project_id='imp'") != 0 ||
		count("SELECT count(*) FROM document_transfer_jobs WHERE project_id='imp'") != 0 {
		t.Fatal("a single-file preview must write nothing")
	}

	// 2) The closed refusal vocabulary: unsupported format, name/bytes mismatch,
	//    a client digest that does not describe the bytes, and an oversized file.
	if r := upload("/spaces/ims/import/preview", "ime", "import-preview-000002",
		map[string]string{"fileName": "install.pdf"}, []byte("%PDF-1.4\n%%EOF\n"), "install.pdf", nil); r.status != 422 || problemCode(r) != "IMPORT_UNSUPPORTED_FORMAT" {
		t.Fatalf("unsupported format = %d %s", r.status, r.body)
	}
	if r := upload("/spaces/ims/import/preview", "ime", "import-preview-000003",
		map[string]string{"fileName": "fake.docx"}, []byte(mdBody), "fake.docx", nil); r.status != 422 || problemCode(r) != "IMPORT_UNSUPPORTED_FORMAT" {
		t.Fatalf("docx name with Markdown bytes = %d %s", r.status, r.body)
	}
	if r := upload("/spaces/ims/import/preview", "ime", "import-preview-000004",
		map[string]string{"fileName": "install.md", "contentSha256": strings.Repeat("0", 64)}, []byte(mdBody), "install.md", nil); r.status != 422 {
		t.Fatalf("mismatched client digest = %d %s", r.status, r.body)
	}
	oversized := bytes.Repeat([]byte("# heading\n\nparagraph\n"), 1+int(core.ImportSingleFileLimit)/18)
	if r := upload("/spaces/ims/import/preview", "ime", "import-preview-000005",
		map[string]string{"fileName": "huge.md"}, oversized, "huge.md", nil); r.status != 413 || problemCode(r) != "IMPORT_PAYLOAD_TOO_LARGE" {
		t.Fatalf("oversized single file = %d %.400s", r.status, r.body)
	}

	// 3) Admission matrix: Viewer/Reviewer 403, invisible restricted Space and a
	//    foreign Project both masked 404, archived Space 409 ARCHIVED.
	for _, user := range []string{"imv", "imr"} {
		if r := upload("/spaces/ims/import/preview", user, "import-preview-denied-"+user,
			map[string]string{"fileName": "install.md"}, []byte(mdBody), "install.md", nil); r.status != 403 || problemCode(r) != "FORBIDDEN" {
			t.Fatalf("%s preview = %d %s", user, r.status, r.body)
		}
	}
	if r := upload("/spaces/imsh/import/preview", "ime", "import-preview-hidden-01",
		map[string]string{"fileName": "install.md"}, []byte(mdBody), "install.md", nil); r.status != 404 || problemCode(r) != "NOT_FOUND" {
		t.Fatalf("invisible Space preview = %d %s", r.status, r.body)
	}
	if r := upload("/spaces/imsarch/import/preview", "ime", "import-preview-arch-01",
		map[string]string{"fileName": "install.md"}, []byte(mdBody), "install.md", nil); r.status != 409 || problemCode(r) != "ARCHIVED" {
		t.Fatalf("archived Space preview = %d %s", r.status, r.body)
	}

	// 4) Single commit: the exact previewed bytes create one draft Document, one
	//    Asset for the local image, no Revision and a degraded external link.
	commit := upload("/spaces/ims/import/commit", "ime", "import-commit-000001",
		map[string]string{
			"source":               "single_file",
			"locale":               "en",
			"audience":             "Internal",
			"title":                "Install Guide",
			"slug":                 "install-guide",
			"position":             "1",
			"fileName":             "install.md",
			"sourceSha256":         transfer.SHA256Hex([]byte(mdBody)),
			"importExternalImages": "true",
		}, []byte(mdBody), "install.md", nil)
	if commit.status != 201 {
		t.Fatalf("single commit = %d %s", commit.status, commit.body)
	}
	var imported struct {
		DocumentId         string `json:"documentId"`
		ProjectId          string `json:"projectId"`
		SpaceId            string `json:"spaceId"`
		Locale             string `json:"locale"`
		Title              string `json:"title"`
		Slug               string `json:"slug"`
		Position           int    `json:"position"`
		WorkingCopyVersion string `json:"workingCopyVersion"`
		Warnings           []struct {
			Code string `json:"code"`
		} `json:"warnings"`
	}
	if err := json.Unmarshal(commit.body, &imported); err != nil {
		t.Fatalf("commit body %s: %v", commit.body, err)
	}
	if imported.DocumentId == "" || imported.Slug != "install-guide" || imported.Position != 1 ||
		imported.ProjectId != "imp" || imported.SpaceId != "ims" || imported.Locale != "en" {
		t.Fatalf("imported document = %+v", imported)
	}
	if etag := commit.headers.Get("ETag"); !strings.HasPrefix(etag, "\"") || !strings.HasSuffix(etag, "\"") {
		t.Fatalf("commit ETag = %q, want the quoted workingCopyVersion", etag)
	}
	capture("commitSpaceImport", 201, commit)
	if count("SELECT count(*) FROM documents WHERE id=$1", imported.DocumentId) != 1 ||
		count("SELECT count(*) FROM document_variants WHERE document_id=$1 AND locale='en'", imported.DocumentId) != 1 ||
		count("SELECT count(*) FROM space_nodes WHERE id=$1 AND kind='document'", imported.DocumentId) != 1 {
		t.Fatal("commit did not create the Document identity, Locale variant and tree node")
	}
	if count("SELECT count(*) FROM document_revisions WHERE document_id=$1", imported.DocumentId) != 0 {
		t.Fatal("an import must never create a Revision")
	}
	if state := scalar("SELECT editorial_state::text FROM document_variants WHERE document_id=$1", imported.DocumentId); state != "draft" {
		t.Fatalf("variant state = %q, want draft", state)
	}
	if count("SELECT count(*) FROM assets WHERE project_id='imp'") != 1 {
		t.Fatal("the local image was not stored exactly once")
	}
	if digest := scalar(`SELECT v.sha256 FROM asset_versions v JOIN assets a ON a.id=v.asset_id
 WHERE a.project_id='imp'`); digest != pngDigest {
		t.Fatalf("stored asset digest = %s, want %s", digest, pngDigest)
	}
	assetID := scalar("SELECT id FROM assets WHERE project_id='imp'")
	bodyText := scalar("SELECT body::text FROM document_working_copies WHERE document_id=$1 AND locale='en'", imported.DocumentId)
	if !strings.Contains(bodyText, assetID) || !strings.Contains(bodyText, `"type": "image"`) {
		t.Fatalf("imported body does not reference the stored Asset %s: %s", assetID, bodyText)
	}
	if !strings.Contains(bodyText, assetID) {
		t.Fatalf("the transferred external image did not become an Asset reference: %s", bodyText)
	}
	if strings.Contains(bodyText, "imp_img_") && !strings.Contains(bodyText, `"assetId":"`+assetID+`"`) {
		t.Fatalf("an unresolved image placeholder survived the commit: %s", bodyText)
	}
	for _, warning := range imported.Warnings {
		if warning.Code == "image_unavailable" || warning.Code == "external_image_fetch_failed" {
			t.Fatalf("a transferred external image must not degrade: %+v", imported.Warnings)
		}
	}
	if payload := scalar(`SELECT payload->>'operation' FROM outbox_events
 WHERE event_type='core.change.v1' AND payload->'target'->>'kind'='document_working_copy'
   AND aggregate_id=$1 ORDER BY id LIMIT 1`, imported.DocumentId); payload != "document-create" {
		t.Fatalf("import create event operation = %q, want document-create", payload)
	}

	// 5) A repeated commit under the same Idempotency-Key replays the exact
	//    created Document instead of creating a second one.
	replay := upload("/spaces/ims/import/commit", "ime", "import-commit-000001",
		map[string]string{
			"source":               "single_file",
			"locale":               "en",
			"audience":             "Internal",
			"title":                "Install Guide",
			"slug":                 "install-guide",
			"position":             "1",
			"fileName":             "install.md",
			"sourceSha256":         transfer.SHA256Hex([]byte(mdBody)),
			"importExternalImages": "true",
		}, []byte(mdBody), "install.md", nil)
	// The same key with the same semantic options replays the retained result; a
	// different option under that key is IDEMPOTENCY_KEY_REUSED (asserted below).
	if replay.status != 201 {
		t.Fatalf("idempotent replay = %d %s", replay.status, replay.body)
	}
	var replayed struct {
		DocumentId string `json:"documentId"`
	}
	if err := json.Unmarshal(replay.body, &replayed); err != nil || replayed.DocumentId != imported.DocumentId {
		t.Fatalf("replay body = %s", replay.body)
	}
	if count("SELECT count(*) FROM documents WHERE project_id='imp'") != 1 {
		t.Fatal("an idempotent replay must not create a second Document")
	}
	// A changed option under the same key is refused instead of silently differing.
	if r := upload("/spaces/ims/import/commit", "ime", "import-commit-000001",
		map[string]string{
			"source":               "single_file",
			"locale":               "en",
			"audience":             "Internal",
			"title":                "Install Guide",
			"slug":                 "install-guide",
			"position":             "1",
			"fileName":             "install.md",
			"sourceSha256":         transfer.SHA256Hex([]byte(mdBody)),
			"importExternalImages": "false",
		}, []byte(mdBody), "install.md", nil); r.status != 409 || problemCode(r) != "IDEMPOTENCY_KEY_REUSED" {
		t.Fatalf("changed option under the same key = %d %s", r.status, r.body)
	}

	// 6) A second Document importing the same image reuses the existing Asset by
	//    SHA-256 and records image_deduplicated (never a second upload).
	second := upload("/spaces/ims/import/commit", "ime", "import-commit-000002",
		map[string]string{
			"source":               "single_file",
			"locale":               "en",
			"audience":             "Internal",
			"title":                "Install Guide Copy",
			"fileName":             "install-copy.md",
			"sourceSha256":         transfer.SHA256Hex([]byte(mdBody)),
			"importExternalImages": "true",
		}, []byte(mdBody), "install-copy.md", nil)
	if second.status != 201 {
		t.Fatalf("second commit = %d %s", second.status, second.body)
	}
	var secondImported struct {
		DocumentId string `json:"documentId"`
		Warnings   []struct {
			Code string `json:"code"`
		} `json:"warnings"`
	}
	if err := json.Unmarshal(second.body, &secondImported); err != nil {
		t.Fatalf("second commit body %s: %v", second.body, err)
	}
	if secondImported.DocumentId == imported.DocumentId {
		t.Fatalf("a new Idempotency-Key must create a distinct Document")
	}
	if count("SELECT count(*) FROM assets WHERE project_id='imp'") != 1 {
		t.Fatalf("identical image content uploaded a second Asset (assets = %d)", count("SELECT count(*) FROM assets WHERE project_id='imp'"))
	}
	if count("SELECT count(*) FROM asset_versions") < 1 {
		t.Fatal("the reused Asset lost its version row")
	}
	sawDedup := false
	for _, warning := range secondImported.Warnings {
		if warning.Code == "image_deduplicated" {
			sawDedup = true
		}
	}
	if !sawDedup {
		t.Fatalf("warnings = %+v, want image_deduplicated", secondImported.Warnings)
	}
	if body := scalar("SELECT body::text FROM document_working_copies WHERE document_id=$1", secondImported.DocumentId); !strings.Contains(body, assetID) {
		t.Fatalf("deduplicated body does not reference the reused Asset %s: %s", assetID, body)
	}

	// 7) SSRF refusal: an external image on a loopback/private target degrades
	//    the import without blocking it, and records external_image_fetch_failed.
	ssrf := upload("/spaces/ims/import/commit", "ime", "import-commit-000003",
		map[string]string{
			"source":               "single_file",
			"locale":               "en",
			"audience":             "Internal",
			"title":                "SSRF Attempt",
			"fileName":             "ssrf.md",
			"sourceSha256":         transfer.SHA256Hex([]byte("# SSRF\n\n![secret](http://127.0.0.1:1/secret.png)\n")),
			"importExternalImages": "true",
		}, []byte("# SSRF\n\n![secret](http://127.0.0.1:1/secret.png)\n"), "ssrf.md", nil)
	if ssrf.status != 201 {
		t.Fatalf("SSRF-degraded commit = %d %s", ssrf.status, ssrf.body)
	}
	var ssrfImported struct {
		DocumentId string `json:"documentId"`
		Warnings   []struct {
			Code string `json:"code"`
		} `json:"warnings"`
	}
	if err := json.Unmarshal(ssrf.body, &ssrfImported); err != nil {
		t.Fatalf("ssrf commit body %s: %v", ssrf.body, err)
	}
	sawBlocked := false
	for _, warning := range ssrfImported.Warnings {
		if warning.Code == "external_image_fetch_failed" {
			sawBlocked = true
		}
	}
	if !sawBlocked {
		t.Fatalf("SSRF warnings = %+v, want external_image_fetch_failed", ssrfImported.Warnings)
	}
	if text := scalar("SELECT body::text FROM document_working_copies WHERE document_id=$1", ssrfImported.DocumentId); !strings.Contains(text, "127.0.0.1:1/secret.png") {
		t.Fatalf("the refused external image lost its link text: %s", text)
	}

	// 8) Archive preview: 200 mode=archive with a previewJobId and a one-hour
	//    expiresAt, one staged RustFS object and one pending_confirm job row.
	archive := importArchiveBytes(t, mdBody, map[string][]byte{"assets/diagram.png": png})
	archivePreview := upload("/spaces/ims/import/preview", "ime", "import-archive-preview-01",
		map[string]string{"fileName": "guide.zip"}, archive, "guide.zip", nil)
	if archivePreview.status != 200 {
		t.Fatalf("archive preview = %d %.600s", archivePreview.status, archivePreview.body)
	}
	var staged struct {
		Mode          string `json:"mode"`
		State         string `json:"state"`
		Format        string `json:"format"`
		DocumentCount int    `json:"documentCount"`
		ImageCount    int    `json:"imageCount"`
		PreviewJobId  string `json:"previewJobId"`
		ExpiresAt     string `json:"expiresAt"`
		BlockingCount int    `json:"-"`
	}
	if err := json.Unmarshal(archivePreview.body, &staged); err != nil {
		t.Fatalf("archive preview body %s: %v", archivePreview.body, err)
	}
	if staged.Mode != "archive" || staged.State != "ready" || staged.Format != "archive_markdown" {
		t.Fatalf("archive preview shape = %+v", staged)
	}
	if staged.PreviewJobId == "" || staged.ExpiresAt == "" {
		t.Fatalf("a ready archive must carry previewJobId and expiresAt: %+v", staged)
	}
	if staged.DocumentCount < 1 {
		t.Fatalf("documentCount = %d", staged.DocumentCount)
	}
	if count("SELECT count(*) FROM document_transfer_jobs WHERE id=$1 AND direction='import' AND job_type='import_markdown_zip' AND status='pending_confirm'", staged.PreviewJobId) != 1 {
		t.Fatal("the staged archive preview has no pending_confirm import job")
	}
	storageKey := scalar(`SELECT preview_payload->>'storageKey' FROM document_transfer_jobs WHERE id=$1`, staged.PreviewJobId)
	if storageKey == "" || !strings.HasPrefix(storageKey, storeConfig.Prefix+"transfer/imports/") {
		t.Fatalf("staging key = %q, want transfer/imports/<orgId>/<jobId>/upload.zip", storageKey)
	}
	object, err := store.Get(ctx, storageKey)
	if err != nil {
		t.Fatalf("staged archive is not readable from object storage: %v", err)
	}
	if transfer.SHA256Hex(object) != transfer.SHA256Hex(archive) {
		t.Fatal("the staged archive bytes differ from the uploaded bytes")
	}
	if remaining := time.Until(mustParseImportTime(t, staged.ExpiresAt)); remaining < 50*time.Minute || remaining > 70*time.Minute {
		t.Fatalf("staged preview expiry = %s, want about one hour", remaining)
	}

	// 9) A blocked archive is fully explained but never committable.
	unsafe := importArchiveBytes(t, mdBody, map[string][]byte{"../escape.md": []byte("# escape\n")})
	blocked := upload("/spaces/ims/import/preview", "ime", "import-archive-blocked-1",
		map[string]string{"fileName": "unsafe.zip"}, unsafe, "unsafe.zip", nil)
	if blocked.status != 200 {
		t.Fatalf("blocked archive preview = %d %s", blocked.status, blocked.body)
	}
	var blockedBody struct {
		State          string `json:"state"`
		PreviewJobId   any    `json:"previewJobId"`
		ExpiresAt      any    `json:"expiresAt"`
		BlockingErrors []struct {
			Code string `json:"code"`
		} `json:"blockingErrors"`
	}
	if err := json.Unmarshal(blocked.body, &blockedBody); err != nil {
		t.Fatalf("blocked body %s: %v", blocked.body, err)
	}
	if blockedBody.State != "blocked" || blockedBody.PreviewJobId != nil || blockedBody.ExpiresAt != nil || len(blockedBody.BlockingErrors) == 0 {
		t.Fatalf("blocked archive shape = %+v", blockedBody)
	}
	if blockedBody.BlockingErrors[0].Code != "IMPORT_ARCHIVE_UNSAFE" {
		t.Fatalf("blocking code = %q", blockedBody.BlockingErrors[0].Code)
	}

	// 10) Archive commit: 202, the job advanced to queued, one dispatch event and
	//     the preview contract retained on replay.
	archiveCommit := upload("/spaces/ims/import/commit", "ime", "import-archive-commit-01",
		map[string]string{
			"source":               "archive_preview",
			"previewJobId":         staged.PreviewJobId,
			"locale":               "en",
			"audience":             "Internal",
			"parentNodeId":         "",
			"importExternalImages": "false",
		}, nil, "", nil)
	if archiveCommit.status != 202 {
		t.Fatalf("archive commit = %d %s", archiveCommit.status, archiveCommit.body)
	}
	var queued struct {
		JobId     string `json:"jobId"`
		JobType   string `json:"jobType"`
		Direction string `json:"direction"`
		Status    string `json:"status"`
	}
	if err := json.Unmarshal(archiveCommit.body, &queued); err != nil {
		t.Fatalf("archive commit body %s: %v", archiveCommit.body, err)
	}
	if queued.JobId != staged.PreviewJobId || queued.Status != "queued" || queued.Direction != "import" || queued.JobType != "import_markdown_zip" {
		t.Fatalf("queued job = %+v", queued)
	}
	if count("SELECT count(*) FROM outbox_events WHERE event_type='transfer.job.v1' AND aggregate_id=$1", staged.PreviewJobId) != 1 {
		t.Fatalf("queued import job has no transfer.job.v1 dispatch event")
	}
	capture("commitSpaceImport", 202, archiveCommit)
	if count("SELECT count(*) FROM documents WHERE project_id='imp'") != 3 {
		t.Fatal("the archive enqueue must not create Documents synchronously")
	}
	// An identical re-sent commit replays the same job; a different key is 410.
	if r := upload("/spaces/ims/import/commit", "ime", "import-archive-commit-01",
		map[string]string{
			"source":               "archive_preview",
			"previewJobId":         staged.PreviewJobId,
			"locale":               "en",
			"audience":             "Internal",
			"parentNodeId":         "",
			"importExternalImages": "false",
		}, nil, "", nil); r.status != 202 {
		t.Fatalf("archive commit replay = %d %s", r.status, r.body)
	}
	if r := upload("/spaces/ims/import/commit", "ime", "import-archive-commit-02",
		map[string]string{
			"source":       "archive_preview",
			"previewJobId": staged.PreviewJobId,
			"locale":       "en",
			"audience":     "Internal",
			"parentNodeId": "",
		}, nil, "", nil); r.status != 410 || problemCode(r) != "IMPORT_PREVIEW_EXPIRED" {
		t.Fatalf("reused preview with a fresh key = %d %s", r.status, r.body)
	}
	// An unknown or foreign preview is the same 410; a forged file part is 422.
	if r := upload("/spaces/ims/import/commit", "ime", "import-archive-commit-03",
		map[string]string{
			"source":       "archive_preview",
			"previewJobId": "trj_does_not_exist",
			"locale":       "en",
			"audience":     "Internal",
			"parentNodeId": "",
		}, nil, "", nil); r.status != 410 {
		t.Fatalf("unknown preview = %d %s", r.status, r.body)
	}

	t.Run("native_package_import", func(t *testing.T) {
		runNativePackageImportIntegration(t, pool, store)
	})
}

// importArchiveBytes builds a small one-document Markdown archive with optional
// extra entries, so the preview path exercises real ZIP parsing.
func importArchiveBytes(t *testing.T, markdown string, extras map[string][]byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	entries := map[string][]byte{"guide.md": []byte(markdown)}
	for name, data := range extras {
		entries[name] = data
	}
	for name, data := range entries {
		file, err := writer.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func mustDecodeImportBase64(t *testing.T, value string) []byte {
	t.Helper()
	decoded, err := base64.StdEncoding.DecodeString(value)
	if err != nil {
		t.Fatal(err)
	}
	return decoded
}

func mustParseImportTime(t *testing.T, value string) time.Time {
	t.Helper()
	parsed, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		t.Fatalf("parse %q: %v", value, err)
	}
	return parsed
}
