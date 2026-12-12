package main

import (
	"bytes"
	"context"
	"encoding/json"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func runWithInput(t *testing.T, input string, args ...string) cliResult {
	t.Helper()
	t.Setenv("DOCFABRIC_TOKEN", "")
	t.Setenv("DOCFABRIC_BASE_URL", "")
	t.Setenv("DOCFABRIC_CONFIG", t.TempDir()+"/missing.json")
	var stdout, stderr bytes.Buffer
	code := run(args, strings.NewReader(input), &stdout, &stderr)
	return cliResult{code: code, stdout: stdout.String(), stderr: stderr.String()}
}

func TestMCPBridgeForwardsJSONAndNotifications(t *testing.T) {
	var mu sync.Mutex
	var requests []string
	var authHeaders []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := ioReadAll(r)
		mu.Lock()
		requests = append(requests, string(body))
		authHeaders = append(authHeaders, r.Header.Get("Authorization"))
		mu.Unlock()
		if strings.Contains(string(body), "notifications/initialized") {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"jsonrpc": "2.0", "id": 1,
			"result": map[string]any{"protocolVersion": "2025-06-18"},
		})
	}))
	defer server.Close()

	input := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
`
	result := runWithInput(t, input, "--token-file", writeToken(t), "mcp", "--endpoint", server.URL+"/mcp/v1")
	if result.code != exitOK {
		t.Fatalf("exit %d, stderr=%s", result.code, result.stderr)
	}
	lines := nonEmptyLines(result.stdout)
	if len(lines) != 1 {
		t.Fatalf("stdout lines = %d (%q), want 1", len(lines), result.stdout)
	}
	payload := decodeJSON(t, lines[0])
	if payload["result"].(map[string]any)["protocolVersion"] != "2025-06-18" {
		t.Fatalf("unexpected response: %v", payload)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(requests) != 2 || !strings.Contains(requests[1], "notifications/initialized") {
		t.Fatalf("requests: %v", requests)
	}
	for _, header := range authHeaders {
		if header != "Bearer secret-token" {
			t.Fatalf("authorization header = %q", header)
		}
	}
}

func TestMCPBridgeSSEAndSessionHeader(t *testing.T) {
	var mu sync.Mutex
	var sessions []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		sessions = append(sessions, r.Header.Get("Mcp-Session-Id"))
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Mcp-Session-Id", "sess_1")
		_, _ = w.Write([]byte("data: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"ok\":true}}\n\n"))
	}))
	defer server.Close()

	input := `{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"x"}}
`
	result := runWithInput(t, input, "mcp", "--endpoint", server.URL+"/_mcp")
	if result.code != exitOK {
		t.Fatalf("exit %d, stderr=%s", result.code, result.stderr)
	}
	lines := nonEmptyLines(result.stdout)
	if len(lines) != 2 {
		t.Fatalf("stdout = %q, want 2 events", result.stdout)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(sessions) != 2 || sessions[0] != "" || sessions[1] != "sess_1" {
		t.Fatalf("sessions = %v", sessions)
	}
}

func TestMCPBridgeMapsHTTPError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/problem+json")
		w.WriteHeader(http.StatusUnauthorized)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"type": "urn:docfabric:problem:unauthenticated", "title": "Authentication required",
			"status": 401, "code": "UNAUTHENTICATED", "traceId": "tr_1",
		})
	}))
	defer server.Close()

	result := runWithInput(t, `{"jsonrpc":"2.0","id":7,"method":"tools/list"}`+"\n",
		"mcp", "--endpoint", server.URL+"/mcp/v1")
	if result.code != exitOK {
		t.Fatalf("exit %d, stderr=%s", result.code, result.stderr)
	}
	lines := nonEmptyLines(result.stdout)
	if len(lines) != 1 {
		t.Fatalf("stdout=%q", result.stdout)
	}
	payload := decodeJSON(t, lines[0])
	errObject, _ := payload["error"].(map[string]any)
	if errObject["code"] != float64(-32000) {
		t.Fatalf("unexpected error: %v", payload)
	}
	data, _ := errObject["data"].(map[string]any)
	if data["status"] != float64(401) || data["code"] != "UNAUTHENTICATED" {
		t.Fatalf("unexpected data: %v", data)
	}
	if payload["id"] != float64(7) {
		t.Fatalf("id not preserved: %v", payload)
	}
	if strings.Contains(result.stderr, "secret-token") {
		t.Fatal("token leaked into stderr")
	}
}

func TestMCPBridgeNotificationErrorDoesNotPolluteStdout(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"code":"UNAUTHENTICATED"}`))
	}))
	defer server.Close()
	result := runWithInput(t, `{"jsonrpc":"2.0","method":"notifications/initialized"}`+"\n",
		"mcp", "--endpoint", server.URL+"/mcp/v1")
	if result.code != exitOK {
		t.Fatalf("exit %d", result.code)
	}
	if strings.TrimSpace(result.stdout) != "" {
		t.Fatalf("stdout=%q", result.stdout)
	}
	if !strings.Contains(result.stderr, "401") {
		t.Fatalf("stderr=%q", result.stderr)
	}
}

func TestMCPBridgeRejectsAuthorizationHeader(t *testing.T) {
	result := runWithInput(t, "", "mcp", "--endpoint", "https://example.com/mcp/v1", "--header", "Authorization: Bearer x")
	if result.code != exitUsage {
		t.Fatalf("exit %d, want %d", result.code, exitUsage)
	}
}

func TestMCPBridgeBatchResponse(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[{"jsonrpc":"2.0","id":1,"error":{"code":-32600,"message":"Invalid Request"}}]`))
	}))
	defer server.Close()
	result := runWithInput(t, `[{"jsonrpc":"2.0","id":1,"method":"ping"}]`+"\n",
		"mcp", "--endpoint", server.URL+"/mcp/v1")
	if result.code != exitOK {
		t.Fatalf("exit %d", result.code)
	}
	if !strings.Contains(result.stdout, "-32600") {
		t.Fatalf("stdout=%q", result.stdout)
	}
}

func nonEmptyLines(text string) []string {
	var lines []string
	for _, line := range strings.Split(text, "\n") {
		if strings.TrimSpace(line) != "" {
			lines = append(lines, strings.TrimSpace(line))
		}
	}
	return lines
}

func ioReadAll(r *http.Request) ([]byte, error) {
	defer r.Body.Close()
	var buffer bytes.Buffer
	_, err := buffer.ReadFrom(r.Body)
	return buffer.Bytes(), err
}

func extractMCPToolsListNames(t *testing.T, line string) []string {
	t.Helper()
	resp := decodeJSON(t, line)
	res, _ := resp["result"].(map[string]any)
	tools, _ := res["tools"].([]any)
	names := make([]string, 0, len(tools))
	for _, item := range tools {
		toolMap, _ := item.(map[string]any)
		name, _ := toolMap["name"].(string)
		names = append(names, name)
	}
	return names
}

func containsString(items []string, target string) bool {
	for _, item := range items {
		if item == target {
			return true
		}
	}
	return false
}

func TestMCPBridgeToolsListInjectionRules(t *testing.T) {
	t.Run("admin_read_write_injects_upload_local_asset", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      1,
				"result": map[string]any{
					"tools": []map[string]any{
						{"name": "list_assets", "annotations": map[string]any{"readOnlyHint": true}},
						{"name": "upload_asset", "annotations": map[string]any{"readOnlyHint": false}},
					},
				},
			})
		}))
		defer server.Close()

		res := runWithInput(t, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`+"\n",
			"--token-file", writeToken(t), "mcp", "--endpoint", server.URL+"/mcp/v1")
		if res.code != exitOK {
			t.Fatalf("exit %d stderr=%s", res.code, res.stderr)
		}
		lines := nonEmptyLines(res.stdout)
		if len(lines) != 1 {
			t.Fatalf("stdout lines=%d (%q)", len(lines), res.stdout)
		}
		names := extractMCPToolsListNames(t, lines[0])
		if !containsString(names, "upload_local_asset") {
			t.Fatalf("expected upload_local_asset in %v", names)
		}
	})

	t.Run("admin_read_only_hides_upload_local_asset", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      1,
				"result": map[string]any{
					"tools": []map[string]any{
						{"name": "list_projects", "annotations": map[string]any{"readOnlyHint": true}},
						{"name": "list_assets", "annotations": map[string]any{"readOnlyHint": true}},
					},
				},
			})
		}))
		defer server.Close()

		res := runWithInput(t, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`+"\n",
			"--token-file", writeToken(t), "mcp", "--endpoint", server.URL+"/mcp/v1")
		if res.code != exitOK {
			t.Fatalf("exit %d stderr=%s", res.code, res.stderr)
		}
		names := extractMCPToolsListNames(t, nonEmptyLines(res.stdout)[0])
		if containsString(names, "upload_local_asset") {
			t.Fatalf("read_only must not expose upload_local_asset: %v", names)
		}
	})

	t.Run("reader_endpoint_never_injects_upload_local_asset", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      1,
				"result": map[string]any{
					"tools": []map[string]any{
						{"name": "search_site", "annotations": map[string]any{"readOnlyHint": true}},
					},
				},
			})
		}))
		defer server.Close()

		res := runWithInput(t, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`+"\n",
			"mcp", "--endpoint", server.URL+"/docs/_mcp")
		if res.code != exitOK {
			t.Fatalf("exit %d stderr=%s", res.code, res.stderr)
		}
		names := extractMCPToolsListNames(t, nonEmptyLines(res.stdout)[0])
		if containsString(names, "upload_local_asset") {
			t.Fatalf("reader endpoint must never expose upload_local_asset: %v", names)
		}
	})
}

func TestMCPBridgeReadOnlyRejectsDirectUploadLocalAsset(t *testing.T) {
	var restCalled bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			restCalled = true
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req["method"] == "tools/list" {
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      req["id"],
				"result": map[string]any{
					"tools": []map[string]any{
						{"name": "list_assets", "annotations": map[string]any{"readOnlyHint": true}},
					},
				},
			})
			return
		}
		t.Errorf("unexpected method %v", req["method"])
	}))
	defer server.Close()

	// Call upload_local_asset directly without prior tools/list -> bridge probes tools/list and blocks.
	input := `{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"upload_local_asset","arguments":{"projectId":"prj_1","filePath":"/nonexistent.png"}}}` + "\n"
	res := runWithInput(t, input, "--token-file", writeToken(t), "mcp", "--endpoint", server.URL+"/mcp/v1")
	if res.code != exitOK {
		t.Fatalf("exit %d stderr=%s", res.code, res.stderr)
	}
	if restCalled {
		t.Fatal("REST upload must not be called for read_only token")
	}
	lines := nonEmptyLines(res.stdout)
	if len(lines) != 1 {
		t.Fatalf("stdout lines=%d (%q)", len(lines), res.stdout)
	}
	payload := decodeJSON(t, lines[0])
	result, _ := payload["result"].(map[string]any)
	if result["isError"] != true {
		t.Fatalf("expected isError=true, got %v", payload)
	}
	sc, _ := result["structuredContent"].(map[string]any)
	if sc["code"] != "TOKEN_SCOPE_READ_ONLY" {
		t.Fatalf("expected TOKEN_SCOPE_READ_ONLY, got %v", sc)
	}
}

func TestMCPBridgeUploadLocalAssetDedupLargeAndAPIBaseURL(t *testing.T) {
	largePNG := makeTestPNG(t, 600, 600, png.NoCompression)
	if len(largePNG) <= (1 << 20) {
		t.Fatalf("expected > 1 MiB PNG, got %d", len(largePNG))
	}
	wantSHA := sha256Hex(largePNG)
	filePath := writeBinaryFile(t, "diagram.png", largePNG)

	var dedupHit atomic.Bool
	var restCalls atomic.Int32
	var listCalls atomic.Int32

	mcpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		switch req["method"] {
		case "tools/list":
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      req["id"],
				"result": map[string]any{
					"tools": []map[string]any{
						{"name": "list_assets", "annotations": map[string]any{"readOnlyHint": true}},
						{"name": "upload_asset", "annotations": map[string]any{"readOnlyHint": false}},
					},
				},
			})
		case "tools/call":
			params, _ := req["params"].(map[string]any)
			if params["name"] != "list_assets" {
				t.Fatalf("unexpected upstream tools/call %v", params["name"])
			}
			listCalls.Add(1)
			args, _ := params["arguments"].(map[string]any)
			if args["projectId"] != "prj_1" || args["sha256"] != wantSHA {
				t.Fatalf("unexpected list_assets args: %v", args)
			}
			items := []map[string]any{}
			if dedupHit.Load() {
				items = append(items, map[string]any{
					"assetId":         "ast_existing",
					"projectId":       "prj_1",
					"name":            "diagram.png",
					"currentVersion":  2,
					"latestMediaType": "image/png",
					"latestByteSize":  len(largePNG),
					"latestSha256":    wantSHA,
					"etag":            "\"etag-reused\"",
				})
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"jsonrpc": "2.0",
				"id":      req["id"],
				"result": map[string]any{
					"isError":           false,
					"structuredContent": map[string]any{"items": items, "nextCursor": nil},
				},
			})
		default:
			t.Fatalf("unexpected method %v", req["method"])
		}
	}))
	defer mcpServer.Close()

	restServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.Method != http.MethodPost || r.URL.Path != "/api/v1/projects/prj_1/assets" {
			t.Fatalf("unexpected REST call %s %s", r.Method, r.URL.Path)
		}
		restCalls.Add(1)
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body["validation"] != "adminMedia" || body["mediaType"] != "image/png" || body["name"] != "diagram.png" {
			t.Fatalf("unexpected REST payload: name=%v mediaType=%v validation=%v", body["name"], body["mediaType"], body["validation"])
		}
		w.Header().Set("ETag", "\"etag-created\"")
		writeJSON(w, http.StatusCreated, map[string]any{
			"assetId":        "ast_created",
			"projectId":      "prj_1",
			"name":           "diagram.png",
			"currentVersion": 1,
		})
	}))
	defer restServer.Close()

	tokenPath := writeToken(t)

	// Round 1: list_assets miss -> uploads >1 MiB PNG via --api-base-url REST endpoint
	callReq := mustJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      "req-upload",
		"method":  "tools/call",
		"params": map[string]any{
			"name": "upload_local_asset",
			"arguments": map[string]any{
				"projectId": "prj_1",
				"filePath":  filePath,
			},
		},
	})
	input := `{"jsonrpc":"2.0","id":1,"method":"tools/list"}` + "\n" + string(callReq) + "\n"
	res1 := runWithInput(t, input, "--token-file", tokenPath, "mcp",
		"--endpoint", mcpServer.URL+"/mcp/v1",
		"--api-base-url", restServer.URL)
	if res1.code != exitOK {
		t.Fatalf("exit %d stderr=%s", res1.code, res1.stderr)
	}
	lines1 := nonEmptyLines(res1.stdout)
	if len(lines1) != 2 {
		t.Fatalf("stdout lines=%d (%q)", len(lines1), res1.stdout)
	}
	if !containsString(extractMCPToolsListNames(t, lines1[0]), "upload_local_asset") {
		t.Fatal("upload_local_asset missing from tools/list")
	}
	callResp1 := decodeJSON(t, lines1[1])
	sc1 := callResp1["result"].(map[string]any)["structuredContent"].(map[string]any)
	if sc1["assetId"] != "ast_created" || sc1["reused"] != false || sc1["sha256"] != wantSHA {
		t.Fatalf("unexpected upload result: %v", sc1)
	}
	if restCalls.Load() != 1 || listCalls.Load() != 1 {
		t.Fatalf("counts rest=%d list=%d", restCalls.Load(), listCalls.Load())
	}

	// Round 2: list_assets hit -> reused=true without REST upload
	dedupHit.Store(true)
	res2 := runWithInput(t, string(callReq)+"\n", "--token-file", tokenPath, "mcp",
		"--endpoint", mcpServer.URL+"/mcp/v1",
		"--api-base-url", restServer.URL)
	if res2.code != exitOK {
		t.Fatalf("exit %d stderr=%s", res2.code, res2.stderr)
	}
	lines2 := nonEmptyLines(res2.stdout)
	if len(lines2) != 1 {
		t.Fatalf("stdout lines=%d", len(lines2))
	}
	callResp2 := decodeJSON(t, lines2[0])
	sc2 := callResp2["result"].(map[string]any)["structuredContent"].(map[string]any)
	if sc2["assetId"] != "ast_existing" || sc2["reused"] != true || sc2["version"] != float64(2) {
		t.Fatalf("unexpected dedup result: %v", sc2)
	}
	if restCalls.Load() != 1 || listCalls.Load() != 2 {
		t.Fatalf("expected REST not called on dedup hit: rest=%d list=%d", restCalls.Load(), listCalls.Load())
	}
	if strings.Contains(res1.stdout+res1.stderr+res2.stdout+res2.stderr, "secret-token") {
		t.Fatal("token leaked")
	}
}

func TestMCPBridgeUploadLocalAssetErrorsAndAVIF(t *testing.T) {
	smallPNG := makeTestPNG(t, 8, 8, 0)
	oversize := make([]byte, maxLocalAssetBytes+1)
	copy(oversize, smallPNG)
	oversizePath := writeBinaryFile(t, "huge.png", oversize)
	avifPath := writeBinaryFile(t, "cover.avif", makeTestAVIF())

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/mcp/v1" {
			var req map[string]any
			_ = json.NewDecoder(r.Body).Decode(&req)
			switch req["method"] {
			case "tools/list":
				writeJSON(w, http.StatusOK, map[string]any{
					"jsonrpc": "2.0",
					"id":      req["id"],
					"result": map[string]any{
						"tools": []map[string]any{
							{"name": "upload_asset", "annotations": map[string]any{"readOnlyHint": false}},
						},
					},
				})
			case "tools/call":
				writeJSON(w, http.StatusOK, map[string]any{
					"jsonrpc": "2.0",
					"id":      req["id"],
					"result": map[string]any{
						"isError":           false,
						"structuredContent": map[string]any{"items": []any{}, "nextCursor": nil},
					},
				})
			}
			return
		}
		if r.URL.Path == "/api/v1/projects/prj_1/assets" {
			w.Header().Set("ETag", "\"etag-avif\"")
			writeJSON(w, http.StatusCreated, map[string]any{
				"assetId": "ast_avif", "projectId": "prj_1", "name": "cover.png", "currentVersion": 1,
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer server.Close()

	// 1. Missing AVIF converter -> UNSUPPORTED_MEDIA_TYPE
	withAVIFTranscoderFactory(t, func() avifTranscoder {
		return &hostAVIFTranscoder{findConverters: func() []avifConverter { return nil }}
	})

	reqOversize := mustJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      10,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "upload_local_asset",
			"arguments": map[string]any{"projectId": "prj_1", "filePath": oversizePath},
		},
	})
	reqUnknownField := mustJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      11,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "upload_local_asset",
			"arguments": map[string]any{"projectId": "prj_1", "filePath": oversizePath, "unknown": 1},
		},
	})
	reqAVIF := mustJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      12,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "upload_local_asset",
			"arguments": map[string]any{"projectId": "prj_1", "filePath": avifPath},
		},
	})
	input := string(reqOversize) + "\n" + string(reqUnknownField) + "\n" + string(reqAVIF) + "\n"
	res := runWithInput(t, input, "--token-file", writeToken(t), "mcp", "--endpoint", server.URL+"/mcp/v1")
	if res.code != exitOK {
		t.Fatalf("exit %d stderr=%s", res.code, res.stderr)
	}
	lines := nonEmptyLines(res.stdout)
	if len(lines) != 3 {
		t.Fatalf("stdout lines=%d (%q)", len(lines), res.stdout)
	}
	if sc := decodeJSON(t, lines[0])["result"].(map[string]any)["structuredContent"].(map[string]any); sc["code"] != "VALIDATION_FAILED" {
		t.Fatalf("oversize code=%v, want VALIDATION_FAILED", sc)
	}
	if sc := decodeJSON(t, lines[1])["result"].(map[string]any)["structuredContent"].(map[string]any); sc["code"] != "VALIDATION_FAILED" {
		t.Fatalf("unknown field code=%v, want VALIDATION_FAILED", sc)
	}
	if sc := decodeJSON(t, lines[2])["result"].(map[string]any)["structuredContent"].(map[string]any); sc["code"] != "UNSUPPORTED_MEDIA_TYPE" {
		t.Fatalf("missing converter code=%v, want UNSUPPORTED_MEDIA_TYPE", sc)
	}

	// 2. Successful AVIF conversion via fake converter
	withAVIFTranscoderFactory(t, func() avifTranscoder {
		return &hostAVIFTranscoder{
			findConverters: func() []avifConverter {
				return []avifConverter{{
					name: "avifdec",
					path: "/usr/local/bin/avifdec",
					args: func(in, out string) []string { return []string{in, out} },
				}}
			},
			runCommand: func(ctx context.Context, bin string, args []string) ([]byte, error) {
				return nil, os.WriteFile(args[len(args)-1], smallPNG, 0o600)
			},
		}
	})
	resOK := runWithInput(t, string(reqAVIF)+"\n", "--token-file", writeToken(t), "mcp", "--endpoint", server.URL+"/mcp/v1")
	if resOK.code != exitOK {
		t.Fatalf("exit %d stderr=%s", resOK.code, resOK.stderr)
	}
	okLine := nonEmptyLines(resOK.stdout)[0]
	okResult := decodeJSON(t, okLine)["result"].(map[string]any)
	if okResult["isError"] == true {
		t.Fatalf("unexpected error for avif upload: %v", okResult)
	}
	sc := okResult["structuredContent"].(map[string]any)
	if sc["assetId"] != "ast_avif" || sc["mediaType"] != "image/png" || sc["name"] != "cover.png" {
		t.Fatalf("unexpected avif result: %v", sc)
	}
}

func TestMCPBridgeSSEToolsListInjectionAndRESTErrors(t *testing.T) {
	pngPath := writeBinaryFile(t, "tiny.png", makeTestPNG(t, 4, 4, 0))

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/sub/mcp/v1" {
			var req map[string]any
			_ = json.NewDecoder(r.Body).Decode(&req)
			switch req["method"] {
			case "tools/list":
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = w.Write([]byte("data: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"tools\":[{\"name\":\"create_document_draft\",\"annotations\":{\"readOnlyHint\":false}}]}}\n\n"))
			case "tools/call":
				writeJSON(w, http.StatusOK, map[string]any{
					"jsonrpc": "2.0",
					"id":      req["id"],
					"result": map[string]any{
						"isError":           false,
						"structuredContent": map[string]any{"items": []any{}, "nextCursor": nil},
					},
				})
			}
			return
		}
		if r.URL.Path == "/sub/api/v1/projects/prj_1/assets" {
			w.Header().Set("Content-Type", "application/problem+json")
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"status": 409, "code": "ARCHIVED", "title": "Project is archived",
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer server.Close()

	callReq := mustJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "upload_local_asset",
			"arguments": map[string]any{"projectId": "prj_1", "filePath": pngPath},
		},
	})
	input := `{"jsonrpc":"2.0","id":1,"method":"tools/list"}` + "\n" + string(callReq) + "\n"
	res := runWithInput(t, input, "--token-file", writeToken(t), "mcp", "--endpoint", server.URL+"/sub/mcp/v1")
	if res.code != exitOK {
		t.Fatalf("exit %d stderr=%s", res.code, res.stderr)
	}
	lines := nonEmptyLines(res.stdout)
	if len(lines) != 2 {
		t.Fatalf("stdout lines=%d (%q)", len(lines), res.stdout)
	}
	if !containsString(extractMCPToolsListNames(t, lines[0]), "upload_local_asset") {
		t.Fatal("SSE tools/list did not inject upload_local_asset")
	}
	errSC := decodeJSON(t, lines[1])["result"].(map[string]any)["structuredContent"].(map[string]any)
	if errSC["code"] != "ARCHIVED" {
		t.Fatalf("expected ARCHIVED error, got %v", errSC)
	}
}
