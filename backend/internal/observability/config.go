// Package observability implements the shared Prometheus metrics plumbing for
// the DocFabric server, worker and renderer runtimes: environment parsing,
// the isolated /metrics HTTP listener with optional constant-time Bearer auth,
// short-lived DB snapshot caching and PostgreSQL SQLSTATE normalization.
package observability

import (
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"
)

const (
	EnvMetricsAddr       = "DOCFABRIC_METRICS_ADDR"
	EnvMetricsToken      = "DOCFABRIC_METRICS_TOKEN"
	EnvMetricsDBCacheTTL = "DOCFABRIC_METRICS_DB_CACHE_TTL"

	DefaultMetricsDBCacheTTL = 15 * time.Second
	MinMetricsDBCacheTTL     = 5 * time.Second
	MaxMetricsDBCacheTTL     = 5 * time.Minute
)

// Config is the validated isolated metrics listener configuration. An empty
// Addr disables the listener completely (the default).
type Config struct {
	Addr       string
	Token      string
	DBCacheTTL time.Duration
}

// Enabled reports whether the independent metrics listener should be started.
func (c Config) Enabled() bool {
	return strings.TrimSpace(c.Addr) != ""
}

// LoadConfig parses DOCFABRIC_METRICS_ADDR, DOCFABRIC_METRICS_TOKEN and
// DOCFABRIC_METRICS_DB_CACHE_TTL. Blank optional values fall back to defaults.
func LoadConfig(getenv func(string) (string, bool)) (Config, error) {
	cfg := Config{DBCacheTTL: DefaultMetricsDBCacheTTL}
	rawAddr, ok := getenv(EnvMetricsAddr)
	if ok && strings.TrimSpace(rawAddr) != "" {
		addr := strings.TrimSpace(rawAddr)
		if err := validateListenAddr(addr); err != nil {
			return cfg, fmt.Errorf("%s %q is invalid: %w", EnvMetricsAddr, rawAddr, err)
		}
		cfg.Addr = addr
	}
	rawToken, ok := getenv(EnvMetricsToken)
	if ok && strings.TrimSpace(rawToken) != "" {
		token := strings.TrimSpace(rawToken)
		for _, r := range token {
			if r <= 0x20 || r == 0x7f {
				return cfg, fmt.Errorf("%s must not contain whitespace or control characters", EnvMetricsToken)
			}
		}
		cfg.Token = token
	}
	rawTTL, ok := getenv(EnvMetricsDBCacheTTL)
	if ok && strings.TrimSpace(rawTTL) != "" {
		ttl, err := time.ParseDuration(strings.TrimSpace(rawTTL))
		if err != nil {
			return cfg, fmt.Errorf("%s %q is not a duration: %w", EnvMetricsDBCacheTTL, rawTTL, err)
		}
		if ttl < MinMetricsDBCacheTTL || ttl > MaxMetricsDBCacheTTL {
			return cfg, fmt.Errorf("%s %s must be between %s and %s", EnvMetricsDBCacheTTL, ttl, MinMetricsDBCacheTTL, MaxMetricsDBCacheTTL)
		}
		cfg.DBCacheTTL = ttl
	}
	return cfg, nil
}

func validateListenAddr(addr string) error {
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
