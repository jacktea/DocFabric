package worker

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/observability"
)

// Defaults for optional settings. As in the server, the database target has
// no default on purpose: a worker must name its database explicitly.
const (
	DefaultPollInterval            = 1 * time.Second
	DefaultMaxAttempts             = 5
	DefaultRetryBackoff            = 1 * time.Second
	DefaultShutdownWait            = 10 * time.Second
	DefaultLogLevel                = "info"
	DefaultDatabasePort            = "5432"
	DefaultConnectTimeout          = 5 * time.Second
	DefaultDBMaxConnLifetime       = 30 * time.Minute
	DefaultDBMaxConnLifetimeJitter = time.Duration(0)
	DefaultDBMaxConnIdleTime       = 5 * time.Minute
	DefaultDBHealthCheckPeriod     = time.Minute
	DefaultConcurrency             = 4
	DefaultAIConcurrency           = 4
	MaxWorkerConcurrency           = 32
	MaxAIConcurrency               = 16

	DBPoolModeSession     = "session"
	DBPoolModeTransaction = "transaction"
	DefaultDBPoolMode     = DBPoolModeSession

	DBQueryExecModeAuto           = "auto"
	DBQueryExecModeCacheStatement = "cache_statement"
	DBQueryExecModeCacheDescribe  = "cache_describe"
	DBQueryExecModeDescribeExec   = "describe_exec"
	DBQueryExecModeExec           = "exec"
	DBQueryExecModeSimpleProtocol = "simple_protocol"
	// DefaultAnalyticsRetentionInterval is the P8-T004 aggregate + 90-day purge
	// cadence. The worker also runs once at startup.
	DefaultAnalyticsRetentionInterval = time.Hour
	// DefaultExportTimeout bounds Typst PDF compilation and whole-Space export
	// jobs (ADR-061 D1/D4).
	DefaultExportTimeout = 5 * time.Minute
	// Outbound webhook delivery defaults (ADR-071 / P3-T066, P3-T067).
	DefaultWebhookConcurrency     = 4
	DefaultWebhookPollInterval    = 1 * time.Second
	DefaultWebhookMaxAttempts     = 8
	DefaultWebhookRetentionDays   = 30
	DefaultWebhookCleanupInterval = 24 * time.Hour
	DefaultWebhookTimeout         = 10 * time.Second
	MaxWebhookTimeout             = time.Minute
	// Document expiry scan defaults (ADR-071 / P3-T065 worker side).
	DefaultExpiryScanInterval = 24 * time.Hour
	DefaultExpiryWindowDays   = 30
	// Outbox batch claim & search/chunk coalescing defaults (P8-T031).
	DefaultOutboxBatchSize      = 100
	MaxOutboxBatchSize          = 500
	DefaultSearchCoalesceWindow = 500 * time.Millisecond
	MaxSearchCoalesceWindow     = 10 * time.Second
	DefaultChunkQuietWindow     = 45 * time.Second
	MaxChunkQuietWindow         = 15 * time.Minute
	DefaultChunkMaxDelay        = 5 * time.Minute
	MaxChunkMaxDelay            = 1 * time.Hour
	DefaultChunkBatchSize       = 16
	MaxChunkBatchSize           = 128
)

// Config is the validated worker configuration. Like the server config it
// stores no database secret: the connection pool reads the standard libpq
// environment (PGPASSWORD, PGPASSFILE, ...) and nothing here logs those
// values.
type Config struct {
	// PollInterval is how long the loop idles between claim attempts when
	// the queue has no eligible event.
	PollInterval time.Duration
	// MaxAttempts bounds recorded failures per event: once attempts reaches
	// this value the event is no longer claimed (dead-lettered in place).
	MaxAttempts int
	// RetryBackoff is the base delay of the exponential retry schedule.
	RetryBackoff time.Duration
	// ShutdownWait bounds how long a stop request may wait for the in-flight
	// event to finish before the process reports a shutdown failure.
	ShutdownWait time.Duration
	// Concurrency bounds how many outbox claim loops run concurrently in this
	// worker process. Zero falls back to 1 inside Worker.New for unit tests;
	// LoadConfig defaults to DefaultConcurrency.
	Concurrency int
	// AIConcurrency bounds how many asynchronous ai_jobs run concurrently via
	// the direct lease scheduler.
	AIConcurrency int
	LogLevel      string
	// ConnectTimeout bounds each database connection attempt.
	ConnectTimeout time.Duration
	// DatabaseHost/Port/User/Name mirror the libpq variables for startup
	// diagnostics; the pool re-reads the environment itself.
	DatabaseHost string
	DatabasePort string
	DatabaseUser string
	DatabaseName string
	// MeiliEndpoint/APIKey address the search engine for the admin projection
	// consumer (P4-T002). The key is a server-only credential (ADR-030) and
	// never appears in logs.
	MeiliEndpoint string
	MeiliAPIKey   string
	// AnalyticsRetentionInterval is how often the P8-T004 aggregate + raw
	// purge transaction runs. A startup run always happens first.
	AnalyticsRetentionInterval time.Duration
	// AI holds optional deployment-level OpenAI-Compatible fallback settings
	// and SSRF overrides (P9-T004 / ADR-059).
	AI ai.EnvConfig
	// OIDCSecretKey is the optional 32-byte AES-256-GCM key used to decrypt
	// organization_ai_settings API keys when set in the worker environment.
	OIDCSecretKey []byte
	// TypstBin, TypstFontDir, TypstPackageCache, and ExportTimeout configure
	// the offline Typst PDF publisher (P2-T105 / ADR-061).
	TypstBin          string
	TypstFontDir      string
	TypstPackageCache string
	ExportTimeout     time.Duration
	// TransferConcurrency bounds simultaneous export jobs (P2-T106). A Typst
	// compile is CPU-heavy, so this stays well below the outbox concurrency.
	TransferConcurrency int
	// TransferCleanupInterval is how often the 24h artifact retention sweep
	// runs (P2-T106 / ADR-061 D2).
	TransferCleanupInterval time.Duration
	// PublicationMaxBytes optionally bounds the total size of a publication
	// build archive (DOCFABRIC_PUBLICATION_MAX_BYTES). Zero means unlimited.
	PublicationMaxBytes int64
	// ImportArchiveMaxBytes and ImportArchiveMaxUncompressedBytes optionally
	// bound Markdown ZIP archive import sizes (0 = unlimited).
	ImportArchiveMaxBytes             int64
	ImportArchiveMaxUncompressedBytes int64
	// ExportMaxDocuments, ImportMaxDocuments, and ImportMaxFiles tune native
	// package / Markdown ZIP document and entry caps (0 = defaults).
	ExportMaxDocuments int
	ImportMaxDocuments int
	ImportMaxFiles     int
	// Webhook delivery loop (ADR-071 D4/D5). The loop is independent of the
	// outbox claim loop: deliveries are created by the database fan-out trigger
	// and consumed from webhook_deliveries only.
	WebhookEnabled      bool
	WebhookConcurrency  int
	WebhookPollInterval time.Duration
	// WebhookMaxAttempts shortens the fan-out default attempt budget (8) for
	// local/smoke deployments; it never raises a row's own max_attempts.
	WebhookMaxAttempts   int
	WebhookRetentionDays int
	// WebhookCleanupInterval is how often terminal deliveries older than the
	// retention window are deleted (startup run included).
	WebhookCleanupInterval time.Duration
	// WebhookTimeout bounds one outbound HTTP delivery attempt.
	WebhookTimeout time.Duration
	// WebhookAllowLoopback mirrors the SSRF allowLoopback switch for local
	// deployments and tests. Private address space stays blocked regardless.
	WebhookAllowLoopback bool
	// WebhookAllowPlaintextSMTP permits security='none' SMTP configurations;
	// production deployments must leave it false.
	WebhookAllowPlaintextSMTP bool
	// ExpiryScanInterval/ExpiryWindowDays configure the daily document
	// governance scan that emits document.expiring/document.expired.
	ExpiryScanInterval time.Duration
	ExpiryWindowDays   int
	// HistoryRetentionDays bounds idempotency replay rows and processed outbox
	// history. HistoryCleanupInterval is the daily sweep cadence (P8-T022).
	HistoryRetentionDays   int
	HistoryCleanupInterval time.Duration
	// OutboxBatchSize bounds how many due outbox rows are claimed in one
	// transaction; SearchCoalesceWindow bounds the short micro-batch window
	// for admin search deduplication (P8-T031).
	OutboxBatchSize      int
	SearchCoalesceWindow time.Duration
	// ChunkQuietWindow, ChunkMaxDelay, and ChunkBatchSize configure the durable
	// admin AI chunk delay/quiet-window coalescing queue (P8-T031).
	ChunkQuietWindow time.Duration
	ChunkMaxDelay    time.Duration
	ChunkBatchSize   int
	// Roles selects which worker responsibilities run in this process (P8-T033).
	Roles RoleSet
	// DBPoolMode / DBQueryExecMode / DB* configure database connection pooling
	// and PgBouncer transaction pooling compatibility (P8-T033).
	DBPoolMode              string
	DBQueryExecMode         string
	DBMaxConns              int32
	DBMinConns              int32
	DBMaxConnLifetime       time.Duration
	DBMaxConnLifetimeJitter time.Duration
	DBMaxConnIdleTime       time.Duration
	DBHealthCheckPeriod     time.Duration
	// Metrics configures the optional isolated /metrics listener (disabled by default).
	Metrics observability.Config
}

// LoadConfig reads and validates the environment. Every failure names the
// offending variable and the reason so a bad deployment is diagnosable from
// the exit log alone. getenv is injected for testing.
func loadDBEnvSettings(getenv func(string) (string, bool), checkPoolCompat bool) (host, user, name, port, poolMode, queryExecMode string, connectTimeout time.Duration, err error) {
	var missing []string
	for _, key := range []string{"PGHOST", "PGUSER", "PGDATABASE"} {
		value, ok := getenv(key)
		if !ok || strings.TrimSpace(value) == "" {
			missing = append(missing, key)
		}
	}
	if len(missing) > 0 {
		err = fmt.Errorf("required database variable(s) unset or empty: %s", strings.Join(missing, ", "))
		return
	}
	host = strings.TrimSpace(mustEnv(getenv, "PGHOST"))
	user = strings.TrimSpace(mustEnv(getenv, "PGUSER"))
	name = strings.TrimSpace(mustEnv(getenv, "PGDATABASE"))

	poolMode = DefaultDBPoolMode
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_POOL_MODE"); ok {
		mode := strings.ToLower(raw)
		switch mode {
		case DBPoolModeSession, DBPoolModeTransaction:
			poolMode = mode
		default:
			err = fmt.Errorf("DOCFABRIC_DB_POOL_MODE %q is invalid: want session or transaction", raw)
			return
		}
	}
	queryExecMode = defaultWorkerQueryExecModeForPool(poolMode)
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_QUERY_EXEC_MODE"); ok {
		mode := strings.ToLower(raw)
		switch mode {
		case DBQueryExecModeAuto:
			queryExecMode = defaultWorkerQueryExecModeForPool(poolMode)
		case DBQueryExecModeCacheStatement, DBQueryExecModeCacheDescribe, DBQueryExecModeDescribeExec, DBQueryExecModeExec, DBQueryExecModeSimpleProtocol:
			queryExecMode = mode
		default:
			err = fmt.Errorf("DOCFABRIC_DB_QUERY_EXEC_MODE %q is invalid: want auto, cache_statement, cache_describe, describe_exec, exec or simple_protocol", raw)
			return
		}
	}
	if checkPoolCompat && poolMode == DBPoolModeTransaction &&
		(queryExecMode == DBQueryExecModeCacheStatement || queryExecMode == DBQueryExecModeDescribeExec) {
		err = fmt.Errorf(
			"DOCFABRIC_DB_QUERY_EXEC_MODE %q is incompatible with DOCFABRIC_DB_POOL_MODE=transaction; use cache_describe, exec or simple_protocol",
			queryExecMode,
		)
		return
	}

	port = DefaultDatabasePort
	if raw, ok := optionalEnv(getenv, "PGPORT"); ok {
		parsed, parseErr := strconv.Atoi(raw)
		if parseErr != nil {
			err = fmt.Errorf("PGPORT %q is not a port number: %w", raw, parseErr)
			return
		}
		if parsed < 1 || parsed > 65535 {
			err = fmt.Errorf("PGPORT %d is outside 1..65535", parsed)
			return
		}
		port = raw
	}

	connectTimeout = DefaultConnectTimeout
	if raw, ok := optionalEnv(getenv, "PGCONNECT_TIMEOUT"); ok {
		seconds, parseErr := strconv.Atoi(raw)
		if parseErr != nil {
			err = fmt.Errorf("PGCONNECT_TIMEOUT %q is not a number of seconds: %w", raw, parseErr)
			return
		}
		if seconds < 0 {
			err = fmt.Errorf("PGCONNECT_TIMEOUT %d is negative", seconds)
			return
		}
		connectTimeout = time.Duration(seconds) * time.Second
	}
	return
}

func LoadConfig(getenv func(string) (string, bool)) (Config, error) {
	var cfg Config

	host, user, name, port, poolMode, queryExecMode, connectTimeout, err := loadDBEnvSettings(getenv, true)
	if err != nil {
		return cfg, err
	}
	cfg.DatabaseHost = host
	cfg.DatabaseUser = user
	cfg.DatabaseName = name
	cfg.DatabasePort = port
	cfg.DBPoolMode = poolMode
	cfg.DBQueryExecMode = queryExecMode
	cfg.ConnectTimeout = connectTimeout

	rolesRaw, _ := optionalEnv(getenv, "DOCFABRIC_WORKER_ROLES")
	roles, rolesErr := ParseRoles(rolesRaw)
	if rolesErr != nil {
		return cfg, rolesErr
	}
	cfg.Roles = roles

	// Projection and AI roles require Meilisearch credentials; non-search
	// workers (publication/transfer/webhook/maintenance) may omit them.
	if cfg.Roles.NeedsMeilisearch() {
		var searchMissing []string
		for _, name := range []string{"DOCFABRIC_MEILISEARCH_URL", "DOCFABRIC_MEILISEARCH_API_KEY"} {
			value, ok := getenv(name)
			if !ok || strings.TrimSpace(value) == "" {
				searchMissing = append(searchMissing, name)
			}
		}
		if len(searchMissing) > 0 {
			return cfg, fmt.Errorf(
				"required search variable(s) unset or empty: %s", strings.Join(searchMissing, ", "),
			)
		}
		cfg.MeiliEndpoint = strings.TrimSpace(mustEnv(getenv, "DOCFABRIC_MEILISEARCH_URL"))
		cfg.MeiliAPIKey = mustEnv(getenv, "DOCFABRIC_MEILISEARCH_API_KEY")
	} else {
		if raw, ok := optionalEnv(getenv, "DOCFABRIC_MEILISEARCH_URL"); ok {
			cfg.MeiliEndpoint = raw
		}
		if raw, ok := optionalEnv(getenv, "DOCFABRIC_MEILISEARCH_API_KEY"); ok {
			cfg.MeiliAPIKey = raw
		}
	}

	if cfg.DBPoolMode == DBPoolModeTransaction && cfg.Roles.UsesSessionAdvisoryLocks() {
		return cfg, fmt.Errorf(
			"DOCFABRIC_DB_POOL_MODE=transaction is incompatible with DOCFABRIC_WORKER_ROLES=%s because publication and retention use session-level pg_advisory_lock; use session mode (direct PostgreSQL) for publication/maintenance/heavy roles",
			strings.Join(cfg.Roles.Strings(), ","),
		)
	}

	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_MAX_CONNS"); ok {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 1000 {
			return cfg, fmt.Errorf("DOCFABRIC_DB_MAX_CONNS %q must be between 1 and 1000", raw)
		}
		cfg.DBMaxConns = int32(n)
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_DB_MIN_CONNS"); ok {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 0 || n > 1000 {
			return cfg, fmt.Errorf("DOCFABRIC_DB_MIN_CONNS %q must be between 0 and 1000", raw)
		}
		cfg.DBMinConns = int32(n)
	}
	dbLifetime, err := durationOrDefault(getenv, "DOCFABRIC_DB_MAX_CONN_LIFETIME", DefaultDBMaxConnLifetime)
	if err != nil {
		return cfg, err
	}
	cfg.DBMaxConnLifetime = dbLifetime
	dbJitter, err := nonNegativeDurationUnbounded(getenv, "DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER", DefaultDBMaxConnLifetimeJitter)
	if err != nil {
		return cfg, err
	}
	cfg.DBMaxConnLifetimeJitter = dbJitter
	dbIdle, err := durationOrDefault(getenv, "DOCFABRIC_DB_MAX_CONN_IDLE_TIME", DefaultDBMaxConnIdleTime)
	if err != nil {
		return cfg, err
	}
	cfg.DBMaxConnIdleTime = dbIdle
	dbHealth, err := durationOrDefault(getenv, "DOCFABRIC_DB_HEALTH_CHECK_PERIOD", DefaultDBHealthCheckPeriod)
	if err != nil {
		return cfg, err
	}
	cfg.DBHealthCheckPeriod = dbHealth

	pollInterval, err := durationOrDefault(getenv, "DOCFABRIC_WORKER_POLL_INTERVAL", DefaultPollInterval)
	if err != nil {
		return cfg, err
	}
	cfg.PollInterval = pollInterval
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_WORKER_MAX_ATTEMPTS"); ok {
		cfg.MaxAttempts, err = strconv.Atoi(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_WORKER_MAX_ATTEMPTS %q is not a number: %w", raw, err)
		}
		if cfg.MaxAttempts < 1 {
			return cfg, fmt.Errorf("DOCFABRIC_WORKER_MAX_ATTEMPTS %d must be at least 1", cfg.MaxAttempts)
		}
	} else {
		cfg.MaxAttempts = DefaultMaxAttempts
	}
	retryBackoff, err := durationOrDefault(getenv, "DOCFABRIC_WORKER_RETRY_BACKOFF", DefaultRetryBackoff)
	if err != nil {
		return cfg, err
	}
	cfg.RetryBackoff = retryBackoff
	shutdownWait, err := durationOrDefault(getenv, "DOCFABRIC_WORKER_SHUTDOWN_TIMEOUT", DefaultShutdownWait)
	if err != nil {
		return cfg, err
	}
	cfg.ShutdownWait = shutdownWait
	concurrency, err := intInRangeOrDefault(getenv, "DOCFABRIC_WORKER_CONCURRENCY", DefaultConcurrency, 1, MaxWorkerConcurrency)
	if err != nil {
		return cfg, err
	}
	cfg.Concurrency = concurrency
	aiConcurrency, err := intInRangeOrDefault(getenv, "DOCFABRIC_WORKER_AI_CONCURRENCY", DefaultAIConcurrency, 1, MaxAIConcurrency)
	if err != nil {
		return cfg, err
	}
	cfg.AIConcurrency = aiConcurrency
	retentionInterval, err := durationOrDefault(getenv, "DOCFABRIC_ANALYTICS_RETENTION_INTERVAL", DefaultAnalyticsRetentionInterval)
	if err != nil {
		return cfg, err
	}
	cfg.AnalyticsRetentionInterval = retentionInterval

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

	if rawKey, ok := optionalEnv(getenv, "DOCFABRIC_OIDC_SECRET_KEY"); ok {
		key, keyErr := ai.ParseSecretKey(rawKey)
		if keyErr != nil {
			return cfg, fmt.Errorf("DOCFABRIC_OIDC_SECRET_KEY is invalid: %w", keyErr)
		}
		cfg.OIDCSecretKey = key
	}

	aiCfg, aiErr := ai.LoadEnvConfig(getenv)
	if aiErr != nil {
		return cfg, aiErr
	}
	cfg.AI = aiCfg

	if v, ok := optionalEnv(getenv, "DOCFABRIC_TYPST_BIN"); ok {
		cfg.TypstBin = v
	}
	if v, ok := optionalEnv(getenv, "DOCFABRIC_TYPST_FONT_DIR"); ok {
		cfg.TypstFontDir = v
	}
	if v, ok := optionalEnv(getenv, "DOCFABRIC_TYPST_PACKAGE_CACHE"); ok {
		cfg.TypstPackageCache = v
	}
	exportTimeout, err := durationOrDefault(getenv, "DOCFABRIC_EXPORT_TIMEOUT", DefaultExportTimeout)
	if err != nil {
		return cfg, err
	}
	cfg.ExportTimeout = exportTimeout
	transferConcurrency, err := intInRangeOrDefault(getenv, "DOCFABRIC_WORKER_TRANSFER_CONCURRENCY", DefaultTransferConcurrency, 1, MaxTransferConcurrency)
	if err != nil {
		return cfg, err
	}
	cfg.TransferConcurrency = transferConcurrency
	cleanupInterval, err := durationOrDefault(getenv, "DOCFABRIC_EXPORT_CLEANUP_INTERVAL", DefaultTransferCleanupInterval)
	if err != nil {
		return cfg, err
	}
	cfg.TransferCleanupInterval = cleanupInterval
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
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_EXPORT_MAX_DOCUMENTS"); ok {
		limit, parseErr := strconv.Atoi(raw)
		if parseErr != nil || limit < 1 || limit > 100000 {
			return cfg, fmt.Errorf("DOCFABRIC_EXPORT_MAX_DOCUMENTS %q must be between 1 and 100000", raw)
		}
		cfg.ExportMaxDocuments = limit
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_IMPORT_MAX_DOCUMENTS"); ok {
		limit, parseErr := strconv.Atoi(raw)
		if parseErr != nil || limit < 1 || limit > 100000 {
			return cfg, fmt.Errorf("DOCFABRIC_IMPORT_MAX_DOCUMENTS %q must be between 1 and 100000", raw)
		}
		cfg.ImportMaxDocuments = limit
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_IMPORT_MAX_FILES"); ok {
		limit, parseErr := strconv.Atoi(raw)
		if parseErr != nil || limit < 0 || limit > 1000000 {
			return cfg, fmt.Errorf("DOCFABRIC_IMPORT_MAX_FILES %q must be between 0 and 1000000", raw)
		}
		cfg.ImportMaxFiles = limit
	}

	// Outbound webhook delivery loop (ADR-071 / P3-T066). Every setting has a
	// production default; a blank value falls back like the other optionals.
	webhookEnabled, err := boolOrDefault(getenv, "DOCFABRIC_WORKER_WEBHOOK_ENABLED", true)
	if err != nil {
		return cfg, err
	}
	cfg.WebhookEnabled = webhookEnabled
	webhookConcurrency, err := intInRangeOrDefault(getenv, "DOCFABRIC_WORKER_WEBHOOK_CONCURRENCY", DefaultWebhookConcurrency, 1, MaxWorkerConcurrency)
	if err != nil {
		return cfg, err
	}
	cfg.WebhookConcurrency = webhookConcurrency
	webhookMaxAttempts, err := intInRangeOrDefault(getenv, "DOCFABRIC_WORKER_WEBHOOK_MAX_ATTEMPTS", DefaultWebhookMaxAttempts, 1, 100)
	if err != nil {
		return cfg, err
	}
	cfg.WebhookMaxAttempts = webhookMaxAttempts
	webhookPoll, err := durationOrDefault(getenv, "DOCFABRIC_WORKER_WEBHOOK_POLL_INTERVAL", DefaultWebhookPollInterval)
	if err != nil {
		return cfg, err
	}
	cfg.WebhookPollInterval = webhookPoll
	webhookRetention, err := intInRangeOrDefault(getenv, "DOCFABRIC_WORKER_WEBHOOK_RETENTION_DAYS", DefaultWebhookRetentionDays, 1, 3650)
	if err != nil {
		return cfg, err
	}
	cfg.WebhookRetentionDays = webhookRetention
	webhookCleanup, err := durationOrDefault(getenv, "DOCFABRIC_WORKER_WEBHOOK_CLEANUP_INTERVAL", DefaultWebhookCleanupInterval)
	if err != nil {
		return cfg, err
	}
	cfg.WebhookCleanupInterval = webhookCleanup
	webhookTimeout, err := durationOrDefault(getenv, "DOCFABRIC_WEBHOOK_TIMEOUT", DefaultWebhookTimeout)
	if err != nil {
		return cfg, err
	}
	if webhookTimeout > MaxWebhookTimeout {
		return cfg, fmt.Errorf("DOCFABRIC_WEBHOOK_TIMEOUT %s exceeds the 1m maximum", webhookTimeout)
	}
	cfg.WebhookTimeout = webhookTimeout
	webhookAllowLoopback, err := boolOrDefault(getenv, "DOCFABRIC_WEBHOOK_ALLOW_LOOPBACK", false)
	if err != nil {
		return cfg, err
	}
	cfg.WebhookAllowLoopback = webhookAllowLoopback
	webhookAllowPlaintextSMTP, err := boolOrDefault(getenv, "DOCFABRIC_WEBHOOK_ALLOW_PLAINTEXT_SMTP", false)
	if err != nil {
		return cfg, err
	}
	cfg.WebhookAllowPlaintextSMTP = webhookAllowPlaintextSMTP
	expiryScan, err := durationOrDefault(getenv, "DOCFABRIC_WORKER_EXPIRY_SCAN_INTERVAL", DefaultExpiryScanInterval)
	if err != nil {
		return cfg, err
	}
	cfg.ExpiryScanInterval = expiryScan
	expiryWindow, err := intInRangeOrDefault(getenv, "DOCFABRIC_WORKER_EXPIRY_WINDOW_DAYS", DefaultExpiryWindowDays, 1, 3650)
	if err != nil {
		return cfg, err
	}
	cfg.ExpiryWindowDays = expiryWindow

	historyRetention, err := intInRangeOrDefault(getenv, "DOCFABRIC_HISTORY_RETENTION_DAYS", DefaultHistoryRetentionDays, 1, 3650)
	if err != nil {
		return cfg, err
	}
	cfg.HistoryRetentionDays = historyRetention
	historyCleanup, err := durationOrDefault(getenv, "DOCFABRIC_HISTORY_CLEANUP_INTERVAL", DefaultHistoryCleanupInterval)
	if err != nil {
		return cfg, err
	}
	cfg.HistoryCleanupInterval = historyCleanup

	outboxBatchSize, err := intInRangeOrDefault(getenv, "DOCFABRIC_WORKER_OUTBOX_BATCH_SIZE", DefaultOutboxBatchSize, 1, MaxOutboxBatchSize)
	if err != nil {
		return cfg, err
	}
	cfg.OutboxBatchSize = outboxBatchSize
	searchCoalesceWindow, err := nonNegativeDurationOrDefault(getenv, "DOCFABRIC_WORKER_SEARCH_COALESCE_WINDOW", DefaultSearchCoalesceWindow, MaxSearchCoalesceWindow)
	if err != nil {
		return cfg, err
	}
	cfg.SearchCoalesceWindow = searchCoalesceWindow
	chunkQuietWindow, err := nonNegativeDurationOrDefault(getenv, "DOCFABRIC_WORKER_CHUNK_QUIET_WINDOW", DefaultChunkQuietWindow, MaxChunkQuietWindow)
	if err != nil {
		return cfg, err
	}
	cfg.ChunkQuietWindow = chunkQuietWindow
	defaultChunkMaxDelay := max(DefaultChunkMaxDelay, chunkQuietWindow)
	chunkMaxDelay, err := nonNegativeDurationOrDefault(getenv, "DOCFABRIC_WORKER_CHUNK_MAX_DELAY", defaultChunkMaxDelay, MaxChunkMaxDelay)
	if err != nil {
		return cfg, err
	}
	if chunkMaxDelay < chunkQuietWindow {
		return cfg, fmt.Errorf("DOCFABRIC_WORKER_CHUNK_MAX_DELAY %s must be >= DOCFABRIC_WORKER_CHUNK_QUIET_WINDOW %s", chunkMaxDelay, chunkQuietWindow)
	}
	cfg.ChunkMaxDelay = chunkMaxDelay
	chunkBatchSize, err := intInRangeOrDefault(getenv, "DOCFABRIC_WORKER_CHUNK_BATCH_SIZE", DefaultChunkBatchSize, 1, MaxChunkBatchSize)
	if err != nil {
		return cfg, err
	}
	cfg.ChunkBatchSize = chunkBatchSize

	effectiveMax := cfg.DBMaxConns
	if effectiveMax == 0 {
		effectiveMax = defaultWorkerMaxConns(cfg)
	}
	if cfg.DBMinConns > effectiveMax {
		return cfg, fmt.Errorf("DOCFABRIC_DB_MIN_CONNS %q must be between 0 and effective DOCFABRIC_DB_MAX_CONNS (%d)", strconv.Itoa(int(cfg.DBMinConns)), effectiveMax)
	}

	metricsCfg, err := observability.LoadConfig(getenv)
	if err != nil {
		return cfg, err
	}
	cfg.Metrics = metricsCfg

	return cfg, nil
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

// durationOrDefault parses a positive Go duration and falls back to def when
// the variable is unset or blank; zero and negative values are rejected.
func durationOrDefault(getenv func(string) (string, bool), name string, def time.Duration) (time.Duration, error) {
	raw, ok := optionalEnv(getenv, name)
	if !ok {
		return def, nil
	}
	duration, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("%s %q is not a duration: %w", name, raw, err)
	}
	if duration <= 0 {
		return 0, fmt.Errorf("%s %s must be positive", name, duration)
	}
	return duration, nil
}

func parseNonNegativeDurationValue(getenv func(string) (string, bool), name string, def, maxVal time.Duration) (time.Duration, error) {
	raw, ok := optionalEnv(getenv, name)
	if !ok {
		return def, nil
	}
	duration, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("%s %q is not a duration: %w", name, raw, err)
	}
	if maxVal > 0 {
		if duration < 0 || duration > maxVal {
			return 0, fmt.Errorf("%s %s must be between 0s and %s", name, duration, maxVal)
		}
	} else if duration < 0 {
		return 0, fmt.Errorf("%s %s must be non-negative", name, duration)
	}
	return duration, nil
}

func nonNegativeDurationOrDefault(getenv func(string) (string, bool), name string, def, maxVal time.Duration) (time.Duration, error) {
	return parseNonNegativeDurationValue(getenv, name, def, maxVal)
}

func intInRangeOrDefault(getenv func(string) (string, bool), name string, def, minVal, maxVal int) (int, error) {
	raw, ok := optionalEnv(getenv, name)
	if !ok {
		return def, nil
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("%s %q is not a number: %w", name, raw, err)
	}
	if v < minVal || v > maxVal {
		return 0, fmt.Errorf("%s %d must be between %d and %d", name, v, minVal, maxVal)
	}
	return v, nil
}

// boolOrDefault parses an explicit boolean switch. strconv.ParseBool accepts
// the documented 1/0 and true/false spellings; anything else is a startup
// error rather than a silent fallback.
func boolOrDefault(getenv func(string) (string, bool), name string, def bool) (bool, error) {
	raw, ok := optionalEnv(getenv, name)
	if !ok {
		return def, nil
	}
	value, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("%s %q is not a boolean: %w", name, raw, err)
	}
	return value, nil
}

func nonNegativeDurationUnbounded(getenv func(string) (string, bool), name string, def time.Duration) (time.Duration, error) {
	return parseNonNegativeDurationValue(getenv, name, def, 0)
}

func defaultWorkerQueryExecModeForPool(poolMode string) string {
	if strings.EqualFold(strings.TrimSpace(poolMode), DBPoolModeTransaction) {
		return DBQueryExecModeCacheDescribe
	}
	return DBQueryExecModeCacheStatement
}

func resolveWorkerPGXQueryExecMode(mode string) (pgx.QueryExecMode, error) {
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
