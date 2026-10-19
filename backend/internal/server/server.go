package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// newPool connects to PostgreSQL through the standard libpq environment
// (PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE/...), the same variables the
// migration tooling uses. An empty connection string makes pgx read that
// environment directly, so no secret is duplicated here.
func newPool(ctx context.Context, cfg Config) (*pgxpool.Pool, error) {
	poolConfig, err := pgxpool.ParseConfig("")
	if err != nil {
		return nil, fmt.Errorf("parse libpq database configuration: %w", err)
	}
	poolConfig.ConnConfig.ConnectTimeout = cfg.ConnectTimeout
	if _, ok := poolConfig.ConnConfig.RuntimeParams["application_name"]; !ok {
		poolConfig.ConnConfig.RuntimeParams["application_name"] = "docfabric-server"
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

// NewRouter builds the operational health routes and mounts the generated
// Core strict handler under /api/v1 (the OpenAPI server base path).
func NewRouter(db Pinger, coreAPI coreapi.StrictServerInterface) http.Handler {
	coreHandler := coreapi.HandlerWithOptions(
		coreapi.NewStrictHandlerWithOptions(coreAPI, nil, coreapi.StrictHTTPServerOptions{
			// Only the business-gap sentinel is mapped here. Binding failures
			// keep the generated text/plain 400 defaults; the problem+json
			// protocol, 428 and permission masking belong to later tasks.
			ResponseErrorHandlerFunc: func(w http.ResponseWriter, _ *http.Request, err error) {
				if errors.Is(err, core.ErrNotImplemented) {
					http.Error(w,
						"DocFabric Core business operations are not implemented yet (P0-T014 skeleton)",
						http.StatusNotImplemented)
					return
				}
				http.Error(w, err.Error(), http.StatusInternalServerError)
			},
		}),
		coreapi.StdHTTPServerOptions{BaseURL: "/api/v1"},
	)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", handleHealthz)
	mux.Handle("GET /readyz", readyHandler(db))
	if projects, ok := coreAPI.(interface {
		ProjectHandler(http.Handler) http.Handler
	}); ok {
		coreHandler = projects.ProjectHandler(coreHandler)
	}
	mux.Handle("/api/v1/", coreHandler)
	return mux
}

// Run starts the server and blocks until a SIGINT/SIGTERM triggers graceful
// shutdown. It returns nil only after the listener drained and the database
// pool is closed; startup failures return a diagnosable error instead.
func Run(ctx context.Context, cfg Config, logger *slog.Logger) error {
	pool, err := newPool(ctx, cfg)
	if err != nil {
		return err
	}
	logger.Info("database connection established",
		"host", cfg.DatabaseHost, "port", cfg.DatabasePort,
		"database", cfg.DatabaseName, "user", cfg.DatabaseUser)

	listener, err := net.Listen("tcp", cfg.Addr)
	if err != nil {
		pool.Close()
		return fmt.Errorf("listen on %s: %w", cfg.Addr, err)
	}
	httpServer := &http.Server{
		Handler:           NewRouter(pool, core.New(pool)),
		ReadHeaderTimeout: cfg.ReadHeaderTimeout,
	}
	serveErr := make(chan error, 1)
	go func() { serveErr <- httpServer.Serve(listener) }()
	logger.Info("http server listening", "addr", listener.Addr().String(), "api", "/api/v1")

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)

	select {
	case err := <-serveErr:
		pool.Close()
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return fmt.Errorf("http server: %w", err)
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
		logger.Info("shutdown signal received", "signal", sig.String())
	case <-ctx.Done():
		logger.Info("context canceled; shutting down")
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	if err := httpServer.Shutdown(shutdownCtx); err != nil {
		pool.Close()
		return fmt.Errorf("drain HTTP server within %s: %w", cfg.ShutdownTimeout, err)
	}
	pool.Close()
	logger.Info("database pool closed")
	logger.Info("shutdown complete")
	return nil
}
