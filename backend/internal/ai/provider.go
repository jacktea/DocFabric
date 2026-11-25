package ai

import "errors"

// Capability identifies a provider slot.
type Capability string

const (
	CapabilityChat      Capability = "chat"
	CapabilityEmbedding Capability = "embedding"
	CapabilityVision    Capability = "vision"
)

// ProviderSource records where a resolved endpoint originated.
type ProviderSource string

const (
	SourceOrganization ProviderSource = "organization"
	SourceEnvironment  ProviderSource = "environment"
	SourceUnconfigured ProviderSource = "unconfigured"
)

var (
	// ErrOrganizationDisabled indicates the Organization master AI switch is off.
	ErrOrganizationDisabled = errors.New("organization AI is disabled")
	// ErrProviderUnconfigured indicates neither organization settings nor env
	// fallback provide a usable endpoint for the requested capability.
	ErrProviderUnconfigured = errors.New("AI provider is not configured")
)

// SlotConfig holds the runtime parameters for one Organization AI capability.
type SlotConfig struct {
	ProviderType    string
	BaseURL         string
	Model           string
	APIKey          string
	Temperature     *float32
	MaxOutputTokens *int
	Dimensions      int
}

// Configured reports whether this slot has a base URL and model.
func (s SlotConfig) Configured() bool {
	return s.BaseURL != "" && s.Model != ""
}

// OrganizationConfig is the decrypted in-memory representation of
// organization_ai_settings used during provider resolution.
type OrganizationConfig struct {
	Enabled   bool
	Chat      *SlotConfig
	Embedding *SlotConfig
	Vision    *SlotConfig
}

// ResolvedEndpoint is the final effective OpenAI-Compatible endpoint selected
// for a capability.
type ResolvedEndpoint struct {
	Capability      Capability
	Source          ProviderSource
	BaseURL         string
	Model           string
	APIKey          string
	Temperature     *float32
	MaxOutputTokens *int
	Dimensions      int
}

// ResolveCapability resolves the effective endpoint for capability according to
// ADR-059 D1:
//  1. Organization AI master switch must be enabled unless ignoreDisabled is true
//     (used by admin connection probes before enabling the org switch).
//  2. If the organization configured that slot, use its baseUrl, model, and
//     decrypted org apiKey ONLY (platform env keys are NEVER attached to custom
//     organization URLs).
//  3. Otherwise fall back to deployment environment DOCFABRIC_AI_* if configured.
func ResolveCapability(org OrganizationConfig, env EnvConfig, cap Capability, ignoreDisabled bool) (ResolvedEndpoint, error) {
	if !ignoreDisabled && !org.Enabled {
		return ResolvedEndpoint{Capability: cap, Source: SourceUnconfigured}, ErrOrganizationDisabled
	}

	switch cap {
	case CapabilityChat:
		if org.Chat != nil && org.Chat.Configured() {
			return ResolvedEndpoint{
				Capability:      cap,
				Source:          SourceOrganization,
				BaseURL:         org.Chat.BaseURL,
				Model:           org.Chat.Model,
				APIKey:          org.Chat.APIKey,
				Temperature:     org.Chat.Temperature,
				MaxOutputTokens: org.Chat.MaxOutputTokens,
			}, nil
		}
		if env.Chat.Configured() {
			return ResolvedEndpoint{
				Capability:      cap,
				Source:          SourceEnvironment,
				BaseURL:         env.Chat.BaseURL,
				Model:           env.Chat.Model,
				APIKey:          env.Chat.APIKey,
				Temperature:     env.Chat.Temperature,
				MaxOutputTokens: env.Chat.MaxOutputTokens,
			}, nil
		}
	case CapabilityEmbedding:
		if org.Embedding != nil && org.Embedding.Configured() && org.Embedding.Dimensions > 0 {
			return ResolvedEndpoint{
				Capability: cap,
				Source:     SourceOrganization,
				BaseURL:    org.Embedding.BaseURL,
				Model:      org.Embedding.Model,
				APIKey:     org.Embedding.APIKey,
				Dimensions: org.Embedding.Dimensions,
			}, nil
		}
		if env.Embedding.Configured() {
			return ResolvedEndpoint{
				Capability: cap,
				Source:     SourceEnvironment,
				BaseURL:    env.Embedding.BaseURL,
				Model:      env.Embedding.Model,
				APIKey:     env.Embedding.APIKey,
				Dimensions: env.Embedding.Dimensions,
			}, nil
		}
	case CapabilityVision:
		if org.Vision != nil && org.Vision.Configured() {
			return ResolvedEndpoint{
				Capability: cap,
				Source:     SourceOrganization,
				BaseURL:    org.Vision.BaseURL,
				Model:      org.Vision.Model,
				APIKey:     org.Vision.APIKey,
			}, nil
		}
	}

	return ResolvedEndpoint{Capability: cap, Source: SourceUnconfigured}, ErrProviderUnconfigured
}
