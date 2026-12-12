package worker

import (
	"context"
	"fmt"
	"log/slog"
	"math/rand/v2"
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

// Worker is the outbox claim loop. Stop asks the loop to end after the
// in-flight event; the caller bounds that wait (shutdown timeout).
type Worker struct {
	pool     Pool
	store    *OutboxStore
	cfg      Config
	logger   *slog.Logger
	handlers map[string]Handler

	stop     chan struct{}
	stopOnce sync.Once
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
	for {
		if w.stopping() || ctx.Err() != nil {
			break
		}
		claimed, err := w.ProcessOne(ctx)
		if err != nil {
			w.logger.Error("outbox iteration failed", "error", err.Error())
			if !w.sleep(ctx, jitteredPollInterval(w.cfg.PollInterval)) {
				break
			}
			continue
		}
		if !claimed && !w.sleep(ctx, jitteredPollInterval(w.cfg.PollInterval)) {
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

// ProcessOne claims at most one eligible event, processes it and commits the
// outcome in the same transaction. It reports whether an event was claimed;
// storage errors abort the attempt and leave the row exactly as it was.
func (w *Worker) ProcessOne(ctx context.Context) (bool, error) {
	tx, err := w.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("begin claim transaction: %w", err)
	}
	defer tx.Rollback(ctx)

	event, err := w.store.ClaimNext(ctx, tx, w.cfg.MaxAttempts)
	if err != nil {
		return false, err
	}
	if event == nil {
		return false, nil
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

	if handleErr == nil {
		if err := w.store.MarkProcessed(ctx, tx, event.ID); err != nil {
			return false, err
		}
		if err := tx.Commit(ctx); err != nil {
			return false, fmt.Errorf("commit processed event: %w", err)
		}
		w.logger.Info("event processed", "id", event.ID, "type", event.Type)
		return true, nil
	}

	attempts := event.Attempts + 1
	backoff := NextBackoff(w.cfg.RetryBackoff, attempts)
	retryAt := time.Now().Add(backoff)
	if err := w.store.MarkFailedAfter(ctx, tx, event.ID, errorMessage(handleErr), backoff); err != nil {
		return false, err
	}
	if attempts >= w.cfg.MaxAttempts {
		if err := finishDeadBuild(ctx, tx, *event); err != nil {
			return false, fmt.Errorf("finalize dead build: %w", err)
		}
		if err := finishDeadAIJob(ctx, tx, *event, w.logger); err != nil {
			return false, fmt.Errorf("finalize dead ai job: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("commit failed event: %w", err)
	}
	w.logger.Warn("event failed",
		"id", event.ID, "type", event.Type, "attempts", attempts,
		"retry_at", retryAt.UTC().Format(time.RFC3339Nano),
		"dead_lettered", attempts >= w.cfg.MaxAttempts,
		"error", handleErr.Error())
	return true, nil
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
	poolConfig, err := pgxpool.ParseConfig("")
	if err != nil {
		return nil, fmt.Errorf("parse libpq database configuration: %w", err)
	}
	poolConfig.ConnConfig.ConnectTimeout = cfg.ConnectTimeout
	// Every webhook claim slot holds one connection for the whole remote
	// attempt, so its concurrency must be part of the pool floor even though
	// the loop reads SMTP settings on that same connection.
	minConns := int32(max(cfg.Concurrency+cfg.AIConcurrency+cfg.WebhookConcurrency+6, 12))
	if poolConfig.MaxConns < minConns {
		poolConfig.MaxConns = minConns
	}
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
