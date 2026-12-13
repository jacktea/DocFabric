package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func TestClassifyTranslationError(t *testing.T) {
	cases := []struct {
		name      string
		err       error
		retryable bool
	}{
		{
			name:      "upstream 503",
			err:       &ai.UpstreamError{StatusCode: 503, DiagnosticCode: "UPSTREAM_ERROR", Message: "busy"},
			retryable: true,
		},
		{
			name:      "upstream 429",
			err:       &ai.UpstreamError{StatusCode: 429, DiagnosticCode: "RATE_LIMITED", Message: "slow down"},
			retryable: true,
		},
		{
			name:      "timeout",
			err:       &ai.UpstreamError{DiagnosticCode: "TIMEOUT", Message: "timed out"},
			retryable: true,
		},
		{
			name:      "auth failed",
			err:       &ai.UpstreamError{StatusCode: 401, DiagnosticCode: "AUTH_FAILED", Message: "bad key"},
			retryable: false,
		},
		{
			name:      "ssrf blocked",
			err:       &ai.UpstreamError{DiagnosticCode: "SSRF_BLOCKED", Message: "blocked"},
			retryable: false,
		},
	}
	for _, tc := range cases {
		_, _, got := classifyTranslationError(tc.err)
		if got != tc.retryable {
			t.Errorf("%s: retryable=%v, want %v", tc.name, got, tc.retryable)
		}
	}
}

func TestLoadConfigOptionalAIAndSecretKey(t *testing.T) {
	hexKey := "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
	cfg, err := LoadConfig(env(
		"PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key",
		"DOCFABRIC_OIDC_SECRET_KEY", hexKey,
		"DOCFABRIC_AI_ALLOW_LOOPBACK", "true",
		"DOCFABRIC_AI_CHAT_BASE_URL", "http://127.0.0.1:11434/v1",
		"DOCFABRIC_AI_CHAT_MODEL", "qwen2.5",
	))
	if err != nil {
		t.Fatalf("LoadConfig failed: %v", err)
	}
	if len(cfg.OIDCSecretKey) != 32 {
		t.Fatalf("OIDCSecretKey len = %d, want 32", len(cfg.OIDCSecretKey))
	}
	if !cfg.AI.AllowLoopback || !cfg.AI.Chat.Configured() {
		t.Fatalf("expected AI env config loaded: %+v", cfg.AI)
	}
	if _, err := LoadConfig(env(
		"PGHOST", "db.local", "PGUSER", "postgres", "PGDATABASE", "docfabric",
		"DOCFABRIC_MEILISEARCH_URL", "http://127.0.0.1:7700", "DOCFABRIC_MEILISEARCH_API_KEY", "smoke-key",
		"DOCFABRIC_OIDC_SECRET_KEY", "invalid-key",
	)); err == nil {
		t.Fatalf("expected invalid DOCFABRIC_OIDC_SECRET_KEY to fail")
	}
}

func seedAIJobFixture(t *testing.T, pool *pgxpool.Pool, prefix, chatURL string, secretKey []byte, existingTargetLocale string) (docID string, orgID string, projID string) {
	t.Helper()
	ctx := context.Background()
	orgID = prefix + "-org"
	projID = prefix + "-proj"
	userID := prefix + "-usr"
	spaceID := prefix + "-spc"
	docID = prefix + "-doc"

	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `UPDATE outbox_events SET processed_at = COALESCE(processed_at, clock_timestamp()) WHERE project_id = $1 AND event_type = 'core.change.v1'`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM outbox_events WHERE project_id = $1 AND event_type <> 'core.change.v1'`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM ai_usage_events WHERE organization_id = $1`, orgID)
		_, _ = pool.Exec(ctx, `DELETE FROM ai_jobs WHERE organization_id = $1`, orgID)
		_, _ = pool.Exec(ctx, `DELETE FROM space_nodes WHERE space_id = $1`, spaceID)
		_, _ = pool.Exec(ctx, `DELETE FROM document_working_copies WHERE document_id = $1`, docID)
		_, _ = pool.Exec(ctx, `DELETE FROM document_revisions WHERE document_id = $1`, docID)
		_, _ = pool.Exec(ctx, `DELETE FROM document_variants WHERE document_id = $1`, docID)
		_, _ = pool.Exec(ctx, `DELETE FROM documents WHERE id = $1`, docID)
		_, _ = pool.Exec(ctx, `DELETE FROM spaces WHERE id = $1`, spaceID)
		_, _ = pool.Exec(ctx, `DELETE FROM project_ai_settings WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM project_memberships WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM projects WHERE id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM organization_ai_settings WHERE organization_id = $1`, orgID)
		_, _ = pool.Exec(ctx, `DELETE FROM organization_memberships WHERE organization_id = $1`, orgID)
		_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id = $1`, userID)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id = $1`, orgID)
	})

	mustExec := func(sql string, args ...any) {
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("seed sql failed (%s): %v", sql, err)
		}
	}

	mustExec(`INSERT INTO organizations (id, name) VALUES ($1, $2)`, orgID, prefix)
	mustExec(`INSERT INTO users (id, display_name) VALUES ($1, $2)`, userID, "Worker Tester")
	mustExec(`INSERT INTO organization_memberships (organization_id, user_id, role) VALUES ($1, $2, 'administrator')`, orgID, userID)

	sealedKey, err := ai.SealSecret(secretKey, "mock-worker-key")
	if err != nil {
		t.Fatal(err)
	}
	chatCfg, _ := json.Marshal(map[string]any{
		"providerType": "openai_compatible",
		"baseUrl":      chatURL + "/v1",
		"model":        "mock-worker-translate",
	})
	mustExec(`INSERT INTO organization_ai_settings (organization_id, enabled, chat_config, chat_api_key_encrypted, metadata_version) VALUES ($1, true, $2::jsonb, $3, 'v1')`,
		orgID, string(chatCfg), []byte(sealedKey))

	mustExec(`INSERT INTO projects (id, organization_id, name, default_locale, metadata_version) VALUES ($1, $2, $3, 'en', 'p1')`, projID, orgID, prefix)
	mustExec(`INSERT INTO project_memberships (project_id, user_id, role) VALUES ($1, $2, 'editor')`, projID, userID)
	mustExec(`INSERT INTO project_ai_settings (project_id, authoring_enabled, knowledge_assistant_enabled, metadata_version) VALUES ($1, true, false, 'pa1')`, projID)
	mustExec(`INSERT INTO spaces (id, project_id, name) VALUES ($1, $2, 'Docs')`, spaceID, projID)
	mustExec(`INSERT INTO documents (id, project_id, space_id, metadata_version, slug) VALUES ($1, $2, $3, 'd1', 'guide')`, docID, projID, spaceID)
	mustExec(`INSERT INTO space_nodes (id, space_id, kind, parent_node_id, position, document_id, metadata_version) VALUES ($1, $2, 'document', NULL, 1, $1, 'n1')`, docID, spaceID)

	sourceKDoc := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h1",
				"attrs":   map[string]any{"level": 1},
				"content": []any{map[string]any{"type": "text", "text": "Install Guide"}},
			},
			map[string]any{
				"type":  "codeBlock",
				"id":    "cb1",
				"attrs": map[string]any{"language": "bash"},
				"content": []any{
					map[string]any{"type": "text", "text": "echo \"keep verbatim\""},
				},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "p1",
				"content": []any{map[string]any{"type": "text", "text": "Run the setup script."}},
			},
		},
	}
	kdocBytes, _ := json.Marshal(sourceKDoc)
	mustExec(`INSERT INTO document_variants (document_id, locale) VALUES ($1, 'en')`, docID)
	mustExec(`INSERT INTO document_working_copies (document_id, locale, version, title, audience, body) VALUES ($1, 'en', 'wc_en_1', 'Install Guide', 'Customer', $2::jsonb)`,
		docID, string(kdocBytes))

	if existingTargetLocale != "" {
		existingBody, _ := json.Marshal(map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{
					"type":    "paragraph",
					"id":      "orig_p1",
					"content": []any{map[string]any{"type": "text", "text": "Original draft content"}},
				},
			},
		})
		mustExec(`INSERT INTO document_variants (document_id, locale) VALUES ($1, $2)`, docID, existingTargetLocale)
		mustExec(`INSERT INTO document_working_copies (document_id, locale, version, title, audience, body) VALUES ($1, $2, 'wc_target_1', 'Original Draft Title', 'Public', $3::jsonb)`,
			docID, existingTargetLocale, string(existingBody))
	}
	return docID, orgID, projID
}

func enqueueWorkerAIJob(t *testing.T, pool *pgxpool.Pool, jobID, orgID, projID, docID, srcLocale, targetLocale string) {
	t.Helper()
	ctx := context.Background()
	inputJSON, _ := json.Marshal(map[string]any{
		"sourceLocale": srcLocale,
		"targetLocale": targetLocale,
		"basis":        "working_copy",
	})
	if _, err := pool.Exec(ctx, `
		INSERT INTO ai_jobs (id, organization_id, project_id, created_by_user_id, job_type, status, target_kind, target_id, input_payload, progress_current, progress_total, max_attempts)
		VALUES ($1, $2, $3, $4, 'translate_variant', 'queued', 'document_variant', $5, $6::jsonb, 0, 1, 3)`,
		jobID, orgID, projID, orgID[:len(orgID)-4]+"-usr", docID, string(inputJSON)); err != nil {
		t.Fatalf("insert ai_job: %v", err)
	}
	outboxPayload, _ := json.Marshal(map[string]any{"jobId": jobID, "jobType": "translate_variant"})
	if _, err := pool.Exec(ctx, `
		INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload)
		VALUES ($1, $2, $3, $4, $5::jsonb)`,
		"evt-"+jobID, projID, AIJobEventType, jobID, string(outboxPayload)); err != nil {
		t.Fatalf("insert outbox_event: %v", err)
	}
}

func TestAIJobTranslateVariantCreatesDraftVariant(t *testing.T) {
	pool := requireDatabase(t)
	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(i + 1)
	}
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer mock-worker-key" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var input struct {
			TargetLocale string               `json:"targetLocale"`
			Items        []ai.TranslationUnit `json:"items"`
		}
		_ = json.Unmarshal([]byte(req.Messages[1].Content), &input)
		out := map[string]string{}
		for _, item := range input.Items {
			out[item.ID] = "[" + input.TargetLocale + "] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "mock-worker-translate",
			"choices": []map[string]any{{"message": map[string]string{"content": string(raw)}, "finish_reason": "stop"}},
			"usage":   map[string]int{"prompt_tokens": 11, "completion_tokens": 9, "total_tokens": 20},
		})
	}))
	defer mockLLM.Close()

	docID, orgID, projID := seedAIJobFixture(t, pool, "aiwnew", mockLLM.URL, secretKey, "")
	jobID := "aij_w_new_1"
	enqueueWorkerAIJob(t, pool, jobID, orgID, projID, docID, "en", "zh-CN")

	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 5 * time.Second, ProbeTimeout: time.Second}
	w := New(pool, testConfig(), NewLogger("error"), map[string]Handler{
		AIJobEventType: AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey, RetryBackoff: 10 * time.Millisecond}),
	})
	claimed, err := w.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("ProcessOne failed: claimed=%v err=%v", claimed, err)
	}

	var status string
	var progCur, progTot int
	var appliedAt *time.Time
	if err := pool.QueryRow(context.Background(), `SELECT status, progress_current, progress_total, applied_at FROM ai_jobs WHERE id = $1`, jobID).
		Scan(&status, &progCur, &progTot, &appliedAt); err != nil {
		t.Fatal(err)
	}
	if status != "succeeded" || progCur != progTot || progTot < 1 || appliedAt == nil {
		t.Fatalf("unexpected job state: status=%s progress=%d/%d appliedAt=%v", status, progCur, progTot, appliedAt)
	}

	var edState, title, audience string
	var bodyBytes []byte
	if err := pool.QueryRow(context.Background(), `
		SELECT v.editorial_state::text, w.title, w.audience::text, w.body
		FROM document_variants v
		JOIN document_working_copies w USING (document_id, locale)
		WHERE v.document_id = $1 AND v.locale = 'zh-CN'`, docID,
	).Scan(&edState, &title, &audience, &bodyBytes); err != nil {
		t.Fatalf("expected created zh-CN draft: %v", err)
	}
	if edState != "draft" || title != "[zh-CN] Install Guide" || audience != "Customer" {
		t.Fatalf("unexpected created draft metadata: state=%s title=%q audience=%s", edState, title, audience)
	}
	var bodyDoc map[string]any
	_ = json.Unmarshal(bodyBytes, &bodyDoc)
	if verdict, issues := kdoc.NewFormal().Validate(bodyDoc); verdict != kdoc.VerdictValid {
		t.Fatalf("created body invalid KDoc: %v", issues)
	}
	codeText := bodyDoc["content"].([]any)[1].(map[string]any)["content"].([]any)[0].(map[string]any)["text"]
	if codeText != `echo "keep verbatim"` {
		t.Fatalf("codeBlock mutated: %v", codeText)
	}

	var usageCount int
	var usagePrompt int64
	// P8-T023 bills each completed translation batch immediately, so a
	// multi-batch document records one succeeded event per batch (and a retry
	// resumes after the last checkpointed batch instead of double-billing).
	if err := pool.QueryRow(context.Background(), `SELECT count(*), COALESCE(SUM(prompt_tokens),0) FROM ai_usage_events WHERE organization_id = $1 AND feature = 'translate_variant' AND status = 'succeeded'`, orgID).Scan(&usageCount, &usagePrompt); err != nil || usageCount < 1 {
		t.Fatalf("expected at least 1 succeeded ai_usage_events row, got %d (err=%v)", usageCount, err)
	}
	if usagePrompt != 11 {
		t.Fatalf("billed prompt tokens = %d, want 11", usagePrompt)
	}
}

func TestAIJobTranslateVariantRejectsTargetLocaleUnapprovedSnippetRef(t *testing.T) {
	pool := requireDatabase(t)
	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(i + 1)
	}
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var input struct {
			TargetLocale string               `json:"targetLocale"`
			Items        []ai.TranslationUnit `json:"items"`
		}
		_ = json.Unmarshal([]byte(req.Messages[1].Content), &input)
		out := map[string]string{}
		for _, item := range input.Items {
			out[item.ID] = "[" + input.TargetLocale + "] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "mock-worker-translate",
			"choices": []map[string]any{{"message": map[string]string{"content": string(raw)}, "finish_reason": "stop"}},
			"usage":   map[string]int{"prompt_tokens": 11, "completion_tokens": 9, "total_tokens": 20},
		})
	}))
	defer mockLLM.Close()

	docID, orgID, projID := seedAIJobFixture(t, pool, "aiwsnip", mockLLM.URL, secretKey, "")
	ctx := context.Background()
	userID := "aiwsnip-usr"
	snippetID := "aiwsnip-snip"
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM snippet_working_copies WHERE snippet_id = $1`, snippetID)
		_, _ = pool.Exec(ctx, `DELETE FROM snippet_revisions WHERE snippet_id = $1`, snippetID)
		_, _ = pool.Exec(ctx, `DELETE FROM snippets WHERE id = $1`, snippetID)
	})
	if _, err := pool.Exec(ctx, `INSERT INTO snippets (id, project_id, name) VALUES ($1, $2, 'Only EN Snippet')`, snippetID, projID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO snippet_revisions (snippet_id, revision_no, locale, body, approved_at, approved_by) VALUES ($1, 1, 'en', '{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb, clock_timestamp(), $2)`, snippetID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO snippet_working_copies (snippet_id, locale, version, body, approved_revision) VALUES ($1, 'en', 'wc-en', '{"schema":"kdoc","version":1,"type":"document","content":[]}'::jsonb, 1)`, snippetID); err != nil {
		t.Fatal(err)
	}
	sourceKDoc := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "snip-p", "content": []any{map[string]any{"type": "text", "text": "Translate me"}}},
			map[string]any{"type": "snippetRef", "id": "snip-ref", "attrs": map[string]any{"snippetId": snippetID, "revision": 1}},
		},
	}
	bodyBytes, _ := json.Marshal(sourceKDoc)
	if _, err := pool.Exec(ctx, `UPDATE document_working_copies SET body = $2::jsonb WHERE document_id = $1 AND locale = 'en'`, docID, string(bodyBytes)); err != nil {
		t.Fatal(err)
	}

	jobID := "aij_w_snip_1"
	enqueueWorkerAIJob(t, pool, jobID, orgID, projID, docID, "en", "zh-CN")
	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 5 * time.Second, ProbeTimeout: time.Second}
	w := New(pool, testConfig(), NewLogger("error"), map[string]Handler{
		AIJobEventType: AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey, RetryBackoff: 10 * time.Millisecond}),
	})
	claimed, err := w.ProcessOne(ctx)
	if err != nil || !claimed {
		t.Fatalf("ProcessOne failed: claimed=%v err=%v", claimed, err)
	}

	var status, errorCode string
	var appliedAt *time.Time
	if err := pool.QueryRow(ctx, `SELECT status, COALESCE(error_code, ''), applied_at FROM ai_jobs WHERE id = $1`, jobID).Scan(&status, &errorCode, &appliedAt); err != nil {
		t.Fatal(err)
	}
	if status != "failed" || errorCode != "SNIPPET_REF_UNAPPROVED" || appliedAt != nil {
		t.Fatalf("unexpected job state: status=%s errorCode=%s appliedAt=%v", status, errorCode, appliedAt)
	}
	var targetCount int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM document_variants WHERE document_id = $1 AND locale = 'zh-CN'`, docID).Scan(&targetCount); err != nil || targetCount != 0 {
		t.Fatalf("target variant must not be written, count=%d err=%v", targetCount, err)
	}
	var failedUsage int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM ai_usage_events WHERE organization_id = $1 AND feature = 'translate_variant' AND status = 'failed'`, orgID).Scan(&failedUsage); err != nil || failedUsage != 1 {
		t.Fatalf("expected 1 failed ai_usage_events row, got %d (err=%v)", failedUsage, err)
	}
}

func TestAIJobTranslateVariantExistingVariantStagesWithoutOverwrite(t *testing.T) {
	pool := requireDatabase(t)
	secretKey := make([]byte, 32)
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var input struct {
			Items []ai.TranslationUnit `json:"items"`
		}
		_ = json.Unmarshal([]byte(req.Messages[1].Content), &input)
		out := map[string]string{}
		for _, item := range input.Items {
			out[item.ID] = "[FR] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "mock-worker-translate",
			"choices": []map[string]any{{"message": map[string]string{"content": string(raw)}, "finish_reason": "stop"}},
		})
	}))
	defer mockLLM.Close()

	docID, orgID, projID := seedAIJobFixture(t, pool, "aiwex", mockLLM.URL, secretKey, "fr")
	jobID := "aij_w_ex_1"
	enqueueWorkerAIJob(t, pool, jobID, orgID, projID, docID, "en", "fr")

	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 5 * time.Second, ProbeTimeout: time.Second}
	w := New(pool, testConfig(), NewLogger("error"), map[string]Handler{
		AIJobEventType: AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey}),
	})
	if claimed, err := w.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("ProcessOne failed: claimed=%v err=%v", claimed, err)
	}

	var status string
	var appliedAt *time.Time
	var resultRaw []byte
	if err := pool.QueryRow(context.Background(), `SELECT status, applied_at, result_payload FROM ai_jobs WHERE id = $1`, jobID).
		Scan(&status, &appliedAt, &resultRaw); err != nil {
		t.Fatal(err)
	}
	if status != "succeeded" || appliedAt != nil || len(resultRaw) == 0 {
		t.Fatalf("expected staged preview with null applied_at: status=%s appliedAt=%v", status, appliedAt)
	}

	// Existing fr WorkingCopy must remain byte-for-byte unchanged!
	var title string
	var bodyBytes []byte
	if err := pool.QueryRow(context.Background(), `SELECT title, body FROM document_working_copies WHERE document_id = $1 AND locale = 'fr'`, docID).
		Scan(&title, &bodyBytes); err != nil {
		t.Fatal(err)
	}
	if title != "Original Draft Title" {
		t.Fatalf("existing WorkingCopy overwritten: title=%q", title)
	}
}

func TestAIJobTranslateVariantRetriesAndCancelsSafely(t *testing.T) {
	pool := requireDatabase(t)
	secretKey := make([]byte, 32)

	// Part A: Retryable 503 on first attempt, 200 on second attempt.
	var calls atomic.Int32
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		if n == 1 {
			http.Error(w, `{"error":{"message":"temporary overload"}}`, http.StatusServiceUnavailable)
			return
		}
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var input struct {
			Items []ai.TranslationUnit `json:"items"`
		}
		_ = json.Unmarshal([]byte(req.Messages[1].Content), &input)
		out := map[string]string{}
		for _, item := range input.Items {
			out[item.ID] = "[DE] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "mock-worker-translate",
			"choices": []map[string]any{{"message": map[string]string{"content": string(raw)}, "finish_reason": "stop"}},
		})
	}))
	defer mockLLM.Close()

	docID, orgID, projID := seedAIJobFixture(t, pool, "aiwrty", mockLLM.URL, secretKey, "")
	jobID := "aij_w_rty_1"
	enqueueWorkerAIJob(t, pool, jobID, orgID, projID, docID, "en", "de")

	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 5 * time.Second, ProbeTimeout: time.Second}
	cfg := testConfig()
	w := New(pool, cfg, NewLogger("error"), map[string]Handler{
		AIJobEventType:   AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey, RetryBackoff: 10 * time.Millisecond}),
		"core.change.v1": func(context.Context, Event) error { return nil },
	})
	if claimed, err := w.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("first attempt ProcessOne failed: claimed=%v err=%v", claimed, err)
	}
	var stAfter1 string
	var attAfter1 int
	_ = pool.QueryRow(context.Background(), `SELECT status, attempts FROM ai_jobs WHERE id = $1`, jobID).Scan(&stAfter1, &attAfter1)
	if stAfter1 != "queued" || attAfter1 != 1 {
		t.Fatalf("expected queued after retryable failure, got status=%s attempts=%d", stAfter1, attAfter1)
	}
	time.Sleep(30 * time.Millisecond)
	if claimed, err := w.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("second attempt ProcessOne failed: claimed=%v err=%v", claimed, err)
	}
	var stAfter2 string
	_ = pool.QueryRow(context.Background(), `SELECT status FROM ai_jobs WHERE id = $1`, jobID).Scan(&stAfter2)
	if stAfter2 != "succeeded" {
		t.Fatalf("expected succeeded on retry, got %s", stAfter2)
	}
	// Drain any core.change.v1 events emitted by Part A draft creation before starting Part B.
	for i := 0; i < 10; i++ {
		more, drainErr := w.ProcessOne(context.Background())
		if drainErr != nil {
			t.Fatalf("drain Part A outbox failed: %v", drainErr)
		}
		if !more {
			break
		}
	}

	// Part B: Cancellation mid-batch (BatchSize=1) terminates safely without creating target variant.
	var batchCalls atomic.Int32
	cancelJobID := "aij_w_can_1"
	cancelLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := batchCalls.Add(1)
		if n == 1 {
			// Cancel job in DB while batch 1 is running so batch 2 never runs and draft is untouched.
			_, _ = pool.Exec(context.Background(), `UPDATE ai_jobs SET status = 'cancelled', updated_at = clock_timestamp() WHERE id = $1`, cancelJobID)
		}
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var input struct {
			Items []ai.TranslationUnit `json:"items"`
		}
		_ = json.Unmarshal([]byte(req.Messages[1].Content), &input)
		out := map[string]string{}
		for _, item := range input.Items {
			out[item.ID] = "[ES] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "mock-worker-translate",
			"choices": []map[string]any{{"message": map[string]string{"content": string(raw)}, "finish_reason": "stop"}},
		})
	}))
	defer cancelLLM.Close()
	docID2, orgID2, projID2 := seedAIJobFixture(t, pool, "aiwcan", cancelLLM.URL, secretKey, "")
	enqueueWorkerAIJob(t, pool, cancelJobID, orgID2, projID2, docID2, "en", "es")

	w2 := New(pool, cfg, NewLogger("error"), map[string]Handler{
		AIJobEventType: AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey, BatchSize: 1}),
	})
	if claimed, err := w2.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("cancel ProcessOne failed: claimed=%v err=%v", claimed, err)
	}
	if batchCalls.Load() != 1 {
		t.Fatalf("expected only 1 batch before cancellation stop, got %d", batchCalls.Load())
	}
	var cancelledStatus string
	_ = pool.QueryRow(context.Background(), `SELECT status FROM ai_jobs WHERE id = $1`, cancelJobID).Scan(&cancelledStatus)
	if cancelledStatus != "cancelled" {
		t.Fatalf("status = %s, want cancelled", cancelledStatus)
	}
	var esCount int
	_ = pool.QueryRow(context.Background(), `SELECT count(*) FROM document_variants WHERE document_id = $1 AND locale = 'es'`, docID2).Scan(&esCount)
	if esCount != 0 {
		t.Fatalf("cancelled job must not create target variant, got count=%d", esCount)
	}
}

func TestAIJobLiveCancelAndRecoverStaleAIJobs(t *testing.T) {
	pool := requireDatabase(t)
	secretKey := make([]byte, 32)
	cfg := testConfig()
	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 20 * time.Second, ProbeTimeout: time.Second}

	// Part A: Cancelling an ai_jobs row mid-request aborts the slow HTTP call promptly.
	jobID := "aij_w_live_can_1"
	startedReq := make(chan struct{})
	abortedReq := make(chan struct{})
	slowLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Drain the request body so net/http calls startBackgroundRead and
		// delivers client disconnect via r.Context().Done().
		_, _ = io.Copy(io.Discard, r.Body)
		close(startedReq)
		select {
		case <-r.Context().Done():
			close(abortedReq)
		case <-time.After(10 * time.Second):
		}
	}))
	defer slowLLM.Close()

	docID, orgID, projID := seedAIJobFixture(t, pool, "aiwlcan", slowLLM.URL, secretKey, "")
	enqueueWorkerAIJob(t, pool, jobID, orgID, projID, docID, "en", "ja")

	w := New(pool, cfg, NewLogger("error"), map[string]Handler{
		AIJobEventType: AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey}),
	})
	doneCh := make(chan error, 1)
	go func() {
		_, err := w.ProcessOne(context.Background())
		doneCh <- err
	}()

	<-startedReq
	if _, err := pool.Exec(context.Background(), `UPDATE ai_jobs SET status = 'cancelled', updated_at = clock_timestamp() WHERE id = $1`, jobID); err != nil {
		t.Fatal(err)
	}
	select {
	case <-abortedReq:
	case <-time.After(5 * time.Second):
		t.Fatal("expected in-flight LLM HTTP request to abort promptly on cancel")
	}
	select {
	case err := <-doneCh:
		if err != nil {
			t.Fatalf("ProcessOne returned error after live cancel: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("expected ProcessOne to finish promptly after live cancel")
	}

	// Part B: RecoverStaleAIJobs requeues orphaned running jobs with remaining
	// attempts, marks exhausted jobs failed (JOB_STALLED), and keeps active
	// outbox jobs, queued jobs, and future available_at jobs untouched.
	staleRetryJob := "aij_w_stale_retry_1"
	staleJob := "aij_w_stale_1"
	activeJob := "aij_w_active_1"
	queuedOrphanJob := "aij_w_queued_1"
	backedOffJob := "aij_w_backoff_1"
	inputJSON, _ := json.Marshal(map[string]any{"sourceLocale": "en", "targetLocale": "ko", "basis": "working_copy"})
	if _, err := pool.Exec(context.Background(), `
		INSERT INTO ai_jobs (id, organization_id, project_id, created_by_user_id, job_type, status, target_kind, target_id, input_payload, attempts, max_attempts, available_at, updated_at)
		VALUES
			($1, $6, $7, $8, 'translate_variant', 'running', 'document_variant', $9, $10::jsonb, 1, 3, clock_timestamp() - interval '10 minutes', clock_timestamp() - interval '10 minutes'),
			($2, $6, $7, $8, 'translate_variant', 'running', 'document_variant', $9, $10::jsonb, 3, 3, clock_timestamp() - interval '10 minutes', clock_timestamp() - interval '10 minutes'),
			($3, $6, $7, $8, 'translate_variant', 'queued', 'document_variant', $9, $10::jsonb, 0, 3, clock_timestamp() - interval '10 minutes', clock_timestamp() - interval '10 minutes'),
			($4, $6, $7, $8, 'translate_variant', 'queued', 'document_variant', $9, $10::jsonb, 0, 3, clock_timestamp() - interval '10 minutes', clock_timestamp() - interval '10 minutes'),
			($5, $6, $7, $8, 'translate_variant', 'running', 'document_variant', $9, $10::jsonb, 1, 3, clock_timestamp() + interval '10 minutes', clock_timestamp() - interval '10 minutes')`,
		staleRetryJob, staleJob, activeJob, queuedOrphanJob, backedOffJob, orgID, projID, orgID[:len(orgID)-4]+"-usr", docID, string(inputJSON)); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(), `
		INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload)
		VALUES ($1, $2, $3, $4, '{"jobId":"aij_w_active_1"}')`,
		"evt-"+activeJob, projID, AIJobEventType, activeJob); err != nil {
		t.Fatal(err)
	}
	recovered, err := RecoverStaleAIJobs(context.Background(), pool, 3*time.Minute, cfg.MaxAttempts, NewLogger("error"))
	if err != nil {
		t.Fatalf("RecoverStaleAIJobs failed: %v", err)
	}
	if recovered < 2 {
		t.Fatalf("expected at least 2 recovered stale jobs, got %d", recovered)
	}
	var staleRetryStatus, staleStatus, staleCode, activeStatus, queuedStatus, backoffStatus string
	_ = pool.QueryRow(context.Background(), `SELECT status FROM ai_jobs WHERE id = $1`, staleRetryJob).Scan(&staleRetryStatus)
	_ = pool.QueryRow(context.Background(), `SELECT status, COALESCE(error_code, '') FROM ai_jobs WHERE id = $1`, staleJob).Scan(&staleStatus, &staleCode)
	_ = pool.QueryRow(context.Background(), `SELECT status FROM ai_jobs WHERE id = $1`, activeJob).Scan(&activeStatus)
	_ = pool.QueryRow(context.Background(), `SELECT status FROM ai_jobs WHERE id = $1`, queuedOrphanJob).Scan(&queuedStatus)
	_ = pool.QueryRow(context.Background(), `SELECT status FROM ai_jobs WHERE id = $1`, backedOffJob).Scan(&backoffStatus)
	if staleRetryStatus != "queued" {
		t.Fatalf("retryable stale job status = %s, want queued", staleRetryStatus)
	}
	if staleStatus != "failed" || staleCode != "JOB_STALLED" {
		t.Fatalf("exhausted stale job = (%s, %s), want (failed, JOB_STALLED)", staleStatus, staleCode)
	}
	if activeStatus != "queued" || queuedStatus != "queued" || backoffStatus != "running" {
		t.Fatalf("non-stalled jobs were touched: active=%s queued=%s backoff=%s", activeStatus, queuedStatus, backoffStatus)
	}
}

func TestAIJobSchedulerDecouplesDeadOutboxAndReclaimsExpiredLease(t *testing.T) {
	pool := requireDatabase(t)
	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(i + 3)
	}
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var input struct {
			TargetLocale string               `json:"targetLocale"`
			Items        []ai.TranslationUnit `json:"items"`
		}
		_ = json.Unmarshal([]byte(req.Messages[1].Content), &input)
		out := map[string]string{}
		for _, item := range input.Items {
			out[item.ID] = "[" + input.TargetLocale + "] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "mock-worker-translate",
			"choices": []map[string]any{{"message": map[string]string{"content": string(raw)}, "finish_reason": "stop"}},
			"usage":   map[string]int{"prompt_tokens": 6, "completion_tokens": 4, "total_tokens": 10},
		})
	}))
	defer mockLLM.Close()

	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	docID, orgID, projID := seedAIJobFixture(t, pool, "aiwsch"+suffix, mockLLM.URL, secretKey, "")
	userID := orgID[:len(orgID)-4] + "-usr"
	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 5 * time.Second, ProbeTimeout: time.Second}
	sched := NewAIJobScheduler(pool, AIJobConfig{
		EnvAI:         envAI,
		SecretKey:     secretKey,
		RetryBackoff:  10 * time.Millisecond,
		Concurrency:   2,
		PollInterval:  20 * time.Millisecond,
		LeaseDuration: 2 * time.Second,
		Logger:        NewLogger("error"),
	})

	// Case 1: Dead-lettered outbox delivery must NOT strand a queued ai_jobs row.
	deadOutboxJobID := "aij_sch_deadob_" + suffix
	enqueueWorkerAIJob(t, pool, deadOutboxJobID, orgID, projID, docID, "en", "zh-CN")
	if _, err := pool.Exec(context.Background(), `
		UPDATE outbox_events
		SET attempts = 5,
		    last_error = 'no handler registered for event type "ai.job.v1"',
		    available_at = clock_timestamp()
		WHERE aggregate_id = $1 AND event_type = $2`,
		deadOutboxJobID, AIJobEventType); err != nil {
		t.Fatal(err)
	}
	claimed, err := sched.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("scheduler failed to claim dead-outbox job: claimed=%v err=%v", claimed, err)
	}
	var st1 string
	var att1 int
	_ = pool.QueryRow(context.Background(), `SELECT status, attempts FROM ai_jobs WHERE id = $1`, deadOutboxJobID).Scan(&st1, &att1)
	if st1 != "succeeded" || att1 != 1 {
		t.Fatalf("dead-outbox job = (%s, attempts=%d), want (succeeded, attempts=1)", st1, att1)
	}

	// Case 2: Expired 'running' lease with remaining attempts is reclaimed cleanly.
	expiredRunningJobID := "aij_sch_reclaim_" + suffix
	inFr, _ := json.Marshal(map[string]any{"sourceLocale": "en", "targetLocale": "fr", "basis": "working_copy"})
	if _, err := pool.Exec(context.Background(), `
		INSERT INTO ai_jobs (id, organization_id, project_id, created_by_user_id, job_type, status, target_kind, target_id, input_payload, attempts, max_attempts, available_at, updated_at)
		VALUES ($1, $2, $3, $4, 'translate_variant', 'running', 'document_variant', $5, $6::jsonb, 1, 2, clock_timestamp() - interval '5 seconds', clock_timestamp() - interval '5 seconds')`,
		expiredRunningJobID, orgID, projID, userID, docID, string(inFr)); err != nil {
		t.Fatal(err)
	}
	claimed, err = sched.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("scheduler failed to reclaim expired running lease: claimed=%v err=%v", claimed, err)
	}
	var st2 string
	var att2 int
	_ = pool.QueryRow(context.Background(), `SELECT status, attempts FROM ai_jobs WHERE id = $1`, expiredRunningJobID).Scan(&st2, &att2)
	if st2 != "succeeded" || att2 != 2 {
		t.Fatalf("reclaimed job = (%s, attempts=%d), want (succeeded, attempts=2)", st2, att2)
	}

	// Case 3: Expired 'running' lease with exhausted attempts finalizes as JOB_INTERRUPTED.
	exhaustedRunningJobID := "aij_sch_exh_" + suffix
	inJa, _ := json.Marshal(map[string]any{"sourceLocale": "en", "targetLocale": "ja", "basis": "working_copy"})
	if _, err := pool.Exec(context.Background(), `
		INSERT INTO ai_jobs (id, organization_id, project_id, created_by_user_id, job_type, status, target_kind, target_id, input_payload, attempts, max_attempts, available_at, updated_at)
		VALUES ($1, $2, $3, $4, 'translate_variant', 'running', 'document_variant', $5, $6::jsonb, 2, 2, clock_timestamp() - interval '5 seconds', clock_timestamp() - interval '5 seconds')`,
		exhaustedRunningJobID, orgID, projID, userID, docID, string(inJa)); err != nil {
		t.Fatal(err)
	}
	claimed, err = sched.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("scheduler failed to finalize exhausted running lease: claimed=%v err=%v", claimed, err)
	}
	var st3, errCode3 string
	_ = pool.QueryRow(context.Background(), `SELECT status, COALESCE(error_code, '') FROM ai_jobs WHERE id = $1`, exhaustedRunningJobID).Scan(&st3, &errCode3)
	if st3 != "failed" || errCode3 != "JOB_INTERRUPTED" {
		t.Fatalf("exhausted job = (%s, %s), want (failed, JOB_INTERRUPTED)", st3, errCode3)
	}
}

func TestAIJobSchedulerShutdownRequeuesWithoutConsumingAttempt(t *testing.T) {
	pool := requireDatabase(t)
	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(i + 5)
	}
	var callNum atomic.Int32
	firstStarted := make(chan struct{})
	slowLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := callNum.Add(1)
		if n == 1 {
			_, _ = io.Copy(io.Discard, r.Body)
			close(firstStarted)
			select {
			case <-r.Context().Done():
			case <-time.After(5 * time.Second):
				t.Errorf("first LLM call did not observe client abort on shutdown")
			}
			return
		}
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var input struct {
			TargetLocale string               `json:"targetLocale"`
			Items        []ai.TranslationUnit `json:"items"`
		}
		_ = json.Unmarshal([]byte(req.Messages[1].Content), &input)
		out := map[string]string{}
		for _, item := range input.Items {
			out[item.ID] = "[OK] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "mock-worker-translate",
			"choices": []map[string]any{{"message": map[string]string{"content": string(raw)}, "finish_reason": "stop"}},
			"usage":   map[string]int{"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8},
		})
	}))
	defer slowLLM.Close()

	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	docID, orgID, projID := seedAIJobFixture(t, pool, "aiwrq"+suffix, slowLLM.URL, secretKey, "")
	jobID := "aij_sch_rq_" + suffix
	enqueueWorkerAIJob(t, pool, jobID, orgID, projID, docID, "en", "de")

	sched := NewAIJobScheduler(pool, AIJobConfig{
		EnvAI:         ai.EnvConfig{AllowLoopback: true, RequestTimeout: 10 * time.Second, ProbeTimeout: time.Second},
		SecretKey:     secretKey,
		RetryBackoff:  10 * time.Millisecond,
		Concurrency:   1,
		PollInterval:  20 * time.Millisecond,
		LeaseDuration: 5 * time.Second,
		Logger:        NewLogger("error"),
	})

	runCtx, cancelRun := context.WithCancel(context.Background())
	doneCh := make(chan error, 1)
	go func() {
		_, err := sched.ProcessOne(runCtx)
		doneCh <- err
	}()
	select {
	case <-firstStarted:
	case <-time.After(5 * time.Second):
		cancelRun()
		t.Fatal("timed out waiting for first LLM call to start")
	}
	cancelRun()
	select {
	case <-doneCh:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for scheduler ProcessOne shutdown")
	}

	var statusAfterShutdown string
	var attemptsAfterShutdown int
	_ = pool.QueryRow(context.Background(), `SELECT status, attempts FROM ai_jobs WHERE id = $1`, jobID).Scan(&statusAfterShutdown, &attemptsAfterShutdown)
	if statusAfterShutdown != "queued" || attemptsAfterShutdown != 0 {
		t.Fatalf("after worker shutdown = (%s, attempts=%d), want (queued, attempts=0)", statusAfterShutdown, attemptsAfterShutdown)
	}

	claimed, err := sched.ProcessOne(context.Background())
	if err != nil || !claimed {
		t.Fatalf("scheduler retry after shutdown failed: claimed=%v err=%v", claimed, err)
	}
	var finalStatus string
	var finalAttempts int
	_ = pool.QueryRow(context.Background(), `SELECT status, attempts FROM ai_jobs WHERE id = $1`, jobID).Scan(&finalStatus, &finalAttempts)
	if finalStatus != "succeeded" || finalAttempts != 1 {
		t.Fatalf("final status = (%s, attempts=%d), want (succeeded, attempts=1)", finalStatus, finalAttempts)
	}
}

func TestRecoverStalePublicationBuildsMarksDeadOutboxOrphansFailed(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	tag := fmt.Sprintf("prb_%d", time.Now().UnixNano())
	orgID := tag + "-org"
	userID := tag + "-usr"
	projID := tag + "-proj"
	siteID := tag + "-site"
	pubID := tag + "-pub"
	staleBuildID := tag + "-b1"
	activeBuildID := tag + "-b2"

	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `UPDATE outbox_events SET processed_at = COALESCE(processed_at, clock_timestamp()) WHERE project_id = $1`, projID)
	})

	mustExec := func(sql string, args ...any) {
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("seed publication build sql failed (%s): %v", sql, err)
		}
	}
	mustExec(`INSERT INTO organizations (id, name) VALUES ($1, $2)`, orgID, tag)
	mustExec(`INSERT INTO users (id, display_name) VALUES ($1, 'Build Recovery Tester')`, userID)
	mustExec(`INSERT INTO projects (id, organization_id, name, default_locale, metadata_version) VALUES ($1, $2, $3, 'en', 'mv1')`, projID, orgID, tag)
	mustExec(`INSERT INTO sites (id, project_id, organization_id, owner_user_id, slug, draft, metadata_version) VALUES ($1, $2, $3, $4, $5, '{"name":"Recovery Site"}'::jsonb, 'smv1')`,
		siteID, projID, orgID, userID, "recovery-"+fmt.Sprintf("%d", time.Now().UnixNano()))
	mustExec(`INSERT INTO publications (id, site_id, project_id, manifest, effective_theme, summary, created_by, metadata_version) VALUES ($1, $2, $3, '{"publicationId":"p"}'::jsonb, '{}'::jsonb, '{}'::jsonb, $4, 'pmv1')`,
		pubID, siteID, projID, userID)
	mustExec(`INSERT INTO publication_builds (id, publication_id, site_id, project_id, created_by, metadata_version, state, updated_at, history) VALUES ($1, $2, $3, $4, $5, 'bmv1', 'queued', clock_timestamp() - interval '10 minutes', jsonb_build_array(jsonb_build_object('state','queued','at',clock_timestamp())))`,
		staleBuildID, pubID, siteID, projID, userID)
	mustExec(`INSERT INTO publication_builds (id, publication_id, site_id, project_id, created_by, metadata_version, state, updated_at, history) VALUES ($1, $2, $3, $4, $5, 'bmv2', 'queued', clock_timestamp() - interval '10 minutes', jsonb_build_array(jsonb_build_object('state','queued','at',clock_timestamp())))`,
		activeBuildID, pubID, siteID, projID, userID)

	mustExec(`INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload, attempts, last_error) VALUES ($1, $2, $3, $4, '{}'::jsonb, 5, 'exhausted')`,
		tag+"-evt-stale", projID, CoreChangeEventType, staleBuildID)
	mustExec(`INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload, attempts) VALUES ($1, $2, $3, $4, '{}'::jsonb, 0)`,
		tag+"-evt-active", projID, CoreChangeEventType, activeBuildID)

	recovered, err := RecoverStalePublicationBuilds(ctx, pool, 5*time.Minute, 5, NewLogger("error"))
	if err != nil {
		t.Fatalf("RecoverStalePublicationBuilds failed: %v", err)
	}
	if recovered < 1 {
		t.Fatalf("expected at least 1 recovered stale build, got %d", recovered)
	}
	var staleState, staleErr, activeState string
	_ = pool.QueryRow(ctx, `SELECT state, COALESCE(error, '') FROM publication_builds WHERE id = $1`, staleBuildID).Scan(&staleState, &staleErr)
	_ = pool.QueryRow(ctx, `SELECT state FROM publication_builds WHERE id = $1`, activeBuildID).Scan(&activeState)
	if staleState != "failed" || staleErr != "BUILD_INTERRUPTED" {
		t.Fatalf("stale build = (%s, %s), want (failed, BUILD_INTERRUPTED)", staleState, staleErr)
	}
	if activeState != "queued" {
		t.Fatalf("active build with pending outbox event was modified: %s", activeState)
	}
}

func TestAIJobTranslateVariantRefusesToResurrectDeletedContent(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(i + 9)
	}
	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 5 * time.Second, ProbeTimeout: time.Second}

	// Case 1: Source document soft-deleted before worker runs -> fails with CONTENT_DELETED, no target variant created.
	noCallLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("LLM must not be called for already-deleted source document")
		http.Error(w, "unexpected call", http.StatusInternalServerError)
	}))
	defer noCallLLM.Close()

	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	doc1, org1, proj1 := seedAIJobFixture(t, pool, "aidel1_"+suffix, noCallLLM.URL, secretKey, "")
	user1 := org1[:len(org1)-4] + "-usr"
	if _, err := pool.Exec(ctx, `UPDATE documents SET deleted_at=clock_timestamp(), deleted_by=$2 WHERE id=$1`, doc1, user1); err != nil {
		t.Fatal(err)
	}
	job1 := "aij_del_src_" + suffix
	enqueueWorkerAIJob(t, pool, job1, org1, proj1, doc1, "en", "ja")
	w1 := New(pool, testConfig(), NewLogger("error"), map[string]Handler{
		AIJobEventType: AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey}),
	})
	if claimed, err := w1.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("ProcessOne failed: claimed=%v err=%v", claimed, err)
	}
	var st1, code1 string
	_ = pool.QueryRow(ctx, `SELECT status, COALESCE(error_code,'') FROM ai_jobs WHERE id=$1`, job1).Scan(&st1, &code1)
	if st1 != "failed" || code1 != "CONTENT_DELETED" {
		t.Fatalf("deleted source doc job = (%s, %s), want (failed, CONTENT_DELETED)", st1, code1)
	}
	var jaCount int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM document_variants WHERE document_id=$1 AND locale='ja'`, doc1).Scan(&jaCount)
	if jaCount != 0 {
		t.Fatalf("must not create target variant on deleted doc, got %d", jaCount)
	}

	// Case 2: Target variant is soft-deleted DURING in-flight LLM call (before commitTranslationOutcome) ->
	// job fails with CONTENT_DELETED and NEVER resurrects or overwrites the deleted target variant!
	var doc2, org2, proj2, user2 string
	raceLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var input struct {
			TargetLocale string               `json:"targetLocale"`
			Items        []ai.TranslationUnit `json:"items"`
		}
		_ = json.Unmarshal([]byte(req.Messages[1].Content), &input)
		// Soft-delete target variant 'fr' mid-flight without cancelling job row directly,
		// testing worker commit-time defense-in-depth against race resurrection.
		if _, err := pool.Exec(ctx, `UPDATE document_variants SET deleted_at=clock_timestamp(), deleted_by=$2 WHERE document_id=$1 AND locale='fr'`, doc2, user2); err != nil {
			t.Errorf("mid-flight soft delete failed: %v", err)
		}
		out := map[string]string{}
		for _, item := range input.Items {
			out[item.ID] = "[FR] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "mock-worker-translate",
			"choices": []map[string]any{{"message": map[string]string{"content": string(raw)}, "finish_reason": "stop"}},
		})
	}))
	defer raceLLM.Close()

	doc2, org2, proj2 = seedAIJobFixture(t, pool, "aidel2_"+suffix, raceLLM.URL, secretKey, "fr")
	user2 = org2[:len(org2)-4] + "-usr"
	job2 := "aij_del_race_" + suffix
	enqueueWorkerAIJob(t, pool, job2, org2, proj2, doc2, "en", "fr")
	w2 := New(pool, testConfig(), NewLogger("error"), map[string]Handler{
		AIJobEventType: AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey}),
	})
	if claimed, err := w2.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("ProcessOne race failed: claimed=%v err=%v", claimed, err)
	}
	var st2, code2 string
	var result2 []byte
	_ = pool.QueryRow(ctx, `SELECT status, COALESCE(error_code,''), result_payload FROM ai_jobs WHERE id=$1`, job2).Scan(&st2, &code2, &result2)
	if st2 != "failed" || code2 != "CONTENT_DELETED" || len(result2) != 0 {
		t.Fatalf("race deleted target job = (%s, %s, %s), want (failed, CONTENT_DELETED, null)", st2, code2, string(result2))
	}
	var frDeletedAt *time.Time
	var frTitle string
	if err := pool.QueryRow(ctx, `
		SELECT v.deleted_at, w.title
		FROM document_variants v
		JOIN document_working_copies w USING (document_id, locale)
		WHERE v.document_id=$1 AND v.locale='fr'`, doc2).Scan(&frDeletedAt, &frTitle); err != nil {
		t.Fatal(err)
	}
	if frDeletedAt == nil || frTitle != "Original Draft Title" {
		t.Fatalf("target variant resurrected or modified: deletedAt=%v title=%q", frDeletedAt, frTitle)
	}
}

func TestDecodeTranslateCheckpointResumesCompletedBatches(t *testing.T) {
	raw := []byte(`{"completedBatches":2,"translations":{"u0":"zero","u1":"one"}}`)
	checkpoint := decodeTranslateCheckpoint(raw)
	if checkpoint.CompletedBatches != 2 || checkpoint.Translations["u1"] != "one" {
		t.Fatalf("checkpoint = %+v", checkpoint)
	}
	if got := decodeTranslateCheckpoint([]byte(`not json`)); got.CompletedBatches != 0 || got.Translations == nil {
		t.Fatalf("malformed checkpoint must be empty, got %+v", got)
	}
	if got := decodeTranslateCheckpoint(nil); got.Translations == nil {
		t.Fatalf("nil checkpoint must carry an empty map")
	}
}

// P8 独立评审回归：断点里的单元键是位置序号（u<N>），而每次重试都会重新读取源草稿。
// 首次尝试中断后源文档被编辑时，旧断点会把译文按位置套到新内容上。源未变化时仍从
// 断点续传，不重复请求已完成的批次。
func TestAIJobTranslateCheckpointRestartsWhenSourceChanges(t *testing.T) {
	pool := requireDatabase(t)
	secretKey := make([]byte, 32)

	type llmCall struct {
		ids   []string
		texts []string
	}
	var mu sync.Mutex
	var calls []llmCall
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var input struct {
			Items []ai.TranslationUnit `json:"items"`
		}
		_ = json.Unmarshal([]byte(req.Messages[1].Content), &input)
		call := llmCall{}
		for _, item := range input.Items {
			call.ids = append(call.ids, item.ID)
			call.texts = append(call.texts, item.Text)
		}
		mu.Lock()
		calls = append(calls, call)
		n := len(calls)
		mu.Unlock()
		// 第 2、4 次调用（前两次尝试的后续批次）返回可重试的 503，任务带断点重新入队。
		if n == 2 || n == 4 {
			http.Error(w, `{"error":{"message":"temporary overload"}}`, http.StatusServiceUnavailable)
			return
		}
		out := map[string]string{}
		for _, item := range input.Items {
			out[item.ID] = "[DE] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "mock-worker-translate",
			"choices": []map[string]any{{"message": map[string]string{"content": string(raw)}, "finish_reason": "stop"}},
		})
	}))
	defer mockLLM.Close()
	snapshot := func() []llmCall {
		mu.Lock()
		defer mu.Unlock()
		return append([]llmCall(nil), calls...)
	}
	idsOf := func(history []llmCall) []string {
		out := []string{}
		for _, c := range history {
			out = append(out, strings.Join(c.ids, "+"))
		}
		return out
	}

	docID, orgID, projID := seedAIJobFixture(t, pool, "aiwcps", mockLLM.URL, secretKey, "")
	jobID := "aij_w_cps_1"
	enqueueWorkerAIJob(t, pool, jobID, orgID, projID, docID, "en", "de")

	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 5 * time.Second, ProbeTimeout: time.Second}
	w := New(pool, testConfig(), NewLogger("error"), map[string]Handler{
		AIJobEventType:   AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey, BatchSize: 1, RetryBackoff: 10 * time.Millisecond}),
		"core.change.v1": func(context.Context, Event) error { return nil },
	})
	runAttempt := func(wantStatus string, wantAttempts int) {
		t.Helper()
		// 每次失败都会让 outbox 事件按退避重新投递；等到它再次可领取为止。
		var claimed bool
		var err error
		for i := 0; i < 250 && !claimed; i++ {
			time.Sleep(20 * time.Millisecond)
			if claimed, err = w.ProcessOne(context.Background()); err != nil {
				t.Fatalf("ProcessOne failed: %v", err)
			}
		}
		if !claimed {
			t.Fatalf("the retried outbox event never became claimable again")
		}
		var status string
		var attempts int
		if err := pool.QueryRow(context.Background(), `SELECT status, attempts FROM ai_jobs WHERE id = $1`, jobID).Scan(&status, &attempts); err != nil {
			t.Fatal(err)
		}
		if status != wantStatus || attempts != wantAttempts {
			t.Fatalf("status=%s attempts=%d, want %s/%d", status, attempts, wantStatus, wantAttempts)
		}
	}

	// 尝试 1：第 1 批完成并写入断点，第 2 批 503 后重新入队。
	runAttempt("queued", 1)
	history := snapshot()
	if len(history) != 2 {
		t.Fatalf("attempt 1 made %d upstream calls, want 2: %v", len(history), idsOf(history))
	}
	batch0, batch1 := strings.Join(history[0].ids, "+"), strings.Join(history[1].ids, "+")

	// 尝试 2（源未变化）：从断点续传，不重复请求第 1 批；第 3 批 503 后再次入队。
	runAttempt("queued", 2)
	history = snapshot()
	batch2 := ""
	if len(history) == 4 {
		batch2 = strings.Join(history[3].ids, "+")
	}
	if len(history) != 4 || strings.Join(history[2].ids, "+") != batch1 || batch2 == "" || batch2 == batch1 || batch2 == batch0 {
		t.Fatalf("an unchanged source must resume after the checkpoint: calls=%v (b0=%s b1=%s)", idsOf(history), batch0, batch1)
	}

	// 用户在重试等待期间保存了源草稿（标题与正文都变了）。
	changedBody := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h1",
				"attrs":   map[string]any{"level": 1},
				"content": []any{map[string]any{"type": "text", "text": "Changed Heading"}},
			},
			map[string]any{
				"type":  "codeBlock",
				"id":    "cb1",
				"attrs": map[string]any{"language": "bash"},
				"content": []any{
					map[string]any{"type": "text", "text": "echo \"keep verbatim\""},
				},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "p1",
				"content": []any{map[string]any{"type": "text", "text": "Changed paragraph text"}},
			},
		},
	}
	changedBytes, _ := json.Marshal(changedBody)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `UPDATE document_working_copies SET version = 'wc_en_2', title = 'Changed Title', body = $2::jsonb WHERE document_id = $1 AND locale = 'en'`, docID, string(changedBytes)); err != nil {
		t.Fatal(err)
	}

	// 尝试 3（源已变化）：旧断点作废，按当前源从第 1 批重新翻译。
	runAttempt("succeeded", 3)
	history = snapshot()
	want := []string{batch0, batch1, batch1, batch2, batch0, batch1, batch2}
	if got := idsOf(history); strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("a changed source must restart from the first batch: calls=%v, want %v", got, want)
	}
	if !strings.Contains(strings.Join(history[6].texts, "|"), "Changed paragraph text") {
		t.Fatalf("the last batch was not built from the changed source: %v", history[6].texts)
	}
	var stagedTitle string
	var stagedBody []byte
	if err := pool.QueryRow(ctx, `SELECT title, body FROM document_working_copies WHERE document_id = $1 AND locale = 'de'`, docID).Scan(&stagedTitle, &stagedBody); err != nil {
		t.Fatal(err)
	}
	if stagedTitle != "[DE] Changed Title" ||
		!bytes.Contains(stagedBody, []byte("[DE] Changed paragraph text")) ||
		bytes.Contains(stagedBody, []byte("[DE] Run the setup script.")) {
		t.Fatalf("staged draft mixes translations of the old source: title=%q body=%s", stagedTitle, stagedBody)
	}
	// 断点携带源指纹，且等于当前源的指纹。
	var sourceBody []byte
	if err := pool.QueryRow(ctx, `SELECT body FROM document_working_copies WHERE document_id = $1 AND locale = 'en'`, docID).Scan(&sourceBody); err != nil {
		t.Fatal(err)
	}
	var decoded any
	if err := json.Unmarshal(sourceBody, &decoded); err != nil {
		t.Fatal(err)
	}
	var stored string
	if err := pool.QueryRow(ctx, `SELECT checkpoint_payload->>'sourceFingerprint' FROM ai_jobs WHERE id = $1`, jobID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored == "" || stored != translationSourceFingerprint("Changed Title", decoded) {
		t.Fatalf("checkpoint fingerprint = %q, want the changed source fingerprint", stored)
	}
}

// P8 独立评审回归：翻译批次的看护此前只认 status='cancelled'，不校验 attempts。
// 任务被另一个 attempt 接管后，旧实例既不中止上游 HTTP，心跳还会改写新实例的租约。
func TestAIJobTranslateWatcherStopsTakenOverAttempt(t *testing.T) {
	pool := requireDatabase(t)
	previousCancel, previousHeartbeat := aiJobCancelCheckInterval, aiJobHeartbeatInterval
	aiJobCancelCheckInterval, aiJobHeartbeatInterval = 20*time.Millisecond, 20*time.Millisecond
	t.Cleanup(func() {
		aiJobCancelCheckInterval, aiJobHeartbeatInterval = previousCancel, previousHeartbeat
	})

	jobID := "aij_w_fence_1"
	tookOver := make(chan time.Time, 1)
	aborted := make(chan time.Time, 1)
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 读完请求体，net/http 才会启动后台读并在客户端断开时取消 r.Context()。
		_, _ = io.Copy(io.Discard, r.Body)
		// 模拟接管：租约过期后调度器把任务交给新的 attempt（attempts+1，仍为 running）。
		_, _ = pool.Exec(context.Background(), `UPDATE ai_jobs SET attempts = attempts + 1, available_at = clock_timestamp() + interval '1 hour', updated_at = clock_timestamp() WHERE id = $1`, jobID)
		tookOver <- time.Now()
		select {
		case <-r.Context().Done():
			aborted <- time.Now()
		case <-time.After(3 * time.Second):
			// 旧实例若不中止，上游会正常返回，测试随后断言它本应早已中止。
		}
	}))
	defer mockLLM.Close()

	secretKey := make([]byte, 32)
	docID, orgID, projID := seedAIJobFixture(t, pool, "aiwfence", mockLLM.URL, secretKey, "")
	enqueueWorkerAIJob(t, pool, jobID, orgID, projID, docID, "en", "de")
	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 20 * time.Second, ProbeTimeout: time.Second}
	w := New(pool, testConfig(), NewLogger("error"), map[string]Handler{
		AIJobEventType: AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey}),
	})
	if claimed, err := w.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("ProcessOne failed: claimed=%v err=%v", claimed, err)
	}

	select {
	case at := <-aborted:
		if since := at.Sub(<-tookOver); since > time.Second {
			t.Fatalf("upstream call aborted %s after the takeover, want well under 1s", since)
		}
	default:
		t.Fatal("the taken-over attempt kept its upstream HTTP call open")
	}

	// 旧实例不得改动新实例拥有的任务行：状态与 attempts 不变，租约没有被缩短。
	var status string
	var attempts int
	var availableAt time.Time
	if err := pool.QueryRow(context.Background(), `SELECT status, attempts, available_at FROM ai_jobs WHERE id = $1`, jobID).Scan(&status, &attempts, &availableAt); err != nil {
		t.Fatal(err)
	}
	if status != "running" || attempts != 2 {
		t.Fatalf("taken-over job must stay untouched, got status=%s attempts=%d", status, attempts)
	}
	if remaining := time.Until(availableAt); remaining < 30*time.Minute {
		t.Fatalf("a lost attempt renewed the new owner's lease: %s left, want about 1h", remaining)
	}
}

// TestAIJobTranslateTerminalFailureDoesNotDoubleBillUsage verifies a terminal
// commit failure after completed translation batches does not re-bill totalUsage.
func TestAIJobTranslateTerminalFailureDoesNotDoubleBillUsage(t *testing.T) {
	pool := requireDatabase(t)
	ctx := context.Background()
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var input struct {
			TargetLocale string               `json:"targetLocale"`
			Items        []ai.TranslationUnit `json:"items"`
		}
		_ = json.Unmarshal([]byte(req.Messages[1].Content), &input)
		out := map[string]string{}
		for _, item := range input.Items {
			out[item.ID] = "[" + input.TargetLocale + "] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "mock-translate",
			"choices": []map[string]any{{"message": map[string]string{"content": string(raw)}, "finish_reason": "stop"}},
			"usage":   map[string]int{"prompt_tokens": 11, "completion_tokens": 7, "total_tokens": 18},
		})
	}))
	defer mockLLM.Close()

	secretKey := make([]byte, 32)
	docID, orgID, projID := seedAIJobFixture(t, pool, "aiwnodup", mockLLM.URL, secretKey, "")
	jobID := "aij_w_nodup_1"
	enqueueWorkerAIJob(t, pool, jobID, orgID, projID, docID, "en", "fr")

	// Soft-delete the document on the very first translation batch commit check
	// so commitTranslationOutcome fails terminally after batch 1 already billed.
	recorder := &recordingUsageWriter{}
	hookedPool := pool
	origDocBody := `{"schema":"kdoc","version":1,"type":"document","content":[{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Hello"}]}]}`
	_, _ = hookedPool.Exec(ctx, `UPDATE document_working_copies SET body=$1::jsonb WHERE document_id=$2`, origDocBody, docID)

	// Delete the target document once the LLM responds (inside a wrapped transport)
	// so loadTranslationSource succeeds but commitTranslationOutcome fails terminally.
	wrappedLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mockLLM.Config.Handler.ServeHTTP(w, r)
		_, _ = pool.Exec(context.Background(), `UPDATE documents SET deleted_at = clock_timestamp() WHERE id = $1`, docID)
	}))
	defer wrappedLLM.Close()
	cfgJSON, _ := json.Marshal(map[string]any{
		"providerType": "openai_compatible", "baseUrl": wrappedLLM.URL, "model": "mock-translate",
	})
	_, _ = pool.Exec(ctx, `UPDATE organization_ai_settings SET chat_config=$1::jsonb WHERE organization_id=$2`, string(cfgJSON), orgID)

	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 10 * time.Second, ProbeTimeout: time.Second}
	w := New(pool, testConfig(), NewLogger("error"), map[string]Handler{
		AIJobEventType: AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey, Usage: recorder}),
	})
	if claimed, err := w.ProcessOne(ctx); err != nil || !claimed {
		t.Fatalf("ProcessOne: claimed=%v err=%v", claimed, err)
	}
	var totalPrompt, totalCompletion int
	for _, ev := range recorder.events() {
		totalPrompt += ev.PromptTokens
		totalCompletion += ev.CompletionTokens
	}
	if totalPrompt != 11 || totalCompletion != 7 {
		t.Fatalf("double-billed usage on terminal commit failure: prompt=%d completion=%d (want 11/7), events=%+v",
			totalPrompt, totalCompletion, recorder.events())
	}
}

type recordingUsageWriter struct {
	mu  sync.Mutex
	evs []ai.UsageEvent
}

func (r *recordingUsageWriter) Record(_ context.Context, ev ai.UsageEvent) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.evs = append(r.evs, ev)
	return nil
}

func (r *recordingUsageWriter) events() []ai.UsageEvent {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]ai.UsageEvent(nil), r.evs...)
}
