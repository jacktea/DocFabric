package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

func TestAiFoundationIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	config, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["application_name"] = "p9-t002-ai-foundation"
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}

	exec(`INSERT INTO organizations(id, name) VALUES ('ai-org-a', 'AI Org A'), ('ai-org-b', 'AI Org B')`)
	exec(`INSERT INTO users(id, display_name) VALUES
		('ai-org-admin', 'Org Admin'),
		('ai-org-member', 'Org Member'),
		('ai-proj-admin', 'Project Admin'),
		('ai-site-owner', 'Site Owner'),
		('ai-editor', 'Editor'),
		('ai-viewer', 'Viewer'),
		('ai-outsider', 'Outsider')`)
	exec(`INSERT INTO organization_memberships VALUES
		('ai-org-a', 'ai-org-admin', 'administrator'),
		('ai-org-a', 'ai-org-member', 'viewer'),
		('ai-org-a', 'ai-proj-admin', 'viewer'),
		('ai-org-a', 'ai-site-owner', 'viewer'),
		('ai-org-a', 'ai-editor', 'viewer'),
		('ai-org-a', 'ai-viewer', 'viewer'),
		('ai-org-b', 'ai-outsider', 'administrator')`)
	exec(`INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES
		('ai-proj-a', 'ai-org-a', 'AI Project A', 'en', 'proj-v1'),
		('ai-proj-arch', 'ai-org-a', 'AI Archived Project', 'en', 'proj-arch-v1')`)
	exec(`UPDATE projects SET lifecycle = 'archived' WHERE id = 'ai-proj-arch'`)
	exec(`INSERT INTO project_memberships VALUES
		('ai-proj-a', 'ai-proj-admin', 'administrator'),
		('ai-proj-a', 'ai-site-owner', 'editor'),
		('ai-proj-a', 'ai-editor', 'editor'),
		('ai-proj-a', 'ai-viewer', 'viewer'),
		('ai-proj-arch', 'ai-proj-admin', 'administrator')`)
	exec(`INSERT INTO sites(id, project_id, owner_user_id, draft, metadata_version, slug) VALUES
		('ai-site-a', 'ai-proj-a', 'ai-site-owner', '{"name":"AI Site","description":"","defaultLocale":"en","accessMode":"public","fallbackMode":"warn_and_hide","themePreset":"help-center","basePath":"/"}', 'site-v1', 'ai-site-a'),
		('ai-site-arch', 'ai-proj-arch', 'ai-proj-admin', '{"name":"AI Arch Site","description":"","defaultLocale":"en","accessMode":"public","fallbackMode":"warn_and_hide","themePreset":"help-center","basePath":"/"}', 'site-arch-v1', 'ai-site-arch')`)

	tokenHash := func(token string) string {
		sum := sha256.Sum256([]byte(token))
		return hex.EncodeToString(sum[:])
	}
	tokens := map[string]string{
		"ai-org-admin":  "Bearer ai-token-org-admin-" + strings.Repeat("a", 40),
		"ai-org-member": "Bearer ai-token-org-member-" + strings.Repeat("b", 40),
		"ai-proj-admin": "Bearer ai-token-proj-admin-" + strings.Repeat("c", 40),
		"ai-site-owner": "Bearer ai-token-site-owner-" + strings.Repeat("d", 40),
		"ai-editor":     "Bearer ai-token-editor-" + strings.Repeat("e", 40),
		"ai-viewer":     "Bearer ai-token-viewer-" + strings.Repeat("f", 40),
		"ai-outsider":   "Bearer ai-token-outsider-" + strings.Repeat("g", 40),
	}
	for userID, hdr := range tokens {
		raw := strings.TrimPrefix(hdr, "Bearer ")
		exec(`INSERT INTO identity_credentials(user_id, token_hash, expires_at) VALUES ($1, $2, clock_timestamp() + interval '1 day')`,
			userID, tokenHash(raw))
	}

	var seenCustomAuth []string
	var seenEnvAuth []string
	mockOrgAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenCustomAuth = append(seenCustomAuth, r.Header.Get("Authorization"))
		switch r.URL.Path {
		case "/v1/chat/completions":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			model, _ := body["model"].(string)
			if r.Header.Get("Authorization") == "Bearer bad-secret-key" {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":{"message":"invalid token bad-secret-key"}}`))
				return
			}
			if model == "slow-model" {
				time.Sleep(150 * time.Millisecond)
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"model":"` + model + `","choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}`))
		case "/v1/embeddings":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"model":"embed-1024","data":[{"index":0,"embedding":[0.1,0.2,0.3,0.4]}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockOrgAI.Close()

	mockEnvAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenEnvAuth = append(seenEnvAuth, r.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"model":"env-chat-model","choices":[{"message":{"content":"env-ok"},"finish_reason":"stop"}]}`))
	}))
	defer mockEnvAI.Close()

	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(i + 1)
	}
	aiCfg := ai.EnvConfig{
		AllowLoopback:   true,
		AllowPrivate:    false,
		MaxRateLimitRPM: 60,
		RequestTimeout:  2 * time.Second,
		ProbeTimeout:    60 * time.Millisecond,
		Chat: ai.FallbackChatConfig{
			BaseURL: mockEnvAI.URL + "/v1",
			APIKey:  "platform-fallback-secret-do-not-leak",
			Model:   "env-chat-model",
		},
	}

	api := core.New(pool).
		WithIdentity(core.IdentityConfig{SecretKey: secretKey, SessionTTL: time.Hour}).
		WithAI(aiCfg)
	web := httptest.NewServer(NewRouter(pool, api))
	defer web.Close()

	client := &http.Client{Timeout: 10 * time.Second}
	call := func(operation, method, path, user, ifMatch string, body any) (int, http.Header, []byte) {
		t.Helper()
		var rBody io.Reader
		if body != nil {
			raw, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			rBody = bytes.NewReader(raw)
		}
		req, err := http.NewRequest(method, web.URL+"/api/v1"+path, rBody)
		if err != nil {
			t.Fatal(err)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if user != "" {
			req.Header.Set("Authorization", tokens[user])
		}
		if ifMatch != "" {
			req.Header.Set("If-Match", ifMatch)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		out, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		if operation != "" && resp.StatusCode != 500 {
			var decoded any
			if json.Unmarshal(out, &decoded) == nil {
				headers := map[string]string{
					"content-type":  resp.Header.Get("Content-Type"),
					"cache-control": resp.Header.Get("Cache-Control"),
				}
				if etag := resp.Header.Get("ETag"); etag != "" {
					headers["etag"] = etag
				}
				if www := resp.Header.Get("WWW-Authenticate"); www != "" {
					headers["www-authenticate"] = www
				}
				capture, _ := json.Marshal(map[string]any{
					"operationId": operation,
					"status":      resp.StatusCode,
					"input":       map[string]any{"headers": headers, "body": decoded},
				})
				t.Logf("LIVE_CONTRACT %s", capture)
			}
		}
		return resp.StatusCode, resp.Header, out
	}

	// 1. Organization AI Settings: read permissions, ETag, secret encryption, write-only apiKey.
	st, hdr, raw := call("getOrganizationAiSettings", "GET", "/organizations/ai-org-a/ai/settings", "ai-outsider", "", nil)
	if st != 404 {
		t.Fatalf("outsider GET org ai settings = %d, want 404", st)
	}
	st, hdr, raw = call("getOrganizationAiSettings", "GET", "/organizations/ai-org-a/ai/settings", "ai-org-member", "", nil)
	if st != 200 || hdr.Get("Cache-Control") != "no-store" || hdr.Get("ETag") == "" {
		t.Fatalf("member GET org ai settings = %d hdr=%v", st, hdr)
	}
	etagOrg1 := hdr.Get("ETag")
	var orgSettings map[string]any
	if err := json.Unmarshal(raw, &orgSettings); err != nil {
		t.Fatal(err)
	}
	if orgSettings["enabled"] != false || orgSettings["envChatConfigured"] != true || orgSettings["envEmbeddingConfigured"] != false {
		t.Fatalf("unexpected default org ai settings: %v", orgSettings)
	}

	// Member cannot replace org AI settings (403).
	st, _, _ = call("replaceOrganizationAiSettings", "PUT", "/organizations/ai-org-a/ai/settings", "ai-org-member", etagOrg1, map[string]any{"enabled": true})
	if st != 403 {
		t.Fatalf("member PUT org ai settings = %d, want 403", st)
	}
	// Missing If-Match -> 428; stale If-Match -> 412.
	st, _, _ = call("replaceOrganizationAiSettings", "PUT", "/organizations/ai-org-a/ai/settings", "ai-org-admin", "", map[string]any{"enabled": true})
	if st != 428 {
		t.Fatalf("missing If-Match PUT org ai settings = %d, want 428", st)
	}
	st, _, _ = call("replaceOrganizationAiSettings", "PUT", "/organizations/ai-org-a/ai/settings", "ai-org-admin", `"stale-tag"`, map[string]any{"enabled": true})
	if st != 412 {
		t.Fatalf("stale If-Match PUT org ai settings = %d, want 412", st)
	}
	// SSRF metadata & private IP blocked at write time (422).
	st, _, _ = call("replaceOrganizationAiSettings", "PUT", "/organizations/ai-org-a/ai/settings", "ai-org-admin", etagOrg1, map[string]any{
		"enabled": true,
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      "http://169.254.169.254/v1",
			"model":        "gpt-4o-mini",
		},
	})
	if st != 422 {
		t.Fatalf("SSRF IMDS PUT org ai settings = %d, want 422", st)
	}
	st, _, _ = call("replaceOrganizationAiSettings", "PUT", "/organizations/ai-org-a/ai/settings", "ai-org-admin", etagOrg1, map[string]any{
		"enabled": true,
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      "http://10.1.2.3:8000/v1",
			"model":        "gpt-4o-mini",
		},
	})
	if st != 422 {
		t.Fatalf("SSRF private IP PUT org ai settings = %d, want 422", st)
	}

	// Valid save with write-only apiKey: never echoed in response or stored plaintext in DB.
	const chatSecret = "sk-org-chat-secret-999999"
	st, hdr, raw = call("replaceOrganizationAiSettings", "PUT", "/organizations/ai-org-a/ai/settings", "ai-org-admin", etagOrg1, map[string]any{
		"enabled": true,
		"chat": map[string]any{
			"providerType":    "openai_compatible",
			"baseUrl":         mockOrgAI.URL + "/v1",
			"model":           "gpt-4o-mini",
			"apiKey":          chatSecret,
			"temperature":     0.3,
			"maxOutputTokens": 1024,
		},
		"embedding": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockOrgAI.URL + "/v1",
			"model":        "embed-1024",
			"dimensions":   4,
		},
	})
	if st != 200 {
		t.Fatalf("valid PUT org ai settings = %d body=%s", st, string(raw))
	}
	etagOrg2 := hdr.Get("ETag")
	if strings.Contains(string(raw), chatSecret) || strings.Contains(string(raw), `"apiKey"`) {
		t.Fatalf("response leaked plaintext apiKey: %s", string(raw))
	}
	var savedEnc []byte
	if err := pool.QueryRow(ctx, `SELECT chat_api_key_encrypted FROM organization_ai_settings WHERE organization_id = 'ai-org-a'`).Scan(&savedEnc); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(string(savedEnc), "v1.") || strings.Contains(string(savedEnc), chatSecret) {
		t.Fatalf("database secret must be sealed v1 envelope, got %q", string(savedEnc))
	}

	// Omitted apiKey preserves stored secret; explicit null clears it.
	st, hdr, raw = call("replaceOrganizationAiSettings", "PUT", "/organizations/ai-org-a/ai/settings", "ai-org-admin", etagOrg2, map[string]any{
		"enabled": true,
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockOrgAI.URL + "/v1",
			"model":        "gpt-4o-mini",
		},
	})
	if st != 200 {
		t.Fatalf("preserve key PUT = %d body=%s", st, string(raw))
	}
	etagOrg3 := hdr.Get("ETag")
	if !strings.Contains(string(raw), `"hasApiKey":true`) {
		t.Fatalf("expected hasApiKey:true when apiKey omitted: %s", string(raw))
	}

	// 2. Test Connection: success, auth failure (redacted), timeout, SSRF, env fallback, and zero platform key leak.
	st, _, raw = call("testOrganizationAiConnection", "POST", "/organizations/ai-org-a/ai/test-connection", "ai-org-member", "", map[string]any{"capability": "chat"})
	if st != 403 {
		t.Fatalf("member test-connection = %d, want 403", st)
	}
	st, _, raw = call("testOrganizationAiConnection", "POST", "/organizations/ai-org-a/ai/test-connection", "ai-org-admin", "", map[string]any{"capability": "chat"})
	if st != 200 || !strings.Contains(string(raw), `"ok":true`) || !strings.Contains(string(raw), `"source":"organization"`) {
		t.Fatalf("saved chat test-connection = %d body=%s", st, string(raw))
	}
	st, _, raw = call("testOrganizationAiConnection", "POST", "/organizations/ai-org-a/ai/test-connection", "ai-org-admin", "", map[string]any{
		"capability": "embedding",
		"embedding": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockOrgAI.URL + "/v1",
			"model":        "embed-1024",
			"dimensions":   4,
		},
	})
	if st != 200 || !strings.Contains(string(raw), `"ok":true`) {
		t.Fatalf("embedding candidate test-connection = %d body=%s", st, string(raw))
	}
	st, _, raw = call("testOrganizationAiConnection", "POST", "/organizations/ai-org-a/ai/test-connection", "ai-org-admin", "", map[string]any{
		"capability": "chat",
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockOrgAI.URL + "/v1",
			"model":        "gpt-4o-mini",
			"apiKey":       "bad-secret-key",
		},
	})
	if st != 200 || !strings.Contains(string(raw), `"diagnosticCode":"AUTH_FAILED"`) || strings.Contains(string(raw), "bad-secret-key") {
		t.Fatalf("auth-failed probe = %d body=%s", st, string(raw))
	}
	st, _, raw = call("testOrganizationAiConnection", "POST", "/organizations/ai-org-a/ai/test-connection", "ai-org-admin", "", map[string]any{
		"capability": "chat",
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockOrgAI.URL + "/v1",
			"model":        "slow-model",
		},
	})
	if st != 200 || !strings.Contains(string(raw), `"diagnosticCode":"TIMEOUT"`) {
		t.Fatalf("timeout probe = %d body=%s", st, string(raw))
	}
	st, _, raw = call("testOrganizationAiConnection", "POST", "/organizations/ai-org-a/ai/test-connection", "ai-org-admin", "", map[string]any{
		"capability": "chat",
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      "http://169.254.169.254/v1",
			"model":        "gpt-4o-mini",
		},
	})
	if st != 200 || !strings.Contains(string(raw), `"diagnosticCode":"SSRF_BLOCKED"`) {
		t.Fatalf("SSRF probe = %d body=%s", st, string(raw))
	}

	// Clear chat key, then save chat WITHOUT apiKey and verify platform env key is NEVER sent to mockOrgAI.
	seenCustomAuth = nil
	st, hdr, raw = call("replaceOrganizationAiSettings", "PUT", "/organizations/ai-org-a/ai/settings", "ai-org-admin", etagOrg3, map[string]any{
		"enabled": true,
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockOrgAI.URL + "/v1",
			"model":        "gpt-4o-mini",
			"apiKey":       nil,
		},
	})
	if st != 200 || !strings.Contains(string(raw), `"hasApiKey":false`) {
		t.Fatalf("clear key PUT = %d body=%s", st, string(raw))
	}
	etagOrg4 := hdr.Get("ETag")
	st, _, raw = call("testOrganizationAiConnection", "POST", "/organizations/ai-org-a/ai/test-connection", "ai-org-admin", "", map[string]any{"capability": "chat"})
	if st != 200 || !strings.Contains(string(raw), `"source":"organization"`) {
		t.Fatalf("custom org without key test-connection = %d body=%s", st, string(raw))
	}
	for _, authHdr := range seenCustomAuth {
		if strings.Contains(authHdr, "platform-fallback-secret-do-not-leak") {
			t.Fatalf("CRITICAL: platform fallback API key leaked to custom org baseUrl: %q", authHdr)
		}
	}

	// Clear chat slot completely -> test-connection falls back to environment endpoint and uses env key.
	st, _, _ = call("replaceOrganizationAiSettings", "PUT", "/organizations/ai-org-a/ai/settings", "ai-org-admin", etagOrg4, map[string]any{
		"enabled": true,
		"chat":    nil,
	})
	if st != 200 {
		t.Fatalf("clear chat slot PUT = %d", st)
	}
	seenEnvAuth = nil
	st, _, raw = call("testOrganizationAiConnection", "POST", "/organizations/ai-org-a/ai/test-connection", "ai-org-admin", "", map[string]any{"capability": "chat"})
	if st != 200 || !strings.Contains(string(raw), `"ok":true`) || !strings.Contains(string(raw), `"source":"environment"`) {
		t.Fatalf("env fallback test-connection = %d body=%s", st, string(raw))
	}
	if len(seenEnvAuth) == 0 || seenEnvAuth[0] != "Bearer platform-fallback-secret-do-not-leak" {
		t.Fatalf("expected env fallback endpoint to receive platform key, got %v", seenEnvAuth)
	}

	// 3. Project & Site AI Settings + Archive freeze + rateLimitRpm cap.
	st, hdr, raw = call("getProjectAiSettings", "GET", "/projects/ai-proj-a/ai/settings", "ai-viewer", "", nil)
	if st != 200 || !strings.Contains(string(raw), `"organizationAiEnabled":true`) {
		t.Fatalf("viewer GET project ai settings = %d body=%s", st, string(raw))
	}
	projEtag := hdr.Get("ETag")
	st, _, _ = call("replaceProjectAiSettings", "PUT", "/projects/ai-proj-a/ai/settings", "ai-editor", projEtag, map[string]any{
		"authoringEnabled":          true,
		"knowledgeAssistantEnabled": false,
	})
	if st != 403 {
		t.Fatalf("editor PUT project ai settings = %d, want 403", st)
	}
	st, hdr, raw = call("replaceProjectAiSettings", "PUT", "/projects/ai-proj-a/ai/settings", "ai-proj-admin", projEtag, map[string]any{
		"authoringEnabled":          true,
		"knowledgeAssistantEnabled": true,
	})
	if st != 200 || !strings.Contains(string(raw), `"authoringEnabled":true`) {
		t.Fatalf("admin PUT project ai settings = %d body=%s", st, string(raw))
	}
	// Archived project returns 409 ARCHIVED.
	_, archProjHdr, _ := call("getProjectAiSettings", "GET", "/projects/ai-proj-arch/ai/settings", "ai-proj-admin", "", nil)
	st, _, raw = call("replaceProjectAiSettings", "PUT", "/projects/ai-proj-arch/ai/settings", "ai-proj-admin", archProjHdr.Get("ETag"), map[string]any{
		"authoringEnabled":          true,
		"knowledgeAssistantEnabled": false,
	})
	if st != 409 || !strings.Contains(string(raw), `"ARCHIVED"`) {
		t.Fatalf("archived PUT project ai settings = %d body=%s", st, string(raw))
	}

	// Site AI settings: site owner can update; non-owner editor gets 403; > maxRateLimitRpm (60) gets 422.
	st, siteHdr, raw := call("getSiteAiSettings", "GET", "/sites/ai-site-a/ai/settings", "ai-viewer", "", nil)
	if st != 200 || !strings.Contains(string(raw), `"maxRateLimitRpm":60`) {
		t.Fatalf("GET site ai settings = %d body=%s", st, string(raw))
	}
	siteEtag := siteHdr.Get("ETag")
	st, _, _ = call("replaceSiteAiSettings", "PUT", "/sites/ai-site-a/ai/settings", "ai-editor", siteEtag, map[string]any{
		"hybridSearchEnabled": true,
		"readerQaEnabled":     true,
		"rateLimitRpm":        30,
	})
	if st != 403 {
		t.Fatalf("non-owner editor PUT site ai settings = %d, want 403", st)
	}
	st, _, _ = call("replaceSiteAiSettings", "PUT", "/sites/ai-site-a/ai/settings", "ai-site-owner", siteEtag, map[string]any{
		"hybridSearchEnabled": true,
		"readerQaEnabled":     true,
		"rateLimitRpm":        61,
	})
	if st != 422 {
		t.Fatalf("over-cap rateLimitRpm PUT site ai settings = %d, want 422", st)
	}
	st, _, raw = call("replaceSiteAiSettings", "PUT", "/sites/ai-site-a/ai/settings", "ai-site-owner", siteEtag, map[string]any{
		"hybridSearchEnabled": true,
		"readerQaEnabled":     true,
		"rateLimitRpm":        40,
	})
	if st != 200 || !strings.Contains(string(raw), `"rateLimitRpm":40`) {
		t.Fatalf("owner PUT site ai settings = %d body=%s", st, string(raw))
	}
	// Archived site project returns 409 ARCHIVED.
	_, archSiteHdr, _ := call("getSiteAiSettings", "GET", "/sites/ai-site-arch/ai/settings", "ai-proj-admin", "", nil)
	st, _, raw = call("replaceSiteAiSettings", "PUT", "/sites/ai-site-arch/ai/settings", "ai-proj-admin", archSiteHdr.Get("ETag"), map[string]any{
		"hybridSearchEnabled": true,
		"readerQaEnabled":     false,
		"rateLimitRpm":        20,
	})
	if st != 409 || !strings.Contains(string(raw), `"ARCHIVED"`) {
		t.Fatalf("archived PUT site ai settings = %d body=%s", st, string(raw))
	}

	// 4. AI Jobs: list, filter, cursor pagination, get (masked 404), cancel (200 / 409 AI_JOB_NOT_CANCELLABLE / 409 ARCHIVED).
	exec(`INSERT INTO ai_jobs(id, organization_id, project_id, created_by_user_id, job_type, status, target_kind, target_id, created_at, updated_at) VALUES
		('aij_1', 'ai-org-a', 'ai-proj-a', 'ai-editor', 'translate_variant', 'queued', 'document_variant', 'doc-1', '2026-11-25T09:00:00Z', '2026-11-25T09:00:00Z'),
		('aij_2', 'ai-org-a', 'ai-proj-a', 'ai-editor', 'translate_variant', 'running', 'document_variant', 'doc-2', '2026-11-25T09:01:00Z', '2026-11-25T09:01:00Z'),
		('aij_3', 'ai-org-a', 'ai-proj-a', 'ai-editor', 'translate_variant', 'succeeded', 'document_variant', 'doc-3', '2026-11-25T09:02:00Z', '2026-11-25T09:02:00Z'),
		('aij_arch', 'ai-org-a', 'ai-proj-arch', 'ai-proj-admin', 'translate_variant', 'queued', 'document_variant', 'doc-4', '2026-11-25T09:03:00Z', '2026-11-25T09:03:00Z')`)

	st, _, raw = call("listProjectAiJobs", "GET", "/projects/ai-proj-a/ai/jobs?limit=2", "ai-viewer", "", nil)
	if st != 200 {
		t.Fatalf("list jobs = %d body=%s", st, string(raw))
	}
	var page1 struct {
		Items      []map[string]any `json:"items"`
		NextCursor *string          `json:"nextCursor"`
	}
	_ = json.Unmarshal(raw, &page1)
	if len(page1.Items) != 2 || page1.NextCursor == nil {
		t.Fatalf("expected 2 items and nextCursor, got %s", string(raw))
	}
	st, _, raw = call("listProjectAiJobs", "GET", "/projects/ai-proj-a/ai/jobs?limit=2&cursor="+*page1.NextCursor, "ai-viewer", "", nil)
	if st != 200 {
		t.Fatalf("list jobs page 2 = %d body=%s", st, string(raw))
	}
	var page2 struct {
		Items      []map[string]any `json:"items"`
		NextCursor *string          `json:"nextCursor"`
	}
	_ = json.Unmarshal(raw, &page2)
	if len(page2.Items) != 1 || page2.NextCursor != nil {
		t.Fatalf("expected 1 item on page 2, got %s", string(raw))
	}

	st, _, _ = call("getAiJob", "GET", "/ai/jobs/aij_1", "ai-outsider", "", nil)
	if st != 404 {
		t.Fatalf("outsider GET ai job = %d, want 404", st)
	}
	st, _, raw = call("getAiJob", "GET", "/ai/jobs/aij_1", "ai-viewer", "", nil)
	if st != 200 || !strings.Contains(string(raw), `"jobId":"aij_1"`) {
		t.Fatalf("viewer GET ai job = %d body=%s", st, string(raw))
	}
	st, _, _ = call("cancelAiJob", "POST", "/ai/jobs/aij_1/cancel", "ai-viewer", "", nil)
	if st != 403 {
		t.Fatalf("viewer cancel ai job = %d, want 403", st)
	}
	st, _, raw = call("cancelAiJob", "POST", "/ai/jobs/aij_1/cancel", "ai-editor", "", nil)
	if st != 200 || !strings.Contains(string(raw), `"status":"cancelled"`) {
		t.Fatalf("editor cancel queued job = %d body=%s", st, string(raw))
	}
	st, _, raw = call("cancelAiJob", "POST", "/ai/jobs/aij_3/cancel", "ai-editor", "", nil)
	if st != 409 || !strings.Contains(string(raw), `"AI_JOB_NOT_CANCELLABLE"`) {
		t.Fatalf("cancel succeeded job = %d body=%s", st, string(raw))
	}
	st, _, raw = call("cancelAiJob", "POST", "/ai/jobs/aij_arch/cancel", "ai-proj-admin", "", nil)
	if st != 409 || !strings.Contains(string(raw), `"ARCHIVED"`) {
		t.Fatalf("cancel archived project job = %d body=%s", st, string(raw))
	}

	// 5. Usage metering, aggregation, and 90-day retention cleanup.
	writer := ai.NewPostgresUsageWriter(pool)
	projID := "ai-proj-a"
	actorID := "ai-editor"
	now := time.Now().UTC()
	if err := writer.Record(ctx, ai.UsageEvent{
		OrganizationID:   "ai-org-a",
		ProjectID:        &projID,
		ActorUserID:      &actorID,
		Feature:          "authoring_rewrite",
		Model:            "gpt-4o-mini",
		PromptTokens:     120,
		CompletionTokens: 80,
		LatencyMs:        240,
		Status:           ai.UsageStatusSucceeded,
		CreatedAt:        now,
	}); err != nil {
		t.Fatal(err)
	}
	errCode := "RATE_LIMITED"
	if err := writer.Record(ctx, ai.UsageEvent{
		OrganizationID:   "ai-org-a",
		ProjectID:        &projID,
		ActorUserID:      &actorID,
		Feature:          "translate_variant",
		Model:            "gpt-4o-mini",
		PromptTokens:     50,
		CompletionTokens: 0,
		LatencyMs:        120,
		Status:           ai.UsageStatusFailed,
		ErrorCode:        &errCode,
		CreatedAt:        now,
	}); err != nil {
		t.Fatal(err)
	}
	// Expired row (95 days old) should NOT enter default 30-day summary and should be purged by retention.
	if err := writer.Record(ctx, ai.UsageEvent{
		OrganizationID:   "ai-org-a",
		ProjectID:        &projID,
		Feature:          "authoring_rewrite",
		Model:            "gpt-4o-mini",
		PromptTokens:     999,
		CompletionTokens: 1,
		LatencyMs:        100,
		Status:           ai.UsageStatusSucceeded,
		CreatedAt:        now.AddDate(0, 0, -95),
	}); err != nil {
		t.Fatal(err)
	}

	st, _, _ = call("getOrganizationAiUsage", "GET", "/organizations/ai-org-a/ai/usage", "ai-org-member", "", nil)
	if st != 403 {
		t.Fatalf("org member usage = %d, want 403", st)
	}
	st, _, raw = call("getOrganizationAiUsage", "GET", "/organizations/ai-org-a/ai/usage", "ai-org-admin", "", nil)
	if st != 200 || !strings.Contains(string(raw), `"retentionDays":90`) {
		t.Fatalf("org admin usage = %d body=%s", st, string(raw))
	}
	st, _, _ = call("getProjectAiUsage", "GET", "/projects/ai-proj-a/ai/usage", "ai-editor", "", nil)
	if st != 403 {
		t.Fatalf("project editor usage = %d, want 403", st)
	}
	st, _, _ = call("getOrganizationAiUsage", "GET", "/organizations/ai-org-a/ai/usage?startDate=2026-01-01&endDate=2026-06-01", "ai-org-admin", "", nil)
	if st != 422 {
		t.Fatalf("over-90-day usage query = %d, want 422", st)
	}

	st, _, raw = call("getProjectAiUsage", "GET", "/projects/ai-proj-a/ai/usage", "ai-proj-admin", "", nil)
	if st != 200 {
		t.Fatalf("project admin usage = %d body=%s", st, string(raw))
	}
	var usage struct {
		RetentionDays int `json:"retentionDays"`
		Totals        struct {
			Requests          int64 `json:"requests"`
			SucceededRequests int64 `json:"succeededRequests"`
			FailedRequests    int64 `json:"failedRequests"`
			PromptTokens      int64 `json:"promptTokens"`
			CompletionTokens  int64 `json:"completionTokens"`
			TotalTokens       int64 `json:"totalTokens"`
			AvgLatencyMs      *int  `json:"avgLatencyMs"`
		} `json:"totals"`
		ByFeature []map[string]any `json:"byFeature"`
		ByModel   []map[string]any `json:"byModel"`
	}
	if err := json.Unmarshal(raw, &usage); err != nil {
		t.Fatal(err)
	}
	if usage.RetentionDays != 90 || usage.Totals.Requests != 2 || usage.Totals.SucceededRequests != 1 || usage.Totals.FailedRequests != 1 || usage.Totals.TotalTokens != 250 || usage.Totals.AvgLatencyMs == nil || *usage.Totals.AvgLatencyMs != 180 {
		t.Fatalf("unexpected usage summary: %+v", usage)
	}

	dry, err := ai.DryRunUsageRetention(ctx, pool, now)
	if err != nil || dry.EventsDeleted != 1 {
		t.Fatalf("dry-run usage retention = %+v, err=%v", dry, err)
	}
	purged, err := ai.PurgeExpiredUsageEvents(ctx, pool, now)
	if err != nil || purged.EventsDeleted != 1 {
		t.Fatalf("purge usage retention = %+v, err=%v", purged, err)
	}
	rerun, err := ai.PurgeExpiredUsageEvents(ctx, pool, now)
	if err != nil || rerun.EventsDeleted != 0 {
		t.Fatalf("idempotent rerun retention = %+v, err=%v", rerun, err)
	}
}
