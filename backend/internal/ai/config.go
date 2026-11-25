package ai

import (
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	// DefaultMaxRateLimitRPM is the platform ceiling for Site public Q&A rate limiting.
	DefaultMaxRateLimitRPM = 120
	// DefaultRequestTimeout bounds outbound LLM/Embedding requests.
	DefaultRequestTimeout = 60 * time.Second
	// DefaultProbeTimeout bounds test-connection probes.
	DefaultProbeTimeout = 10 * time.Second
)

// FallbackChatConfig holds deployment-level OpenAI-Compatible chat fallback settings.
type FallbackChatConfig struct {
	BaseURL         string
	APIKey          string
	Model           string
	Temperature     *float32
	MaxOutputTokens *int
}

// Configured reports whether both base URL and model are configured.
func (c FallbackChatConfig) Configured() bool {
	return c.BaseURL != "" && c.Model != ""
}

// FallbackEmbeddingConfig holds deployment-level OpenAI-Compatible embedding fallback settings.
type FallbackEmbeddingConfig struct {
	BaseURL    string
	APIKey     string
	Model      string
	Dimensions int
}

// Configured reports whether base URL, model, and positive dimensions are configured.
func (c FallbackEmbeddingConfig) Configured() bool {
	return c.BaseURL != "" && c.Model != "" && c.Dimensions > 0
}

// EnvConfig holds deployment-level AI runtime policy and fallback provider credentials.
// Fallback API keys stay strictly server-side and are never attached to custom
// organization base URLs.
type EnvConfig struct {
	AllowPrivate    bool
	AllowLoopback   bool
	MaxRateLimitRPM int
	RequestTimeout  time.Duration
	ProbeTimeout    time.Duration
	Chat            FallbackChatConfig
	Embedding       FallbackEmbeddingConfig
}

// DefaultEnvConfig returns secure defaults (SSRF private/loopback blocked, no fallbacks).
func DefaultEnvConfig() EnvConfig {
	return EnvConfig{
		MaxRateLimitRPM: DefaultMaxRateLimitRPM,
		RequestTimeout:  DefaultRequestTimeout,
		ProbeTimeout:    DefaultProbeTimeout,
	}
}

// LoadEnvConfig parses and validates DOCFABRIC_AI_* deployment environment variables.
func LoadEnvConfig(getenv func(string) (string, bool)) (EnvConfig, error) {
	cfg := DefaultEnvConfig()

	if raw, ok := optionalEnv(getenv, "DOCFABRIC_AI_ALLOW_PRIVATE"); ok {
		v, err := strconv.ParseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_AI_ALLOW_PRIVATE must be a boolean: %w", err)
		}
		cfg.AllowPrivate = v
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_AI_ALLOW_LOOPBACK"); ok {
		v, err := strconv.ParseBool(raw)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_AI_ALLOW_LOOPBACK must be a boolean: %w", err)
		}
		cfg.AllowLoopback = v
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_AI_MAX_RATE_LIMIT_RPM"); ok {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 1 || v > DefaultMaxRateLimitRPM {
			return cfg, fmt.Errorf("DOCFABRIC_AI_MAX_RATE_LIMIT_RPM must be an integer between 1 and %d", DefaultMaxRateLimitRPM)
		}
		cfg.MaxRateLimitRPM = v
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_AI_REQUEST_TIMEOUT"); ok {
		d, err := time.ParseDuration(raw)
		if err != nil || d <= 0 {
			return cfg, fmt.Errorf("DOCFABRIC_AI_REQUEST_TIMEOUT %q must be a positive duration", raw)
		}
		cfg.RequestTimeout = d
	}
	if raw, ok := optionalEnv(getenv, "DOCFABRIC_AI_PROBE_TIMEOUT"); ok {
		d, err := time.ParseDuration(raw)
		if err != nil || d <= 0 {
			return cfg, fmt.Errorf("DOCFABRIC_AI_PROBE_TIMEOUT %q must be a positive duration", raw)
		}
		cfg.ProbeTimeout = d
	}

	if rawURL, ok := optionalEnv(getenv, "DOCFABRIC_AI_CHAT_BASE_URL"); ok {
		normalized, _, err := NormalizeEndpointURL(rawURL)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_AI_CHAT_BASE_URL %q is invalid: %w", rawURL, err)
		}
		if _, err := ValidateEndpointURLSSRF(normalized, cfg.AllowLoopback, cfg.AllowPrivate); err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_AI_CHAT_BASE_URL %q rejected by SSRF policy: %w", rawURL, err)
		}
		cfg.Chat.BaseURL = normalized
	}
	if rawModel, ok := optionalEnv(getenv, "DOCFABRIC_AI_CHAT_MODEL"); ok {
		if utf8.RuneCountInString(rawModel) > 200 {
			return cfg, fmt.Errorf("DOCFABRIC_AI_CHAT_MODEL exceeds 200 characters")
		}
		cfg.Chat.Model = rawModel
	}
	if rawKey, ok := optionalEnv(getenv, "DOCFABRIC_AI_CHAT_API_KEY"); ok {
		cfg.Chat.APIKey = rawKey
	}
	if rawTemp, ok := optionalEnv(getenv, "DOCFABRIC_AI_CHAT_TEMPERATURE"); ok {
		f, err := strconv.ParseFloat(rawTemp, 32)
		if err != nil || f < 0 || f > 2 {
			return cfg, fmt.Errorf("DOCFABRIC_AI_CHAT_TEMPERATURE %q must be between 0 and 2", rawTemp)
		}
		val := float32(f)
		cfg.Chat.Temperature = &val
	}
	if rawMaxTokens, ok := optionalEnv(getenv, "DOCFABRIC_AI_CHAT_MAX_OUTPUT_TOKENS"); ok {
		n, err := strconv.Atoi(rawMaxTokens)
		if err != nil || n < 1 || n > 128000 {
			return cfg, fmt.Errorf("DOCFABRIC_AI_CHAT_MAX_OUTPUT_TOKENS %q must be between 1 and 128000", rawMaxTokens)
		}
		cfg.Chat.MaxOutputTokens = &n
	}
	if (cfg.Chat.BaseURL != "") != (cfg.Chat.Model != "") {
		return cfg, fmt.Errorf("DOCFABRIC_AI_CHAT_BASE_URL and DOCFABRIC_AI_CHAT_MODEL must be set together")
	}

	if rawURL, ok := optionalEnv(getenv, "DOCFABRIC_AI_EMBEDDING_BASE_URL"); ok {
		normalized, _, err := NormalizeEndpointURL(rawURL)
		if err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_AI_EMBEDDING_BASE_URL %q is invalid: %w", rawURL, err)
		}
		if _, err := ValidateEndpointURLSSRF(normalized, cfg.AllowLoopback, cfg.AllowPrivate); err != nil {
			return cfg, fmt.Errorf("DOCFABRIC_AI_EMBEDDING_BASE_URL %q rejected by SSRF policy: %w", rawURL, err)
		}
		cfg.Embedding.BaseURL = normalized
	}
	if rawModel, ok := optionalEnv(getenv, "DOCFABRIC_AI_EMBEDDING_MODEL"); ok {
		if utf8.RuneCountInString(rawModel) > 200 {
			return cfg, fmt.Errorf("DOCFABRIC_AI_EMBEDDING_MODEL exceeds 200 characters")
		}
		cfg.Embedding.Model = rawModel
	}
	if rawKey, ok := optionalEnv(getenv, "DOCFABRIC_AI_EMBEDDING_API_KEY"); ok {
		cfg.Embedding.APIKey = rawKey
	}
	if rawDims, ok := optionalEnv(getenv, "DOCFABRIC_AI_EMBEDDING_DIMENSIONS"); ok {
		n, err := strconv.Atoi(rawDims)
		if err != nil || n < 1 || n > 32768 {
			return cfg, fmt.Errorf("DOCFABRIC_AI_EMBEDDING_DIMENSIONS %q must be between 1 and 32768", rawDims)
		}
		cfg.Embedding.Dimensions = n
	}
	if (cfg.Embedding.BaseURL != "" || cfg.Embedding.Model != "" || cfg.Embedding.Dimensions > 0) && !cfg.Embedding.Configured() {
		return cfg, fmt.Errorf("DOCFABRIC_AI_EMBEDDING_BASE_URL, DOCFABRIC_AI_EMBEDDING_MODEL, and DOCFABRIC_AI_EMBEDDING_DIMENSIONS must be set together")
	}

	return cfg, nil
}

func optionalEnv(getenv func(string) (string, bool), name string) (string, bool) {
	if getenv == nil {
		return "", false
	}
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
