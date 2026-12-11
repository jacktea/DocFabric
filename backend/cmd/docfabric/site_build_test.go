package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

type buildServer struct {
	t         *testing.T
	mu        sync.Mutex
	postBody  map[string]any
	postKey   string
	gets      int
	fail      bool
	latestPub string
	created   bool
}

func (s *buildServer) handler(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/api/v1/sites/sit_1/publications":
		writeJSON(w, http.StatusOK, map[string]any{
			"items": []map[string]any{
				{"publicationId": "pub_2", "siteId": "sit_1", "projectId": "prj_1", "snapshotNo": 2, "summary": map[string]any{}},
				{"publicationId": "pub_5", "siteId": "sit_1", "projectId": "prj_1", "snapshotNo": 5, "summary": map[string]any{}},
				{"publicationId": "pub_3", "siteId": "sit_1", "projectId": "prj_1", "snapshotNo": 3, "summary": map[string]any{}},
			},
			"nextCursor": nil,
		})
	case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/api/v1/sites/sit_1/publications/") && strings.HasSuffix(r.URL.Path, "/builds"):
		s.mu.Lock()
		s.created = true
		s.postKey = r.Header.Get("Idempotency-Key")
		data, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(data, &s.postBody)
		s.latestPub = strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/v1/sites/sit_1/publications/"), "/builds")
		s.mu.Unlock()
		writeJSON(w, http.StatusCreated, map[string]any{
			"buildId": "bld_1", "publicationId": s.latestPub, "siteId": "sit_1", "projectId": "prj_1",
			"state": "queued", "warnings": []any{}, "error": nil, "artifact": nil, "history": []any{},
		})
	case r.Method == http.MethodGet && r.URL.Path == "/api/v1/sites/sit_1/builds/bld_1":
		s.mu.Lock()
		s.gets++
		call := s.gets
		fail := s.fail
		s.mu.Unlock()
		if call == 1 {
			writeJSON(w, http.StatusOK, map[string]any{
				"buildId": "bld_1", "publicationId": "pub_1", "siteId": "sit_1", "projectId": "prj_1",
				"state": "building", "warnings": []any{}, "error": nil, "artifact": nil, "history": []any{},
			})
			return
		}
		if fail {
			writeJSON(w, http.StatusOK, map[string]any{
				"buildId": "bld_1", "publicationId": "pub_1", "siteId": "sit_1", "projectId": "prj_1",
				"state": "failed", "warnings": []any{"locale_fallback"}, "error": "SNAPSHOT_INVALID",
				"artifact": nil, "history": []any{},
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"buildId": "bld_1", "publicationId": "pub_1", "siteId": "sit_1", "projectId": "prj_1",
			"buildNo": 12, "state": "succeeded", "warnings": []any{"locale_fallback"}, "error": nil,
			"artifact": map[string]any{"sha256": strings.Repeat("a", 64), "byteSize": 12345, "mediaType": "application/zip"},
			"history":  []any{},
		})
	default:
		s.t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		http.NotFound(w, r)
	}
}

func TestSiteBuildPollsUntilSucceeded(t *testing.T) {
	server := &buildServer{t: t}
	httpServer := httptest.NewServer(http.HandlerFunc(server.handler))
	defer httpServer.Close()
	result := runCLI(t, "--base-url", httpServer.URL, "--token-file", writeToken(t), "--json",
		"site", "build", "--site", "sit_1", "--publication", "pub_1", "--interval", "10ms", "--timeout", "2s")
	if result.code != exitOK {
		t.Fatalf("exit %d, stdout=%s stderr=%s", result.code, result.stdout, result.stderr)
	}
	payload := decodeJSON(t, result.stdout)
	if payload["state"] != "succeeded" || payload["buildNo"] != float64(12) || payload["activationChanged"] != false {
		t.Fatalf("unexpected payload: %v", payload)
	}
	server.mu.Lock()
	defer server.mu.Unlock()
	if !server.created || server.postKey == "" {
		t.Fatal("expected build creation with Idempotency-Key")
	}
	if retry, ok := server.postBody["retryOf"]; !ok || retry != nil {
		t.Fatalf("unexpected retryOf: %v", server.postBody)
	}
}

func TestSiteBuildNoWait(t *testing.T) {
	server := &buildServer{t: t}
	httpServer := httptest.NewServer(http.HandlerFunc(server.handler))
	defer httpServer.Close()
	result := runCLI(t, "--base-url", httpServer.URL, "--token-file", writeToken(t), "--json",
		"site", "build", "--site", "sit_1", "--publication", "pub_1", "--no-wait")
	if result.code != exitOK {
		t.Fatalf("exit %d, stdout=%s stderr=%s", result.code, result.stdout, result.stderr)
	}
	payload := decodeJSON(t, result.stdout)
	if payload["state"] != "queued" || payload["noWait"] != true {
		t.Fatalf("unexpected payload: %v", payload)
	}
	server.mu.Lock()
	defer server.mu.Unlock()
	if server.gets != 0 {
		t.Fatal("--no-wait must not poll")
	}
}

func TestSiteBuildLatestPicksMaxSnapshotNo(t *testing.T) {
	server := &buildServer{t: t}
	httpServer := httptest.NewServer(http.HandlerFunc(server.handler))
	defer httpServer.Close()
	result := runCLI(t, "--base-url", httpServer.URL, "--token-file", writeToken(t), "--json",
		"site", "build", "--site", "sit_1", "--publication", "latest", "--no-wait")
	if result.code != exitOK {
		t.Fatalf("exit %d, stdout=%s stderr=%s", result.code, result.stdout, result.stderr)
	}
	server.mu.Lock()
	defer server.mu.Unlock()
	if server.latestPub != "pub_5" {
		t.Fatalf("resolved publication %q, want pub_5", server.latestPub)
	}
}

func TestSiteBuildFailedExitsRuntime(t *testing.T) {
	server := &buildServer{t: t, fail: true}
	httpServer := httptest.NewServer(http.HandlerFunc(server.handler))
	defer httpServer.Close()
	result := runCLI(t, "--base-url", httpServer.URL, "--token-file", writeToken(t), "--json",
		"site", "build", "--site", "sit_1", "--publication", "pub_1", "--interval", "10ms", "--timeout", "2s")
	if result.code != exitRuntime {
		t.Fatalf("exit %d, want %d; stdout=%s stderr=%s", result.code, exitRuntime, result.stdout, result.stderr)
	}
	if !strings.Contains(result.stdout, "SNAPSHOT_INVALID") {
		t.Fatalf("stdout=%s", result.stdout)
	}
}

func TestSiteBuildRequiresPublication(t *testing.T) {
	result := runCLI(t, "--base-url", "https://example.com", "--token-file", writeToken(t),
		"site", "build", "--site", "sit_1")
	if result.code != exitUsage {
		t.Fatalf("exit %d, want %d; stderr=%s", result.code, exitUsage, result.stderr)
	}
	if !strings.Contains(result.stderr, "--publication") {
		t.Fatalf("stderr=%q", result.stderr)
	}
}
