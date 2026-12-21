package server

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/console"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/migrate"
	"github.com/jacktea/DocFabric/backend/internal/observability"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

// applyDBPoolConfig configures pgxpool settings and PgBouncer protocol
// compatibility on an existing pgxpool.Config.
func applyDBPoolConfig(poolConfig *pgxpool.Config, cfg Config) error {
	if poolConfig == nil || poolConfig.ConnConfig == nil {
		return errors.New("database pool config is nil")
	}
	poolMode := strings.ToLower(strings.TrimSpace(cfg.DBPoolMode))
	if poolMode == "" {
		poolMode = DefaultDBPoolMode
	}
	switch poolMode {
	case DBPoolModeSession, DBPoolModeTransaction:
	default:
		return fmt.Errorf("DOCFABRIC_DB_POOL_MODE %q is invalid: want session or transaction", cfg.DBPoolMode)
	}
	queryModeName := strings.ToLower(strings.TrimSpace(cfg.DBQueryExecMode))
	if queryModeName == "" || queryModeName == DBQueryExecModeAuto {
		queryModeName = defaultQueryExecModeForPool(poolMode)
	}
	if poolMode == DBPoolModeTransaction &&
		(queryModeName == DBQueryExecModeCacheStatement || queryModeName == DBQueryExecModeDescribeExec) {
		return fmt.Errorf(
			"DOCFABRIC_DB_QUERY_EXEC_MODE %q is incompatible with DOCFABRIC_DB_POOL_MODE=transaction",
			queryModeName,
		)
	}
	execMode, err := resolvePGXQueryExecMode(queryModeName)
	if err != nil {
		return err
	}
	poolConfig.ConnConfig.DefaultQueryExecMode = execMode
	if cfg.ConnectTimeout > 0 {
		poolConfig.ConnConfig.ConnectTimeout = cfg.ConnectTimeout
	}
	if cfg.DBMaxConns > 0 {
		poolConfig.MaxConns = cfg.DBMaxConns
	}
	if cfg.DBMinConns >= 0 {
		poolConfig.MinConns = cfg.DBMinConns
	}
	if poolConfig.MinConns > poolConfig.MaxConns {
		poolConfig.MinConns = poolConfig.MaxConns
	}
	if cfg.DBMaxConnLifetime > 0 {
		poolConfig.MaxConnLifetime = cfg.DBMaxConnLifetime
	}
	if cfg.DBMaxConnLifetimeJitter > 0 {
		poolConfig.MaxConnLifetimeJitter = cfg.DBMaxConnLifetimeJitter
	}
	if cfg.DBMaxConnIdleTime > 0 {
		poolConfig.MaxConnIdleTime = cfg.DBMaxConnIdleTime
	}
	if cfg.DBHealthCheckPeriod > 0 {
		poolConfig.HealthCheckPeriod = cfg.DBHealthCheckPeriod
	}
	if poolConfig.ConnConfig.RuntimeParams == nil {
		poolConfig.ConnConfig.RuntimeParams = make(map[string]string)
	}
	if _, ok := poolConfig.ConnConfig.RuntimeParams["application_name"]; !ok {
		poolConfig.ConnConfig.RuntimeParams["application_name"] = "docfabric-server"
	}
	if poolMode == DBPoolModeTransaction {
		// PgBouncer transaction pooling rejects untracked startup GUC parameters
		// such as statement_timeout/lock_timeout unless explicitly ignored; apply
		// server-side role timeouts via ALTER ROLE and pooler timeouts instead.
		delete(poolConfig.ConnConfig.RuntimeParams, "statement_timeout")
		delete(poolConfig.ConnConfig.RuntimeParams, "lock_timeout")
		delete(poolConfig.ConnConfig.RuntimeParams, "idle_in_transaction_session_timeout")
	} else {
		if _, ok := poolConfig.ConnConfig.RuntimeParams["statement_timeout"]; !ok && cfg.DBStatementTimeout > 0 {
			poolConfig.ConnConfig.RuntimeParams["statement_timeout"] = strconv.FormatInt(cfg.DBStatementTimeout.Milliseconds(), 10)
		}
		if _, ok := poolConfig.ConnConfig.RuntimeParams["lock_timeout"]; !ok && cfg.DBLockTimeout > 0 {
			poolConfig.ConnConfig.RuntimeParams["lock_timeout"] = strconv.FormatInt(cfg.DBLockTimeout.Milliseconds(), 10)
		}
		if _, ok := poolConfig.ConnConfig.RuntimeParams["idle_in_transaction_session_timeout"]; !ok && cfg.DBIdleInTxTimeout > 0 {
			poolConfig.ConnConfig.RuntimeParams["idle_in_transaction_session_timeout"] = strconv.FormatInt(cfg.DBIdleInTxTimeout.Milliseconds(), 10)
		}
	}
	return nil
}

func buildPoolConfig(cfg Config) (*pgxpool.Config, error) {
	poolConfig, err := pgxpool.ParseConfig("")
	if err != nil {
		return nil, fmt.Errorf("parse libpq database configuration: %w", err)
	}
	if err := applyDBPoolConfig(poolConfig, cfg); err != nil {
		return nil, err
	}
	return poolConfig, nil
}

// newPool connects to PostgreSQL through the standard libpq environment
// (PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE/...), the same variables the
// migration tooling uses. An empty connection string makes pgx read that
// environment directly, so no secret is duplicated here.
func newPool(ctx context.Context, cfg Config) (*pgxpool.Pool, error) {
	return newPoolWithTracer(ctx, cfg, nil)
}

func newPoolWithTracer(ctx context.Context, cfg Config, tracer pgx.QueryTracer) (*pgxpool.Pool, error) {
	poolConfig, err := buildPoolConfig(cfg)
	if err != nil {
		return nil, err
	}
	if tracer != nil {
		poolConfig.ConnConfig.Tracer = tracer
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

// NewRouter builds the operational health routes and mounts the generated
// Core strict handler under /api/v1 (the OpenAPI server base path). An
// optional object store pinger joins the readiness probe.
func NewRouter(db Pinger, coreAPI coreapi.StrictServerInterface, store ...Pinger) http.Handler {
	return NewRouterWithMetrics(DefaultServerMetrics(), db, coreAPI, store...)
}

// NewRouterWithMetrics builds the application router instrumented with the
// supplied metrics set. /metrics is deliberately never mounted on this mux:
// it exists only on the independent observability listener.
func NewRouterWithMetrics(metrics *ServerMetrics, db Pinger, coreAPI coreapi.StrictServerInterface, store ...Pinger) http.Handler {
	coreHandler := coreapi.HandlerWithOptions(
		coreapi.NewStrictHandlerWithOptions(coreAPI, nil, coreapi.StrictHTTPServerOptions{
			// Only the business-gap sentinel is mapped here. Binding failures
			// keep the generated text/plain 400 defaults; the problem+json
			// protocol, 428 and permission masking belong to later tasks.
			ResponseErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
				if errors.Is(err, core.ErrNotImplemented) {
					http.Error(w,
						"DocFabric Core business operations are not implemented yet (P0-T014 skeleton)",
						http.StatusNotImplemented)
					return
				}
				slog.Error("core strict handler failed",
					"method", r.Method,
					"path", r.URL.Path,
					"error", err.Error(),
				)
				w.Header().Set("Content-Type", "application/problem+json")
				w.Header().Set("Cache-Control", "no-store")
				w.WriteHeader(http.StatusInternalServerError)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"type":   "urn:docfabric:problem:internal-error",
					"title":  "Internal error",
					"status": http.StatusInternalServerError,
					"code":   "INTERNAL_ERROR",
				})
			},
		}),
		coreapi.StdHTTPServerOptions{
			BaseURL: "/api/v1",
			Middlewares: []coreapi.MiddlewareFunc{
				coreRouteCaptureMiddleware,
			},
		},
	)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", handleHealthz)
	mux.Handle("GET /readyz", readyHandler(db, store...))
	if projects, ok := coreAPI.(interface {
		ProjectHandler(http.Handler) http.Handler
	}); ok {
		coreHandler = projects.ProjectHandler(coreHandler)
	}
	// P7-T004: optional reader credentials are resolved before the generated
	// public reader handlers, so restricted Sites can gate on a live principal.
	if readers, ok := coreAPI.(interface {
		PublicReaderHandler(http.Handler) http.Handler
	}); ok {
		coreHandler = readers.PublicReaderHandler(coreHandler)
	}
	mux.Handle("/api/v1/", publicReaderCORS(coreHandler))
	// P3-T051: mount the admin MCP endpoint on the exact /mcp/v1 path without
	// publicReaderCORS so browser wildcards are never exposed and Bearer-only
	// auth stays enforced.
	if mcpAPI, ok := coreAPI.(interface {
		AdminMCPHandler() http.Handler
	}); ok {
		mux.Handle("/mcp/v1", mcpAPI.AdminMCPHandler())
	}
	// P3-T028: the production admin-web build is embedded in the binary and
	// served same-origin under /admin. The longest-pattern match layers on top
	// of the routes above without changing any of them.
	mux.Handle("GET /admin", http.RedirectHandler(console.Prefix, http.StatusSeeOther))
	mux.Handle("GET /admin/", console.Handler())
	return metricsMiddleware(metrics, gunzipRequestMiddleware(gzipMiddleware(mux)))
}

const (
	maxCompressedRequestBodyBytes   int64 = 16 << 20
	maxDecompressedRequestBodyBytes int64 = 24 << 20
)

type gunzipReadCloser struct {
	io.Reader
	once     sync.Once
	closeFn  func() error
	closeErr error
}

func (g *gunzipReadCloser) Close() error {
	g.once.Do(func() {
		if g.closeFn != nil {
			g.closeErr = g.closeFn()
		}
	})
	return g.closeErr
}

func parseRequestContentEncoding(values []string) (string, error) {
	var nonIdentity []string
	for _, headerVal := range values {
		if strings.TrimSpace(headerVal) == "" {
			continue
		}
		for _, part := range strings.Split(headerVal, ",") {
			token := strings.ToLower(strings.TrimSpace(part))
			if token == "" {
				return "", fmt.Errorf("empty content-encoding token")
			}
			if token == "identity" {
				continue
			}
			nonIdentity = append(nonIdentity, token)
		}
	}
	if len(nonIdentity) == 0 {
		return "", nil
	}
	if len(nonIdentity) == 1 && nonIdentity[0] == "gzip" {
		return "gzip", nil
	}
	return "", fmt.Errorf("unsupported content-encoding: %v", nonIdentity)
}

func writeMalformedRequestProblem(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusBadRequest)
	_, _ = w.Write([]byte("{\"type\":\"urn:docfabric:problem:malformed-request\",\"title\":\"Malformed request\",\"status\":400,\"code\":\"MALFORMED_REQUEST\"}\n"))
}

// gunzipRequestMiddleware transparently decompresses single `Content-Encoding: gzip`
// request bodies before downstream JSON parsers apply route-specific limits,
// bounding both compressed and decompressed sizes and failing closed on
// unsupported or stacked encodings.
func gunzipRequestMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if encValues := r.Header.Values("Content-Encoding"); len(encValues) > 0 {
			encoding, err := parseRequestContentEncoding(encValues)
			if err != nil {
				writeMalformedRequestProblem(w)
				return
			}
			if encoding == "gzip" && r.Body != nil {
				compressedLimited := http.MaxBytesReader(w, r.Body, maxCompressedRequestBodyBytes)
				gr, err := gzip.NewReader(compressedLimited)
				if err != nil {
					_ = compressedLimited.Close()
					w.Header().Set("Content-Type", "application/problem+json")
					w.Header().Set("Cache-Control", "no-store")
					var tooLarge *http.MaxBytesError
					if errors.As(err, &tooLarge) {
						w.WriteHeader(http.StatusRequestEntityTooLarge)
						_, _ = w.Write([]byte("{\"type\":\"urn:docfabric:problem:payload-too-large\",\"title\":\"Payload too large\",\"status\":413,\"code\":\"PAYLOAD_TOO_LARGE\"}\n"))
						return
					}
					writeMalformedRequestProblem(w)
					return
				}
				decompressedLimited := http.MaxBytesReader(w, gr, maxDecompressedRequestBodyBytes)
				wrapped := &gunzipReadCloser{
					Reader: decompressedLimited,
					closeFn: func() error {
						dErr := decompressedLimited.Close()
						bErr := compressedLimited.Close()
						if dErr != nil {
							return dErr
						}
						return bErr
					},
				}
				r.Body = wrapped
				r.Header.Del("Content-Encoding")
				r.ContentLength = -1
				defer func() {
					_ = wrapped.Close()
				}()
			}
		}
		next.ServeHTTP(w, r)
	})
}

func acceptsGzipEncoding(r *http.Request) bool {
	header := r.Header.Get("Accept-Encoding")
	if header == "" {
		return false
	}
	for _, part := range strings.Split(header, ",") {
		token := strings.TrimSpace(strings.ToLower(part))
		if token == "gzip" || (strings.HasPrefix(token, "gzip;") && !strings.Contains(token, "q=0")) {
			return true
		}
	}
	return false
}

func isPrecompressedMediaType(contentType string) bool {
	ct := strings.ToLower(strings.TrimSpace(strings.SplitN(contentType, ";", 2)[0]))
	switch ct {
	case "text/event-stream",
		"image/png", "image/jpeg", "image/webp", "image/avif", "image/gif",
		"application/zip", "application/gzip", "application/pdf",
		"application/epub+zip",
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		"application/octet-stream", "font/woff2", "font/woff":
		return true
	default:
		return false
	}
}

type gzipResponseWriter struct {
	http.ResponseWriter
	writer      io.Writer
	gz          *gzip.Writer
	wroteHeader bool
	bypass      bool
}

func (g *gzipResponseWriter) WriteHeader(status int) {
	if g.wroteHeader {
		return
	}
	g.wroteHeader = true
	if status == http.StatusNoContent || status == http.StatusNotModified ||
		status < 200 ||
		g.Header().Get("Content-Encoding") != "" ||
		isPrecompressedMediaType(g.Header().Get("Content-Type")) {
		g.bypass = true
		g.ResponseWriter.WriteHeader(status)
		return
	}
	g.Header().Del("Content-Length")
	g.Header().Set("Content-Encoding", "gzip")
	g.Header().Add("Vary", "Accept-Encoding")
	g.gz = gzip.NewWriter(g.ResponseWriter)
	g.writer = g.gz
	g.ResponseWriter.WriteHeader(status)
}

func (g *gzipResponseWriter) Write(p []byte) (int, error) {
	if !g.wroteHeader {
		g.WriteHeader(http.StatusOK)
	}
	if g.bypass {
		return g.ResponseWriter.Write(p)
	}
	return g.writer.Write(p)
}

func (g *gzipResponseWriter) Flush() {
	if g.gz != nil {
		_ = g.gz.Flush()
	}
	if flusher, ok := g.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func gzipMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead ||
			r.Header.Get("Upgrade") != "" ||
			strings.HasSuffix(r.URL.Path, "/stream") ||
			strings.HasSuffix(r.URL.Path, "/ai/ask") ||
			!acceptsGzipEncoding(r) {
			next.ServeHTTP(w, r)
			return
		}
		gw := &gzipResponseWriter{ResponseWriter: w}
		defer func() {
			if gw.gz != nil {
				_ = gw.gz.Close()
			}
		}()
		next.ServeHTTP(gw, r)
	})
}

// publicReaderCORS marks the anonymous /public/sites reads and the P8-T004
// reader analytics writes as consumable from any origin (P4-T005/P8-T004):
// deployed reader sites are static exports on their own origin, and the reader
// search page and feedback widget are browser callers of the gateway. Only the
// anonymous public paths carry the wildcard header — authenticated operations
// never do — and the analytics POST preflight is answered explicitly. A
// credentialed request is never exposed to a wildcard origin (P7-T004).
func publicReaderCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		credentialed := len(r.Header.Values("Authorization")) > 0
		if !credentialed {
			_, credentialErr := r.Cookie("docfabric_session")
			credentialed = credentialErr == nil
		}
		analyticsWrite := r.Method == http.MethodPost &&
			(strings.HasSuffix(r.URL.Path, "/analytics/page-views") ||
				strings.HasSuffix(r.URL.Path, "/analytics/feedback") ||
				strings.HasSuffix(r.URL.Path, "/ai/ask"))
		// The wildcard origin is anonymous-only (P7-T004): a restricted reader
		// request carries credentials and must not be exposed to any origin.
		if !credentialed && strings.HasPrefix(r.URL.Path, "/api/v1/public/sites/") &&
			(r.Method == http.MethodGet || r.Method == http.MethodOptions || analyticsWrite) {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			if r.Method == http.MethodOptions {
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Accept, Content-Type")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// newStore connects the Asset object store: it verifies the configured
// bucket is reachable and creates it when absent (buckets are created on
// demand by application code per the local infrastructure decision). A store
// that is still starting (connection errors, 5xx) is retried until the
// configured timeout elapses; a definite rejection such as 403 fails at once.
// The secret key is never logged; failures name endpoint and bucket only.
func newStore(ctx context.Context, cfg Config) (*storage.Client, error) {
	store := storage.New(cfg.Storage)
	deadline := time.Now().Add(cfg.Storage.Timeout)
	var err error
	for {
		attemptCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		err = store.EnsureBucket(attemptCtx)
		cancel()
		var rejected *storage.Error
		if err == nil || (errors.As(err, &rejected) && rejected.Status < 500) || time.Now().After(deadline) {
			break
		}
		select {
		case <-ctx.Done():
			err = ctx.Err()
		case <-time.After(500 * time.Millisecond):
			continue
		}
		break
	}
	if err != nil {
		return nil, fmt.Errorf("connect to object storage %s bucket %s: %w", cfg.Storage.Endpoint, cfg.Storage.Bucket, err)
	}
	return store, nil
}

func ensureDatabaseSchema(ctx context.Context, pool *pgxpool.Pool, autoMigrate bool, logger *slog.Logger) error {
	migrations, err := migrate.LoadEmbedded()
	if err != nil {
		return fmt.Errorf("load embedded migrations: %w", err)
	}
	if autoMigrate {
		applied, err := migrate.Apply(ctx, pool, migrations)
		if err != nil {
			return fmt.Errorf("auto-migrate database schema: %w", err)
		}
		logger.Info("database schema migrated", "migrations", len(applied))
		return nil
	}
	if err := migrate.Verify(ctx, pool, migrations); err != nil {
		return err
	}
	logger.Info("database schema verified", "migrations", len(migrations))
	return nil
}

// Run starts the server and blocks until a SIGINT/SIGTERM triggers graceful
// shutdown. It returns nil only after the listener drained and the database
// pool is closed; startup failures return a diagnosable error instead.
func Run(ctx context.Context, cfg Config, logger *slog.Logger) error {
	// Module code (core) logs through the default logger; keep one JSON stream.
	slog.SetDefault(logger)
	metrics := NewServerMetrics(observability.NewRegistry())
	pool, err := newPoolWithTracer(ctx, cfg, observability.NewSQLStateTracer(metrics.RecordDBError))
	if err != nil {
		return err
	}
	metrics.RegisterDBPool(pool)
	logger.Info("database connection established",
		"host", cfg.DatabaseHost, "port", cfg.DatabasePort,
		"database", cfg.DatabaseName, "user", cfg.DatabaseUser,
		"db_pool_mode", cfg.DBPoolMode,
		"db_query_exec_mode", cfg.DBQueryExecMode,
		"db_max_conns", cfg.DBMaxConns)
	if err := ensureDatabaseSchema(ctx, pool, cfg.AutoMigrate, logger); err != nil {
		pool.Close()
		return err
	}
	logger.Info("connecting object storage",
		"endpoint", cfg.Storage.Endpoint, "bucket", cfg.Storage.Bucket, "timeout", cfg.Storage.Timeout.String())
	store, err := newStore(ctx, cfg)
	if err != nil {
		pool.Close()
		return err
	}
	logger.Info("object storage bucket ready",
		"endpoint", cfg.Storage.Endpoint, "region", cfg.Storage.Region,
		"bucket", cfg.Storage.Bucket, "prefix", cfg.Storage.Prefix)

	listener, err := net.Listen("tcp", cfg.Addr)
	if err != nil {
		pool.Close()
		return fmt.Errorf("listen on %s: %w", cfg.Addr, err)
	}
	metricsServer, err := observability.StartMetricsServer(cfg.Metrics, metrics.Registry(), logger)
	if err != nil {
		_ = listener.Close()
		pool.Close()
		return fmt.Errorf("start metrics listener on %s: %w", cfg.Metrics.Addr, err)
	}
	defer func() {
		if metricsServer == nil {
			return
		}
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = metricsServer.Shutdown(shutdownCtx)
	}()
	var searchClient *search.Meili
	if cfg.MeiliEndpoint != "" {
		m, err := search.NewMeili(search.MeiliConfig{
			Endpoint: cfg.MeiliEndpoint,
			APIKey:   cfg.MeiliAPIKey,
		})
		if err != nil {
			logger.Warn("invalid meilisearch configuration", "error", err)
		} else {
			searchClient = m
			logger.Info("meilisearch client configured", "endpoint", cfg.MeiliEndpoint)
		}
	}
	coreInstance := core.NewWithStorage(pool, store).
		WithInlineDocumentLinks(cfg.InlineDocumentLinks).
		WithTrustedProxies(cfg.TrustedProxies).
		WithPublicationMaxBytes(cfg.PublicationMaxBytes)
	if searchClient != nil {
		coreInstance = coreInstance.WithSearch(searchClient)
	}
	coreInstance = coreInstance.WithTransfer(core.TransferConfig{
		Retention:                         cfg.ExportRetention,
		MaxScopeDocuments:                 cfg.MaxExportDocuments,
		ImportMaxDocuments:                cfg.ImportMaxDocuments,
		ImportMaxFiles:                    cfg.ImportMaxFiles,
		SiteNavigationMaxNodes:            cfg.SiteNavigationMaxNodes,
		TypstBin:                          cfg.TypstBin,
		TypstFontDir:                      cfg.TypstFontDir,
		TypstPackageCache:                 cfg.TypstPackageCache,
		ExportTimeout:                     cfg.ExportTimeout,
		ImportArchiveMaxBytes:             cfg.ImportArchiveMaxBytes,
		ImportArchiveMaxUncompressedBytes: cfg.ImportArchiveMaxUncompressedBytes,
	}).WithIdentity(core.IdentityConfig{
		SecretKey:      cfg.OIDCSecretKey,
		SessionTTL:     cfg.SessionTTL,
		CookieSecure:   cfg.SessionCookieSecure,
		HTTPTimeout:    cfg.OIDCHTTPTimeout,
		ConsoleOrigins: cfg.ConsoleOrigins,
	}).WithRenderer(core.RendererConfig{
		PublicURL:     cfg.RendererPublicURL,
		InternalURL:   cfg.RendererInternalURL,
		RoutingMode:   cfg.RendererRoutingMode,
		Secret:        cfg.RendererSecret,
		AllowLoopback: cfg.RendererAllowLoopback,
	}).WithWebhook(core.WebhookConfig{
		AllowLoopback: cfg.WebhookAllowLoopback,
		Timeout:       cfg.WebhookTimeout,
	}).WithApiTryIt(core.ApiTryItConfig{
		AllowLoopback: cfg.ApiTryItAllowLoopback,
		AllowPrivate:  cfg.ApiTryItAllowPrivate,
		Timeout:       cfg.ApiTryItTimeout,
	}).WithCliDist(cfg.CliDistDir).WithAI(cfg.AI).
		WithOutboxMaxAttempts(cfg.OutboxMaxAttempts).
		WithAIUsageWriter(NewAIUsageRecorder(ai.NewPostgresUsageWriter(pool), metrics))
	if err := coreInstance.SyncBootstrapSiteRuntimes(ctx); err != nil {
		_ = listener.Close()
		pool.Close()
		return fmt.Errorf("sync bootstrap site runtimes: %w", err)
	}
	httpServer := &http.Server{
		Handler:           NewRouterWithMetrics(metrics, pool, coreInstance, store),
		ReadHeaderTimeout: cfg.ReadHeaderTimeout,
		IdleTimeout:       cfg.IdleTimeout,
		MaxHeaderBytes:    cfg.MaxHeaderBytes,
	}
	serveErr := make(chan error, 1)
	go func() { serveErr <- httpServer.Serve(listener) }()
	logger.Info("http server listening", "addr", listener.Addr().String(), "api", "/api/v1")
	logger.Info("admin console mounted", "path", console.Prefix, "embedded_build", console.Built())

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
