package server

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

type capturedLogEntry struct {
	Message string
	Attrs   map[string]string
}

type capturingLogHandler struct {
	mu      sync.Mutex
	entries []capturedLogEntry
	next    slog.Handler
}

func (h *capturingLogHandler) Enabled(ctx context.Context, level slog.Level) bool {
	return h.next == nil || h.next.Enabled(ctx, level)
}

func (h *capturingLogHandler) Handle(ctx context.Context, r slog.Record) error {
	attrs := map[string]string{}
	r.Attrs(func(a slog.Attr) bool {
		attrs[a.Key] = fmt.Sprint(a.Value.Any())
		return true
	})
	h.mu.Lock()
	h.entries = append(h.entries, capturedLogEntry{Message: r.Message, Attrs: attrs})
	h.mu.Unlock()
	if h.next != nil {
		return h.next.Handle(ctx, r)
	}
	return nil
}

func (h *capturingLogHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return h
}

func (h *capturingLogHandler) WithGroup(name string) slog.Handler {
	return h
}

func (h *capturingLogHandler) snapshot() []capturedLogEntry {
	h.mu.Lock()
	defer h.mu.Unlock()
	cp := make([]capturedLogEntry, len(h.entries))
	copy(cp, h.entries)
	return cp
}

type parsedSSEFrame struct {
	Event string
	Data  map[string]any
}

func parseSSEFrames(t *testing.T, raw string) []parsedSSEFrame {
	t.Helper()
	normalized := strings.ReplaceAll(raw, "\r\n", "\n")
	chunks := strings.Split(normalized, "\n\n")
	var frames []parsedSSEFrame
	for _, chunk := range chunks {
		chunk = strings.TrimSpace(chunk)
		if chunk == "" || strings.HasPrefix(chunk, ":") {
			continue
		}
		var ev string
		var dataLines []string
		for _, line := range strings.Split(chunk, "\n") {
			if strings.HasPrefix(line, "event:") {
				ev = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			} else if strings.HasPrefix(line, "data:") {
				dataLines = append(dataLines, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
			}
		}
		if ev == "" || len(dataLines) == 0 {
			t.Fatalf("malformed SSE chunk: %q", chunk)
		}
		var payload map[string]any
		if err := json.Unmarshal([]byte(strings.Join(dataLines, "\n")), &payload); err != nil {
			t.Fatalf("SSE data not valid JSON (%q): %v", strings.Join(dataLines, "\n"), err)
		}
		frames = append(frames, parsedSSEFrame{Event: ev, Data: payload})
	}
	return frames
}

func TestAiAuthoringIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	config, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["application_name"] = "p9-t003-ai-authoring"
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	logCap := &capturingLogHandler{}

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}

	exec(`INSERT INTO organizations(id, name) VALUES ('aia-org-a', 'AI Authoring Org A'), ('aia-org-b', 'AI Authoring Org B')`)
	exec(`INSERT INTO users(id, display_name) VALUES
		('aia-org-admin', 'Org Admin'),
		('aia-proj-admin', 'Proj Admin'),
		('aia-editor', 'Editor'),
		('aia-viewer', 'Viewer'),
		('aia-outsider', 'Outsider')`)
	exec(`INSERT INTO organization_memberships VALUES
		('aia-org-a', 'aia-org-admin', 'administrator'),
		('aia-org-a', 'aia-proj-admin', 'viewer'),
		('aia-org-a', 'aia-editor', 'viewer'),
		('aia-org-a', 'aia-viewer', 'viewer'),
		('aia-org-b', 'aia-outsider', 'administrator')`)
	exec(`INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES
		('aia-proj-a', 'aia-org-a', 'Authoring Project A', 'en', 'proj-v1'),
		('aia-proj-arch', 'aia-org-a', 'Authoring Project Archived', 'en', 'proj-arch-v1')`)
	exec(`UPDATE projects SET lifecycle = 'archived' WHERE id = 'aia-proj-arch'`)
	exec(`INSERT INTO project_memberships VALUES
		('aia-proj-a', 'aia-proj-admin', 'administrator'),
		('aia-proj-a', 'aia-editor', 'editor'),
		('aia-proj-a', 'aia-viewer', 'viewer'),
		('aia-proj-arch', 'aia-proj-admin', 'administrator')`)

	tokenHash := func(token string) string {
		sum := sha256.Sum256([]byte(token))
		return hex.EncodeToString(sum[:])
	}
	tokens := map[string]string{
		"aia-org-admin":  "Bearer aia-tok-org-admin-" + strings.Repeat("1", 40),
		"aia-proj-admin": "Bearer aia-tok-proj-admin-" + strings.Repeat("2", 40),
		"aia-editor":     "Bearer aia-tok-editor-" + strings.Repeat("3", 40),
		"aia-viewer":     "Bearer aia-tok-viewer-" + strings.Repeat("4", 40),
		"aia-outsider":   "Bearer aia-tok-outsider-" + strings.Repeat("5", 40),
	}
	for userID, hdr := range tokens {
		raw := strings.TrimPrefix(hdr, "Bearer ")
		exec(`INSERT INTO identity_credentials(user_id, token_hash, expires_at) VALUES ($1, $2, clock_timestamp() + interval '1 day')`,
			userID, tokenHash(raw))
	}

	const sentinelInstruction = "SENTINEL_SECRET_INSTRUCTION_DO_NOT_LOG"
	const sentinelGenerated = "SENTINEL_GENERATED_COMPLETION_DO_NOT_LOG"

	hangStarted := make(chan struct{}, 4)
	upstreamCancelled := make(chan struct{}, 4)

	// Mock OpenAI-compatible Server supporting Chat SSE only (zero Embeddings endpoint!).
	mockOpenAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		var req map[string]any
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		if r.URL.RawQuery == "" {
			// Ensure streaming was requested.
			if stream, _ := req["stream"].(bool); !stream {
				// allow probe (max_tokens=1, stream=false)
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"model":"chat-only-model","choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}`))
				return
			}
		}
		messagesRaw, _ := req["messages"].([]any)
		var userPrompt string
		if len(messagesRaw) > 1 {
			if m, ok := messagesRaw[1].(map[string]any); ok {
				userPrompt, _ = m["content"].(string)
			}
		}

		if strings.Contains(userPrompt, "fail-midstream") {
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("data: {\"model\":\"chat-only-model\",\"choices\":[{\"delta\":{\"content\":\"Partial \"}}]}\n\n"))
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			// Inject invalid chunk payload to simulate upstream stream interruption.
			_, _ = w.Write([]byte("data: {broken-json}\n\n"))
			return
		}

		if strings.Contains(userPrompt, "hang-until-client-cancel") {
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("data: {\"model\":\"chat-only-model\",\"choices\":[{\"delta\":{\"content\":\"First chunk \"}}]}\n\n"))
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			select {
			case hangStarted <- struct{}{}:
			default:
			}
			select {
			case <-r.Context().Done():
				select {
				case upstreamCancelled <- struct{}{}:
				default:
				}
			case <-time.After(5 * time.Second):
			}
			return
		}

		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)

		var chunks []string
		switch {
		case strings.Contains(userPrompt, "structurize-xss"):
			chunks = []string{
				"> [!TIP]\n",
				"> Clean guide <script>alert(1)</script>with **bold** support and [Docs](https://docs.example.com).\n\n",
				"| Col1 | Col2 |\n| --- | --- |\n| A | B |\n",
			}
		case strings.Contains(userPrompt, sentinelInstruction):
			chunks = []string{sentinelGenerated}
		default:
			chunks = []string{
				"Prepare your API credentials ",
				"before installing.",
			}
		}

		for _, delta := range chunks {
			payload, _ := json.Marshal(map[string]any{
				"model": "chat-only-model",
				"choices": []map[string]any{
					{"delta": map[string]any{"content": delta}},
				},
			})
			_, _ = fmt.Fprintf(w, "data: %s\n\n", payload)
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
		}
		donePayload, _ := json.Marshal(map[string]any{
			"model": "chat-only-model",
			"choices": []map[string]any{
				{"delta": map[string]any{}, "finish_reason": "stop"},
			},
			"usage": map[string]any{
				"prompt_tokens":     42,
				"completion_tokens": 17,
				"total_tokens":      59,
			},
		})
		_, _ = fmt.Fprintf(w, "data: %s\n\n", donePayload)
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer mockOpenAI.Close()

	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(10 + i)
	}
	aiCfg := ai.EnvConfig{
		AllowLoopback:   true,
		AllowPrivate:    false,
		MaxRateLimitRPM: 60,
		RequestTimeout:  5 * time.Second,
		ProbeTimeout:    500 * time.Millisecond,
	}

	api := core.New(pool).
		WithIdentity(core.IdentityConfig{SecretKey: secretKey, SessionTTL: time.Hour}).
		WithAI(aiCfg).
		WithAILogger(slog.New(logCap))
	web := httptest.NewServer(NewRouter(pool, api))
	defer web.Close()

	client := &http.Client{Timeout: 10 * time.Second}
	call := func(operation, method, path, user, ifMatch, idemKey string, body any) (int, http.Header, []byte) {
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
		if idemKey != "" {
			req.Header.Set("Idempotency-Key", idemKey)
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
		if operation != "" && resp.StatusCode != 500 && resp.StatusCode != 501 {
			ct := resp.Header.Get("Content-Type")
			var decoded any
			okDecode := false
			if strings.HasPrefix(ct, "text/event-stream") {
				decoded = string(out)
				okDecode = true
			} else if json.Unmarshal(out, &decoded) == nil {
				okDecode = true
			}
			if okDecode {
				headers := map[string]string{
					"content-type":  ct,
					"cache-control": resp.Header.Get("Cache-Control"),
				}
				if etag := resp.Header.Get("ETag"); etag != "" {
					headers["etag"] = etag
				}
				if www := resp.Header.Get("WWW-Authenticate"); www != "" {
					headers["www-authenticate"] = www
				}
				if ra := resp.Header.Get("Retry-After"); ra != "" {
					headers["retry-after"] = ra
				}
				if rlLimit := resp.Header.Get("X-RateLimit-Limit"); rlLimit != "" {
					headers["x-ratelimit-limit"] = rlLimit
				}
				if rlRem := resp.Header.Get("X-RateLimit-Remaining"); rlRem != "" {
					headers["x-ratelimit-remaining"] = rlRem
				}
				if rlRes := resp.Header.Get("X-RateLimit-Reset"); rlRes != "" {
					headers["x-ratelimit-reset"] = rlRes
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

	// Setup Spaces, Document (+ extra locale variants), Archived Space, and FAQ in Project A.
	st, _, spaceRaw := call("", "POST", "/projects/aia-proj-a/spaces", "aia-proj-admin", "", "aia-space-active-01", map[string]any{
		"name":          "Active Docs",
		"defaultLocale": "en",
	})
	if st != 201 {
		t.Fatalf("create active space = %d body=%s", st, string(spaceRaw))
	}
	var spaceObj struct {
		SpaceId string `json:"spaceId"`
	}
	_ = json.Unmarshal(spaceRaw, &spaceObj)

	st, _, archSpaceRaw := call("", "POST", "/projects/aia-proj-a/spaces", "aia-proj-admin", "", "aia-space-arch-01", map[string]any{
		"name":          "Archived Docs",
		"defaultLocale": "en",
	})
	if st != 201 {
		t.Fatalf("create archive space = %d", st)
	}
	var archSpaceObj struct {
		SpaceId string `json:"spaceId"`
	}
	_ = json.Unmarshal(archSpaceRaw, &archSpaceObj)

	kdocBody := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []map[string]any{
			{
				"type":  "heading",
				"id":    "h1-setup",
				"attrs": map[string]any{"level": 1},
				"content": []map[string]any{
					{"type": "text", "text": "Setup Guide"},
				},
			},
			{
				"type": "paragraph",
				"id":   "blk-target-1",
				"content": []map[string]any{
					{"type": "text", "text": "Before installing, prepare keys."},
				},
			},
		},
	}

	st, _, docRaw := call("", "POST", "/spaces/"+spaceObj.SpaceId+"/documents", "aia-editor", "", "aia-doc-create-01", map[string]any{
		"locale":   "en",
		"title":    "Setup Guide",
		"audience": "Customer",
		"body":     kdocBody,
	})
	if st != 201 {
		t.Fatalf("create document = %d body=%s", st, string(docRaw))
	}
	var docObj struct {
		DocumentId string `json:"documentId"`
	}
	_ = json.Unmarshal(docRaw, &docObj)

	st, _, archDocRaw := call("", "POST", "/spaces/"+archSpaceObj.SpaceId+"/documents", "aia-editor", "", "aia-doc-archive-01", map[string]any{
		"locale":   "en",
		"title":    "Archived Space Doc",
		"audience": "Public",
		"body":     kdocBody,
	})
	if st != 201 {
		t.Fatalf("create doc in soon-archived space = %d body=%s", st, string(archDocRaw))
	}
	var archDocObj struct {
		DocumentId string `json:"documentId"`
	}
	_ = json.Unmarshal(archDocRaw, &archDocObj)

	// Archive the second Space after creating its Document.
	st, _, _ = call("", "POST", "/spaces/"+archSpaceObj.SpaceId+"/archive", "aia-proj-admin", "", "aia-archive-space-01", nil)
	if st != 200 {
		t.Fatalf("archive space = %d", st)
	}

	// Create FAQ in Project A.
	st, _, faqRaw := call("", "POST", "/projects/aia-proj-a/faqs", "aia-editor", "", "aia-faq-create-01", map[string]any{
		"locale":   "en",
		"question": "How do I reset my token?",
		"audience": "Customer",
		"answer":   kdocBody,
	})
	if st != 201 {
		t.Fatalf("create faq = %d body=%s", st, string(faqRaw))
	}
	var faqObj struct {
		FaqId string `json:"faqId"`
	}
	_ = json.Unmarshal(faqRaw, &faqObj)

	// Insert a dummy queued AI job in Project A so ApplyAiJob preflight can resolve job -> project.
	exec(`INSERT INTO ai_jobs (id, organization_id, project_id, created_by_user_id, job_type, status, target_kind, target_id, input_payload)
	      VALUES ('aia-job-1', 'aia-org-a', 'aia-proj-a', 'aia-editor', 'translate_variant', 'succeeded', 'document_variant', $1, '{"sourceLocale":"en","targetLocale":"fr","basis":"working_copy"}'::jsonb)`, docObj.DocumentId)

	docBaseReq := map[string]any{
		"targetType": "document",
		"entityId":   docObj.DocumentId,
		"locale":     "en",
		"action":     "rewrite",
		"selectedKdoc": map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []map[string]any{
				{
					"type": "paragraph",
					"id":   "blk-target-1",
					"content": []map[string]any{
						{"type": "text", "text": "Before installing, prepare keys."},
					},
				},
			},
		},
		"selectedText": "Before installing, prepare keys.",
	}

	// 1. Auth, RBAC, Masking, Archive, and Disabled Switches checks before configuration.
	st, _, _ = call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "", "", "", docBaseReq)
	if st != 401 {
		t.Fatalf("unauthenticated stream = %d, want 401", st)
	}
	st, _, _ = call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-outsider", "", "", docBaseReq)
	if st != 404 {
		t.Fatalf("outsider stream = %d, want 404", st)
	}
	st, _, _ = call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-viewer", "", "", docBaseReq)
	if st != 403 {
		t.Fatalf("viewer stream = %d, want 403", st)
	}
	st, _, raw := call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-editor", "", "", docBaseReq)
	if st != 403 || !strings.Contains(string(raw), `"AI_FEATURE_DISABLED"`) {
		t.Fatalf("org disabled stream = %d body=%s", st, string(raw))
	}

	// Enable Org AI with Chat ONLY (NO Embedding config!) and check Project toggle still blocks 403.
	_, hdr, _ := call("", "GET", "/organizations/aia-org-a/ai/settings", "aia-org-admin", "", "", nil)
	st, _, raw = call("", "PUT", "/organizations/aia-org-a/ai/settings", "aia-org-admin", hdr.Get("ETag"), "", map[string]any{
		"enabled": true,
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockOpenAI.URL + "/v1",
			"model":        "chat-only-model",
			"apiKey":       "mock-chat-key",
		},
	})
	if st != 200 {
		t.Fatalf("enable org ai = %d body=%s", st, string(raw))
	}
	st, _, raw = call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-editor", "", "", docBaseReq)
	if st != 403 || !strings.Contains(string(raw), `"AI_FEATURE_DISABLED"`) {
		t.Fatalf("project authoring disabled stream = %d body=%s", st, string(raw))
	}

	// Enable Project authoringEnabled (keep knowledgeAssistantEnabled=false).
	_, hdr, _ = call("", "GET", "/projects/aia-proj-a/ai/settings", "aia-proj-admin", "", "", nil)
	st, _, _ = call("", "PUT", "/projects/aia-proj-a/ai/settings", "aia-proj-admin", hdr.Get("ETag"), "", map[string]any{
		"authoringEnabled":          true,
		"knowledgeAssistantEnabled": false,
	})
	if st != 200 {
		t.Fatalf("enable project authoring = %d", st)
	}

	// Create Space+Document inside aia-proj-arch BEFORE archiving it, to test Project-level 409 ARCHIVED directly.
	exec(`INSERT INTO spaces(id, project_id, name, default_locale, metadata_version) VALUES ('aia-space-in-arch-proj', 'aia-proj-arch', 'Archived Proj Space', 'en', 'sp-arch-v1')`)
	exec(`INSERT INTO documents(id, project_id, space_id, metadata_version) VALUES ('aia-doc-in-arch-proj', 'aia-proj-arch', 'aia-space-in-arch-proj', 'doc-arch-v1')`)
	exec(`INSERT INTO document_variants(document_id, locale, editorial_state) VALUES ('aia-doc-in-arch-proj', 'en', 'draft')`)
	exec(`INSERT INTO document_working_copies(document_id, locale, version, title, audience, body) VALUES ('aia-doc-in-arch-proj', 'en', 'wc-arch-1', 'Archived Proj Doc', 'Public', $1::jsonb)`, func() string { b, _ := json.Marshal(kdocBody); return string(b) }())
	// Archive only the Spanish variant on docObj.DocumentId to verify Locale-level 409 ARCHIVED freeze.
	st, _, varRaw := call("", "POST", "/documents/"+docObj.DocumentId+"/variants", "aia-editor", "", "aia-doc-var-es-01", map[string]any{
		"locale":   "es",
		"title":    "Guia",
		"audience": "Customer",
		"body":     kdocBody,
	})
	if st != 201 {
		t.Fatalf("create es variant = %d body=%s", st, string(varRaw))
	}
	exec(`UPDATE document_variants SET editorial_state = 'archived' WHERE document_id = $1 AND locale = 'es'`, docObj.DocumentId)

	// Check archived Project (409), archived Space Document (409), and archived Locale variant (409).
	st, _, raw = call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-arch/ai/authoring/stream", "aia-proj-admin", "", "", map[string]any{
		"targetType":  "document",
		"entityId":    "aia-doc-in-arch-proj",
		"locale":      "en",
		"action":      "draft",
		"instruction": "Try editing doc inside archived project",
	})
	if st != 409 || !strings.Contains(string(raw), `"ARCHIVED"`) {
		t.Fatalf("archived project doc stream = %d body=%s", st, string(raw))
	}
	st, _, raw = call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-editor", "", "", map[string]any{
		"targetType":  "document",
		"entityId":    archDocObj.DocumentId,
		"locale":      "en",
		"action":      "draft",
		"instruction": "Try editing doc inside archived space",
	})
	if st != 409 || !strings.Contains(string(raw), `"ARCHIVED"`) {
		t.Fatalf("archived space doc stream = %d body=%s", st, string(raw))
	}
	st, _, raw = call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-editor", "", "", map[string]any{
		"targetType":  "document",
		"entityId":    docObj.DocumentId,
		"locale":      "es",
		"action":      "draft",
		"instruction": "Try editing archived document locale variant",
	})
	if st != 409 || !strings.Contains(string(raw), `"ARCHIVED"`) {
		t.Fatalf("archived locale variant stream = %d body=%s", st, string(raw))
	}

	// Check 422 validation errors.
	st, _, _ = call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-editor", "", "", map[string]any{
		"targetType":   "document",
		"entityId":     docObj.DocumentId,
		"locale":       "en",
		"action":       "translate_selection",
		"selectedText": "Hello",
	})
	if st != 422 {
		t.Fatalf("translate_selection without targetLocale = %d, want 422", st)
	}
	st, _, _ = call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-editor", "", "", map[string]any{
		"targetType":   "document",
		"entityId":     docObj.DocumentId,
		"locale":       "en",
		"action":       "polish",
		"selectedText": strings.Repeat("a", 8001),
	})
	if st != 422 {
		t.Fatalf("oversized selectedText = %d, want 422", st)
	}

	// 2. End-to-end SSE authoring stream on Document preserving single-block ID.
	st, _, streamOut := call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-editor", "", "", docBaseReq)
	if st != 200 {
		t.Fatalf("doc stream = %d body=%s", st, string(streamOut))
	}
	frames := parseSSEFrames(t, string(streamOut))
	if len(frames) < 3 || frames[len(frames)-1].Event != "done" {
		t.Fatalf("unexpected SSE frames: %+v", frames)
	}
	var previewDoc map[string]any
	for _, f := range frames {
		if f.Event == "delta" {
			if p, ok := f.Data["kdocPreview"].(map[string]any); ok {
				previewDoc = p
			}
		}
	}
	if previewDoc == nil {
		t.Fatalf("missing kdocPreview in SSE delta frames: %+v", frames)
	}
	verdict, issues := kdoc.NewFormal().Validate(previewDoc)
	if verdict != kdoc.VerdictValid {
		t.Fatalf("kdocPreview failed kdoc.Validate: %+v", issues)
	}
	blocks, _ := previewDoc["content"].([]any)
	if len(blocks) != 1 || blocks[0].(map[string]any)["id"] != "blk-target-1" {
		t.Fatalf("expected single source block ID blk-target-1 preserved, got %#v", blocks)
	}

	// 3. FAQ target + useProjectKnowledge=true graceful Phase A degradation + sentinel zero-content test.
	st, _, faqStreamOut := call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-editor", "", "", map[string]any{
		"targetType":          "faq",
		"entityId":            faqObj.FaqId,
		"locale":              "en",
		"action":              "draft",
		"instruction":         sentinelInstruction,
		"useProjectKnowledge": true,
	})
	if st != 200 {
		t.Fatalf("faq stream = %d body=%s", st, string(faqStreamOut))
	}
	faqFrames := parseSSEFrames(t, string(faqStreamOut))
	doneFrame := faqFrames[len(faqFrames)-1]
	if doneFrame.Event != "done" {
		t.Fatalf("expected final done frame, got %+v", doneFrame)
	}
	ctxMeta, _ := doneFrame.Data["contextMeta"].(map[string]any)
	if ctxMeta == nil || ctxMeta["knowledgeRequested"] != true || ctxMeta["knowledgeAvailable"] != false || ctxMeta["degradedReason"] != "project_knowledge_not_enabled" {
		t.Fatalf("unexpected Phase A contextMeta degradation: %#v", ctxMeta)
	}

	// 4. Structurized output containing raw <script> gets stripped safely to valid KDoc V1.
	st, _, xssOut := call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-editor", "", "", map[string]any{
		"targetType":   "document",
		"entityId":     docObj.DocumentId,
		"locale":       "en",
		"action":       "structurize",
		"instruction":  "structurize-xss",
		"selectedText": "Clean guide",
	})
	if st != 200 {
		t.Fatalf("xss sanitization stream = %d body=%s", st, string(xssOut))
	}
	if strings.Contains(string(xssOut), `"kdocPreview"`) {
		xssFrames := parseSSEFrames(t, string(xssOut))
		for _, f := range xssFrames {
			if p, ok := f.Data["kdocPreview"].(map[string]any); ok {
				rawPreview, _ := json.Marshal(p)
				if strings.Contains(string(rawPreview), "<script") || strings.Contains(string(rawPreview), "alert(1)") {
					t.Fatalf("XSS leaked into kdocPreview: %s", rawPreview)
				}
				v, iss := kdoc.NewFormal().Validate(p)
				if v != kdoc.VerdictValid {
					t.Fatalf("sanitized kdocPreview invalid: %+v", iss)
				}
			}
		}
	}

	// 5. Upstream mid-stream failure emits event: error and records status=failed.
	st, _, errStreamOut := call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-editor", "", "", map[string]any{
		"targetType":  "document",
		"entityId":    docObj.DocumentId,
		"locale":      "en",
		"action":      "draft",
		"instruction": "fail-midstream",
	})
	if st != 200 {
		t.Fatalf("midstream failure initial status = %d", st)
	}
	errFrames := parseSSEFrames(t, string(errStreamOut))
	if len(errFrames) == 0 || errFrames[len(errFrames)-1].Event != "error" {
		t.Fatalf("expected trailing error SSE frame, got %+v", errFrames)
	}

	// 6. Client cancellation mid-stream immediately cancels upstream HTTP request & logs status=cancelled.
	cancelCtx, cancelReq := context.WithCancel(ctx)
	reqBodyBytes, _ := json.Marshal(map[string]any{
		"targetType":  "document",
		"entityId":    docObj.DocumentId,
		"locale":      "en",
		"action":      "draft",
		"instruction": "hang-until-client-cancel",
	})
	cancelHTTPReq, _ := http.NewRequestWithContext(cancelCtx, http.MethodPost, web.URL+"/api/v1/projects/aia-proj-a/ai/authoring/stream", bytes.NewReader(reqBodyBytes))
	cancelHTTPReq.Header.Set("Content-Type", "application/json")
	cancelHTTPReq.Header.Set("Authorization", tokens["aia-editor"])
	cancelResp, err := (&http.Client{Timeout: 10 * time.Second}).Do(cancelHTTPReq)
	if err != nil {
		t.Fatalf("start cancellable stream failed: %v", err)
	}
	select {
	case <-hangStarted:
	case <-time.After(3 * time.Second):
		cancelResp.Body.Close()
		cancelReq()
		t.Fatal("timed out waiting for upstream mock to receive request")
	}
	// Read first SSE delta before cancelling to confirm live incremental flush.
	reader := bufio.NewReader(cancelResp.Body)
	firstLine, _ := reader.ReadString('\n')
	if !strings.Contains(firstLine, "event: delta") {
		t.Fatalf("expected immediate flushed delta event, got %q", firstLine)
	}
	cancelReq()
	_ = cancelResp.Body.Close()

	select {
	case <-upstreamCancelled:
	case <-time.After(3 * time.Second):
		t.Fatal("expected upstream mock OpenAI connection to cancel immediately on client disconnect")
	}

	// 7. 503 when Chat is unconfigured & no env fallback, plus 429 rate-limit check on a low-RPM instance.
	_, hdr, _ = call("", "GET", "/organizations/aia-org-a/ai/settings", "aia-org-admin", "", "", nil)
	st, _, _ = call("", "PUT", "/organizations/aia-org-a/ai/settings", "aia-org-admin", hdr.Get("ETag"), "", map[string]any{
		"enabled": true,
		"chat":    nil,
	})
	if st != 200 {
		t.Fatalf("clear org chat config = %d", st)
	}
	st, _, raw = call("streamProjectAiAuthoring", "POST", "/projects/aia-proj-a/ai/authoring/stream", "aia-editor", "", "", docBaseReq)
	if st != 503 || !strings.Contains(string(raw), `"AI_UNAVAILABLE"`) {
		t.Fatalf("unconfigured chat stream = %d body=%s", st, string(raw))
	}

	// Re-configure Chat, test isolated low-RPM rate limit (MaxRateLimitRPM=1 -> 2nd request 429 AI_RATE_LIMITED).
	_, hdr, _ = call("", "GET", "/organizations/aia-org-a/ai/settings", "aia-org-admin", "", "", nil)
	st, _, _ = call("", "PUT", "/organizations/aia-org-a/ai/settings", "aia-org-admin", hdr.Get("ETag"), "", map[string]any{
		"enabled": true,
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockOpenAI.URL + "/v1",
			"model":        "chat-only-model",
			"apiKey":       "mock-chat-key",
		},
	})
	if st != 200 {
		t.Fatalf("restore org chat config = %d", st)
	}
	limitedAPI := core.New(pool).
		WithIdentity(core.IdentityConfig{SecretKey: secretKey, SessionTTL: time.Hour}).
		WithAI(ai.EnvConfig{
			AllowLoopback:   true,
			MaxRateLimitRPM: 1,
			RequestTimeout:  5 * time.Second,
			ProbeTimeout:    500 * time.Millisecond,
		}).
		WithAILogger(slog.New(logCap))
	limitedWeb := httptest.NewServer(NewRouter(pool, limitedAPI))
	defer limitedWeb.Close()
	for i := 0; i < 2; i++ {
		bodyBytes, _ := json.Marshal(docBaseReq)
		rlReq, _ := http.NewRequest(http.MethodPost, limitedWeb.URL+"/api/v1/projects/aia-proj-a/ai/authoring/stream", bytes.NewReader(bodyBytes))
		rlReq.Header.Set("Content-Type", "application/json")
		rlReq.Header.Set("Authorization", tokens["aia-editor"])
		rlResp, rlErr := client.Do(rlReq)
		if rlErr != nil {
			t.Fatal(rlErr)
		}
		rlOut, _ := io.ReadAll(rlResp.Body)
		rlResp.Body.Close()
		if i == 0 && rlResp.StatusCode != 200 {
			t.Fatalf("first limited request = %d body=%s", rlResp.StatusCode, string(rlOut))
		}
		if i == 1 {
			if rlResp.StatusCode != 429 || !strings.Contains(string(rlOut), `"AI_RATE_LIMITED"`) {
				t.Fatalf("second limited request = %d body=%s", rlResp.StatusCode, string(rlOut))
			}
			var decoded429 any
			_ = json.Unmarshal(rlOut, &decoded429)
			capture429, _ := json.Marshal(map[string]any{
				"operationId": "streamProjectAiAuthoring",
				"status":      rlResp.StatusCode,
				"input": map[string]any{
					"headers": map[string]string{
						"content-type":          rlResp.Header.Get("Content-Type"),
						"cache-control":         rlResp.Header.Get("Cache-Control"),
						"retry-after":           rlResp.Header.Get("Retry-After"),
						"x-ratelimit-limit":     rlResp.Header.Get("X-RateLimit-Limit"),
						"x-ratelimit-remaining": rlResp.Header.Get("X-RateLimit-Remaining"),
						"x-ratelimit-reset":     rlResp.Header.Get("X-RateLimit-Reset"),
					},
					"body": decoded429,
				},
			})
			t.Logf("LIVE_CONTRACT %s", capture429)
		}
	}

	// 8. Variant translation enqueue and staged apply runtime checks (implemented in P9-T004):
	st, _, _ = call("translateDocumentVariant", "POST", "/documents/"+docObj.DocumentId+"/ai/translate-variant", "aia-viewer", "", "tv-key-0000000000001", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "zh-CN",
		"basis":        "working_copy",
	})
	if st != 403 {
		t.Fatalf("viewer translateDocumentVariant = %d, want 403", st)
	}
	st, _, _ = call("translateDocumentVariant", "POST", "/documents/"+archDocObj.DocumentId+"/ai/translate-variant", "aia-editor", "", "tv-key-0000000000002", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "zh-CN",
	})
	if st != 409 {
		t.Fatalf("archived space translateDocumentVariant = %d, want 409", st)
	}
	st, _, raw = call("translateDocumentVariant", "POST", "/documents/"+docObj.DocumentId+"/ai/translate-variant", "aia-editor", "", "tv-key-0000000000003", map[string]any{
		"sourceLocale": "en",
		"targetLocale": "zh-CN",
		"basis":        "working_copy",
	})
	if st != 202 || !strings.Contains(string(raw), `"queued"`) {
		t.Fatalf("authorized translateDocumentVariant = %d body=%s, want 202 queued", st, string(raw))
	}

	st, _, _ = call("applyAiJob", "POST", "/ai/jobs/aia-job-1/apply", "aia-viewer", `"wc-1"`, "", map[string]any{})
	if st != 403 {
		t.Fatalf("viewer applyAiJob = %d, want 403", st)
	}
	st, _, _ = call("applyAiJob", "POST", "/ai/jobs/aia-job-1/apply", "aia-editor", "", "", map[string]any{})
	if st != 428 {
		t.Fatalf("missing If-Match applyAiJob = %d, want 428", st)
	}
	st, _, raw = call("applyAiJob", "POST", "/ai/jobs/aia-job-1/apply", "aia-editor", `"wc-1"`, "", map[string]any{})
	if st != 409 || !strings.Contains(string(raw), `"AI_JOB_NOT_APPLICABLE"`) {
		t.Fatalf("applyAiJob without staged payload = %d body=%s, want 409 AI_JOB_NOT_APPLICABLE", st, string(raw))
	}

	// 9. Verify ai_usage_events recorded succeeded/failed/cancelled/rate_limited rows with ZERO prompt/generated text.
	// Allow brief settle for asynchronous cancelled usage write.
	deadline := time.Now().Add(2 * time.Second)
	var counts map[string]int
	for {
		counts = map[string]int{}
		rows, err := pool.Query(ctx, `SELECT status, count(*) FROM ai_usage_events WHERE organization_id = 'aia-org-a' GROUP BY status`)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var status string
			var cnt int
			if err := rows.Scan(&status, &cnt); err != nil {
				t.Fatal(err)
			}
			counts[status] = cnt
		}
		rows.Close()
		if counts["succeeded"] >= 4 && counts["failed"] >= 1 && counts["cancelled"] >= 1 && counts["rate_limited"] >= 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("missing expected ai_usage_events status counts: %+v", counts)
		}
		time.Sleep(25 * time.Millisecond)
	}

	// Verify zero-content invariant across both ai_usage_events and slog output.
	var leakedUsageRows int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM ai_usage_events
		WHERE organization_id = 'aia-org-a'
		  AND (COALESCE(error_code, '') ILIKE '%SENTINEL%' OR feature ILIKE '%SENTINEL%' OR model ILIKE '%SENTINEL%')`,
	).Scan(&leakedUsageRows); err != nil || leakedUsageRows != 0 {
		t.Fatalf("unexpected sentinel match in ai_usage_events: count=%d err=%v", leakedUsageRows, err)
	}
	for _, entry := range logCap.snapshot() {
		if strings.Contains(entry.Message, sentinelInstruction) || strings.Contains(entry.Message, sentinelGenerated) {
			t.Fatalf("sentinel text leaked in slog message: %+v", entry)
		}
		for k, v := range entry.Attrs {
			if strings.Contains(v, sentinelInstruction) || strings.Contains(v, sentinelGenerated) {
				t.Fatalf("sentinel text leaked in slog attr %s=%s", k, v)
			}
		}
	}
}
