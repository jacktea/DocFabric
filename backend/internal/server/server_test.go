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
