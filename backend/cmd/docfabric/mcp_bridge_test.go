package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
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
