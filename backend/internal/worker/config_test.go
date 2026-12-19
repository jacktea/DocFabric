package worker

import (
	"strings"
	"testing"
	"time"
)

func env(pairs ...string) func(string) (string, bool) {
	values := map[string]string{}
	for i := 0; i+1 < len(pairs); i += 2 {
		values[pairs[i]] = pairs[i+1]
	}
	return func(name string) (string, bool) {
		value, ok := values[name]
		return value, ok
	}
}

func TestLoadConfigRequiresDatabaseVariables(t *testing.T) {
	for _, getenv := range []func(string) (string, bool){
		env(),
		env("PGHOST", "  "),
		env("PGHOST", "db.local", "PGUSER", "postgres"),
	} {
		if _, err := LoadConfig(getenv); err == nil {
			t.Fatalf("expected missing database variables to fail")
		}
	}
	_, err := LoadConfig(env())
	if err == nil || err.Error() != "required database variable(s) unset or empty: PGHOST, PGUSER, PGDATABASE" {
		t.Fatalf("unexpected error for empty environment: %v", err)
	}
}

func TestLoadConfigDefaults(t *testing.T) {
	cfg, err := LoadConfig(env("PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key"))
	if err != nil {
		t.Fatalf("defaults rejected: %v", err)
	}
	if cfg.PollInterval != DefaultPollInterval || cfg.MaxAttempts != DefaultMaxAttempts ||
		cfg.RetryBackoff != DefaultRetryBackoff || cfg.ShutdownWait != DefaultShutdownWait ||
		cfg.LogLevel != DefaultLogLevel || cfg.DatabasePort != DefaultDatabasePort ||
		cfg.ConnectTimeout != DefaultConnectTimeout || cfg.Concurrency != DefaultConcurrency ||
		cfg.AIConcurrency != DefaultAIConcurrency || cfg.ExportTimeout != DefaultExportTimeout ||
		cfg.HistoryRetentionDays != DefaultHistoryRetentionDays ||
		cfg.HistoryCleanupInterval != DefaultHistoryCleanupInterval ||
		cfg.OutboxBatchSize != DefaultOutboxBatchSize ||
		cfg.SearchCoalesceWindow != DefaultSearchCoalesceWindow ||
		cfg.ChunkQuietWindow != DefaultChunkQuietWindow ||
		cfg.ChunkMaxDelay != DefaultChunkMaxDelay ||
		cfg.ChunkBatchSize != DefaultChunkBatchSize ||
		cfg.TypstBin != "" || cfg.TypstFontDir != "" || cfg.TypstPackageCache != "" {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
	if cfg.DatabaseHost != "db.local" || cfg.DatabaseUser != "postgres" || cfg.DatabaseName != "docfabric" {
		t.Fatalf("database target not read: %+v", cfg)
	}
}

func TestLoadConfigRequiresSearchVariables(t *testing.T) {
	base := env("PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key")
	for _, name := range []string{"DOCFABRIC_MEILISEARCH_URL", "DOCFABRIC_MEILISEARCH_API_KEY"} {
		without := func(key string) (string, bool) {
			if key == name {
				return "", false
			}
			return base(key)
		}
		if _, err := LoadConfig(without); err == nil {
			t.Fatalf("expected missing %s to fail", name)
		}
	}
	_, err := LoadConfig(env("PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric"))
	if err == nil || err.Error() != "required search variable(s) unset or empty: DOCFABRIC_MEILISEARCH_URL, DOCFABRIC_MEILISEARCH_API_KEY" {
		t.Fatalf("unexpected error without search variables: %v", err)
	}
}

func TestLoadConfigOverrides(t *testing.T) {
	cfg, err := LoadConfig(env(
		"PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key",
		"PGPORT", "6543", "PGCONNECT_TIMEOUT", "9",
		"DOCFABRIC_WORKER_POLL_INTERVAL", "250ms",
		"DOCFABRIC_WORKER_MAX_ATTEMPTS", "3",
		"DOCFABRIC_WORKER_RETRY_BACKOFF", "2s",
		"DOCFABRIC_WORKER_SHUTDOWN_TIMEOUT", "45s",
		"DOCFABRIC_WORKER_CONCURRENCY", "6",
		"DOCFABRIC_WORKER_AI_CONCURRENCY", "3",
		"DOCFABRIC_LOG_LEVEL", "WARN",
		"DOCFABRIC_TYPST_BIN", "/usr/local/bin/typst",
		"DOCFABRIC_TYPST_FONT_DIR", "/usr/share/fonts",
		"DOCFABRIC_TYPST_PACKAGE_CACHE", "/usr/local/share/typst/packages",
		"DOCFABRIC_EXPORT_TIMEOUT", "3m",
		"DOCFABRIC_WORKER_OUTBOX_BATCH_SIZE", "250",
		"DOCFABRIC_WORKER_SEARCH_COALESCE_WINDOW", "1500ms",
		"DOCFABRIC_WORKER_CHUNK_QUIET_WINDOW", "90s",
		"DOCFABRIC_WORKER_CHUNK_MAX_DELAY", "10m",
		"DOCFABRIC_WORKER_CHUNK_BATCH_SIZE", "32",
	))
	if err != nil {
		t.Fatalf("valid overrides rejected: %v", err)
	}
	if cfg.PollInterval != 250*time.Millisecond || cfg.MaxAttempts != 3 ||
		cfg.RetryBackoff != 2*time.Second || cfg.ShutdownWait != 45*time.Second ||
		cfg.Concurrency != 6 || cfg.AIConcurrency != 3 ||
		cfg.LogLevel != "warn" || cfg.DatabasePort != "6543" ||
		cfg.ConnectTimeout != 9*time.Second ||
		cfg.TypstBin != "/usr/local/bin/typst" ||
		cfg.TypstFontDir != "/usr/share/fonts" ||
		cfg.TypstPackageCache != "/usr/local/share/typst/packages" ||
		cfg.ExportTimeout != 3*time.Minute ||
		cfg.OutboxBatchSize != 250 ||
		cfg.SearchCoalesceWindow != 1500*time.Millisecond ||
		cfg.ChunkQuietWindow != 90*time.Second ||
		cfg.ChunkMaxDelay != 10*time.Minute ||
		cfg.ChunkBatchSize != 32 {
		t.Fatalf("overrides not applied: %+v", cfg)
	}
	if cfg.MeiliEndpoint != "http://127.0.0.1:7700" || cfg.MeiliAPIKey != "smoke-key" {
		t.Fatalf("search target not read: %+v", cfg)
	}
}

func TestLoadConfigBlankOptionalsFallBack(t *testing.T) {
	cfg, err := LoadConfig(env(
		"PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key",
		"DOCFABRIC_WORKER_POLL_INTERVAL", "   ",
		"DOCFABRIC_LOG_LEVEL", "",
	))
	if err != nil {
		t.Fatalf("blank optionals must fall back, got: %v", err)
	}
	if cfg.PollInterval != DefaultPollInterval || cfg.LogLevel != DefaultLogLevel {
		t.Fatalf("blank optionals did not fall back: %+v", cfg)
	}
}

func TestLoadConfigWebhookDefaults(t *testing.T) {
	cfg, err := LoadConfig(env("PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key"))
	if err != nil {
		t.Fatalf("defaults rejected: %v", err)
	}
	if !cfg.WebhookEnabled ||
		cfg.WebhookConcurrency != DefaultWebhookConcurrency ||
		cfg.WebhookPollInterval != DefaultWebhookPollInterval ||
		cfg.WebhookMaxAttempts != DefaultWebhookMaxAttempts ||
		cfg.WebhookRetentionDays != DefaultWebhookRetentionDays ||
		cfg.WebhookCleanupInterval != DefaultWebhookCleanupInterval ||
		cfg.WebhookTimeout != DefaultWebhookTimeout ||
		cfg.WebhookAllowLoopback || cfg.WebhookAllowPlaintextSMTP ||
		cfg.ExpiryScanInterval != DefaultExpiryScanInterval ||
		cfg.ExpiryWindowDays != DefaultExpiryWindowDays {
		t.Fatalf("unexpected webhook defaults: %+v", cfg)
	}
}

func TestLoadConfigWebhookOverrides(t *testing.T) {
	cfg, err := LoadConfig(env(
		"PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key",
		"DOCFABRIC_WORKER_WEBHOOK_ENABLED", "false",
		"DOCFABRIC_WORKER_WEBHOOK_CONCURRENCY", "7",
		"DOCFABRIC_WORKER_WEBHOOK_POLL_INTERVAL", "250ms",
		"DOCFABRIC_WORKER_WEBHOOK_MAX_ATTEMPTS", "3",
		"DOCFABRIC_WORKER_WEBHOOK_RETENTION_DAYS", "7",
		"DOCFABRIC_WORKER_WEBHOOK_CLEANUP_INTERVAL", "2h",
		"DOCFABRIC_WEBHOOK_TIMEOUT", "45s",
		"DOCFABRIC_WEBHOOK_ALLOW_LOOPBACK", "1",
		"DOCFABRIC_WEBHOOK_ALLOW_PLAINTEXT_SMTP", "true",
		"DOCFABRIC_WORKER_EXPIRY_SCAN_INTERVAL", "6h",
		"DOCFABRIC_WORKER_EXPIRY_WINDOW_DAYS", "14",
		"DOCFABRIC_PUBLICATION_MAX_BYTES", "2147483648",
		"DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES", "4294967296",
		"DOCFABRIC_IMPORT_ARCHIVE_MAX_UNCOMPRESSED_BYTES", "8589934592",
	))
	if err != nil {
		t.Fatalf("valid overrides rejected: %v", err)
	}
	if cfg.WebhookEnabled || cfg.WebhookConcurrency != 7 ||
		cfg.WebhookPollInterval != 250*time.Millisecond || cfg.WebhookMaxAttempts != 3 ||
		cfg.WebhookRetentionDays != 7 ||
		cfg.WebhookCleanupInterval != 2*time.Hour || cfg.WebhookTimeout != 45*time.Second ||
		!cfg.WebhookAllowLoopback || !cfg.WebhookAllowPlaintextSMTP ||
		cfg.ExpiryScanInterval != 6*time.Hour || cfg.ExpiryWindowDays != 14 ||
		cfg.PublicationMaxBytes != 2147483648 ||
		cfg.ImportArchiveMaxBytes != 4294967296 ||
		cfg.ImportArchiveMaxUncompressedBytes != 8589934592 {
		t.Fatalf("webhook/publication overrides not applied: %+v", cfg)
	}
}

func TestLoadConfigRejectsInvalidValues(t *testing.T) {
	base := env("PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key")
	cases := [][2]string{
		{"PGPORT", "70000"},
		{"PGPORT", "notaport"},
		{"PGCONNECT_TIMEOUT", "-1"},
		{"PGCONNECT_TIMEOUT", "x"},
		{"DOCFABRIC_WORKER_POLL_INTERVAL", "soon"},
		{"DOCFABRIC_WORKER_MAX_ATTEMPTS", "0"},
		{"DOCFABRIC_WORKER_RETRY_BACKOFF", "0s"},
		{"DOCFABRIC_WORKER_SHUTDOWN_TIMEOUT", "-5s"},
		{"DOCFABRIC_WORKER_CONCURRENCY", "0"},
		{"DOCFABRIC_WORKER_CONCURRENCY", "33"},
		{"DOCFABRIC_WORKER_AI_CONCURRENCY", "0"},
		{"DOCFABRIC_WORKER_AI_CONCURRENCY", "17"},
		{"DOCFABRIC_LOG_LEVEL", "chatty"},
		{"DOCFABRIC_EXPORT_TIMEOUT", "0s"},
		{"DOCFABRIC_EXPORT_TIMEOUT", "-10s"},
		{"DOCFABRIC_EXPORT_TIMEOUT", "never"},
		{"DOCFABRIC_WORKER_WEBHOOK_CONCURRENCY", "0"},
		{"DOCFABRIC_WORKER_WEBHOOK_CONCURRENCY", "33"},
		{"DOCFABRIC_WORKER_WEBHOOK_POLL_INTERVAL", "fast"},
		{"DOCFABRIC_WORKER_WEBHOOK_MAX_ATTEMPTS", "0"},
		{"DOCFABRIC_WORKER_WEBHOOK_MAX_ATTEMPTS", "101"},
		{"DOCFABRIC_WORKER_WEBHOOK_MAX_ATTEMPTS", "many"},
		{"DOCFABRIC_WORKER_WEBHOOK_RETENTION_DAYS", "0"},
		{"DOCFABRIC_WORKER_WEBHOOK_CLEANUP_INTERVAL", "0s"},
		{"DOCFABRIC_WEBHOOK_TIMEOUT", "2m"},
		{"DOCFABRIC_WEBHOOK_TIMEOUT", "0s"},
		{"DOCFABRIC_WEBHOOK_ALLOW_LOOPBACK", "maybe"},
		{"DOCFABRIC_WEBHOOK_ALLOW_PLAINTEXT_SMTP", "maybe"},
		{"DOCFABRIC_WORKER_WEBHOOK_ENABLED", "maybe"},
		{"DOCFABRIC_WORKER_EXPIRY_SCAN_INTERVAL", "-1h"},
		{"DOCFABRIC_WORKER_EXPIRY_WINDOW_DAYS", "0"},
		{"DOCFABRIC_PUBLICATION_MAX_BYTES", "-1"},
		{"DOCFABRIC_PUBLICATION_MAX_BYTES", "notanint"},
		{"DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES", "-1"},
		{"DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES", "notanint"},
		{"DOCFABRIC_IMPORT_ARCHIVE_MAX_UNCOMPRESSED_BYTES", "-5"},
		{"DOCFABRIC_IMPORT_ARCHIVE_MAX_UNCOMPRESSED_BYTES", "bad"},
		{"DOCFABRIC_EXPORT_MAX_DOCUMENTS", "0"},
		{"DOCFABRIC_EXPORT_MAX_DOCUMENTS", "100001"},
		{"DOCFABRIC_IMPORT_MAX_DOCUMENTS", "0"},
		{"DOCFABRIC_IMPORT_MAX_DOCUMENTS", "100001"},
		{"DOCFABRIC_IMPORT_MAX_FILES", "-1"},
		{"DOCFABRIC_IMPORT_MAX_FILES", "1000001"},
		{"DOCFABRIC_WORKER_OUTBOX_BATCH_SIZE", "0"},
		{"DOCFABRIC_WORKER_OUTBOX_BATCH_SIZE", "501"},
		{"DOCFABRIC_WORKER_SEARCH_COALESCE_WINDOW", "-1ms"},
		{"DOCFABRIC_WORKER_SEARCH_COALESCE_WINDOW", "11s"},
		{"DOCFABRIC_WORKER_CHUNK_QUIET_WINDOW", "-1s"},
		{"DOCFABRIC_WORKER_CHUNK_QUIET_WINDOW", "16m"},
		{"DOCFABRIC_WORKER_CHUNK_MAX_DELAY", "-1s"},
		{"DOCFABRIC_WORKER_CHUNK_MAX_DELAY", "61m"},
		{"DOCFABRIC_WORKER_CHUNK_MAX_DELAY", "10s"},
		{"DOCFABRIC_WORKER_CHUNK_BATCH_SIZE", "0"},
		{"DOCFABRIC_WORKER_CHUNK_BATCH_SIZE", "129"},
	}
	for _, pair := range cases {
		getenv := func(key string) (string, bool) {
			if key == pair[0] {
				return pair[1], true
			}
			return base(key)
		}
		if _, err := LoadConfig(getenv); err == nil {
			t.Fatalf("%s=%q must be rejected", pair[0], pair[1])
		}
	}
}

func TestLoadConfigZeroAndElevatedChunkDelaySettings(t *testing.T) {
	baseArgs := []string{
		"PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key",
	}

	cfgZero, err := LoadConfig(env(append(append([]string{}, baseArgs...),
		"DOCFABRIC_WORKER_CHUNK_QUIET_WINDOW", "0s",
		"DOCFABRIC_WORKER_SEARCH_COALESCE_WINDOW", "0s",
	)...))
	if err != nil {
		t.Fatalf("0s delay windows rejected: %v", err)
	}
	if cfgZero.ChunkQuietWindow != 0 || cfgZero.ChunkMaxDelay != DefaultChunkMaxDelay || cfgZero.SearchCoalesceWindow != 0 {
		t.Fatalf("unexpected 0s config: %+v", cfgZero)
	}
	if q, m, _ := resolveChunkDelaySettings(ChunkProjectionConfig{QuietWindowZero: cfgZero.ChunkQuietWindow == 0, MaxDelay: cfgZero.ChunkMaxDelay}); q != 0 || m != DefaultChunkMaxDelay {
		t.Fatalf("resolveChunkDelaySettings(0s, defaultMax) = (%s, %s), want (0s, %s)", q, m, DefaultChunkMaxDelay)
	}

	cfgZeroMax, err := LoadConfig(env(append(append([]string{}, baseArgs...),
		"DOCFABRIC_WORKER_CHUNK_QUIET_WINDOW", "0s",
		"DOCFABRIC_WORKER_CHUNK_MAX_DELAY", "0s",
	)...))
	if err != nil {
		t.Fatalf("0s chunk max delay rejected: %v", err)
	}
	if cfgZeroMax.ChunkMaxDelay != 0 {
		t.Fatalf("expected 0s max delay, got %s", cfgZeroMax.ChunkMaxDelay)
	}

	cfgHighQuiet, err := LoadConfig(env(append(append([]string{}, baseArgs...),
		"DOCFABRIC_WORKER_CHUNK_QUIET_WINDOW", "10m",
	)...))
	if err != nil {
		t.Fatalf("10m quiet window rejected: %v", err)
	}
	if cfgHighQuiet.ChunkMaxDelay != 10*time.Minute {
		t.Fatalf("expected default ChunkMaxDelay raised to match 10m quiet window, got %s", cfgHighQuiet.ChunkMaxDelay)
	}
}

func TestLoadConfigRolesAndPoolModes(t *testing.T) {
	// Default: monolithic all roles, session pool mode, cache_statement exec mode.
	defCfg, err := LoadConfig(env(
		"PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key",
	))
	if err != nil {
		t.Fatalf("default LoadConfig failed: %v", err)
	}
	if !defCfg.Roles.IsAll() || defCfg.DBPoolMode != DBPoolModeSession || defCfg.DBQueryExecMode != DBQueryExecModeCacheStatement ||
		defCfg.DBMaxConns != 0 || defCfg.DBMinConns != 0 || defCfg.DBMaxConnLifetime != DefaultDBMaxConnLifetime ||
		defCfg.DBMaxConnLifetimeJitter != DefaultDBMaxConnLifetimeJitter ||
		defCfg.DBMaxConnIdleTime != DefaultDBMaxConnIdleTime ||
		defCfg.DBHealthCheckPeriod != DefaultDBHealthCheckPeriod {
		t.Fatalf("unexpected defaults: %+v", defCfg)
	}

	// Non-search heavy subset (e.g. publication,transfer,webhook,maintenance) does not require Meilisearch env vars.
	nonSearchCfg, err := LoadConfig(env(
		"PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_WORKER_ROLES", "publication,transfer,webhook,maintenance",
	))
	if err != nil {
		t.Fatalf("non-search roles without Meilisearch rejected: %v", err)
	}
	if nonSearchCfg.Roles.NeedsMeilisearch() || !nonSearchCfg.Roles.NeedsStorage() || !nonSearchCfg.Roles.UsesSessionAdvisoryLocks() {
		t.Fatalf("unexpected non-search RoleSet flags: %+v", nonSearchCfg.Roles)
	}

	// Projection-only role works in PgBouncer transaction mode with auto -> cache_describe.
	projCfg, err := LoadConfig(env(
		"PGHOST", "pgbouncer.local", "PGUSER", "docfabric_app", "PGDATABASE", "docfabric",
		"DOCFABRIC_WORKER_ROLES", "projection",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key",
		"DOCFABRIC_DB_POOL_MODE", "TRANSACTION",
		"DOCFABRIC_DB_MAX_CONNS", "10",
		"DOCFABRIC_DB_MIN_CONNS", "2",
		"DOCFABRIC_DB_MAX_CONN_LIFETIME", "20m",
		"DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER", "90s",
		"DOCFABRIC_DB_MAX_CONN_IDLE_TIME", "4m",
		"DOCFABRIC_DB_HEALTH_CHECK_PERIOD", "30s",
	))
	if err != nil {
		t.Fatalf("projection+transaction LoadConfig failed: %v", err)
	}
	if projCfg.Roles.IsAll() || !projCfg.Roles.Projection || projCfg.Roles.Publication || projCfg.Roles.AI ||
		projCfg.Roles.NeedsStorage() || !projCfg.Roles.NeedsMeilisearch() ||
		projCfg.DBPoolMode != DBPoolModeTransaction || projCfg.DBQueryExecMode != DBQueryExecModeCacheDescribe ||
		projCfg.DBMaxConns != 10 || projCfg.DBMinConns != 2 ||
		projCfg.DBMaxConnLifetime != 20*time.Minute || projCfg.DBMaxConnLifetimeJitter != 90*time.Second ||
		projCfg.DBMaxConnIdleTime != 4*time.Minute || projCfg.DBHealthCheckPeriod != 30*time.Second {
		t.Fatalf("unexpected projection+transaction config: %+v", projCfg)
	}

	// Heavy preset requires Meilisearch (due to AI chunk delay queue) and rejects transaction pooling.
	if _, err := LoadConfig(env(
		"PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_WORKER_ROLES", "heavy",
	)); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_MEILISEARCH_URL") {
		t.Fatalf("expected heavy role without Meilisearch to fail, got %v", err)
	}

	for _, role := range []string{"all", "heavy", "publication", "maintenance"} {
		if _, err := LoadConfig(env(
			"PGHOST", "pgbouncer.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
			"DOCFABRIC_WORKER_ROLES", role,
			"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key",
			"DOCFABRIC_DB_POOL_MODE", "transaction",
		)); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_DB_POOL_MODE=transaction") {
			t.Fatalf("role %q with transaction mode must fail fast, got %v", role, err)
		}
	}

	for _, pair := range [][2]string{
		{"DOCFABRIC_WORKER_ROLES", "unknown_role"},
		{"DOCFABRIC_WORKER_ROLES", ",,,"},
		{"DOCFABRIC_DB_POOL_MODE", "statement"},
		{"DOCFABRIC_DB_QUERY_EXEC_MODE", "cache_statement"},
		{"DOCFABRIC_DB_QUERY_EXEC_MODE", "describe_exec"},
		{"DOCFABRIC_DB_QUERY_EXEC_MODE", "bogus"},
		{"DOCFABRIC_DB_MAX_CONNS", "0"},
		{"DOCFABRIC_DB_MAX_CONNS", "1001"},
		{"DOCFABRIC_DB_MIN_CONNS", "-1"},
		{"DOCFABRIC_DB_MIN_CONNS", "50"},
		{"DOCFABRIC_DB_MAX_CONN_LIFETIME", "0s"},
		{"DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER", "-1s"},
		{"DOCFABRIC_DB_MAX_CONN_IDLE_TIME", "0s"},
		{"DOCFABRIC_DB_HEALTH_CHECK_PERIOD", "0s"},
	} {
		args := map[string]string{
			"PGHOST":                        "db.local",
			"PGUSER":                        "postgres",
			"PGDATABASE":                    "docfabric",
			"DOCFABRIC_WORKER_ROLES":        "projection",
			"DOCFABRIC_MEILISEARCH_URL":     "http://127.0.0.1:7700",
			"DOCFABRIC_MEILISEARCH_API_KEY": "smoke-key",
			"DOCFABRIC_DB_POOL_MODE":        "transaction",
		}
		args[pair[0]] = pair[1]
		if _, err := LoadConfig(func(k string) (string, bool) { v, ok := args[k]; return v, ok }); err == nil {
			t.Fatalf("%s=%q must be rejected", pair[0], pair[1])
		}
	}
}
