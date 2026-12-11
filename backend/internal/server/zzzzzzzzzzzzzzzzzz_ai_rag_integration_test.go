package server

import (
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
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/search"
	"github.com/jacktea/DocFabric/backend/internal/storage"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

func TestAiRagAndHybridSearchIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for real PostgreSQL, HTTP, RustFS, Worker and Meilisearch")
	}
	endpoint := os.Getenv("DOCFABRIC_MEILISEARCH_URL")
	apiKey := os.Getenv("DOCFABRIC_MEILISEARCH_API_KEY")
	if endpoint == "" || apiKey == "" {
		t.Fatal("P9-T008 joint acceptance requires the pinned Meilisearch from pnpm core:integration")
	}

	ctx := context.Background()
	config, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["application_name"] = "p9-t008-rag-hybrid"
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	cfg, err := storage.LoadConfig(os.LookupEnv)
	if err != nil {
		t.Fatal(err)
	}
	store := storage.New(cfg)
	if err = store.EnsureBucket(ctx); err != nil {
		t.Fatal(err)
	}
	engine, err := search.NewMeili(search.MeiliConfig{Endpoint: endpoint, APIKey: apiKey})
	if err != nil {
		t.Fatal(err)
	}
	if err = engine.EnsureAdminIndex(ctx); err != nil {
		t.Fatal(err)
	}
	if err = engine.EnsureReaderIndex(ctx); err != nil {
		t.Fatal(err)
	}
	if err = engine.EnsureAdminChunkIndex(ctx); err != nil {
		t.Fatal(err)
	}
	if err = engine.EnsureReaderChunkIndex(ctx); err != nil {
		t.Fatal(err)
	}

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var value string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&value); e != nil {
			t.Fatal(e)
		}
		return value
	}

	exec(`INSERT INTO organizations(id, name) VALUES ('rag-org-a', 'RAG Org A'), ('rag-org-b', 'RAG Org B');
		INSERT INTO users(id, display_name) VALUES
			('rag-admin', 'RAG Admin'),
			('rag-editor', 'RAG Editor'),
			('rag-viewer', 'RAG Viewer'),
			('rag-outsider', 'RAG Outsider');
		INSERT INTO organization_memberships VALUES
			('rag-org-a', 'rag-admin', 'administrator'),
			('rag-org-a', 'rag-editor', 'viewer'),
			('rag-org-a', 'rag-viewer', 'viewer'),
			('rag-org-b', 'rag-outsider', 'administrator');
		INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES
			('rag-proj', 'rag-org-a', 'RAG Project', 'en', 'rag-v1');
		INSERT INTO project_memberships VALUES
			('rag-proj', 'rag-admin', 'administrator'),
			('rag-proj', 'rag-editor', 'editor'),
			('rag-proj', 'rag-viewer', 'viewer');
		INSERT INTO spaces(id, project_id, name) VALUES
			('rag-space-pub', 'rag-proj', 'Public Guides'),
			('rag-space-sec', 'rag-proj', 'Restricted Security')`)
	exec(`UPDATE spaces SET permission_mode = 'restricted' WHERE id = 'rag-space-sec'`)

	tokens := map[string]string{}
	for _, user := range []string{"rag-admin", "rag-editor", "rag-viewer", "rag-outsider"} {
		tok := "rag-joint-" + user + strings.Repeat("x", 36)
		tokens[user] = tok
		sum := sha256.Sum256([]byte(tok))
		exec(`INSERT INTO identity_credentials(token_hash, user_id, expires_at) VALUES($1, $2, clock_timestamp() + interval '1 day')`,
			hex.EncodeToString(sum[:]), user)
	}

	// Deterministic 384-d unit vector helper aligned to topic buckets:
	// topic 0: bearer token rotation / quorum
	// topic 1: secret vault / restricted
	// topic 2: orthogonal (zero overlap with topic 0/1)
	makeTopicVector := func(text string) []float32 {
		v := make([]float32, 384)
		lower := strings.ToLower(text)
		switch {
		case strings.Contains(lower, "zephyr") || strings.Contains(lower, "token") || strings.Contains(lower, "rotate") || strings.Contains(lower, "oauth"):
			v[0] = 0.99
			v[1] = 0.10
		case strings.Contains(lower, "obsidian") || strings.Contains(lower, "vault") || strings.Contains(lower, "secret"):
			v[2] = 0.99
			v[3] = 0.10
		case strings.Contains(lower, "cymbal") || strings.Contains(lower, "draft"):
			v[4] = 0.99
			v[5] = 0.10
		default:
			v[300] = 0.99
		}
		return v
	}

	const (
		sentinelRagPrompt = "SENTINEL_RAG_PROMPT_SECRET"
		sentinelRagAnswer = "SENTINEL_RAG_ANSWER_SECRET"
		secretDocNeedle   = "obsidianvault"
		docACLNeedle      = "copperanchor"
		draftOnlyNeedle   = "cymbaldraft"
	)

	var (
		embedShouldFail   atomic.Bool
		promptMu          sync.Mutex
		capturedChatUsers []string
		rewriteSeen       atomic.Bool
	)
	hangStarted := make(chan struct{}, 4)
	upstreamCancelled := make(chan struct{}, 4)

	mockOpenAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/embeddings":
			if embedShouldFail.Load() {
				http.Error(w, `{"error":{"message":"embedding upstream down"}}`, http.StatusServiceUnavailable)
				return
			}
			var req struct {
				Input any    `json:"input"`
				Model string `json:"model"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				http.Error(w, "bad json", http.StatusBadRequest)
				return
			}
			var inputs []string
			switch val := req.Input.(type) {
			case string:
				inputs = []string{val}
			case []any:
				for _, item := range val {
					if s, ok := item.(string); ok {
						inputs = append(inputs, s)
					}
				}
			}
			data := make([]map[string]any, 0, len(inputs))
			for idx, text := range inputs {
				data = append(data, map[string]any{
					"object":    "embedding",
					"index":     idx,
					"embedding": makeTopicVector(text),
				})
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"model": "text-embed-384",
				"data":  data,
				"usage": map[string]any{"prompt_tokens": 9 * max(len(inputs), 1), "total_tokens": 9 * max(len(inputs), 1)},
			})

		case "/v1/chat/completions":
			var req map[string]any
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				http.Error(w, "bad json", http.StatusBadRequest)
				return
			}
			streamFlag, _ := req["stream"].(bool)
			msgs, _ := req["messages"].([]any)
			var sysPrompt, userPrompt string
			if len(msgs) > 0 {
				if m, ok := msgs[0].(map[string]any); ok {
					sysPrompt, _ = m["content"].(string)
				}
			}
			if len(msgs) > 1 {
				// Take last user message
				for i := len(msgs) - 1; i >= 0; i-- {
					if m, ok := msgs[i].(map[string]any); ok {
						if rName, _ := m["role"].(string); rName == "user" {
							userPrompt, _ = m["content"].(string)
							break
						}
					}
				}
			}
			promptMu.Lock()
			capturedChatUsers = append(capturedChatUsers, userPrompt)
			promptMu.Unlock()

			// Non-streaming: probe or query rewrite
			if !streamFlag {
				if strings.Contains(sysPrompt, "Rewrite the latest user question") {
					rewriteSeen.Store(true)
					w.Header().Set("Content-Type", "application/json")
					_ = json.NewEncoder(w).Encode(map[string]any{
						"model": "rag-chat-model",
						"choices": []map[string]any{
							{"message": map[string]any{"content": "zephyrtoken rotation expiry"}, "finish_reason": "stop"},
						},
						"usage": map[string]any{"prompt_tokens": 14, "completion_tokens": 6, "total_tokens": 20},
					})
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"model": "rag-chat-model",
					"choices": []map[string]any{
						{"message": map[string]any{"content": "ok"}, "finish_reason": "stop"},
					},
				})
				return
			}

			// Streaming SSE responses
			if strings.Contains(userPrompt, "hang-rag-client-cancel") {
				w.Header().Set("Content-Type", "text/event-stream")
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte("data: {\"model\":\"rag-chat-model\",\"choices\":[{\"delta\":{\"content\":\"First chunk \"}}]}\n\n"))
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

			if strings.Contains(userPrompt, "trigger-llm-midstream-error") {
				w.Header().Set("Content-Type", "text/event-stream")
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte("data: {\"model\":\"rag-chat-model\",\"choices\":[{\"delta\":{\"content\":\"Partial \"}}]}\n\n"))
				if f, ok := w.(http.Flusher); ok {
					f.Flush()
				}
				_, _ = w.Write([]byte("data: {broken-json}\n\n"))
				return
			}

			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)

			var chunks []string
			switch {
			case strings.Contains(userPrompt, "force-llm-insufficient-evidence"):
				chunks = []string{"INSUFFICIENT_", "EVIDENCE: The indexed sources do not state a SLA window."}
			case strings.Contains(userPrompt, sentinelRagPrompt):
				chunks = []string{sentinelRagAnswer + " [1]."}
			case strings.Contains(userPrompt, "Action: "):
				chunks = []string{"Authoring output grounded in project knowledge."}
			default:
				chunks = []string{"To rotate your token, ", "use zephyrtoken rotation [1]."}
			}
			for _, c := range chunks {
				payload, _ := json.Marshal(map[string]any{
					"model": "rag-chat-model",
					"choices": []map[string]any{
						{"delta": map[string]any{"content": c}},
					},
				})
				_, _ = fmt.Fprintf(w, "data: %s\n\n", payload)
				if f, ok := w.(http.Flusher); ok {
					f.Flush()
				}
			}
			donePayload, _ := json.Marshal(map[string]any{
				"model": "rag-chat-model",
				"choices": []map[string]any{
					{"delta": map[string]any{}, "finish_reason": "stop"},
				},
				"usage": map[string]any{"prompt_tokens": 35, "completion_tokens": 15, "total_tokens": 50},
			})
			_, _ = fmt.Fprintf(w, "data: %s\n\n", donePayload)
			_, _ = w.Write([]byte("data: [DONE]\n\n"))

		default:
			http.NotFound(w, r)
		}
	}))
	defer mockOpenAI.Close()

	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(20 + i)
	}
	aiCfg := ai.EnvConfig{
		AllowLoopback:   true,
		AllowPrivate:    false,
		MaxRateLimitRPM: 60,
		RequestTimeout:  5 * time.Second,
		ProbeTimeout:    500 * time.Millisecond,
	}

	logCap := &capturingLogHandler{}

	chunkCfg := worker.ChunkProjectionConfig{
		EnvAI:     aiCfg,
		SecretKey: secretKey,
		Logger:    slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	buildHandler := worker.PublicationBuildHandler(pool, store)
	adminDocConsumer := worker.AdminSearchProjectionHandler(pool, engine, slog.New(slog.NewTextHandler(io.Discard, nil)))
	readerDocConsumer := worker.ReaderSearchProjectionHandler(pool, engine, slog.New(slog.NewTextHandler(io.Discard, nil)))
	routeDoc := worker.RouteCoreChange(buildHandler, adminDocConsumer, readerDocConsumer)
	adminChunkConsumer := worker.AdminChunkProjectionHandler(pool, engine, chunkCfg)
	readerChunkConsumer := worker.ReaderChunkProjectionHandler(pool, engine, chunkCfg)

	processEvents := func() {
		t.Helper()
		for round := 0; round < 100; round++ {
			rows, e := pool.Query(ctx, `SELECT id, project_id, event_type, aggregate_id, payload, occurred_at, available_at, attempts
				FROM outbox_events WHERE project_id='rag-proj' AND event_type='core.change.v1' AND processed_at IS NULL ORDER BY id`)
			if e != nil {
				t.Fatal(e)
			}
			var events []worker.Event
			for rows.Next() {
				var ev worker.Event
				if e = rows.Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload, &ev.OccurredAt, &ev.AvailableAt, &ev.Attempts); e != nil {
					rows.Close()
					t.Fatal(e)
				}
				events = append(events, ev)
			}
			if e = rows.Err(); e != nil {
				rows.Close()
				t.Fatal(e)
			}
			rows.Close()
			if len(events) == 0 {
				return
			}
			for _, ev := range events {
				if e = routeDoc(ctx, ev); e != nil {
					t.Fatalf("doc/build consumer failed on %s/%s: %v", ev.Type, ev.AggregateID, e)
				}
				if e = adminChunkConsumer(ctx, ev); e != nil {
					t.Fatalf("admin chunk consumer failed on %s/%s: %v", ev.Type, ev.AggregateID, e)
				}
				if e = readerChunkConsumer(ctx, ev); e != nil {
					t.Fatalf("reader chunk consumer failed on %s/%s: %v", ev.Type, ev.AggregateID, e)
				}
				exec(`UPDATE outbox_events SET processed_at=clock_timestamp() WHERE id=$1`, ev.ID)
			}
		}
		t.Fatal("outbox did not drain")
	}

	api := core.NewWithStorageAndSearch(pool, store, engine).
		WithIdentity(core.IdentityConfig{SecretKey: secretKey, SessionTTL: time.Hour}).
		WithAI(aiCfg).
		WithAILogger(slog.New(logCap))

	server := httptest.NewServer(NewRouter(pool, api))
	defer server.Close()

	keyCounter := 0
	doRaw := func(operation, user, method, path string, body any, headers map[string]string) (int, http.Header, []byte) {
		t.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		req, e := http.NewRequest(method, server.URL+"/api/v1"+path, bytes.NewReader(raw))
		if e != nil {
			t.Fatal(e)
		}
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if (method == "POST" || method == "PUT" || method == "PATCH") && !strings.Contains(path, "/ai/") {
			keyCounter++
			req.Header.Set("Idempotency-Key", fmt.Sprintf("rag-integration-key-%04d", keyCounter))
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		out, e := io.ReadAll(resp.Body)
		if e != nil {
			t.Fatal(e)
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
				capHdr := map[string]string{
					"content-type":  ct,
					"cache-control": resp.Header.Get("Cache-Control"),
				}
				if v := resp.Header.Get("ETag"); v != "" {
					capHdr["etag"] = v
				}
				if v := resp.Header.Get("WWW-Authenticate"); v != "" {
					capHdr["www-authenticate"] = v
				}
				if v := resp.Header.Get("Retry-After"); v != "" {
					capHdr["retry-after"] = v
				}
				if v := resp.Header.Get("X-RateLimit-Limit"); v != "" {
					capHdr["x-ratelimit-limit"] = v
				}
				if v := resp.Header.Get("X-RateLimit-Remaining"); v != "" {
					capHdr["x-ratelimit-remaining"] = v
				}
				if v := resp.Header.Get("X-RateLimit-Reset"); v != "" {
					capHdr["x-ratelimit-reset"] = v
				}
				capture, _ := json.Marshal(map[string]any{
					"suite":       "ai-rag-hybrid",
					"operationId": operation,
					"status":      resp.StatusCode,
					"input":       map[string]any{"headers": capHdr, "body": decoded},
				})
				t.Logf("LIVE_CONTRACT %s", capture)
			}
		}
		return resp.StatusCode, resp.Header, out
	}

	callJSON := func(operation, user, method, path string, body any, headers map[string]string) (int, http.Header, map[string]any) {
		t.Helper()
		st, hdr, raw := doRaw(operation, user, method, path, body, headers)
		var decoded map[string]any
		if e := json.Unmarshal(raw, &decoded); e != nil {
			t.Fatalf("%s %s (%d): invalid JSON %v body=%s", method, path, st, e, string(raw))
		}
		return st, hdr, decoded
	}

	denialShape := func(body map[string]any) {
		t.Helper()
		keys := make([]string, 0, len(body))
		for key := range body {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		if strings.Join(keys, ",") != "code,status,title,traceId,type" {
			t.Fatalf("denial body must be the five-field problem envelope, got %v", body)
		}
	}

	// ---- 1. Configure Organization AI Settings (Chat + Embedding d=384) & Project AI Settings ----
	_, orgTag, _ := callJSON("", "rag-admin", "GET", "/organizations/rag-org-a/ai/settings", nil, nil)
	st, _, orgSaved := callJSON("", "rag-admin", "PUT", "/organizations/rag-org-a/ai/settings", map[string]any{
		"enabled": true,
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockOpenAI.URL + "/v1",
			"model":        "rag-chat-model",
			"apiKey":       "sk-test-chat-rag",
		},
		"embedding": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockOpenAI.URL + "/v1",
			"model":        "text-embed-384",
			"apiKey":       "sk-test-embed-rag",
			"dimensions":   384,
		},
	}, map[string]string{"If-Match": orgTag.Get("ETag")})
	if st != 200 {
		t.Fatalf("save org ai settings = %d %v", st, orgSaved)
	}

	_, projAITag, _ := callJSON("", "rag-admin", "GET", "/projects/rag-proj/ai/settings", nil, nil)
	st, _, _ = callJSON("", "rag-admin", "PUT", "/projects/rag-proj/ai/settings", map[string]any{
		"authoringEnabled":          true,
		"knowledgeAssistantEnabled": true,
	}, map[string]string{"If-Match": projAITag.Get("ETag")})
	if st != 200 {
		t.Fatalf("save project ai settings = %d", st)
	}

	// ---- 2. Create documents across public space, document-custom-ACL, and restricted space ----
	makeKDoc := func(blockHeadingID, headingText, blockParaID, bodyText string) map[string]any {
		return map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []map[string]any{
				{
					"type":    "heading",
					"id":      blockHeadingID,
					"attrs":   map[string]any{"level": 2},
					"content": []map[string]any{{"type": "text", "text": headingText}},
				},
				{
					"type":    "paragraph",
					"id":      blockParaID,
					"content": []map[string]any{{"type": "text", "text": bodyText}},
				},
			},
		}
	}

	// Doc 1 (accessible to viewer, will be approved & published)
	st, _, d1Created := callJSON("", "rag-admin", "POST", "/spaces/rag-space-pub/documents", map[string]any{
		"locale":   "en",
		"title":    "Token Rotation Guide",
		"audience": "Public",
		"body":     makeKDoc("blk-h-rot", "Bearer Token Rotation", "blk-p-rot", "Always invoke zephyrtoken rotation every 24 hours before expiry."),
	}, nil)
	if st != 201 {
		t.Fatalf("create doc1 = %d %v", st, d1Created)
	}
	doc1 := d1Created["documentId"].(string)

	// Freeze, submit, approve Doc1 rev 1
	_, _, d1Draft := callJSON("", "rag-admin", "GET", "/documents/"+doc1+"/draft?locale=en", nil, nil)
	st, _, frozen1 := callJSON("", "rag-admin", "POST", "/documents/"+doc1+"/revisions?locale=en", map[string]any{
		"expectedWorkingCopyVersion": d1Draft["workingCopyVersion"],
		"expectedApprovedRevision":   d1Draft["approvedRevision"],
	}, nil)
	if st != 201 {
		t.Fatalf("freeze doc1 = %d", st)
	}
	rev1 := frozen1["revision"]
	_, edTag1, edState1 := callJSON("", "rag-admin", "GET", "/documents/"+doc1+"/editorial?locale=en", nil, nil)
	st, _, _ = callJSON("", "rag-admin", "POST", "/documents/"+doc1+"/editorial?locale=en", map[string]any{
		"action": "submit", "revision": rev1, "expectedApprovedRevision": edState1["approvedRevision"],
	}, map[string]string{"If-Match": edTag1.Get("ETag")})
	if st != 200 {
		t.Fatalf("submit doc1 = %d", st)
	}
	_, edTag2, edState2 := callJSON("", "rag-admin", "GET", "/documents/"+doc1+"/editorial?locale=en", nil, nil)
	st, _, _ = callJSON("", "rag-admin", "POST", "/documents/"+doc1+"/editorial?locale=en", map[string]any{
		"action": "approve", "revision": rev1, "expectedApprovedRevision": edState2["approvedRevision"], "reason": "p9-t008",
	}, map[string]string{"If-Match": edTag2.Get("ETag")})
	if st != 200 {
		t.Fatalf("approve doc1 = %d", st)
	}

	// Now create a LATER WorkingCopy edit on Doc1 that is NOT approved/published (must stay isolated from Reader index!)
	_, d1Tag2, d1Draft2 := callJSON("", "rag-admin", "GET", "/documents/"+doc1+"/draft?locale=en", nil, nil)
	st, _, _ = callJSON("", "rag-admin", "PUT", "/documents/"+doc1+"/draft?locale=en", map[string]any{
		"expectedApprovedRevision": d1Draft2["approvedRevision"],
		"title":                    "Token Rotation Guide",
		"audience":                 "Public",
		"body":                     makeKDoc("blk-h-rot", "Bearer Token Rotation", "blk-p-rot", "Always invoke zephyrtoken rotation every 24 hours. Draft-only "+draftOnlyNeedle+" note."),
	}, map[string]string{"If-Match": d1Tag2.Get("ETag")})
	if st != 200 {
		t.Fatalf("draft edit doc1 = %d", st)
	}

	// Doc 2 in rag-space-sec (custom space ACL -> rag-viewer forbidden)
	st, _, _ = callJSON("", "rag-admin", "POST", "/spaces/rag-space-sec/documents", map[string]any{
		"locale":   "en",
		"title":    "Restricted Vault Protocol",
		"audience": "Internal",
		"body":     makeKDoc("blk-h-sec", "Secret Vault", "blk-p-sec", "Internal master "+secretDocNeedle+" key resides in HSM."),
	}, nil)
	if st != 201 {
		t.Fatalf("create doc2 = %d", st)
	}

	// Doc 3 in rag-space-pub with custom document ACL -> rag-viewer forbidden at document granularity
	st, _, d3Created := callJSON("", "rag-admin", "POST", "/spaces/rag-space-pub/documents", map[string]any{
		"locale":   "en",
		"title":    "Hidden Document Policy",
		"audience": "Internal",
		"body":     makeKDoc("blk-h-docacl", "Custom ACL Doc", "blk-p-docacl", "Restricted document "+docACLNeedle+" procedure."),
	}, nil)
	if st != 201 {
		t.Fatalf("create doc3 = %d", st)
	}
	doc3 := d3Created["documentId"].(string)
	exec(`UPDATE documents SET permission_mode = 'custom' WHERE id = $1`, doc3)

	// FAQ entry in Project
	st, _, _ = callJSON("", "rag-editor", "POST", "/projects/rag-proj/faqs", map[string]any{
		"locale":   "en",
		"question": "How long are zephyrtoken sessions valid?",
		"audience": "Public",
		"answer":   makeKDoc("blk-faq-h", "Session TTL", "blk-faq-p", "Each zephyrtoken session lives for 1 hour."),
	}, nil)
	if st != 201 {
		t.Fatalf("create faq = %d", st)
	}

	// ---- 3. Create Public Site & Restricted Site, publish Doc1 (rev1), activate ----
	createAndActivateSite := func(name string, restricted bool) string {
		t.Helper()
		st, _, sCreated := callJSON("", "rag-admin", "POST", "/projects/rag-proj/sites", map[string]any{
			"name": name, "template": "help-center", "ownerUserId": "rag-admin",
		}, nil)
		if st != 201 {
			t.Fatalf("create site %s = %d", name, st)
		}
		siteID := sCreated["siteId"].(string)
		_, sHdr, sRead := callJSON("", "rag-admin", "GET", "/sites/"+siteID, nil, nil)
		draft := sRead["draft"].(map[string]any)
		draft["enabledLocales"] = []string{"en"}
		draft["missingLocalePolicy"] = "hide"
		draft["fallbackLocale"] = nil
		if restricted {
			draft["accessMode"] = "restricted"
		}
		st, _, _ = callJSON("", "rag-admin", "PUT", "/sites/"+siteID+"/draft", draft, map[string]string{"If-Match": sHdr.Get("ETag")})
		if st != 200 {
			t.Fatalf("save site draft = %d", st)
		}
		_, srcHdr, _ := callJSON("", "rag-admin", "GET", "/sites/"+siteID+"/sources", nil, nil)
		st, _, _ = callJSON("", "rag-admin", "PUT", "/sites/"+siteID+"/sources", map[string]any{
			"sources": []map[string]any{{"kind": "space", "label": "Public Guides", "spaceId": "rag-space-pub", "rootNodeId": nil}},
		}, map[string]string{"If-Match": srcHdr.Get("ETag")})
		if st != 200 {
			t.Fatalf("save site sources = %d", st)
		}
		st, _, pub := callJSON("", "rag-admin", "POST", "/sites/"+siteID+"/publications", map[string]any{}, nil)
		if st != 201 {
			t.Fatalf("create pub = %d", st)
		}
		pubID := pub["publicationId"].(string)
		st, _, bld := callJSON("", "rag-admin", "POST", "/sites/"+siteID+"/publications/"+pubID+"/builds", map[string]any{"retryOf": nil}, nil)
		if st != 201 {
			t.Fatalf("build pub = %d", st)
		}
		buildID := bld["buildId"].(string)
		processEvents()
		_, _, cmp := callJSON("", "rag-admin", "GET", "/sites/"+siteID+"/builds/"+buildID+"/activation", nil, nil)
		st, _, act := callJSON("", "rag-admin", "POST", "/sites/"+siteID+"/builds/"+buildID+"/activation", map[string]any{
			"confirmed": true, "comparisonToken": cmp["comparisonToken"],
		}, nil)
		if st != 201 {
			t.Fatalf("activate build = %d %v", st, act)
		}
		processEvents()
		_, sAITagInit, _ := callJSON("", "rag-admin", "GET", "/sites/"+siteID+"/ai/settings", nil, nil)
		st, _, _ = callJSON("", "rag-admin", "PUT", "/sites/"+siteID+"/ai/settings", map[string]any{
			"hybridSearchEnabled": true,
			"readerQaEnabled":     true,
			"rateLimitRpm":        30,
		}, map[string]string{"If-Match": sAITagInit.Get("ETag")})
		if st != 200 {
			t.Fatalf("init site ai settings %s = %d", siteID, st)
		}
		return siteID
	}

	publicSite := createAndActivateSite("RAG Public Center", false)
	restrictedSite := createAndActivateSite("RAG Restricted Center", true)

	// Reconcile chunks synchronously to ensure both indexes have vec_d384 chunk documents ready
	if _, _, skipped, rErr := worker.ReconcileAdminProjectChunks(ctx, pool, engine, chunkCfg, "rag-proj"); rErr != nil || skipped {
		t.Fatalf("ReconcileAdminProjectChunks skipped=%v err=%v", skipped, rErr)
	}
	if _, _, _, skipped, rErr := worker.ReconcileReaderSiteChunks(ctx, pool, engine, chunkCfg, publicSite); rErr != nil || skipped {
		t.Fatalf("ReconcileReaderSiteChunks(public) skipped=%v err=%v", skipped, rErr)
	}
	if _, _, _, skipped, rErr := worker.ReconcileReaderSiteChunks(ctx, pool, engine, chunkCfg, restrictedSite); rErr != nil || skipped {
		t.Fatalf("ReconcileReaderSiteChunks(restricted) skipped=%v err=%v", skipped, rErr)
	}

	// ---- 4. Hybrid Search (Admin & Reader) + Anchors + Physical Isolation + ACL Trimming ----
	st, _, adminHyb := callJSON("searchProject", "rag-admin", "GET", "/projects/rag-proj/search?q="+url.QueryEscape("zephyrtoken"), nil, nil)
	if st != 200 || adminHyb["searchMode"] != "hybrid" || adminHyb["total"].(float64) < 1 {
		t.Fatalf("admin hybrid search failed: st=%d body=%v", st, adminHyb)
	}
	adminItems := adminHyb["items"].([]any)
	// FAQ chunks are one-chunk-per-FAQ records with an intentionally empty
	// headingPath (spec §5.1), so ranking order decides whether the first hit is
	// a document chunk or a FAQ chunk. Pick the first anchored document hit and
	// assert the anchor pair there, while every hit still carries a blockId.
	var anchoredAdminItem map[string]any
	for _, raw := range adminItems {
		item, _ := raw.(map[string]any)
		if item == nil {
			continue
		}
		if item["blockId"] == nil || item["blockId"] == "" {
			t.Fatalf("expected non-empty blockId in admin hybrid hit, got %v", item)
		}
		if anchoredAdminItem != nil {
			continue
		}
		if hp, ok := item["headingPath"].([]any); ok && len(hp) > 0 && item["kind"] == "document" {
			anchoredAdminItem = item
		}
	}
	if anchoredAdminItem == nil {
		t.Fatalf("expected at least one admin document hybrid hit with a non-empty headingPath, got %v", adminItems)
	}

	// Cross-space & custom-doc ACL trimming for rag-viewer:
	// rag-admin sees both secretDocNeedle and docACLNeedle; rag-viewer NEVER sees rag-space-sec or doc3!
	containsForbiddenChunk := func(res map[string]any) bool {
		items, _ := res["items"].([]any)
		for _, raw := range items {
			it, _ := raw.(map[string]any)
			if it["spaceId"] == "rag-space-sec" || it["documentId"] == doc3 {
				return true
			}
			snip, _ := it["bodySnippet"].(string)
			if strings.Contains(snip, secretDocNeedle) || strings.Contains(snip, docACLNeedle) {
				return true
			}
		}
		return false
	}
	st, _, adminSec := callJSON("", "rag-admin", "GET", "/projects/rag-proj/search?q="+url.QueryEscape(secretDocNeedle), nil, nil)
	if st != 200 || !containsForbiddenChunk(adminSec) {
		t.Fatalf("admin should see restricted space doc: st=%d body=%v", st, adminSec)
	}
	st, _, viewerSec := callJSON("", "rag-viewer", "GET", "/projects/rag-proj/search?q="+url.QueryEscape(secretDocNeedle), nil, nil)
	if st != 200 || containsForbiddenChunk(viewerSec) {
		t.Fatalf("viewer leaked restricted space doc: st=%d body=%v", st, viewerSec)
	}
	st, _, viewerDocACL := callJSON("", "rag-viewer", "GET", "/projects/rag-proj/search?q="+url.QueryEscape(docACLNeedle), nil, nil)
	if st != 200 || containsForbiddenChunk(viewerDocACL) {
		t.Fatalf("viewer leaked custom-ACL doc: st=%d body=%v", st, viewerDocACL)
	}

	// Reader hybrid search on public site: sees published Doc1 rev1 with blockId/headingPath, NEVER sees WorkingCopy draftOnlyNeedle or doc2/doc3!
	st, _, pubHyb := callJSON("searchSite", "", "GET", "/public/sites/"+publicSite+"/search?q="+url.QueryEscape("zephyrtoken"), nil, nil)
	if st != 200 || pubHyb["searchMode"] != "hybrid" || pubHyb["total"].(float64) != 1 {
		t.Fatalf("public site hybrid search failed: st=%d body=%v", st, pubHyb)
	}
	firstPubItem := pubHyb["items"].([]any)[0].(map[string]any)
	if firstPubItem["blockId"] != "blk-p-rot" && firstPubItem["blockId"] != "blk-h-rot" {
		t.Fatalf("unexpected public site hit blockId: %v", firstPubItem["blockId"])
	}
	st, _, pubDraftLeak := callJSON("", "", "GET", "/public/sites/"+publicSite+"/search?q="+url.QueryEscape(draftOnlyNeedle), nil, nil)
	if st != 200 || strings.Contains(fmt.Sprint(pubDraftLeak["items"]), draftOnlyNeedle) {
		t.Fatalf("reader search leaked WorkingCopy draft needle! body=%v", pubDraftLeak)
	}

	// ---- 5. Smooth Fallback to BM25 (keyword_fallback) when Embedding Upstream Fails ----
	embedShouldFail.Store(true)
	st, _, adminFallback := callJSON("searchProject", "rag-admin", "GET", "/projects/rag-proj/search?q="+url.QueryEscape("zephyrtoken"), nil, nil)
	if st != 200 || adminFallback["searchMode"] != "keyword_fallback" || adminFallback["total"].(float64) < 1 {
		t.Fatalf("admin fallback failed: st=%d body=%v", st, adminFallback)
	}
	st, _, viewerSecFallback := callJSON("", "rag-viewer", "GET", "/projects/rag-proj/search?q="+url.QueryEscape(secretDocNeedle), nil, nil)
	if st != 200 || viewerSecFallback["total"].(float64) != 0 {
		t.Fatalf("viewer fallback leaked restricted space doc: st=%d body=%v", st, viewerSecFallback)
	}
	st, _, pubFallback := callJSON("searchSite", "", "GET", "/public/sites/"+publicSite+"/search?q="+url.QueryEscape("zephyrtoken"), nil, nil)
	if st != 200 || pubFallback["searchMode"] != "keyword_fallback" || pubFallback["total"].(float64) != 1 {
		t.Fatalf("reader fallback failed: st=%d body=%v", st, pubFallback)
	}
	st, _, pubDraftFallback := callJSON("", "", "GET", "/public/sites/"+publicSite+"/search?q="+url.QueryEscape(draftOnlyNeedle), nil, nil)
	if st != 200 || pubDraftFallback["total"].(float64) != 0 {
		t.Fatalf("reader fallback leaked WorkingCopy draft needle: st=%d body=%v", st, pubDraftFallback)
	}
	embedShouldFail.Store(false)

	// ---- 6. Admin Grounded RAG SSE (askProjectAi): Multi-turn Rewrite, Citations, Zero-Content Usage, ACL Trimming, Refusal ----
	st, hdr, askAdminRaw := doRaw("askProjectAi", "rag-admin", "POST", "/projects/rag-proj/ai/ask", map[string]any{
		"query":  sentinelRagPrompt,
		"locale": "en",
		"history": []map[string]any{
			{"role": "user", "content": "Tell me about zephyrtoken"},
			{"role": "assistant", "content": "It is used for API authentication."},
		},
	}, nil)
	if st != 200 || !strings.HasPrefix(hdr.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("askProjectAi 200 SSE failed: st=%d hdr=%v body=%s", st, hdr, string(askAdminRaw))
	}
	if !rewriteSeen.Load() {
		t.Fatal("expected multi-turn history to trigger query rewrite")
	}
	frames := parseSSEFrames(t, string(askAdminRaw))
	var gotCit, gotDone bool
	for _, f := range frames {
		if f.Event == "citations" {
			gotCit = true
			cits, _ := f.Data["citations"].([]any)
			if len(cits) == 0 {
				t.Fatalf("expected non-empty citations frame: %v", f.Data)
			}
		}
		if f.Event == "done" {
			gotDone = true
			if f.Data["finishReason"] != "stop" {
				t.Fatalf("expected finishReason=stop, got %v", f.Data)
			}
		}
	}
	if !gotCit || !gotDone {
		t.Fatalf("expected citations+done in askProjectAi SSE, got %v", frames)
	}

	// Admin RAG ACL Trimming: rag-viewer asking about secretDocNeedle / docACLNeedle must NOT retrieve forbidden doc/space -> grounded_refusal + 0 citations!
	st, _, viewerSecretAskRaw := doRaw("askProjectAi", "rag-viewer", "POST", "/projects/rag-proj/ai/ask", map[string]any{
		"query":  secretDocNeedle + " vault key",
		"locale": "en",
	}, nil)
	if st != 200 {
		t.Fatalf("viewer ask status = %d", st)
	}
	viewerFrames := parseSSEFrames(t, string(viewerSecretAskRaw))
	for _, f := range viewerFrames {
		if f.Event == "citations" {
			t.Fatalf("ACL violation: viewer received citations for restricted space! %v", f.Data)
		}
		if f.Event == "done" && f.Data["finishReason"] != "grounded_refusal" {
			t.Fatalf("expected grounded_refusal for viewer on restricted topic, got %v", f.Data)
		}
	}

	// LLM INSUFFICIENT_EVIDENCE: sentinel prefix triggers grounded_refusal + drops citations
	st, _, llmRefusalRaw := doRaw("askProjectAi", "rag-admin", "POST", "/projects/rag-proj/ai/ask", map[string]any{
		"query":  "zephyrtoken force-llm-insufficient-evidence",
		"locale": "en",
	}, nil)
	if st != 200 {
		t.Fatalf("llm refusal status = %d", st)
	}
	for _, f := range parseSSEFrames(t, string(llmRefusalRaw)) {
		if f.Event == "citations" {
			t.Fatalf("grounded_refusal must NOT emit citations frame: %v", f.Data)
		}
		if f.Event == "done" && f.Data["finishReason"] != "grounded_refusal" {
			t.Fatalf("expected grounded_refusal on INSUFFICIENT_EVIDENCE prefix, got %v", f.Data)
		}
	}

	// Validation & permission failures for askProjectAi
	st, _, _ = callJSON("askProjectAi", "rag-admin", "POST", "/projects/rag-proj/ai/ask", map[string]any{
		"query": strings.Repeat("x", 1001),
	}, nil)
	if st != 422 {
		t.Fatalf("expected 422 on query>1000 runes, got %d", st)
	}
	st, _, _ = callJSON("askProjectAi", "rag-outsider", "POST", "/projects/rag-proj/ai/ask", map[string]any{
		"query": "hello",
	}, nil)
	if st != 403 && st != 404 {
		t.Fatalf("expected 403/404 for outsider askProjectAi, got %d", st)
	}

	// ---- 7. Public & Restricted Site Grounded RAG SSE (askPublicSiteAi) + 401/403 Zero-Leakage + 429 + Retry-After ----
	// Configure strict site rate limit (RPM = 2) on publicSite
	_, sAITag, _ := callJSON("", "rag-admin", "GET", "/sites/"+publicSite+"/ai/settings", nil, nil)
	st, _, _ = callJSON("", "rag-admin", "PUT", "/sites/"+publicSite+"/ai/settings", map[string]any{
		"hybridSearchEnabled": true,
		"readerQaEnabled":     true,
		"rateLimitRpm":        2,
	}, map[string]string{"If-Match": sAITag.Get("ETag")})
	if st != 200 {
		t.Fatalf("save public site ai settings = %d", st)
	}
	_, rsAITag, _ := callJSON("", "rag-admin", "GET", "/sites/"+restrictedSite+"/ai/settings", nil, nil)
	st, _, _ = callJSON("", "rag-admin", "PUT", "/sites/"+restrictedSite+"/ai/settings", map[string]any{
		"hybridSearchEnabled": true,
		"readerQaEnabled":     true,
		"rateLimitRpm":        30,
	}, map[string]string{"If-Match": rsAITag.Get("ETag")})
	if st != 200 {
		t.Fatalf("save restricted site ai settings = %d", st)
	}

	// Public anonymous ask -> 200 SSE with route & #blockId citation!
	st, _, pubAskRaw := doRaw("askPublicSiteAi", "", "POST", "/public/sites/"+publicSite+"/ai/ask", map[string]any{
		"query":              "How do I rotate zephyrtoken?",
		"locale":             "en",
		"anonymousSessionId": "anon_reader_session_0001",
	}, nil)
	if st != 200 {
		t.Fatalf("public site ask = %d body=%s", st, string(pubAskRaw))
	}
	var sawPubCit, sawPubRoute, sawPubBlock bool
	for _, f := range parseSSEFrames(t, string(pubAskRaw)) {
		if f.Event == "citations" {
			sawPubCit = true
			for _, rawC := range f.Data["citations"].([]any) {
				c := rawC.(map[string]any)
				if r, _ := c["route"].(string); r != "" {
					sawPubRoute = true
				}
				if b, _ := c["blockId"].(string); b != "" {
					sawPubBlock = true
				}
			}
		}
	}
	if !sawPubCit || !sawPubRoute || !sawPubBlock {
		t.Fatalf("public ask missing citation route/blockId: cit=%v route=%v block=%v raw=%s", sawPubCit, sawPubRoute, sawPubBlock, string(pubAskRaw))
	}

	// Public ask for WorkingCopy-only draft needle -> grounded_refusal (physical isolation)!
	st, _, pubRefusalRaw := doRaw("askPublicSiteAi", "", "POST", "/public/sites/"+publicSite+"/ai/ask", map[string]any{
		"query":              draftOnlyNeedle + " unpublished",
		"locale":             "en",
		"anonymousSessionId": "anon_reader_session_0001",
	}, nil)
	if st != 200 {
		t.Fatalf("public refusal ask = %d", st)
	}
	for _, f := range parseSSEFrames(t, string(pubRefusalRaw)) {
		if f.Event == "citations" {
			t.Fatalf("public ask leaked draft citations! %v", f.Data)
		}
		if f.Event == "done" && f.Data["finishReason"] != "grounded_refusal" {
			t.Fatalf("expected grounded_refusal on draft-only topic, got %v", f.Data)
		}
	}

	// 3rd request on publicSite with same anonymousSessionId exceeds rateLimitRpm=2 -> 429 + Retry-After!
	st, rlHdr, rlBody := callJSON("askPublicSiteAi", "", "POST", "/public/sites/"+publicSite+"/ai/ask", map[string]any{
		"query":              "zephyrtoken rate limit check",
		"locale":             "en",
		"anonymousSessionId": "anon_reader_session_0001",
	}, nil)
	if st != 429 || rlBody["code"] != "AI_RATE_LIMITED" || rlHdr.Get("Retry-After") == "" {
		t.Fatalf("expected 429 AI_RATE_LIMITED + Retry-After, got st=%d hdr=%v body=%v", st, rlHdr, rlBody)
	}

	// Validation error (422) on askPublicSiteAi
	st, _, _ = callJSON("askPublicSiteAi", "", "POST", "/public/sites/"+publicSite+"/ai/ask", map[string]any{
		"query": "",
	}, nil)
	if st != 422 {
		t.Fatalf("expected 422 on empty public query, got %d", st)
	}

	// Restricted site real-time 401/403 zero-leakage (both searchSite and askPublicSiteAi)
	st, hdr401, body401 := callJSON("searchSite", "", "GET", "/public/sites/"+restrictedSite+"/search?q=zephyrtoken", nil, nil)
	if st != 401 || hdr401.Get("WWW-Authenticate") == "" {
		t.Fatalf("expected 401 on anonymous restricted search, got %d hdr=%v", st, hdr401)
	}
	denialShape(body401)

	st, hdrAsk401, bodyAsk401 := callJSON("askPublicSiteAi", "", "POST", "/public/sites/"+restrictedSite+"/ai/ask", map[string]any{
		"query": "zephyrtoken",
	}, nil)
	if st != 401 || hdrAsk401.Get("WWW-Authenticate") == "" {
		t.Fatalf("expected 401 on anonymous restricted ask, got %d hdr=%v", st, hdrAsk401)
	}
	denialShape(bodyAsk401)

	st, _, body403 := callJSON("searchSite", "rag-outsider", "GET", "/public/sites/"+restrictedSite+"/search?q=zephyrtoken", nil, nil)
	if st != 403 {
		t.Fatalf("expected 403 on outsider restricted search, got %d", st)
	}
	denialShape(body403)

	st, _, bodyAsk403 := callJSON("askPublicSiteAi", "rag-outsider", "POST", "/public/sites/"+restrictedSite+"/ai/ask", map[string]any{
		"query": "zephyrtoken",
	}, nil)
	if st != 403 {
		t.Fatalf("expected 403 on outsider restricted ask, got %d", st)
	}
	denialShape(bodyAsk403)

	// ---- 8. AuthoringContextProvider Real Knowledge Base Integration (useProjectKnowledge: true) ----
	promptMu.Lock()
	capturedChatUsers = nil
	promptMu.Unlock()

	st, hdrAuth, authRaw := doRaw("", "rag-viewer", "POST", "/projects/rag-proj/ai/authoring/stream", map[string]any{
		"targetType":          "document",
		"entityId":            doc1,
		"locale":              "en",
		"action":              "draft",
		"instruction":         "Explain zephyrtoken rotation and check " + secretDocNeedle,
		"useProjectKnowledge": true,
	}, nil)
	if st == 403 {
		// viewer cannot edit, use rag-editor (who also has no grant on rag-space-sec!)
		st, hdrAuth, authRaw = doRaw("", "rag-editor", "POST", "/projects/rag-proj/ai/authoring/stream", map[string]any{
			"targetType":          "document",
			"entityId":            doc1,
			"locale":              "en",
			"action":              "draft",
			"instruction":         "Explain zephyrtoken rotation and check " + secretDocNeedle,
			"useProjectKnowledge": true,
		}, nil)
	}
	if st != 200 || !strings.HasPrefix(hdrAuth.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("authoring stream with knowledge failed: st=%d body=%s", st, string(authRaw))
	}
	var authHasCit, authKnowledgeOK bool
	for _, f := range parseSSEFrames(t, string(authRaw)) {
		if f.Event == "citations" && len(f.Data["citations"].([]any)) > 0 {
			authHasCit = true
		}
		if f.Event == "done" {
			if cm, ok := f.Data["contextMeta"].(map[string]any); ok {
				if ka, _ := cm["knowledgeAvailable"].(bool); ka {
					authKnowledgeOK = true
				}
			}
		}
	}
	if !authHasCit || !authKnowledgeOK {
		t.Fatalf("authoring knowledge not active: cit=%v ka=%v raw=%s", authHasCit, authKnowledgeOK, string(authRaw))
	}
	promptMu.Lock()
	joinedPrompts := strings.Join(capturedChatUsers, "\n")
	promptMu.Unlock()
	if !strings.Contains(joinedPrompts, "<<<PROJECT_KNOWLEDGE>>>") {
		t.Fatal("authoring prompt missing <<<PROJECT_KNOWLEDGE>>> injected by AuthoringContextProvider")
	}
	if strings.Contains(joinedPrompts, "Internal master "+secretDocNeedle) || strings.Contains(joinedPrompts, docACLNeedle) {
		t.Fatalf("authoring knowledge leaked forbidden space/doc chunk into LLM prompt! %s", joinedPrompts)
	}

	// ---- 9. Client Cancel During Streaming & Midstream Error ----
	cancelCtx, cancelFn := context.WithCancel(context.Background())
	reqCancel, _ := http.NewRequestWithContext(cancelCtx, http.MethodPost,
		server.URL+"/api/v1/projects/rag-proj/ai/ask",
		strings.NewReader(`{"query":"hang-rag-client-cancel"}`))
	reqCancel.Header.Set("Authorization", "Bearer "+tokens["rag-admin"])
	reqCancel.Header.Set("Content-Type", "application/json")
	cancelResp, err := http.DefaultClient.Do(reqCancel)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-hangStarted:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for hang stream to start")
	}
	cancelFn()
	_ = cancelResp.Body.Close()
	select {
	case <-upstreamCancelled:
	case <-time.After(3 * time.Second):
		t.Fatal("upstream was not cancelled when RAG client disconnected")
	}

	st, _, midErrRaw := doRaw("", "rag-admin", "POST", "/projects/rag-proj/ai/ask", map[string]any{
		"query": "trigger-llm-midstream-error",
	}, nil)
	if st != 200 {
		t.Fatalf("midstream error initial status = %d", st)
	}
	var sawSSEErr bool
	for _, f := range parseSSEFrames(t, string(midErrRaw)) {
		if f.Event == "error" && f.Data["code"] == "AI_UNAVAILABLE" {
			sawSSEErr = true
		}
	}
	if !sawSSEErr {
		t.Fatalf("expected SSE error event on midstream failure, got %s", string(midErrRaw))
	}

	// ---- 10. Zero-Content Audit Telemetry & Log Sentinel Checks ----
	ragUsageRows := scalar(`SELECT count(*) FROM ai_usage_events WHERE organization_id='rag-org-a' AND feature IN ('rag_admin','rag_reader','rag_embedding','search_embedding','authoring_embedding')`)
	if ragUsageRows == "0" {
		t.Fatal("expected non-zero ai_usage_events rows for RAG/search/authoring embedding")
	}
	// Verify session_hash on rag_reader rows is sha256 hex (64 hex chars), never raw anonymousSessionId
	rawAnonCount := scalar(`SELECT count(*) FROM ai_usage_events WHERE organization_id='rag-org-a' AND session_hash LIKE '%anon_reader%'`)
	if rawAnonCount != "0" {
		t.Fatalf("session_hash leaked raw anonymousSessionId! count=%s", rawAnonCount)
	}
	for _, entry := range logCap.snapshot() {
		line := entry.Message + " " + fmt.Sprint(entry.Attrs)
		if strings.Contains(line, sentinelRagPrompt) || strings.Contains(line, sentinelRagAnswer) {
			t.Fatalf("AI log entry leaked prompt/answer content! %s", line)
		}
	}
}
