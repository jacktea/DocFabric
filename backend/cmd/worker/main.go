// Command worker runs the DocFabric outbox worker skeleton (P0-T015): it
// claims outbox_events with FOR UPDATE SKIP LOCKED, records success and
// failure, retries with a bounded exponential schedule and dead-letters
// events that exhaust their attempts. P3-T006 registers the selective Publication
// builder; unrelated business event kinds still fail their attempts honestly.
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

	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func main() {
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

	storeConfig, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		logger.Error("worker object storage configuration error", "error", err.Error())
		os.Exit(1)
	}
	store := storage.New(storeConfig)
	theWorker := worker.New(pool, cfg, logger, map[string]worker.Handler{
		worker.ProbeEventType:      worker.ProbeHandler(logger),
		worker.CoreChangeEventType: worker.PublicationBuildHandler(pool, store),
	})
	done := make(chan struct{})
	go func() {
		theWorker.Run(context.Background())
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
	case <-done:
	}

	select {
	case <-done:
	case <-time.After(cfg.ShutdownWait):
		// The claim transaction aborts with the process; the unfinished
		// event stays pending and is redelivered (at-least-once).
		logger.Error("worker shutdown exceeded the timeout; the in-flight event returns to the queue",
			"timeout", cfg.ShutdownWait.String())
		os.Exit(1)
	}
	pool.Close()
	logger.Info("database pool closed")
	logger.Info("shutdown complete", "reason", reason)
	os.Exit(0)
}
