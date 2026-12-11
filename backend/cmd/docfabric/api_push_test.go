package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

type cliResult struct {
	code   int
	stdout string
	stderr string
}

func runCLI(t *testing.T, args ...string) cliResult {
	t.Helper()
	t.Setenv("DOCFABRIC_TOKEN", "")
	t.Setenv("DOCFABRIC_BASE_URL", "")
	t.Setenv("DOCFABRIC_CONFIG", filepath.Join(t.TempDir(), "missing-config.json"))
	var stdout, stderr bytes.Buffer
	code := run(args, strings.NewReader(""), &stdout, &stderr)
	return cliResult{code: code, stdout: stdout.String(), stderr: stderr.String()}
}

func writeToken(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(path, []byte("secret-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func writeOpenAPI(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "openapi.yaml")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func decodeJSON(t *testing.T, text string) map[string]any {
	t.Helper()
	var value map[string]any
	if err := json.Unmarshal([]byte(text), &value); err != nil {
		t.Fatalf("decode %q: %v", text, err)
	}
	return value
}

func TestAPIPushPreflightOnly(t *testing.T) {
	var imports atomic.Int32
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/projects/prj_1/api-definitions":
			writeJSON(w, http.StatusOK, map[string]any{
				"items":      []map[string]any{{"apiDefinitionId": "api_1", "slug": "product-api", "name": "Product API"}},
				"nextCursor": nil,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/api-definitions/api_1/revisions/preflight":
			writeJSON(w, http.StatusOK, map[string]any{
				"sourceFormat": "openapi3", "byteSize": 42, "sha256": "abc",
				"apiVersion": "2026.12", "openapiVersion": "3.1.0",
				"validation": map[string]any{"state": "valid", "errorCount": 0, "warningCount": 0, "suggestionCount": 0, "diagnostics": []any{}},
				"blocking":   0, "canImport": true, "nextRevision": 2,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/api-definitions/api_1/revisions":
			imports.Add(1)
			writeJSON(w, http.StatusCreated, map[string]any{"revision": 2})
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	file := writeOpenAPI(t, "openapi: 3.1.0\n")
	token := writeToken(t)
	result := runCLI(t, "--base-url", server.URL, "--token-file", token, "--json",
		"api", "push", "--file", file, "--project", "prj_1", "--slug", "product-api", "--preflight-only")
	if result.code != exitOK {
		t.Fatalf("exit %d, stderr=%s", result.code, result.stderr)
	}
	if imports.Load() != 0 {
		t.Fatal("preflight-only must not import")
	}
	payload := decodeJSON(t, result.stdout)
	if payload["ok"] != true || payload["nextRevision"] != float64(2) || payload["preflightOnly"] != true {
		t.Fatalf("unexpected payload: %v", payload)
	}
	if strings.Contains(result.stdout, "secret-token") || strings.Contains(result.stderr, "secret-token") {
		t.Fatal("token leaked into output")
	}
}

func TestAPIPushImportsRevisionWithIdempotencyKey(t *testing.T) {
	var key string
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/projects/prj_1/api-definitions":
			writeJSON(w, http.StatusOK, map[string]any{"items": []any{}, "nextCursor": nil})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/projects/prj_1/api-definitions":
			writeJSON(w, http.StatusCreated, map[string]any{"apiDefinitionId": "api_new", "slug": "product-api", "name": "Product API"})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/api-definitions/api_new/revisions/preflight":
			writeJSON(w, http.StatusOK, map[string]any{
				"sourceFormat": "openapi3", "byteSize": 42, "sha256": "abc",
				"validation": map[string]any{"state": "valid", "errorCount": 0, "warningCount": 0, "suggestionCount": 0, "diagnostics": []any{}},
				"blocking":   0, "canImport": true, "nextRevision": 1,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/api-definitions/api_new/revisions":
			key = r.Header.Get("Idempotency-Key")
			writeJSON(w, http.StatusCreated, map[string]any{
				"apiDefinitionId": "api_new", "revision": 1, "apiVersion": "2026.12", "openapiVersion": "3.1.0",
				"sourceFormat": "openapi3", "sha256": "abc", "byteSize": 42,
				"validation": map[string]any{"state": "valid", "errorCount": 0, "warningCount": 0, "suggestionCount": 0, "diagnostics": []any{}},
			})
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	file := writeOpenAPI(t, "openapi: 3.1.0\n")
	token := writeToken(t)
	result := runCLI(t, "--base-url", server.URL, "--token-file", token, "--json",
		"api", "push", "--file", file, "--project", "prj_1", "--slug", "product-api", "--create", "--name", "Product API")
	if result.code != exitOK {
		t.Fatalf("exit %d, stderr=%s", result.code, result.stderr)
	}
	if key == "" {
		t.Fatal("expected Idempotency-Key header")
	}
	payload := decodeJSON(t, result.stdout)
	if payload["revision"] != float64(1) || payload["createdIdentity"] != true || payload["publicationTouched"] != false {
		t.Fatalf("unexpected payload: %v", payload)
	}
}

func TestAPIPushBlockedPreflightDoesNotImport(t *testing.T) {
	var imports atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/api-definitions/api_1/revisions/preflight":
			writeJSON(w, http.StatusOK, map[string]any{
				"sourceFormat": "openapi3", "byteSize": 42, "sha256": "abc",
				"validation": map[string]any{
					"state": "invalid", "errorCount": 1, "warningCount": 0, "suggestionCount": 0,
					"diagnostics": []map[string]any{{"severity": "error", "path": "/paths", "message": "missing", "blocking": true}},
				},
				"blocking": 1, "canImport": false, "nextRevision": 2,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/api-definitions/api_1/revisions":
			imports.Add(1)
			writeJSON(w, http.StatusCreated, map[string]any{"revision": 2})
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	result := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "--json",
		"api", "push", "--file", writeOpenAPI(t, "bad"), "--api-definition", "api_1")
	if result.code != exitValidation {
		t.Fatalf("exit %d, want %d; stderr=%s", result.code, exitValidation, result.stderr)
	}
	if imports.Load() != 0 {
		t.Fatal("blocked preflight must not import")
	}
	payload := decodeJSON(t, result.stdout)
	errObject, _ := payload["error"].(map[string]any)
	if errObject["code"] != "VALIDATION_REJECTED" {
		t.Fatalf("unexpected error payload: %v", payload)
	}
}

func TestAPIPushReadOnlyTokenIsAuthFailure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/revisions/preflight") {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"type": "urn:docfabric:problem:forbidden", "title": "Forbidden", "status": 403,
				"code": "FORBIDDEN", "traceId": "tr_1",
			})
			return
		}
		t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		http.NotFound(w, r)
	}))
	defer server.Close()

	result := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "--json",
		"api", "push", "--file", writeOpenAPI(t, "openapi: 3.1.0\n"), "--api-definition", "api_1")
	if result.code != exitAuth {
		t.Fatalf("exit %d, want %d; stderr=%s", result.code, exitAuth, result.stderr)
	}
	payload := decodeJSON(t, result.stdout)
	errObject, _ := payload["error"].(map[string]any)
	if errObject["status"] != float64(403) || errObject["traceId"] != "tr_1" {
		t.Fatalf("unexpected error payload: %v", payload)
	}
}

func TestAPIPushMissingIdentityWithoutCreateIsUsage(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"items": []any{}, "nextCursor": nil})
	}))
	defer server.Close()

	result := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t),
		"api", "push", "--file", writeOpenAPI(t, "openapi: 3.1.0\n"), "--project", "prj_1", "--slug", "missing")
	if result.code != exitUsage {
		t.Fatalf("exit %d, want %d; stderr=%s", result.code, exitUsage, result.stderr)
	}
	if !strings.Contains(result.stderr, "--create") {
		t.Fatalf("expected --create hint, got %q", result.stderr)
	}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
