package server

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

type stubPinger struct {
	err error
}

func (s stubPinger) Ping(context.Context) error { return s.err }

func decodeHealth(t *testing.T, recorder *httptest.ResponseRecorder) healthResponse {
	t.Helper()
	var body healthResponse
	if err := json.NewDecoder(recorder.Body).Decode(&body); err != nil {
		t.Fatalf("decode health body %q: %v", recorder.Body.String(), err)
	}
	return body
}

func TestHealthzIsAlwaysServing(t *testing.T) {
	recorder := httptest.NewRecorder()
	handleHealthz(recorder, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}
	if body := decodeHealth(t, recorder); body.Status != "ok" {
		t.Errorf("status field = %q, want ok", body.Status)
	}
}

func TestReadyzReportsDatabaseState(t *testing.T) {
	up := readyHandler(stubPinger{})
	recorder := httptest.NewRecorder()
	up.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}
	body := decodeHealth(t, recorder)
	if body.Status != "ready" || body.Database != "up" {
		t.Errorf("body = %+v, want ready/up", body)
	}

	down := readyHandler(stubPinger{err: errors.New("dial tcp: connection refused")})
	recorder = httptest.NewRecorder()
	down.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", recorder.Code)
	}
	body = decodeHealth(t, recorder)
	if body.Status != "unavailable" || body.Database != "down" {
		t.Errorf("body = %+v, want unavailable/down", body)
	}
	if !strings.Contains(body.Error, "connection refused") {
		t.Errorf("error = %q, want the ping failure text", body.Error)
	}

	// With an object store configured, readiness reports both dependencies and
	// an unreachable bucket is 503 even though the database is up.
	both := readyHandler(stubPinger{}, stubPinger{})
	recorder = httptest.NewRecorder()
	both.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if body = decodeHealth(t, recorder); recorder.Code != http.StatusOK || body.Storage != "up" || body.Database != "up" {
		t.Errorf("code %d body = %+v, want 200 ready/up/up", recorder.Code, body)
	}
	storeDown := readyHandler(stubPinger{}, stubPinger{err: errors.New("object storage head-bucket: HTTP 403 AccessDenied")})
	recorder = httptest.NewRecorder()
	storeDown.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if body = decodeHealth(t, recorder); recorder.Code != http.StatusServiceUnavailable || body.Storage != "down" || body.Database != "up" || !strings.Contains(body.Error, "AccessDenied") {
		t.Errorf("code %d body = %+v, want 503 unavailable/up/down", recorder.Code, body)
	}
}

func TestRouterCoreRoutes(t *testing.T) {
	router := NewRouter(stubPinger{}, core.New())

	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("/healthz = %d, want 200", recorder.Code)
	}

	// A fully bound business request must not fake a business response.
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/v1/projects?organizationId=org-1", nil))
	if recorder.Code != http.StatusNotImplemented {
		t.Fatalf("/api/v1/projects = %d, want 501", recorder.Code)
	}
	if body := recorder.Body.String(); !strings.Contains(body, "not implemented") {
		t.Errorf("501 body %q does not state the gap", body)
	}

	// Binding failures keep the generated default text/plain 400.
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/v1/projects", nil))
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("missing required query = %d, want 400", recorder.Code)
	}

	// Untouched paths stay 404 on the root mux.
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/v2/projects", nil))
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("unknown path = %d, want 404", recorder.Code)
	}
}

// P2-T103 declares the document export and transfer job contract; P2-T106 owns
// the runtime. Without a database pool the skeleton server must still bind the
// routes and report the honest business gap rather than serving a fabricated
// artifact or a job that no Worker consumes.
func TestTransferRoutesReportBusinessGap(t *testing.T) {
	router := NewRouter(stubPinger{}, core.New())
	requests := []struct {
		method      string
		path        string
		body        string
		header      map[string]string
		contentType string
	}{
		{
			http.MethodPost,
			"/api/v1/documents/d-1/export",
			`{"format":"markdown","locale":"en","source":"working_copy","revision":null}`,
			nil,
			"",
		},
		{
			http.MethodPost,
			"/api/v1/documents/d-1/export-jobs",
			`{"locale":"en","source":"working_copy","revision":null,"pdfOptions":null}`,
			map[string]string{"Idempotency-Key": "export-job-key-01"},
			"",
		},
		{
			http.MethodPost,
			"/api/v1/spaces/s-1/export-jobs",
			`{"format":"pdf","locale":"en","contentMode":"approved","rootNodeId":null,"pdfOptions":null}`,
			map[string]string{"Idempotency-Key": "export-job-key-02"},
			"",
		},
		{http.MethodGet, "/api/v1/projects/p-1/transfer-jobs", "", nil, ""},
		{http.MethodGet, "/api/v1/transfer-jobs/trj_1", "", nil, ""},
		{http.MethodPost, "/api/v1/transfer-jobs/trj_1/cancel", "", nil, ""},
		{http.MethodGet, "/api/v1/transfer-jobs/trj_1/artifact", "", nil, ""},
		// P2-T109 freezes the four import operations. The no-pool skeleton has no
		// policy transaction, so the multipart body reaches the generated strict
		// handler and the gap sentinel answers 501 -- never a fake preview, job
		// or draft. A real database evaluates Editor+/archived/invisible first.
		{
			http.MethodPost,
			"/api/v1/spaces/s-1/import/preview",
			importMultipartBody(t, map[string]string{"fileName": "install.md"}),
			map[string]string{"Idempotency-Key": "import-preview-key-01"},
			"multipart/form-data; boundary=docfabricimport",
		},
		{
			http.MethodPost,
			"/api/v1/spaces/s-1/import/commit",
			importMultipartBody(t, map[string]string{
				"source": "archive_preview", "locale": "en", "audience": "Internal",
				"previewJobId": "trj_import1",
			}),
			map[string]string{"Idempotency-Key": "import-commit-key-01"},
			"multipart/form-data; boundary=docfabricimport",
		},
		{
			http.MethodPost,
			"/api/v1/documents/d-1/import/preview?locale=en",
			importMultipartBody(t, map[string]string{"fileName": "guide.md"}),
			map[string]string{"Idempotency-Key": "import-overwrite-preview-01"},
			"multipart/form-data; boundary=docfabricimport",
		},
		{
			http.MethodPost,
			"/api/v1/documents/d-1/import/apply?locale=en",
			importMultipartBody(t, map[string]string{
				"fileName": "guide.md", "sourceSha256": strings.Repeat("a", 64),
			}),
			map[string]string{
				"Idempotency-Key": "import-overwrite-apply-01",
				"If-Match":        `"wc-1"`,
			},
			"multipart/form-data; boundary=docfabricimport",
		},
	}
	for _, request := range requests {
		recorder := httptest.NewRecorder()
		httpRequest := httptest.NewRequest(
			request.method, request.path, strings.NewReader(request.body))
		for name, value := range request.header {
			httpRequest.Header.Set(name, value)
		}
		if request.body != "" {
			contentType := request.contentType
			if contentType == "" {
				contentType = "application/json"
			}
			httpRequest.Header.Set("Content-Type", contentType)
		}
		router.ServeHTTP(recorder, httpRequest)
		if recorder.Code != http.StatusNotImplemented {
			t.Fatalf("%s %s = %d, want 501", request.method, request.path, recorder.Code)
		}
		// The skeleton has no database pool, so the generated fallback answers
		// the gap. It must stay an honest 501, never a fabricated success.
		if body := recorder.Body.String(); !strings.Contains(body, "not implemented") {
			t.Errorf("%s %s body %q does not state the gap", request.method, request.path, body)
		}
	}
}

// P9-T013 binds the four Phase 9 stage 2 cross-entity generation operations to
// real Core runtime handlers. Without a database pool the shared skeleton still
// answers the honest 501 gap instead of fabricating a queued job, FAQ draft or
// Document draft.
func TestAiCrossEntityRoutesRequireDatabase(t *testing.T) {
	router := NewRouter(stubPinger{}, core.New())
	requests := []struct {
		method string
		path   string
		body   string
		header map[string]string
	}{
		{
			http.MethodPost,
			"/api/v1/projects/p-1/ai/generate-faq-drafts",
			`{"sourceDocumentIds":["d-1"],"locale":"en","basis":"working_copy","maxItems":6}`,
			map[string]string{"Idempotency-Key": "generate-faq-drafts-test-01"},
		},
		{
			http.MethodPost,
			"/api/v1/ai/jobs/j-1/commit-faq-drafts",
			`{"items":[{"draftKey":"draft-1","question":"Why?","answerParagraphs":["Because."],"audience":"Internal"}],"linkSourceDocuments":true}`,
			map[string]string{"Idempotency-Key": "commit-faq-drafts-test-01"},
		},
		{
			http.MethodPost,
			"/api/v1/api-definitions/api-1/revisions/1/ai/generate-guide",
			`{"targetSpaceId":"s-1","parentNodeId":null,"locale":"en","operationIds":["listProjects"],"guideStyle":"quickstart"}`,
			map[string]string{"Idempotency-Key": "generate-api-guide-test-01"},
		},
		{
			http.MethodPost,
			"/api/v1/ai/jobs/j-1/commit-api-guide",
			`{"title":"Guide","audience":"Internal"}`,
			map[string]string{"Idempotency-Key": "commit-api-guide-test-01"},
		},
	}
	for _, request := range requests {
		recorder := httptest.NewRecorder()
		httpRequest := httptest.NewRequest(
			request.method, request.path, strings.NewReader(request.body))
		for name, value := range request.header {
			httpRequest.Header.Set(name, value)
		}
		httpRequest.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(recorder, httpRequest)
		if recorder.Code != http.StatusNotImplemented {
			t.Fatalf("%s %s = %d, want 501", request.method, request.path, recorder.Code)
		}
		if body := recorder.Body.String(); !strings.Contains(body, "not implemented") {
			t.Errorf("%s %s body %q does not state the gap", request.method, request.path, body)
		}
	}
}

// importMultipartBody builds one minimal multipart/form-data body for the
// no-pool import routes. Only the part names the contract declares appear; a
// file part carries a couple of Markdown bytes.
func importMultipartBody(t *testing.T, fields map[string]string) string {
	t.Helper()
	buffer := &bytes.Buffer{}
	writer := multipart.NewWriter(buffer)
	if err := writer.SetBoundary("docfabricimport"); err != nil {
		t.Fatal(err)
	}
	if _, ok := fields["fileName"]; ok {
		part, err := writer.CreateFormFile("file", fields["fileName"])
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write([]byte("# Import\n\nUploaded body.\n")); err != nil {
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
	return buffer.String()
}

type coreStub struct {
	coreapi.StrictServerInterface
}

func TestAdminConsoleRoutesLayerOverExistingRoutes(t *testing.T) {
	router := NewRouter(stubPinger{}, coreStub{})

	// GET /admin redirects to the trailing-slash base.
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/admin", nil))
	if recorder.Code != http.StatusSeeOther {
		t.Fatalf("/admin = %d, want 303", recorder.Code)
	}
	if location := recorder.Header().Get("Location"); location != "/admin/" {
		t.Fatalf("/admin location = %q, want /admin/", location)
	}

	// GET /admin/ serves the embedded console (placeholder or real build).
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/admin/", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("/admin/ = %d, want 200", recorder.Code)
	}
	if cacheControl := recorder.Header().Get("Cache-Control"); cacheControl != "no-store" {
		t.Fatalf("/admin/ cache-control = %q, want no-store", cacheControl)
	}

	// A deep console path stays inside the console subtree.
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/admin/org/project/documents", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("/admin deep path = %d, want 200 from the console", recorder.Code)
	}

	// Health, the API surface and an unknown site-root path keep their semantics.
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("/healthz = %d, want 200", recorder.Code)
	}
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("/readyz = %d, want 200", recorder.Code)
	}

	// P3-T032 removed the managed cross-site catch-all: Core no longer serves
	// Site-root follow/arrive paths.
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/s/brand-site/page", nil))
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("site root path = %d, want 404", recorder.Code)
	}

	// The Core API mount is unchanged.
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/v1/projects", nil))
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("/api/v1/projects binding failure = %d, want 400", recorder.Code)
	}
}

// P2-T115 declares the 12 Document annotation, @mention and inbox operations
// in OpenAPI 0.92.0 while their runtime handlers belong to P2-T116. All 12
// routes must bind cleanly and report an honest 501 business gap.
func TestAnnotationRoutesReportBusinessGap(t *testing.T) {
	router := NewRouter(stubPinger{}, core.New())
	requests := []struct {
		method string
		path   string
		body   string
		header map[string]string
	}{
		{
			http.MethodGet,
			"/api/v1/documents/d-1/annotation-threads?locale=en-US",
			"",
			nil,
		},
		{
			http.MethodPost,
			"/api/v1/documents/d-1/annotation-threads",
			`{"locale":"en-US","anchor":{"kind":"block","blockId":"b1","blockType":"image","excerpt":""},"body":"Initial comment"}`,
			map[string]string{"Idempotency-Key": "annotation-route-key-01"},
		},
		{
			http.MethodGet,
			"/api/v1/documents/d-1/annotation-threads/at_1",
			"",
			nil,
		},
		{
			http.MethodDelete,
			"/api/v1/documents/d-1/annotation-threads/at_1",
			"",
			nil,
		},
		{
			http.MethodPost,
			"/api/v1/documents/d-1/annotation-threads/at_1/comments",
			`{"body":"Reply text"}`,
			map[string]string{"Idempotency-Key": "annotation-route-key-02"},
		},
		{
			http.MethodPatch,
			"/api/v1/documents/d-1/annotation-threads/at_1/comments/ac_1",
			`{"body":"Edited reply"}`,
			map[string]string{"If-Match": `"cmt-v1"`},
		},
		{
			http.MethodDelete,
			"/api/v1/documents/d-1/annotation-threads/at_1/comments/ac_1",
			"",
			nil,
		},
		{
			http.MethodPost,
			"/api/v1/documents/d-1/annotation-threads/at_1/resolve",
			"",
			nil,
		},
		{
			http.MethodPost,
			"/api/v1/documents/d-1/annotation-threads/at_1/reopen",
			"",
			nil,
		},
		{
			http.MethodGet,
			"/api/v1/documents/d-1/annotation-mention-candidates?q=bob&limit=10",
			"",
			nil,
		},
		{
			http.MethodGet,
			"/api/v1/projects/p-1/annotations/inbox?scope=mentioned&status=open&unreadOnly=true",
			"",
			nil,
		},
		{
			http.MethodPost,
			"/api/v1/projects/p-1/annotations/inbox/mark-read",
			`{"markAll":true}`,
			nil,
		},
	}
	for _, request := range requests {
		recorder := httptest.NewRecorder()
		httpRequest := httptest.NewRequest(
			request.method, request.path, strings.NewReader(request.body))
		for name, value := range request.header {
			httpRequest.Header.Set(name, value)
		}
		if request.body != "" {
			httpRequest.Header.Set("Content-Type", "application/json")
		}
		router.ServeHTTP(recorder, httpRequest)
		if recorder.Code != http.StatusNotImplemented {
			t.Fatalf("%s %s = %d, want 501 (body=%q)", request.method, request.path, recorder.Code, recorder.Body.String())
		}
		if body := recorder.Body.String(); !strings.Contains(body, "not implemented") {
			t.Errorf("%s %s body %q does not state the gap", request.method, request.path, body)
		}
	}
}

// P2-T122 declares the 5 Project Drawing Board operations in OpenAPI 0.95.0
// while their runtime handlers belong to P2-T123. All 5 routes must bind
// cleanly and report an honest 501 business gap.
func TestDrawingRoutesReportBusinessGap(t *testing.T) {
	router := NewRouter(stubPinger{}, core.New())
	requests := []struct {
		method string
		path   string
		body   string
		header map[string]string
	}{
		{
			http.MethodPost,
			"/api/v1/projects/p-1/drawings",
			`{"title":"Arch","schemaJson":"{\"schemaVersion\":1,\"elements\":[],\"edges\":[]}","svgContent":"<svg/>","widthPx":200,"heightPx":120}`,
			map[string]string{"Idempotency-Key": "drawing-route-key-01"},
		},
		{
			http.MethodPost,
			"/api/v1/projects/p-1/drawings/drw_1/revisions",
			`{"title":"Arch v2","schemaJson":"{\"schemaVersion\":1,\"elements\":[],\"edges\":[]}","svgContent":"<svg/>","widthPx":200,"heightPx":120}`,
			map[string]string{"Idempotency-Key": "drawing-route-key-02"},
		},
		{
			http.MethodGet,
			"/api/v1/projects/p-1/drawings/drw_1/revisions/1",
			"",
			nil,
		},
		{
			http.MethodGet,
			"/api/v1/projects/p-1/drawings/drw_1/revisions/1/svg",
			"",
			nil,
		},
		{
			http.MethodGet,
			"/api/v1/projects/p-1/drawings/drw_1/revisions/1/schema",
			"",
			nil,
		},
	}
	for _, request := range requests {
		recorder := httptest.NewRecorder()
		httpRequest := httptest.NewRequest(
			request.method, request.path, strings.NewReader(request.body))
		for name, value := range request.header {
			httpRequest.Header.Set(name, value)
		}
		if request.body != "" {
			httpRequest.Header.Set("Content-Type", "application/json")
		}
		router.ServeHTTP(recorder, httpRequest)
		if recorder.Code != http.StatusNotImplemented {
			t.Fatalf("%s %s = %d, want 501 (body=%q)", request.method, request.path, recorder.Code, recorder.Body.String())
		}
		if body := recorder.Body.String(); !strings.Contains(body, "not implemented") {
			t.Errorf("%s %s body %q does not state the gap", request.method, request.path, body)
		}
	}
}

// P3-T045 binds the 6 Site distribution settings and redirect operations to
// real Core runtime handlers. Without a database pool the shared skeleton still
// answers the honest 501 gap instead of fabricating defaults or rules; real DB
// and HTTP integration coverage runs in TestSiteDistributionAndRedirectsIntegration.
func TestSiteDistributionAndRedirectRoutesRequireDatabase(t *testing.T) {
	router := NewRouter(stubPinger{}, core.New())
	requests := []struct {
		method string
		path   string
		body   string
		header map[string]string
	}{
		{
			http.MethodGet,
			"/api/v1/sites/s-1/distribution-settings",
			"",
			nil,
		},
		{
			http.MethodPut,
			"/api/v1/sites/s-1/distribution-settings",
			`{"robotsDisallowAll":false,"robotsExtraRules":"","llmsTxtEnabled":true,"llmsFullTxtEnabled":true,"llmsFullMaxBytes":2097152,"markdownEndpointsEnabled":true,"mcpEnabled":true}`,
			map[string]string{"If-Match": `"dist-v1"`},
		},
		{
			http.MethodGet,
			"/api/v1/sites/s-1/redirects",
			"",
			nil,
		},
		{
			http.MethodPost,
			"/api/v1/sites/s-1/redirects",
			`{"sourcePath":"/old","targetPath":"/new","statusCode":301,"note":""}`,
			map[string]string{"Idempotency-Key": "redirect-route-key-01"},
		},
		{
			http.MethodPatch,
			"/api/v1/sites/s-1/redirects/red_1",
			`{"targetPath":"/new-v2"}`,
			map[string]string{"If-Match": `"red-v1"`},
		},
		{
			http.MethodDelete,
			"/api/v1/sites/s-1/redirects/red_1",
			"",
			map[string]string{"If-Match": `"red-v1"`},
		},
	}
	for _, request := range requests {
		recorder := httptest.NewRecorder()
		httpRequest := httptest.NewRequest(
			request.method, request.path, strings.NewReader(request.body))
		for name, value := range request.header {
			httpRequest.Header.Set(name, value)
		}
		if request.body != "" {
			httpRequest.Header.Set("Content-Type", "application/json")
		}
		router.ServeHTTP(recorder, httpRequest)
		if recorder.Code != http.StatusNotImplemented {
			t.Fatalf("%s %s = %d, want 501 (body=%q)", request.method, request.path, recorder.Code, recorder.Body.String())
		}
		if body := recorder.Body.String(); !strings.Contains(body, "not implemented") {
			t.Errorf("%s %s body %q does not state the gap", request.method, request.path, body)
		}
	}
}

func TestAdminMCPRouteMountingAndSecurityHeaders(t *testing.T) {
	router := NewRouter(stubPinger{}, core.New())

	// Non-POST methods on /mcp/v1 must return 405 + Allow: POST + no-store + no CORS wildcard.
	for _, method := range []string{http.MethodGet, http.MethodDelete, http.MethodPut, http.MethodOptions} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(method, "/mcp/v1", nil)
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s /mcp/v1 status = %d, want 405", method, rec.Code)
		}
		if got := rec.Header().Get("Allow"); got != http.MethodPost {
			t.Fatalf("%s /mcp/v1 Allow = %q, want POST", method, got)
		}
		if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "" {
			t.Fatalf("%s /mcp/v1 exposed unexpected CORS header %q", method, got)
		}
		if got := rec.Header().Get("Cache-Control"); !strings.Contains(got, "no-store") {
			t.Fatalf("%s /mcp/v1 Cache-Control = %q, want no-store", method, got)
		}
		if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
			t.Fatalf("%s /mcp/v1 X-Content-Type-Options = %q, want nosniff", method, got)
		}
	}

	// Trailing slash / subpaths stay 404 (exact mount only).
	recSub := httptest.NewRecorder()
	router.ServeHTTP(recSub, httptest.NewRequest(http.MethodPost, "/mcp/v1/extra", nil))
	if recSub.Code != http.StatusNotFound {
		t.Fatalf("POST /mcp/v1/extra status = %d, want 404", recSub.Code)
	}

	// Cookie-only POST /mcp/v1 must return 401 + WWW-Authenticate: Bearer.
	recCookie := httptest.NewRecorder()
	reqCookie := httptest.NewRequest(http.MethodPost, "/mcp/v1", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	reqCookie.Header.Set("Content-Type", "application/json")
	reqCookie.AddCookie(&http.Cookie{Name: "docfabric_session", Value: strings.Repeat("s", 40)})
	router.ServeHTTP(recCookie, reqCookie)
	if recCookie.Code != http.StatusUnauthorized {
		t.Fatalf("cookie-only POST /mcp/v1 status = %d, want 401", recCookie.Code)
	}
	if got := recCookie.Header().Get("WWW-Authenticate"); got != "Bearer" {
		t.Fatalf("cookie-only POST /mcp/v1 WWW-Authenticate = %q, want Bearer", got)
	}
	if got := recCookie.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("POST /mcp/v1 exposed unexpected CORS header %q", got)
	}
}

type failingStrictServer struct {
	coreapi.StrictServerInterface
}

func (failingStrictServer) ListProjects(context.Context, coreapi.ListProjectsRequestObject) (coreapi.ListProjectsResponseObject, error) {
	return nil, errors.New("secret-db-dsn=postgres://user:pass@internal:5432")
}

func TestGzipMiddlewareAndSanitized500(t *testing.T) {
	// 1. Gzip compresses JSON when Accept-Encoding includes gzip, and preserves Vary.
	handler := gzipMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/sse/stream" {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("event: delta\ndata: {}\n\n"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"items":["` + strings.Repeat("abc", 40) + `"]}`))
	}))

	req := httptest.NewRequest(http.MethodGet, "/api/v1/projects", nil)
	req.Header.Set("Accept-Encoding", "gzip, deflate")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip encoding, got %q", rec.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(rec.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("expected Vary: Accept-Encoding, got %q", rec.Header().Get("Vary"))
	}
	gr, err := gzip.NewReader(bytes.NewReader(rec.Body.Bytes()))
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	decoded, err := io.ReadAll(gr)
	_ = gr.Close()
	if err != nil || !strings.Contains(string(decoded), "abc") {
		t.Fatalf("decoded gzip mismatch: err=%v body=%q", err, string(decoded))
	}

	// SSE stream endpoints must bypass gzip.
	sseReq := httptest.NewRequest(http.MethodGet, "/sse/stream", nil)
	sseReq.Header.Set("Accept-Encoding", "gzip")
	sseRec := httptest.NewRecorder()
	handler.ServeHTTP(sseRec, sseReq)
	if sseRec.Header().Get("Content-Encoding") != "" {
		t.Fatalf("SSE stream must not be gzipped, got %q", sseRec.Header().Get("Content-Encoding"))
	}

	// 2. 500 error from NewRouter must never expose internal error details.
	router := NewRouter(stubPinger{}, failingStrictServer{core.New()})
	errRec := httptest.NewRecorder()
	router.ServeHTTP(errRec, httptest.NewRequest(http.MethodGet, "/api/v1/projects?organizationId=org_1", nil))
	if errRec.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", errRec.Code)
	}
	if strings.Contains(errRec.Body.String(), "secret-db-dsn") || strings.Contains(errRec.Body.String(), "pass@") {
		t.Fatalf("500 response leaked internal error: %q", errRec.Body.String())
	}

	// 3. LoadConfig pool & PG timeouts defaults and overrides.
	e := validEnv()
	e["DOCFABRIC_DB_MAX_CONNS"] = "40"
	e["DOCFABRIC_DB_MIN_CONNS"] = "5"
	e["DOCFABRIC_DB_STATEMENT_TIMEOUT"] = "15s"
	cfg, err := LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("LoadConfig failed: %v", err)
	}
	if cfg.DBMaxConns != 40 || cfg.DBMinConns != 5 || cfg.DBStatementTimeout != 15*time.Second {
		t.Fatalf("unexpected DB config: %+v", cfg)
	}
}

func TestGzipRequestBodyMiddleware(t *testing.T) {
	// Test NewRouter request body decompression directly through a wrapped handler.
	var gotBody []byte
	var gotContentEncoding string
	inner := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotContentEncoding = r.Header.Get("Content-Encoding")
		limited := http.MaxBytesReader(w, r.Body, 1<<20)
		data, err := io.ReadAll(limited)
		if err != nil {
			http.Error(w, err.Error(), http.StatusRequestEntityTooLarge)
			return
		}
		gotBody = data
		w.WriteHeader(http.StatusOK)
	})
	handler := gunzipRequestMiddleware(inner)

	// 1. Valid gzipped JSON body is transparently decompressed and strips Content-Encoding.
	var gzBuf bytes.Buffer
	zw := gzip.NewWriter(&gzBuf)
	wantPayload := `{"title":"compressed","body":{"schema":"kdoc","version":1,"type":"document","content":[]}}`
	if _, err := zw.Write([]byte(wantPayload)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPut, "/api/v1/documents/d1/draft?locale=en", &gzBuf)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Content-Encoding", "gzip")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid gzip body, got %d: %s", rec.Code, rec.Body.String())
	}
	if gotContentEncoding != "" {
		t.Fatalf("expected Content-Encoding stripped after gunzip, got %q", gotContentEncoding)
	}
	if string(gotBody) != wantPayload {
		t.Fatalf("decoded request body mismatch: got %q, want %q", string(gotBody), wantPayload)
	}

	// 2. Corrupt gzip payload fails closed with 400 problem+json and Cache-Control: no-store.
	badReq := httptest.NewRequest(http.MethodPut, "/api/v1/documents/d1/draft?locale=en", strings.NewReader("not-valid-gzip"))
	badReq.Header.Set("Content-Encoding", "gzip")
	badRec := httptest.NewRecorder()
	handler.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for corrupt gzip body, got %d", badRec.Code)
	}
	if badRec.Header().Get("Cache-Control") != "no-store" || !strings.Contains(badRec.Header().Get("Content-Type"), "application/problem+json") {
		t.Fatalf("unexpected error headers: %v", badRec.Header())
	}

	// 3. Decompressed gzip bomb is bounded by downstream MaxBytesReader without OOM.
	var bombBuf bytes.Buffer
	bw := gzip.NewWriter(&bombBuf)
	chunk := bytes.Repeat([]byte("a"), 1024)
	for i := 0; i < 1200; i++ {
		if _, err := bw.Write(chunk); err != nil {
			t.Fatal(err)
		}
	}
	if err := bw.Close(); err != nil {
		t.Fatal(err)
	}
	bombReq := httptest.NewRequest(http.MethodPut, "/api/v1/documents/d1/draft?locale=en", &bombBuf)
	bombReq.Header.Set("Content-Encoding", "gzip")
	bombRec := httptest.NewRecorder()
	handler.ServeHTTP(bombRec, bombReq)
	if bombRec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 when gzip bomb exceeds downstream uncompressed limit, got %d", bombRec.Code)
	}

	// 4. Wrapped request body is always closed via defer even if downstream skips Read/Close.
	var gzSmall bytes.Buffer
	zwSmall := gzip.NewWriter(&gzSmall)
	_, _ = zwSmall.Write([]byte(`{"ok":true}`))
	_ = zwSmall.Close()
	bodyClosed := false
	trackReq := httptest.NewRequest(http.MethodPut, "/api/v1/documents/d1/draft?locale=en", nil)
	trackReq.Body = &trackingReadCloser{
		Reader:  bytes.NewReader(gzSmall.Bytes()),
		onClose: func() { bodyClosed = true },
	}
	trackReq.Header.Set("Content-Encoding", "gzip")
	trackRec := httptest.NewRecorder()
	noReadHandler := gunzipRequestMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	noReadHandler.ServeHTTP(trackRec, trackReq)
	if trackRec.Code != http.StatusOK || !bodyClosed {
		t.Fatalf("expected 200 and original body closed (closed=%v), got status %d", bodyClosed, trackRec.Code)
	}

	// 5. Reject stacked/unsupported Content-Encoding fail-closed; allow identity passthrough.
	for _, tc := range []struct {
		name    string
		headers []string
	}{
		{name: "stacked", headers: []string{"gzip, br"}},
		{name: "duplicate_header", headers: []string{"gzip", "gzip"}},
		{name: "unsupported", headers: []string{"deflate"}},
		{name: "empty_token", headers: []string{"gzip, "}},
	} {
		called := false
		guarded := gunzipRequestMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			called = true
			w.WriteHeader(http.StatusOK)
		}))
		badEncReq := httptest.NewRequest(http.MethodPut, "/api/v1/documents/d1/draft?locale=en", strings.NewReader("{}"))
		for _, hv := range tc.headers {
			badEncReq.Header.Add("Content-Encoding", hv)
		}
		badEncRec := httptest.NewRecorder()
		guarded.ServeHTTP(badEncRec, badEncReq)
		if called {
			t.Fatalf("%s: downstream handler must not run on invalid Content-Encoding", tc.name)
		}
		if badEncRec.Code != http.StatusBadRequest || badEncRec.Header().Get("Cache-Control") != "no-store" || !strings.Contains(badEncRec.Header().Get("Content-Type"), "application/problem+json") {
			t.Fatalf("%s: expected 400 problem+json no-store, got %d headers=%v", tc.name, badEncRec.Code, badEncRec.Header())
		}
	}

	gotBody = nil
	idReq := httptest.NewRequest(http.MethodPut, "/api/v1/documents/d1/draft?locale=en", strings.NewReader(`{"plain":1}`))
	idReq.Header.Set("Content-Encoding", "identity")
	idRec := httptest.NewRecorder()
	handler.ServeHTTP(idRec, idReq)
	if idRec.Code != http.StatusOK || string(gotBody) != `{"plain":1}` {
		t.Fatalf("expected identity passthrough 200, got %d body=%q", idRec.Code, string(gotBody))
	}

	// 6. Middleware enforces 24 MiB decompressed cap even if downstream reads without MaxBytesReader.
	var bomb25Buf bytes.Buffer
	b25w := gzip.NewWriter(&bomb25Buf)
	zero64K := make([]byte, 64*1024)
	for i := 0; i < 400; i++ { // 25 MiB uncompressed, ~25 KiB compressed
		if _, err := b25w.Write(zero64K); err != nil {
			t.Fatal(err)
		}
	}
	if err := b25w.Close(); err != nil {
		t.Fatal(err)
	}
	var readErr error
	unboundedInner := gunzipRequestMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, readErr = io.ReadAll(r.Body)
		if readErr != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(readErr, &tooLarge) {
				w.WriteHeader(http.StatusRequestEntityTooLarge)
				return
			}
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	bomb25Req := httptest.NewRequest(http.MethodPut, "/api/v1/documents/d1/draft?locale=en", &bomb25Buf)
	bomb25Req.Header.Set("Content-Encoding", "gzip")
	bomb25Rec := httptest.NewRecorder()
	unboundedInner.ServeHTTP(bomb25Rec, bomb25Req)
	var maxBytesErr *http.MaxBytesError
	if bomb25Rec.Code != http.StatusRequestEntityTooLarge || !errors.As(readErr, &maxBytesErr) {
		t.Fatalf("expected middleware 24 MiB cap MaxBytesError (413), got code=%d err=%v", bomb25Rec.Code, readErr)
	}
}

type trackingReadCloser struct {
	io.Reader
	onClose func()
}

func (t *trackingReadCloser) Close() error {
	if t.onClose != nil {
		t.onClose()
	}
	return nil
}

func TestApplyDBPoolConfigSessionAndTransactionModes(t *testing.T) {
	base := Config{
		ConnectTimeout:          4 * time.Second,
		DBPoolMode:              DBPoolModeSession,
		DBQueryExecMode:         DBQueryExecModeCacheStatement,
		DBMaxConns:              25,
		DBMinConns:              2,
		DBMaxConnLifetime:       30 * time.Minute,
		DBMaxConnLifetimeJitter: 90 * time.Second,
		DBMaxConnIdleTime:       5 * time.Minute,
		DBHealthCheckPeriod:     45 * time.Second,
		DBStatementTimeout:      30 * time.Second,
		DBLockTimeout:           10 * time.Second,
		DBIdleInTxTimeout:       30 * time.Second,
	}

	sessionPoolCfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatalf("ParseConfig: %v", err)
	}
	if err := applyDBPoolConfig(sessionPoolCfg, base); err != nil {
		t.Fatalf("applyDBPoolConfig(session) failed: %v", err)
	}
	if sessionPoolCfg.ConnConfig.DefaultQueryExecMode != pgx.QueryExecModeCacheStatement {
		t.Fatalf("session DefaultQueryExecMode = %v, want CacheStatement", sessionPoolCfg.ConnConfig.DefaultQueryExecMode)
	}
	if sessionPoolCfg.MaxConns != 25 || sessionPoolCfg.MinConns != 2 ||
		sessionPoolCfg.MaxConnLifetime != 30*time.Minute ||
		sessionPoolCfg.MaxConnLifetimeJitter != 90*time.Second ||
		sessionPoolCfg.MaxConnIdleTime != 5*time.Minute ||
		sessionPoolCfg.HealthCheckPeriod != 45*time.Second {
		t.Fatalf("unexpected session pool sizing: %+v", sessionPoolCfg)
	}
	for _, key := range []string{"application_name", "statement_timeout", "lock_timeout", "idle_in_transaction_session_timeout"} {
		if sessionPoolCfg.ConnConfig.RuntimeParams[key] == "" {
			t.Fatalf("session mode missing runtime param %q", key)
		}
	}

	for _, tc := range []struct {
		mode string
		want pgx.QueryExecMode
	}{
		{DBQueryExecModeCacheDescribe, pgx.QueryExecModeCacheDescribe},
		{DBQueryExecModeExec, pgx.QueryExecModeExec},
		{DBQueryExecModeSimpleProtocol, pgx.QueryExecModeSimpleProtocol},
	} {
		txPoolCfg, err := pgxpool.ParseConfig("")
		if err != nil {
			t.Fatalf("ParseConfig: %v", err)
		}
		// Pre-populate untracked params to verify transaction mode strips them.
		txPoolCfg.ConnConfig.RuntimeParams["statement_timeout"] = "1234"
		txCfg := base
		txCfg.DBPoolMode = DBPoolModeTransaction
		txCfg.DBQueryExecMode = tc.mode
		if err := applyDBPoolConfig(txPoolCfg, txCfg); err != nil {
			t.Fatalf("applyDBPoolConfig(transaction/%s) failed: %v", tc.mode, err)
		}
		if txPoolCfg.ConnConfig.DefaultQueryExecMode != tc.want {
			t.Fatalf("transaction/%s DefaultQueryExecMode = %v, want %v", tc.mode, txPoolCfg.ConnConfig.DefaultQueryExecMode, tc.want)
		}
		if txPoolCfg.ConnConfig.RuntimeParams["application_name"] != "docfabric-server" {
			t.Fatalf("application_name = %q, want docfabric-server", txPoolCfg.ConnConfig.RuntimeParams["application_name"])
		}
		for _, forbidden := range []string{"statement_timeout", "lock_timeout", "idle_in_transaction_session_timeout"} {
			if val, exists := txPoolCfg.ConnConfig.RuntimeParams[forbidden]; exists {
				t.Fatalf("transaction mode must not emit %q startup param (got %q)", forbidden, val)
			}
		}
	}

	clampCfg := base
	clampCfg.DBMaxConns = 4
	clampCfg.DBMinConns = 10
	clampPoolCfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatalf("ParseConfig: %v", err)
	}
	if err := applyDBPoolConfig(clampPoolCfg, clampCfg); err != nil {
		t.Fatalf("applyDBPoolConfig(clamp) failed: %v", err)
	}
	if clampPoolCfg.MinConns != 4 || clampPoolCfg.MaxConns != 4 {
		t.Fatalf("MinConns/MaxConns = (%d, %d), want (4, 4)", clampPoolCfg.MinConns, clampPoolCfg.MaxConns)
	}

	invalidMode := base
	invalidMode.DBPoolMode = "statement"
	if err := applyDBPoolConfig(clampPoolCfg, invalidMode); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_DB_POOL_MODE") {
		t.Fatalf("invalid DBPoolMode must be rejected, got %v", err)
	}
}
