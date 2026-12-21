package worker

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"
	dto "github.com/prometheus/client_model/go"

	"github.com/jacktea/DocFabric/backend/internal/observability"
)

var workerForbiddenLabels = map[string]bool{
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
}

func TestWorkerMetricNamesLabelsAndSnapshotCache(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	var fetches atomic.Int32
	fetcher := func(context.Context) (WorkerDBSnapshot, error) {
		fetches.Add(1)
		return WorkerDBSnapshot{
			OutboxPendingProjection:    3,
			OutboxOldestAgeProjection:  12.5,
			OutboxDLQProjection:        1,
			OutboxPendingHeavy:         2,
			OutboxOldestAgeHeavy:       4,
			OutboxDLQHeavy:             7,
			WebhookPending:             5,
			WebhookDead:                6,
			LockWaiters:                1,
			AIUsagePromptTokens24h:     100,
			AIUsageCompletionTokens24h: 50,
			CollectorErrors:            []string{"lock_waiters"},
		}, nil
	}
	reg := observability.NewRegistry()
	metrics := newWorkerMetricsWithFetcher(reg, fetcher, 15*time.Second, func() time.Time { return now })

	metrics.RecordOutboxOutcome(CoreChangeEventType, "succeeded", 25*time.Millisecond)
	metrics.RecordOutboxOutcome("prj_secret_123", "weird", time.Millisecond)
	metrics.RecordLeaseFenced("outbox")
	metrics.RecordLeaseFenced("transfer_job")
	metrics.RecordWebhookDelivery("slack", "succeeded", 40*time.Millisecond)
	metrics.RecordWebhookDelivery("http://evil.example/hook", "retried", time.Millisecond)
	metrics.RecordPublicationBuild("succeeded", 120*time.Millisecond)
	metrics.RecordPublicationBuild("failed", time.Second)
	metrics.RecordAIJob("succeeded")
	metrics.RecordTransferJob("import", "succeeded")

	families, err := reg.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	if fetches.Load() != 1 {
		t.Fatalf("first gather fetches = %d, want 1", fetches.Load())
	}
	expected := []string{
		"docfabric_worker_outbox_events_pending",
		"docfabric_worker_outbox_oldest_pending_age_seconds",
		"docfabric_worker_outbox_dlq_events",
		"docfabric_worker_outbox_events_processed_total",
		"docfabric_worker_outbox_event_duration_seconds",
		"docfabric_worker_lease_fenced_total",
		"docfabric_worker_webhook_deliveries_pending",
		"docfabric_worker_webhook_deliveries_dead",
		"docfabric_worker_webhook_deliveries_total",
		"docfabric_worker_webhook_delivery_duration_seconds",
		"docfabric_worker_publication_builds_total",
		"docfabric_worker_publication_build_duration_seconds",
		"docfabric_worker_db_lock_waiters",
		"docfabric_worker_ai_jobs_total",
		"docfabric_worker_transfer_jobs_total",
		"docfabric_worker_ai_usage_tokens_24h",
		"docfabric_worker_db_collector_errors_total",
		"go_goroutines",
		"process_resident_memory_bytes",
	}
	names := map[string]bool{}
	for _, family := range families {
		names[family.GetName()] = true
		for _, metric := range family.Metric {
			for _, label := range metric.Label {
				if workerForbiddenLabels[label.GetName()] {
					t.Fatalf("metric %s uses forbidden high-cardinality label %q", family.GetName(), label.GetName())
				}
				if strings.Contains(label.GetValue(), "secret") || strings.Contains(label.GetValue(), "http://") || strings.Contains(label.GetValue(), "https://") {
					t.Fatalf("metric %s leaked high-cardinality value %q", family.GetName(), label.GetValue())
				}
			}
		}
	}
	for _, name := range expected {
		if !names[name] {
			t.Errorf("missing expected worker metric family %q", name)
		}
	}

	assertWorkerGauge(t, families, "docfabric_worker_outbox_events_pending", map[string]string{"partition": "projection"}, 3)
	assertWorkerGauge(t, families, "docfabric_worker_outbox_oldest_pending_age_seconds", map[string]string{"partition": "projection"}, 12.5)
	assertWorkerGauge(t, families, "docfabric_worker_outbox_dlq_events", map[string]string{"partition": "heavy"}, 7)
	assertWorkerGauge(t, families, "docfabric_worker_webhook_deliveries_pending", nil, 5)
	assertWorkerGauge(t, families, "docfabric_worker_webhook_deliveries_dead", nil, 6)
	assertWorkerGauge(t, families, "docfabric_worker_db_lock_waiters", nil, 1)
	assertWorkerGauge(t, families, "docfabric_worker_ai_usage_tokens_24h", map[string]string{"direction": "prompt"}, 100)
	assertWorkerGauge(t, families, "docfabric_worker_ai_usage_tokens_24h", map[string]string{"direction": "completion"}, 50)
	assertWorkerCounter(t, families, "docfabric_worker_db_collector_errors_total", map[string]string{"collector": "lock_waiters"}, 1)
	assertWorkerCounter(t, families, "docfabric_worker_outbox_events_processed_total",
		map[string]string{"event_type": CoreChangeEventType, "outcome": "succeeded"}, 1)
	assertWorkerCounter(t, families, "docfabric_worker_outbox_events_processed_total",
		map[string]string{"event_type": "other", "outcome": "other"}, 1)
	assertWorkerCounter(t, families, "docfabric_worker_lease_fenced_total",
		map[string]string{"loop": "outbox"}, 1)
	assertWorkerCounter(t, families, "docfabric_worker_webhook_deliveries_total",
		map[string]string{"channel": "slack", "outcome": "succeeded"}, 1)
	assertWorkerCounter(t, families, "docfabric_worker_webhook_deliveries_total",
		map[string]string{"channel": "other", "outcome": "retried"}, 1)
	assertWorkerCounter(t, families, "docfabric_worker_publication_builds_total",
		map[string]string{"outcome": "failed"}, 1)
	assertWorkerCounter(t, families, "docfabric_worker_ai_jobs_total",
		map[string]string{"status": "succeeded"}, 1)
	assertWorkerCounter(t, families, "docfabric_worker_transfer_jobs_total",
		map[string]string{"direction": "import", "status": "succeeded"}, 1)

	// Second gather within TTL must reuse the cached DB snapshot.
	if _, err := reg.Gather(); err != nil {
		t.Fatalf("second Gather: %v", err)
	}
	if fetches.Load() != 1 {
		t.Fatalf("second gather within TTL fetched DB: %d", fetches.Load())
	}
	now = now.Add(16 * time.Second)
	if _, err := reg.Gather(); err != nil {
		t.Fatalf("third Gather: %v", err)
	}
	if fetches.Load() != 2 {
		t.Fatalf("gather after TTL fetches = %d, want 2", fetches.Load())
	}
	assertWorkerCounter(t, families, "docfabric_worker_db_collector_errors_total", map[string]string{"collector": "lock_waiters"}, 1)
}

func TestWorkerDBSnapshotCollectorDoesNotDoubleCountCachedErrors(t *testing.T) {
	now := time.Date(2026, 12, 21, 2, 0, 0, 0, time.UTC)
	var fetches atomic.Int32
	fetcher := func(context.Context) (WorkerDBSnapshot, error) {
		fetches.Add(1)
		return WorkerDBSnapshot{CollectorErrors: []string{"lock_waiters"}}, errors.New("db down")
	}
	reg := observability.NewRegistry()
	_ = newWorkerMetricsWithFetcher(reg, fetcher, 15*time.Second, func() time.Time { return now })

	families, err := reg.Gather()
	if err != nil {
		t.Fatalf("first Gather: %v", err)
	}
	assertWorkerCounter(t, families, "docfabric_worker_db_collector_errors_total", map[string]string{"collector": "snapshot"}, 1)
	assertWorkerCounter(t, families, "docfabric_worker_db_collector_errors_total", map[string]string{"collector": "lock_waiters"}, 1)

	// Cached hit within TTL must not increment collector error counters again.
	families, err = reg.Gather()
	if err != nil {
		t.Fatalf("second Gather: %v", err)
	}
	if fetches.Load() != 1 {
		t.Fatalf("fetches within TTL = %d, want 1", fetches.Load())
	}
	assertWorkerCounter(t, families, "docfabric_worker_db_collector_errors_total", map[string]string{"collector": "snapshot"}, 1)
	assertWorkerCounter(t, families, "docfabric_worker_db_collector_errors_total", map[string]string{"collector": "lock_waiters"}, 1)

	// After TTL expires, the new fetch increments error counters once more.
	now = now.Add(16 * time.Second)
	families, err = reg.Gather()
	if err != nil {
		t.Fatalf("third Gather: %v", err)
	}
	if fetches.Load() != 2 {
		t.Fatalf("fetches after TTL = %d, want 2", fetches.Load())
	}
	assertWorkerCounter(t, families, "docfabric_worker_db_collector_errors_total", map[string]string{"collector": "snapshot"}, 2)
	assertWorkerCounter(t, families, "docfabric_worker_db_collector_errors_total", map[string]string{"collector": "lock_waiters"}, 2)
}

func TestOutboxDLQSnapshotFilterMatchesSpec(t *testing.T) {
	if !strings.Contains(outboxDLQSnapshotSQL, "WHERE processed_at IS NULL AND discarded_at IS NULL AND attempts >= $1") {
		t.Fatalf("DLQ SQL must use exact filter, got %q", outboxDLQSnapshotSQL)
	}
	if strings.Contains(outboxDLQSnapshotSQL, "max_attempts") {
		t.Fatalf("outbox_events has no max_attempts column; filter must use worker config budget")
	}
	if !strings.Contains(outboxPendingSnapshotSQL, "processed_at IS NULL AND discarded_at IS NULL AND attempts < $1") {
		t.Fatalf("pending SQL must exclude dead letters and discarded rows, got %q", outboxPendingSnapshotSQL)
	}
	if !strings.Contains(heavyOutboxSQLPredicate, "ai.job.v1") ||
		!strings.Contains(heavyOutboxSQLPredicate, "transfer.job.v1") ||
		!strings.Contains(heavyOutboxSQLPredicate, "publication-build-create") {
		t.Fatalf("heavy predicate incomplete: %s", heavyOutboxSQLPredicate)
	}
	if !strings.Contains(lockWaitersSnapshotSQL, "pg_stat_activity") ||
		strings.Contains(lockWaitersSnapshotSQL, "pg_advisory") {
		t.Fatalf("lock waiters query must be a single short pg_stat_activity read: %s", lockWaitersSnapshotSQL)
	}
}

func TestWorkerProcessOneRecordsOutcomesAndLeaseFencing(t *testing.T) {
	t.Run("succeeded", func(t *testing.T) {
		metrics := NewWorkerMetrics(nil, Config{MaxAttempts: 3}, nil)
		w := New(&fakeWorkerPool{}, Config{MaxAttempts: 3, RetryBackoff: time.Millisecond}, NewLogger("error"), map[string]Handler{
			ProbeEventType: ProbeHandler(NewLogger("error")),
		}).WithMetrics(metrics)
		claimed, err := w.ProcessOne(context.Background())
		if err != nil || !claimed {
			t.Fatalf("ProcessOne = (%v, %v)", claimed, err)
		}
		if got := testutil.ToFloat64(metrics.outboxProcessed.WithLabelValues(ProbeEventType, "succeeded")); got != 1 {
			t.Fatalf("succeeded counter = %v, want 1", got)
		}
	})

	t.Run("retried", func(t *testing.T) {
		metrics := NewWorkerMetrics(nil, Config{MaxAttempts: 3}, nil)
		w := New(&fakeWorkerPool{}, Config{MaxAttempts: 3, RetryBackoff: time.Millisecond}, NewLogger("error"), map[string]Handler{
			ProbeEventType: func(context.Context, Event) error { return errors.New("boom") },
		}).WithMetrics(metrics)
		if _, err := w.ProcessOne(context.Background()); err != nil {
			t.Fatalf("ProcessOne: %v", err)
		}
		if got := testutil.ToFloat64(metrics.outboxProcessed.WithLabelValues(ProbeEventType, "retried")); got != 1 {
			t.Fatalf("retried counter = %v, want 1", got)
		}
	})

	t.Run("dead lettered", func(t *testing.T) {
		metrics := NewWorkerMetrics(nil, Config{MaxAttempts: 1}, nil)
		w := New(&fakeWorkerPool{}, Config{MaxAttempts: 1, RetryBackoff: time.Millisecond}, NewLogger("error"), map[string]Handler{
			ProbeEventType: func(context.Context, Event) error { return errors.New("boom") },
		}).WithMetrics(metrics)
		if _, err := w.ProcessOne(context.Background()); err != nil {
			t.Fatalf("ProcessOne: %v", err)
		}
		if got := testutil.ToFloat64(metrics.outboxProcessed.WithLabelValues(ProbeEventType, "dead_lettered")); got != 1 {
			t.Fatalf("dead_lettered counter = %v, want 1", got)
		}
	})

	t.Run("cancelled", func(t *testing.T) {
		metrics := NewWorkerMetrics(nil, Config{MaxAttempts: 3}, nil)
		ctx, cancel := context.WithCancel(context.Background())
		w := New(&fakeWorkerPool{}, Config{MaxAttempts: 3, RetryBackoff: time.Millisecond}, NewLogger("error"), map[string]Handler{
			ProbeEventType: func(context.Context, Event) error {
				cancel()
				return ctx.Err()
			},
		}).WithMetrics(metrics)
		if _, err := w.ProcessOne(ctx); err != nil {
			t.Fatalf("ProcessOne: %v", err)
		}
		if got := testutil.ToFloat64(metrics.outboxProcessed.WithLabelValues(ProbeEventType, "cancelled")); got != 1 {
			t.Fatalf("cancelled counter = %v, want 1", got)
		}
	})
}

func TestWorkerConfigMetrics(t *testing.T) {
	base := []string{
		"PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key",
	}
	cfg, err := LoadConfig(env(base...))
	if err != nil {
		t.Fatalf("LoadConfig defaults: %v", err)
	}
	if cfg.Metrics.Enabled() {
		t.Fatalf("worker metrics must be disabled by default")
	}
	cfg, err = LoadConfig(env(append(base,
		"DOCFABRIC_METRICS_ADDR", "0.0.0.0:9091",
		"DOCFABRIC_METRICS_TOKEN", "tok",
		"DOCFABRIC_METRICS_DB_CACHE_TTL", "15s",
	)...))
	if err != nil {
		t.Fatalf("LoadConfig metrics: %v", err)
	}
	if !cfg.Metrics.Enabled() || cfg.Metrics.Addr != "0.0.0.0:9091" || cfg.Metrics.Token != "tok" {
		t.Fatalf("unexpected worker metrics config: %+v", cfg.Metrics)
	}
	if _, err := LoadConfig(env(append(base, "DOCFABRIC_METRICS_ADDR", "bad")...)); err == nil {
		t.Fatalf("invalid metrics addr accepted")
	}
}

func TestPostgresSnapshotFetcherDegradesWithoutPool(t *testing.T) {
	snap, err := NewPostgresSnapshotFetcher(nil, 5).Fetch(context.Background())
	if err != nil {
		t.Fatalf("nil pool fetch error = %v, want graceful snapshot", err)
	}
	if len(snap.CollectorErrors) != 1 || snap.CollectorErrors[0] != "snapshot" {
		t.Fatalf("collector errors = %v, want [snapshot]", snap.CollectorErrors)
	}
}

func assertWorkerGauge(t *testing.T, families []*dto.MetricFamily, name string, wantLabels map[string]string, want float64) {
	t.Helper()
	for _, family := range families {
		if family.GetName() != name {
			continue
		}
		for _, metric := range family.Metric {
			if !workerLabelsMatch(metric, wantLabels) || metric.Gauge == nil {
				continue
			}
			if metric.Gauge.GetValue() != want {
				t.Fatalf("%s%v = %v, want %v", name, wantLabels, metric.Gauge.GetValue(), want)
			}
			return
		}
	}
	t.Fatalf("gauge %s%v not found", name, wantLabels)
}

func assertWorkerCounter(t *testing.T, families []*dto.MetricFamily, name string, wantLabels map[string]string, want float64) {
	t.Helper()
	for _, family := range families {
		if family.GetName() != name {
			continue
		}
		for _, metric := range family.Metric {
			if !workerLabelsMatch(metric, wantLabels) || metric.Counter == nil {
				continue
			}
			if metric.Counter.GetValue() != want {
				t.Fatalf("%s%v = %v, want %v", name, wantLabels, metric.Counter.GetValue(), want)
			}
			return
		}
	}
	t.Fatalf("counter %s%v not found", name, wantLabels)
}

func workerLabelsMatch(metric *dto.Metric, want map[string]string) bool {
	got := map[string]string{}
	for _, label := range metric.Label {
		got[label.GetName()] = label.GetValue()
	}
	for k, v := range want {
		if got[k] != v {
			return false
		}
	}
	return true
}
