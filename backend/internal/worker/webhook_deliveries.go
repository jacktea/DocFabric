package worker

// Outbound webhook delivery loop (ADR-071 D4 / P3-T066).
//
// Deliveries are created in the business transaction by the z_webhook_fanout
// trigger and consumed here independently of the outbox claim loop: the loop
// claims one due row per subscription with FOR UPDATE SKIP LOCKED plus a
// per-subscription transaction advisory lock, performs the channel attempt,
// then records success, the retry schedule or the dead-letter terminal state.
//
// Delivery is at-least-once: the claim lock is held for the attempt, a crashed
// worker rolls its transaction back and the row becomes claimable again.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// NotificationEventType is the durable business-event outbox type (§3.1). The
// worker's own emitters write it and the outbox consumer acknowledges it
// without business effect; fan-out happens in the same INSERT transaction.
const NotificationEventType = "notification.event.v1"

const (
	webhookDeliveryLockPrefix = "docfabric-webhook-delivery:"
	webhookCleanupLockKey     = "docfabric-webhook-cleanup"
	// webhookCleanupBatch bounds one DELETE so a large backlog cannot hold a
	// long transaction.
	webhookCleanupBatch = 5000
	// maxWebhookErrorMessageRunes matches the migration 0005 CHECK.
	maxWebhookErrorMessageRunes = 1000
)

// webhookBackoffSchedule is the frozen retry sequence (§5.3), indexed by the
// 1-based attempt count that just failed.
var webhookBackoffSchedule = [...]time.Duration{
	30 * time.Second,
	2 * time.Minute,
	10 * time.Minute,
	30 * time.Minute,
	2 * time.Hour,
	6 * time.Hour,
	12 * time.Hour,
	24 * time.Hour,
}

// WebhookBackoff returns the delay before the next attempt after the given
// 1-based failed attempt. Attempts beyond the table reuse the final delay.
func WebhookBackoff(attempts int) time.Duration {
	if attempts < 1 {
		attempts = 1
	}
	if attempts > len(webhookBackoffSchedule) {
		return webhookBackoffSchedule[len(webhookBackoffSchedule)-1]
	}
	return webhookBackoffSchedule[attempts-1]
}

// webhookSubscription is the subset of webhook_subscriptions a delivery needs.
type webhookSubscription struct {
	ID              string
	OrganizationID  string
	ProjectID       string
	Name            string
	Channel         string
	TargetURL       string
	Recipients      []string
	SecretEncrypted string
	Enabled         bool
}

// webhookDelivery is one claimed webhook_deliveries row plus its subscription.
type webhookDelivery struct {
	ID             string
	SubscriptionID string
	OrganizationID string
	ProjectID      string
	EventID        string
	EventType      string
	EventKind      string
	Payload        []byte
	Attempts       int
	MaxAttempts    int
	IsTest         bool
	CreatedAt      time.Time
	LeaseUntil     time.Time
	Subscription   webhookSubscription
	// SMTP carries the organization SMTP settings read inside the claim
	// transaction. It is nil for HTTP channels and for unit tests that inject
	// the dispatcher's settings loader.
	SMTP *smtpSettings
}

// webhookOutcome is the closed-set result of one channel attempt.
type webhookOutcome struct {
	Succeeded    bool
	StatusCode   int
	ErrorCode    string
	ErrorMessage string
}

// WebhookStore holds the delivery queue operations. Claim runs in the caller's
// attempt transaction so the row lock spans the remote call.
type WebhookStore struct{}

func NewWebhookStore() *WebhookStore { return &WebhookStore{} }

const webhookDeliveryLease = 2 * time.Minute

var errWebhookDeliveryFenced = errors.New("webhook delivery lease lost to another worker")

// Claim selects one due delivery whose subscription has no earlier pending
// delivery and extends its available_at by a short lease inside Tx1 so the
// transaction can commit immediately before dispatching the remote webhook/SMTP request.
func (s *WebhookStore) Claim(ctx context.Context, tx pgx.Tx, maxAttempts int) (*webhookDelivery, error) {
	if maxAttempts < 1 {
		maxAttempts = DefaultWebhookMaxAttempts
	}
	delivery := &webhookDelivery{}
	err := tx.QueryRow(ctx, `
SELECT d.id, d.subscription_id, d.organization_id, COALESCE(d.project_id, ''),
       COALESCE(d.event_id, ''), d.event_type, COALESCE(d.event_kind, ''), d.payload,
       d.attempts, LEAST(d.max_attempts, $1), d.is_test, d.created_at,
       s.name, s.channel, COALESCE(s.target_url, ''),
       COALESCE(s.recipients, ARRAY[]::text[]), COALESCE(s.secret_encrypted, ''), s.enabled
FROM webhook_deliveries d
JOIN webhook_subscriptions s ON s.id = d.subscription_id
WHERE d.state = 'pending'
  AND d.available_at <= clock_timestamp()
  AND d.attempts < LEAST(d.max_attempts, $1)
  AND NOT EXISTS (
    SELECT 1 FROM webhook_deliveries older
    WHERE older.subscription_id = d.subscription_id
      AND older.state = 'pending'
      AND older.attempts < LEAST(older.max_attempts, $1)
      AND older.id <> d.id
      AND (older.created_at, older.id) < (d.created_at, d.id)
  )
ORDER BY d.available_at, d.id
LIMIT 1
FOR UPDATE OF d SKIP LOCKED`, maxAttempts).
		Scan(&delivery.ID, &delivery.SubscriptionID, &delivery.OrganizationID,
			&delivery.ProjectID, &delivery.EventID, &delivery.EventType, &delivery.EventKind,
			&delivery.Payload, &delivery.Attempts, &delivery.MaxAttempts, &delivery.IsTest,
			&delivery.CreatedAt, &delivery.Subscription.Name, &delivery.Subscription.Channel,
			&delivery.Subscription.TargetURL, &delivery.Subscription.Recipients,
			&delivery.Subscription.SecretEncrypted, &delivery.Subscription.Enabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("claim next webhook delivery: %w", err)
	}
	if err := tx.QueryRow(ctx, `
UPDATE webhook_deliveries
SET available_at = clock_timestamp() + ($2::bigint * interval '1 microsecond')
WHERE id = $1 AND state = 'pending'
RETURNING available_at`, delivery.ID, webhookDeliveryLease.Microseconds()).Scan(&delivery.LeaseUntil); err != nil {
		return nil, fmt.Errorf("lease claimed webhook delivery: %w", err)
	}
	delivery.Subscription.ID = delivery.SubscriptionID
	delivery.Subscription.OrganizationID = delivery.OrganizationID
	delivery.Subscription.ProjectID = delivery.ProjectID
	return delivery, nil
}

// Record writes the attempt outcome. Success and failure both increment
// attempts exactly once; a failure at the attempt cap or one with a
// non-retryable error code lands the dead terminal state, which satisfies the
// attempts <= max_attempts CHECK.
func (s *WebhookStore) Record(ctx context.Context, tx pgx.Tx, delivery webhookDelivery, outcome webhookOutcome, duration time.Duration, backoff func(int) time.Duration) error {
	nextAttempts := delivery.Attempts + 1
	status := any(nil)
	if outcome.StatusCode > 0 {
		status = outcome.StatusCode
	}
	durationMs := durationMilliseconds(duration)

	if outcome.Succeeded {
		tag, err := tx.Exec(ctx, `
UPDATE webhook_deliveries
SET state = 'succeeded', attempts = attempts + 1,
    last_attempt_at = clock_timestamp(), completed_at = clock_timestamp(),
    response_status = $2, error_code = NULL, error_message = NULL, duration_ms = $3
WHERE id = $1 AND state = 'pending' AND attempts = $4 AND available_at = $5`,
			delivery.ID, status, durationMs, delivery.Attempts, delivery.LeaseUntil)
		if err != nil {
			return fmt.Errorf("record webhook delivery success: %w", err)
		}
		if tag.RowsAffected() != 1 {
			return errWebhookDeliveryFenced
		}
		return nil
	}

	code := outcome.ErrorCode
	if code == "" {
		code = errorCodeInternal
	}
	message := sanitizeErrorMessage(outcome.ErrorMessage, maxWebhookErrorMessageRunes)
	if message == "" {
		message = "channel delivery failed"
	}
	dead := nextAttempts >= delivery.MaxAttempts || !webhookRetryable(code)
	if dead {
		tag, err := tx.Exec(ctx, `
UPDATE webhook_deliveries
SET state = 'dead', attempts = attempts + 1,
    last_attempt_at = clock_timestamp(), completed_at = clock_timestamp(),
    response_status = $2, error_code = $3, error_message = $4, duration_ms = $5
WHERE id = $1 AND state = 'pending' AND attempts = $6 AND available_at = $7`,
			delivery.ID, status, code, message, durationMs, delivery.Attempts, delivery.LeaseUntil)
		if err != nil {
			return fmt.Errorf("record webhook delivery dead letter: %w", err)
		}
		if tag.RowsAffected() != 1 {
			return errWebhookDeliveryFenced
		}
		return nil
	}
	if backoff == nil {
		backoff = WebhookBackoff
	}
	delay := backoff(nextAttempts)
	if delay < 0 {
		delay = 0
	}
	tag, err := tx.Exec(ctx, `
UPDATE webhook_deliveries
SET state = 'pending', attempts = attempts + 1,
    last_attempt_at = clock_timestamp(),
    available_at = clock_timestamp() + ($2::bigint * interval '1 microsecond'),
    response_status = $3, error_code = $4, error_message = $5, duration_ms = $6
WHERE id = $1 AND state = 'pending' AND attempts = $7 AND available_at = $8`,
		delivery.ID, delay.Microseconds(), status, code, message, durationMs, delivery.Attempts, delivery.LeaseUntil)
	if err != nil {
		return fmt.Errorf("record webhook delivery retry: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return errWebhookDeliveryFenced
	}
	return nil
}

func durationMilliseconds(duration time.Duration) int {
	milliseconds := duration.Milliseconds()
	if milliseconds < 0 {
		return 0
	}
	if milliseconds > 1<<30 {
		return 1 << 30
	}
	return int(milliseconds)
}

// WebhookRuntime owns the delivery loop dependencies. Dispatcher, poll cadence
// and backoff are fields so unit and database tests can shrink them.
type WebhookRuntime struct {
	pool         *pgxpool.Pool
	store        *WebhookStore
	dispatcher   *webhookDispatcher
	metrics      *WorkerMetrics
	logger       *slog.Logger
	pollInterval time.Duration
	backoff      func(int) time.Duration
	// maxAttempts caps the effective per-delivery attempt budget. Rows created
	// by the fan-out trigger default to 8; this deployment switch can only
	// shorten that budget so a smoke test can exercise the retry schedule.
	maxAttempts int
}

func NewWebhookRuntime(pool *pgxpool.Pool, cfg Config, logger *slog.Logger) *WebhookRuntime {
	if logger == nil {
		logger = slog.Default()
	}
	poll := cfg.WebhookPollInterval
	if poll <= 0 {
		poll = DefaultWebhookPollInterval
	}
	maxAttempts := cfg.WebhookMaxAttempts
	if maxAttempts < 1 {
		maxAttempts = DefaultWebhookMaxAttempts
	}
	return &WebhookRuntime{
		pool:         pool,
		store:        NewWebhookStore(),
		dispatcher:   newWebhookDispatcher(cfg),
		logger:       logger,
		pollInterval: poll,
		backoff:      WebhookBackoff,
		maxAttempts:  maxAttempts,
	}
}

// WithMetrics attaches the optional worker metrics recorder.
func (r *WebhookRuntime) WithMetrics(metrics *WorkerMetrics) *WebhookRuntime {
	r.metrics = metrics
	return r
}

// Run starts the configured number of claim slots and returns when ctx ends.
func (r *WebhookRuntime) Run(ctx context.Context, concurrency int) {
	if concurrency < 1 {
		concurrency = 1
	}
	r.logger.Info("webhook delivery loop started",
		"concurrency", concurrency,
		"poll_interval", r.pollInterval.String())
	var wait sync.WaitGroup
	for slot := 0; slot < concurrency; slot++ {
		wait.Add(1)
		go func() {
			defer wait.Done()
			r.runSlot(ctx)
		}()
	}
	wait.Wait()
	r.logger.Info("webhook delivery loop stopped")
}

func (r *WebhookRuntime) runSlot(ctx context.Context) {
	for {
		if ctx.Err() != nil {
			return
		}
		claimed, err := r.ProcessOne(ctx)
		if err != nil {
			r.logger.Error("webhook delivery iteration failed", "error", err.Error())
			if !webhookSleep(ctx, jitteredPollInterval(r.pollInterval)) {
				return
			}
			continue
		}
		if !claimed && !webhookSleep(ctx, jitteredPollInterval(r.pollInterval)) {
			return
		}
	}
}

func webhookSleep(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// ProcessOne claims at most one delivery (and reads SMTP settings if needed)
// in Tx1, performs the network attempt outside any transaction, and records the
// outcome (or releases the lease on cancellation) in Tx2.
func (r *WebhookRuntime) ProcessOne(ctx context.Context) (bool, error) {
	if r.pool == nil {
		return false, errors.New("webhook delivery pool is not configured")
	}
	claimTx, err := r.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("begin webhook claim transaction: %w", err)
	}
	delivery, err := r.store.Claim(ctx, claimTx, r.maxAttempts)
	if err != nil {
		_ = claimTx.Rollback(ctx)
		return false, err
	}
	if delivery == nil {
		_ = claimTx.Rollback(ctx)
		return false, nil
	}
	var smtpReadErr error
	if delivery.Subscription.Channel == "smtp" {
		settings, readErr := readNotificationSMTPSettings(ctx, claimTx, delivery.OrganizationID)
		if readErr != nil {
			smtpReadErr = readErr
		} else {
			delivery.SMTP = &settings
		}
	}
	if err := claimTx.Commit(ctx); err != nil {
		_ = claimTx.Rollback(ctx)
		return false, fmt.Errorf("commit webhook claim transaction: %w", err)
	}

	started := time.Now()
	var outcome webhookOutcome
	if smtpReadErr != nil {
		outcome = webhookFailure(0, errorCodeChannelUnavailable,
			"smtp settings could not be read: "+sanitizeErrorMessage(smtpReadErr.Error(), 300))
	} else {
		outcome = r.dispatcher.Send(ctx, delivery.Subscription, *delivery)
	}
	duration := time.Since(started)

	recordCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	recordTx, err := r.pool.Begin(recordCtx)
	if err != nil {
		return false, fmt.Errorf("begin webhook outcome transaction: %w", err)
	}
	defer func() { _ = recordTx.Rollback(recordCtx) }()

	// A shutdown can cancel the in-flight attempt (HTTP or SMTP). Release the
	// claim lease cleanly only if this worker still holds that exact lease.
	if ctx.Err() != nil && !outcome.Succeeded {
		if _, err := recordTx.Exec(recordCtx, `
UPDATE webhook_deliveries
SET available_at = clock_timestamp()
WHERE id = $1 AND state = 'pending' AND attempts = $2 AND available_at = $3`,
			delivery.ID, delivery.Attempts, delivery.LeaseUntil); err != nil {
			return false, fmt.Errorf("release webhook delivery lease: %w", err)
		}
		if err := recordTx.Commit(recordCtx); err != nil {
			return false, fmt.Errorf("commit webhook lease release: %w", err)
		}
		if r.metrics != nil {
			r.metrics.RecordWebhookDelivery(delivery.Subscription.Channel, "cancelled", duration)
		}
		return false, nil
	}

	if err := r.store.Record(recordCtx, recordTx, *delivery, outcome, duration, r.backoff); err != nil {
		if errors.Is(err, errWebhookDeliveryFenced) {
			r.logger.Warn("webhook delivery lease lost to another worker",
				"delivery_id", delivery.ID, "attempts", delivery.Attempts)
			if r.metrics != nil {
				r.metrics.RecordLeaseFenced("webhook")
			}
			return false, nil
		}
		return false, err
	}
	if err := recordTx.Commit(recordCtx); err != nil {
		return false, fmt.Errorf("commit webhook delivery outcome: %w", err)
	}

	attributes := []any{
		"delivery_id", delivery.ID,
		"subscription_id", delivery.SubscriptionID,
		"channel", delivery.Subscription.Channel,
		"event_type", delivery.EventType,
		"event_kind", delivery.EventKind,
		"attempts", delivery.Attempts + 1,
		"response_status", outcome.StatusCode,
		"duration_ms", durationMilliseconds(duration),
		"is_test", delivery.IsTest,
	}
	if outcome.Succeeded {
		r.logger.Info("webhook delivery succeeded", attributes...)
		if r.metrics != nil {
			r.metrics.RecordWebhookDelivery(delivery.Subscription.Channel, "succeeded", duration)
		}
		return true, nil
	}
	dead := delivery.Attempts+1 >= delivery.MaxAttempts || !webhookRetryable(outcomeCode(outcome))
	attributes = append(attributes,
		"error_code", outcomeCode(outcome),
		"dead_lettered", dead,
	)
	if !dead {
		attributes = append(attributes, "retry_at",
			time.Now().Add(r.backoffFor(delivery.Attempts+1)).UTC().Format(time.RFC3339))
	}
	r.logger.Warn("webhook delivery failed", attributes...)
	if r.metrics != nil {
		outcomeLabel := "retried"
		if dead {
			outcomeLabel = "dead_lettered"
		}
		r.metrics.RecordWebhookDelivery(delivery.Subscription.Channel, outcomeLabel, duration)
	}
	return true, nil
}

func (r *WebhookRuntime) backoffFor(attempts int) time.Duration {
	if r.backoff != nil {
		return r.backoff(attempts)
	}
	return WebhookBackoff(attempts)
}

func outcomeCode(outcome webhookOutcome) string {
	if outcome.ErrorCode != "" {
		return outcome.ErrorCode
	}
	return errorCodeInternal
}

// RunWebhookDeliveries is the cmd/worker entry point: it returns immediately
// when the loop is disabled and otherwise runs until ctx is cancelled.
func RunWebhookDeliveries(ctx context.Context, pool *pgxpool.Pool, cfg Config, logger *slog.Logger) {
	RunWebhookDeliveriesWithMetrics(ctx, pool, cfg, logger, nil)
}

// RunWebhookDeliveriesWithMetrics runs the delivery loop with optional metrics.
func RunWebhookDeliveriesWithMetrics(ctx context.Context, pool *pgxpool.Pool, cfg Config, logger *slog.Logger, metrics *WorkerMetrics) {
	if !cfg.WebhookEnabled {
		logger.Info("webhook delivery loop disabled")
		return
	}
	NewWebhookRuntime(pool, cfg, logger).WithMetrics(metrics).Run(ctx, cfg.WebhookConcurrency)
}

// CleanupWebhookDeliveries drains terminal rows older than the retention
// window in independent LIMIT-bounded transactions. Pending rows are never
// touched. Each batch takes the transaction advisory lock, so concurrent
// workers interleave batches instead of one process holding a long transaction
// over the whole backlog.
func CleanupWebhookDeliveries(ctx context.Context, pool *pgxpool.Pool, retentionDays int) (int64, error) {
	if pool == nil {
		return 0, errors.New("webhook cleanup pool is not configured")
	}
	if retentionDays < 1 {
		retentionDays = DefaultWebhookRetentionDays
	}
	var deleted int64
	for {
		tx, err := pool.Begin(ctx)
		if err != nil {
			return deleted, err
		}
		var locked bool
		if err = tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0))`, webhookCleanupLockKey).Scan(&locked); err != nil {
			_ = tx.Rollback(ctx)
			return deleted, err
		}
		if !locked {
			_ = tx.Rollback(ctx)
			return deleted, nil
		}
		tag, err := tx.Exec(ctx, `
WITH expired AS (
  SELECT id FROM webhook_deliveries
  WHERE state IN ('succeeded', 'dead')
    AND created_at < clock_timestamp() - make_interval(days => $1::int)
  ORDER BY created_at, id
  LIMIT $2
)
DELETE FROM webhook_deliveries d
USING expired
WHERE d.id = expired.id`, retentionDays, webhookCleanupBatch)
		if err != nil {
			_ = tx.Rollback(ctx)
			return deleted, fmt.Errorf("delete expired webhook deliveries: %w", err)
		}
		rows := tag.RowsAffected()
		if err := tx.Commit(ctx); err != nil {
			return deleted, err
		}
		deleted += rows
		if rows < webhookCleanupBatch {
			return deleted, nil
		}
	}
}

// RunWebhookDeliveryCleanup runs one sweep at startup and then per interval.
func RunWebhookDeliveryCleanup(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger, retentionDays int, interval time.Duration) {
	if interval <= 0 {
		interval = DefaultWebhookCleanupInterval
	}
	run := func() {
		runCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
		defer cancel()
		deleted, err := CleanupWebhookDeliveries(runCtx, pool, retentionDays)
		if err != nil {
			logger.Warn("webhook delivery cleanup failed", "error", err.Error())
			return
		}
		logger.Info("webhook delivery cleanup complete",
			"deleted", deleted, "retention_days", retentionDays)
	}
	run()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run()
		}
	}
}

// NotificationEventHandler acknowledges a notification.event.v1 outbox row.
// Fan-out already happened in the INSERT transaction; the row is a durable
// ledger entry for the event, not work for another consumer.
func NotificationEventHandler() Handler {
	return func(context.Context, Event) error { return nil }
}

// eventOccurredAt recovers the envelope timestamp for the generic delivery
// envelope. Fan-out and worker emitters both put it on the payload.
func eventOccurredAt(delivery webhookDelivery) string {
	var envelope struct {
		OccurredAt string `json:"occurredAt"`
	}
	if json.Unmarshal(delivery.Payload, &envelope) == nil && envelope.OccurredAt != "" {
		return envelope.OccurredAt
	}
	if !delivery.CreatedAt.IsZero() {
		return delivery.CreatedAt.UTC().Format(time.RFC3339)
	}
	return time.Now().UTC().Format(time.RFC3339)
}
