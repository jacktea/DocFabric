package core

import (
	"context"
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestProjectRouteMuxBuildsWithoutPanic(t *testing.T) {
	fallback := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	})
	h := newProjectRouteHandler(New(), fallback)
	if h == nil {
		t.Fatal("expected non-nil route handler")
	}

	// Verify ServeMux sets Go 1.22 PathValue parameters (mux.ServeHTTP vs h.ServeHTTP).
	mux := http.NewServeMux()
	var gotProjectID string
	spec := routeSpec{
		method:   http.MethodGet,
		pattern:  "/api/v1/projects/{projectId}",
		bodyMode: bodyNone,
		handle: func(_ context.Context, w http.ResponseWriter, r *http.Request, _ *projectWire) error {
			gotProjectID = r.PathValue("projectId")
			w.WriteHeader(http.StatusOK)
			return nil
		},
	}
	mux.HandleFunc(spec.method+" "+spec.pattern, wrapRouteSpec(spec))
	req := httptest.NewRequest(http.MethodGet, "/api/v1/projects/prj_123", nil)
	rec := httptest.NewRecorder()
	_, pattern := mux.Handler(req)
	if pattern == "" {
		t.Fatal("expected pattern match")
	}
	mux.ServeHTTP(rec, req)
	if gotProjectID != "prj_123" {
		t.Fatalf("r.PathValue(projectId) = %q, want prj_123", gotProjectID)
	}
}

func TestHTTPAuthSeamGuard(t *testing.T) {
	allowed := map[string]bool{
		"auth_identity.go": true,
		"http_kernel.go":   true,
	}
	forbidden := map[string]bool{
		"readRequestPrincipal": true,
		"authenticateRequest":  true,
	}
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("read core dir: %v", err)
	}
	fset := token.NewFileSet()
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		if allowed[name] {
			continue
		}
		file, err := parser.ParseFile(fset, filepath.Clean(name), nil, 0)
		if err != nil {
			t.Fatalf("parse %s: %v", name, err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			ident, ok := n.(*ast.Ident)
			if !ok {
				return true
			}
			if forbidden[ident.Name] {
				pos := fset.Position(ident.Pos())
				t.Errorf("%s:%d references %s directly; route HTTP auth through httpKernel()", pos.Filename, pos.Line, ident.Name)
			}
			return true
		})
	}
}

func TestCLIDownloadsTraversalReturnsMasked404NotRedirect(t *testing.T) {
	fallbackCalled := false
	fallback := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fallbackCalled = true
		w.WriteHeader(http.StatusNoContent)
	})
	h := newProjectRouteHandler(New(), fallback)

	for _, method := range []string{http.MethodGet, http.MethodHead} {
		for _, target := range []string{
			"/api/v1/cli/downloads/..%2Fetc%2Fpasswd",
			"/api/v1/cli/downloads/%2e%2e%2fetc%2fpasswd",
			"/api/v1/cli/downloads/../etc/passwd",
			"/api/v1/cli/downloads/.",
			"/api/v1/cli/downloads/%2e",
			"/api/v1/cli/downloads/a/b",
			"/api/v1/cli/downloads/",
		} {
			fallbackCalled = false
			req := httptest.NewRequest(method, target, nil)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if fallbackCalled {
				t.Fatalf("%s %s unexpectedly delegated to fallback", method, target)
			}
			if rec.Code != http.StatusNotFound {
				t.Fatalf("%s %s status = %d, want 404 (location=%q)", method, target, rec.Code, rec.Header().Get("Location"))
			}
			var payload struct {
				Code string `json:"code"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
				t.Fatalf("%s %s invalid JSON body %q: %v", method, target, rec.Body.String(), err)
			}
			if payload.Code != "NOT_FOUND" {
				t.Fatalf("%s %s problem code = %q, want NOT_FOUND", method, target, payload.Code)
			}
		}
	}
}

func TestHeadRequestsOnGETRoutesMatchGETSemantics(t *testing.T) {
	a := New()
	for _, target := range []string{
		"/api/v1/auth/session",
		"/api/v1/auth/oidc/org_1/authorize",
		"/api/v1/auth/oidc/callback",
	} {
		getRec := httptest.NewRecorder()
		a.authHTTP(getRec, httptest.NewRequest(http.MethodGet, target, nil))
		headRec := httptest.NewRecorder()
		a.authHTTP(headRec, httptest.NewRequest(http.MethodHead, target, nil))
		if headRec.Code == http.StatusNotFound {
			t.Fatalf("HEAD %s returned 404 NOT_FOUND; authHTTP must handle HEAD like GET", target)
		}
		if headRec.Code != getRec.Code {
			t.Fatalf("HEAD %s status = %d, want GET status %d", target, headRec.Code, getRec.Code)
		}
	}

	// Verify notification GET routes match ServeMux on HEAD without delegating to fallback.
	mux := http.NewServeMux()
	for _, spec := range a.projectRouteSpecs() {
		mux.HandleFunc(spec.method+" "+spec.pattern, wrapRouteSpec(spec))
	}
	for _, target := range []string{
		"/api/v1/organizations/org_1/webhook-subscriptions",
		"/api/v1/organizations/org_1/webhook-subscriptions/sub_1",
		"/api/v1/organizations/org_1/webhook-deliveries",
		"/api/v1/organizations/org_1/notification-smtp-settings",
		"/api/v1/projects/prj_1/webhook-subscriptions",
		"/api/v1/projects/prj_1/webhook-subscriptions/sub_1",
		"/api/v1/projects/prj_1/webhook-deliveries",
	} {
		_, getPat := mux.Handler(httptest.NewRequest(http.MethodGet, target, nil))
		_, headPat := mux.Handler(httptest.NewRequest(http.MethodHead, target, nil))
		if getPat == "" || headPat != getPat {
			t.Fatalf("HEAD %s matched pattern %q, want GET pattern %q", target, headPat, getPat)
		}
	}

	// Verify conditional HEAD produces 304 Not Modified via finishDomainHTTP.
	headReq := httptest.NewRequest(http.MethodHead, "/api/v1/documents/d_1", nil)
	headReq.Header.Set("If-None-Match", `"v1"`)
	resp, handled, err := finishDomainHTTP(&projectWire{request: headReq}, "document-get", &projectResponse{status: http.StatusOK, etag: `"v1"`}, nil)
	if err != nil || !handled || resp == nil || resp.status != http.StatusNotModified {
		t.Fatalf("conditional HEAD finishDomainHTTP = (%+v, %v, %v), want 304", resp, handled, err)
	}
}

func TestProjectRouteFallbackForUnmatchedMethodAndPath(t *testing.T) {
	cases := []struct {
		name   string
		method string
		target string
	}{
		{"unknown path", http.MethodGet, "/api/v1/does-not-exist"},
		{"unregistered method on known path", http.MethodDelete, "/api/v1/projects"},
		{"unclean double slash path", http.MethodGet, "/api/v1//projects"},
		{"dot-dot path outside downloads", http.MethodGet, "/api/v1/spaces/../projects"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fallbackCalled := false
			fallback := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				fallbackCalled = true
				w.WriteHeader(http.StatusNoContent)
			})
			h := newProjectRouteHandler(New(), fallback)

			req := httptest.NewRequest(tc.method, tc.target, nil)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if !fallbackCalled {
				t.Fatalf("%s %s was not delegated to fallback (status=%d)", tc.method, tc.target, rec.Code)
			}
			if rec.Code != http.StatusNoContent {
				t.Fatalf("%s %s status = %d, want fallback 204", tc.method, tc.target, rec.Code)
			}
		})
	}
}

func TestHTTPKernelEnforcesMustChangePasswordAndPolicy(t *testing.T) {
	k := New().WithIdentity(IdentityConfig{ConsoleOrigins: []string{"http://localhost:5173"}}).httpKernel()

	// Missing transport wire in runAuthRead yields masked 404.
	if _, rej, err := k.runAuthRead(context.Background(), httpAuthOptions{}); err != nil || rej == nil || rej.status != http.StatusNotFound {
		t.Fatalf("missing wire runAuthRead = (%+v, %v), want 404", rej, err)
	}

	// Temporary-password principal must be rejected with PASSWORD_CHANGE_REQUIRED unless exempt.
	tempAuth := &authPrincipal{
		UserID:             "usr_temp",
		Method:             "session",
		MustChangePassword: true,
	}
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/cli/downloads", nil)
	rej := k.authorizePrincipal(tempAuth, getReq, httpAuthOptions{requireCSRF: true})
	if rej == nil || rej.status != http.StatusForbidden || rej.body.(map[string]any)["code"] != "PASSWORD_CHANGE_REQUIRED" {
		t.Fatalf("MustChangePassword non-exempt = %+v, want 403 PASSWORD_CHANGE_REQUIRED", rej)
	}
	if rej := k.authorizePrincipal(tempAuth, getReq, httpAuthOptions{requireCSRF: true, passwordExempt: true}); rej != nil {
		t.Fatalf("MustChangePassword exempt rejected: %+v", rej)
	}

	// Read-only bearer token must be rejected on unsafe write methods unless allowReadOnlyWrite.
	roBearer := &authPrincipal{
		UserID:      "usr_ro",
		Method:      "bearer",
		AccessScope: apiTokenScopeReadOnly,
	}
	postReq := httptest.NewRequest(http.MethodPost, "/api/v1/projects", nil)
	rej = k.authorizePrincipal(roBearer, postReq, httpAuthOptions{requireCSRF: true})
	if rej == nil || rej.status != http.StatusForbidden || rej.body.(map[string]any)["code"] != "FORBIDDEN" {
		t.Fatalf("read_only bearer write = %+v, want 403 FORBIDDEN", rej)
	}

	// Cross-origin cookie POST must be rejected by CSRF defense before MustChangePassword.
	csrfReq := csrfRequest(http.MethodPost, "127.0.0.1:8080", "https://evil.example", "")
	rej = k.authorizePrincipal(tempAuth, csrfReq, httpAuthOptions{requireCSRF: true})
	if rej == nil || rej.status != http.StatusForbidden || rej.body.(map[string]any)["code"] != "FORBIDDEN" {
		t.Fatalf("CSRF check returned %+v, want 403 FORBIDDEN", rej)
	}
}
