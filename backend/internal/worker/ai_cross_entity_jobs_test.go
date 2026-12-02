package worker

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

const crossEntityOpenAPIDocument = `{
  "openapi": "3.0.3",
  "info": {"title": "Pets API", "version": "1.0.0"},
  "paths": {
    "/pets": {"get": {"operationId": "listPets", "summary": "List pets",
      "responses": {"200": {"description": "ok"}}}},
    "/pets/{petId}": {"get": {"operationId": "getPet", "summary": "Read one pet",
      "responses": {"200": {"description": "ok"}}}}
  }
}`

func seedCrossEntityWorkerFixture(t *testing.T, pool *pgxpool.Pool, prefix, chatURL string, secretKey []byte) (orgID, projID, spaceID, docOne, docTwo, apiDefinitionID string) {
	t.Helper()
	ctx := context.Background()
	orgID = prefix + "-org"
	projID = prefix + "-proj"
	spaceID = prefix + "-spc"
	docOne = prefix + "-doc1"
	docTwo = prefix + "-doc2"
	apiDefinitionID = prefix + "-api"
	userID := prefix + "-usr"

	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `UPDATE outbox_events SET processed_at = COALESCE(processed_at, clock_timestamp()) WHERE project_id = $1 AND event_type = 'core.change.v1'`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM outbox_events WHERE project_id = $1 AND event_type <> 'core.change.v1'`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM ai_usage_events WHERE organization_id = $1`, orgID)
		_, _ = pool.Exec(ctx, `DELETE FROM ai_jobs WHERE organization_id = $1`, orgID)
		_, _ = pool.Exec(ctx, `DELETE FROM faq_category_assignments WHERE faq_id IN (SELECT id FROM faqs WHERE project_id = $1)`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM faq_working_copies WHERE faq_id IN (SELECT id FROM faqs WHERE project_id = $1)`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM faq_variants WHERE faq_id IN (SELECT id FROM faqs WHERE project_id = $1)`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM faqs WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM faq_categories WHERE project_id = $1`, projID)
		_, _ = pool.Exec(ctx, `DELETE FROM space_nodes WHERE space_id = $1`, spaceID)
		for _, docID := range []string{docOne, docTwo, prefix + "-guide"} {
			_, _ = pool.Exec(ctx, `DELETE FROM document_working_copies WHERE document_id = $1`, docID)
			_, _ = pool.Exec(ctx, `DELETE FROM document_revisions WHERE document_id = $1`, docID)
			_, _ = pool.Exec(ctx, `DELETE FROM document_variants WHERE document_id = $1`, docID)
			_, _ = pool.Exec(ctx, `DELETE FROM documents WHERE id = $1`, docID)
		}
		_, _ = pool.Exec(ctx, `DELETE FROM api_definition_revisions WHERE api_definition_id = $1`, apiDefinitionID)
		_, _ = pool.Exec(ctx, `DELETE FROM api_definitions WHERE id = $1`, apiDefinitionID)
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
	mustExec(`INSERT INTO users (id, display_name) VALUES ($1, $2)`, userID, "Cross Entity Worker")
	mustExec(`INSERT INTO organization_memberships (organization_id, user_id, role) VALUES ($1, $2, 'administrator')`, orgID, userID)

	sealedKey, err := ai.SealSecret(secretKey, "mock-cross-worker-key")
	if err != nil {
		t.Fatal(err)
	}
	chatCfg, _ := json.Marshal(map[string]any{
		"providerType": "openai_compatible",
		"baseUrl":      chatURL + "/v1",
		"model":        "mock-cross-worker",
	})
	mustExec(`INSERT INTO organization_ai_settings (organization_id, enabled, chat_config, chat_api_key_encrypted, metadata_version)
		VALUES ($1, true, $2::jsonb, $3, 'v1')`, orgID, string(chatCfg), []byte(sealedKey))
	mustExec(`INSERT INTO projects (id, organization_id, name, default_locale, metadata_version) VALUES ($1, $2, $3, 'en', 'p1')`, projID, orgID, prefix)
	mustExec(`INSERT INTO project_memberships (project_id, user_id, role) VALUES ($1, $2, 'editor')`, projID, userID)
	mustExec(`INSERT INTO project_ai_settings (project_id, authoring_enabled, knowledge_assistant_enabled, metadata_version) VALUES ($1, true, false, 'pa1')`, projID)
	mustExec(`INSERT INTO spaces (id, project_id, name) VALUES ($1, $2, 'Docs')`, spaceID, projID)

	bodyFor := func(text string) []byte {
		body, _ := json.Marshal(map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": text}}},
			},
		})
		return body
	}
	for idx, docID := range []string{docOne, docTwo} {
		mustExec(`INSERT INTO documents (id, project_id, space_id, metadata_version, slug) VALUES ($1, $2, $3, $4, $5)`,
			docID, projID, spaceID, "d"+string(rune('1'+idx)), "doc-"+string(rune('1'+idx)))
		mustExec(`INSERT INTO space_nodes (id, space_id, kind, parent_node_id, position, document_id, metadata_version)
			VALUES ($1, $2, 'document', NULL, $3, $1, $4)`, docID, spaceID, idx+1, "n"+string(rune('1'+idx)))
		mustExec(`INSERT INTO document_variants (document_id, locale) VALUES ($1, 'en')`, docID)
		mustExec(`INSERT INTO document_working_copies (document_id, locale, version, title, audience, body)
			VALUES ($1, 'en', $2, $3, 'Customer', $4::jsonb)`,
			docID, "wc-"+docID, "Source "+docID, string(bodyFor("Source body for "+docID)))
	}

	mustExec(`INSERT INTO api_definitions (id, project_id, slug, name, description, metadata_version)
		VALUES ($1, $2, 'pets-api', 'Pets API', 'Pet operations', 'a1')`, apiDefinitionID, projID)
	mustExec(`INSERT INTO api_definition_revisions
		(api_definition_id, revision_no, api_version, openapi_version, source_format, document, byte_size, sha256, stats, validation, imported_by)
		VALUES ($1, 1, '1.0.0', '3.0.3', 'json', $2, length($2), repeat('a', 64), '{}'::jsonb, '{"state":"valid"}'::jsonb, $3)`,
		apiDefinitionID, crossEntityOpenAPIDocument, userID)

	return orgID, projID, spaceID, docOne, docTwo, apiDefinitionID
}

func enqueueCrossEntityWorkerJob(t *testing.T, pool *pgxpool.Pool, jobID, jobType, targetKind, targetID, orgID, projID, userID string, input map[string]any) {
	t.Helper()
	raw, _ := json.Marshal(input)
	if _, err := pool.Exec(context.Background(), `
		INSERT INTO ai_jobs (id, organization_id, project_id, created_by_user_id, job_type, status, target_kind, target_id, input_payload, progress_current, progress_total, max_attempts)
		VALUES ($1, $2, $3, $4, $5, 'queued', $6, $7, $8::jsonb, 0, 1, 3)`,
		jobID, orgID, projID, userID, jobType, targetKind, targetID, string(raw)); err != nil {
		t.Fatalf("insert cross-entity ai_job: %v", err)
	}
	outboxPayload, _ := json.Marshal(map[string]any{"jobId": jobID, "jobType": jobType})
	if _, err := pool.Exec(context.Background(), `
		INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload)
		VALUES ($1, $2, $3, $4, $5::jsonb)`,
		"evt-"+jobID, projID, AIJobEventType, jobID, string(outboxPayload)); err != nil {
		t.Fatalf("insert cross-entity outbox_event: %v", err)
	}
}

func TestAIJobGenerateFaqDraftsStagesCandidates(t *testing.T) {
	pool := requireDatabase(t)
	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(i + 20)
	}
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer mock-cross-worker-key" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "mock-cross-worker",
			"choices": []map[string]any{{
				"message": map[string]string{"content": `{"items":[
					{"question":"How do I rotate a token?","answer":"Rotate tokens every 30 days.","sourceDocumentIds":["SRC_ONE"]},
					{"question":"Where is setup?","answer":"Run the setup script from the root.","sourceDocumentIds":["SRC_TWO"]}
				]}`},
				"finish_reason": "stop",
			}},
			"usage": map[string]int{"prompt_tokens": 14, "completion_tokens": 9, "total_tokens": 23},
		})
	}))
	defer mockLLM.Close()

	orgID, projID, _, docOne, docTwo, _ := seedCrossEntityWorkerFixture(t, pool, "aiwxfaq", mockLLM.URL, secretKey)
	jobID := "aij_w_xfaq_1"
	enqueueCrossEntityWorkerJob(t, pool, jobID, "generate_faq_drafts", "project", projID, orgID, projID, "aiwxfaq-usr", map[string]any{
		"sourceDocumentIds":  []string{docOne, docTwo},
		"locale":             "en",
		"basis":              "working_copy",
		"maxItems":           4,
		"defaultCategoryIds": []string{"cat-1"},
	})

	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 5 * time.Second, ProbeTimeout: time.Second}
	w := New(pool, testConfig(), NewLogger("error"), map[string]Handler{
		AIJobEventType: AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey}),
	})
	if claimed, err := w.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("ProcessOne failed: claimed=%v err=%v", claimed, err)
	}

	var status string
	var appliedAt *time.Time
	var progCur, progTot int
	var resultRaw []byte
	if err := pool.QueryRow(context.Background(), `
		SELECT status, applied_at, progress_current, progress_total, result_payload
		FROM ai_jobs WHERE id = $1`, jobID).Scan(&status, &appliedAt, &progCur, &progTot, &resultRaw); err != nil {
		t.Fatal(err)
	}
	if status != "succeeded" || appliedAt != nil || progCur != 1 || progTot != 1 {
		t.Fatalf("unexpected FAQ job state: status=%s appliedAt=%v progress=%d/%d", status, appliedAt, progCur, progTot)
	}
	var result struct {
		Items []struct {
			DraftKey   string         `json:"draftKey"`
			Question   string         `json:"question"`
			AnswerKdoc map[string]any `json:"answerKdoc"`
		} `json:"items"`
		Warnings           []map[string]any `json:"warnings"`
		SourceDocumentIds  []string         `json:"sourceDocumentIds"`
		DefaultCategoryIDs []string         `json:"defaultCategoryIds"`
	}
	if err := json.Unmarshal(resultRaw, &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Items) != 2 || result.Items[0].DraftKey != "faq_1" || result.Items[1].DraftKey != "faq_2" {
		t.Fatalf("unexpected staged items: %+v", result.Items)
	}
	for _, item := range result.Items {
		if verdict, issues := kdoc.NewFormal().Validate(item.AnswerKdoc); verdict != kdoc.VerdictValid {
			t.Fatalf("staged answer KDoc invalid: %v", issues)
		}
	}
	if len(result.SourceDocumentIds) != 2 || len(result.DefaultCategoryIDs) != 1 {
		t.Fatalf("staged payload lost job metadata: %+v", result)
	}
	var faqCount, variantCount int
	_ = pool.QueryRow(context.Background(), `SELECT count(*) FROM faqs WHERE project_id = $1`, projID).Scan(&faqCount)
	_ = pool.QueryRow(context.Background(), `SELECT count(*) FROM faq_variants v JOIN faqs f ON f.id = v.faq_id WHERE f.project_id = $1`, projID).Scan(&variantCount)
	if faqCount != 0 || variantCount != 0 {
		t.Fatalf("worker must not write FAQ drafts: faqs=%d variants=%d", faqCount, variantCount)
	}
	var usageCount int
	if err := pool.QueryRow(context.Background(), `
		SELECT count(*) FROM ai_usage_events
		WHERE organization_id = $1 AND feature = 'generate_faq_drafts' AND status = 'succeeded'`, orgID).Scan(&usageCount); err != nil || usageCount != 1 {
		t.Fatalf("expected 1 succeeded generate_faq_drafts usage row, got %d (err=%v)", usageCount, err)
	}
}

func TestAIJobGenerateApiGuideStagesGuide(t *testing.T) {
	pool := requireDatabase(t)
	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(i + 40)
	}
	var guideContent atomic.Value
	guideContent.Store("")
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		content, _ := guideContent.Load().(string)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "mock-cross-worker",
			"choices": []map[string]any{{
				"message":       map[string]string{"content": content},
				"finish_reason": "stop",
			}},
			"usage": map[string]int{"prompt_tokens": 19, "completion_tokens": 12, "total_tokens": 31},
		})
	}))
	defer mockLLM.Close()

	orgID, projID, spaceID, _, _, apiID := seedCrossEntityWorkerFixture(t, pool, "aiwxgde", mockLLM.URL, secretKey)
	// Bind the mock body to the real generated API identity.
	guideContent.Store(strings.ReplaceAll(`{"title":"Pets API Guide","suggestedSlug":"pets-api-guide","body":{"schema":"kdoc","version":1,"type":"document","content":[
		{"type":"heading","id":"g_h1","attrs":{"level":1},"content":[{"type":"text","text":"Pets API Guide"}]},
		{"type":"apiRef","id":"g_ok","attrs":{"apiDefinitionId":"API_ID","operationId":"listPets"}},
		{"type":"apiRef","id":"g_bad","attrs":{"apiDefinitionId":"API_ID","operationId":"fabricatedOperation"}}
	]}}`, "API_ID", apiID))

	jobID := "aij_w_xgde_1"
	enqueueCrossEntityWorkerJob(t, pool, jobID, "generate_api_guide", "api_definition_revision", apiID, orgID, projID, "aiwxgde-usr", map[string]any{
		"revision":      1,
		"targetSpaceId": spaceID,
		"locale":        "en",
		"operationIds":  []string{"listPets"},
		"guideStyle":    "quickstart",
	})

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
	if err := pool.QueryRow(context.Background(), `
		SELECT status, applied_at, result_payload FROM ai_jobs WHERE id = $1`, jobID).Scan(&status, &appliedAt, &resultRaw); err != nil {
		t.Fatal(err)
	}
	if status != "succeeded" || appliedAt != nil {
		t.Fatalf("unexpected guide job state: status=%s appliedAt=%v", status, appliedAt)
	}
	var result struct {
		Title                  string           `json:"title"`
		SuggestedSlug          string           `json:"suggestedSlug"`
		Body                   map[string]any   `json:"body"`
		Warnings               []map[string]any `json:"warnings"`
		SourceRevision         int              `json:"sourceRevision"`
		ReferencedOperationIDs []string         `json:"referencedOperationIds"`
		APIDefinitionID        string           `json:"apiDefinitionId"`
		TargetSpaceID          string           `json:"targetSpaceId"`
	}
	if err := json.Unmarshal(resultRaw, &result); err != nil {
		t.Fatal(err)
	}
	if result.Title != "Pets API Guide" || result.SourceRevision != 1 || result.APIDefinitionID != apiID || result.TargetSpaceID != spaceID {
		t.Fatalf("unexpected staged guide metadata: %+v", result)
	}
	if verdict, issues := kdoc.NewFormal().Validate(result.Body); verdict != kdoc.VerdictValid {
		t.Fatalf("staged guide body invalid KDoc: %v", issues)
	}
	if refs := apiRefOperationIDs(result.Body); len(refs) != 1 || refs[0] != "listPets" {
		t.Fatalf("staged guide kept a non-whitelisted apiRef: %v", refs)
	}
	if len(result.ReferencedOperationIDs) != 1 || result.ReferencedOperationIDs[0] != "listPets" {
		t.Fatalf("unexpected referenced operations: %+v", result.ReferencedOperationIDs)
	}
	warned := false
	for _, warning := range result.Warnings {
		if warning["code"] == "invalid_api_ref_stripped" {
			warned = true
		}
	}
	if !warned {
		t.Fatalf("expected invalid_api_ref_stripped warning: %+v", result.Warnings)
	}
	var docCount int
	_ = pool.QueryRow(context.Background(), `SELECT count(*) FROM documents WHERE project_id = $1`, projID).Scan(&docCount)
	if docCount != 2 {
		t.Fatalf("worker must not create a guide Document, documents=%d", docCount)
	}
	var usageCount int
	if err := pool.QueryRow(context.Background(), `
		SELECT count(*) FROM ai_usage_events
		WHERE organization_id = $1 AND feature = 'generate_api_guide' AND status = 'succeeded'`, orgID).Scan(&usageCount); err != nil || usageCount != 1 {
		t.Fatalf("expected 1 succeeded generate_api_guide usage row, got %d (err=%v)", usageCount, err)
	}
}

func apiRefOperationIDs(body map[string]any) []string {
	out := []string{}
	content, _ := body["content"].([]any)
	for _, raw := range content {
		block, _ := raw.(map[string]any)
		if block["type"] != "apiRef" {
			continue
		}
		attrs, _ := block["attrs"].(map[string]any)
		if operationID, ok := attrs["operationId"].(string); ok && operationID != "" {
			out = append(out, operationID)
		}
	}
	return out
}

func TestAIJobCrossEntityRespectsCancelled(t *testing.T) {
	pool := requireDatabase(t)
	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(i + 70)
	}
	jobID := "aij_w_xcan_1"
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Drain the request body so the server observes client disconnect via
		// r.Context().Done() when cancellation aborts the in-flight call.
		_, _ = io.Copy(io.Discard, r.Body)
		if _, err := pool.Exec(context.Background(), `
			UPDATE ai_jobs SET status = 'cancelled', updated_at = clock_timestamp() WHERE id = $1`, jobID); err != nil {
			t.Errorf("cancel job: %v", err)
		}
		select {
		case <-r.Context().Done():
		case <-time.After(3 * time.Second):
		}
	}))
	defer mockLLM.Close()

	orgID, projID, _, docOne, _, _ := seedCrossEntityWorkerFixture(t, pool, "aiwxcan", mockLLM.URL, secretKey)
	enqueueCrossEntityWorkerJob(t, pool, jobID, "generate_faq_drafts", "project", projID, orgID, projID, "aiwxcan-usr", map[string]any{
		"sourceDocumentIds": []string{docOne},
		"locale":            "en",
		"basis":             "working_copy",
		"maxItems":          3,
	})

	envAI := ai.EnvConfig{AllowLoopback: true, RequestTimeout: 10 * time.Second, ProbeTimeout: time.Second}
	w := New(pool, testConfig(), NewLogger("error"), map[string]Handler{
		AIJobEventType: AIJobHandler(pool, AIJobConfig{EnvAI: envAI, SecretKey: secretKey}),
	})
	started := time.Now()
	if claimed, err := w.ProcessOne(context.Background()); err != nil || !claimed {
		t.Fatalf("ProcessOne failed: claimed=%v err=%v", claimed, err)
	}
	if time.Since(started) > 8*time.Second {
		t.Fatalf("cancellation did not abort the in-flight chat call promptly")
	}

	var status string
	var resultRaw []byte
	if err := pool.QueryRow(context.Background(), `SELECT status, result_payload FROM ai_jobs WHERE id = $1`, jobID).Scan(&status, &resultRaw); err != nil {
		t.Fatal(err)
	}
	if status != "cancelled" {
		t.Fatalf("status = %s, want cancelled", status)
	}
	if len(resultRaw) > 0 && string(resultRaw) != "null" {
		t.Fatalf("cancelled job must not persist a result payload: %s", string(resultRaw))
	}
	var cancelledUsage int
	if err := pool.QueryRow(context.Background(), `
		SELECT count(*) FROM ai_usage_events
		WHERE organization_id = $1 AND feature = 'generate_faq_drafts' AND status = 'cancelled'`, orgID).Scan(&cancelledUsage); err != nil || cancelledUsage != 1 {
		t.Fatalf("expected 1 cancelled usage row, got %d (err=%v)", cancelledUsage, err)
	}
}
