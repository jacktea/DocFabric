// Command worker runs the DocFabric outbox worker (P0-T015 skeleton,
// P3-T006 Publication builder, P4-T002 admin search projection, P4-T004 reader
// search projection): it claims outbox_events with FOR UPDATE SKIP LOCKED,
// records success and failure, retries with a bounded exponential schedule and
// dead-letters events that exhaust their attempts. Core changes route to the
// selective consumers: the Publication builder owns admitted build commands,
// the admin projection consumer owns the manifest's admin triggers, the reader
// projection consumer owns activation/rollback/deactivation records, and
// classified candidate/permission/irrelevant kinds are acknowledged without
// index effect. Event kinds outside the Core Events V1 vocabulary still fail
// their attempts honestly.
//
// Exit codes: 0 after a clean shutdown (the in-flight event finished); 1 for
// a configuration, database or shutdown-timeout failure; 130/143 on a forced
// second shutdown signal.
package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/analytics"
	"github.com/jacktea/DocFabric/backend/internal/assetpreview/renderer"
	"github.com/jacktea/DocFabric/backend/internal/migrate"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func main() {
	// Container health probe (P3-T029): the worker has no HTTP port, so the
	// distroless compose healthcheck pings its database dependency instead.
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(worker.HealthcheckCommand(os.LookupEnv))
	}
	if handled, err := renderer.Child(os.Args[1:], os.Stdin, os.Stdout); handled {
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	executable, err := os.Executable()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	cfg, err := worker.LoadConfig(os.LookupEnv)
	if err != nil {
		fmt.Fprintf(os.Stderr, "worker configuration error: %v\n", err)
		os.Exit(1)
	}
	logger := worker.NewLogger(cfg.LogLevel)

	pool, err := worker.NewPool(context.Background(), cfg)
	if err != nil {
		logger.Error("worker exited with error", "error", err.Error())
		os.Exit(1)
	}
	defer pool.Close()
	logger.Info("database connection established",
		"host", cfg.DatabaseHost, "port", cfg.DatabasePort,
		"database", cfg.DatabaseName, "user", cfg.DatabaseUser)

	migrations, err := migrate.LoadEmbedded()
	if err != nil {
		logger.Error("embedded migrations invalid", "error", err.Error())
		os.Exit(1)
	}
	if err := migrate.Verify(context.Background(), pool, migrations); err != nil {
		logger.Error("database schema check failed", "error", err.Error())
		os.Exit(1)
	}
	logger.Info("database schema verified", "migrations", len(migrations))

	storeConfig, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		logger.Error("worker object storage configuration error", "error", err.Error())
		os.Exit(1)
	}
	store := storage.New(storeConfig)
	engine, err := search.NewMeili(search.MeiliConfig{
		Endpoint: cfg.MeiliEndpoint,
		APIKey:   cfg.MeiliAPIKey,
	})
	if err != nil {
		logger.Error("worker search engine configuration error", "error", err.Error())
		os.Exit(1)
	}
	aiJobCfg := worker.AIJobConfig{
		EnvAI:        cfg.AI,
		SecretKey:    cfg.OIDCSecretKey,
		RetryBackoff: cfg.RetryBackoff,
		Concurrency:  cfg.AIConcurrency,
		PollInterval: cfg.PollInterval,
		Logger:       logger,
	}
	aiScheduler := worker.NewAIJobScheduler(pool, aiJobCfg)
	aiJobCfg.Scheduler = aiScheduler
	chunkCfg := worker.ChunkProjectionConfig{
		EnvAI:           cfg.AI,
		SecretKey:       cfg.OIDCSecretKey,
		Locker:          worker.NewChunkKeyLocker(),
		RetryBackoff:    cfg.RetryBackoff,
		MaxAttempts:     cfg.MaxAttempts,
		PollInterval:    cfg.PollInterval,
		QuietWindow:     cfg.ChunkQuietWindow,
		QuietWindowZero: cfg.ChunkQuietWindow == 0,
		MaxDelay:        cfg.ChunkMaxDelay,
		BatchSize:       cfg.ChunkBatchSize,
		Logger:          logger,
	}

	// P2-T106 (ADR-061 D2): the export scheduler claims document_transfer_jobs
	// directly; the outbox consumer only acknowledges the transfer.job.v1
	// dispatch event and wakes an idle slot.
	transferCfg := worker.TransferJobConfig{
		Store:                             store,
		Compiler:                          worker.NewTransferCompiler(cfg.TypstBin, cfg.TypstFontDir, cfg.TypstPackageCache, cfg.ExportTimeout),
		Logger:                            logger,
		Concurrency:                       cfg.TransferConcurrency,
		PollInterval:                      cfg.PollInterval,
		RetryBackoff:                      cfg.RetryBackoff,
		ImportArchiveMaxBytes:             cfg.ImportArchiveMaxBytes,
		ImportArchiveMaxUncompressedBytes: cfg.ImportArchiveMaxUncompressedBytes,
	}
	transferScheduler := worker.NewTransferScheduler(pool, transferCfg)
	transferCfg.Concurrency = cfg.TransferConcurrency

	buildHandler := worker.PublicationBuildHandlerWithMaxBytes(pool, store, cfg.PublicationMaxBytes)
	adminSearchBatch := worker.AdminSearchBatchProjectionHandler(pool, engine, logger)
	adminSearchSingle := worker.AdminSearchProjectionHandler(pool, engine, logger)
	readerSearch := worker.ReaderSearchProjectionHandler(pool, engine, logger)
	adminChunkEnqueuer := worker.AdminChunkDelayEnqueuer(pool, chunkCfg)
	adminChunkSingle := worker.AdminChunkDelayEnqueueHandler(pool, chunkCfg)
	readerChunkNonBlocking := worker.NonBlockingChunkConsumer(pool, search.ReaderChunkConsumer, chunkCfg, worker.ReaderChunkProjectionHandler(pool, engine, chunkCfg))

	theWorker := worker.New(pool, cfg, logger, map[string]worker.Handler{
		worker.ProbeEventType:        worker.ProbeHandler(logger),
		worker.NotificationEventType: worker.NotificationEventHandler(),
		worker.AIJobEventType:        worker.AIJobHandler(pool, aiJobCfg),
		worker.TransferJobEventType:  worker.TransferJobHandler(transferScheduler, pool, transferCfg),
		worker.CoreChangeEventType: worker.RouteCoreChangeWithChunks(
			buildHandler,
			adminSearchSingle,
			readerSearch,
			adminChunkSingle,
			readerChunkNonBlocking,
		),
	}).WithBatchHandler(
		worker.CoreChangeEventType,
		worker.RouteCoreChangeBatchWithChunks(
			buildHandler,
			adminSearchBatch,
			readerSearch,
			adminChunkEnqueuer,
			readerChunkNonBlocking,
		),
	).WithDeadLetter(worker.DeadBuildFinalizer(), worker.DeadAIJobFinalizer(logger))
	// One process-level cancellation context owns every background loop; a
	// shutdown signal cancels it so no loop can outlive its timeout budget.
	runCtx, cancelRun := context.WithCancel(context.Background())
	defer cancelRun()
	cleanupCtx, stopCleanup := context.WithCancel(runCtx)
	chunkRetryDone := make(chan struct{})
	go func() {
		defer close(chunkRetryDone)
		worker.RunChunkProjectionRetry(cleanupCtx, pool, engine, chunkCfg)
	}()
	adminChunkQueueDone := make(chan struct{})
	go func() {
		defer close(adminChunkQueueDone)
		worker.RunAdminChunkDelayQueue(cleanupCtx, pool, engine, chunkCfg)
	}()
	aiJobsDone := make(chan struct{})
	go func() {
		defer close(aiJobsDone)
		aiScheduler.Run(cleanupCtx)
	}()
	transferJobsDone := make(chan struct{})
	go func() {
		defer close(transferJobsDone)
		worker.RunTransferJobs(cleanupCtx, transferScheduler)
	}()
	transferCleanupDone := make(chan struct{})
	go func() {
		defer close(transferCleanupDone)
		worker.RunTransferCleanup(cleanupCtx, pool, store, logger, cfg.TransferCleanupInterval)
	}()
	drawingCleanupDone := make(chan struct{})
	go func() {
		defer close(drawingCleanupDone)
		worker.RunDrawingCleanup(cleanupCtx, pool, store, logger, cfg.TransferCleanupInterval)
	}()
	cleanupDone := make(chan struct{})
	go func() {
		defer close(cleanupDone)
		worker.RunAssetCleanup(cleanupCtx, pool, store, logger, cfg.PollInterval)
	}()
	previewDone := make(chan struct{})
	go func() {
		defer close(previewDone)
		worker.RunAssetPreviews(cleanupCtx, pool, store, renderer.Subprocess(executable), logger, cfg.PollInterval)
	}()
	// P8-T004 analytics retention: aggregate raw detail and enforce the frozen
	// 90-day window. The first run happens immediately, then per the configured
	// interval; the advisory lock makes restart/concurrent workers safe.
	retentionDone := make(chan struct{})
	go func() {
		defer close(retentionDone)
		analytics.RunRetention(cleanupCtx, pool, logger, cfg.AnalyticsRetentionInterval)
	}()
	aiRetentionDone := make(chan struct{})
	go func() {
		defer close(aiRetentionDone)
		ai.RunUsageRetention(cleanupCtx, pool, logger, cfg.AnalyticsRetentionInterval)
	}()
	// P8-T022: drain idempotency replay, auth state, processed outbox and
	// legacy snapshot history in bounded batches. The first sweep runs at
	// startup; cancellation stops between batches, never inside one.
	historyCleanupDone := make(chan struct{})
	go func() {
		defer close(historyCleanupDone)
		worker.RunHistoryCleanup(cleanupCtx, pool, logger, cfg.HistoryRetentionDays, cfg.HistoryCleanupInterval)
	}()
	aiWatchdogDone := make(chan struct{})
	go func() {
		defer close(aiWatchdogDone)
		worker.RunJobWatchdogs(cleanupCtx, pool, worker.DefaultAIJobStaleAfter, worker.DefaultBuildStaleAfter, cfg.MaxAttempts, worker.DefaultAIJobWatchdogInterval, logger)
	}()
	// Outbound notification delivery (ADR-071 / P3-T066, P3-T067): an
	// independent loop claims webhook_deliveries rows created by the database
	// fan-out trigger, so no event_type handler is involved.
	webhookDone := make(chan struct{})
	go func() {
		defer close(webhookDone)
		worker.RunWebhookDeliveries(cleanupCtx, pool, cfg, logger)
	}()
	webhookCleanupDone := make(chan struct{})
	go func() {
		defer close(webhookCleanupDone)
		worker.RunWebhookDeliveryCleanup(cleanupCtx, pool, logger, cfg.WebhookRetentionDays, cfg.WebhookCleanupInterval)
	}()
	// Document governance scan (ADR-071 / P3-T065): emits document.expiring and
	// document.expired once per (document, kind); a startup run always happens.
	expiryDone := make(chan struct{})
	go func() {
		defer close(expiryDone)
		worker.RunDocumentExpiryScan(cleanupCtx, pool, logger, cfg.ExpiryScanInterval, cfg.ExpiryWindowDays)
	}()
	done := make(chan struct{})
	go func() {
		theWorker.Run(runCtx)
		close(done)
	}()

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)

	reason := "run context ended"
	select {
	case sig := <-signals:
		// A second signal aborts the graceful path immediately.
		go func() {
			<-signals
			logger.Error("second shutdown signal; exiting immediately")
			if sig == syscall.SIGTERM {
				os.Exit(143)
			}
			os.Exit(130)
		}()
		reason = sig.String()
		logger.Info("shutdown signal received", "signal", reason)
		theWorker.Stop()
		cancelRun()
	case <-done:
	}

	stopCleanup()
	select {
	case <-done:
	case <-time.After(cfg.ShutdownWait):
		// The claim transaction aborts with the process; the unfinished
		// event stays pending and is redelivered (at-least-once).
		logger.Error("worker shutdown exceeded the timeout; the in-flight event returns to the queue",
			"timeout", cfg.ShutdownWait.String())
		os.Exit(1)
	}
	// Every exit channel shares one remaining budget; a loop stuck in network
	// I/O can no longer hang shutdown indefinitely.
	deadline := time.Now().Add(2 * cfg.ShutdownWait)
	for name, channel := range map[string]<-chan struct{}{
		"chunk-retry":       chunkRetryDone,
		"admin-chunk-queue": adminChunkQueueDone,
		"ai-jobs":           aiJobsDone,
		"transfer-jobs":     transferJobsDone,
		"transfer-cleanup":  transferCleanupDone,
		"drawing-cleanup":   drawingCleanupDone,
		"asset-cleanup":     cleanupDone,
		"asset-previews":    previewDone,
		"analytics-retain":  retentionDone,
		"ai-retention":      aiRetentionDone,
		"history-cleanup":   historyCleanupDone,
		"ai-watchdog":       aiWatchdogDone,
		"webhook-delivery":  webhookDone,
		"webhook-cleanup":   webhookCleanupDone,
		"document-expiry":   expiryDone,
	} {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			logger.Error("shutdown exceeded the loop exit budget", "pending_loop", name, "timeout", (2 * cfg.ShutdownWait).String())
			os.Exit(1)
		}
		select {
		case <-channel:
		case <-time.After(remaining):
			logger.Error("shutdown loop did not exit in time", "pending_loop", name)
			os.Exit(1)
		}
	}
	pool.Close()
	logger.Info("database pool closed")
	logger.Info("shutdown complete", "reason", reason)
	os.Exit(0)
}
