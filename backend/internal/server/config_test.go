package server

import (
	"strings"
	"testing"
	"time"
)

type env map[string]string

func (e env) getenv(name string) (string, bool) {
	value, ok := e[name]
	return value, ok
}

func validEnv() env {
	return env{
		"PGHOST":                    "db.internal",
		"PGUSER":                    "docfabric",
		"PGDATABASE":                "docfabric",
		"AWS_ENDPOINT_URL_S3":       "http://objects.internal:9000",
		"AWS_ACCESS_KEY_ID":         "docfabric",
		"AWS_SECRET_ACCESS_KEY":     "test-only-secret",
		"DOCFABRIC_S3_BUCKET":       "docfabric",
		"DOCFABRIC_OIDC_SECRET_KEY": "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
	}
}

func TestLoadConfigDefaults(t *testing.T) {
	cfg, err := LoadConfig(validEnv().getenv)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.Addr != DefaultAddr {
		t.Errorf("Addr = %q, want %q", cfg.Addr, DefaultAddr)
	}
	if cfg.ReadHeaderTimeout != DefaultReadHeaderTimeout {
		t.Errorf("ReadHeaderTimeout = %s, want %s", cfg.ReadHeaderTimeout, DefaultReadHeaderTimeout)
	}
	if cfg.ShutdownTimeout != DefaultShutdownTimeout {
		t.Errorf("ShutdownTimeout = %s, want %s", cfg.ShutdownTimeout, DefaultShutdownTimeout)
	}
	if cfg.LogLevel != DefaultLogLevel {
		t.Errorf("LogLevel = %q, want %q", cfg.LogLevel, DefaultLogLevel)
	}
	if cfg.ConnectTimeout != DefaultConnectTimeout {
		t.Errorf("ConnectTimeout = %s, want %s", cfg.ConnectTimeout, DefaultConnectTimeout)
	}
	if cfg.DatabasePort != DefaultDatabasePort {
		t.Errorf("DatabasePort = %q, want %q", cfg.DatabasePort, DefaultDatabasePort)
	}
	if cfg.DatabaseHost != "db.internal" || cfg.DatabaseUser != "docfabric" || cfg.DatabaseName != "docfabric" {
		t.Errorf("database target not captured: %+v", cfg)
	}
	if len(cfg.OIDCSecretKey) != 32 {
		t.Errorf("OIDCSecretKey length = %d, want 32", len(cfg.OIDCSecretKey))
	}
	if cfg.SessionTTL != DefaultSessionTTL || !cfg.SessionCookieSecure || cfg.OIDCHTTPTimeout != DefaultOIDCHTTPTimeout {
		t.Errorf("identity defaults = %+v", cfg)
	}
	if !cfg.InlineDocumentLinks {
		t.Errorf("document link default = %v, want true", cfg.InlineDocumentLinks)
	}
}

func TestLoadConfigRequiresIdentityKey(t *testing.T) {
	e := validEnv()
	delete(e, "DOCFABRIC_OIDC_SECRET_KEY")
	if _, err := LoadConfig(e.getenv); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_OIDC_SECRET_KEY") {
		t.Fatalf("missing identity key accepted: %v", err)
	}
}

func TestLoadConfigOverrides(t *testing.T) {
	e := validEnv()
	e["DOCFABRIC_SERVER_ADDR"] = "127.0.0.1:0"
	e["DOCFABRIC_SERVER_READ_HEADER_TIMEOUT"] = "3s"
	e["DOCFABRIC_SERVER_SHUTDOWN_TIMEOUT"] = "8s"
	e["DOCFABRIC_LOG_LEVEL"] = "DEBUG"
	e["PGPORT"] = "5433"
	e["PGCONNECT_TIMEOUT"] = "2"
	e["DOCFABRIC_INLINE_DOCUMENT_LINKS"] = "false"
	cfg, err := LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.Addr != "127.0.0.1:0" {
		t.Errorf("Addr = %q", cfg.Addr)
	}
	if cfg.ReadHeaderTimeout != 3*time.Second {
		t.Errorf("ReadHeaderTimeout = %s", cfg.ReadHeaderTimeout)
	}
	if cfg.ShutdownTimeout != 8*time.Second {
		t.Errorf("ShutdownTimeout = %s", cfg.ShutdownTimeout)
	}
	if cfg.LogLevel != "debug" {
		t.Errorf("LogLevel = %q, want normalized %q", cfg.LogLevel, "debug")
	}
	if cfg.DatabasePort != "5433" {
		t.Errorf("DatabasePort = %q", cfg.DatabasePort)
	}
	if cfg.ConnectTimeout != 2*time.Second {
		t.Errorf("ConnectTimeout = %s", cfg.ConnectTimeout)
	}
	if cfg.InlineDocumentLinks {
		t.Error("InlineDocumentLinks = true, want false")
	}
	e["DOCFABRIC_INLINE_DOCUMENT_LINKS"] = "true"
	cfg, err = LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("unexpected error for explicit true: %v", err)
	}
	if !cfg.InlineDocumentLinks {
		t.Errorf("explicit true = %v, want true", cfg.InlineDocumentLinks)
	}
}

func TestLoadConfigBlankOptionalsFallBackToDefaults(t *testing.T) {
	e := validEnv()
	e["DOCFABRIC_SERVER_ADDR"] = "   "
	e["DOCFABRIC_LOG_LEVEL"] = ""
	e["DOCFABRIC_INLINE_DOCUMENT_LINKS"] = ""
	cfg, err := LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("blank optional rejected: %v", err)
	}
	if cfg.Addr != DefaultAddr || cfg.LogLevel != DefaultLogLevel {
		t.Errorf("blank optional did not fall back: %+v", cfg)
	}
	if !cfg.InlineDocumentLinks {
		t.Errorf("blank link switch did not fall back to true: %v", cfg.InlineDocumentLinks)
	}
}

func TestLoadConfigRequiredDatabaseVariables(t *testing.T) {
	e := validEnv()
	delete(e, "PGHOST")
	delete(e, "PGDATABASE")
	e["PGUSER"] = "  "
	_, err := LoadConfig(e.getenv)
	if err == nil {
		t.Fatal("missing required variables accepted")
	}
	for _, name := range []string{"PGHOST", "PGUSER", "PGDATABASE"} {
		if !strings.Contains(err.Error(), name) {
			t.Errorf("error %q does not name %s", err, name)
		}
	}
}

// The database diagnostic keeps precedence; with a complete database
// environment the object store variables are required and named likewise.
func TestLoadConfigRequiredObjectStorageVariables(t *testing.T) {
	e := validEnv()
	delete(e, "AWS_ENDPOINT_URL_S3")
	e["DOCFABRIC_S3_BUCKET"] = " "
	_, err := LoadConfig(e.getenv)
	if err == nil {
		t.Fatal("missing object storage variables accepted")
	}
	for _, name := range []string{"AWS_ENDPOINT_URL_S3", "DOCFABRIC_S3_BUCKET"} {
		if !strings.Contains(err.Error(), name) {
			t.Errorf("error %q does not name %s", err, name)
		}
	}
	e = validEnv()
	e["DOCFABRIC_S3_BUCKET"] = "Not A Bucket"
	if _, err := LoadConfig(e.getenv); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_S3_BUCKET") {
		t.Errorf("invalid bucket name accepted: %v", err)
	}
	cfg, err := LoadConfig(validEnv().getenv)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Storage.Endpoint != "http://objects.internal:9000" || cfg.Storage.Bucket != "docfabric" || cfg.Storage.Region != "us-east-1" {
		t.Errorf("storage config = %+v", cfg.Storage.Endpoint+"/"+cfg.Storage.Bucket+"/"+cfg.Storage.Region)
	}
}

func TestLoadConfigRejectsInvalidValues(t *testing.T) {
	cases := []struct {
		name  string
		value string
		want  string
	}{
		{"PGPORT", "not-a-port", "PGPORT"},
		{"PGPORT", "0", "PGPORT"},
		{"PGPORT", "70000", "PGPORT"},
		{"PGCONNECT_TIMEOUT", "abc", "PGCONNECT_TIMEOUT"},
		{"PGCONNECT_TIMEOUT", "-1", "PGCONNECT_TIMEOUT"},
		{"DOCFABRIC_SERVER_ADDR", "no-port", "DOCFABRIC_SERVER_ADDR"},
		{"DOCFABRIC_SERVER_ADDR", "127.0.0.1:http", "DOCFABRIC_SERVER_ADDR"},
		{"DOCFABRIC_SERVER_ADDR", "127.0.0.1:70000", "DOCFABRIC_SERVER_ADDR"},
		{"DOCFABRIC_SERVER_READ_HEADER_TIMEOUT", "soon", "DOCFABRIC_SERVER_READ_HEADER_TIMEOUT"},
		{"DOCFABRIC_SERVER_READ_HEADER_TIMEOUT", "0s", "DOCFABRIC_SERVER_READ_HEADER_TIMEOUT"},
		{"DOCFABRIC_SERVER_SHUTDOWN_TIMEOUT", "-1s", "DOCFABRIC_SERVER_SHUTDOWN_TIMEOUT"},
		{"DOCFABRIC_LOG_LEVEL", "verbose", "DOCFABRIC_LOG_LEVEL"},
		{"DOCFABRIC_OIDC_SECRET_KEY", "short", "DOCFABRIC_OIDC_SECRET_KEY"},
		{"DOCFABRIC_SESSION_TTL", "0s", "DOCFABRIC_SESSION_TTL"},
		{"DOCFABRIC_SESSION_COOKIE_SECURE", "maybe", "DOCFABRIC_SESSION_COOKIE_SECURE"},
		{"DOCFABRIC_INLINE_DOCUMENT_LINKS", "maybe", "DOCFABRIC_INLINE_DOCUMENT_LINKS"},
		{"DOCFABRIC_OIDC_HTTP_TIMEOUT", "-1s", "DOCFABRIC_OIDC_HTTP_TIMEOUT"},
		{"DOCFABRIC_RENDERER_PUBLIC_URL", "ftp://docs.example.test", "DOCFABRIC_RENDERER_PUBLIC_URL"},
		{"DOCFABRIC_RENDERER_PUBLIC_URL", "https://docs.example.test?x=1", "DOCFABRIC_RENDERER_PUBLIC_URL"},
		{"DOCFABRIC_RENDERER_INTERNAL_URL", "http://user:pass@127.0.0.1:4321", "DOCFABRIC_RENDERER_INTERNAL_URL"},
		{"DOCFABRIC_RENDERER_ROUTING_MODE", "wildcard", "DOCFABRIC_RENDERER_ROUTING_MODE"},
		{"DOCFABRIC_RENDERER_SECRET", "too-short", "DOCFABRIC_RENDERER_SECRET"},
		{"DOCFABRIC_RENDERER_SECRET", "has whitespace secret 12345", "DOCFABRIC_RENDERER_SECRET"},
		{"DOCFABRIC_RENDERER_ALLOW_LOOPBACK", "maybe", "DOCFABRIC_RENDERER_ALLOW_LOOPBACK"},
	}
	for _, tc := range cases {
		e := validEnv()
		e[tc.name] = tc.value
		_, err := LoadConfig(e.getenv)
		if err == nil {
			t.Errorf("%s=%q accepted", tc.name, tc.value)
			continue
		}
		if !strings.Contains(err.Error(), tc.want) {
			t.Errorf("error %q does not name %s", err, tc.want)
		}
	}
}

func TestLoadConfigRendererSettings(t *testing.T) {
	e := validEnv()
	cfg, err := LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("default LoadConfig failed: %v", err)
	}
	if cfg.RendererRoutingMode != "path" || cfg.RendererPublicURL != "" || cfg.RendererInternalURL != "" || cfg.RendererSecret != "" || cfg.RendererAllowLoopback {
		t.Fatalf("unexpected default renderer config: %+v", cfg)
	}

	e["DOCFABRIC_RENDERER_PUBLIC_URL"] = "HTTPS://Docs.Example.Test:8443/prefix/"
	e["DOCFABRIC_RENDERER_INTERNAL_URL"] = "HTTP://Site-Renderer.Internal:4321/"
	e["DOCFABRIC_RENDERER_ROUTING_MODE"] = "PATH"
	e["DOCFABRIC_RENDERER_SECRET"] = "renderer-shared-secret-token-012345"
	e["DOCFABRIC_RENDERER_ALLOW_LOOPBACK"] = "true"
	cfg, err = LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("LoadConfig with renderer vars failed: %v", err)
	}
	if cfg.RendererPublicURL != "https://docs.example.test:8443/prefix" {
		t.Errorf("RendererPublicURL = %q", cfg.RendererPublicURL)
	}
	if cfg.RendererInternalURL != "http://site-renderer.internal:4321" {
		t.Errorf("RendererInternalURL = %q", cfg.RendererInternalURL)
	}
	if cfg.RendererRoutingMode != "path" || cfg.RendererSecret != "renderer-shared-secret-token-012345" || !cfg.RendererAllowLoopback {
		t.Errorf("unexpected renderer settings: mode=%q allowLoopback=%v", cfg.RendererRoutingMode, cfg.RendererAllowLoopback)
	}

	// Subdomain mode must reject a public base URL carrying a base path prefix.
	e["DOCFABRIC_RENDERER_ROUTING_MODE"] = "subdomain"
	if _, err := LoadConfig(e.getenv); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_RENDERER_PUBLIC_URL") {
		t.Fatalf("expected subdomain base path rejection, got %v", err)
	}
	e["DOCFABRIC_RENDERER_PUBLIC_URL"] = "https://docs.example.test"
	if cfg, err = LoadConfig(e.getenv); err != nil || cfg.RendererRoutingMode != "subdomain" {
		t.Fatalf("subdomain root URL rejected: %v", err)
	}
}

func TestLoadConfigAISettings(t *testing.T) {
	e := validEnv()
	cfg, err := LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("default LoadConfig failed: %v", err)
	}
	if cfg.AI.MaxRateLimitRPM != 120 || cfg.AI.AllowLoopback || cfg.AI.AllowPrivate {
		t.Fatalf("unexpected AI defaults: %+v", cfg.AI)
	}

	e["DOCFABRIC_AI_ALLOW_LOOPBACK"] = "true"
	e["DOCFABRIC_AI_ALLOW_PRIVATE"] = "false"
	e["DOCFABRIC_AI_MAX_RATE_LIMIT_RPM"] = "45"
	e["DOCFABRIC_AI_CHAT_BASE_URL"] = "http://127.0.0.1:11434/v1/"
	e["DOCFABRIC_AI_CHAT_MODEL"] = "qwen2.5"
	e["DOCFABRIC_AI_CHAT_API_KEY"] = "env-secret"
	cfg, err = LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("LoadConfig with AI vars failed: %v", err)
	}
	if !cfg.AI.AllowLoopback || cfg.AI.AllowPrivate || cfg.AI.MaxRateLimitRPM != 45 || !cfg.AI.Chat.Configured() {
		t.Fatalf("unexpected AI config: %+v", cfg.AI)
	}

	e["DOCFABRIC_AI_MAX_RATE_LIMIT_RPM"] = "121"
	if _, err := LoadConfig(e.getenv); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_AI_MAX_RATE_LIMIT_RPM") {
		t.Fatalf("expected rate limit cap error, got %v", err)
	}
}

func TestLoadConfigAutoMigrate(t *testing.T) {
	e := validEnv()
	cfg, err := LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("default LoadConfig failed: %v", err)
	}
	if cfg.AutoMigrate {
		t.Fatal("AutoMigrate must default to false")
	}

	e["DOCFABRIC_AUTO_MIGRATE"] = "true"
	cfg, err = LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("LoadConfig with DOCFABRIC_AUTO_MIGRATE=true failed: %v", err)
	}
	if !cfg.AutoMigrate {
		t.Fatal("expected AutoMigrate=true")
	}

	e["DOCFABRIC_AUTO_MIGRATE"] = "not-a-bool"
	if _, err := LoadConfig(e.getenv); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_AUTO_MIGRATE") {
		t.Fatalf("expected DOCFABRIC_AUTO_MIGRATE validation error, got %v", err)
	}
}

func TestLoadConfigApiTryItSettings(t *testing.T) {
	e := validEnv()
	cfg, err := LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("default LoadConfig failed: %v", err)
	}
	if cfg.ApiTryItAllowLoopback || cfg.ApiTryItAllowPrivate || cfg.ApiTryItTimeout != 15*time.Second {
		t.Fatalf("unexpected ApiTryIt defaults: loopback=%v private=%v timeout=%s",
			cfg.ApiTryItAllowLoopback, cfg.ApiTryItAllowPrivate, cfg.ApiTryItTimeout)
	}

	e["DOCFABRIC_API_TRY_IT_ALLOW_LOOPBACK"] = "true"
	e["DOCFABRIC_API_TRY_IT_ALLOW_PRIVATE"] = "false"
	e["DOCFABRIC_API_TRY_IT_TIMEOUT"] = "20s"
	cfg, err = LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("LoadConfig with ApiTryIt vars failed: %v", err)
	}
	if !cfg.ApiTryItAllowLoopback || cfg.ApiTryItAllowPrivate || cfg.ApiTryItTimeout != 20*time.Second {
		t.Fatalf("unexpected ApiTryIt config: loopback=%v private=%v timeout=%s",
			cfg.ApiTryItAllowLoopback, cfg.ApiTryItAllowPrivate, cfg.ApiTryItTimeout)
	}

	e["DOCFABRIC_API_TRY_IT_TIMEOUT"] = "31s"
	if _, err := LoadConfig(e.getenv); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_API_TRY_IT_TIMEOUT") {
		t.Fatalf("expected DOCFABRIC_API_TRY_IT_TIMEOUT cap error, got %v", err)
	}
}

func TestLoadConfigPublicationMaxBytes(t *testing.T) {
	e := validEnv()
	cfg, err := LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("default LoadConfig failed: %v", err)
	}
	if cfg.PublicationMaxBytes != 0 {
		t.Fatalf("PublicationMaxBytes must default to 0, got %d", cfg.PublicationMaxBytes)
	}
	e["DOCFABRIC_PUBLICATION_MAX_BYTES"] = "2147483648"
	if cfg, err = LoadConfig(e.getenv); err != nil || cfg.PublicationMaxBytes != 2147483648 {
		t.Fatalf("DOCFABRIC_PUBLICATION_MAX_BYTES override failed: cfg=%d err=%v", cfg.PublicationMaxBytes, err)
	}
	e["DOCFABRIC_PUBLICATION_MAX_BYTES"] = "-10"
	if _, err := LoadConfig(e.getenv); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_PUBLICATION_MAX_BYTES") {
		t.Fatalf("expected DOCFABRIC_PUBLICATION_MAX_BYTES error, got %v", err)
	}
}

func TestLoadConfigImportArchiveLimits(t *testing.T) {
	e := validEnv()
	cfg, err := LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("default LoadConfig failed: %v", err)
	}
	if cfg.ImportArchiveMaxBytes != 0 || cfg.ImportArchiveMaxUncompressedBytes != 0 {
		t.Fatalf("import archive limits must default to 0, got compressed=%d uncompressed=%d",
			cfg.ImportArchiveMaxBytes, cfg.ImportArchiveMaxUncompressedBytes)
	}
	e["DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES"] = "4294967296"
	e["DOCFABRIC_IMPORT_ARCHIVE_MAX_UNCOMPRESSED_BYTES"] = "8589934592"
	cfg, err = LoadConfig(e.getenv)
	if err != nil || cfg.ImportArchiveMaxBytes != 4294967296 || cfg.ImportArchiveMaxUncompressedBytes != 8589934592 {
		t.Fatalf("import archive overrides failed: cfg=%+v err=%v", cfg, err)
	}
	e["DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES"] = "-1"
	if _, err := LoadConfig(e.getenv); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES") {
		t.Fatalf("expected DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES error, got %v", err)
	}
	delete(e, "DOCFABRIC_IMPORT_ARCHIVE_MAX_BYTES")
	e["DOCFABRIC_IMPORT_ARCHIVE_MAX_UNCOMPRESSED_BYTES"] = "-5"
	if _, err := LoadConfig(e.getenv); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_IMPORT_ARCHIVE_MAX_UNCOMPRESSED_BYTES") {
		t.Fatalf("expected DOCFABRIC_IMPORT_ARCHIVE_MAX_UNCOMPRESSED_BYTES error, got %v", err)
	}
}

func TestLoadConfigRuntimeLimits(t *testing.T) {
	e := validEnv()
	cfg, err := LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("default LoadConfig failed: %v", err)
	}
	if cfg.MaxExportDocuments != 10000 || cfg.ImportMaxDocuments != 10000 || cfg.ImportMaxFiles != 0 || cfg.SiteNavigationMaxNodes != 10000 {
		t.Fatalf("unexpected default limits: export=%d import=%d files=%d nav=%d",
			cfg.MaxExportDocuments, cfg.ImportMaxDocuments, cfg.ImportMaxFiles, cfg.SiteNavigationMaxNodes)
	}
	e["DOCFABRIC_EXPORT_MAX_DOCUMENTS"] = "25000"
	e["DOCFABRIC_IMPORT_MAX_DOCUMENTS"] = "30000"
	e["DOCFABRIC_IMPORT_MAX_FILES"] = "240000"
	e["DOCFABRIC_SITE_NAVIGATION_MAX_NODES"] = "15000"
	cfg, err = LoadConfig(e.getenv)
	if err != nil || cfg.MaxExportDocuments != 25000 || cfg.ImportMaxDocuments != 30000 || cfg.ImportMaxFiles != 240000 || cfg.SiteNavigationMaxNodes != 15000 {
		t.Fatalf("limit overrides failed: cfg=%+v err=%v", cfg, err)
	}
	for _, tc := range [][2]string{
		{"DOCFABRIC_EXPORT_MAX_DOCUMENTS", "0"},
		{"DOCFABRIC_EXPORT_MAX_DOCUMENTS", "100001"},
		{"DOCFABRIC_IMPORT_MAX_DOCUMENTS", "0"},
		{"DOCFABRIC_IMPORT_MAX_DOCUMENTS", "100001"},
		{"DOCFABRIC_IMPORT_MAX_FILES", "-1"},
		{"DOCFABRIC_IMPORT_MAX_FILES", "1000001"},
		{"DOCFABRIC_SITE_NAVIGATION_MAX_NODES", "0"},
		{"DOCFABRIC_SITE_NAVIGATION_MAX_NODES", "100001"},
	} {
		bad := validEnv()
		bad[tc[0]] = tc[1]
		if _, err := LoadConfig(bad.getenv); err == nil || !strings.Contains(err.Error(), tc[0]) {
			t.Fatalf("expected error mentioning %s for %q, got %v", tc[0], tc[1], err)
		}
	}
}

func TestLoadConfigCliDistDir(t *testing.T) {
	cfg, err := LoadConfig(validEnv().getenv)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.CliDistDir != serverDefaultCliDistDir {
		t.Fatalf("CliDistDir default = %q, want %q", cfg.CliDistDir, serverDefaultCliDistDir)
	}

	e := validEnv()
	e["DOCFABRIC_CLI_DIST_DIR"] = "/srv/docfabric-cli"
	cfg, err = LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("LoadConfig with DOCFABRIC_CLI_DIST_DIR failed: %v", err)
	}
	if cfg.CliDistDir != "/srv/docfabric-cli" {
		t.Fatalf("CliDistDir = %q, want /srv/docfabric-cli", cfg.CliDistDir)
	}

	// A blank value counts as unset, so the image default applies again.
	e["DOCFABRIC_CLI_DIST_DIR"] = "  "
	cfg, err = LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("LoadConfig with blank DOCFABRIC_CLI_DIST_DIR failed: %v", err)
	}
	if cfg.CliDistDir != serverDefaultCliDistDir {
		t.Fatalf("CliDistDir with blank env = %q, want %q", cfg.CliDistDir, serverDefaultCliDistDir)
	}
}

func TestLoadConfigDBPoolAndPgBouncerModes(t *testing.T) {
	cfg, err := LoadConfig(validEnv().getenv)
	if err != nil {
		t.Fatalf("default LoadConfig failed: %v", err)
	}
	if cfg.DBPoolMode != DBPoolModeSession || cfg.DBQueryExecMode != DBQueryExecModeCacheStatement ||
		cfg.DBMaxConnLifetimeJitter != DefaultDBMaxConnLifetimeJitter ||
		cfg.DBHealthCheckPeriod != DefaultDBHealthCheckPeriod {
		t.Fatalf("unexpected default DB pool settings: %+v", cfg)
	}

	e := validEnv()
	e["DOCFABRIC_DB_POOL_MODE"] = "TRANSACTION"
	e["DOCFABRIC_DB_QUERY_EXEC_MODE"] = "auto"
	e["DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER"] = "2m"
	e["DOCFABRIC_DB_HEALTH_CHECK_PERIOD"] = "30s"
	cfg, err = LoadConfig(e.getenv)
	if err != nil {
		t.Fatalf("transaction pool auto mode failed: %v", err)
	}
	if cfg.DBPoolMode != DBPoolModeTransaction || cfg.DBQueryExecMode != DBQueryExecModeCacheDescribe ||
		cfg.DBMaxConnLifetimeJitter != 2*time.Minute || cfg.DBHealthCheckPeriod != 30*time.Second {
		t.Fatalf("unexpected transaction DB pool config: %+v", cfg)
	}

	for _, allowed := range []string{DBQueryExecModeCacheDescribe, DBQueryExecModeExec, DBQueryExecModeSimpleProtocol} {
		e["DOCFABRIC_DB_QUERY_EXEC_MODE"] = strings.ToUpper(allowed)
		cfg, err = LoadConfig(e.getenv)
		if err != nil {
			t.Fatalf("transaction pool mode %s failed: %v", allowed, err)
		}
		if cfg.DBQueryExecMode != allowed {
			t.Fatalf("DBQueryExecMode = %q, want %q", cfg.DBQueryExecMode, allowed)
		}
	}

	for _, incompatible := range []string{DBQueryExecModeCacheStatement, DBQueryExecModeDescribeExec} {
		bad := validEnv()
		bad["DOCFABRIC_DB_POOL_MODE"] = DBPoolModeTransaction
		bad["DOCFABRIC_DB_QUERY_EXEC_MODE"] = incompatible
		_, err := LoadConfig(bad.getenv)
		if err == nil || !strings.Contains(err.Error(), "DOCFABRIC_DB_QUERY_EXEC_MODE") || !strings.Contains(err.Error(), "DOCFABRIC_DB_POOL_MODE") {
			t.Fatalf("expected fail-fast error for transaction+%s, got %v", incompatible, err)
		}
	}

	autoMigrateBad := validEnv()
	autoMigrateBad["DOCFABRIC_DB_POOL_MODE"] = DBPoolModeTransaction
	autoMigrateBad["DOCFABRIC_AUTO_MIGRATE"] = "true"
	if _, err := LoadConfig(autoMigrateBad.getenv); err == nil || !strings.Contains(err.Error(), "DOCFABRIC_AUTO_MIGRATE") || !strings.Contains(err.Error(), "DOCFABRIC_DB_POOL_MODE") {
		t.Fatalf("expected fail-fast error for transaction+DOCFABRIC_AUTO_MIGRATE=true, got %v", err)
	}

	for _, tc := range [][2]string{
		{"DOCFABRIC_DB_POOL_MODE", "statement"},
		{"DOCFABRIC_DB_QUERY_EXEC_MODE", "prepared"},
		{"DOCFABRIC_DB_MAX_CONNS", "0"},
		{"DOCFABRIC_DB_MAX_CONNS", "1001"},
		{"DOCFABRIC_DB_MIN_CONNS", "-1"},
		{"DOCFABRIC_DB_MIN_CONNS", "26"},
		{"DOCFABRIC_DB_MAX_CONN_LIFETIME", "0s"},
		{"DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER", "-1s"},
		{"DOCFABRIC_DB_MAX_CONN_LIFETIME_JITTER", "soon"},
		{"DOCFABRIC_DB_MAX_CONN_IDLE_TIME", "0s"},
		{"DOCFABRIC_DB_HEALTH_CHECK_PERIOD", "0s"},
		{"DOCFABRIC_DB_HEALTH_CHECK_PERIOD", "-5s"},
		{"DOCFABRIC_DB_STATEMENT_TIMEOUT", "0s"},
		{"DOCFABRIC_DB_LOCK_TIMEOUT", "0s"},
		{"DOCFABRIC_DB_IDLE_IN_TX_TIMEOUT", "-1s"},
	} {
		bad := validEnv()
		bad[tc[0]] = tc[1]
		if _, err := LoadConfig(bad.getenv); err == nil || !strings.Contains(err.Error(), tc[0]) {
			t.Fatalf("expected error naming %s for value %q, got %v", tc[0], tc[1], err)
		}
	}
}
