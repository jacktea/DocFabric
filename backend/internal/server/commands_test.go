package server

import (
	"bytes"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestGenerateRendererSecretWithinContractBounds(t *testing.T) {
	first, err := GenerateRendererSecret()
	if err != nil {
		t.Fatalf("GenerateRendererSecret: %v", err)
	}
	// DOCFABRIC_RENDERER_SECRET accepts 16..256 printable characters.
	if len(first) < 16 || len(first) > 256 {
		t.Fatalf("secret length %d outside 16..256", len(first))
	}
	if _, err := hex.DecodeString(first); err != nil {
		t.Fatalf("secret is not hex: %v", err)
	}
	second, err := GenerateRendererSecret()
	if err != nil {
		t.Fatalf("GenerateRendererSecret second call: %v", err)
	}
	if first == second {
		t.Fatal("two generated secrets are identical")
	}
}

func TestProbeReadiness(t *testing.T) {
	client := &http.Client{Timeout: 2 * time.Second}

	ready := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer ready.Close()
	if err := probeReadiness(client, ready.URL); err != nil {
		t.Fatalf("ready probe should pass: %v", err)
	}

	unavailable := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer unavailable.Close()
	if err := probeReadiness(client, unavailable.URL); err == nil {
		t.Fatal("503 readiness must fail the probe")
	}

	closed := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	closedURL := closed.URL
	closed.Close()
	if err := probeReadiness(client, closedURL); err == nil {
		t.Fatal("unreachable readiness endpoint must fail the probe")
	}
}

func TestHealthcheckCommandUsesProbe(t *testing.T) {
	ready := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer ready.Close()
	if code := HealthcheckCommand([]string{ready.URL}); code != 0 {
		t.Fatalf("healthcheck exit code = %d, want 0", code)
	}

	unavailable := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer unavailable.Close()
	if code := HealthcheckCommand([]string{unavailable.URL}); code != 1 {
		t.Fatalf("healthcheck exit code = %d, want 1", code)
	}
}

func TestRunMigrateCommandRejectsInvalidFlags(t *testing.T) {
	noEnv := func(string) (string, bool) { return "", false }
	var out bytes.Buffer
	if err := runMigrateCommand(nil, noEnv, &out); err == nil || !strings.Contains(err.Error(), "PGDATABASE") {
		t.Fatalf("expected missing PGDATABASE error, got %v", err)
	}

	hasDB := func(name string) (string, bool) {
		if name == "PGDATABASE" {
			return "docfabric", true
		}
		return "", false
	}
	if err := runMigrateCommand([]string{"--check", "--ensure-app-role"}, hasDB, &out); err == nil || !strings.Contains(err.Error(), "--check") {
		t.Fatalf("expected conflicting flags error, got %v", err)
	}
	if err := runMigrateCommand([]string{"--timeout", "0s"}, hasDB, &out); err == nil || !strings.Contains(err.Error(), "timeout") {
		t.Fatalf("expected non-positive timeout error, got %v", err)
	}
}
