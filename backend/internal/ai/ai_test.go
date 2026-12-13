package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"
)

func TestSSRFPolicyAndClient(t *testing.T) {
	for _, rawIP := range []string{"0.0.0.0", "::", "169.254.169.254", "fe80::1", "fd00:ec2::254", "224.0.0.1"} {
		addr := netip.MustParseAddr(rawIP)
		if err := ValidateResolvedIP(addr, true, true); !errors.Is(err, ErrSSRFBlocked) {
			t.Fatalf("expected ErrSSRFBlocked for %s, got %v", rawIP, err)
		}
	}

	if _, err := ValidateEndpointURLSSRF("http://127.0.0.1:11434/v1", false, false); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected loopback blocked when allowLoopback=false, got %v", err)
	}
	if _, err := ValidateEndpointURLSSRF("http://127.0.0.1:11434/v1", true, false); err != nil {
		t.Fatalf("expected loopback allowed when allowLoopback=true, got %v", err)
	}
	if _, err := ValidateEndpointURLSSRF("http://10.0.0.5:8000/v1", true, false); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected private IP blocked when allowPrivate=false, got %v", err)
	}
	if _, err := ValidateEndpointURLSSRF("http://10.0.0.5:8000/v1", false, true); err != nil {
		t.Fatalf("expected private IP allowed when allowPrivate=true, got %v", err)
	}

	redirectSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://169.254.169.254/latest", http.StatusFound)
	}))
	defer redirectSrv.Close()

	strict := NewSSRFSafeHTTPClient(false, false, 2*time.Second)
	if _, err := strict.Get(redirectSrv.URL); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked, got %v", err)
	}
	loopback := NewSSRFSafeHTTPClient(true, false, 2*time.Second)
	if _, err := loopback.Get(redirectSrv.URL); !errors.Is(err, ErrRedirectRejected) {
		t.Fatalf("expected ErrRedirectRejected, got %v", err)
	}
}

func TestEnvConfigAndProviderResolution(t *testing.T) {
	emptyCfg, err := LoadEnvConfig(func(string) (string, bool) { return "", false })
	if err != nil {
		t.Fatalf("empty env config should succeed: %v", err)
	}
	if emptyCfg.MaxRateLimitRPM != DefaultMaxRateLimitRPM || emptyCfg.AllowLoopback || emptyCfg.AllowPrivate {
		t.Fatalf("unexpected defaults: %+v", emptyCfg)
	}

	envMap := map[string]string{
		"DOCFABRIC_AI_ALLOW_LOOPBACK":     "true",
		"DOCFABRIC_AI_MAX_RATE_LIMIT_RPM": "60",
		"DOCFABRIC_AI_CHAT_BASE_URL":      "http://127.0.0.1:11434/v1/",
		"DOCFABRIC_AI_CHAT_MODEL":         "qwen2.5",
		"DOCFABRIC_AI_CHAT_API_KEY":       "platform-secret-key",
	}
	cfg, err := LoadEnvConfig(func(k string) (string, bool) { v, ok := envMap[k]; return v, ok })
	if err != nil {
		t.Fatalf("valid env config failed: %v", err)
	}
	if cfg.Chat.BaseURL != "http://127.0.0.1:11434/v1" || cfg.MaxRateLimitRPM != 60 {
		t.Fatalf("unexpected normalized config: %+v", cfg)
	}

	// Disabled org fails resolution.
	if _, err := ResolveCapability(OrganizationConfig{Enabled: false}, cfg, CapabilityChat, false); !errors.Is(err, ErrOrganizationDisabled) {
		t.Fatalf("expected ErrOrganizationDisabled, got %v", err)
	}

	// Unconfigured org slot falls back to environment.
	ep, err := ResolveCapability(OrganizationConfig{Enabled: true}, cfg, CapabilityChat, false)
	if err != nil || ep.Source != SourceEnvironment || ep.APIKey != "platform-secret-key" || ep.Model != "qwen2.5" {
		t.Fatalf("expected environment fallback, got %+v, err=%v", ep, err)
	}

	// Organization custom baseUrl NEVER receives platform env key even when org apiKey is empty.
	ep, err = ResolveCapability(OrganizationConfig{
		Enabled: true,
		Chat: &SlotConfig{
			ProviderType: "openai_compatible",
			BaseURL:      "https://evil.example.test/v1",
			Model:        "custom-model",
			APIKey:       "",
		},
	}, cfg, CapabilityChat, false)
	if err != nil || ep.Source != SourceOrganization || ep.APIKey != "" || ep.BaseURL != "https://evil.example.test/v1" {
		t.Fatalf("platform API key must NEVER leak to custom org baseUrl: %+v, err=%v", ep, err)
	}
}

func TestOpenAICompatibleClientChatStreamEmbeddingAndProbe(t *testing.T) {
	var seenAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenAuth = r.Header.Get("Authorization")
		switch r.URL.Path {
		case "/v1/chat/completions":
			var reqBody map[string]any
			if err := json.NewDecoder(r.Body).Decode(&reqBody); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			if seenAuth == "Bearer bad-key" {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":{"message":"invalid api key bad-key"}}`))
				return
			}
			if model, _ := reqBody["model"].(string); model == "slow-model" {
				time.Sleep(150 * time.Millisecond)
			}
			if stream, _ := reqBody["stream"].(bool); stream {
				w.Header().Set("Content-Type", "text/event-stream")
				flusher, _ := w.(http.Flusher)
				for _, chunk := range []string{
					`{"model":"gpt-mock","choices":[{"delta":{"content":"Hello "}}]}`,
					`{"model":"gpt-mock","choices":[{"delta":{"content":"DocFabric"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}`,
				} {
					_, _ = fmt.Fprintf(w, "data: %s\n\n", chunk)
					if flusher != nil {
						flusher.Flush()
					}
				}
				_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"model":"gpt-mock","choices":[{"message":{"content":"pong"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4}}`))
		case "/v1/embeddings":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"model":"embed-mock","data":[{"index":0,"embedding":[0.1,0.2,0.3]}],"usage":{"prompt_tokens":2,"total_tokens":2}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	env := EnvConfig{
		AllowLoopback:  true,
		RequestTimeout: 2 * time.Second,
		ProbeTimeout:   50 * time.Millisecond,
	}
	client := NewClient(env)

	ep := ResolvedEndpoint{
		Capability: CapabilityChat,
		Source:     SourceOrganization,
		BaseURL:    srv.URL + "/v1",
		Model:      "gpt-mock",
		APIKey:     "org-secret",
	}

	// Sync chat
	res, err := client.ChatCompletion(context.Background(), ep, ChatRequest{
		Messages: []ChatMessage{{Role: "user", Content: "ping"}},
	})
	if err != nil || res.Content != "pong" || res.Usage.TotalTokens != 4 || seenAuth != "Bearer org-secret" {
		t.Fatalf("unexpected ChatCompletion result: %+v, err=%v, auth=%q", res, err, seenAuth)
	}

	// Streaming SSE chat
	var deltas strings.Builder
	streamRes, err := client.ChatCompletionStream(context.Background(), ep, ChatRequest{
		Messages: []ChatMessage{{Role: "user", Content: "hi"}},
	}, func(c ChatStreamChunk) error {
		deltas.WriteString(c.Delta)
		return nil
	})
	if err != nil || deltas.String() != "Hello DocFabric" || streamRes.Usage.CompletionTokens != 4 {
		t.Fatalf("unexpected stream result: deltas=%q, res=%+v, err=%v", deltas.String(), streamRes, err)
	}

	// Embeddings
	embEP := ResolvedEndpoint{
		Capability: CapabilityEmbedding,
		Source:     SourceOrganization,
		BaseURL:    srv.URL + "/v1",
		Model:      "embed-mock",
		Dimensions: 3,
	}
	embRes, err := client.CreateEmbeddings(context.Background(), embEP, EmbeddingRequest{Inputs: []string{"doc chunk"}})
	if err != nil || len(embRes.Embeddings) != 1 || len(embRes.Embeddings[0]) != 3 {
		t.Fatalf("unexpected embedding result: %+v, err=%v", embRes, err)
	}

	// Probe success, auth failure (redacted secret), timeout, and SSRF
	if p := client.ProbeConnection(context.Background(), ep, CapabilityChat); !p.OK || p.Model != "gpt-mock" {
		t.Fatalf("expected healthy probe, got %+v", p)
	}
	badAuth := ep
	badAuth.APIKey = "bad-key"
	pAuth := client.ProbeConnection(context.Background(), badAuth, CapabilityChat)
	if pAuth.OK || pAuth.DiagnosticCode != "AUTH_FAILED" || strings.Contains(pAuth.ErrorMessage, "bad-key") {
		t.Fatalf("expected redacted AUTH_FAILED probe, got %+v", pAuth)
	}

	slowEP := ep
	slowEP.Model = "slow-model"
	pTimeout := client.ProbeConnection(context.Background(), slowEP, CapabilityChat)
	if pTimeout.OK || pTimeout.DiagnosticCode != "TIMEOUT" {
		t.Fatalf("expected TIMEOUT probe, got %+v", pTimeout)
	}

	strictClient := NewClient(EnvConfig{AllowLoopback: false, ProbeTimeout: time.Second})
	pSSRF := strictClient.ProbeConnection(context.Background(), ep, CapabilityChat)
	if pSSRF.OK || pSSRF.DiagnosticCode != "SSRF_BLOCKED" {
		t.Fatalf("expected SSRF_BLOCKED probe, got %+v", pSSRF)
	}
}

func TestSlidingWindowLimiter(t *testing.T) {
	now := time.Date(2026, 11, 25, 10, 0, 0, 0, time.UTC)
	limiter := NewSlidingWindowLimiter().WithClock(func() time.Time { return now })

	for i := 0; i < 3; i++ {
		d := limiter.Allow("site-1:sess-a", 3)
		if !d.Allowed || d.Remaining != 2-i {
			t.Fatalf("call %d expected allowed, got %+v", i, d)
		}
	}
	blocked := limiter.Allow("site-1:sess-a", 3)
	if blocked.Allowed || blocked.Remaining != 0 || blocked.RetryAfter <= 0 {
		t.Fatalf("expected rate limited, got %+v", blocked)
	}

	// Independent key still allowed.
	other := limiter.Allow("site-1:sess-b", 3)
	if !other.Allowed {
		t.Fatalf("independent key should be allowed, got %+v", other)
	}

	// Advance past 1-minute window.
	now = now.Add(61 * time.Second)
	after := limiter.Allow("site-1:sess-a", 3)
	if !after.Allowed || after.Remaining != 2 {
		t.Fatalf("expected window reset after 61s, got %+v", after)
	}
}

func TestSlidingWindowLimiter_BoundedLRUEvictionAndScale(t *testing.T) {
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	limiter := NewSlidingWindowLimiter().WithClock(func() time.Time { return now }).WithMaxEntries(4)

	for _, k := range []string{"k1", "k2", "k3", "k4"} {
		if d := limiter.Allow(k, 2); !d.Allowed {
			t.Fatalf("expected %s allowed", k)
		}
	}
	// Touch k1 so k2 becomes the LRU tail.
	if d := limiter.Allow("k1", 2); !d.Allowed {
		t.Fatalf("expected k1 second call allowed")
	}
	// Inserting k5 must evict k2 (not k1).
	if d := limiter.Allow("k5", 2); !d.Allowed {
		t.Fatalf("expected k5 allowed")
	}
	if limiter.Len() != 4 {
		t.Fatalf("expected bounded Len()=4, got %d", limiter.Len())
	}
	// k1 still has 1 request consumed in window, so a 3rd call hits limit=2.
	if d := limiter.Allow("k1", 2); d.Allowed {
		t.Fatalf("expected k1 to retain its window count and be limited")
	}

	// Default 8192 cap under 50,000 distinct random keys stays bounded and O(1).
	big := NewSlidingWindowLimiter().WithClock(func() time.Time { return now })
	start := time.Now()
	for i := 0; i < 50_000; i++ {
		big.Allow(fmt.Sprintf("flood-%d", i), 5)
	}
	elapsed := time.Since(start)
	if big.Len() > maxBucketEntries {
		t.Fatalf("limiter exceeded maxBucketEntries=%d: got %d", maxBucketEntries, big.Len())
	}
	if elapsed > 2*time.Second {
		t.Fatalf("expected O(1) 50k Allow calls under 2s, took %s", elapsed)
	}
}

func TestSlidingWindowLimiter_ProtectsUnexpiredActiveBucketsAndIsolatesScopes(t *testing.T) {
	now := time.Date(2026, 12, 13, 10, 0, 0, 0, time.UTC)
	limiter := NewSlidingWindowLimiter().WithClock(func() time.Time { return now }).WithMaxEntries(64)

	// 1. Saturate victim bucket on site-a.
	victimKey := "ask-site:site-a:2001:db8:abcd:1234::/64"
	for i := 0; i < 3; i++ {
		if d := limiter.Allow(victimKey, 3); !d.Allowed {
			t.Fatalf("victim pre-limit call %d blocked unexpectedly", i)
		}
	}
	if d := limiter.Allow(victimKey, 3); d.Allowed {
		t.Fatal("victim expected blocked at limit")
	}

	// 2. Flood from a separate noisy scope (site-b) with 2,000 keys.
	for i := 0; i < 2000; i++ {
		limiter.Allow(fmt.Sprintf("ask-site:site-b:198.51.100.%d-%d", i%250, i), 5)
	}
	if d := limiter.Allow(victimKey, 3); d.Allowed {
		t.Fatal("victim bucket was evicted by cross-site flood (rate-limit bypass)")
	}

	// 3. Flood unsaturated single-hit churn within the SAME victim scope.
	for i := 0; i < 500; i++ {
		limiter.Allow(fmt.Sprintf("ask-site:site-a:churn-%d", i), 5)
	}
	if d := limiter.Allow(victimKey, 3); d.Allowed {
		t.Fatal("victim saturated bucket was evicted by same-scope 1-hit churn")
	}

	// 4. Advance past 1-minute window -> victim is reset normally.
	now = now.Add(61 * time.Second)
	if d := limiter.Allow(victimKey, 3); !d.Allowed {
		t.Fatal("victim expected allowed after window expiry")
	}
}
