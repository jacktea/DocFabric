package worker

import (
	"context"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/jacktea/DocFabric/backend/internal/observability"
)

const (
	outboxPendingSnapshotSQL = `SELECT
  COUNT(*) FILTER (WHERE NOT (` + heavyOutboxSQLPredicate + `)),
  COALESCE(EXTRACT(EPOCH FROM (clock_timestamp() - MIN(occurred_at) FILTER (WHERE NOT (` + heavyOutboxSQLPredicate + `)))), 0),
  COUNT(*) FILTER (WHERE (` + heavyOutboxSQLPredicate + `)),
  COALESCE(EXTRACT(EPOCH FROM (clock_timestamp() - MIN(occurred_at) FILTER (WHERE (` + heavyOutboxSQLPredicate + `)))), 0)
FROM outbox_events
WHERE processed_at IS NULL AND discarded_at IS NULL AND attempts < $1`

	// outboxDLQSnapshotSQL uses the exact DLQ filter from Spec §4.2 and
	// migration 0019: processed_at IS NULL AND discarded_at IS NULL AND
	// attempts >= max_attempts (the worker's configured attempt budget).
	outboxDLQSnapshotSQL = `SELECT
  COUNT(*) FILTER (WHERE NOT (` + heavyOutboxSQLPredicate + `)),
  COUNT(*) FILTER (WHERE (` + heavyOutboxSQLPredicate + `))
FROM outbox_events
WHERE processed_at IS NULL AND discarded_at IS NULL AND attempts >= $1`

	webhookSnapshotSQL = `SELECT
  COUNT(*) FILTER (WHERE state = 'pending'),
  COUNT(*) FILTER (WHERE state = 'dead')
FROM webhook_deliveries`

	aiUsageSnapshotSQL = `SELECT
  COALESCE(SUM(prompt_tokens), 0),
  COALESCE(SUM(completion_tokens), 0)
FROM ai_usage_events
WHERE created_at >= clock_timestamp() - interval '24 hours'`

	// lockWaitersSnapshotSQL is a single short statement, compatible with
	// PgBouncer transaction pooling; failures degrade gracefully.
	lockWaitersSnapshotSQL = `SELECT COUNT(*) FROM pg_stat_activity
WHERE datname = current_database() AND wait_event_type = 'Lock'`
)

// WorkerDBSnapshot is the cached scrape-time snapshot of DB-backed gauge
// families. CollectorErrors lists graceful-degradation collector names.
type WorkerDBSnapshot struct {
	OutboxPendingProjection    float64
	OutboxOldestAgeProjection  float64
	OutboxDLQProjection        float64
	OutboxPendingHeavy         float64
	OutboxOldestAgeHeavy       float64
	OutboxDLQHeavy             float64
	WebhookPending             float64
	WebhookDead                float64
	LockWaiters                float64
	AIUsagePromptTokens24h     float64
	AIUsageCompletionTokens24h float64
	CollectorErrors            []string
}

// SnapshotFetcher loads one DB snapshot. Tests inject a fake fetcher.
type SnapshotFetcher func(ctx context.Context) (WorkerDBSnapshot, error)

// PostgresSnapshotFetcher executes short single-statement read queries through
// the pgxpool, so it works through PgBouncer transaction pooling without
// session-level state.
type PostgresSnapshotFetcher struct {
	pool        *pgxpool.Pool
	maxAttempts int
}

// NewPostgresSnapshotFetcher builds the production snapshot fetcher.
func NewPostgresSnapshotFetcher(pool *pgxpool.Pool, maxAttempts int) *PostgresSnapshotFetcher {
	if maxAttempts < 1 {
		maxAttempts = DefaultMaxAttempts
	}
	return &PostgresSnapshotFetcher{pool: pool, maxAttempts: maxAttempts}
}

// Fetch runs one short read per collector family and records individual
// failures instead of aborting the entire scrape.
func (f *PostgresSnapshotFetcher) Fetch(ctx context.Context) (WorkerDBSnapshot, error) {
	var snap WorkerDBSnapshot
	if f == nil || f.pool == nil {
		snap.CollectorErrors = []string{"snapshot"}
		return snap, nil
	}
	var pendingProjection, pendingHeavy int64
	var ageProjection, ageHeavy float64
	if err := f.pool.QueryRow(ctx, outboxPendingSnapshotSQL, f.maxAttempts).Scan(
		&pendingProjection, &ageProjection, &pendingHeavy, &ageHeavy,
	); err != nil {
		snap.CollectorErrors = append(snap.CollectorErrors, "outbox")
	} else {
		snap.OutboxPendingProjection = float64(pendingProjection)
		snap.OutboxOldestAgeProjection = maxFloat(ageProjection, 0)
		snap.OutboxPendingHeavy = float64(pendingHeavy)
		snap.OutboxOldestAgeHeavy = maxFloat(ageHeavy, 0)
	}
	var dlqProjection, dlqHeavy int64
	if err := f.pool.QueryRow(ctx, outboxDLQSnapshotSQL, f.maxAttempts).Scan(&dlqProjection, &dlqHeavy); err != nil {
		snap.CollectorErrors = append(snap.CollectorErrors, "outbox")
	} else {
		snap.OutboxDLQProjection = float64(dlqProjection)
		snap.OutboxDLQHeavy = float64(dlqHeavy)
	}
	var webhookPending, webhookDead int64
	if err := f.pool.QueryRow(ctx, webhookSnapshotSQL).Scan(&webhookPending, &webhookDead); err != nil {
		snap.CollectorErrors = append(snap.CollectorErrors, "webhook")
	} else {
		snap.WebhookPending = float64(webhookPending)
		snap.WebhookDead = float64(webhookDead)
	}
	var promptTokens, completionTokens int64
	if err := f.pool.QueryRow(ctx, aiUsageSnapshotSQL).Scan(&promptTokens, &completionTokens); err != nil {
		snap.CollectorErrors = append(snap.CollectorErrors, "ai_usage")
	} else {
		snap.AIUsagePromptTokens24h = float64(promptTokens)
		snap.AIUsageCompletionTokens24h = float64(completionTokens)
	}
	var lockWaiters int64
	if err := f.pool.QueryRow(ctx, lockWaitersSnapshotSQL).Scan(&lockWaiters); err != nil {
		// Graceful degradation: permissions or pooler quirks never fail a scrape.
		snap.CollectorErrors = append(snap.CollectorErrors, "lock_waiters")
	} else {
		snap.LockWaiters = float64(lockWaiters)
	}
	if ctx.Err() != nil {
		return snap, ctx.Err()
	}
	return snap, nil
}

func maxFloat(value float64, floor float64) float64 {
	if value < floor || value != value { // NaN guard
		return floor
	}
	return value
}

var (
	workerOutboxEventTypes = []string{
		CoreChangeEventType, AIJobEventType, TransferJobEventType, NotificationEventType, ProbeEventType, "other",
	}
	workerOutboxOutcomes   = []string{"succeeded", "retried", "dead_lettered", "cancelled", "other"}
	workerLeaseLoops       = []string{"outbox", "webhook", "ai_job", "transfer_job", "other"}
	workerWebhookChannels  = []string{"webhook", "feishu", "wecom", "dingtalk", "slack", "smtp", "other"}
	workerWebhookOutcomes  = []string{"succeeded", "retried", "dead_lettered", "cancelled", "other"}
	workerBuildOutcomes    = []string{"succeeded", "failed", "error", "other"}
	workerAIJobStatuses    = []string{"succeeded", "failed", "cancelled", "retried", "other"}
	workerTransferDirs     = []string{"import", "export", "other"}
	workerTransferStatuses = []string{"succeeded", "failed", "retried", "cancelled", "other"}
	workerCollectorNames   = []string{"outbox", "webhook", "ai_usage", "lock_waiters", "snapshot"}
)

// WorkerMetrics owns the isolated Prometheus registry and every
// docfabric_worker_* metric family defined in Spec §4.2.
type WorkerMetrics struct {
	registry *prometheus.Registry

	outboxProcessed   *prometheus.CounterVec
	outboxDuration    *prometheus.HistogramVec
	leaseFenced       *prometheus.CounterVec
	webhookTotal      *prometheus.CounterVec
	webhookDuration   *prometheus.HistogramVec
	buildTotal        *prometheus.CounterVec
	buildDuration     prometheus.Histogram
	aiJobsTotal       *prometheus.CounterVec
	transferJobsTotal *prometheus.CounterVec
	snapshotCollector *workerDBSnapshotCollector
	snapshotCache     *observability.SnapshotCache[WorkerDBSnapshot]
}

// NewWorkerMetrics creates and registers all worker metric families. Pool may
// be nil (tests) in which case no DB snapshot collector is attached.
func NewWorkerMetrics(reg *prometheus.Registry, cfg Config, pool *pgxpool.Pool) *WorkerMetrics {
	ttl := cfg.Metrics.DBCacheTTL
	if ttl <= 0 {
		ttl = observability.DefaultMetricsDBCacheTTL
	}
	var fetcher SnapshotFetcher
	if pool != nil {
		fetcher = NewPostgresSnapshotFetcher(pool, cfg.MaxAttempts).Fetch
	}
	return newWorkerMetricsWithFetcher(reg, fetcher, ttl, time.Now)
}

func newWorkerMetricsWithFetcher(reg *prometheus.Registry, fetcher SnapshotFetcher, ttl time.Duration, now func() time.Time) *WorkerMetrics {
	if reg == nil {
		reg = observability.NewRegistry()
	}
	m := &WorkerMetrics{
		registry: reg,
		outboxProcessed: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "docfabric_worker_outbox_events_processed_total",
			Help: "Outbox events processed by closed event_type and terminal outcome.",
		}, []string{"event_type", "outcome"}),
		outboxDuration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name:    "docfabric_worker_outbox_event_duration_seconds",
			Help:    "Outbox handler duration in seconds by event_type.",
			Buckets: []float64{0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 300},
		}, []string{"event_type"}),
		leaseFenced: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "docfabric_worker_lease_fenced_total",
			Help: "Lease fencing events per worker loop.",
		}, []string{"loop"}),
		webhookTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "docfabric_worker_webhook_deliveries_total",
			Help: "Webhook delivery attempts by channel and outcome.",
		}, []string{"channel", "outcome"}),
		webhookDuration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name:    "docfabric_worker_webhook_delivery_duration_seconds",
			Help:    "Webhook delivery duration in seconds by channel.",
			Buckets: []float64{0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30},
		}, []string{"channel"}),
		buildTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "docfabric_worker_publication_builds_total",
			Help: "Publication build terminal outcomes.",
		}, []string{"outcome"}),
		buildDuration: prometheus.NewHistogram(prometheus.HistogramOpts{
			Name:    "docfabric_worker_publication_build_duration_seconds",
			Help:    "Publication build duration in seconds.",
			Buckets: []float64{0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300},
		}),
		aiJobsTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "docfabric_worker_ai_jobs_total",
			Help: "Asynchronous AI jobs by runtime status.",
		}, []string{"status"}),
		transferJobsTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "docfabric_worker_transfer_jobs_total",
			Help: "Document transfer jobs by direction and runtime status.",
		}, []string{"direction", "status"}),
	}
	reg.MustRegister(
		m.outboxProcessed,
		m.outboxDuration,
		m.leaseFenced,
		m.webhookTotal,
		m.webhookDuration,
		m.buildTotal,
		m.buildDuration,
		m.aiJobsTotal,
		m.transferJobsTotal,
	)
	for _, eventType := range workerOutboxEventTypes {
		for _, outcome := range workerOutboxOutcomes {
			m.outboxProcessed.WithLabelValues(eventType, outcome).Add(0)
		}
		m.outboxDuration.WithLabelValues(eventType)
	}
	for _, loop := range workerLeaseLoops {
		m.leaseFenced.WithLabelValues(loop).Add(0)
	}
	for _, channel := range workerWebhookChannels {
		for _, outcome := range workerWebhookOutcomes {
			m.webhookTotal.WithLabelValues(channel, outcome).Add(0)
		}
		m.webhookDuration.WithLabelValues(channel)
	}
	for _, outcome := range workerBuildOutcomes {
		m.buildTotal.WithLabelValues(outcome).Add(0)
	}
	for _, status := range workerAIJobStatuses {
		m.aiJobsTotal.WithLabelValues(status).Add(0)
	}
	for _, direction := range workerTransferDirs {
		for _, status := range workerTransferStatuses {
			m.transferJobsTotal.WithLabelValues(direction, status).Add(0)
		}
	}
	if fetcher != nil {
		cache := observability.NewSnapshotCache[WorkerDBSnapshot](ttl)
		if now != nil {
			cache.SetClock(now)
		}
		m.snapshotCache = cache
		errorCounts := make(map[string]float64, len(workerCollectorNames))
		for _, name := range workerCollectorNames {
			errorCounts[name] = 0
		}
		m.snapshotCollector = &workerDBSnapshotCollector{
			fetcher:     fetcher,
			cache:       cache,
			errorCounts: errorCounts,
		}
		reg.MustRegister(m.snapshotCollector)
	}
	return m
}

// Registry exposes the worker process registry for the isolated listener.
func (m *WorkerMetrics) Registry() *prometheus.Registry {
	if m == nil {
		return nil
	}
	return m.registry
}

// RecordOutboxOutcome records one outbox event terminal/attempt outcome.
func (m *WorkerMetrics) RecordOutboxOutcome(eventType, outcome string, duration time.Duration) {
	if m == nil {
		return
	}
	eventType = normalizeWorkerEventType(eventType)
	outcome = normalizeLabel(outcome, workerOutboxOutcomes, "other")
	m.outboxProcessed.WithLabelValues(eventType, outcome).Inc()
	if duration < 0 {
		duration = 0
	}
	m.outboxDuration.WithLabelValues(eventType).Observe(duration.Seconds())
}

// RecordLeaseFenced increments lease_fenced_total for a closed loop enum.
func (m *WorkerMetrics) RecordLeaseFenced(loop string) {
	if m == nil {
		return
	}
	m.leaseFenced.WithLabelValues(normalizeLabel(loop, workerLeaseLoops, "other")).Inc()
}

// RecordWebhookDelivery records one outbound webhook/SMTP attempt.
func (m *WorkerMetrics) RecordWebhookDelivery(channel, outcome string, duration time.Duration) {
	if m == nil {
		return
	}
	channel = normalizeLabel(channel, workerWebhookChannels, "other")
	outcome = normalizeLabel(outcome, workerWebhookOutcomes, "other")
	m.webhookTotal.WithLabelValues(channel, outcome).Inc()
	if duration < 0 {
		duration = 0
	}
	m.webhookDuration.WithLabelValues(channel).Observe(duration.Seconds())
}

// RecordPublicationBuild records a terminal publication build outcome.
func (m *WorkerMetrics) RecordPublicationBuild(outcome string, duration time.Duration) {
	if m == nil {
		return
	}
	outcome = normalizeLabel(outcome, workerBuildOutcomes, "other")
	m.buildTotal.WithLabelValues(outcome).Inc()
	if duration < 0 {
		duration = 0
	}
	m.buildDuration.Observe(duration.Seconds())
}

// RecordAIJob records an asynchronous AI job state transition.
func (m *WorkerMetrics) RecordAIJob(status string) {
	if m == nil {
		return
	}
	m.aiJobsTotal.WithLabelValues(normalizeLabel(status, workerAIJobStatuses, "other")).Inc()
}

// RecordTransferJob records a transfer job transition with direction.
func (m *WorkerMetrics) RecordTransferJob(direction, status string) {
	if m == nil {
		return
	}
	direction = normalizeLabel(direction, workerTransferDirs, "other")
	status = normalizeLabel(status, workerTransferStatuses, "other")
	m.transferJobsTotal.WithLabelValues(direction, status).Inc()
}

func normalizeWorkerEventType(eventType string) string {
	switch strings.TrimSpace(eventType) {
	case CoreChangeEventType:
		return CoreChangeEventType
	case AIJobEventType:
		return AIJobEventType
	case TransferJobEventType:
		return TransferJobEventType
	case NotificationEventType:
		return NotificationEventType
	case ProbeEventType:
		return ProbeEventType
	default:
		return "other"
	}
}

func normalizeLabel(value string, allowed []string, fallback string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	for _, candidate := range allowed {
		if value == candidate {
			return value
		}
	}
	return fallback
}

type workerDBSnapshotCollector struct {
	fetcher SnapshotFetcher
	cache   *observability.SnapshotCache[WorkerDBSnapshot]

	errorMu     sync.Mutex
	errorCounts map[string]float64

	outboxPending   *prometheus.Desc
	outboxOldestAge *prometheus.Desc
	outboxDLQ       *prometheus.Desc
	webhookPending  *prometheus.Desc
	webhookDead     *prometheus.Desc
	lockWaiters     *prometheus.Desc
	aiUsageTokens   *prometheus.Desc
	collectorErrors *prometheus.Desc
}

func (c *workerDBSnapshotCollector) descs() []*prometheus.Desc {
	if c.outboxPending == nil {
		c.outboxPending = prometheus.NewDesc("docfabric_worker_outbox_events_pending", "Pending outbox events by partition.", []string{"partition"}, nil)
		c.outboxOldestAge = prometheus.NewDesc("docfabric_worker_outbox_oldest_pending_age_seconds", "Age in seconds of the oldest pending outbox event by partition.", []string{"partition"}, nil)
		c.outboxDLQ = prometheus.NewDesc("docfabric_worker_outbox_dlq_events", "Dead-letter outbox events by partition.", []string{"partition"}, nil)
		c.webhookPending = prometheus.NewDesc("docfabric_worker_webhook_deliveries_pending", "Pending webhook deliveries.", nil, nil)
		c.webhookDead = prometheus.NewDesc("docfabric_worker_webhook_deliveries_dead", "Dead webhook deliveries.", nil, nil)
		c.lockWaiters = prometheus.NewDesc("docfabric_worker_db_lock_waiters", "PostgreSQL sessions waiting on locks.", nil, nil)
		c.aiUsageTokens = prometheus.NewDesc("docfabric_worker_ai_usage_tokens_24h", "AI usage tokens in the last 24 hours by direction.", []string{"direction"}, nil)
		c.collectorErrors = prometheus.NewDesc("docfabric_worker_db_collector_errors_total", "DB snapshot collector errors by collector name (graceful degradation).", []string{"collector"}, nil)
	}
	return []*prometheus.Desc{
		c.outboxPending, c.outboxOldestAge, c.outboxDLQ,
		c.webhookPending, c.webhookDead, c.lockWaiters, c.aiUsageTokens, c.collectorErrors,
	}
}

func (c *workerDBSnapshotCollector) Describe(ch chan<- *prometheus.Desc) {
	for _, desc := range c.descs() {
		ch <- desc
	}
}

func (c *workerDBSnapshotCollector) Collect(ch chan<- prometheus.Metric) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var snap WorkerDBSnapshot
	var cached bool
	var err error
	if c.cache != nil {
		snap, cached, err = c.cache.Get(ctx, c.fetcher)
	} else if c.fetcher != nil {
		snap, err = c.fetcher(ctx)
	}
	descs := c.descs()
	c.errorMu.Lock()
	if !cached {
		if err != nil {
			c.errorCounts["snapshot"]++
		}
		for _, name := range snap.CollectorErrors {
			c.errorCounts[normalizeLabel(name, workerCollectorNames, "snapshot")]++
		}
	}
	snapshotErrors := make(map[string]float64, len(c.errorCounts))
	for name, count := range c.errorCounts {
		snapshotErrors[name] = count
	}
	c.errorMu.Unlock()
	for name, count := range snapshotErrors {
		ch <- prometheus.MustNewConstMetric(descs[7], prometheus.CounterValue, count, name)
	}
	gauge := func(desc *prometheus.Desc, value float64, labels ...string) {
		ch <- prometheus.MustNewConstMetric(desc, prometheus.GaugeValue, value, labels...)
	}
	gauge(descs[0], snap.OutboxPendingProjection, "projection")
	gauge(descs[0], snap.OutboxPendingHeavy, "heavy")
	gauge(descs[1], snap.OutboxOldestAgeProjection, "projection")
	gauge(descs[1], snap.OutboxOldestAgeHeavy, "heavy")
	gauge(descs[2], snap.OutboxDLQProjection, "projection")
	gauge(descs[2], snap.OutboxDLQHeavy, "heavy")
	gauge(descs[3], snap.WebhookPending)
	gauge(descs[4], snap.WebhookDead)
	gauge(descs[5], snap.LockWaiters)
	gauge(descs[6], snap.AIUsagePromptTokens24h, "prompt")
	gauge(descs[6], snap.AIUsageCompletionTokens24h, "completion")
}
