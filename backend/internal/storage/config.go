// Package storage is the S3-compatible object store boundary of the Knowledge
// Core (ADR-002/017). It stores immutable Asset version bytes under
// version-specific keys; PostgreSQL stays the only source of metadata. The
// client speaks the subset of the S3 REST API the Core needs (bucket head/
// create, object put/get/head/delete) with AWS Signature Version 4 and
// path-style addressing, so RustFS, MinIO and S3 itself are interchangeable
// without a vendor SDK. Credentials come from the environment only.
package storage

import (
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Defaults for optional settings. Endpoint, bucket and credentials have no
// default on purpose: a server must name its object store explicitly and
// never silently talk to a public cloud endpoint.
const (
	DefaultRegion  = "us-east-1"
	DefaultTimeout = 30 * time.Second
	// DefaultTransferTimeout bounds one bulk object transfer part/non-multipart
	// call while still allowing large artifacts to finish on a slow link.
	DefaultTransferTimeout = 10 * time.Minute
	// DefaultMultipartThreshold switches PutStream to S3 multipart upload above
	// 64 MiB so multi-GiB objects stay streamable without S3 single-PUT limits.
	DefaultMultipartThreshold int64 = 64 << 20
	// DefaultMultipartPartSize is the fixed part size (16 MiB, >= 5 MiB S3 floor)
	// buffered per part during multipart upload.
	DefaultMultipartPartSize int64 = 16 << 20
	// The metadata and transfer clients share one connection pool. A per-host
	// idle pool large enough for parallel artifact requests avoids reconnecting
	// for every segment-sized request.
	DefaultMaxIdleConns        = 100
	DefaultMaxIdleConnsPerHost = 16
	DefaultIdleConnTimeout     = 90 * time.Second
	DefaultTLSHandshakeTimeout = 10 * time.Second
)

var bucketPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)

// One or more relative segments, each starting with a word character and
// ending with the separator; no leading slash, empty or dot-led segment.
var prefixPattern = regexp.MustCompile(`^([A-Za-z0-9_-][A-Za-z0-9_.-]*/)+$`)

// Config is the validated object storage configuration. SecretAccessKey is
// needed in memory for request signing; nothing in this package logs it and
// callers must log only Endpoint, Region, Bucket and Prefix.
type Config struct {
	// Endpoint is the scheme://host[:port] service root; requests use
	// path-style addressing beneath it.
	Endpoint        string
	Region          string
	Bucket          string
	Prefix          string
	AccessKeyID     string
	SecretAccessKey string
	Timeout         time.Duration
	// TransferTimeout bounds whole-object Get/Put/GetStream/PutStream calls.
	// Zero selects DefaultTransferTimeout.
	TransferTimeout time.Duration
	// MaxIdleConnsPerHost overrides the per-host connection pool size; zero
	// selects DefaultMaxIdleConnsPerHost.
	MaxIdleConnsPerHost int
}

// LoadConfig reads the standard AWS SDK variable names for the endpoint,
// region and credentials (so any S3 tool pointed at the same store reads the
// same values) plus the DocFabric bucket/prefix. Every failure names the
// variable so a bad deployment is diagnosable from the exit log alone.
func LoadConfig(getenv func(string) (string, bool)) (Config, error) {
	var cfg Config
	value := func(name string) string {
		raw, ok := getenv(name)
		if !ok {
			return ""
		}
		return strings.TrimSpace(raw)
	}
	var missing []string
	endpoint := value("AWS_ENDPOINT_URL_S3")
	if endpoint == "" {
		endpoint = value("AWS_ENDPOINT_URL")
	}
	if endpoint == "" {
		missing = append(missing, "AWS_ENDPOINT_URL_S3 (or AWS_ENDPOINT_URL)")
	}
	for _, name := range []string{"AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "DOCFABRIC_S3_BUCKET"} {
		if value(name) == "" {
			missing = append(missing, name)
		}
	}
	if len(missing) > 0 {
		return cfg, fmt.Errorf("required object storage variable(s) unset or empty: %s", strings.Join(missing, ", "))
	}
	parsed, err := url.Parse(endpoint)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" ||
		(parsed.Path != "" && parsed.Path != "/") || parsed.RawQuery != "" || parsed.Fragment != "" || parsed.User != nil {
		return cfg, fmt.Errorf("AWS_ENDPOINT_URL_S3 %q is not a plain http(s) scheme://host[:port] service root", endpoint)
	}
	cfg.Endpoint = parsed.Scheme + "://" + parsed.Host
	cfg.Region = DefaultRegion
	if region := value("AWS_REGION"); region != "" {
		cfg.Region = region
	}
	cfg.Bucket = value("DOCFABRIC_S3_BUCKET")
	if !bucketPattern.MatchString(cfg.Bucket) || strings.Contains(cfg.Bucket, "..") {
		return cfg, fmt.Errorf("DOCFABRIC_S3_BUCKET %q is not a valid bucket name", cfg.Bucket)
	}
	cfg.Prefix = value("DOCFABRIC_S3_PREFIX")
	if cfg.Prefix != "" && !prefixPattern.MatchString(cfg.Prefix) {
		return cfg, fmt.Errorf("DOCFABRIC_S3_PREFIX %q must be empty or a relative key prefix ending with /", cfg.Prefix)
	}
	cfg.AccessKeyID = value("AWS_ACCESS_KEY_ID")
	cfg.SecretAccessKey = value("AWS_SECRET_ACCESS_KEY")
	cfg.Timeout = DefaultTimeout
	if raw := value("DOCFABRIC_S3_TIMEOUT"); raw != "" {
		duration, err := time.ParseDuration(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_S3_TIMEOUT %q is not a duration: %w", raw, err)
		}
		if duration <= 0 {
			return cfg, fmt.Errorf("DOCFABRIC_S3_TIMEOUT %s must be positive", duration)
		}
		cfg.Timeout = duration
	}
	cfg.TransferTimeout = DefaultTransferTimeout
	if raw := value("DOCFABRIC_S3_TRANSFER_TIMEOUT"); raw != "" {
		duration, err := time.ParseDuration(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_S3_TRANSFER_TIMEOUT %q is not a duration: %w", raw, err)
		}
		if duration <= 0 {
			return cfg, fmt.Errorf("DOCFABRIC_S3_TRANSFER_TIMEOUT %s must be positive", duration)
		}
		cfg.TransferTimeout = duration
	}
	if raw := value("DOCFABRIC_S3_MAX_IDLE_PER_HOST"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 1024 {
			return cfg, fmt.Errorf("DOCFABRIC_S3_MAX_IDLE_PER_HOST %q must be an integer in [1,1024]", raw)
		}
		cfg.MaxIdleConnsPerHost = n
	}
	return cfg, nil
}
