package worker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/analytics"
	"github.com/jacktea/DocFabric/backend/internal/assetpreview/renderer"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

// RuntimeDeps supplies external clients and optional test hooks for a scoped
// Worker runtime.
type RuntimeDeps struct {
	Store                storage.ObjectStore
	Engine               *search.Meili
	Executable           string
	Logger               *slog.Logger
	BuildHandlerOverride Handler
	Metrics              *WorkerMetrics
}

type namedLoop struct {
	name string
	done chan struct{}
}

// Runtime manages the outbox worker and background loops belonging to cfg.Roles.
type Runtime struct {
	pool *pgxpool.Pool
	cfg  Config
	deps RuntimeDeps

	roles       RoleSet
	logger      *slog.Logger
	metrics     *WorkerMetrics
	mu          sync.Mutex
	outbox      *Worker
	cancelRun   context.CancelFunc
	stopCleanup context.CancelFunc
	outboxDone  chan struct{}
	loops       []namedLoop
	stopped     bool
	startOnce   sync.Once
	stopOnce    sync.Once
}

// NewRuntime builds a role-scoped Worker runtime over pool.
func NewRuntime(pool *pgxpool.Pool, cfg Config, deps RuntimeDeps) *Runtime {
	logger := deps.Logger
	if logger == nil {
		logger = slog.Default()
	}
	roles := cfg.Roles.Normalized()
	cfg.Roles = roles
	if cfg.ShutdownWait <= 0 {
		cfg.ShutdownWait = DefaultShutdownWait
	}
	metrics := deps.Metrics
	if metrics == nil {
		metrics = NewWorkerMetrics(nil, cfg, pool)
	}
	return &Runtime{
		pool:    pool,
		cfg:     cfg,
		deps:    deps,
		roles:   roles,
		logger:  logger,
		metrics: metrics,
	}
}

// Metrics returns the worker metrics set registered for this runtime.
func (r *Runtime) Metrics() *WorkerMetrics {
	if r == nil {
		return nil
	}
	return r.metrics
}

// Start launches all goroutines owned by the configured roles and returns at once.
func (r *Runtime) Start(parent context.Context) {
	r.startOnce.Do(func() {
		runCtx, cancelRun := context.WithCancel(parent)
		cleanupCtx, stopCleanup := context.WithCancel(runCtx)
		outboxDone := make(chan struct{})

		chunkCfg := ChunkProjectionConfig{
			EnvAI:           r.cfg.AI,
			SecretKey:       r.cfg.OIDCSecretKey,
			Locker:          NewChunkKeyLocker(),
			RetryBackoff:    r.cfg.RetryBackoff,
			MaxAttempts:     r.cfg.MaxAttempts,
			PollInterval:    r.cfg.PollInterval,
			QuietWindow:     r.cfg.ChunkQuietWindow,
			QuietWindowZero: r.cfg.ChunkQuietWindow == 0,
			MaxDelay:        r.cfg.ChunkMaxDelay,
			BatchSize:       r.cfg.ChunkBatchSize,
			Logger:          r.logger,
		}

		var aiScheduler *AIJobScheduler
		var aiJobCfg AIJobConfig
		if r.roles.AI {
			aiJobCfg = AIJobConfig{
				EnvAI:        r.cfg.AI,
				SecretKey:    r.cfg.OIDCSecretKey,
				RetryBackoff: r.cfg.RetryBackoff,
				Concurrency:  r.cfg.AIConcurrency,
				PollInterval: r.cfg.PollInterval,
				Logger:       r.logger,
				Metrics:      r.metrics,
			}
			aiScheduler = NewAIJobScheduler(r.pool, aiJobCfg)
			aiJobCfg.Scheduler = aiScheduler
		}

		var transferScheduler *TransferScheduler
		var transferCfg TransferJobConfig
		if r.roles.Transfer {
			transferCfg = TransferJobConfig{
				Store:                             r.deps.Store,
				Compiler:                          NewTransferCompiler(r.cfg.TypstBin, r.cfg.TypstFontDir, r.cfg.TypstPackageCache, r.cfg.ExportTimeout),
				Logger:                            r.logger,
				Concurrency:                       r.cfg.TransferConcurrency,
				PollInterval:                      r.cfg.PollInterval,
				RetryBackoff:                      r.cfg.RetryBackoff,
				ImportArchiveMaxBytes:             r.cfg.ImportArchiveMaxBytes,
				ImportArchiveMaxUncompressedBytes: r.cfg.ImportArchiveMaxUncompressedBytes,
				ExportMaxDocuments:                r.cfg.ExportMaxDocuments,
				ImportMaxDocuments:                r.cfg.ImportMaxDocuments,
				ImportMaxFiles:                    r.cfg.ImportMaxFiles,
				Metrics:                           r.metrics,
			}
			transferScheduler = NewTransferScheduler(r.pool, transferCfg)
		}

		var runners []struct {
			name string
			fn   func(context.Context)
		}
		var loops []namedLoop
		enqueueLoop := func(name string, fn func(context.Context)) {
			done := make(chan struct{})
			loops = append(loops, namedLoop{name: name, done: done})
			runners = append(runners, struct {
				name string
				fn   func(context.Context)
			}{name: name, fn: fn})
		}

		if r.roles.AI {
			enqueueLoop("chunk-retry", func(ctx context.Context) {
				RunChunkProjectionRetry(ctx, r.pool, r.deps.Engine, chunkCfg)
			})
			enqueueLoop("admin-chunk-queue", func(ctx context.Context) {
				RunAdminChunkDelayQueue(ctx, r.pool, r.deps.Engine, chunkCfg)
			})
			enqueueLoop("ai-jobs", func(ctx context.Context) {
				aiScheduler.Run(ctx)
			})
			enqueueLoop("ai-retention", func(ctx context.Context) {
				ai.RunUsageRetention(ctx, r.pool, r.logger, r.cfg.AnalyticsRetentionInterval)
			})
		}
		if r.roles.Transfer {
			enqueueLoop("transfer-jobs", func(ctx context.Context) {
				RunTransferJobs(ctx, transferScheduler)
			})
			enqueueLoop("transfer-cleanup", func(ctx context.Context) {
				RunTransferCleanup(ctx, r.pool, r.deps.Store, r.logger, r.cfg.TransferCleanupInterval)
			})
		}
		if r.roles.Maintenance {
			enqueueLoop("drawing-cleanup", func(ctx context.Context) {
				RunDrawingCleanup(ctx, r.pool, r.deps.Store, r.logger, r.cfg.TransferCleanupInterval)
			})
			enqueueLoop("asset-cleanup", func(ctx context.Context) {
				RunAssetCleanup(ctx, r.pool, r.deps.Store, r.logger, r.cfg.PollInterval)
			})
			if r.deps.Executable != "" {
				enqueueLoop("asset-previews", func(ctx context.Context) {
					RunAssetPreviews(ctx, r.pool, r.deps.Store, renderer.Subprocess(r.deps.Executable), r.logger, r.cfg.PollInterval)
				})
			}
			enqueueLoop("analytics-retain", func(ctx context.Context) {
				analytics.RunRetention(ctx, r.pool, r.logger, r.cfg.AnalyticsRetentionInterval)
			})
			enqueueLoop("history-cleanup", func(ctx context.Context) {
				RunHistoryCleanup(ctx, r.pool, r.logger, r.cfg.HistoryRetentionDays, r.cfg.HistoryCleanupInterval)
			})
		}
		if r.roles.Webhook {
			enqueueLoop("webhook-delivery", func(ctx context.Context) {
				RunWebhookDeliveriesWithMetrics(ctx, r.pool, r.cfg, r.logger, r.metrics)
			})
			enqueueLoop("webhook-cleanup", func(ctx context.Context) {
				RunWebhookDeliveryCleanup(ctx, r.pool, r.logger, r.cfg.WebhookRetentionDays, r.cfg.WebhookCleanupInterval)
			})
			enqueueLoop("document-expiry", func(ctx context.Context) {
				RunDocumentExpiryScan(ctx, r.pool, r.logger, r.cfg.ExpiryScanInterval, r.cfg.ExpiryWindowDays)
			})
		}
		if r.roles.AI || r.roles.Publication {
			enqueueLoop("job-watchdogs", func(ctx context.Context) {
				RunScopedJobWatchdogs(
					ctx, r.pool,
					r.roles.AI, r.roles.Publication,
					DefaultAIJobStaleAfter, DefaultBuildStaleAfter,
					r.cfg.MaxAttempts, DefaultAIJobWatchdogInterval,
					r.logger,
				)
			})
		}

		var outboxWorker *Worker
		if r.roles.NeedsOutboxLoop() {
			handlers := make(map[string]Handler)
			var batchHandler BatchHandler
			var deadLetters []DeadLetterHook

			if r.roles.Projection {
				handlers[ProbeEventType] = ProbeHandler(r.logger)
				handlers[NotificationEventType] = NotificationEventHandler()
			}
			if r.roles.AI {
				handlers[AIJobEventType] = AIJobHandler(r.pool, aiJobCfg)
				deadLetters = append(deadLetters, DeadAIJobFinalizer(r.logger))
			}
			if r.roles.Transfer {
				handlers[TransferJobEventType] = TransferJobHandler(transferScheduler, r.pool, transferCfg)
			}
			if r.roles.Publication {
				deadLetters = append(deadLetters, DeadBuildFinalizer())
			}

			if r.roles.Projection || r.roles.Publication {
				var buildHandler Handler
				if r.roles.Publication {
					if r.deps.BuildHandlerOverride != nil {
						buildHandler = r.deps.BuildHandlerOverride
					} else {
						buildHandler = PublicationBuildHandlerWithMetrics(r.pool, r.deps.Store, r.cfg.PublicationMaxBytes, r.metrics)
					}
				}
				var adminSearchBatch BatchHandler
				var adminSearchSingle Handler
				var readerSearch Handler
				var adminChunkEnqueuer BatchHandler
				var adminChunkSingle Handler
				var readerChunk Handler
				if r.roles.Projection {
					adminSearchBatch = AdminSearchBatchProjectionHandler(r.pool, r.deps.Engine, r.logger)
					adminSearchSingle = AdminSearchProjectionHandler(r.pool, r.deps.Engine, r.logger)
					readerSearch = ReaderSearchProjectionHandler(r.pool, r.deps.Engine, r.logger)
					adminChunkEnqueuer = AdminChunkDelayEnqueuer(r.pool, chunkCfg)
					adminChunkSingle = AdminChunkDelayEnqueueHandler(r.pool, chunkCfg)
					if r.roles.AI {
						readerChunk = NonBlockingChunkConsumer(
							r.pool,
							search.ReaderChunkConsumer,
							chunkCfg,
							ReaderChunkProjectionHandler(r.pool, r.deps.Engine, chunkCfg),
						)
					} else {
						// Projection-only workers defer reader chunk vectorization so
						// external Embedding latency never stalls search projection.
						readerChunk = ReaderChunkDeferredEnqueuer(r.pool, r.logger)
					}
				}
				handlers[CoreChangeEventType] = RouteCoreChangeWithChunks(
					buildHandler,
					adminSearchSingle,
					readerSearch,
					adminChunkSingle,
					readerChunk,
				)
				if r.roles.Projection {
					batchHandler = RouteCoreChangeBatchWithChunks(
						buildHandler,
						adminSearchBatch,
						readerSearch,
						adminChunkEnqueuer,
						readerChunk,
					)
				}
			}

			outboxWorker = New(r.pool, r.cfg, r.logger, handlers).
				WithMetrics(r.metrics).
				WithClaimFilter(r.roles.OutboxFilter()).
				WithDeadLetter(deadLetters...)
			if batchHandler != nil {
				outboxWorker = outboxWorker.WithBatchHandler(CoreChangeEventType, batchHandler)
			}
		}

		r.mu.Lock()
		alreadyStopped := r.stopped
		r.cancelRun = cancelRun
		r.stopCleanup = stopCleanup
		r.outboxDone = outboxDone
		r.outbox = outboxWorker
		r.loops = loops
		r.mu.Unlock()

		if alreadyStopped {
			if outboxWorker != nil {
				outboxWorker.Stop()
			}
			stopCleanup()
		}

		for i, runner := range runners {
			done := loops[i].done
			fn := runner.fn
			go func() {
				defer close(done)
				fn(cleanupCtx)
			}()
		}

		if outboxWorker != nil {
			go func() {
				defer close(outboxDone)
				outboxWorker.Run(runCtx)
			}()
		} else {
			close(outboxDone)
			r.logger.Info("worker started",
				"database", fmt.Sprintf("%s@%s:%s/%s", r.cfg.DatabaseUser, r.cfg.DatabaseHost,
					r.cfg.DatabasePort, r.cfg.DatabaseName),
				"roles", r.roles.Strings(),
				"db_pool_mode", r.cfg.DBPoolMode,
				"db_query_exec_mode", r.cfg.DBQueryExecMode,
				"outbox_loop", false)
		}
	})
}

// OutboxDone returns a channel closed once the outbox loop has stopped (or
// already closed when the configured roles do not run an outbox loop).
func (r *Runtime) OutboxDone() <-chan struct{} {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.outboxDone
}

// Stop asks the outbox loop to drain its in-flight batch and cancels
// background cleanup/scheduler loops without aborting in-flight outbox work.
func (r *Runtime) Stop() {
	r.stopOnce.Do(func() {
		r.mu.Lock()
		r.stopped = true
		outbox := r.outbox
		stopCleanup := r.stopCleanup
		r.mu.Unlock()
		if outbox != nil {
			outbox.Stop()
		}
		if stopCleanup != nil {
			stopCleanup()
		}
	})
}

// Shutdown stops the runtime and waits within the configured shutdown budgets
// for the outbox loop to commit in-flight work and every active background loop
// to exit. If the outbox drain exceeds ShutdownWait, runCtx is cancelled and a
// short lease-release grace window runs before continuing to drain background loops.
func (r *Runtime) Shutdown() error {
	r.Stop()
	r.mu.Lock()
	outboxDone := r.outboxDone
	cancelRun := r.cancelRun
	loops := append([]namedLoop(nil), r.loops...)
	r.mu.Unlock()

	var errs []error
	if outboxDone != nil {
		outboxTimer := time.NewTimer(r.cfg.ShutdownWait)
		select {
		case <-outboxDone:
			outboxTimer.Stop()
		case <-outboxTimer.C:
			errs = append(errs, fmt.Errorf("worker shutdown exceeded DOCFABRIC_WORKER_SHUTDOWN_TIMEOUT (%s)", r.cfg.ShutdownWait))
			if cancelRun != nil {
				cancelRun()
			}
			// Give outbox lease release (context.WithoutCancel) a bounded chance to finish.
			grace := min(2*time.Second, r.cfg.ShutdownWait)
			graceTimer := time.NewTimer(grace)
			select {
			case <-outboxDone:
			case <-graceTimer.C:
			}
			graceTimer.Stop()
		}
	}
	if cancelRun != nil {
		cancelRun()
	}
	deadline := time.Now().Add(2 * r.cfg.ShutdownWait)
	for _, loop := range loops {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			errs = append(errs, fmt.Errorf("shutdown exceeded loop exit budget (2 * DOCFABRIC_WORKER_SHUTDOWN_TIMEOUT) while waiting for %s", loop.name))
			break
		}
		timer := time.NewTimer(remaining)
		select {
		case <-loop.done:
			timer.Stop()
		case <-timer.C:
			errs = append(errs, fmt.Errorf("shutdown loop %s did not exit within 2 * DOCFABRIC_WORKER_SHUTDOWN_TIMEOUT (%s)", loop.name, 2*r.cfg.ShutdownWait))
		}
	}
	return errors.Join(errs...)
}
