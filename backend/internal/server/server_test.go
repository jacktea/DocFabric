package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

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

// navigationStub satisfies the generated Core interface through an embedded nil
// implementation: a business call reaching the wildcard would panic, which is
// exactly what a route-precedence regression must never do.
type navigationStub struct {
	coreapi.StrictServerInterface
	served *bool
}

func (s navigationStub) ServeCrossSiteNavigation(w http.ResponseWriter, r *http.Request) bool {
	*s.served = true
	http.NotFound(w, r)
	return true
}

func TestAdminConsoleRoutesLayerOverExistingRoutes(t *testing.T) {
	served := false
	router := NewRouter(stubPinger{}, navigationStub{served: &served})

	// GET /admin redirects to the trailing-slash base.
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/admin", nil))
	if recorder.Code != http.StatusSeeOther {
		t.Fatalf("/admin = %d, want 303", recorder.Code)
	}
	if location := recorder.Header().Get("Location"); location != "/admin/" {
		t.Fatalf("/admin location = %q, want /admin/", location)
	}

	// GET /admin/ serves the embedded console (placeholder or real build) and
	// must never fall through to the P3-T018 cross-site root catch-all.
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/admin/", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("/admin/ = %d, want 200", recorder.Code)
	}
	if served {
		t.Fatal("/admin/ was routed to the cross-site navigation catch-all")
	}
	if cacheControl := recorder.Header().Get("Cache-Control"); cacheControl != "no-store" {
		t.Fatalf("/admin/ cache-control = %q, want no-store", cacheControl)
	}

	// A deep console path stays inside the console subtree.
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/admin/org/project/documents", nil))
	if recorder.Code != http.StatusOK || served {
		t.Fatalf("/admin deep path = %d (catch-all=%v), want 200 from the console", recorder.Code, served)
	}

	// Health, the API surface and the site-root catch-all keep their semantics.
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
	if served {
		t.Fatal("/healthz or /readyz was routed to the catch-all")
	}

	served = false
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/s/brand-site/page", nil))
	if recorder.Code != http.StatusNotFound || !served {
		t.Fatalf("site root path = %d (catch-all=%v), want 404 served by the cross-site navigator", recorder.Code, served)
	}

	// The Core API mount is unchanged.
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/v1/projects", nil))
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("/api/v1/projects binding failure = %d, want 400", recorder.Code)
	}
}
