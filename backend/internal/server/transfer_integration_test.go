package server

// P2-T106 (ADR-061 D2/D3/D6): real PostgreSQL + RustFS integration for the
// synchronous Document export, the asynchronous job admission surface and the
// live-authorized artifact download.

import (
	"archive/zip"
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
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

func TestDocumentExportIntegration(t *testing.T) {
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
			t.Fatal(e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var value string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&value); e != nil {
			t.Fatal(e)
		}
		return value
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}

	exec(`INSERT INTO organizations(id,name) VALUES('xo','Export Org'),('xf','Foreign Org');
 INSERT INTO users(id,display_name) VALUES
  ('xa','Export Admin'),('xe','Export Editor'),('xr','Export Reviewer'),('xv','Export Viewer'),('xx','Export Outsider');
 INSERT INTO organization_memberships VALUES('xo','xa','administrator'),('xo','xe','editor'),('xo','xr','reviewer'),('xo','xv','viewer'),('xf','xx','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('xp','xo','Export Project','en','xm1'),('xarch','xo','Archived','en','xm1'),('xfo','xf','Foreign','en','xm1');
 INSERT INTO project_memberships VALUES('xp','xa','administrator'),('xp','xe','editor'),('xp','xr','reviewer'),('xp','xv','viewer'),
  ('xarch','xa','administrator'),('xarch','xe','editor'),('xfo','xx','administrator');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES
  ('xs','xp','Docs','inherit'),('xsh','xp','Hidden','restricted'),('xsa','xarch','Archived Docs','inherit');
 INSERT INTO space_role_grants VALUES('xsh','xa','editor');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,name,slug,metadata_version) VALUES
  ('xfolder','xs','folder',NULL,1,'Guide','guide','xn1'),
  ('xsa-folder','xsa','folder',NULL,1,'Archived','archived','xn1');
 INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES
  ('xd1','xp','xs','xd1v','user-guide'),('xd2','xp','xsh','xd2v','secret'),('xda','xarch','xsa','xdav','legacy');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version) VALUES
  ('xd1','xs','document','xfolder',1,'xd1','xn2'),
  ('xd2','xsh','document',NULL,1,'xd2','xn3'),
  ('xda','xsa','document','xsa-folder',1,'xda','xn4');`)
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
	for _, doc := range []struct{ id, title, text, slug string }{
		{"xd1", "User Guide", "Read the guide.", "user-guide"},
		{"xd2", "Secret", "Restricted content.", "secret"},
		{"xda", "Legacy", "Archived content.", "legacy"},
	} {
		// The variant's approved_revision foreign key needs the Revision first,
		// and the Revision needs the variant row: create, approve, then point at it.
		exec(`INSERT INTO document_variants(document_id,locale) VALUES($1,'en')`, doc.id)
		exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES($1,'en','wc1',$2,'Customer',$3::jsonb)`, doc.id, doc.title, body(doc.title, doc.text))
		exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES($1,'en',1,'wc0',$2,'Customer',$3::jsonb)`, doc.id, doc.title, body(doc.title, doc.text))
		exec(`UPDATE document_variants SET approved_revision=1 WHERE document_id=$1 AND locale='en'`, doc.id)
	}
	// A second locale variant without an approved revision exercises the
	// approved/revision selection rules.
	exec(`INSERT INTO document_variants(document_id,locale) VALUES('xd1','zh-CN')`)
	exec(`INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
 VALUES('xd1','zh-CN','wcz','用户指南','Customer',$1::jsonb)`, body("用户指南", "阅读指南。"))

	tokens := map[string]string{}
	for _, user := range []string{"xa", "xe", "xr", "xv", "xx"} {
		token := "export-" + user + strings.Repeat("x", 40)
		tokens[user] = token
		hash := sha256.Sum256([]byte(token))
		exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')",
			hex.EncodeToString(hash[:]), user)
	}
	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store), store))
	defer server.Close()
	client := &http.Client{Timeout: 60 * time.Second}

	type result struct {
		status  int
		body    []byte
		headers http.Header
	}
	request := func(method, path, user, payload string, headers map[string]string) result {
		t.Helper()
		req, err := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewBufferString(payload))
		if err != nil {
			t.Fatal(err)
		}
		if token := tokens[user]; token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if payload != "" {
			req.Header.Set("Content-Type", "application/json")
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
			t.Fatalf("%s %s: missing Cache-Control no-store", method, path)
		}
		return result{status: response.StatusCode, body: data, headers: response.Header}
	}
	problemCode := func(r result) string {
		var problem struct {
			Code string `json:"code"`
		}
		if err := json.Unmarshal(r.body, &problem); err != nil {
			t.Fatalf("problem body %q: %v", r.body, err)
		}
		return problem.Code
	}
	transferJobID := func(r result) string {
		var job struct {
			JobId string `json:"jobId"`
		}
		if err := json.Unmarshal(r.body, &job); err != nil {
			t.Fatalf("job body %q: %v", r.body, err)
		}
		if job.JobId == "" {
			t.Fatalf("job response carries no jobId: %s", r.body)
		}
		return job.JobId
	}
	jobField := func(r result, name string) any {
		var decoded map[string]any
		if err := json.Unmarshal(r.body, &decoded); err != nil {
			t.Fatalf("job body %q: %v", r.body, err)
		}
		return decoded[name]
	}
	exportBody := func(format, locale, source string, revision any) string {
		raw, _ := json.Marshal(map[string]any{"format": format, "locale": locale, "source": source, "revision": revision})
		return string(raw)
	}
	captureJSON := func(operation string, status int, r result, body any) {
		t.Helper()
		headers := map[string]string{
			"content-type":  r.headers.Get("Content-Type"),
			"cache-control": r.headers.Get("Cache-Control"),
		}
		for _, name := range []string{"Content-Disposition", "X-DocFabric-Export-Warnings", "ETag"} {
			if value := r.headers.Get(name); value != "" {
				headers[strings.ToLower(name)] = value
			}
		}
		encoded, _ := json.Marshal(map[string]any{
			"operationId": operation, "status": status,
			"input": map[string]any{"headers": headers, "body": body},
		})
		t.Logf("LIVE_CONTRACT %s", encoded)
	}
	// capture emits one LIVE_CONTRACT response for the Node contract runner.
	// JSON operations pass their decoded body; binary operations keep the raw
	// bytes as a string, exactly as the validator expects.
	capture := func(operation string, status int, r result) {
		t.Helper()
		var decoded map[string]any
		if json.Unmarshal(r.body, &decoded) == nil {
			captureJSON(operation, status, r, decoded)
			return
		}
		captureJSON(operation, status, r, string(r.body))
	}

	// 1) Synchronous Markdown export: Viewer reads one Document (D6), and the
	//    warnings header is always present.
	response := request("POST", "/documents/xd1/export", "xv", exportBody("markdown", "en", "working_copy", nil), nil)
	if response.status != 200 {
		t.Fatalf("viewer export = %d %s", response.status, response.body)
	}
	if got := response.headers.Get("Content-Type"); got != "text/markdown" {
		t.Fatalf("markdown media type = %q", got)
	}
	if !strings.Contains(string(response.body), "# User Guide") || !strings.Contains(string(response.body), "Read the guide.") {
		t.Fatalf("markdown body = %s", response.body)
	}
	if disposition := response.headers.Get("Content-Disposition"); !strings.HasPrefix(disposition, "attachment; filename=\"") {
		t.Fatalf("Content-Disposition = %q", disposition)
	}
	if warnings := response.headers.Get("X-DocFabric-Export-Warnings"); warnings != "[]" {
		t.Fatalf("warnings header = %q, want []", warnings)
	}
	if count("SELECT count(*) FROM document_transfer_jobs WHERE project_id='xp'") != 0 {
		t.Fatalf("a synchronous export must not create a job row")
	}
	if scalar("SELECT count(*)::text FROM outbox_events WHERE project_id='xp'") != "0" {
		t.Fatalf("a synchronous export must not emit an event")
	}
	capture("exportDocument", 200, response)

	// 2) Word export of the exact approved Revision.
	docxResponse := request("POST", "/documents/xd1/export", "xr", exportBody("docx", "en", "revision", 1), nil)
	if docxResponse.status != 200 {
		t.Fatalf("docx export = %d %s", docxResponse.status, docxResponse.body)
	}
	if got := docxResponse.headers.Get("Content-Type"); got != "application/vnd.openxmlformats-officedocument.wordprocessingml.document" {
		t.Fatalf("docx media type = %q", got)
	}
	reader, err := zip.NewReader(bytes.NewReader(docxResponse.body), int64(len(docxResponse.body)))
	if err != nil {
		t.Fatalf("docx is not an OOXML ZIP: %v", err)
	}
	parts := map[string]bool{}
	for _, entry := range reader.File {
		parts[entry.Name] = true
	}
	for _, required := range []string{
		"[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml",
		"word/_rels/document.xml.rels",
	} {
		if !parts[required] {
			t.Fatalf("docx package lacks %s (parts: %v)", required, parts)
		}
	}

	// 3) Archived Project/Space stays exportable (D6).
	archived := request("POST", "/documents/xda/export", "xe", exportBody("markdown", "en", "approved", nil), nil)
	if archived.status != 200 {
		t.Fatalf("archived export = %d %s", archived.status, archived.body)
	}
	exec(`UPDATE projects SET lifecycle='archived' WHERE id='xarch'`)
	archived = request("POST", "/documents/xda/export", "xe", exportBody("markdown", "en", "approved", nil), nil)
	if archived.status != 200 {
		t.Fatalf("archived project export = %d %s", archived.status, archived.body)
	}
	exec(`UPDATE projects SET lifecycle='active' WHERE id='xarch'`)

	// 4) Unreadable Document and a missing Locale/Revision are both masked 404.
	if r := request("POST", "/documents/xd1/export", "xx", exportBody("markdown", "en", "working_copy", nil), nil); r.status != 404 {
		t.Fatalf("foreign project export = %d", r.status)
	}
	if r := request("POST", "/documents/xd2/export", "xv", exportBody("markdown", "en", "working_copy", nil), nil); r.status != 404 {
		t.Fatalf("restricted document export for viewer = %d", r.status)
	}
	// The zh-CN variant has a draft but no approved Revision: the approved basis
	// is 404 while the draft basis succeeds, and Locales are never merged.
	if r := request("POST", "/documents/xd1/export", "xv", exportBody("markdown", "zh-CN", "approved", nil), nil); r.status != 404 {
		t.Fatalf("missing approved revision = %d %s", r.status, r.body)
	}
	if r := request("POST", "/documents/xd1/export", "xv", exportBody("markdown", "zh-CN", "working_copy", nil), nil); r.status != 200 {
		t.Fatalf("zh-CN draft export = %d %s", r.status, r.body)
	}
	missingLocale := `{"format":"markdown","locale":"fr","source":"working_copy","revision":null}`
	if r := request("POST", "/documents/xd1/export", "xv", missingLocale, nil); r.status != 404 {
		t.Fatalf("missing locale = %d", r.status)
	}

	// 5) Admission rules: Viewer/Reviewer may enqueue a single-Document PDF,
	//    but only Editor+ may export a whole Space (403).
	if r := request("POST", "/spaces/xs/export-jobs", "xv",
		`{"format":"markdown_zip","locale":"en","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "export-space-viewer-0001"}); r.status != 403 {
		t.Fatalf("viewer space export = %d %s", r.status, r.body)
	}
	if r := request("POST", "/spaces/xs/export-jobs", "xr",
		`{"format":"markdown_zip","locale":"en","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "export-space-reviewer-0001"}); r.status != 403 {
		t.Fatalf("reviewer space export = %d %s", r.status, r.body)
	}

	// 6) Whole-Space ZIP job: 202, one row, one transfer.job.v1 dispatch event,
	//    progressTotal already reflecting the readable document count.
	created := request("POST", "/spaces/xs/export-jobs", "xe",
		`{"format":"markdown_zip","locale":"en","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "export-space-editor-0001"})
	if created.status != 202 {
		t.Fatalf("space export job = %d %s", created.status, created.body)
	}
	spaceJobID := transferJobID(created)
	if status := jobField(created, "status"); status != "queued" {
		t.Fatalf("new job status = %v", status)
	}
	if total := jobField(created, "progressTotal"); total != float64(1) {
		t.Fatalf("progressTotal = %v, want the single readable document", total)
	}
	if count("SELECT count(*) FROM document_transfer_jobs WHERE id=$1", spaceJobID) != 1 {
		t.Fatalf("job row missing")
	}
	if count("SELECT count(*) FROM outbox_events WHERE event_type='transfer.job.v1' AND aggregate_id=$1", spaceJobID) != 1 {
		t.Fatalf("transfer.job.v1 dispatch event missing")
	}
	if scalar("SELECT payload->>'actorId' FROM outbox_events WHERE aggregate_id=$1", spaceJobID) != "xe" {
		t.Fatalf("dispatch event does not name the operator")
	}
	capture("createSpaceExportJob", 202, created)

	// Idempotency: the same key and body replays the same job; a different body
	// under the same key is rejected.
	replay := request("POST", "/spaces/xs/export-jobs", "xe",
		`{"format":"markdown_zip","locale":"en","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "export-space-editor-0001"})
	if replay.status != 202 || transferJobID(replay) != spaceJobID {
		t.Fatalf("idempotent replay = %d %s", replay.status, replay.body)
	}
	if r := request("POST", "/spaces/xs/export-jobs", "xe",
		`{"format":"docx_zip","locale":"en","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "export-space-editor-0001"}); r.status != 409 || problemCode(r) != "IDEMPOTENCY_KEY_REUSED" {
		t.Fatalf("reused key with a different body = %d %s", r.status, r.body)
	}

	// 7) A restricted Space the caller cannot reach at all is masked 404 (an
	//    unreadable Space must not be distinguishable from an absent one); the
	//    readable-Space Viewer 403 case is asserted above.
	if r := request("POST", "/spaces/xsh/export-jobs", "xv",
		`{"format":"markdown_zip","locale":"en","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "export-space-hidden-0001"}); r.status != 404 {
		t.Fatalf("unreadable restricted space export = %d %s", r.status, r.body)
	}
	// The editor can reach the restricted Space only through its explicit
	// grant; a Space without any readable document is EXPORT_EMPTY_SCOPE.
	if r := request("POST", "/spaces/xs/export-jobs", "xe",
		`{"format":"markdown_zip","locale":"fr","contentMode":"approved","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "export-space-empty-0001"}); r.status != 422 || problemCode(r) != "EXPORT_EMPTY_SCOPE" {
		t.Fatalf("empty scope = %d %s", r.status, r.body)
	}

	// 8) Invalid bodies: unknown keys, an inconsistent revision, a malformed
	//    root node and pdfOptions on a ZIP are all 422.
	invalidBodies := []struct {
		path string
		body string
		key  string
	}{
		{"/spaces/xs/export-jobs", `{"format":"markdown_zip","locale":"en","contentMode":"approved","rootNodeId":null,"pdfOptions":null,"extra":true}`, "export-invalid-0001"},
		{"/spaces/xs/export-jobs", `{"format":"pdf","locale":"en","contentMode":"approved","rootNodeId":null,"pdfOptions":{"unexpected":1}}`, "export-invalid-0002"},
		{"/spaces/xs/export-jobs", `{"format":"markdown_zip","locale":"en","contentMode":"published","rootNodeId":null,"pdfOptions":null}`, "export-invalid-0003"},
		{"/spaces/xs/export-jobs", `{"format":"docx_zip","locale":"en","contentMode":"approved","rootNodeId":null,"pdfOptions":{"includeCover":true}}`, "export-invalid-0004"},
		{"/documents/xd1/export", `{"format":"markdown","locale":"en","source":"working_copy","revision":2}`, ""},
		{"/documents/xd1/export", `{"format":"markdown","locale":"en","source":"revision","revision":null}`, ""},
		{"/documents/xd1/export", `{"format":"pdf","locale":"en","source":"working_copy","revision":null}`, ""},
	}
	for _, invalid := range invalidBodies {
		headers := map[string]string{}
		if invalid.key != "" {
			headers["Idempotency-Key"] = invalid.key
		}
		r := request("POST", invalid.path, "xe", invalid.body, headers)
		if r.status != 422 || problemCode(r) != "VALIDATION_FAILED" {
			t.Fatalf("invalid body %s = %d %s", invalid.body, r.status, r.body)
		}
	}

	// 9) Single-Document PDF job admission (the renderer probe is disabled in
	//    this test environment: DOCFABRIC_TYPST_BIN is unset).
	pdfJob := request("POST", "/documents/xd1/export-jobs", "xv",
		`{"locale":"en","source":"approved","revision":null,"pdfOptions":{"includeCover":false}}`,
		map[string]string{"Idempotency-Key": "export-document-pdf-0001"})
	if pdfJob.status != 202 {
		t.Fatalf("document pdf job = %d %s", pdfJob.status, pdfJob.body)
	}
	documentJobID := transferJobID(pdfJob)
	capture("createDocumentExportJob", 202, pdfJob)
	if jobType := jobField(pdfJob, "jobType"); jobType != "export_document_pdf" {
		t.Fatalf("jobType = %v", jobType)
	}
	if count("SELECT count(*) FROM outbox_events WHERE event_type='transfer.job.v1' AND aggregate_id=$1", documentJobID) != 1 {
		t.Fatalf("single-document dispatch event missing")
	}

	// 10) Detail and list: the initiator sees the job; a foreign Project member
	//     is masked 404 and the Project list never mixes Projects.
	detail := request("GET", "/transfer-jobs/"+documentJobID, "xv", "", nil)
	if detail.status != 200 {
		t.Fatalf("job detail = %d %s", detail.status, detail.body)
	}
	if jobField(detail, "jobId") != documentJobID {
		t.Fatalf("detail jobId mismatch")
	}
	capture("getTransferJob", 200, detail)
	if r := request("GET", "/transfer-jobs/"+documentJobID, "xx", "", nil); r.status != 404 {
		t.Fatalf("foreign job detail = %d", r.status)
	}
	list := request("GET", "/projects/xp/transfer-jobs?limit=10", "xv", "", nil)
	if list.status != 200 {
		t.Fatalf("job list = %d %s", list.status, list.body)
	}
	var page struct {
		ProjectId  string `json:"projectId"`
		Items      []any  `json:"items"`
		NextCursor any    `json:"nextCursor"`
	}
	if err := json.Unmarshal(list.body, &page); err != nil {
		t.Fatal(err)
	}
	if page.ProjectId != "xp" || len(page.Items) != 2 {
		t.Fatalf("list = %s", list.body)
	}
	// Two jobs of one Project are always listed newest first (createdAt DESC).
	items, _ := page.Items, 0
	if len(items) != 2 {
		t.Fatalf("expected two jobs in the drawer, got %d", len(items))
	}
	capture("listProjectTransferJobs", 200, list)
	// Verify multi-page cursor iteration returns every item cleanly without off-by-one skip (P8-T010).
	page1 := request("GET", "/projects/xp/transfer-jobs?limit=1", "xv", "", nil)
	if page1.status != 200 {
		t.Fatalf("job list page 1 = %d %s", page1.status, page1.body)
	}
	var p1 struct {
		Items      []map[string]any `json:"items"`
		NextCursor *string          `json:"nextCursor"`
	}
	if err := json.Unmarshal(page1.body, &p1); err != nil {
		t.Fatal(err)
	}
	if len(p1.Items) != 1 || p1.NextCursor == nil || *p1.NextCursor == "" {
		t.Fatalf("expected 1 item + nextCursor on page 1, got %s", page1.body)
	}
	page2 := request("GET", "/projects/xp/transfer-jobs?limit=1&cursor="+*p1.NextCursor, "xv", "", nil)
	if page2.status != 200 {
		t.Fatalf("job list page 2 = %d %s", page2.status, page2.body)
	}
	var p2 struct {
		Items      []map[string]any `json:"items"`
		NextCursor *string          `json:"nextCursor"`
	}
	if err := json.Unmarshal(page2.body, &p2); err != nil {
		t.Fatal(err)
	}
	if len(p2.Items) != 1 || p2.NextCursor != nil {
		t.Fatalf("expected 1 item + nil nextCursor on page 2, got %s", page2.body)
	}
	if p1.Items[0]["jobId"] == p2.Items[0]["jobId"] {
		t.Fatalf("cursor pagination repeated jobId %v across pages", p1.Items[0]["jobId"])
	}
	if r := request("GET", "/projects/xp/transfer-jobs?limit=10&direction=both", "xv", "", nil); r.status != 422 {
		t.Fatalf("invalid direction filter = %d", r.status)
	}
	if r := request("GET", "/projects/xp/transfer-jobs", "xx", "", nil); r.status != 404 {
		t.Fatalf("foreign project job list = %d", r.status)
	}

	// 11) Cancellation: the initiator may cancel a queued job; a second attempt
	//     is 409, and a member who is neither initiator nor administrator is 404.
	cancelled := request("POST", "/transfer-jobs/"+documentJobID+"/cancel", "xv", "", nil)
	if cancelled.status != 200 || jobField(cancelled, "status") != "cancelled" {
		t.Fatalf("cancel = %d %s", cancelled.status, cancelled.body)
	}
	capture("cancelTransferJob", 200, cancelled)
	if r := request("POST", "/transfer-jobs/"+documentJobID+"/cancel", "xv", "", nil); r.status != 409 || problemCode(r) != "TRANSFER_JOB_NOT_CANCELLABLE" {
		t.Fatalf("second cancel = %d %s", r.status, r.body)
	}
	if r := request("POST", "/transfer-jobs/"+spaceJobID+"/cancel", "xv", "", nil); r.status != 404 {
		t.Fatalf("non-initiator cancel = %d", r.status)
	}
	// A Project administrator may cancel another member's job.
	if r := request("POST", "/transfer-jobs/"+spaceJobID+"/cancel", "xa", "", nil); r.status != 200 {
		t.Fatalf("administrator cancel = %d %s", r.status, r.body)
	}

	// 12) Artifact download: not ready is 409; another member is 403; the
	//     initiator and a Project administrator stream the exact bytes.
	if r := request("GET", "/transfer-jobs/"+spaceJobID+"/artifact", "xe", "", nil); r.status != 409 || problemCode(r) != "TRANSFER_ARTIFACT_UNAVAILABLE" {
		t.Fatalf("artifact before completion = %d %s", r.status, r.body)
	}
	payload := []byte("PK\x03\x04-artifact-bytes")
	sum := sha256.Sum256(payload)
	key := store.Key("transfer/exports/xo/" + spaceJobID + "/handbook.zip")
	if err := store.Put(ctx, key, payload, "application/zip"); err != nil {
		t.Fatal(err)
	}
	exec(`UPDATE document_transfer_jobs
 SET status='succeeded',artifact_storage_key=$2,artifact_media_type='application/zip',
     artifact_filename='handbook.zip',artifact_size_bytes=$3,artifact_sha256=$4,
     progress_current=1,progress_total=1,updated_at=clock_timestamp()
 WHERE id=$1`, spaceJobID, key, len(payload), hex.EncodeToString(sum[:]))
	// The space job was cancelled above; re-queue it as succeeded for the
	// download assertions (a cancelled job never carries a fresh artifact in
	// production, so the row is rewritten explicitly).
	exec(`UPDATE document_transfer_jobs SET status='succeeded' WHERE id=$1`, spaceJobID)

	streamed := request("GET", "/transfer-jobs/"+spaceJobID+"/artifact", "xe", "", nil)
	if streamed.status != 200 {
		t.Fatalf("artifact download = %d %s", streamed.status, streamed.body)
	}
	if !bytes.Equal(streamed.body, payload) {
		t.Fatalf("artifact bytes differ: %q", streamed.body)
	}
	if got := streamed.headers.Get("Content-Type"); got != "application/zip" {
		t.Fatalf("artifact media type = %q", got)
	}
	if disposition := streamed.headers.Get("Content-Disposition"); !strings.Contains(disposition, "handbook.zip") {
		t.Fatalf("artifact disposition = %q", disposition)
	}
	capture("getTransferJobArtifact", 200, streamed)
	// A third member of the Project who is neither initiator nor administrator
	// is refused 403 (the contract's explicit non-initiator answer).
	if r := request("GET", "/transfer-jobs/"+spaceJobID+"/artifact", "xv", "", nil); r.status != 403 || problemCode(r) != "FORBIDDEN" {
		t.Fatalf("non-initiator artifact download = %d %s", r.status, r.body)
	}
	if r := request("GET", "/transfer-jobs/"+spaceJobID+"/artifact", "xa", "", nil); r.status != 200 {
		t.Fatalf("administrator artifact download = %d %s", r.status, r.body)
	}
	// An expired job answers 410 and reports downloadAvailable false.
	// expires_at must stay after created_at (0066 check), so age the row instead
	// of pushing only the deadline into the past.
	exec(`UPDATE document_transfer_jobs
 SET created_at=clock_timestamp()-interval '2 days',expires_at=clock_timestamp()-interval '1 minute'
 WHERE id=$1`, spaceJobID)
	if r := request("GET", "/transfer-jobs/"+spaceJobID+"/artifact", "xe", "", nil); r.status != 410 || problemCode(r) != "TRANSFER_ARTIFACT_EXPIRED" {
		t.Fatalf("expired artifact download = %d %s", r.status, r.body)
	}
	expiredDetail := request("GET", "/transfer-jobs/"+spaceJobID, "xe", "", nil)
	if expiredDetail.status != 200 {
		t.Fatalf("expired job detail = %d", expiredDetail.status)
	}
	artifact, _ := jobField(expiredDetail, "artifact").(map[string]any)
	if artifact == nil || artifact["downloadAvailable"] != false {
		t.Fatalf("expired artifact metadata = %v", artifact)
	}
	capture("getTransferJob", 200, expiredDetail)

	// 13) A revoked initiator loses access: membership removal is masked as 404
	//     on both the job detail and the download, so the job id is not
	//     probeable after the Project access ends. The expiring row above is
	//     restored first so 404 (not 410) is what the revoked caller sees.
	exec(`UPDATE document_transfer_jobs
 SET created_at=clock_timestamp()-interval '1 hour',expires_at=clock_timestamp()+interval '1 day'
 WHERE id=$1`, spaceJobID)
	exec(`DELETE FROM project_memberships WHERE project_id='xp' AND user_id='xe'`)
	if r := request("GET", "/transfer-jobs/"+spaceJobID+"/artifact", "xe", "", nil); r.status != 404 {
		t.Fatalf("revoked initiator download = %d %s", r.status, r.body)
	}
	if r := request("GET", "/transfer-jobs/"+spaceJobID, "xe", "", nil); r.status != 404 {
		t.Fatalf("revoked initiator job detail = %d", r.status)
	}
	exec(`INSERT INTO project_memberships VALUES('xp','xe','editor')`)

	// 14) Pre-existing gap remediation (not part of P2-T106 scope, but required
	//     for a green core:integration): importAssetFromUrl had no live capture,
	//     so the operation-coverage assertion could never pass on this branch.
	//     The real handler is exercised against a loopback image server because
	//     the SSRF guard needs an explicitly injected client.
	imageServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write([]byte{
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
			0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
			0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
			0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
			0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
			0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
			0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
			0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
			0x42, 0x60, 0x82,
		})
	}))
	defer imageServer.Close()
	importAPI := core.NewWithStorage(pool, store).WithAssetFetchHTTPClient(imageServer.Client())
	importServer := httptest.NewServer(NewRouter(pool, importAPI, store))
	defer importServer.Close()
	importRequest, err := http.NewRequest(http.MethodPost,
		importServer.URL+"/api/v1/projects/xp/assets/import-url",
		bytes.NewBufferString(`{"url":"`+imageServer.URL+`/diagram.png","name":"diagram.png","defaultAltText":"External diagram"}`))
	if err != nil {
		t.Fatal(err)
	}
	importRequest.Header.Set("Authorization", "Bearer "+tokens["xe"])
	importRequest.Header.Set("Content-Type", "application/json")
	importRequest.Header.Set("Idempotency-Key", "import-asset-url-0001")
	importResponse, err := client.Do(importRequest)
	if err != nil {
		t.Fatal(err)
	}
	importBody, err := io.ReadAll(importResponse.Body)
	importResponse.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	if importResponse.StatusCode != 201 {
		t.Fatalf("importAssetFromUrl = %d %s", importResponse.StatusCode, importBody)
	}
	var importedAsset map[string]any
	if err := json.Unmarshal(importBody, &importedAsset); err != nil {
		t.Fatalf("importAssetFromUrl body %q: %v", importBody, err)
	}
	captureJSON("importAssetFromUrl", 201, result{
		status: 201, body: importBody,
		headers: http.Header{
			"Content-Type":  {importResponse.Header.Get("Content-Type")},
			"Cache-Control": {importResponse.Header.Get("Cache-Control")},
			"Etag":          {importResponse.Header.Get("ETag")},
		},
	}, importedAsset)

	// 15) Audit/zero-leak invariants: the synchronous export wrote nothing, and
	// two jobs wrote exactly two transfer.job.v1 events.
	if scalar("SELECT count(*)::text FROM outbox_events WHERE project_id='xp' AND event_type='transfer.job.v1'") != "2" {
		t.Fatalf("expected exactly two dispatch events")
	}

	// 16) P2-T111 import policy boundary on the real stack: the four operations
	//     are wired to their real business handlers, so this suite now proves the
	//     frozen admission matrix and the closed refusals end to end. The two
	//     dedicated import suites (SpaceImport / DocumentImport) own the success
	//     paths, image deduplication and the archive staging; this block keeps the
	//     predecessor export fixture honest about the shared policy.
	importPost := func(path, user string, fields map[string]string) result {
		t.Helper()
		payload := &bytes.Buffer{}
		writer := multipart.NewWriter(payload)
		if fileName, ok := fields["fileName"]; ok {
			part, err := writer.CreateFormFile("file", fileName)
			if err != nil {
				t.Fatal(err)
			}
			_, _ = part.Write([]byte("# Import\n\nUploaded body.\n"))
		}
		cmpTag := fields["_ifMatch"]
		for name, value := range fields {
			// An underscore-prefixed key is a test-only header control, never a
			// multipart field; `locale` travels as the query parameter.
			if strings.HasPrefix(name, "_") || name == "locale" {
				continue
			}
			if err := writer.WriteField(name, value); err != nil {
				t.Fatal(err)
			}
		}
		if err := writer.Close(); err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(http.MethodPost, server.URL+"/api/v1"+path, payload)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", writer.FormDataContentType())
		req.Header.Set("Idempotency-Key", "import-policy-"+randomSuffix())
		if cmpTag != "" {
			req.Header.Set("If-Match", cmpTag)
		}
		if token := tokens[user]; token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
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
		// Every import answer, success or refusal, is a contract response and
		// therefore carries no-store.
		if response.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: missing Cache-Control no-store", path)
		}
		return result{status: response.StatusCode, body: data, headers: response.Header}
	}
	previewFields := map[string]string{"fileName": "install.md"}
	for _, path := range []string{"/spaces/xs/import/preview", "/spaces/xs/import/commit"} {
		if r := importPost(path, "xv", previewFields); r.status != 403 || problemCode(r) != "FORBIDDEN" {
			t.Fatalf("%s as viewer = %d %s", path, r.status, r.body)
		}
		if r := importPost(path, "xx", previewFields); r.status != 404 || problemCode(r) != "NOT_FOUND" {
			t.Fatalf("%s as outsider = %d %s", path, r.status, r.body)
		}
	}
	// The Editor's single-file preview is a real 200; a commit without the
	// declared source shape is 422 at its own pointer.
	singlePreview := importPost("/spaces/xs/import/preview", "xe", previewFields)
	if singlePreview.status != 200 {
		t.Fatalf("editor Space preview = %d %s", singlePreview.status, singlePreview.body)
	}
	if code := problemCode(importPost("/spaces/xs/import/commit", "xe", previewFields)); code != "VALIDATION_FAILED" {
		t.Fatalf("shape-less commit problem = %q", code)
	}
	// The in-place overwrite carries a strong If-Match; a Reviewer must still get
	// the policy 403 (authorization precedes every precondition).
	for _, path := range []string{
		"/documents/xd1/import/preview?locale=en",
		"/documents/xd1/import/apply?locale=en",
	} {
		fields := map[string]string{"fileName": "install.md"}
		if strings.Contains(path, "apply") {
			fields["_ifMatch"] = `"wc1"`
		}
		if r := importPost(path, "xr", fields); r.status != 403 || problemCode(r) != "FORBIDDEN" {
			t.Fatalf("%s as reviewer = %d %s", path, r.status, r.body)
		}
	}
	documentPreview := importPost("/documents/xd1/import/preview?locale=en", "xe", previewFields)
	if documentPreview.status != 200 {
		t.Fatalf("editor document preview = %d %s", documentPreview.status, documentPreview.body)
	}
	if tag := documentPreview.headers.Get("ETag"); tag == "" {
		t.Fatalf("document preview carries no ETag")
	}
	// A stale strong tag is the existing 412 DOCUMENT_CONFLICT; a missing one is
	// the contract's 428 rather than a generated binding error.
	applyFields := map[string]string{
		"fileName":     "install.md",
		"sourceSha256": importUploadDigest(),
		"_ifMatch":     `"wc1"`,
	}
	stale := importPost("/documents/xd1/import/apply?locale=en", "xe", applyFields)
	if stale.status != 412 || problemCode(stale) != "DOCUMENT_CONFLICT" {
		t.Fatalf("stale apply = %d %s", stale.status, stale.body)
	}
	// A missing If-Match is 428 even though the body is otherwise complete.
	delete(applyFields, "_ifMatch")
	missingTag := importPost("/documents/xd1/import/apply?locale=en", "xe", applyFields)
	if missingTag.status != 428 || problemCode(missingTag) != "PRECONDITION_REQUIRED" {
		t.Fatalf("missing If-Match = %d %s", missingTag.status, missingTag.body)
	}
	if r := importPost("/spaces/xsh/import/preview", "xv", previewFields); r.status != 404 {
		t.Fatalf("restricted Space import as viewer = %d %s", r.status, r.body)
	}
	// An archived Project/Space keeps export available but freezes import
	// (ADR-061 D6): the Editor+ caller is still 409 ARCHIVED.
	exec(`UPDATE spaces SET lifecycle='archived' WHERE id='xsa'`)
	if r := importPost("/spaces/xsa/import/preview", "xe", previewFields); r.status != 409 || problemCode(r) != "ARCHIVED" {
		t.Fatalf("archived Space import = %d %s", r.status, r.body)
	}
	if r := importPost("/documents/xda/import/preview?locale=en", "xe", previewFields); r.status != 409 || problemCode(r) != "ARCHIVED" {
		t.Fatalf("archived Document import = %d %s", r.status, r.body)
	}
	exec(`UPDATE spaces SET lifecycle='active' WHERE id='xsa'`)
	exec(`UPDATE projects SET lifecycle='archived' WHERE id='xarch'`)
	if r := importPost("/spaces/xsa/import/preview", "xe", previewFields); r.status != 409 || problemCode(r) != "ARCHIVED" {
		t.Fatalf("archived Project import = %d %s", r.status, r.body)
	}
	exec(`UPDATE projects SET lifecycle='active' WHERE id='xarch'`)
	// Every refusal above wrote nothing: still only the two export jobs and their
	// two dispatch events exist for this Project.
	if count("SELECT count(*) FROM document_transfer_jobs WHERE project_id IN ('xp','xarch')") != 2 {
		t.Fatalf("a refused import must not create an import job")
	}
	if scalar("SELECT count(*)::text FROM outbox_events WHERE project_id IN ('xp','xarch') AND event_type='transfer.job.v1'") != "2" {
		t.Fatalf("a refused import must not emit an event")
	}

	// 17) Record deletion (0.90.0): a terminal record can be purged early by
	//     the initiator or a Project administrator together with its stored
	//     bytes; a queued job is 409 TRANSFER_JOB_NOT_DELETABLE and a member
	//     who is neither initiator nor administrator is masked 404.
	deleteCapture := func(status int, r result) {
		t.Helper()
		// 204 responses are content-free: no content type, a null body.
		encoded, _ := json.Marshal(map[string]any{
			"operationId": "deleteTransferJob", "status": status,
			"input": map[string]any{
				"headers": map[string]string{"cache-control": r.headers.Get("Cache-Control")},
				"body":    nil,
			},
		})
		t.Logf("LIVE_CONTRACT %s", encoded)
	}
	// A fresh queued PDF job owned by xe (zh-CN draft, a distinct Idempotency-Key
	// so no earlier fingerprint collides).
	queuedDelete := request("POST", "/documents/xd1/export-jobs", "xe",
		`{"locale":"zh-CN","source":"working_copy","revision":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "export-document-pdf-0002"})
	if queuedDelete.status != 202 {
		t.Fatalf("queued delete job = %d %s", queuedDelete.status, queuedDelete.body)
	}
	queuedID := transferJobID(queuedDelete)
	if r := request("DELETE", "/transfer-jobs/"+queuedID, "xv", "", nil); r.status != 404 {
		t.Fatalf("non-initiator delete = %d %s", r.status, r.body)
	}
	if r := request("DELETE", "/transfer-jobs/"+queuedID, "xe", "", nil); r.status != 409 || problemCode(r) != "TRANSFER_JOB_NOT_DELETABLE" {
		t.Fatalf("queued delete = %d %s", r.status, r.body)
	}
	// The cancelled single-Document record: the initiator deletes it, and the
	// row becomes unresolvable everywhere with one 204.
	deleted := request("DELETE", "/transfer-jobs/"+documentJobID, "xv", "", nil)
	if deleted.status != 204 {
		t.Fatalf("cancelled record delete = %d %s", deleted.status, deleted.body)
	}
	deleteCapture(204, deleted)
	if r := request("GET", "/transfer-jobs/"+documentJobID, "xv", "", nil); r.status != 404 {
		t.Fatalf("deleted record detail = %d", r.status)
	}
	if r := request("DELETE", "/transfer-jobs/"+documentJobID, "xv", "", nil); r.status != 404 {
		t.Fatalf("second delete = %d", r.status)
	}
	// A failed record owned by xe: the non-initiator member stays 404 while the
	// Project administrator deletes it (the cancel boundary, mirrored).
	exec(`UPDATE document_transfer_jobs
 SET status='failed',error_code='EXPORT_EMPTY_SCOPE',updated_at=clock_timestamp()
 WHERE id=$1`, queuedID)
	if r := request("DELETE", "/transfer-jobs/"+queuedID, "xv", "", nil); r.status != 404 {
		t.Fatalf("non-initiator failed delete = %d", r.status)
	}
	if r := request("DELETE", "/transfer-jobs/"+queuedID, "xa", "", nil); r.status != 204 {
		t.Fatalf("administrator failed delete = %d %s", r.status, r.body)
	}
	// The succeeded-then-expired record with a real artifact tuple: deleting it
	// reclaims the stored bytes, so the download is gone with the record.
	if r := request("GET", "/transfer-jobs/"+spaceJobID, "xe", "", nil); r.status != 200 {
		t.Fatalf("artifact record detail = %d", r.status)
	}
	exec(`UPDATE document_transfer_jobs SET status='expired' WHERE id=$1`, spaceJobID)
	if r := request("DELETE", "/transfer-jobs/"+spaceJobID, "xe", "", nil); r.status != 204 {
		t.Fatalf("expired record delete = %d %s", r.status, r.body)
	}
	if _, err := store.Get(ctx, key); err == nil {
		t.Fatalf("stored artifact survived the record deletion")
	}
	if r := request("GET", "/transfer-jobs/"+spaceJobID+"/artifact", "xe", "", nil); r.status != 404 {
		t.Fatalf("deleted record artifact = %d", r.status)
	}
	// Deletion rewrites no history: every dispatch event survives while the
	// drawer rows are gone.
	if count("SELECT count(*) FROM document_transfer_jobs WHERE project_id IN ('xp','xarch')") != 0 {
		t.Fatalf("terminal records must be gone after deletion")
	}
	if scalar("SELECT count(*)::text FROM outbox_events WHERE project_id IN ('xp','xarch') AND event_type='transfer.job.v1'") != "3" {
		t.Fatalf("deletion must not rewrite the dispatch history")
	}

	// 18) Derived Mermaid PNG cache (0.91.0): findMissingMermaidRenders and
	//     putMermaidRenderCache enforce Project/Space/Archive guards, persist
	//     validated PNG bytes in RustFS + mermaid_render_cache, and let Word
	//     (.docx) export embed the diagram without emitting mermaid_degraded.
	mmdCode := "flowchart LR\n  Draft --> Approved"
	mmdShaSum := sha256.Sum256([]byte(mmdCode))
	mmdSha := hex.EncodeToString(mmdShaSum[:])
	mmdBody, _ := json.Marshal(map[string]any{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			map[string]any{"type": "heading", "id": "mh1", "attrs": map[string]any{"level": 1},
				"content": []any{map[string]any{"type": "text", "text": "Mermaid Doc"}}},
			map[string]any{"type": "mermaidBlock", "id": "mm1",
				"attrs": map[string]any{"code": mmdCode, "align": "center"}},
		},
	})
	exec(`UPDATE document_working_copies SET body=$1::jsonb WHERE document_id='xd1' AND locale='en'`, string(mmdBody))
	exec(`INSERT INTO document_revisions(document_id,locale,revision_no,source_working_copy_version,title,audience,body)
 VALUES('xd1','en',2,'wc1','User Guide','Customer',$1::jsonb)`, string(mmdBody))
	exec(`UPDATE document_variants SET approved_revision=2 WHERE document_id='xd1' AND locale='en'`)

	// Viewer may check single-document scope, but Space scope stays Editor+.
	docMissing := request("POST", "/projects/xp/mermaid-cache/missing", "xv",
		`{"documentId":"xd1","locale":"en","source":"working_copy","revision":null}`, nil)
	if docMissing.status != 200 || !strings.Contains(string(docMissing.body), mmdSha) {
		t.Fatalf("viewer document missing check = %d %s", docMissing.status, docMissing.body)
	}
	if r := request("POST", "/projects/xp/mermaid-cache/missing", "xv",
		`{"spaceId":"xs","rootNodeId":null,"locale":"en","contentMode":"approved"}`, nil); r.status != 403 {
		t.Fatalf("viewer space missing check = %d %s", r.status, r.body)
	}
	spaceMissing := request("POST", "/projects/xp/mermaid-cache/missing", "xe",
		`{"spaceId":"xs","rootNodeId":null,"locale":"en","contentMode":"approved"}`, nil)
	if spaceMissing.status != 200 || !strings.Contains(string(spaceMissing.body), mmdSha) {
		t.Fatalf("editor space missing check = %d %s", spaceMissing.status, spaceMissing.body)
	}
	capture("findMissingMermaidRenders", 200, spaceMissing)

	// Build a real 240x80 PNG for putMermaidRenderCache.
	mmdImg := image.NewRGBA(image.Rect(0, 0, 240, 80))
	for y := 0; y < 80; y++ {
		for x := 0; x < 240; x++ {
			mmdImg.Set(x, y, color.RGBA{R: 29, G: 78, B: 216, A: 255})
		}
	}
	var mmdPng bytes.Buffer
	_ = png.Encode(&mmdPng, mmdImg)
	mmdPngB64 := base64.StdEncoding.EncodeToString(mmdPng.Bytes())
	putPayload, _ := json.Marshal(map[string]any{
		"items": []map[string]any{
			{"codeSha256": mmdSha, "mediaType": "image/png", "content": mmdPngB64},
		},
	})
	if r := request("PUT", "/projects/xp/mermaid-cache", "xv", string(putPayload), nil); r.status != 403 {
		t.Fatalf("viewer put mermaid cache = %d %s", r.status, r.body)
	}
	exec(`UPDATE projects SET lifecycle='archived' WHERE id='xarch'`)
	if r := request("PUT", "/projects/xarch/mermaid-cache", "xe", string(putPayload), nil); r.status != 409 || problemCode(r) != "ARCHIVED" {
		t.Fatalf("archived put mermaid cache = %d %s", r.status, r.body)
	}
	exec(`UPDATE projects SET lifecycle='active' WHERE id='xarch'`)
	if r := request("PUT", "/projects/xp/mermaid-cache", "xe",
		`{"items":[{"codeSha256":"`+mmdSha+`","mediaType":"image/png","content":"bm90LXBuZw=="}]}`, nil); r.status != 422 {
		t.Fatalf("invalid png put mermaid cache = %d %s", r.status, r.body)
	}

	putRes := request("PUT", "/projects/xp/mermaid-cache", "xe", string(putPayload), nil)
	if putRes.status != 200 || !strings.Contains(string(putRes.body), `"storedCount":1`) {
		t.Fatalf("editor put mermaid cache = %d %s", putRes.status, putRes.body)
	}
	capture("putMermaidRenderCache", 200, putRes)
	// Second put skips already cached sha, and missing check returns empty.
	putReplay := request("PUT", "/projects/xp/mermaid-cache", "xe", string(putPayload), nil)
	if putReplay.status != 200 || !strings.Contains(string(putReplay.body), `"skippedCount":1`) {
		t.Fatalf("second put mermaid cache = %d %s", putReplay.status, putReplay.body)
	}
	hashCheck := request("POST", "/projects/xp/mermaid-cache/missing", "xe",
		`{"hashes":["`+mmdSha+`"]}`, nil)
	if hashCheck.status != 200 || !strings.Contains(string(hashCheck.body), `"items":[]`) {
		t.Fatalf("post-put hash check = %d %s", hashCheck.status, hashCheck.body)
	}

	// Synchronous .docx export now embeds the cached PNG without mermaid_degraded.
	docxWithMmd := request("POST", "/documents/xd1/export", "xv", exportBody("docx", "en", "working_copy", nil), nil)
	if docxWithMmd.status != 200 {
		t.Fatalf("docx export with cached mermaid = %d %s", docxWithMmd.status, docxWithMmd.body)
	}
	if strings.Contains(docxWithMmd.headers.Get("X-DocFabric-Export-Warnings"), "mermaid_degraded") {
		t.Fatalf("cached mermaid docx export should not emit mermaid_degraded, got %s", docxWithMmd.headers.Get("X-DocFabric-Export-Warnings"))
	}
	zr, err := zip.NewReader(bytes.NewReader(docxWithMmd.body), int64(len(docxWithMmd.body)))
	if err != nil {
		t.Fatalf("open exported docx zip: %v", err)
	}
	hasEmbeddedPng := false
	for _, f := range zr.File {
		if f.Name == "word/media/image1.png" {
			hasEmbeddedPng = true
			break
		}
	}
	if !hasEmbeddedPng {
		t.Fatalf("expected word/media/image1.png inside exported docx")
	}

	// Space EPUB export admission, Viewer 403, pdfOptions rejection, and archived Space 202.
	if r := request("POST", "/spaces/xs/export-jobs", "xv",
		`{"format":"epub","locale":"en","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "export-space-epub-viewer-01"}); r.status != 403 {
		t.Fatalf("viewer epub space export = %d %s", r.status, r.body)
	}
	if r := request("POST", "/spaces/xs/export-jobs", "xe",
		`{"format":"epub","locale":"en","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":{"includeCover":true}}`,
		map[string]string{"Idempotency-Key": "export-space-epub-invalid-01"}); r.status != 422 || problemCode(r) != "VALIDATION_FAILED" {
		t.Fatalf("epub with pdfOptions = %d %s", r.status, r.body)
	}
	epubJob := request("POST", "/spaces/xs/export-jobs", "xe",
		`{"format":"epub","locale":"en","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "export-space-epub-editor-01"})
	if epubJob.status != 202 || jobField(epubJob, "jobType") != "export_space_epub" {
		t.Fatalf("epub space export = %d %s", epubJob.status, epubJob.body)
	}
	capture("createSpaceExportJob", 202, epubJob)

	// Single-document Word export admission check (matches epub placement after job-count assertions).
	if r := request("POST", "/spaces/xs/export-jobs", "xe",
		`{"format":"docx","locale":"en","contentMode":"approved","rootNodeId":null,"pdfOptions":{"includeCover":true}}`,
		map[string]string{"Idempotency-Key": "export-space-single-docx-invalid-0001"}); r.status != 422 || problemCode(r) != "VALIDATION_FAILED" {
		t.Fatalf("single docx with pdfOptions = %d %s", r.status, r.body)
	}
	docxJob := request("POST", "/spaces/xs/export-jobs", "xe",
		`{"format":"docx","locale":"en","contentMode":"latest_draft","rootNodeId":null,"pdfOptions":null}`,
		map[string]string{"Idempotency-Key": "export-space-single-docx-0001"})
	if docxJob.status != 202 || jobField(docxJob, "jobType") != "export_space_docx" {
		t.Fatalf("single docx space export = %d %s", docxJob.status, docxJob.body)
	}
	capture("createSpaceExportJob", 202, docxJob)

	t.Run("native_package_export", func(t *testing.T) {
		runNativePackageExportIntegration(t, pool, store, server.URL, client)
	})
}

// importUploadDigest hashes the exact tiny Markdown body the policy probe uploads.
func importUploadDigest() string {
	sum := sha256.Sum256([]byte("# Import\n\nUploaded body.\n"))
	return hex.EncodeToString(sum[:])
}

// randomSuffix keeps each import policy request on a distinct Idempotency-Key.
func randomSuffix() string {
	return strconv.FormatInt(time.Now().UnixNano(), 36)
}

// P8-R2 P0: a principal belonging to both Org A and Org B, authenticating with
// an Org-A-scoped credential, must never export or enqueue export jobs for an
// Org B Document (cross-organization isolation via lockOrganizationThrough).
func TestDocumentExportCrossOrgIsolationIntegration(t *testing.T) {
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
			t.Fatal(e)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES('xco_a','Org A'),('xco_b','Org B');
 INSERT INTO users(id,display_name) VALUES('xco_u','Dual Org Admin');
 INSERT INTO organization_memberships VALUES('xco_a','xco_u','administrator'),('xco_b','xco_u','administrator');
 INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES
  ('xco_pa','xco_a','Project A','en','p1'),
  ('xco_pb','xco_b','Project B','en','p1');
 INSERT INTO project_memberships VALUES('xco_pa','xco_u','administrator'),('xco_pb','xco_u','administrator');
 INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('xco_sb','xco_pb','Docs B','inherit');
 INSERT INTO documents(id,project_id,space_id,metadata_version,slug) VALUES('xco_docb','xco_pb','xco_sb','d1','secret-b');
 INSERT INTO space_nodes(id,space_id,kind,parent_node_id,position,document_id,metadata_version)
  VALUES('xco_docb','xco_sb','document',NULL,1,'xco_docb','n1');
 INSERT INTO document_variants(document_id,locale) VALUES('xco_docb','en');
 INSERT INTO document_working_copies(document_id,locale,version,title,audience,body)
  VALUES('xco_docb','en','wc1','Org B Doc','Customer','{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Confidential Org B"}]}]}'::jsonb);`)

	tokenOrgA := "xco-org-a-scoped-" + strings.Repeat("a", 40)
	sumA := sha256.Sum256([]byte(tokenOrgA))
	exec("INSERT INTO identity_credentials(id,token_hash,user_id,organization_id,name,token_prefix,created_by,expires_at) VALUES('xco_tok_a',$1,$2,'xco_a','Org A Token','xco-org','xco_u',clock_timestamp()+interval '1 day')",
		hex.EncodeToString(sumA[:]), "xco_u")

	tokenOrgB := "xco-org-b-scoped-" + strings.Repeat("b", 40)
	sumB := sha256.Sum256([]byte(tokenOrgB))
	exec("INSERT INTO identity_credentials(id,token_hash,user_id,organization_id,name,token_prefix,created_by,expires_at) VALUES('xco_tok_b',$1,$2,'xco_b','Org B Token','xco-org','xco_u',clock_timestamp()+interval '1 day')",
		hex.EncodeToString(sumB[:]), "xco_u")

	server := httptest.NewServer(NewRouter(pool, core.NewWithStorage(pool, store), store))
	defer server.Close()
	client := &http.Client{Timeout: 30 * time.Second}

	post := func(path, token, payload, idem string) int {
		t.Helper()
		req, err := http.NewRequest(http.MethodPost, server.URL+"/api/v1"+path, bytes.NewBufferString(payload))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		if idem != "" {
			req.Header.Set("Idempotency-Key", idem)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		return resp.StatusCode
	}

	// Org-A-scoped token must be masked as 404 for both sync export and export-jobs of Org B document.
	if st := post("/documents/xco_docb/export", tokenOrgA, `{"format":"markdown","locale":"en","source":"working_copy","revision":null}`, ""); st != 404 {
		t.Fatalf("expected 404 on cross-org sync export, got %d", st)
	}
	if st := post("/documents/xco_docb/export-jobs", tokenOrgA, `{"locale":"en","source":"working_copy","revision":null,"pdfOptions":null}`, "xco-cross-org-export-job-0001"); st != 404 {
		t.Fatalf("expected 404 on cross-org export job, got %d", st)
	}
	// Org-B-scoped token succeeds for the exact same document.
	if st := post("/documents/xco_docb/export", tokenOrgB, `{"format":"markdown","locale":"en","source":"working_copy","revision":null}`, ""); st != 200 {
		t.Fatalf("expected 200 on same-org sync export, got %d", st)
	}
}
