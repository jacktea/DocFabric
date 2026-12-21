package worker

import (
	"context"
	"errors"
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

// BatchHandler processes a claimed batch of events sharing one eventType
// outside any open database transaction, returning per-event errors keyed by
// event.ID. Missing or nil map entries mark the event succeeded.
type BatchHandler func(ctx context.Context, events []Event) map[string]error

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
	pool          Pool
	store         *OutboxStore
	cfg           Config
	logger        *slog.Logger
	handlers      map[string]Handler
	batchHandlers map[string]BatchHandler
	deadLetter    []DeadLetterHook
	claimFilter   OutboxClaimFilter
	metrics       *WorkerMetrics
	gatherMu      sync.Mutex

	stop     chan struct{}
	stopOnce sync.Once
}

// WithMetrics attaches the optional worker metrics recorder.
func (w *Worker) WithMetrics(metrics *WorkerMetrics) *Worker {
	w.metrics = metrics
	return w
}

// WithClaimFilter restricts which outbox_events rows this worker claims.
func (w *Worker) WithClaimFilter(filter OutboxClaimFilter) *Worker {
	w.claimFilter = filter
	return w
}

// WithBatchHandler registers a batch-aware handler for eventType so claimed
// batches sharing that type can coalesce projections outside DB transactions.
func (w *Worker) WithBatchHandler(eventType string, handler BatchHandler) *Worker {
	if handler != nil {
		if w.batchHandlers == nil {
			w.batchHandlers = make(map[string]BatchHandler)
		}
		w.batchHandlers[eventType] = handler
	}
	return w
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
		pool:          pool,
		store:         NewOutboxStore(),
		cfg:           cfg,
		logger:        logger,
		handlers:      handlers,
		batchHandlers: make(map[string]BatchHandler),
		stop:          make(chan struct{}),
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
		"roles", w.cfg.Roles.Strings(),
		"db_pool_mode", w.cfg.DBPoolMode,
		"db_query_exec_mode", w.cfg.DBQueryExecMode,
		"poll_interval", w.cfg.PollInterval.String(),
		"max_attempts", w.cfg.MaxAttempts,
		"retry_backoff", w.cfg.RetryBackoff.String(),
		"concurrency", concurrency,
		"outbox_batch_size", max(w.cfg.OutboxBatchSize, 1),
		"search_coalesce_window", w.cfg.SearchCoalesceWindow.String(),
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
		claimed, err := w.ProcessBatch(ctx)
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
		if claimed > 0 {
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
	event, err := w.store.ClaimNextWithLeaseFiltered(ctx, claimTx, w.cfg.MaxAttempts, defaultOutboxLease, w.claimFilter)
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
	handlerStarted := time.Now()
	if handler == nil {
		handleErr = fmt.Errorf("no handler registered for event type %q", event.Type)
	} else {
		handleErr = handler(ctx, *event)
	}
	handlerDuration := time.Since(handlerStarted)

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
			if errors.Is(err, errOutboxEventFenced) && w.metrics != nil {
				w.metrics.RecordLeaseFenced("outbox")
			}
			return false, err
		}
		if err := recordTx.Commit(recordCtx); err != nil {
			w.releaseLeaseBestEffort(recordCtx, event.ID)
			return false, fmt.Errorf("commit processed event: %w", err)
		}
		w.logger.Info("event processed", "id", event.ID, "type", event.Type)
		if w.metrics != nil {
			w.metrics.RecordOutboxOutcome(event.Type, "succeeded", handlerDuration)
		}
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
		if w.metrics != nil {
			w.metrics.RecordOutboxOutcome(event.Type, "cancelled", handlerDuration)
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
		if errors.Is(err, errOutboxEventFenced) && w.metrics != nil {
			w.metrics.RecordLeaseFenced("outbox")
		}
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
	if w.metrics != nil {
		outcome := "retried"
		if attempts >= w.cfg.MaxAttempts {
			outcome = "dead_lettered"
		}
		w.metrics.RecordOutboxOutcome(event.Type, outcome, handlerDuration)
	}
	return true, nil
}

func (w *Worker) releaseLeaseBestEffort(ctx context.Context, id string) {
	w.releaseLeaseBatchBestEffort(ctx, []string{id})
}

func (w *Worker) releaseLeaseBatchBestEffort(_ context.Context, ids []string) {
	if len(ids) == 0 {
		return
	}
	relCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	tx, err := w.pool.Begin(relCtx)
	if err != nil {
		return
	}
	defer func() { _ = tx.Rollback(relCtx) }()
	if err := w.store.ReleaseLeaseBatch(relCtx, tx, ids); err != nil {
		return
	}
	_ = tx.Commit(relCtx)
}

// ProcessBatch claims up to OutboxBatchSize due events (and optionally gathers
// additional admin-search trigger events over SearchCoalesceWindow) in short
// claim transactions, runs batch or per-event handlers outside any open DB
// transaction, and persists outcomes in a batch write transaction.
func (w *Worker) ProcessBatch(ctx context.Context) (int, error) {
	batchSize := max(w.cfg.OutboxBatchSize, 1)

	claimSlice := func(limit int) ([]Event, error) {
		claimTx, err := w.pool.Begin(ctx)
		if err != nil {
			return nil, fmt.Errorf("begin claim transaction: %w", err)
		}
		claimed, err := w.store.ClaimBatchWithLeaseFiltered(ctx, claimTx, w.cfg.MaxAttempts, limit, defaultOutboxLease, w.claimFilter)
		if err != nil {
			_ = claimTx.Rollback(ctx)
			return nil, err
		}
		if len(claimed) == 0 {
			_ = claimTx.Rollback(ctx)
			return nil, nil
		}
		if err := claimTx.Commit(ctx); err != nil {
			_ = claimTx.Rollback(ctx)
			return nil, fmt.Errorf("commit claim transaction: %w", err)
		}
		for _, ev := range claimed {
			w.logger.Info("event claimed",
				"id", ev.ID, "type", ev.Type, "project_id", ev.ProjectID,
				"aggregate_id", ev.AggregateID, "attempts", ev.Attempts)
		}
		return claimed, nil
	}

	w.gatherMu.Lock()
	if w.stopping() || ctx.Err() != nil {
		w.gatherMu.Unlock()
		return 0, nil
	}
	events, err := claimSlice(batchSize)
	if err != nil || len(events) == 0 {
		w.gatherMu.Unlock()
		return 0, err
	}
	if w.cfg.SearchCoalesceWindow > 0 && len(events) < batchSize && shouldCoalesceOutboxBatch(events) {
		deadline := time.Now().Add(w.cfg.SearchCoalesceWindow)
		step := min(250*time.Millisecond, max(20*time.Millisecond, w.cfg.SearchCoalesceWindow/4))
		for !w.stopping() && ctx.Err() == nil && len(events) < batchSize {
			remaining := time.Until(deadline)
			if remaining <= 0 {
				break
			}
			wait := min(step, remaining)
			if !w.sleep(ctx, wait) {
				break
			}
			more, moreErr := claimSlice(batchSize - len(events))
			if moreErr != nil {
				w.logger.Warn("coalesce batch extra claim failed", "error", moreErr.Error())
				break
			}
			if len(more) > 0 {
				events = append(events, more...)
				if hasPublicationBuildCommand(more) {
					break
				}
			}
		}
	}
	w.gatherMu.Unlock()

	grouped := make(map[string][]Event)
	var typeOrder []string
	for _, ev := range events {
		if _, exists := grouped[ev.Type]; !exists {
			typeOrder = append(typeOrder, ev.Type)
		}
		grouped[ev.Type] = append(grouped[ev.Type], ev)
	}

	var succeededEvents []Event
	var cancelledIDs []string
	var failedEvents []Event
	errByID := make(map[string]error, len(events))
	durations := make(map[string]time.Duration, len(events))

	for _, eventType := range typeOrder {
		group := grouped[eventType]
		if ctx.Err() != nil {
			for _, ev := range group {
				cancelledIDs = append(cancelledIDs, ev.ID)
			}
			continue
		}
		if bh := w.batchHandlers[eventType]; bh != nil {
			groupStarted := time.Now()
			groupErrs := bh(ctx, group)
			groupDuration := time.Since(groupStarted)
			for _, ev := range group {
				durations[ev.ID] = groupDuration
				handleErr := groupErrs[ev.ID]
				if handleErr == nil {
					succeededEvents = append(succeededEvents, ev)
				} else if ctx.Err() != nil {
					cancelledIDs = append(cancelledIDs, ev.ID)
				} else {
					errByID[ev.ID] = handleErr
					failedEvents = append(failedEvents, ev)
				}
			}
			continue
		}
		h := w.handlers[eventType]
		for _, ev := range group {
			if ctx.Err() != nil {
				cancelledIDs = append(cancelledIDs, ev.ID)
				continue
			}
			var handleErr error
			eventStarted := time.Now()
			if h == nil {
				handleErr = fmt.Errorf("no handler registered for event type %q", ev.Type)
			} else {
				handleErr = h(ctx, ev)
			}
			durations[ev.ID] = time.Since(eventStarted)
			if handleErr == nil {
				succeededEvents = append(succeededEvents, ev)
			} else if ctx.Err() != nil {
				cancelledIDs = append(cancelledIDs, ev.ID)
			} else {
				errByID[ev.ID] = handleErr
				failedEvents = append(failedEvents, ev)
			}
		}
	}

	var regularFailed []Event
	var deadLetterCandidates []Event
	for _, ev := range failedEvents {
		if len(w.deadLetter) > 0 && w.cfg.MaxAttempts > 0 && ev.Attempts+1 >= w.cfg.MaxAttempts {
			deadLetterCandidates = append(deadLetterCandidates, ev)
		} else {
			regularFailed = append(regularFailed, ev)
		}
	}

	recordCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()

	var allIDs []string
	for _, ev := range events {
		allIDs = append(allIDs, ev.ID)
	}

	type failedOutcome struct {
		event    Event
		attempts int
		retryAt  time.Time
		err      error
	}

	committedBatch := false
	if len(succeededEvents) > 0 || len(cancelledIDs) > 0 || len(regularFailed) > 0 {
		recordTx, err := w.pool.Begin(recordCtx)
		if err != nil {
			w.releaseLeaseBatchBestEffort(recordCtx, allIDs)
			return 0, fmt.Errorf("begin batch record transaction: %w", err)
		}
		defer func() { _ = recordTx.Rollback(recordCtx) }()

		succeededIDs := make([]string, len(succeededEvents))
		for i, ev := range succeededEvents {
			succeededIDs[i] = ev.ID
		}
		markedIDs, err := w.store.MarkProcessedBatch(recordCtx, recordTx, succeededIDs)
		if err != nil {
			_ = recordTx.Rollback(recordCtx)
			w.releaseLeaseBatchBestEffort(recordCtx, allIDs)
			return 0, err
		}
		if err := w.store.ReleaseLeaseBatch(recordCtx, recordTx, cancelledIDs); err != nil {
			_ = recordTx.Rollback(recordCtx)
			w.releaseLeaseBatchBestEffort(recordCtx, allIDs)
			return 0, err
		}
		outcomes := make([]failedOutcome, 0, len(regularFailed))
		for _, ev := range regularFailed {
			handleErr := errByID[ev.ID]
			attempts := ev.Attempts + 1
			backoff := NextBackoff(w.cfg.RetryBackoff, attempts)
			retryAt := time.Now().Add(backoff)
			persistedAttempts, updated, err := w.store.MarkFailedAfterIfPending(recordCtx, recordTx, ev.ID, errorMessage(handleErr), backoff)
			if err != nil {
				_ = recordTx.Rollback(recordCtx)
				w.releaseLeaseBatchBestEffort(recordCtx, allIDs)
				return 0, err
			}
			if !updated {
				if w.metrics != nil {
					w.metrics.RecordLeaseFenced("outbox")
				}
				continue
			}
			if persistedAttempts > 0 {
				attempts = persistedAttempts
			}
			outcomes = append(outcomes, failedOutcome{
				event:    ev,
				attempts: attempts,
				retryAt:  retryAt,
				err:      handleErr,
			})
		}
		if err := recordTx.Commit(recordCtx); err != nil {
			w.releaseLeaseBatchBestEffort(recordCtx, allIDs)
			return 0, fmt.Errorf("commit batch outcomes: %w", err)
		}
		committedBatch = true

		markedSet := make(map[string]bool, len(markedIDs))
		for _, id := range markedIDs {
			markedSet[id] = true
		}
		for _, ev := range succeededEvents {
			if markedSet[ev.ID] {
				w.logger.Info("event processed", "id", ev.ID, "type", ev.Type)
				if w.metrics != nil {
					w.metrics.RecordOutboxOutcome(ev.Type, "succeeded", durations[ev.ID])
				}
			} else if w.metrics != nil {
				w.metrics.RecordLeaseFenced("outbox")
			}
		}
		if w.metrics != nil {
			for _, id := range cancelledIDs {
				eventType := ""
				for _, ev := range events {
					if ev.ID == id {
						eventType = ev.Type
						break
					}
				}
				w.metrics.RecordOutboxOutcome(eventType, "cancelled", durations[id])
			}
		}
		for _, out := range outcomes {
			w.logger.Warn("event failed",
				"id", out.event.ID, "type", out.event.Type, "attempts", out.attempts,
				"retry_at", out.retryAt.UTC().Format(time.RFC3339Nano),
				"dead_lettered", w.cfg.MaxAttempts > 0 && out.attempts >= w.cfg.MaxAttempts,
				"error", out.err.Error())
			if w.metrics != nil {
				outcome := "retried"
				if w.cfg.MaxAttempts > 0 && out.attempts >= w.cfg.MaxAttempts {
					outcome = "dead_lettered"
				}
				w.metrics.RecordOutboxOutcome(out.event.Type, outcome, durations[out.event.ID])
			}
		}
	}

	var firstDeadErr error
	deadRecorded := 0
	for _, ev := range deadLetterCandidates {
		handleErr := errByID[ev.ID]
		deadTx, err := w.pool.Begin(recordCtx)
		if err != nil {
			w.releaseLeaseBestEffort(recordCtx, ev.ID)
			if firstDeadErr == nil {
				firstDeadErr = fmt.Errorf("begin dead-letter record transaction: %w", err)
			}
			continue
		}
		attempts := ev.Attempts + 1
		backoff := NextBackoff(w.cfg.RetryBackoff, attempts)
		retryAt := time.Now().Add(backoff)
		persistedAttempts, err := w.store.MarkFailedAfter(recordCtx, deadTx, ev.ID, errorMessage(handleErr), backoff)
		if err != nil {
			_ = deadTx.Rollback(recordCtx)
			w.releaseLeaseBestEffort(recordCtx, ev.ID)
			if firstDeadErr == nil {
				firstDeadErr = err
			}
			continue
		}
		if persistedAttempts > 0 {
			attempts = persistedAttempts
		}
		hookFailed := false
		if w.cfg.MaxAttempts > 0 && attempts >= w.cfg.MaxAttempts {
			for _, hook := range w.deadLetter {
				if err := hook(recordCtx, deadTx, ev); err != nil {
					_ = deadTx.Rollback(recordCtx)
					w.releaseLeaseBestEffort(recordCtx, ev.ID)
					if firstDeadErr == nil {
						firstDeadErr = fmt.Errorf("dead-letter hook: %w", err)
					}
					hookFailed = true
					break
				}
			}
		}
		if hookFailed {
			continue
		}
		if err := deadTx.Commit(recordCtx); err != nil {
			_ = deadTx.Rollback(recordCtx)
			w.releaseLeaseBestEffort(recordCtx, ev.ID)
			if firstDeadErr == nil {
				firstDeadErr = fmt.Errorf("commit dead-letter event: %w", err)
			}
			continue
		}
		deadRecorded++
		w.logger.Warn("event failed",
			"id", ev.ID, "type", ev.Type, "attempts", attempts,
			"retry_at", retryAt.UTC().Format(time.RFC3339Nano),
			"dead_lettered", w.cfg.MaxAttempts > 0 && attempts >= w.cfg.MaxAttempts,
			"error", handleErr.Error())
		if w.metrics != nil {
			outcome := "retried"
			if w.cfg.MaxAttempts > 0 && attempts >= w.cfg.MaxAttempts {
				outcome = "dead_lettered"
			}
			w.metrics.RecordOutboxOutcome(ev.Type, outcome, durations[ev.ID])
		}
	}

	if firstDeadErr != nil && !committedBatch && deadRecorded == 0 {
		return 0, firstDeadErr
	}
	if ctx.Err() != nil && len(succeededEvents) == 0 && len(regularFailed) == 0 && deadRecorded == 0 {
		return 0, nil
	}
	return len(events), firstDeadErr
}

func hasPublicationBuildCommand(events []Event) bool {
	for _, ev := range events {
		if IsPublicationBuildCommand(ev) {
			return true
		}
	}
	return false
}

func shouldCoalesceOutboxBatch(events []Event) bool {
	if hasPublicationBuildCommand(events) {
		return false
	}
	for _, ev := range events {
		if isCoalesceableAdminSearchEvent(ev) {
			return true
		}
	}
	return false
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

func defaultWorkerMaxConns(cfg Config) int32 {
	roles := cfg.Roles.Normalized()
	if roles.IsAll() {
		return int32(max(cfg.Concurrency+cfg.AIConcurrency+cfg.WebhookConcurrency+6, 12))
	}
	needed := 4
	if roles.Projection || roles.Publication {
		needed += max(cfg.Concurrency, 1)
	}
	if roles.AI {
		needed += max(cfg.AIConcurrency, 1)
	}
	if roles.Transfer {
		needed += max(cfg.TransferConcurrency, 1)
	}
	if roles.Webhook {
		needed += max(cfg.WebhookConcurrency, 1)
	}
	if roles.Maintenance {
		needed += 2
	}
	return int32(max(needed, 6))
}

func applyWorkerPoolConfig(poolConfig *pgxpool.Config, cfg Config, maxConnsOverride int32) error {
	if poolConfig == nil || poolConfig.ConnConfig == nil {
		return errors.New("worker pool config is nil")
	}
	roles := cfg.Roles.Normalized()
	poolMode := strings.ToLower(strings.TrimSpace(cfg.DBPoolMode))
	if poolMode == "" {
		poolMode = DefaultDBPoolMode
	}
	switch poolMode {
	case DBPoolModeSession, DBPoolModeTransaction:
	default:
		return fmt.Errorf("DOCFABRIC_DB_POOL_MODE %q is invalid: want session or transaction", cfg.DBPoolMode)
	}
	if poolMode == DBPoolModeTransaction && roles.UsesSessionAdvisoryLocks() {
		return fmt.Errorf(
			"DOCFABRIC_DB_POOL_MODE=transaction is incompatible with DOCFABRIC_WORKER_ROLES=%s because publication and retention use session-level pg_advisory_lock",
			strings.Join(roles.Strings(), ","),
		)
	}
	queryModeName := strings.ToLower(strings.TrimSpace(cfg.DBQueryExecMode))
	if queryModeName == "" || queryModeName == DBQueryExecModeAuto {
		queryModeName = defaultWorkerQueryExecModeForPool(poolMode)
	}
	if poolMode == DBPoolModeTransaction &&
		(queryModeName == DBQueryExecModeCacheStatement || queryModeName == DBQueryExecModeDescribeExec) {
		return fmt.Errorf(
			"DOCFABRIC_DB_QUERY_EXEC_MODE %q is incompatible with DOCFABRIC_DB_POOL_MODE=transaction",
			queryModeName,
		)
	}
	execMode, err := resolveWorkerPGXQueryExecMode(queryModeName)
	if err != nil {
		return err
	}
	poolConfig.ConnConfig.DefaultQueryExecMode = execMode
	if cfg.ConnectTimeout > 0 {
		poolConfig.ConnConfig.ConnectTimeout = cfg.ConnectTimeout
	}

	defaultMax := defaultWorkerMaxConns(cfg)
	maxSet := false
	if maxConnsOverride > 0 {
		poolConfig.MaxConns = maxConnsOverride
		maxSet = true
	} else if cfg.DBMaxConns > 0 {
		poolConfig.MaxConns = cfg.DBMaxConns
		maxSet = true
	} else {
		for _, envName := range []string{"DOCFABRIC_DB_MAX_CONNS", "PGPOOL_MAX_CONNS"} {
			if raw := strings.TrimSpace(os.Getenv(envName)); raw != "" {
				if parsed, err := strconv.ParseInt(raw, 10, 32); err == nil && parsed > 0 {
					poolConfig.MaxConns = int32(parsed)
					maxSet = true
					break
				}
			}
		}
	}
	if !maxSet {
		if roles.IsAll() {
			if poolConfig.MaxConns < defaultMax {
				poolConfig.MaxConns = defaultMax
			}
		} else {
			poolConfig.MaxConns = defaultMax
		}
	}
	if cfg.DBMinConns > 0 {
		poolConfig.MinConns = cfg.DBMinConns
	}
	if poolConfig.MinConns > poolConfig.MaxConns {
		poolConfig.MinConns = poolConfig.MaxConns
	}
	if cfg.DBMaxConnLifetime > 0 {
		poolConfig.MaxConnLifetime = cfg.DBMaxConnLifetime
	} else {
		poolConfig.MaxConnLifetime = DefaultDBMaxConnLifetime
	}
	if cfg.DBMaxConnLifetimeJitter > 0 {
		poolConfig.MaxConnLifetimeJitter = cfg.DBMaxConnLifetimeJitter
	}
	if cfg.DBMaxConnIdleTime > 0 {
		poolConfig.MaxConnIdleTime = cfg.DBMaxConnIdleTime
	} else {
		poolConfig.MaxConnIdleTime = DefaultDBMaxConnIdleTime
	}
	if cfg.DBHealthCheckPeriod > 0 {
		poolConfig.HealthCheckPeriod = cfg.DBHealthCheckPeriod
	}
	if poolConfig.ConnConfig.RuntimeParams == nil {
		poolConfig.ConnConfig.RuntimeParams = make(map[string]string)
	}
	if _, ok := poolConfig.ConnConfig.RuntimeParams["application_name"]; !ok {
		poolConfig.ConnConfig.RuntimeParams["application_name"] = "docfabric-worker"
	}
	if poolMode == DBPoolModeTransaction {
		delete(poolConfig.ConnConfig.RuntimeParams, "statement_timeout")
		delete(poolConfig.ConnConfig.RuntimeParams, "lock_timeout")
		delete(poolConfig.ConnConfig.RuntimeParams, "idle_in_transaction_session_timeout")
	}
	return nil
}

func buildWorkerPoolConfig(cfg Config, maxConnsOverride int32) (*pgxpool.Config, error) {
	poolConfig, err := pgxpool.ParseConfig("")
	if err != nil {
		return nil, fmt.Errorf("parse libpq database configuration: %w", err)
	}
	if err := applyWorkerPoolConfig(poolConfig, cfg, maxConnsOverride); err != nil {
		return nil, err
	}
	return poolConfig, nil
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
	poolConfig, err := buildWorkerPoolConfig(cfg, maxConnsOverride)
	if err != nil {
		return nil, err
	}
	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return nil, fmt.Errorf("create database pool: %w", err)
	}
	timeout := cfg.ConnectTimeout
	if timeout <= 0 {
		timeout = DefaultConnectTimeout
	}
	pingCtx, cancel := context.WithTimeout(ctx, timeout)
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
