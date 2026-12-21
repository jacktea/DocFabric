// Package server assembles the DocFabric Core HTTP server runtime:
// configuration, logging, operational health endpoints, PostgreSQL
// connectivity and graceful shutdown. Business operations live behind the
// generated Core strict interface in internal/core.
package server

import (
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/observability"
	"github.com/jacktea/DocFabric/backend/internal/storage"
)

// Defaults for optional settings. The database target has no default on
// purpose: a server must name its database explicitly.
const (
	DefaultAddr                    = "127.0.0.1:8080"
	DefaultReadHeaderTimeout       = 10 * time.Second
	DefaultIdleTimeout             = 120 * time.Second
	DefaultMaxHeaderBytes          = 1 << 20
	DefaultShutdownTimeout         = 10 * time.Second
	DefaultLogLevel                = "info"
	DefaultDatabasePort            = "5432"
	DefaultConnectTimeout          = 5 * time.Second
	DefaultDBMaxConns              = int32(25)
	DefaultDBMinConns              = int32(2)
	DefaultDBMaxConnLifetime       = 30 * time.Minute
	DefaultDBMaxConnLifetimeJitter = time.Duration(0)
	DefaultDBMaxConnIdleTime       = 5 * time.Minute
	DefaultDBHealthCheckPeriod     = time.Minute
	DefaultDBStatementTimeout      = 30 * time.Second
	DefaultDBLockTimeout           = 10 * time.Second
	DefaultDBIdleInTxTimeout       = 30 * time.Second
	DefaultSessionTTL              = 8 * time.Hour
	DefaultOIDCHTTPTimeout         = 10 * time.Second

	DBPoolModeSession     = "session"
	DBPoolModeTransaction = "transaction"
	DefaultDBPoolMode     = DBPoolModeSession

	DBQueryExecModeAuto           = "auto"
	DBQueryExecModeCacheStatement = "cache_statement"
	DBQueryExecModeCacheDescribe  = "cache_describe"
	DBQueryExecModeDescribeExec   = "describe_exec"
	DBQueryExecModeExec           = "exec"
	DBQueryExecModeSimpleProtocol = "simple_protocol"
)

// Config is the validated server configuration. It deliberately stores no
// database secret: the connection pool reads the standard libpq environment
// (PGPASSWORD, PGPASSFILE, ...) directly and nothing here logs those values.
// Storage holds the object store settings; its secret key is needed for
// request signing and is never logged either.
type Config struct {
	// Addr is the TCP listen address; port 0 picks an ephemeral port.
	Addr              string
	ReadHeaderTimeout time.Duration
	IdleTimeout       time.Duration
	MaxHeaderBytes    int
	ShutdownTimeout   time.Duration
	LogLevel          string
	// ConnectTimeout bounds each database connection attempt.
	ConnectTimeout          time.Duration
	DBPoolMode              string
	DBQueryExecMode         string
	DBMaxConns              int32
	DBMinConns              int32
	DBMaxConnLifetime       time.Duration
	DBMaxConnLifetimeJitter time.Duration
	DBMaxConnIdleTime       time.Duration
	DBHealthCheckPeriod     time.Duration
	DBStatementTimeout      time.Duration
	DBLockTimeout           time.Duration
	DBIdleInTxTimeout       time.Duration
	// DatabaseHost/Port/User/Name mirror the libpq variables for startup
	// diagnostics; the pool re-reads the environment itself.
	DatabaseHost string
	DatabasePort string
	DatabaseUser string
	DatabaseName string
	// Storage is the S3-compatible object store for Asset versions (P1-T007);
	// the Core cannot serve Asset bytes without it, so it is required.
	Storage storage.Config
	// MeiliEndpoint/APIKey address the search engine for admin search (P4-T003).
	// The key is a server-only credential (ADR-030) and never appears in logs.
	MeiliEndpoint string
	MeiliAPIKey   string
	// OIDCSecretKey is the 32-byte AES-256-GCM key for provider client
	// secrets and PKCE verifiers (P7-T003/ADR-040). It is required so a
	// deployment cannot silently store plaintext or an ephemeral key.
	OIDCSecretKey       []byte
	SessionTTL          time.Duration
	SessionCookieSecure bool
	OIDCHTTPTimeout     time.Duration
	// ConsoleOrigins is the exact browser Origin allowlist for cookie CSRF
	// checks and password login (ADR-043). Comma-separated absolute origins.
	ConsoleOrigins []string
	// InlineDocumentLinks enables KDoc V1 inline documentLink writes
	// (ADR-048). It defaults to true in LoadConfig and can be set to false
	// for stop-write rollback while keeping reads enabled.
	InlineDocumentLinks bool
	// RendererPublicURL/InternalURL/RoutingMode/Secret/AllowLoopback configure
	// the default SiteRuntime bootstrap and /api/v1/internal/runtime/resolve
	// authentication (ADR-053 / P3-T020). Secret is never logged.
	RendererPublicURL     string
	RendererInternalURL   string
	RendererRoutingMode   string
	RendererSecret        string
	RendererAllowLoopback bool
	// WebhookAllowLoopback/WebhookTimeout configure outbound notification target
	// validation and delivery (ADR-071/P3-T064). Private ranges stay blocked even
	// when loopback is allowed for local deployments.
	WebhookAllowLoopback bool
	WebhookTimeout       time.Duration
	// ApiTryItAllowLoopback/AllowPrivate/Timeout configure the authenticated
	// admin API Try-It proxy (ADR-075). Both SSRF overrides default to false.
	ApiTryItAllowLoopback bool
	ApiTryItAllowPrivate  bool
	ApiTryItTimeout       time.Duration
	// CliDistDir is the directory of docfabric CLI builds bundled with the
	// server image and served by the CLI download operations (P3-T077/ADR-076).
	// A deployment without it reports the downloads as unavailable (404).
	CliDistDir string
	// AI holds deployment-level OpenAI-Compatible fallback configuration,
	// SSRF private/loopback overrides, and public rate limit ceiling (P9-T002).
	AI ai.EnvConfig
	// TypstBin/FontDir/PackageCache/ExportTimeout mirror the Worker's offline
	// renderer settings (P2-T105). The server never compiles PDFs; an explicitly
	// configured binary that cannot be resolved lets admission refuse a PDF job
	// with 503 EXPORT_RENDERER_UNAVAILABLE instead of queuing work that can
	// never run (ADR-061 D1/D2). Unset means "make no claim".
	TypstBin          string
	TypstFontDir      string
	TypstPackageCache string
	ExportTimeout     time.Duration
	// ExportRetention is the artifact retention window (ADR-061 D2, 24h);
	// MaxExportDocuments is the whole-scope document cap (default 10000).
	ExportRetention    time.Duration
	MaxExportDocuments int
	// SiteNavigationMaxNodes is the effective runtime node limit for site
	// navigation (DOCFABRIC_SITE_NAVIGATION_MAX_NODES, default 10000).
	SiteNavigationMaxNodes int
	// ImportMaxDocuments and ImportMaxFiles bound archive imports
	// (DOCFABRIC_IMPORT_MAX_DOCUMENTS default 10000; 0 files = auto-derive).
	ImportMaxDocuments int
	ImportMaxFiles     int
	// PublicationMaxBytes optionally bounds publication archive verification
	// size in bytes (DOCFABRIC_PUBLICATION_MAX_BYTES, 0 = unlimited).
	PublicationMaxBytes int64
	// ImportArchiveMaxBytes and ImportArchiveMaxUncompressedBytes optionally
	// bound Markdown ZIP archive import sizes (0 = unlimited).
	ImportArchiveMaxBytes             int64
	ImportArchiveMaxUncompressedBytes int64
	// AutoMigrate optionally applies embedded SQL migrations on server startup
	// when DOCFABRIC_AUTO_MIGRATE=true (defaults to false: read-only schema check).
	AutoMigrate bool
	// TrustedProxies holds CIDR prefixes of reverse proxies whose
	// X-Forwarded-For / X-Real-IP headers may be trusted.
	TrustedProxies []netip.Prefix
	// Metrics configures the optional isolated /metrics listener. Its Addr is
	// empty by default (disabled) and is never mounted on Addr (8080).
	Metrics observability.Config
	// OutboxMaxAttempts mirrors DOCFABRIC_WORKER_MAX_ATTEMPTS so Core's Outbox
	// DLQ endpoints classify dead letters with the same attempt budget as Worker.
	OutboxMaxAttempts int
}

// LoadConfig reads and validates the environment. Every failure names the
// offending variable and the reason so a bad deployment is diagnosable from
// the exit log alone. getenv is injected for testing.
func LoadConfig(getenv func(string) (string, bool)) (Config, error) {
	var cfg Config
	cfg.InlineDocumentLinks = true
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_INLINE_DOCUMENT_LINKS"); ok {
		enabled, err := strconv.ParseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_INLINE_DOCUMENT_LINKS must be a boolean: %w", err)
		}
		cfg.InlineDocumentLinks = enabled
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_AUTO_MIGRATE"); ok {
		enabled, err := strconv.ParseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_AUTO_MIGRATE must be a boolean: %w", err)
		}
		cfg.AutoMigrate = enabled
	}

	var missing []string
	for _, name := range []string{"PGHOST", "PGUSER", "PGDATABASE"} {
		value, ok := getenv(name)
		if !ok || strings.TrimSpace(value) == "" {
			missing = append(missing, name)
		}
	}
	if len(missing) > 0 {
		return cfg, fmt.Errorf(
			"required database variable(s) unset or empty: %s", strings.Join(missing, ", "),
		)
	}
	cfg.DatabaseHost = strings.TrimSpace(mustEnv(getenv, "PGHOST"))
	cfg.DatabaseUser = strings.TrimSpace(mustEnv(getenv, "PGUSER"))
	cfg.DatabaseName = strings.TrimSpace(mustEnv(getenv, "PGDATABASE"))

	var err error
	if cfg.Storage, err = storage.LoadConfig(getenv); err != nil {
		return cfg, err
	}

	cfg.DatabasePort = DefaultDatabasePort
	if raw, ok := optionalEnv(getenv, "PGPORT"); ok {
		port, err := strconv.Atoi(raw)
		if err != nil {
			return cfg, fmt.Errorf("PGPORT %q is not a port number: %w", raw, err)
		}
		if port < 1 || port > 65535 {
			return cfg, fmt.Errorf("PGPORT %d is outside 1..65535", port)
		}
		cfg.DatabasePort = raw
	}

	cfg.ConnectTimeout = DefaultConnectTimeout
	if raw, ok := optionalEnv(getenv, "PGCONNECT_TIMEOUT"); ok {
		seconds, err := strconv.Atoi(raw)
		if err != nil {
			return cfg, fmt.Errorf("PGCONNECT_TIMEOUT %q is not a number of seconds: %w", raw, err)
		}
		if seconds < 0 {
			return cfg, fmt.Errorf("PGCONNECT_TIMEOUT %d is negative", seconds)
		}
		cfg.ConnectTimeout = time.Duration(seconds) * time.Second
	}

	cfg.DBPoolMode = DefaultDBPoolMode
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_POOL_MODE"); ok {
		mode := strings.ToLower(raw)
		switch mode {
		case DBPoolModeSession, DBPoolModeTransaction:
			cfg.DBPoolMode = mode
		default:
			return cfg, fmt.Errorf("DOCFABRIC_DB_POOL_MODE %q is invalid: want session or transaction", raw)
		}
	}
	if cfg.DBPoolMode == DBPoolModeTransaction && cfg.AutoMigrate {
		return cfg, fmt.Errorf("DOCFABRIC_AUTO_MIGRATE cannot be true when DOCFABRIC_DB_POOL_MODE is transaction; run migrations directly against PostgreSQL")
	}

	cfg.DBQueryExecMode = defaultQueryExecModeForPool(cfg.DBPoolMode)
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_QUERY_EXEC_MODE"); ok {
		mode := strings.ToLower(raw)
		switch mode {
		case DBQueryExecModeAuto:
			cfg.DBQueryExecMode = defaultQueryExecModeForPool(cfg.DBPoolMode)
		case DBQueryExecModeCacheStatement, DBQueryExecModeCacheDescribe, DBQueryExecModeDescribeExec, DBQueryExecModeExec, DBQueryExecModeSimpleProtocol:
			cfg.DBQueryExecMode = mode
		default:
			return cfg, fmt.Errorf("DOCFABRIC_DB_QUERY_EXEC_MODE %q is invalid: want auto, cache_statement, cache_describe, describe_exec, exec or simple_protocol", raw)
		}
	}
	if cfg.DBPoolMode == DBPoolModeTransaction &&
		(cfg.DBQueryExecMode == DBQueryExecModeCacheStatement || cfg.DBQueryExecMode == DBQueryExecModeDescribeExec) {
		return cfg, fmt.Errorf(
			"DOCFABRIC_DB_QUERY_EXEC_MODE %q is incompatible with DOCFABRIC_DB_POOL_MODE=transaction; use cache_describe, exec or simple_protocol",
			cfg.DBQueryExecMode,
		)
	}

	cfg.DBMaxConns = DefaultDBMaxConns
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_MAX_CONNS"); ok {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 1000 {
			return cfg, fmt.Errorf("DOCFABRIC_DB_MAX_CONNS %q must be between 1 and 1000", raw)
		}
		cfg.DBMaxConns = int32(n)
	}
	cfg.DBMinConns = DefaultDBMinConns
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_MIN_CONNS"); ok {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 0 || n > int(cfg.DBMaxConns) {
			return cfg, fmt.Errorf("DOCFABRIC_DB_MIN_CONNS %q must be between 0 and DOCFABRIC_DB_MAX_CONNS (%d)", raw, cfg.DBMaxConns)
		}
		cfg.DBMinConns = int32(n)
	}
	if cfg.DBMinConns > cfg.DBMaxConns {
		cfg.DBMinConns = cfg.DBMaxConns
	}
	cfg.DBMaxConnLifetime = DefaultDBMaxConnLifetime
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_MAX_CONN_LIFETIME"); ok {
		d, err := parsePositiveDuration("DOCFABRIC_DB_MAX_CONN_LIFETIME", raw)
		if err != nil {
			return cfg, err
		}
		cfg.DBMaxConnLifetime = d
	}
	cfg.DBMaxConnLifetimeJitter = DefaultDBMaxConnLifetimeJitter
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER"); ok {
		d, err := parseNonNegativeDuration("DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER", raw)
		if err != nil {
			return cfg, err
		}
		cfg.DBMaxConnLifetimeJitter = d
	}
	cfg.DBMaxConnIdleTime = DefaultDBMaxConnIdleTime
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_MAX_CONN_IDLE_TIME"); ok {
		d, err := parsePositiveDuration("DOCFABRIC_DB_MAX_CONN_IDLE_TIME", raw)
		if err != nil {
			return cfg, err
		}
		cfg.DBMaxConnIdleTime = d
	}
	cfg.DBHealthCheckPeriod = DefaultDBHealthCheckPeriod
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_HEALTH_CHECK_PERIOD"); ok {
		d, err := parsePositiveDuration("DOCFABRIC_DB_HEALTH_CHECK_PERIOD", raw)
		if err != nil {
			return cfg, err
		}
		cfg.DBHealthCheckPeriod = d
	}
	cfg.DBStatementTimeout = DefaultDBStatementTimeout
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_STATEMENT_TIMEOUT"); ok {
		d, err := parsePositiveDuration("DOCFABRIC_DB_STATEMENT_TIMEOUT", raw)
		if err != nil {
			return cfg, err
		}
		cfg.DBStatementTimeout = d
	}
	cfg.DBLockTimeout = DefaultDBLockTimeout
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_LOCK_TIMEOUT"); ok {
		d, err := parsePositiveDuration("DOCFABRIC_DB_LOCK_TIMEOUT", raw)
		if err != nil {
			return cfg, err
		}
		cfg.DBLockTimeout = d
	}
	cfg.DBIdleInTxTimeout = DefaultDBIdleInTxTimeout
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_IDLE_IN_TX_TIMEOUT"); ok {
		d, err := parsePositiveDuration("DOCFABRIC_DB_IDLE_IN_TX_TIMEOUT", raw)
		if err != nil {
			return cfg, err
		}
		cfg.DBIdleInTxTimeout = d
	}

	cfg.IdleTimeout = DefaultIdleTimeout
	cfg.MaxHeaderBytes = DefaultMaxHeaderBytes

	cfg.Addr = DefaultAddr
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_SERVER_ADDR"); ok {
		if err := validateAddr(raw); err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_SERVER_ADDR %q is invalid: %w", raw, err)
		}
		cfg.Addr = raw
	}

	cfg.ReadHeaderTimeout = DefaultReadHeaderTimeout
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_SERVER_READ_HEADER_TIMEOUT"); ok {
		duration, err := parsePositiveDuration("DOCFABRIC_SERVER_READ_HEADER_TIMEOUT", raw)
		if err != nil {
			return cfg, err
		}
		cfg.ReadHeaderTimeout = duration
	}

	cfg.ShutdownTimeout = DefaultShutdownTimeout
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_SERVER_SHUTDOWN_TIMEOUT"); ok {
		duration, err := parsePositiveDuration("DOCFABRIC_SERVER_SHUTDOWN_TIMEOUT", raw)
		if err != nil {
			return cfg, err
		}
		cfg.ShutdownTimeout = duration
	}

	cfg.LogLevel = DefaultLogLevel
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_LOG_LEVEL"); ok {
		level := strings.ToLower(raw)
		switch level {
		case "debug", "info", "warn", "error":
			cfg.LogLevel = level
		default:
			return cfg, fmt.Errorf(
				"DOCFABRIC_LOG_LEVEL %q is invalid: want debug, info, warn or error", raw,
			)
		}
	}

	if raw, ok := optionalEnv(getenv, "DOCFABRIC_MEILISEARCH_URL"); ok {
		cfg.MeiliEndpoint = raw
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_MEILISEARCH_API_KEY"); ok {
		cfg.MeiliAPIKey = raw
	}

	rawKey, ok := optionalEnv(getenv, "DOCFABRIC_OIDC_SECRET_KEY")
	if !ok {
		return cfg, fmt.Errorf("required identity variable unset or empty: DOCFABRIC_OIDC_SECRET_KEY")
	}
	key, err := parseIdentityKey(rawKey)
	if err != nil {
		return cfg, fmt.Errorf("DOCFABRIC_OIDC_SECRET_KEY is invalid: %w", err)
	}
	cfg.OIDCSecretKey = key

	cfg.SessionTTL = DefaultSessionTTL
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_SESSION_TTL"); ok {
		duration, err := parsePositiveDuration("DOCFABRIC_SESSION_TTL", raw)
		if err != nil {
			return cfg, err
		}
		cfg.SessionTTL = duration
	}

	cfg.SessionCookieSecure = true
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_SESSION_COOKIE_SECURE"); ok {
		secure, err := strconv.ParseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_SESSION_COOKIE_SECURE %q is not a boolean: %w", raw, err)
		}
		cfg.SessionCookieSecure = secure
	}

	cfg.OIDCHTTPTimeout = DefaultOIDCHTTPTimeout
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_OIDC_HTTP_TIMEOUT"); ok {
		duration, err := parsePositiveDuration("DOCFABRIC_OIDC_HTTP_TIMEOUT", raw)
		if err != nil {
			return cfg, err
		}
		cfg.OIDCHTTPTimeout = duration
	}

	if raw, ok := optionalEnv(getenv, "DOCFABRIC_CONSOLE_ORIGINS"); ok {
		for _, item := range strings.Split(raw, ",") {
			origin := strings.TrimSpace(item)
			if origin == "" {
				continue
			}
			parsed, err := url.Parse(origin)
			if err != nil || parsed.Scheme == "" || parsed.Host == "" ||
				(parsed.Scheme != "http" && parsed.Scheme != "https") {
				return cfg, fmt.Errorf("DOCFABRIC_CONSOLE_ORIGINS entry %q is not an absolute http(s) origin", origin)
			}
			if parsed.Scheme == "http" && parsed.Hostname() != "127.0.0.1" && parsed.Hostname() != "localhost" {
				return cfg, fmt.Errorf("DOCFABRIC_CONSOLE_ORIGINS entry %q uses plain HTTP outside loopback", origin)
			}
			cfg.ConsoleOrigins = append(cfg.ConsoleOrigins, strings.TrimSuffix(origin, "/"))
		}
	}

	cfg.RendererRoutingMode = "path"
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_RENDERER_PUBLIC_URL"); ok {
		normalized, err := validateRendererURL("DOCFABRIC_RENDERER_PUBLIC_URL", raw)
		if err != nil {
			return cfg, err
		}
		cfg.RendererPublicURL = normalized
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_RENDERER_INTERNAL_URL"); ok {
		normalized, err := validateRendererURL("DOCFABRIC_RENDERER_INTERNAL_URL", raw)
		if err != nil {
			return cfg, err
		}
		cfg.RendererInternalURL = normalized
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_RENDERER_ROUTING_MODE"); ok {
		mode := strings.ToLower(raw)
		if mode != "path" && mode != "subdomain" {
			return cfg, fmt.Errorf("DOCFABRIC_RENDERER_ROUTING_MODE %q is invalid: want path or subdomain", raw)
		}
		cfg.RendererRoutingMode = mode
	}
	if cfg.RendererRoutingMode == "subdomain" && cfg.RendererPublicURL != "" {
		if parsed, parseErr := url.Parse(cfg.RendererPublicURL); parseErr == nil && parsed.Path != "" && parsed.Path != "/" {
			return cfg, fmt.Errorf("DOCFABRIC_RENDERER_PUBLIC_URL %q cannot carry a base path when DOCFABRIC_RENDERER_ROUTING_MODE is subdomain", cfg.RendererPublicURL)
		}
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_RENDERER_SECRET"); ok {
		if len(raw) < 16 || len(raw) > 256 || hasWhitespaceOrControl(raw) {
			return cfg, fmt.Errorf("DOCFABRIC_RENDERER_SECRET must be 16..256 non-whitespace printable characters")
		}
		cfg.RendererSecret = raw
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_RENDERER_ALLOW_LOOPBACK"); ok {
		allow, err := strconv.ParseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_RENDERER_ALLOW_LOOPBACK must be a boolean: %w", err)
		}
		cfg.RendererAllowLoopback = allow
	}

	if cfg.AI, err = ai.LoadEnvConfig(getenv); err != nil {
		return cfg, err
	}

	// P2-T106 export policy (ADR-061 D2/D4). Defaults mirror the Worker so both
	// runtimes agree on retention and the whole-scope document cap.
	cfg.ExportRetention = serverDefaultExportRetention
	cfg.MaxExportDocuments = serverDefaultMaxExportDocuments
	cfg.SiteNavigationMaxNodes = serverDefaultSiteNavigationMaxNodes
	cfg.ImportMaxDocuments = serverDefaultImportMaxDocuments
	cfg.ImportMaxFiles = 0
	cfg.TypstBin = optionalEnvValue(getenv, "DOCFABRIC_TYPST_BIN")
	cfg.TypstFontDir = optionalEnvValue(getenv, "DOCFABRIC_TYPST_FONT_DIR")
	cfg.TypstPackageCache = optionalEnvValue(getenv, "DOCFABRIC_TYPST_PACKAGE_CACHE")
	cfg.ExportTimeout = serverDefaultExportTimeout
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_EXPORT_TIMEOUT"); ok {
		timeout, err := time.ParseDuration(raw)
		if err != nil || timeout <= 0 {
			return cfg, fmt.Errorf("DOCFABRIC_EXPORT_TIMEOUT %q must be a positive duration", raw)
		}
		cfg.ExportTimeout = timeout
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_EXPORT_RETENTION"); ok {
		retention, err := time.ParseDuration(raw)
		if err != nil || retention <= 0 {
			return cfg, fmt.Errorf("DOCFABRIC_EXPORT_RETENTION %q must be a positive duration", raw)
		}
		cfg.ExportRetention = retention
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_EXPORT_MAX_DOCUMENTS"); ok {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 1 || limit > 100000 {
			return cfg, fmt.Errorf("DOCFABRIC_EXPORT_MAX_DOCUMENTS %q must be between 1 and 100000", raw)
		}
		cfg.MaxExportDocuments = limit
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_SITE_NAVIGATION_MAX_NODES"); ok {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 1 || limit > 100000 {
			return cfg, fmt.Errorf("DOCFABRIC_SITE_NAVIGATION_MAX_NODES %q must be between 1 and 100000", raw)
		}
		cfg.SiteNavigationMaxNodes = limit
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_IMPORT_MAX_DOCUMENTS"); ok {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 1 || limit > 100000 {
			return cfg, fmt.Errorf("DOCFABRIC_IMPORT_MAX_DOCUMENTS %q must be between 1 and 100000", raw)
		}
		cfg.ImportMaxDocuments = limit
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_IMPORT_MAX_FILES"); ok {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 0 || limit > 1000000 {
			return cfg, fmt.Errorf("DOCFABRIC_IMPORT_MAX_FILES %q must be between 0 and 1000000", raw)
		}
		cfg.ImportMaxFiles = limit
	}
	// P3-T064/ADR-071: outbound notification target policy. Loopback stays off
	// unless a local deployment explicitly opts in; private ranges stay blocked.
	cfg.WebhookTimeout = serverDefaultWebhookTimeout
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_WEBHOOK_TIMEOUT"); ok {
		timeout, err := time.ParseDuration(raw)
		if err != nil || timeout <= 0 || timeout > time.Minute {
			return cfg, fmt.Errorf("DOCFABRIC_WEBHOOK_TIMEOUT %q must be a positive duration up to 1m", raw)
		}
		cfg.WebhookTimeout = timeout
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_WEBHOOK_ALLOW_LOOPBACK"); ok {
		allow, err := strconv.ParseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_WEBHOOK_ALLOW_LOOPBACK must be a boolean: %w", err)
		}
		cfg.WebhookAllowLoopback = allow
	}
	cfg.ApiTryItTimeout = serverDefaultApiTryItTimeout
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_API_TRY_IT_TIMEOUT"); ok {
		timeout, err := time.ParseDuration(raw)
		if err != nil || timeout <= 0 || timeout > 30*time.Second {
			return cfg, fmt.Errorf("DOCFABRIC_API_TRY_IT_TIMEOUT %q must be a positive duration up to 30s", raw)
		}
		cfg.ApiTryItTimeout = timeout
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_API_TRY_IT_ALLOW_LOOPBACK"); ok {
		allow, err := strconv.ParseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_API_TRY_IT_ALLOW_LOOPBACK must be a boolean: %w", err)
		}
		cfg.ApiTryItAllowLoopback = allow
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_API_TRY_IT_ALLOW_PRIVATE"); ok {
		allow, err := strconv.ParseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_API_TRY_IT_ALLOW_PRIVATE must be a boolean: %w", err)
		}
		cfg.ApiTryItAllowPrivate = allow
	}
	// P3-T077/ADR-076: the server image ships the CLI builds at this path; a
	// source build without the directory keeps the endpoints unavailable.
	cfg.CliDistDir = serverDefaultCliDistDir
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_CLI_DIST_DIR"); ok {
		cfg.CliDistDir = raw
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_TRUSTED_PROXIES"); ok {
		prefixes, err := parseTrustedProxies(raw)
		if err != nil {
			return cfg, err
		}
		cfg.TrustedProxies = prefixes
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_PUBLICATION_MAX_BYTES"); ok {
		maxBytes, parseErr := strconv.ParseInt(raw, 10, 64)
		if parseErr != nil || maxBytes < 0 {
			return cfg, fmt.Errorf("DOCFABRIC_PUBLICATION_MAX_BYTES %q must be a non-negative integer", raw)
		}
		cfg.PublicationMaxBytes = maxBytes
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES"); ok {
		maxBytes, parseErr := strconv.ParseInt(raw, 10, 64)
		if parseErr != nil || maxBytes < 0 {
			return cfg, fmt.Errorf("DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES %q must be a non-negative integer", raw)
		}
		cfg.ImportArchiveMaxBytes = maxBytes
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_IMPORT_ARCHIVE_MAX_UNCOMPRESSED_BYTES"); ok {
		maxBytes, parseErr := strconv.ParseInt(raw, 10, 64)
		if parseErr != nil || maxBytes < 0 {
			return cfg, fmt.Errorf("DOCFABRIC_IMPORT_ARCHIVE_MAX_UNCOMPRESSED_BYTES %q must be a non-negative integer", raw)
		}
		cfg.ImportArchiveMaxUncompressedBytes = maxBytes
	}

	cfg.OutboxMaxAttempts = serverDefaultOutboxMaxAttempts
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_WORKER_MAX_ATTEMPTS"); ok {
		maxAttempts, parseErr := strconv.Atoi(raw)
		if parseErr != nil {
			return cfg, fmt.Errorf("DOCFABRIC_WORKER_MAX_ATTEMPTS %q is not a number: %w", raw, parseErr)
		}
		if maxAttempts < 1 {
			return cfg, fmt.Errorf("DOCFABRIC_WORKER_MAX_ATTEMPTS %d must be at least 1", maxAttempts)
		}
		cfg.OutboxMaxAttempts = maxAttempts
	}

	metricsCfg, err := observability.LoadConfig(getenv)
	if err != nil {
		return cfg, err
	}
	cfg.Metrics = metricsCfg
	if cfg.Metrics.Enabled() && sameListenPort(cfg.Metrics.Addr, cfg.Addr) {
		return cfg, fmt.Errorf("DOCFABRIC_METRICS_ADDR %q must not reuse the main DOCFABRIC_SERVER_ADDR port %q", cfg.Metrics.Addr, cfg.Addr)
	}

	return cfg, nil
}

func sameListenPort(left, right string) bool {
	_, leftPort, leftErr := net.SplitHostPort(strings.TrimSpace(left))
	_, rightPort, rightErr := net.SplitHostPort(strings.TrimSpace(right))
	if leftErr != nil || rightErr != nil {
		return false
	}
	leftNumber, leftNumErr := strconv.Atoi(leftPort)
	rightNumber, rightNumErr := strconv.Atoi(rightPort)
	if leftNumErr != nil || rightNumErr != nil {
		return false
	}
	return leftNumber != 0 && leftNumber == rightNumber
}

const (
	serverDefaultExportRetention        = 24 * time.Hour
	serverDefaultMaxExportDocuments     = 10000
	serverDefaultSiteNavigationMaxNodes = 10000
	serverDefaultImportMaxDocuments     = 10000
	serverDefaultWebhookTimeout         = 10 * time.Second
	serverDefaultApiTryItTimeout        = 15 * time.Second
	serverDefaultExportTimeout          = 5 * time.Minute
	serverDefaultOutboxMaxAttempts      = 5
	serverDefaultCliDistDir             = "/opt/docfabric/cli"
)

// optionalEnvValue returns a trimmed optional value, or "" when unset/blank.
func optionalEnvValue(getenv func(string) (string, bool), name string) string {
	if value, ok := optionalEnv(getenv, name); ok {
		return value
	}
	return ""
}

func validateRendererURL(name, raw string) (string, error) {
	if hasWhitespaceOrControl(raw) {
		return "", fmt.Errorf("%s %q must not contain whitespace or control characters", name, raw)
	}
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("%s %q must be an http(s) URL without userinfo, query or fragment", name, raw)
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	parsed.Host = strings.ToLower(parsed.Host)
	normalized := strings.TrimRight(parsed.String(), "/")
	if len(normalized) > 2048 {
		return "", fmt.Errorf("%s exceeds 2048 characters", name)
	}
	return normalized, nil
}

func hasWhitespaceOrControl(value string) bool {
	for _, r := range value {
		if r <= 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}

// parseIdentityKey accepts a 32-byte key as base64url/base64 or 64 hex digits.
func parseIdentityKey(raw string) ([]byte, error) {
	return ai.ParseSecretKey(raw)
}

func mustEnv(getenv func(string) (string, bool), name string) string {
	value, _ := getenv(name)
	return value
}

// optionalEnv trims the value; a blank value counts as unset so an exported
// empty variable falls back to the default instead of failing downstream.
func optionalEnv(getenv func(string) (string, bool), name string) (string, bool) {
	value, ok := getenv(name)
	if !ok {
		return "", false
	}
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "", false
	}
	return trimmed, true
}

func validateAddr(addr string) error {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("need host:port: %w", err)
	}
	if host == "" && port == "" {
		return fmt.Errorf("host and port are both empty")
	}
	number, err := strconv.Atoi(port)
	if err != nil {
		return fmt.Errorf("port %q is not a number", port)
	}
	if number < 0 || number > 65535 {
		return fmt.Errorf("port %d is outside 0..65535", number)
	}
	return nil
}

func parseTrustedProxies(raw string) ([]netip.Prefix, error) {
	var prefixes []netip.Prefix
	for _, item := range strings.Split(raw, ",") {
		entry := strings.TrimSpace(item)
		if entry == "" {
			continue
		}
		if strings.Contains(entry, "/") {
			prefix, err := netip.ParsePrefix(entry)
			if err != nil {
				return nil, fmt.Errorf("DOCFABRIC_TRUSTED_PROXIES entry %q is invalid: %w", entry, err)
			}
			prefixes = append(prefixes, netip.PrefixFrom(prefix.Addr().Unmap(), prefix.Bits()))
			continue
		}
		addr, err := netip.ParseAddr(entry)
		if err != nil {
			return nil, fmt.Errorf("DOCFABRIC_TRUSTED_PROXIES entry %q is invalid: %w", entry, err)
		}
		addr = addr.Unmap()
		prefixes = append(prefixes, netip.PrefixFrom(addr, addr.BitLen()))
	}
	return prefixes, nil
}

func parsePositiveDuration(name, raw string) (time.Duration, error) {
	duration, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("%s %q is not a duration: %w", name, raw, err)
	}
	if duration <= 0 {
		return 0, fmt.Errorf("%s %s must be positive", name, duration)
	}
	return duration, nil
}

func parseNonNegativeDuration(name, raw string) (time.Duration, error) {
	duration, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("%s %q is not a duration: %w", name, raw, err)
	}
	if duration < 0 {
		return 0, fmt.Errorf("%s %s must be non-negative", name, duration)
	}
	return duration, nil
}

func defaultQueryExecModeForPool(poolMode string) string {
	if strings.EqualFold(strings.TrimSpace(poolMode), DBPoolModeTransaction) {
		return DBQueryExecModeCacheDescribe
	}
	return DBQueryExecModeCacheStatement
}

func resolvePGXQueryExecMode(mode string) (pgx.QueryExecMode, error) {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case DBQueryExecModeCacheStatement:
		return pgx.QueryExecModeCacheStatement, nil
	case DBQueryExecModeCacheDescribe:
		return pgx.QueryExecModeCacheDescribe, nil
	case DBQueryExecModeDescribeExec:
		return pgx.QueryExecModeDescribeExec, nil
	case DBQueryExecModeExec:
		return pgx.QueryExecModeExec, nil
	case DBQueryExecModeSimpleProtocol:
		return pgx.QueryExecModeSimpleProtocol, nil
	default:
		return 0, fmt.Errorf("unsupported DOCFABRIC_DB_QUERY_EXEC_MODE %q", mode)
	}
}
