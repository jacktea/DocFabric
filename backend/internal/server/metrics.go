package server

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/observability"
)

// ServerMetrics owns the isolated Prometheus registry and every
// docfabric_server_* metric family defined in Spec §4.2.
type ServerMetrics struct {
	registry *prometheus.Registry

	httpRequestsTotal    *prometheus.CounterVec
	httpRequestDuration  *prometheus.HistogramVec
	httpRequestsInFlight prometheus.Gauge
	dbErrorsTotal        *prometheus.CounterVec
	aiRequestsTotal      *prometheus.CounterVec
	aiTokensTotal        *prometheus.CounterVec
}

var serverHTTPDurationBuckets = []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}

var serverAIFeatures = []string{
	"authoring",
	"rag_admin",
	"rag_reader",
	"translate_variant",
	"faq",
	"guide",
	"other",
}

var serverAIStatuses = []string{"succeeded", "failed", "rate_limited", "cancelled"}

// NewServerMetrics creates and registers all server metric families on reg.
// A nil registry creates a fresh isolated registry with Go/process collectors.
func NewServerMetrics(reg *prometheus.Registry) *ServerMetrics {
	if reg == nil {
		reg = observability.NewRegistry()
	}
	m := &ServerMetrics{
		registry: reg,
		httpRequestsTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "docfabric_server_http_requests_total",
			Help: "Total HTTP requests by normalized method, route template and status class.",
		}, []string{"method", "route", "status_class"}),
		httpRequestDuration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name:    "docfabric_server_http_request_duration_seconds",
			Help:    "HTTP request duration in seconds by normalized method and route template.",
			Buckets: serverHTTPDurationBuckets,
		}, []string{"method", "route"}),
		httpRequestsInFlight: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "docfabric_server_http_requests_in_flight",
			Help: "Number of HTTP requests currently being served.",
		}),
		dbErrorsTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "docfabric_server_db_errors_total",
			Help: "PostgreSQL query errors by closed SQLSTATE enum.",
		}, []string{"sqlstate"}),
		aiRequestsTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "docfabric_server_ai_requests_total",
			Help: "AI requests by closed feature enum and runtime status.",
		}, []string{"feature", "status"}),
		aiTokensTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "docfabric_server_ai_tokens_total",
			Help: "AI token usage by closed feature enum and direction.",
		}, []string{"feature", "direction"}),
	}
	reg.MustRegister(
		m.httpRequestsTotal,
		m.httpRequestDuration,
		m.httpRequestsInFlight,
		m.dbErrorsTotal,
		m.aiRequestsTotal,
		m.aiTokensTotal,
	)
	for _, sqlstate := range []string{
		observability.SQLStateLockNotAvailable,
		observability.SQLStateDeadlockDetected,
		observability.SQLStateQueryCanceled,
		observability.SQLStateConnectionClass,
		observability.SQLStateOther,
	} {
		m.dbErrorsTotal.WithLabelValues(sqlstate).Add(0)
	}
	for _, feature := range serverAIFeatures {
		for _, status := range serverAIStatuses {
			m.aiRequestsTotal.WithLabelValues(feature, status).Add(0)
		}
		m.aiTokensTotal.WithLabelValues(feature, "prompt").Add(0)
		m.aiTokensTotal.WithLabelValues(feature, "completion").Add(0)
	}
	return m
}

// Registry exposes the process registry for the isolated metrics listener.
func (m *ServerMetrics) Registry() *prometheus.Registry {
	if m == nil {
		return nil
	}
	return m.registry
}

// RegisterDBPool attaches the pgxpool.Stat() gauge collector.
func (m *ServerMetrics) RegisterDBPool(pool *pgxpool.Pool) {
	if m == nil || pool == nil {
		return
	}
	m.RegisterDBPoolStats(func() observability.DBPoolStat {
		stat := pool.Stat()
		return observability.DBPoolStat{
			TotalConns:      stat.TotalConns(),
			AcquiredConns:   stat.AcquiredConns(),
			IdleConns:       stat.IdleConns(),
			MaxConns:        stat.MaxConns(),
			AcquireDuration: stat.AcquireDuration(),
		}
	})
}

// RegisterDBPoolStats attaches a custom pool stat provider (also used by tests).
func (m *ServerMetrics) RegisterDBPoolStats(stat func() observability.DBPoolStat) {
	if m == nil || m.registry == nil {
		return
	}
	m.registry.MustRegister(observability.NewDBPoolCollector("docfabric_server", stat))
}

// RecordDBError increments db_errors_total with the normalized SQLSTATE.
func (m *ServerMetrics) RecordDBError(sqlstate string) {
	if m == nil {
		return
	}
	m.dbErrorsTotal.WithLabelValues(observability.NormalizeSQLState(sqlstate)).Inc()
}

// RecordDBErrorErr extracts and records the SQLSTATE of a PostgreSQL error.
func (m *ServerMetrics) RecordDBErrorErr(err error) {
	if m == nil || err == nil {
		return
	}
	m.dbErrorsTotal.WithLabelValues(observability.SQLStateFromError(err)).Inc()
}

// RecordHTTP records one completed HTTP request.
func (m *ServerMetrics) RecordHTTP(method, route string, status int, duration time.Duration) {
	if m == nil {
		return
	}
	method = normalizeHTTPMethod(method)
	route = normalizeRouteLabel(route)
	statusClass := statusClassLabel(status)
	m.httpRequestsTotal.WithLabelValues(method, route, statusClass).Inc()
	if duration < 0 {
		duration = 0
	}
	m.httpRequestDuration.WithLabelValues(method, route).Observe(duration.Seconds())
}

// RecordAIUsage increments runtime AI request and token counters.
func (m *ServerMetrics) RecordAIUsage(event ai.UsageEvent) {
	if m == nil {
		return
	}
	feature := normalizeAIFeature(event.Feature)
	status := normalizeAIStatus(string(event.Status))
	m.aiRequestsTotal.WithLabelValues(feature, status).Inc()
	if event.PromptTokens > 0 {
		m.aiTokensTotal.WithLabelValues(feature, "prompt").Add(float64(event.PromptTokens))
	}
	if event.CompletionTokens > 0 {
		m.aiTokensTotal.WithLabelValues(feature, "completion").Add(float64(event.CompletionTokens))
	}
}

func normalizeHTTPMethod(method string) string {
	switch strings.ToUpper(strings.TrimSpace(method)) {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodHead, http.MethodOptions:
		return strings.ToUpper(strings.TrimSpace(method))
	default:
		return "OTHER"
	}
}

func statusClassLabel(status int) string {
	switch {
	case status >= 100 && status <= 199:
		return "1xx"
	case status >= 200 && status <= 299:
		return "2xx"
	case status >= 300 && status <= 399:
		return "3xx"
	case status >= 400 && status <= 499:
		return "4xx"
	case status >= 500 && status <= 599:
		return "5xx"
	default:
		return "other"
	}
}

func normalizeAIFeature(feature string) string {
	feature = strings.ToLower(strings.TrimSpace(feature))
	switch feature {
	case "authoring", "rag_admin", "rag_reader", "translate_variant", "faq", "guide":
		return feature
	default:
		return "other"
	}
}

func normalizeAIStatus(status string) string {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "succeeded", "failed", "rate_limited", "cancelled":
		return strings.ToLower(strings.TrimSpace(status))
	default:
		return "failed"
	}
}

func normalizeRouteLabel(route string) string {
	route = strings.TrimSpace(route)
	if route == "" {
		return "other"
	}
	if len(route) > 256 {
		route = route[:256]
	}
	return route
}

type routeCaptureKeyType struct{}

var routeCaptureKey = routeCaptureKeyType{}

type routeCapture struct {
	mu    sync.Mutex
	route string
}

func (c *routeCapture) set(route string) {
	if c == nil || route == "" {
		return
	}
	c.mu.Lock()
	c.route = route
	c.mu.Unlock()
}

func (c *routeCapture) get() string {
	if c == nil {
		return ""
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.route
}

func requestRouteTemplate(r *http.Request) string {
	if r == nil {
		return "other"
	}
	pattern := strings.TrimSpace(r.Pattern)
	if pattern != "" {
		// Go 1.22+ ServeMux patterns may carry a method and/or host prefix:
		// "GET /api/v1/projects/{projectId}" or "GET example.com/path".
		if space := strings.IndexByte(pattern, ' '); space >= 0 {
			pattern = strings.TrimSpace(pattern[space+1:])
		}
		if slash := strings.IndexByte(pattern, '/'); slash > 0 {
			pattern = pattern[slash:]
		}
		if pattern != "" {
			return normalizeRouteLabel(pattern)
		}
	}
	path := r.URL.Path
	switch {
	case path == "/healthz":
		return "/healthz"
	case path == "/readyz":
		return "/readyz"
	case path == "/admin":
		return "/admin"
	case strings.HasPrefix(path, "/admin/"):
		return "/admin/*"
	case path == "/mcp/v1":
		return "/mcp/v1"
	case path == "/api/v1" || strings.HasPrefix(path, "/api/v1/"):
		return "/api/v1/*"
	default:
		return "other"
	}
}

type metricsResponseWriter struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
}

func (w *metricsResponseWriter) WriteHeader(status int) {
	if w.wroteHeader {
		return
	}
	w.wroteHeader = true
	w.status = status
	w.ResponseWriter.WriteHeader(status)
}

func (w *metricsResponseWriter) Write(p []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	return w.ResponseWriter.Write(p)
}

func (w *metricsResponseWriter) Flush() {
	if flusher, ok := w.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func (w *metricsResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func metricsMiddleware(metrics *ServerMetrics, next http.Handler) http.Handler {
	if metrics == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		metrics.httpRequestsInFlight.Inc()
		defer metrics.httpRequestsInFlight.Dec()
		capture := &routeCapture{}
		r = r.WithContext(context.WithValue(r.Context(), routeCaptureKey, capture))
		writer := &metricsResponseWriter{ResponseWriter: w, status: http.StatusOK}
		defer func() {
			route := capture.get()
			if route == "" {
				route = requestRouteTemplate(r)
			}
			metrics.RecordHTTP(r.Method, route, writer.status, time.Since(started))
		}()
		next.ServeHTTP(writer, r)
	})
}

// coreRouteCaptureMiddleware runs inside each generated Core operation wrapper
// so the metrics label uses the exact OpenAPI route template.
func coreRouteCaptureMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if capture, ok := r.Context().Value(routeCaptureKey).(*routeCapture); ok {
			capture.set(requestRouteTemplate(r))
		}
		next.ServeHTTP(w, r)
	})
}

// aiUsageRecorder wraps an ai.UsageWriter and increments runtime counters
// before delegating persistence (the counters stay accurate even if the DB
// telemetry write fails).
type aiUsageRecorder struct {
	next    ai.UsageWriter
	metrics *ServerMetrics
}

// NewAIUsageRecorder builds the runtime AI usage instrumentation wrapper.
func NewAIUsageRecorder(next ai.UsageWriter, metrics *ServerMetrics) ai.UsageWriter {
	return &aiUsageRecorder{next: next, metrics: metrics}
}

func (r *aiUsageRecorder) Record(ctx context.Context, event ai.UsageEvent) error {
	if r.metrics != nil {
		r.metrics.RecordAIUsage(event)
	}
	if r.next == nil {
		return nil
	}
	return r.next.Record(ctx, event)
}

var (
	defaultServerMetricsOnce sync.Once
	defaultServerMetrics     *ServerMetrics
)

// DefaultServerMetrics is the process-wide metrics set used by the
// compatibility NewRouter constructor (tests and in-process callers).
func DefaultServerMetrics() *ServerMetrics {
	defaultServerMetricsOnce.Do(func() {
		defaultServerMetrics = NewServerMetrics(nil)
	})
	return defaultServerMetrics
}
