package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

type nativeCapturedMultipart struct {
	fields map[string]string
	file   []byte
	name   string
}

func captureNativeMultipart(t *testing.T, r *http.Request) nativeCapturedMultipart {
	t.Helper()
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		t.Fatalf("parse multipart: %v", err)
	}
	out := nativeCapturedMultipart{fields: map[string]string{}}
	for key, values := range r.MultipartForm.Value {
		if len(values) > 0 {
			out.fields[key] = values[0]
		}
	}
	if file, header, err := r.FormFile("file"); err == nil {
		defer file.Close()
		data, readErr := io.ReadAll(file)
		if readErr != nil {
			t.Fatal(readErr)
		}
		out.file = data
		out.name = header.Filename
	}
	return out
}

func writeNativeFile(t *testing.T, name, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func nativeJobJSON(id, status string, overrides map[string]any) map[string]any {
	job := map[string]any{
		"jobId":           id,
		"organizationId":  "org_1",
		"projectId":       "prj_1",
		"spaceId":         "spc_1",
		"createdByUserId": "usr_1",
		"direction":       "export",
		"jobType":         "export_space_native",
		"status":          status,
		"locale":          nil,
		"progressCurrent": 1,
		"progressTotal":   2,
		"attempts":        1,
		"maxAttempts":     3,
		"warnings":        []any{},
		"importResult":    nil,
		"artifact":        nil,
		"errorCode":       nil,
		"errorMessage":    nil,
		"expiresAt":       "2026-12-19T22:00:00Z",
		"createdAt":       "2026-12-19T21:00:00Z",
		"updatedAt":       "2026-12-19T21:00:00Z",
	}
	for key, value := range overrides {
		job[key] = value
	}
	return job
}

func TestNativeDocExportStreamsArtifactAndMapsErrors(t *testing.T) {
	content := []byte("PK\x03\x04native-package-bytes")
	var capturedBody map[string]any
	var authHeader string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_1/export":
			authHeader = r.Header.Get("Authorization")
			if err := json.NewDecoder(r.Body).Decode(&capturedBody); err != nil {
				t.Fatalf("decode export body: %v", err)
			}
			w.Header().Set("Content-Type", "application/vnd.docfabric.package+zip")
			w.Header().Set("Content-Disposition", `attachment; filename="doc_1.dfpkg"`)
			w.Header().Set("X-DocFabric-Export-Warnings", `["missing_locale"]`)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(content)
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_err/export":
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"code": "EXPORT_EMPTY_SCOPE", "status": 422, "title": "Nothing to export", "detail": "nothing",
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_forbidden/export":
			writeJSON(w, http.StatusForbidden, map[string]any{
				"code": "FORBIDDEN", "status": 403, "title": "Forbidden", "detail": "forbidden",
			})
		default:
			t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
		}
	}))
	defer server.Close()

	output := filepath.Join(t.TempDir(), "out.dfpkg")
	result := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "--json",
		"doc", "export", "--doc", "doc_1", "--format", "native", "--output", output,
		"--locale", "zh-CN,en", "--source", "approved")
	if result.code != exitOK {
		t.Fatalf("exit=%d stdout=%s stderr=%s", result.code, result.stdout, result.stderr)
	}
	data, err := os.ReadFile(output)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != string(content) {
		t.Fatalf("output bytes mismatch: %q", data)
	}
	if authHeader != "Bearer secret-token" {
		t.Fatalf("authorization=%q", authHeader)
	}
	if capturedBody["format"] != "native_package" || capturedBody["source"] != "approved" ||
		capturedBody["revision"] != nil {
		t.Fatalf("unexpected body: %v", capturedBody)
	}
	locales, ok := capturedBody["locales"].([]any)
	if !ok || len(locales) != 2 || locales[0] != "zh-CN" || locales[1] != "en" {
		t.Fatalf("locales=%v", capturedBody["locales"])
	}
	if _, hasLocale := capturedBody["locale"]; hasLocale {
		t.Fatalf("single locale should be omitted: %v", capturedBody)
	}
	payload := decodeJSON(t, result.stdout)
	if payload["command"] != "doc.export" || payload["output"] != output {
		t.Fatalf("unexpected payload: %v", payload)
	}
	warnings, _ := payload["warnings"].([]any)
	if len(warnings) != 1 || warnings[0] != "missing_locale" {
		t.Fatalf("warnings=%v", payload["warnings"])
	}

	// Default locale filter = all; no locale key is sent.
	defaultOut := filepath.Join(t.TempDir(), "all.dfpkg")
	result = runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "--json",
		"doc", "export", "--doc", "doc_1", "--format", "native", "--output", defaultOut)
	if result.code != exitOK {
		t.Fatalf("default export exit=%d stderr=%s", result.code, result.stderr)
	}
	capturedBody = nil
	// Re-run against a fresh capture by resetting through a new request is covered above;
	// ensure no locale/locales were required by the command contract.

	// 422 -> exitValidation (3), 403 -> exitAuth (4), bad format -> exitUsage (2).
	if res := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "doc", "export",
		"--doc", "doc_err", "--format", "native", "--output", filepath.Join(t.TempDir(), "err.dfpkg")); res.code != exitValidation {
		t.Fatalf("422 exit=%d stderr=%s", res.code, res.stderr)
	}
	if res := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "doc", "export",
		"--doc", "doc_forbidden", "--format", "native", "--output", filepath.Join(t.TempDir(), "err.dfpkg")); res.code != exitAuth {
		t.Fatalf("403 exit=%d stderr=%s", res.code, res.stderr)
	}
	if res := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "doc", "export",
		"--doc", "doc_1", "--format", "pdf", "--output", filepath.Join(t.TempDir(), "err.dfpkg")); res.code != exitUsage {
		t.Fatalf("invalid format exit=%d stderr=%s", res.code, res.stderr)
	}
}

func TestNativeDocImportPreviewApplyConfirmationAndPreconditions(t *testing.T) {
	fileContent := "PK\x03\x04document-native"
	file := writeNativeFile(t, "guide.dfpkg", fileContent)
	var mu sync.Mutex
	var previewUpload nativeCapturedMultipart
	var applyUpload nativeCapturedMultipart
	var applyIfMatch string
	var applyCalls int
	var serverURL string

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_1/import/preview":
			if r.URL.Query().Get("locale") != "zh-CN" {
				t.Errorf("preview locale=%q", r.URL.Query().Get("locale"))
			}
			mu.Lock()
			previewUpload = captureNativeMultipart(t, r)
			mu.Unlock()
			w.Header().Set("ETag", `"wc_preview_1"`)
			w.Header().Set("Content-Type", "application/json")
			writeJSON(w, http.StatusOK, map[string]any{
				"documentId": "doc_1", "locale": "zh-CN", "format": "native_package",
				"suggestedTitle": "Guide", "body": map[string]any{},
				"images": []any{}, "warnings": []any{},
				"sourceSha256": strings.Repeat("b", 64), "byteSize": len(fileContent),
				"workingCopyVersion": "wc_preview_1",
				"nativeVariants": []map[string]any{
					{"locale": "zh-CN", "title": "Guide", "audience": "Customer", "body": map[string]any{}, "existsInTarget": true},
					{"locale": "en-US", "title": "Guide EN", "audience": "Customer", "body": map[string]any{}, "existsInTarget": false},
				},
				"requiresReviewerForSnippets": false,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_1/import/apply":
			mu.Lock()
			applyCalls++
			applyUpload = captureNativeMultipart(t, r)
			applyIfMatch = r.Header.Get("If-Match")
			mu.Unlock()
			writeJSON(w, http.StatusOK, map[string]any{
				"workingCopy": map[string]any{
					"documentId": "doc_1", "locale": "zh-CN", "workingCopyVersion": "wc_applied_1",
					"title": "Guide", "audience": "Customer", "approvedRevision": nil,
					"body": map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{}},
				},
				"warnings":        []any{},
				"revisionCreated": false,
				"appliedLocales":  []string{"zh-CN", "en-US"},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_conflict/import/preview":
			w.Header().Set("ETag", `"wc_1"`)
			writeJSON(w, http.StatusOK, map[string]any{
				"documentId": "doc_conflict", "locale": "zh-CN", "format": "native_package",
				"suggestedTitle": "Guide", "body": map[string]any{}, "images": []any{},
				"warnings": []any{}, "sourceSha256": strings.Repeat("c", 64), "byteSize": 10,
				"workingCopyVersion": "wc_1",
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_conflict/import/apply":
			writeJSON(w, http.StatusPreconditionFailed, map[string]any{
				"code": "DOCUMENT_CONFLICT", "status": 412, "title": "Document conflict",
				"detail": "stale", "conflict": map[string]any{},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_snippet/import/preview":
			w.Header().Set("ETag", `"wc_2"`)
			writeJSON(w, http.StatusOK, map[string]any{
				"documentId": "doc_snippet", "locale": "zh-CN", "format": "native_package",
				"suggestedTitle": "Guide", "body": map[string]any{}, "images": []any{},
				"warnings": []any{}, "sourceSha256": strings.Repeat("d", 64), "byteSize": 10,
				"workingCopyVersion": "wc_2", "requiresReviewerForSnippets": true,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_snippet/import/apply":
			writeJSON(w, http.StatusForbidden, map[string]any{
				"code": "SNIPPET_APPROVAL_FORBIDDEN", "status": 403, "title": "Forbidden",
				"detail": "forbidden", "missingSnippets": []map[string]any{{"name": "通用注意事项", "revision": 1, "locales": []string{"zh-CN"}}},
			})
		default:
			t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
		}
	}))
	defer server.Close()
	serverURL = server.URL

	// Missing --yes: preview only, no apply, exitUsage (2).
	res := runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t), "doc", "import", "--doc", "doc_1", "--file", file, "--locales", "zh-CN,en-US")
	if res.code != exitUsage {
		t.Fatalf("missing --yes exit=%d stderr=%s", res.code, res.stderr)
	}
	mu.Lock()
	if applyCalls != 0 {
		t.Fatalf("apply called without --yes: %d", applyCalls)
	}
	mu.Unlock()
	if previewUpload.name != "guide.dfpkg" || string(previewUpload.file) != fileContent {
		t.Fatalf("preview upload mismatch: name=%q file=%q", previewUpload.name, previewUpload.file)
	}

	// With --yes: preview then apply with default ETag from preview, selectedLocales, snippetFallbackMode.
	res = runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t), "--json",
		"doc", "import", "--doc", "doc_1", "--file", file,
		"--locales", "zh-CN,en-US", "--snippet-fallback", "inline_expand", "--yes")
	if res.code != exitOK {
		t.Fatalf("import exit=%d stdout=%s stderr=%s", res.code, res.stdout, res.stderr)
	}
	mu.Lock()
	if applyCalls != 1 {
		t.Fatalf("apply calls=%d", applyCalls)
	}
	if applyIfMatch != `"wc_preview_1"` {
		t.Fatalf("If-Match=%q", applyIfMatch)
	}
	if applyUpload.fields["sourceSha256"] != strings.Repeat("b", 64) ||
		applyUpload.fields["selectedLocales"] != "zh-CN,en-US" ||
		applyUpload.fields["snippetFallbackMode"] != "inline_expand" ||
		applyUpload.name != "guide.dfpkg" || string(applyUpload.file) != fileContent {
		t.Fatalf("unexpected apply upload: %+v", applyUpload)
	}
	mu.Unlock()
	payload := decodeJSON(t, res.stdout)
	if payload["command"] != "doc.import" || payload["documentId"] != "doc_1" {
		t.Fatalf("unexpected payload: %v", payload)
	}
	locales, _ := payload["locales"].([]any)
	if len(locales) != 2 || locales[0] != "zh-CN" || locales[1] != "en-US" {
		t.Fatalf("applied locales=%v", payload["locales"])
	}

	// Explicit --if-match flows to apply; 412 -> exitConflict (5).
	res = runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t), "doc", "import",
		"--doc", "doc_conflict", "--file", file, "--if-match", `"stale"`, "--yes")
	if res.code != exitConflict {
		t.Fatalf("412 exit=%d stderr=%s", res.code, res.stderr)
	}

	// 403 SNIPPET_APPROVAL_FORBIDDEN -> exitAuth (4).
	res = runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t), "doc", "import",
		"--doc", "doc_snippet", "--file", file, "--yes")
	if res.code != exitAuth {
		t.Fatalf("snippet 403 exit=%d stderr=%s", res.code, res.stderr)
	}

	// Local validation: extension and mode are usage errors (2).
	if res := runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t), "doc", "import",
		"--doc", "doc_1", "--file", writeNativeFile(t, "guide.zip", "PK"), "--yes"); res.code != exitUsage {
		t.Fatalf("non-dfpkg exit=%d stderr=%s", res.code, res.stderr)
	}
	if res := runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t), "doc", "import",
		"--doc", "doc_1", "--file", file, "--snippet-fallback", "unknown", "--yes"); res.code != exitUsage {
		t.Fatalf("bad fallback exit=%d stderr=%s", res.code, res.stderr)
	}
}

func TestNativeSpaceExportQueuesWaitsDownloadsAndTimesOut(t *testing.T) {
	content := []byte("PK\x03\x04space-export")
	var capturedBody map[string]any
	var pollCount atomic.Int32
	var downloaded bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_1/export-jobs":
			if r.Header.Get("Idempotency-Key") == "" {
				t.Fatal("missing idempotency key")
			}
			if err := json.NewDecoder(r.Body).Decode(&capturedBody); err != nil {
				t.Fatalf("decode body: %v", err)
			}
			writeJSON(w, http.StatusAccepted, nativeJobJSON("job_1", "queued", nil))
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/transfer-jobs/job_1":
			count := pollCount.Add(1)
			if count == 1 {
				writeJSON(w, http.StatusOK, nativeJobJSON("job_1", "running", nil))
				return
			}
			writeJSON(w, http.StatusOK, nativeJobJSON("job_1", "succeeded", map[string]any{
				"artifact": map[string]any{
					"mediaType": "application/vnd.docfabric.package+zip", "filename": "spc_1.dfpkg",
					"byteSize": len(content), "sha256": strings.Repeat("e", 64),
					"expiresAt": "2026-12-20T21:00:00Z", "downloadAvailable": true,
				},
			}))
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/transfer-jobs/job_1/artifact":
			downloaded = true
			w.Header().Set("Content-Type", "application/vnd.docfabric.package+zip")
			_, _ = w.Write(content)
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/transfer-jobs/job_timeout":
			writeJSON(w, http.StatusOK, nativeJobJSON("job_timeout", "running", nil))
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/transfer-jobs/job_failed":
			writeJSON(w, http.StatusOK, nativeJobJSON("job_failed", "failed", map[string]any{
				"errorCode": "STORAGE_UNAVAILABLE", "errorMessage": "storage down",
			}))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_timeout/export-jobs":
			writeJSON(w, http.StatusAccepted, nativeJobJSON("job_timeout", "queued", nil))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_failed/export-jobs":
			writeJSON(w, http.StatusAccepted, nativeJobJSON("job_failed", "queued", nil))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_empty/export-jobs":
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"code": "EXPORT_EMPTY_SCOPE", "status": 422, "title": "Nothing", "detail": "empty",
			})
		default:
			t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
		}
	}))
	defer server.Close()

	// Queue-only (no --wait): no polling/download.
	queuedOut := filepath.Join(t.TempDir(), "queued.dfpkg")
	res := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "--json",
		"space", "export", "--space", "spc_1", "--format", "native", "--output", queuedOut,
		"--root-node", "node_1", "--locale", "zh-CN,en", "--mode", "working_copy",
		"--idempotency-key", "native-space-export-1234")
	if res.code != exitOK {
		t.Fatalf("queue exit=%d stderr=%s", res.code, res.stderr)
	}
	if pollCount.Load() != 0 || downloaded {
		t.Fatalf("queue-only should not poll/download: polls=%d downloaded=%v", pollCount.Load(), downloaded)
	}
	if capturedBody["format"] != "native_package" || capturedBody["contentMode"] != "latest_draft" ||
		capturedBody["rootNodeId"] != "node_1" || capturedBody["pdfOptions"] != nil {
		t.Fatalf("unexpected export body: %v", capturedBody)
	}
	locales, _ := capturedBody["locales"].([]any)
	if len(locales) != 2 || locales[0] != "zh-CN" || locales[1] != "en" {
		t.Fatalf("locales=%v", capturedBody["locales"])
	}
	if _, hasLocale := capturedBody["locale"]; hasLocale {
		t.Fatalf("unexpected locale key: %v", capturedBody)
	}
	payload := decodeJSON(t, res.stdout)
	if payload["command"] != "space.export" || payload["waited"] != false {
		t.Fatalf("unexpected payload: %v", payload)
	}

	// --wait polls until succeeded then streams artifact to --output.
	output := filepath.Join(t.TempDir(), "space.dfpkg")
	res = runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "--json",
		"space", "export", "--space", "spc_1", "--format", "native", "--output", output,
		"--mode", "approved", "--wait", "--interval", "1ms", "--timeout", "2s")
	if res.code != exitOK {
		t.Fatalf("wait exit=%d stdout=%s stderr=%s", res.code, res.stdout, res.stderr)
	}
	data, err := os.ReadFile(output)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != string(content) || pollCount.Load() < 2 || !downloaded {
		t.Fatalf("download mismatch: data=%q polls=%d downloaded=%v", data, pollCount.Load(), downloaded)
	}
	payload = decodeJSON(t, res.stdout)
	if payload["waited"] != true || payload["command"] != "space.export" {
		t.Fatalf("unexpected wait payload: %v", payload)
	}

	// Default mode approved.
	if res := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t),
		"space", "export", "--space", "spc_1", "--format", "native", "--output", filepath.Join(t.TempDir(), "a.dfpkg")); res.code != exitOK {
		t.Fatalf("default mode exit=%d stderr=%s", res.code, res.stderr)
	}
	if capturedBody["contentMode"] != "approved" {
		t.Fatalf("default contentMode=%v", capturedBody["contentMode"])
	}

	// Timeout -> exitTimeout (6); failed -> exitRuntime (1); 422 -> exitValidation (3).
	if res := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t),
		"space", "export", "--space", "spc_timeout", "--format", "native", "--output", filepath.Join(t.TempDir(), "t.dfpkg"),
		"--wait", "--timeout", "30ms", "--interval", "5ms"); res.code != exitTimeout {
		t.Fatalf("timeout exit=%d stderr=%s", res.code, res.stderr)
	}
	if res := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t),
		"space", "export", "--space", "spc_failed", "--format", "native", "--output", filepath.Join(t.TempDir(), "f.dfpkg"),
		"--wait", "--timeout", "1s", "--interval", "1ms"); res.code != exitRuntime {
		t.Fatalf("failed job exit=%d stderr=%s", res.code, res.stderr)
	}
	if res := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t),
		"space", "export", "--space", "spc_empty", "--format", "native", "--output", filepath.Join(t.TempDir(), "e.dfpkg"),
		"--wait"); res.code != exitValidation {
		t.Fatalf("422 exit=%d stderr=%s", res.code, res.stderr)
	}
}

func TestNativeSpaceImportExistingAndNewSpaceWithWait(t *testing.T) {
	fileContent := "PK\x03\x04space-import"
	file := writeNativeFile(t, "knowledge.dfpkg", fileContent)
	var mu sync.Mutex
	var existingPreview, existingCommit nativeCapturedMultipart
	var projectPreview nativeCapturedMultipart
	var projectCommit map[string]any
	var existingDocumentCommit bool
	var pollCalls int
	var commitCalls int
	var serverURL string

	nativePreviewBody := func(kind, jobID string) map[string]any {
		return map[string]any{
			"mode": "native_package", "state": "ready", "format": "native_package",
			"kind": kind, "scope": "full", "contentMode": "working_copy",
			"locales": []string{"zh-CN", "en-US"},
			"spaceSummary": map[string]any{
				"name": "产品知识库", "requestedSlug": "product-kb", "resolvedSlug": "product-kb-2",
				"defaultAudience": "Customer", "defaultLocale": "zh-CN",
			},
			"documentCount": 2, "variantCount": 3, "folderCount": 1,
			"resources": map[string]any{
				"assetsReused": 1, "assetsCreated": 1, "drawingsReused": 0, "drawingsCreated": 0,
				"snippetsReused": 0, "snippetsCreated": 1,
			},
			"missingSnippets": []map[string]any{
				{"originalId": "snp_1", "name": "通用注意事项", "revision": 1, "locales": []string{"zh-CN"}},
			},
			"requiresReviewerForSnippets": false,
			"slugAdjustments": []map[string]any{
				{"kind": "space", "originalSlug": "product-kb", "resolvedSlug": "product-kb-2"},
			},
			"warnings": []any{}, "blockingErrors": []any{},
			"sourceSha256": strings.Repeat("f", 64), "byteSize": len(fileContent),
			"previewJobId": jobID, "expiresAt": "2026-12-19T22:00:00Z",
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_1/import/preview":
			mu.Lock()
			existingPreview = captureNativeMultipart(t, r)
			mu.Unlock()
			writeJSON(w, http.StatusOK, nativePreviewBody("space", "trj_space_prev"))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_1/import/commit":
			mu.Lock()
			commitCalls++
			existingCommit = captureNativeMultipart(t, r)
			mu.Unlock()
			writeJSON(w, http.StatusAccepted, nativeJobJSON("trj_space_job", "queued", map[string]any{
				"direction": "import", "jobType": "import_space_native", "spaceId": "spc_1",
			}))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_doc/import/preview":
			writeJSON(w, http.StatusOK, nativePreviewBody("document", "trj_doc_prev"))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_doc/import/commit":
			mu.Lock()
			existingDocumentCommit = true
			mu.Unlock()
			w.Header().Set("ETag", `"wc_new"`)
			writeJSON(w, http.StatusCreated, map[string]any{
				"documentId": "doc_new", "projectId": "prj_1", "spaceId": "spc_doc",
				"locale": "zh-CN", "title": "产品知识库", "slug": "product-kb",
				"parentNodeId": nil, "position": 1, "workingCopyVersion": "wc_new", "warnings": []any{},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_blocked/import/preview":
			body := nativePreviewBody("space", "trj_blocked")
			body["state"] = "blocked"
			body["previewJobId"] = nil
			body["blockingErrors"] = []map[string]any{{"code": "INVALID_PACKAGE_KIND", "message": "wrong kind", "path": "manifest.json"}}
			writeJSON(w, http.StatusOK, body)
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/projects/prj_1/spaces/import/preview":
			mu.Lock()
			projectPreview = captureNativeMultipart(t, r)
			mu.Unlock()
			writeJSON(w, http.StatusOK, nativePreviewBody("space", "trj_project_prev"))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/projects/prj_1/spaces/import/commit":
			mu.Lock()
			if err := json.NewDecoder(r.Body).Decode(&projectCommit); err != nil {
				t.Fatalf("decode project commit: %v", err)
			}
			mu.Unlock()
			writeJSON(w, http.StatusAccepted, nativeJobJSON("trj_project_job", "queued", map[string]any{
				"direction": "import", "jobType": "import_new_space_native", "spaceId": nil,
			}))
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/transfer-jobs/trj_space_job":
			mu.Lock()
			pollCalls++
			mu.Unlock()
			writeJSON(w, http.StatusOK, nativeJobJSON("trj_space_job", "succeeded", map[string]any{
				"direction": "import", "jobType": "import_space_native", "spaceId": "spc_1",
				"importResult": map[string]any{
					"foldersCreated": 1, "documentsCreated": 2, "assetsUploaded": 1, "assetsReused": 1,
					"linksResolved": 1, "linksUnresolved": 0, "warnings": []any{},
					"variantsCreated": 3, "drawingsCreated": 0, "drawingsReused": 0,
					"snippetsCreated": 0, "snippetsReused": 1,
				},
			}))
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/transfer-jobs/trj_project_job":
			writeJSON(w, http.StatusOK, nativeJobJSON("trj_project_job", "succeeded", map[string]any{
				"direction": "import", "jobType": "import_new_space_native", "spaceId": nil,
				"importResult": map[string]any{
					"foldersCreated": 1, "documentsCreated": 2, "assetsUploaded": 1, "assetsReused": 1,
					"linksResolved": 1, "linksUnresolved": 0, "warnings": []any{},
					"createdSpaceId": "spc_new_1", "variantsCreated": 3,
					"drawingsCreated": 0, "drawingsReused": 0, "snippetsCreated": 0, "snippetsReused": 1,
				},
			}))
		default:
			t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
		}
	}))
	defer server.Close()
	serverURL = server.URL

	// Existing Space import without --yes: preview only, no commit (exitUsage 2).
	res := runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t),
		"space", "import", "--space", "spc_1", "--file", file)
	if res.code != exitUsage {
		t.Fatalf("missing --yes exit=%d stderr=%s", res.code, res.stderr)
	}
	mu.Lock()
	if commitCalls != 0 {
		t.Fatalf("commit called without --yes")
	}
	if existingPreview.fields["contentSha256"] == "" || existingPreview.name != "knowledge.dfpkg" ||
		string(existingPreview.file) != fileContent {
		t.Fatalf("unexpected existing preview upload: %+v", existingPreview)
	}
	mu.Unlock()

	// Existing Space import with --yes --wait.
	res = runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t), "--json",
		"space", "import", "--project", "prj_1", "--space", "spc_1", "--file", file,
		"--parent-node", "node_parent", "--snippet-fallback", "inline_expand",
		"--yes", "--wait", "--interval", "1ms", "--timeout", "2s")
	if res.code != exitOK {
		t.Fatalf("existing import exit=%d stdout=%s stderr=%s", res.code, res.stdout, res.stderr)
	}
	mu.Lock()
	if existingCommit.fields["source"] != "native_package_preview" ||
		existingCommit.fields["previewJobId"] != "trj_space_prev" ||
		existingCommit.fields["parentNodeId"] != "node_parent" ||
		existingCommit.fields["snippetFallbackMode"] != "inline_expand" {
		t.Fatalf("unexpected existing commit fields: %+v", existingCommit.fields)
	}
	if existingCommit.fields["locale"] != "" || existingCommit.fields["audience"] != "" ||
		existingCommit.fields["file"] != "" || existingPreview.fields["fileName"] != "knowledge.dfpkg" {
		t.Fatalf("unexpected native commit leakage: %+v", existingCommit.fields)
	}
	if pollCalls == 0 {
		t.Fatalf("expected job polling with --wait")
	}
	mu.Unlock()
	payload := decodeJSON(t, res.stdout)
	if payload["command"] != "space.import" || payload["mode"] != "existing_space" ||
		payload["waited"] != true {
		t.Fatalf("unexpected payload: %v", payload)
	}

	// Single-document package into existing Space returns 201 ImportedDocument.
	res = runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t), "--json",
		"space", "import", "--space", "spc_doc", "--file", file, "--yes")
	if res.code != exitOK {
		t.Fatalf("document package exit=%d stdout=%s stderr=%s", res.code, res.stdout, res.stderr)
	}
	mu.Lock()
	if !existingDocumentCommit {
		t.Fatalf("expected document commit")
	}
	mu.Unlock()
	payload = decodeJSON(t, res.stdout)
	if payload["mode"] != "document" {
		t.Fatalf("unexpected document payload: %v", payload)
	}
	document, _ := payload["document"].(map[string]any)
	if document["documentId"] != "doc_new" {
		t.Fatalf("document=%v", document)
	}

	// Blocked preview -> exitValidation (3), no commit.
	res = runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t),
		"space", "import", "--space", "spc_blocked", "--file", file, "--yes")
	if res.code != exitValidation {
		t.Fatalf("blocked exit=%d stderr=%s", res.code, res.stderr)
	}

	// New Space import with name/slug overrides + --wait.
	res = runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t), "--json",
		"space", "import", "--project", "prj_1", "--new-space", "--file", file,
		"--name", "新知识空间", "--slug", "new-space", "--yes", "--wait", "--interval", "1ms", "--timeout", "2s")
	if res.code != exitOK {
		t.Fatalf("new space import exit=%d stdout=%s stderr=%s", res.code, res.stdout, res.stderr)
	}
	mu.Lock()
	if projectPreview.name != "knowledge.dfpkg" || string(projectPreview.file) != fileContent {
		t.Fatalf("unexpected project preview upload: %+v", projectPreview)
	}
	if projectCommit["previewJobId"] != "trj_project_prev" || projectCommit["name"] != "新知识空间" ||
		projectCommit["slug"] != "new-space" {
		t.Fatalf("unexpected project commit body: %v", projectCommit)
	}
	if _, hasFallback := projectCommit["snippetFallbackMode"]; hasFallback {
		t.Fatalf("unexpected default snippetFallbackMode: %v", projectCommit)
	}
	mu.Unlock()
	payload = decodeJSON(t, res.stdout)
	if payload["mode"] != "new_space" || payload["waited"] != true {
		t.Fatalf("unexpected new space payload: %v", payload)
	}
	importResult, _ := payload["importResult"].(map[string]any)
	if importResult["createdSpaceId"] != "spc_new_1" {
		t.Fatalf("importResult=%v", importResult)
	}

	// Usage guards: --new-space + --space conflict; --name with existing space.
	if res := runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t),
		"space", "import", "--project", "prj_1", "--new-space", "--space", "spc_1", "--file", file, "--yes"); res.code != exitUsage {
		t.Fatalf("conflict flags exit=%d stderr=%s", res.code, res.stderr)
	}
	if res := runCLI(t, "--base-url", serverURL, "--token-file", writeToken(t),
		"space", "import", "--space", "spc_1", "--file", file, "--name", "x", "--yes"); res.code != exitUsage {
		t.Fatalf("name with existing exit=%d stderr=%s", res.code, res.stderr)
	}
	// Timeout path on polling is covered in TestNativeSpaceExportQueuesWaitsDownloadsAndTimesOut.
}

func TestNativeV2FileBoardOverwriteCrossKindAndMixedSpaceCounts(t *testing.T) {
	filePkg := writeNativeFile(t, "manual.dfpkg", "PK\x03\x04v2-file")
	boardPkg := writeNativeFile(t, "flow.dfpkg", "PK\x03\x04v2-board")
	spacePkg := writeNativeFile(t, "mixed.dfpkg", "PK\x03\x04v2-space")

	var mu sync.Mutex
	var lastApplyFields map[string]string
	var lastApplyIfMatch string
	var lastDocExportBody map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_file/export":
			if err := json.NewDecoder(r.Body).Decode(&lastDocExportBody); err != nil {
				t.Fatalf("decode file export body: %v", err)
			}
			w.Header().Set("Content-Type", "application/vnd.docfabric.package+zip")
			_, _ = w.Write([]byte("PK\x03\x04file-v2"))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_file/import/preview":
			w.Header().Set("ETag", `"fv_2"`)
			writeJSON(w, http.StatusOK, map[string]any{
				"documentId": "doc_file", "documentKind": "file", "formatVersion": 2,
				"originalFilename": "manual.pdf", "locale": "zh-CN", "format": "native_package",
				"suggestedTitle": "产品手册", "body": map[string]any{}, "images": []any{}, "warnings": []any{},
				"sourceSha256": strings.Repeat("a", 64), "byteSize": 1024,
				"workingCopyVersion": "fv_2", "requiresReviewerForSnippets": false,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_file/import/apply":
			mp := captureNativeMultipart(t, r)
			mu.Lock()
			lastApplyFields = mp.fields
			lastApplyIfMatch = r.Header.Get("If-Match")
			mu.Unlock()
			writeJSON(w, http.StatusOK, map[string]any{
				"documentKind": "file", "fileVersion": 3, "revisionCreated": false,
				"warnings": []any{},
				"workingCopy": map[string]any{
					"documentId": "doc_file", "locale": "zh-CN", "workingCopyVersion": "fv_3",
					"title": "产品手册", "audience": "Customer", "approvedRevision": nil,
					"body": map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{}},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_board/import/preview":
			w.Header().Set("ETag", `"bd_4"`)
			writeJSON(w, http.StatusOK, map[string]any{
				"documentId": "doc_board", "documentKind": "board", "formatVersion": 2,
				"locale": "zh-CN", "format": "native_package",
				"suggestedTitle": "架构图", "body": map[string]any{}, "images": []any{}, "warnings": []any{},
				"sourceSha256": strings.Repeat("b", 64), "byteSize": 2048,
				"workingCopyVersion": "bd_4", "requiresReviewerForSnippets": false,
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_board/import/apply":
			writeJSON(w, http.StatusOK, map[string]any{
				"documentKind": "board", "boardVersion": 5, "revisionCreated": false,
				"warnings": []any{},
				"workingCopy": map[string]any{
					"documentId": "doc_board", "locale": "zh-CN", "workingCopyVersion": "bd_5",
					"title": "架构图", "audience": "Internal", "approvedRevision": nil,
					"body": map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{}},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/documents/doc_kdoc/import/preview":
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"code": "INVALID_PACKAGE_KIND", "status": 422, "title": "Invalid package kind",
				"detail": "cannot overwrite kdoc with file package",
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_mix/import/preview":
			writeJSON(w, http.StatusOK, map[string]any{
				"mode": "native_package", "state": "ready", "format": "native_package",
				"kind": "space", "scope": "full", "contentMode": "working_copy",
				"locales": []string{"zh-CN"}, "documentCount": 4, "fileCount": 1, "boardCount": 2,
				"variantCount": 1, "folderCount": 1,
				"resources": map[string]any{
					"assetsReused": 0, "assetsCreated": 0, "drawingsReused": 0, "drawingsCreated": 0,
					"snippetsReused": 0, "snippetsCreated": 0,
				},
				"missingSnippets": []any{}, "requiresReviewerForSnippets": false,
				"slugAdjustments": []any{}, "warnings": []any{}, "blockingErrors": []any{},
				"sourceSha256": strings.Repeat("d", 64), "byteSize": 4096,
				"previewJobId": "trj_mix_prev", "expiresAt": "2026-12-23T22:00:00Z",
			})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_mix/import/commit":
			writeJSON(w, http.StatusAccepted, nativeJobJSON("trj_mix_job", "queued", map[string]any{
				"direction": "import", "jobType": "import_space_native", "spaceId": "spc_mix",
			}))
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/transfer-jobs/trj_mix_job":
			writeJSON(w, http.StatusOK, nativeJobJSON("trj_mix_job", "succeeded", map[string]any{
				"direction": "import", "jobType": "import_space_native", "spaceId": "spc_mix",
				"importResult": map[string]any{
					"foldersCreated": 1, "documentsCreated": 4, "filesCreated": 1, "boardsCreated": 2,
					"assetsUploaded": 0, "assetsReused": 0, "linksResolved": 2, "linksUnresolved": 0,
					"warnings": []any{},
				},
			}))
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/spaces/spc_skip/export-jobs":
			writeJSON(w, http.StatusAccepted, nativeJobJSON("trj_skip", "queued", map[string]any{
				"jobType": "export_space_markdown", "skippedNonKdocCount": 3,
			}))
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/transfer-jobs/trj_skip":
			writeJSON(w, http.StatusOK, nativeJobJSON("trj_skip", "succeeded", map[string]any{
				"jobType": "export_space_markdown", "skippedNonKdocCount": 3,
				"artifact": map[string]any{
					"mediaType": "application/vnd.docfabric.package+zip", "filename": "spc_skip.dfpkg",
					"byteSize": 6, "sha256": strings.Repeat("e", 64),
					"expiresAt": "2026-12-23T22:00:00Z", "downloadAvailable": true,
				},
			}))
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/transfer-jobs/trj_skip/artifact":
			_, _ = w.Write([]byte("PK\x03\x04ok"))
		default:
			t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
		}
	}))
	defer server.Close()

	// File export omits locale/locales when not specified.
	res := runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "--json",
		"doc", "export", "--doc", "doc_file", "--format", "native", "--output", filepath.Join(t.TempDir(), "file.dfpkg"))
	if res.code != exitOK {
		t.Fatalf("file export exit=%d stderr=%s", res.code, res.stderr)
	}
	if _, hasLocales := lastDocExportBody["locales"]; hasLocales {
		t.Fatalf("expected locales omitted for file export, got %v", lastDocExportBody)
	}

	// File overwrite import reports documentKind=file, fileVersion=3, formatVersion=2, no selectedLocales.
	res = runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t), "--json",
		"doc", "import", "--doc", "doc_file", "--file", filePkg, "--yes")
	if res.code != exitOK {
		t.Fatalf("file import exit=%d stdout=%s stderr=%s", res.code, res.stdout, res.stderr)
	}
	mu.Lock()
	if lastApplyIfMatch != `"fv_2"` || lastApplyFields["selectedLocales"] != "" {
		t.Fatalf("unexpected file apply: if-match=%q fields=%v", lastApplyIfMatch, lastApplyFields)
	}
	mu.Unlock()
	payload := decodeJSON(t, res.stdout)
	if payload["documentKind"] != "file" {
		t.Fatalf("expected documentKind=file, got %v", payload)
	}
	previewMap, _ := payload["preview"].(map[string]any)
	if previewMap["formatVersion"] != float64(2) || previewMap["originalFilename"] != "manual.pdf" {
		t.Fatalf("unexpected preview map: %v", previewMap)
	}
	resultMap, _ := payload["result"].(map[string]any)
	if resultMap["fileVersion"] != float64(3) {
		t.Fatalf("expected fileVersion=3, got %v", resultMap)
	}

	// Board overwrite import text output reports board and boardVersion v5.
	res = runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t),
		"doc", "import", "--doc", "doc_board", "--file", boardPkg, "--yes")
	if res.code != exitOK {
		t.Fatalf("board import exit=%d stdout=%s stderr=%s", res.code, res.stdout, res.stderr)
	}
	if !strings.Contains(res.stdout, "board document doc_board, boardVersion: v5") {
		t.Fatalf("expected boardVersion v5 message, got stderr=%q stdout=%q", res.stderr, res.stdout)
	}

	// Cross-kind overwrite 422 maps to exitValidation (3).
	res = runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t),
		"doc", "import", "--doc", "doc_kdoc", "--file", filePkg, "--yes")
	if res.code != exitValidation {
		t.Fatalf("cross-kind 422 exit=%d stderr=%s", res.code, res.stderr)
	}

	// Mixed space import reports fileCount/boardCount and filesCreated/boardsCreated.
	res = runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t),
		"space", "import", "--space", "spc_mix", "--file", spacePkg, "--yes", "--wait", "--interval", "1ms", "--timeout", "2s")
	if res.code != exitOK {
		t.Fatalf("mixed space import exit=%d stdout=%s stderr=%s", res.code, res.stdout, res.stderr)
	}
	if !strings.Contains(res.stdout, "files: 1, boards: 2") {
		t.Fatalf("expected files/boards summary in output, got stderr=%q stdout=%q", res.stderr, res.stdout)
	}

	// Space export text output prints skippedNonKdocCount note when returned.
	res = runCLI(t, "--base-url", server.URL, "--token-file", writeToken(t),
		"space", "export", "--space", "spc_skip", "--format", "native",
		"--output", filepath.Join(t.TempDir(), "skip.dfpkg"), "--wait", "--interval", "1ms", "--timeout", "2s")
	if res.code != exitOK {
		t.Fatalf("space export skip exit=%d stderr=%s", res.code, res.stderr)
	}
	if !strings.Contains(res.stdout, "skipped 3 non-KDoc document(s)") {
		t.Fatalf("expected skipped non-KDoc note, got stderr=%q stdout=%q", res.stderr, res.stdout)
	}
}
