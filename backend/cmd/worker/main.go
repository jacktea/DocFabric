// Command worker runs the DocFabric background worker (P0-T015 skeleton,
// P3-T006 Publication builder, P4-T002 admin search projection, P4-T004 reader
// search projection, P8-T033 fast/slow role isolation): it claims outbox_events
// with FOR UPDATE SKIP LOCKED according to DOCFABRIC_WORKER_ROLES, records
// success and failure, retries with a bounded exponential schedule and
// dead-letters events that exhaust their attempts.
//
// Exit codes: 0 after a clean shutdown (in-flight loops finished); 1 for a
// configuration, database or shutdown-timeout failure; 130/143 on a forced
// second shutdown signal.
package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/assetpreview/renderer"
	"github.com/jacktea/DocFabric/backend/internal/migrate"
	"github.com/jacktea/DocFabric/backend/internal/observability"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func main() {
	os.Exit(run())
}

func run() int {
	return runArgs(os.Args[1:], os.LookupEnv, os.Stdout, os.Stderr)
}

func runArgs(args []string, getenv func(string) (string, bool), stdout, stderr io.Writer) int {
	// Container health probe (P3-T029) and production backup/restore/rebuild
	// operations (P8-T039 / ADR-080): one-shot commands read env config only
	// and exit without starting the resident outbox or scheduler loops.
	if len(args) > 0 {
		switch args[0] {
		case "healthcheck":
			return worker.HealthcheckCommand(getenv)
		case "rebuild-search":
			return worker.RebuildSearchCommand(args[1:], getenv, stdout, stderr)
		case "object-backup":
			return worker.ObjectBackupCommand(args[1:], getenv, stdout, stderr)
		case "object-restore":
			return worker.ObjectRestoreCommand(args[1:], getenv, stdout, stderr)
		case "backup-verify":
			return worker.BackupVerifyCommand(args[1:], getenv, stdout, stderr)
		}
	}
	if handled, err := renderer.Child(args, os.Stdin, stdout); handled {
		if err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		return 0
	}
	executable, err := os.Executable()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	cfg, err := worker.LoadConfig(getenv)
	if err != nil {
		fmt.Fprintf(stderr, "worker configuration error: %v\n", err)
		return 1
	}
	logger := worker.NewLogger(cfg.LogLevel)

	pool, err := worker.NewPool(context.Background(), cfg)
	if err != nil {
		logger.Error("worker exited with error", "error", err.Error())
		return 1
	}
	defer pool.Close()
	logger.Info("database connection established",
		"host", cfg.DatabaseHost, "port", cfg.DatabasePort,
		"database", cfg.DatabaseName, "user", cfg.DatabaseUser,
		"roles", cfg.Roles.Strings(),
		"db_pool_mode", cfg.DBPoolMode,
		"db_query_exec_mode", cfg.DBQueryExecMode)

	migrations, err := migrate.LoadEmbedded()
	if err != nil {
		logger.Error("embedded migrations invalid", "error", err.Error())
		return 1
	}
	if err := migrate.Verify(context.Background(), pool, migrations); err != nil {
		logger.Error("database schema check failed", "error", err.Error())
		return 1
	}
	logger.Info("database schema verified", "migrations", len(migrations))

	var store storage.ObjectStore
	if cfg.Roles.NeedsStorage() {
		storeConfig, err := storage.LoadConfig(getenv)
		if err != nil {
			logger.Error("worker object storage configuration error", "error", err.Error())
			return 1
		}
		store = storage.New(storeConfig)
	}

	var engine *search.Meili
	if cfg.Roles.NeedsMeilisearch() {
		engine, err = search.NewMeili(search.MeiliConfig{
			Endpoint: cfg.MeiliEndpoint,
			APIKey:   cfg.MeiliAPIKey,
		})
		if err != nil {
			logger.Error("worker search engine configuration error", "error", err.Error())
			return 1
		}
	}

	rt := worker.NewRuntime(pool, cfg, worker.RuntimeDeps{
		Store:      store,
		Engine:     engine,
		Executable: executable,
		Logger:     logger,
	})
	metricsServer, err := observability.StartMetricsServer(cfg.Metrics, rt.Metrics().Registry(), logger)
	if err != nil {
		logger.Error("worker metrics listener failed", "error", err.Error())
		pool.Close()
		return 1
	}
	rt.Start(context.Background())

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)

	var outboxDone <-chan struct{}
	if cfg.Roles.NeedsOutboxLoop() {
		outboxDone = rt.OutboxDone()
	}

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
	case <-outboxDone:
	}

	shutdownErr := rt.Shutdown()
	if metricsServer != nil {
		metricsCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = metricsServer.Shutdown(metricsCtx)
		cancel()
	}
	pool.Close()
	logger.Info("database pool closed")
	if shutdownErr != nil {
		logger.Error("worker shutdown failed", "error", shutdownErr.Error())
		return 1
	}
	logger.Info("shutdown complete", "reason", reason)
	return 0
}
