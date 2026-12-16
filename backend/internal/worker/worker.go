package worker

import (
	"context"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Handler processes one claimed event. It runs inside the claim transaction:
// a nil return commits processed_at, an error records the failure and the
// retry schedule. Handlers must be safe to run repeatedly — delivery is
// at-least-once, so a retried or rolled-back event is delivered again.
type Handler func(ctx context.Context, event Event) error

// Pool is the database surface the worker needs; *pgxpool.Pool satisfies it.
type Pool interface {
	Begin(ctx context.Context) (pgx.Tx, error)
	Close()
}

// ProbeEventType has no business meaning. The production registry also accepts
// core.change.v1 through the selective Publication builder; other business
// sources still fail honestly instead of being dropped silently.
const ProbeEventType = "outbox.probe"

// ProbeHandler acknowledges an event without any business effect. It exists
// so the skeleton's success path is observable end to end.
func ProbeHandler(logger *slog.Logger) Handler {
	return func(_ context.Context, event Event) error {
		logger.Info("probe event acknowledged",
			"id", event.ID, "payload_bytes", len(event.Payload))
		return nil
	}
}

// DeadLetterHook runs inside the record transaction when an event exhausts
// MaxAttempts. Any non-nil error rolls back the dead-letter transition.
type DeadLetterHook func(ctx context.Context, tx pgx.Tx, event Event) error

// Worker is the outbox claim loop. Stop asks the loop to end after the
// in-flight event; the caller bounds that wait (shutdown timeout).
type Worker struct {
	pool       Pool
	store      *OutboxStore
	cfg        Config
	logger     *slog.Logger
	handlers   map[string]Handler
	deadLetter []DeadLetterHook

	stop     chan struct{}
	stopOnce sync.Once
}

// WithDeadLetter appends domain dead-letter finalizers that run when an event
// exhausts MaxAttempts.
func (w *Worker) WithDeadLetter(hooks ...DeadLetterHook) *Worker {
	for _, h := range hooks {
		if h != nil {
			w.deadLetter = append(w.deadLetter, h)
		}
	}
	return w
}

// New builds a worker over the given pool with an explicit handler registry.
func New(pool Pool, cfg Config, logger *slog.Logger, handlers map[string]Handler) *Worker {
	return &Worker{
		pool:     pool,
		store:    NewOutboxStore(),
		cfg:      cfg,
		logger:   logger,
		handlers: handlers,
		stop:     make(chan struct{}),
	}
}

// Stop asks Run to return after the current event finishes. It is idempotent
// and never interrupts an in-flight claim transaction.
func (w *Worker) Stop() { w.stopOnce.Do(func() { close(w.stop) }) }

// Run claims and processes events until Stop or the context ends. Database
// iteration errors are logged and retried after the poll interval; the loop
// only returns on request, never on a transient failure.
func (w *Worker) Run(ctx context.Context) {
	concurrency := max(w.cfg.Concurrency, 1)
	w.logger.Info("worker started",
		"database", fmt.Sprintf("%s@%s:%s/%s", w.cfg.DatabaseUser, w.cfg.DatabaseHost,
			w.cfg.DatabasePort, w.cfg.DatabaseName),
		"poll_interval", w.cfg.PollInterval.String(),
		"max_attempts", w.cfg.MaxAttempts,
		"retry_backoff", w.cfg.RetryBackoff.String(),
		"concurrency", concurrency,
		"handlers", handlerTypes(w.handlers))
	var wg sync.WaitGroup
	for i := 0; i < concurrency; i++ {
		wg.Add(1)
		go func(slot int) {
			defer wg.Done()
			w.runLoop(ctx, slot)
		}(i)
	}
	wg.Wait()
	w.logger.Info("worker stopped")
}

func (w *Worker) runLoop(ctx context.Context, _ int) {
	idleStreak := 0
	for {
		if w.stopping() || ctx.Err() != nil {
			break
		}
		claimed, err := w.ProcessOne(ctx)
		if err != nil {
			w.logger.Error("outbox iteration failed", "error", err.Error())
			if !w.sleep(ctx, jitteredPollInterval(nextIdlePollDelay(w.cfg.PollInterval, idleStreak))) {
				break
			}
			if idleStreak < 10 {
				idleStreak++
			}
			continue
		}
		if claimed {
			idleStreak = 0
			continue
		}
		if idleStreak < 10 {
			idleStreak++
		}
		if !w.sleep(ctx, jitteredPollInterval(nextIdlePollDelay(w.cfg.PollInterval, idleStreak))) {
			break
		}
	}
}

func jitteredPollInterval(base time.Duration) time.Duration {
	if base < 50*time.Millisecond {
		return base
	}
	// +-15% jitter breaks retry phase-lock across multiple worker instances.
	span := int64(base) * 30 / 100
	if span <= 0 {
		return base
	}
	offset := rand.Int64N(span) - span/2
	return base + time.Duration(offset)
}

const defaultOutboxLease = 5 * time.Minute

// ProcessOne claims at most one eligible event in a short transaction, runs its
// handler outside any open database transaction, and persists the outcome in a
// second short transaction so slow S3/LLM/ZIP/Meili work never pins DB locks.
func (w *Worker) ProcessOne(ctx context.Context) (bool, error) {
	claimTx, err := w.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("begin claim transaction: %w", err)
	}
	event, err := w.store.ClaimNextWithLease(ctx, claimTx, w.cfg.MaxAttempts, defaultOutboxLease)
	if err != nil {
		_ = claimTx.Rollback(ctx)
		return false, err
	}
	if event == nil {
		_ = claimTx.Rollback(ctx)
		return false, nil
	}
	if err := claimTx.Commit(ctx); err != nil {
		_ = claimTx.Rollback(ctx)
		return false, fmt.Errorf("commit claim transaction: %w", err)
	}
	w.logger.Info("event claimed",
		"id", event.ID, "type", event.Type, "project_id", event.ProjectID,
		"aggregate_id", event.AggregateID, "attempts", event.Attempts)

	handler := w.handlers[event.Type]
	var handleErr error
	if handler == nil {
		handleErr = fmt.Errorf("no handler registered for event type %q", event.Type)
	} else {
		handleErr = handler(ctx, *event)
	}

	recordCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	recordTx, err := w.pool.Begin(recordCtx)
	if err != nil {
		return false, fmt.Errorf("begin record transaction: %w", err)
	}
	defer func() { _ = recordTx.Rollback(recordCtx) }()

	if handleErr == nil {
		if err := w.store.MarkProcessed(recordCtx, recordTx, event.ID); err != nil {
			_ = recordTx.Rollback(recordCtx)
			w.releaseLeaseBestEffort(recordCtx, event.ID)
			return false, err
		}
		if err := recordTx.Commit(recordCtx); err != nil {
			w.releaseLeaseBestEffort(recordCtx, event.ID)
			return false, fmt.Errorf("commit processed event: %w", err)
		}
		w.logger.Info("event processed", "id", event.ID, "type", event.Type)
		return true, nil
	}

	if ctx.Err() != nil {
		if err := w.store.ReleaseLease(recordCtx, recordTx, event.ID); err != nil {
			_ = recordTx.Rollback(recordCtx)
			return false, err
		}
		if err := recordTx.Commit(recordCtx); err != nil {
			return false, fmt.Errorf("commit released lease: %w", err)
		}
		return false, nil
	}

	attempts := event.Attempts + 1
	backoff := NextBackoff(w.cfg.RetryBackoff, attempts)
	retryAt := time.Now().Add(backoff)
	persistedAttempts, err := w.store.MarkFailedAfter(recordCtx, recordTx, event.ID, errorMessage(handleErr), backoff)
	if err != nil {
		_ = recordTx.Rollback(recordCtx)
		w.releaseLeaseBestEffort(recordCtx, event.ID)
		return false, err
	}
	if persistedAttempts > 0 {
		attempts = persistedAttempts
	}
	if attempts >= w.cfg.MaxAttempts {
		for _, hook := range w.deadLetter {
			if err := hook(recordCtx, recordTx, *event); err != nil {
				_ = recordTx.Rollback(recordCtx)
				w.releaseLeaseBestEffort(recordCtx, event.ID)
				return false, fmt.Errorf("dead-letter hook: %w", err)
			}
		}
	}
	if err := recordTx.Commit(recordCtx); err != nil {
		w.releaseLeaseBestEffort(recordCtx, event.ID)
		return false, fmt.Errorf("commit failed event: %w", err)
	}
	w.logger.Warn("event failed",
		"id", event.ID, "type", event.Type, "attempts", attempts,
		"retry_at", retryAt.UTC().Format(time.RFC3339Nano),
		"dead_lettered", attempts >= w.cfg.MaxAttempts,
		"error", handleErr.Error())
	return true, nil
}

func (w *Worker) releaseLeaseBestEffort(ctx context.Context, id string) {
	tx, err := w.pool.Begin(ctx)
	if err != nil {
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := w.store.ReleaseLease(ctx, tx, id); err != nil {
		return
	}
	_ = tx.Commit(ctx)
}

func (w *Worker) stopping() bool {
	select {
	case <-w.stop:
		return true
	default:
		return false
	}
}

// sleep waits for d and reports whether the loop should keep running.
func (w *Worker) sleep(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-w.stop:
		return false
	case <-ctx.Done():
		return false
	}
}

func handlerTypes(handlers map[string]Handler) []string {
	types := make([]string, 0, len(handlers))
	for eventType := range handlers {
		types = append(types, eventType)
	}
	return types
}

// NextBackoff returns the retry delay after the given 1-based failed-attempt
// count: the base doubled per earlier failure. The shift is capped so large
// configurations cannot overflow; the attempts cap bounds it in practice.
func NextBackoff(base time.Duration, attempts int) time.Duration {
	shift := uint(attempts - 1)
	if attempts < 1 {
		shift = 0
	}
	if shift > 16 {
		shift = 16
	}
	return base << shift
}

// maxLastErrorRunes bounds the stored failure reason; the limit is applied
// on rune boundaries because last_error is UTF-8 text.
const maxLastErrorRunes = 2000

func errorMessage(err error) string {
	message := err.Error()
	if len(message) <= maxLastErrorRunes {
		return message
	}
	runes := []rune(message)
	if len(runes) > maxLastErrorRunes {
		runes = runes[:maxLastErrorRunes]
	}
	return string(runes)
}

// NewPool connects to PostgreSQL through the standard libpq environment,
// mirroring the server's pool but tagged as the worker process so
// pg_stat_activity can tell the two runtimes apart.
func NewPool(ctx context.Context, cfg Config) (*pgxpool.Pool, error) {
	return NewPoolWithMaxConns(ctx, cfg, 0)
}

// NewPoolWithMaxConns builds the worker pool with an optional hard connection
// cap. Maintenance CLIs (index rebuilds) pass a small cap so a one-shot job
// does not reserve the Worker's 12+ connection budget.
func NewPoolWithMaxConns(ctx context.Context, cfg Config, maxConnsOverride int32) (*pgxpool.Pool, error) {
	poolConfig, err := pgxpool.ParseConfig("")
	if err != nil {
		return nil, fmt.Errorf("parse libpq database configuration: %w", err)
	}
	poolConfig.ConnConfig.ConnectTimeout = cfg.ConnectTimeout
	minConns := int32(max(cfg.Concurrency+cfg.AIConcurrency+cfg.WebhookConcurrency+6, 12))
	if maxConnsOverride > 0 {
		poolConfig.MaxConns = maxConnsOverride
	} else if raw := strings.TrimSpace(os.Getenv("DOCFABRIC_DB_MAX_CONNS")); raw != "" {
		if parsed, err := strconv.ParseInt(raw, 10, 32); err == nil && parsed > 0 {
			poolConfig.MaxConns = int32(parsed)
		}
	} else if raw := strings.TrimSpace(os.Getenv("PGPOOL_MAX_CONNS")); raw != "" {
		if parsed, err := strconv.ParseInt(raw, 10, 32); err == nil && parsed > 0 {
			poolConfig.MaxConns = int32(parsed)
		}
	} else if poolConfig.MaxConns < minConns {
		poolConfig.MaxConns = minConns
	}
	poolConfig.MaxConnLifetime = 30 * time.Minute
	poolConfig.MaxConnIdleTime = 5 * time.Minute
	if _, ok := poolConfig.ConnConfig.RuntimeParams["application_name"]; !ok {
		poolConfig.ConnConfig.RuntimeParams["application_name"] = "docfabric-worker"
	}
	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return nil, fmt.Errorf("create database pool: %w", err)
	}
	pingCtx, cancel := context.WithTimeout(ctx, cfg.ConnectTimeout)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, fmt.Errorf(
			"connect to PostgreSQL %s@%s:%s/%s: %w",
			cfg.DatabaseUser, cfg.DatabaseHost, cfg.DatabasePort, cfg.DatabaseName, err,
		)
	}
	return pool, nil
}

// maxIdlePollBackoff caps exponential idle polling. Scheduler wake channels
// still deliver new work immediately; the backoff only removes the constant
// 1s empty-scan churn when a worker is idle.
const maxIdlePollBackoff = 30 * time.Second

// nextIdlePollDelay returns the exponential idle delay for a consecutive
// no-claim streak (0-based): 1s, 2s, 4s, 8s, 16s, then 30s.
func nextIdlePollDelay(base time.Duration, idleStreak int) time.Duration {
	if base <= 0 {
		base = DefaultPollInterval
	}
	if idleStreak <= 0 {
		return base
	}
	delay := base
	for i := 0; i < idleStreak && delay < maxIdlePollBackoff; i++ {
		delay *= 2
	}
	if delay > maxIdlePollBackoff {
		delay = maxIdlePollBackoff
	}
	return delay
}
