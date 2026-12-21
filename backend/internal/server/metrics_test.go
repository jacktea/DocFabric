package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/observability"
	dto "github.com/prometheus/client_model/go"
)

var forbiddenHighCardinalityLabels = map[string]bool{
	"organization_id": true,
	"project_id":      true,
	"site_id":         true,
	"document_id":     true,
	"user_id":         true,
	"subscription_id": true,
	"url":             true,
	"uri":             true,
	"path":            true,
	"query":           true,
	"user_agent":      true,
	"ip":              true,
}

func TestServerMetricsNamesAndValues(t *testing.T) {
	reg := observability.NewRegistry()
	metrics := NewServerMetrics(reg)
	metrics.RegisterDBPoolStats(func() observability.DBPoolStat {
		return observability.DBPoolStat{TotalConns: 8, AcquiredConns: 2, IdleConns: 6, MaxConns: 20, AcquireDuration: 2 * time.Second}
	})
	metrics.RecordHTTP("get", "/api/v1/projects/{projectId}", http.StatusOK, 20*time.Millisecond)
	metrics.RecordHTTP("WEIRD-METHOD", "other", 599, time.Millisecond)
	metrics.RecordDBError("55P03")
	metrics.RecordDBErrorErr(&pgconn.PgError{Code: "08006"})
	metrics.RecordAIUsage(ai.UsageEvent{Feature: "authoring", Status: ai.UsageStatusRateLimited, PromptTokens: 120, CompletionTokens: 30})
	metrics.RecordAIUsage(ai.UsageEvent{Feature: "org_secret_123", Status: ai.UsageStatusSucceeded})

	families, err := reg.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	names := map[string]bool{}
	for _, family := range families {
		names[family.GetName()] = true
		assertNoForbiddenLabels(t, family)
	}

	expected := []string{
		"docfabric_server_http_requests_total",
		"docfabric_server_http_request_duration_seconds",
		"docfabric_server_http_requests_in_flight",
		"docfabric_server_db_pool_total_conns",
		"docfabric_server_db_pool_acquired_conns",
		"docfabric_server_db_pool_idle_conns",
		"docfabric_server_db_pool_max_conns",
		"docfabric_server_db_pool_acquire_duration_seconds",
		"docfabric_server_db_errors_total",
		"docfabric_server_ai_requests_total",
		"docfabric_server_ai_tokens_total",
		"go_goroutines",
		"process_resident_memory_bytes",
	}
	for _, name := range expected {
		if !names[name] {
			t.Errorf("missing expected metric family %q", name)
		}
	}

	if got := metricValue(t, families, "docfabric_server_db_pool_total_conns", nil); got != 8 {
		t.Errorf("db_pool_total_conns = %v, want 8", got)
	}
	if got := metricValue(t, families, "docfabric_server_db_pool_acquire_duration_seconds", nil); got != 2 {
		t.Errorf("db_pool_acquire_duration_seconds = %v, want 2", got)
	}
	if got := metricValueWithLabels(t, families, "docfabric_server_db_errors_total", map[string]string{"sqlstate": "55P03"}); got != 1 {
		t.Errorf("db_errors_total{55P03} = %v, want 1", got)
	}
	if got := metricValueWithLabels(t, families, "docfabric_server_db_errors_total", map[string]string{"sqlstate": "08xxx"}); got != 1 {
		t.Errorf("db_errors_total{08xxx} = %v, want 1", got)
	}
	if got := metricValueWithLabels(t, families, "docfabric_server_ai_requests_total", map[string]string{"feature": "authoring", "status": "rate_limited"}); got != 1 {
		t.Errorf("ai_requests_total authoring/rate_limited = %v, want 1", got)
	}
	if got := metricValueWithLabels(t, families, "docfabric_server_ai_tokens_total", map[string]string{"feature": "authoring", "direction": "prompt"}); got != 120 {
		t.Errorf("ai_tokens_total prompt = %v, want 120", got)
	}
	if got := metricValueWithLabels(t, families, "docfabric_server_ai_requests_total", map[string]string{"feature": "other", "status": "succeeded"}); got != 1 {
		t.Errorf("unknown AI feature must normalize to other, got %v", got)
	}
	for _, family := range families {
		for _, metric := range family.Metric {
			for _, label := range metric.Label {
				value := label.GetValue()
				if strings.Contains(value, "org_secret_123") || strings.Contains(value, "http://") || strings.Contains(value, "https://") {
					t.Fatalf("metric %s leaked high-cardinality value %q", family.GetName(), value)
				}
			}
		}
	}
}

func TestRouterUsesRouteTemplatesAndNeverMountsMetrics(t *testing.T) {
	metrics := NewServerMetrics(observability.NewRegistry())
	router := NewRouterWithMetrics(metrics, stubPinger{}, core.New())

	for _, tc := range []struct {
		method string
		path   string
		want   int
	}{
		{http.MethodGet, "/api/v1/projects?organizationId=org_secret_123", http.StatusNotImplemented},
		{http.MethodGet, "/api/v1/projects/prj_secret_123/documents?locale=en", http.StatusNotImplemented},
		{http.MethodGet, "/healthz", http.StatusOK},
		{http.MethodGet, "/random/secret-id-123", http.StatusNotFound},
		{http.MethodGet, "/metrics", http.StatusNotFound},
	} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(tc.method, tc.path, nil)
		router.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("%s %s = %d, want %d", tc.method, tc.path, rec.Code, tc.want)
		}
	}

	families, err := metrics.Registry().Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	foundProjectsRoute := false
	foundHealthRoute := false
	for _, family := range families {
		if family.GetName() != "docfabric_server_http_requests_total" {
			continue
		}
		for _, metric := range family.Metric {
			labels := labelsOf(metric)
			if strings.Contains(labels["route"], "secret") || strings.Contains(labels["route"], "prj_") {
				t.Fatalf("route label leaked raw path: %q", labels["route"])
			}
			if labels["route"] == "/api/v1/projects" {
				foundProjectsRoute = true
			}
			if labels["route"] == "/healthz" {
				foundHealthRoute = true
			}
		}
	}
	if !foundProjectsRoute {
		t.Fatalf("expected route template /api/v1/projects in HTTP metrics")
	}
	if !foundHealthRoute {
		t.Fatalf("expected route template /healthz in HTTP metrics")
	}
	if got := metricValue(t, families, "docfabric_server_http_requests_in_flight", nil); got != 0 {
		t.Fatalf("in-flight gauge after requests = %v, want 0", got)
	}
}

func TestServerConfigMetrics(t *testing.T) {
	e := validEnv()
	cfg, err := LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("LoadConfig default failed: %v", err)
	}
	if cfg.Metrics.Enabled() {
		t.Fatalf("metrics listener must be disabled by default: %+v", cfg.Metrics)
	}

	e["DOCFABRIC_METRICS_ADDR"] = "0.0.0.0:9090"
	e["DOCFABRIC_METRICS_TOKEN"] = "metrics-token"
	e["DOCFABRIC_METRICS_DB_CACHE_TTL"] = "30s"
	cfg, err = LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("LoadConfig with metrics failed: %v", err)
	}
	if !cfg.Metrics.Enabled() || cfg.Metrics.Addr != "0.0.0.0:9090" || cfg.Metrics.Token != "metrics-token" || cfg.Metrics.DBCacheTTL != 30*time.Second {
		t.Fatalf("unexpected metrics config: %+v", cfg.Metrics)
	}

	e["DOCFABRIC_METRICS_ADDR"] = ":8080"
	if _, err := LoadConfig(e.getenv); err == nil || !strings.Contains(err.Error(), "must not reuse") {
		t.Fatalf("metrics addr reusing main server port accepted: %v", err)
	}
}

type failingUsageWriter struct{ calls int }

func (w *failingUsageWriter) Record(context.Context, ai.UsageEvent) error {
	w.calls++
	return errors.New("db write failed")
}

func TestAIUsageRecorderCountsBeforePersistenceFailure(t *testing.T) {
	metrics := NewServerMetrics(observability.NewRegistry())
	writer := &failingUsageWriter{}
	recorder := NewAIUsageRecorder(writer, metrics)
	err := recorder.Record(context.Background(), ai.UsageEvent{
		Feature: "translate_variant", Status: ai.UsageStatusRateLimited, PromptTokens: 10, CompletionTokens: 4,
	})
	if err == nil || writer.calls != 1 {
		t.Fatalf("expected writer failure, err=%v calls=%d", err, writer.calls)
	}
	families, gatherErr := metrics.Registry().Gather()
	if gatherErr != nil {
		t.Fatalf("Gather: %v", gatherErr)
	}
	if got := metricValueWithLabels(t, families, "docfabric_server_ai_requests_total", map[string]string{"feature": "translate_variant", "status": "rate_limited"}); got != 1 {
		t.Fatalf("ai_requests_total = %v, want 1", got)
	}
	if got := metricValueWithLabels(t, families, "docfabric_server_ai_tokens_total", map[string]string{"feature": "translate_variant", "direction": "completion"}); got != 4 {
		t.Fatalf("ai_tokens_total completion = %v, want 4", got)
	}
}

func assertNoForbiddenLabels(t *testing.T, family *dto.MetricFamily) {
	t.Helper()
	for _, metric := range family.Metric {
		for _, label := range metric.Label {
			if forbiddenHighCardinalityLabels[label.GetName()] {
				t.Fatalf("metric %s uses forbidden high-cardinality label %q", family.GetName(), label.GetName())
			}
		}
	}
}

func labelsOf(metric *dto.Metric) map[string]string {
	out := make(map[string]string, len(metric.Label))
	for _, label := range metric.Label {
		out[label.GetName()] = label.GetValue()
	}
	return out
}

func metricValue(t *testing.T, families []*dto.MetricFamily, name string, _ map[string]string) float64 {
	t.Helper()
	return metricValueWithLabels(t, families, name, nil)
}

func metricValueWithLabels(t *testing.T, families []*dto.MetricFamily, name string, want map[string]string) float64 {
	t.Helper()
	for _, family := range families {
		if family.GetName() != name {
			continue
		}
		for _, metric := range family.Metric {
			labels := labelsOf(metric)
			matched := true
			for k, v := range want {
				if labels[k] != v {
					matched = false
					break
				}
			}
			if !matched {
				continue
			}
			switch {
			case metric.Counter != nil:
				return metric.Counter.GetValue()
			case metric.Gauge != nil:
				return metric.Gauge.GetValue()
			}
		}
	}
	t.Fatalf("metric %s with labels %v not found", name, want)
	return 0
}
