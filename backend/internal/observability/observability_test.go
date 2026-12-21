package observability

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/prometheus/client_golang/prometheus"
)

func TestLoadConfigDefaultsAndOverrides(t *testing.T) {
	cfg, err := LoadConfig(func(string) (string, bool) { return "", false })
	if err != nil {
		t.Fatalf("LoadConfig(defaults) failed: %v", err)
	}
	if cfg.Enabled() || cfg.Addr != "" || cfg.Token != "" || cfg.DBCacheTTL != DefaultMetricsDBCacheTTL {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}

	values := map[string]string{
		EnvMetricsAddr:       "0.0.0.0:9090",
		EnvMetricsToken:      "secret-token",
		EnvMetricsDBCacheTTL: "30s",
	}
	cfg, err = LoadConfig(func(name string) (string, bool) {
		v, ok := values[name]
		return v, ok
	})
	if err != nil {
		t.Fatalf("LoadConfig(overrides) failed: %v", err)
	}
	if !cfg.Enabled() || cfg.Addr != "0.0.0.0:9090" || cfg.Token != "secret-token" || cfg.DBCacheTTL != 30*time.Second {
		t.Fatalf("unexpected overrides: %+v", cfg)
	}
}

func TestLoadConfigRejectsInvalidValues(t *testing.T) {
	cases := []struct {
		name string
		env  map[string]string
		want string
	}{
		{"bad addr", map[string]string{EnvMetricsAddr: "not-an-address"}, EnvMetricsAddr},
		{"bad port", map[string]string{EnvMetricsAddr: "127.0.0.1:70000"}, EnvMetricsAddr},
		{"bad ttl syntax", map[string]string{EnvMetricsDBCacheTTL: "soon"}, EnvMetricsDBCacheTTL},
		{"ttl too small", map[string]string{EnvMetricsDBCacheTTL: "2s"}, EnvMetricsDBCacheTTL},
		{"ttl too large", map[string]string{EnvMetricsDBCacheTTL: "10m"}, EnvMetricsDBCacheTTL},
		{"token whitespace", map[string]string{EnvMetricsToken: "two words"}, EnvMetricsToken},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := LoadConfig(func(name string) (string, bool) {
				v, ok := tc.env[name]
				return v, ok
			})
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %v, want mention of %s", err, tc.want)
			}
		})
	}
}

func TestHandlerIsolationAuthAndExposition(t *testing.T) {
	reg := prometheus.NewRegistry()
	gauge := prometheus.NewGauge(prometheus.GaugeOpts{Name: "example_metric", Help: "example"})
	reg.MustRegister(gauge)
	gauge.Set(42)

	handler := Handler(Config{Token: "s3cret"}, reg)

	t.Run("missing token 401", func(t *testing.T) {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("status = %d, want 401", rec.Code)
		}
		if got := rec.Header().Get("WWW-Authenticate"); got != "Bearer" {
			t.Fatalf("WWW-Authenticate = %q, want Bearer", got)
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("Cache-Control = %q, want no-store", got)
		}
	})

	t.Run("wrong token 401", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
		req.Header.Set("Authorization", "Bearer wrong")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("status = %d, want 401", rec.Code)
		}
	})

	t.Run("correct token 200 exposition", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/metrics", nil)
		req.Header.Set("Authorization", "Bearer s3cret")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("Cache-Control = %q, want no-store", got)
		}
		if got := rec.Header().Get("Content-Type"); !strings.HasPrefix(got, "text/plain; version=0.0.4") {
			t.Fatalf("Content-Type = %q, want Prometheus 0.0.4 text", got)
		}
		body := rec.Body.String()
		if !strings.Contains(body, "# TYPE example_metric gauge") || !strings.Contains(body, "example_metric 42") {
			t.Fatalf("exposition body missing metric: %q", body)
		}
	})

	t.Run("HEAD returns no body", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodHead, "/metrics", nil)
		req.Header.Set("Authorization", "Bearer s3cret")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if rec.Body.Len() != 0 {
			t.Fatalf("HEAD body length = %d, want 0", rec.Body.Len())
		}
	})

	t.Run("other path 404 even with token", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/debug", nil)
		req.Header.Set("Authorization", "Bearer s3cret")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("status = %d, want 404", rec.Code)
		}
	})

	t.Run("other method 405", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/metrics", nil)
		req.Header.Set("Authorization", "Bearer s3cret")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("status = %d, want 405", rec.Code)
		}
		if got := rec.Header().Get("Allow"); got != "GET, HEAD" {
			t.Fatalf("Allow = %q, want GET, HEAD", got)
		}
	})
}

func TestStartMetricsServerDisabledAndEnabled(t *testing.T) {
	disabled, err := StartMetricsServer(Config{}, prometheus.NewRegistry(), nil)
	if err != nil || disabled != nil {
		t.Fatalf("disabled StartMetricsServer = (%v, %v), want (nil, nil)", disabled, err)
	}

	reg := prometheus.NewRegistry()
	reg.MustRegister(prometheus.NewGaugeFunc(prometheus.GaugeOpts{Name: "test_up", Help: "up"}, func() float64 { return 1 }))
	srv, err := StartMetricsServer(Config{Addr: "127.0.0.1:0", Token: "tok"}, reg, nil)
	if err != nil {
		t.Fatalf("StartMetricsServer failed: %v", err)
	}
	defer func() { _ = srv.Shutdown(context.Background()) }()
	req, _ := http.NewRequest(http.MethodGet, "http://"+srv.Addr()+"/metrics", nil)
	req.Header.Set("Authorization", "Bearer tok")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET metrics: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "test_up 1") {
		t.Fatalf("metrics response = %d %q", resp.StatusCode, string(body))
	}
}

func TestSnapshotCacheTTL(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	cache := NewSnapshotCache[int](15 * time.Second).SetClock(func() time.Time { return now })
	var calls atomic.Int32
	fetch := func(context.Context) (int, error) {
		return int(calls.Add(1)), nil
	}
	value, cached, err := cache.Get(context.Background(), fetch)
	if err != nil || cached || value != 1 {
		t.Fatalf("first Get = (%d, %v, %v), want (1, false, nil)", value, cached, err)
	}
	value, cached, err = cache.Get(context.Background(), fetch)
	if err != nil || !cached || value != 1 || calls.Load() != 1 {
		t.Fatalf("second Get = (%d, %v, %v) calls=%d, want cached without query", value, cached, err, calls.Load())
	}
	now = now.Add(16 * time.Second)
	value, cached, err = cache.Get(context.Background(), fetch)
	if err != nil || cached || value != 2 || calls.Load() != 2 {
		t.Fatalf("after TTL = (%d, %v, %v) calls=%d, want refresh", value, cached, err, calls.Load())
	}
}

func TestSnapshotCacheCachesErrorsForTTL(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	cache := NewSnapshotCache[int](15 * time.Second).SetClock(func() time.Time { return now })
	var calls atomic.Int32
	boom := errors.New("db down")
	fetch := func(context.Context) (int, error) {
		calls.Add(1)
		return 0, boom
	}
	if _, _, err := cache.Get(context.Background(), fetch); !errors.Is(err, boom) {
		t.Fatalf("first error = %v", err)
	}
	if _, cached, err := cache.Get(context.Background(), fetch); !cached || !errors.Is(err, boom) {
		t.Fatalf("second Get cached=%v err=%v", cached, err)
	}
	if calls.Load() != 1 {
		t.Fatalf("fetch calls = %d, want 1", calls.Load())
	}
}

func TestNormalizeSQLStateClosedEnum(t *testing.T) {
	cases := map[string]string{
		"55P03": "55P03",
		"40p01": "40P01",
		"57014": "57014",
		"08006": "08xxx",
		"08003": "08xxx",
		"23505": "other",
		"":      "other",
	}
	for input, want := range cases {
		if got := NormalizeSQLState(input); got != want {
			t.Fatalf("NormalizeSQLState(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestSQLStateTracerRecordsErrorsOnly(t *testing.T) {
	var got []string
	tracer := NewSQLStateTracer(func(code string) { got = append(got, code) })
	tracer.TraceQueryEnd(context.Background(), nil, pgx.TraceQueryEndData{})
	if len(got) != 0 {
		t.Fatalf("nil err recorded %v", got)
	}
	tracer.TraceQueryEnd(context.Background(), nil, pgx.TraceQueryEndData{
		Err: fmt.Errorf("wrapped: %w", &pgconn.PgError{Code: "40P01"}),
	})
	tracer.TraceBatchQuery(context.Background(), nil, pgx.TraceBatchQueryData{
		Err: &pgconn.PgError{Code: "55P03"},
	})
	if len(got) != 2 || got[0] != "40P01" || got[1] != "55P03" {
		t.Fatalf("recorded sqlstates = %v, want [40P01 55P03]", got)
	}
	if code := SQLStateFromError(errors.New("plain")); code != "other" {
		t.Fatalf("plain error SQLState = %q, want other", code)
	}
}

func TestDBPoolCollectorGauges(t *testing.T) {
	reg := prometheus.NewRegistry()
	reg.MustRegister(NewDBPoolCollector("docfabric_server", func() DBPoolStat {
		return DBPoolStat{
			TotalConns:      10,
			AcquiredConns:   4,
			IdleConns:       6,
			MaxConns:        20,
			AcquireDuration: 1500 * time.Millisecond,
		}
	}))
	families, err := reg.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	want := map[string]float64{
		"docfabric_server_db_pool_total_conns":              10,
		"docfabric_server_db_pool_acquired_conns":           4,
		"docfabric_server_db_pool_idle_conns":               6,
		"docfabric_server_db_pool_max_conns":                20,
		"docfabric_server_db_pool_acquire_duration_seconds": 1.5,
	}
	found := map[string]float64{}
	for _, family := range families {
		if len(family.Metric) > 0 && family.Metric[0].Gauge != nil {
			found[family.GetName()] = family.Metric[0].Gauge.GetValue()
		}
	}
	for name, value := range want {
		if found[name] != value {
			t.Errorf("%s = %v, want %v", name, found[name], value)
		}
	}
}

func TestNewRegistryExposesGoAndProcessMetrics(t *testing.T) {
	reg := NewRegistry()
	reg.MustRegister(prometheus.NewGaugeFunc(prometheus.GaugeOpts{Name: "probe_up", Help: "up"}, func() float64 { return 1 }))
	families, err := reg.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	names := map[string]bool{}
	for _, f := range families {
		names[f.GetName()] = true
	}
	if !names["probe_up"] || !names["go_goroutines"] {
		t.Fatalf("registry families missing expected metrics: %v", names)
	}
}
