package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/jacktea/DocFabric/backend/internal/worker"
)

// guideAPIRefOperationIDs returns the operationId of every apiRef block left in
// the committed guide. A fabricated one is degraded to plain inline code, so
// only real whitelisted apiRef nodes remain.
func guideAPIRefOperationIDs(body map[string]any) []string {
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

// P9-T013: real PostgreSQL + real HTTP for the four cross-entity generation
// operations and the Worker ai.job.v1 consumers. Core enqueues, the Worker
// stages result_payload, Core commits drafts; nothing auto-approves, creates a
// Revision or publishes, and no annotation table is read.
func TestAiCrossEntityIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	config, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["application_name"] = "p9-t013-ai-cross-entity"
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("seed sql failed (%s): %v", sql, err)
		}
	}

	const (
		orgID       = "aice-org"
		projID      = "aice-proj"
		projNoAI    = "aice-proj-noai"
		projArchive = "aice-proj-arch"
	)
	exec(`INSERT INTO organizations(id, name) VALUES ($1, 'AI Cross Entity Org')`, orgID)
	exec(`INSERT INTO users(id, display_name) VALUES
		('aice-admin', 'Cross Admin'),
		('aice-editor', 'Cross Editor'),
		('aice-viewer', 'Cross Viewer')`)
	exec(`INSERT INTO organization_memberships VALUES
		($1, 'aice-admin', 'administrator'),
		($1, 'aice-editor', 'viewer'),
		($1, 'aice-viewer', 'viewer')`, orgID)
	exec(`INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES
		($1, $4, 'Cross Entity Project', 'en', 'aice-p1'),
		($2, $4, 'Cross Entity No AI', 'en', 'aice-p2'),
		($3, $4, 'Cross Entity Archived', 'en', 'aice-p3')`, projID, projNoAI, projArchive, orgID)
	exec(`INSERT INTO project_memberships VALUES
		($1, 'aice-admin', 'administrator'),
		($1, 'aice-editor', 'editor'),
		($1, 'aice-viewer', 'viewer'),
		($2, 'aice-editor', 'editor'),
		($3, 'aice-editor', 'editor')`, projID, projNoAI, projArchive)
	exec(`UPDATE projects SET lifecycle='archived' WHERE id=$1`, projArchive)

	tokens := map[string]string{
		"aice-admin":  "Bearer aice-token-admin-" + strings.Repeat("a", 40),
		"aice-editor": "Bearer aice-token-editor-" + strings.Repeat("b", 40),
		"aice-viewer": "Bearer aice-token-viewer-" + strings.Repeat("c", 40),
	}
	for userID, hdr := range tokens {
		raw := strings.TrimPrefix(hdr, "Bearer ")
		sum := sha256.Sum256([]byte(raw))
		exec(`INSERT INTO identity_credentials(user_id, token_hash, expires_at)
			VALUES ($1, $2, clock_timestamp() + interval '1 day')`, userID, hex.EncodeToString(sum[:]))
	}

	openAPIDoc := `{
	  "openapi": "3.0.3",
	  "info": {"title": "Pets API", "version": "1.2.0", "description": "Pet operations"},
	  "servers": [{"url": "https://api.example.test"}],
	  "paths": {
	    "/pets": {
	      "get": {"operationId": "listPets", "summary": "List pets",
	        "responses": {"200": {"description": "ok"}}},
	      "post": {"operationId": "createPet", "summary": "Create a pet",
	        "requestBody": {"required": true, "content": {"application/json": {"schema": {"type": "object"}}}},
	        "responses": {"201": {"description": "created"}}}
	    },
	    "/pets/{petId}": {
	      "get": {"operationId": "getPet", "summary": "Read one pet",
	        "responses": {"200": {"description": "ok"}}}
	    }
	  }
	}`

	var faqCalls, guideCalls int
	var guideAPIID atomic.Value
	guideAPIID.Store("")
	mockChat := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer mock-cross-key" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		var req struct {
			Messages []ai.ChatMessage `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		system := ""
		if len(req.Messages) > 0 {
			system = req.Messages[0].Content
		}
		var content string
		switch {
		case strings.Contains(system, "FAQ"):
			faqCalls++
			content = `{"items":[
			  {"question":"How do I rotate a token?","answer":"Rotate tokens every 30 days.","sourceDocumentIds":["DOC_ONE"]},
			  {"question":"Where is the setup script?","answer":"Run the setup script from the repository root.","sourceDocumentIds":["DOC_TWO"]}
			]}`
		case strings.Contains(system, "getting-started"):
			guideCalls++
			apiID, _ := guideAPIID.Load().(string)
			content = fmt.Sprintf(`{"title":"Pets API Getting Started","suggestedSlug":"pets-api-getting-started","body":{"schema":"kdoc","version":1,"type":"document","content":[
			  {"type":"heading","id":"g_h1","attrs":{"level":1},"content":[{"type":"text","text":"Pets API Getting Started"}]},
			  {"type":"paragraph","id":"g_p1","content":[{"type":"text","text":"Call the API through list pets."}]},
			  {"type":"apiRef","id":"g_ref_ok","attrs":{"apiDefinitionId":%q,"operationId":"listPets"}},
			  {"type":"apiRef","id":"g_ref_bad","attrs":{"apiDefinitionId":%q,"operationId":"fabricatedOperation"}}
			]}}`, apiID, apiID)
		default:
			http.Error(w, "unexpected prompt", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model":   "mock-cross-entity",
			"choices": []map[string]any{{"message": map[string]string{"content": content}, "finish_reason": "stop"}},
			"usage":   map[string]int{"prompt_tokens": 33, "completion_tokens": 21, "total_tokens": 54},
		})
	}))
	defer mockChat.Close()

	secretKey := make([]byte, 32)
	for i := range secretKey {
		secretKey[i] = byte(60 + i)
	}
	aiCfg := ai.EnvConfig{
		AllowLoopback:   true,
		MaxRateLimitRPM: 120,
		RequestTimeout:  5 * time.Second,
		ProbeTimeout:    500 * time.Millisecond,
	}
	api := core.New(pool).
		WithInlineDocumentLinks(true).
		WithIdentity(core.IdentityConfig{SecretKey: secretKey, SessionTTL: time.Hour}).
		WithAI(aiCfg)
	web := httptest.NewServer(NewRouter(pool, api))
	defer web.Close()

	client := &http.Client{Timeout: 15 * time.Second}
	callFull := func(operation, method, path, user, ifMatch, idemKey string, body any) (int, http.Header, []byte) {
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
			if json.Unmarshal(out, &decoded) == nil {
				headers := map[string]string{
					"content-type":  ct,
					"cache-control": resp.Header.Get("Cache-Control"),
				}
				if etag := resp.Header.Get("ETag"); etag != "" {
					headers["etag"] = etag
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
	call := func(operation, method, path, user, idemKey string, body any) (int, http.Header, []byte) {
		return callFull(operation, method, path, user, "", idemKey, body)
	}

	// Enable organization + Project AI authoring through the real Core API.
	_, hdr, _ := callFull("", "GET", "/organizations/"+orgID+"/ai/settings", "aice-admin", "", "", nil)
	if st, _, raw := callFull("", "PUT", "/organizations/"+orgID+"/ai/settings", "aice-admin", hdr.Get("ETag"), "", map[string]any{
		"enabled": true,
		"chat": map[string]any{
			"providerType": "openai_compatible",
			"baseUrl":      mockChat.URL + "/v1",
			"model":        "mock-cross-entity",
			"apiKey":       "mock-cross-key",
		},
	}); st != 200 {
		t.Fatalf("enable org ai = %d body=%s", st, string(raw))
	}
	_, hdr, _ = callFull("", "GET", "/projects/"+projID+"/ai/settings", "aice-admin", "", "", nil)
	if st, _, raw := callFull("", "PUT", "/projects/"+projID+"/ai/settings", "aice-admin", hdr.Get("ETag"), "", map[string]any{
		"authoringEnabled":          true,
		"knowledgeAssistantEnabled": false,
	}); st != 200 {
		t.Fatalf("enable project ai = %d body=%s", st, string(raw))
	}

	// One editable Space and two source Documents.
	st, _, spaceRaw := call("", "POST", "/projects/"+projID+"/spaces", "aice-admin", "aice-space-create-01", map[string]any{"name": "Cross Space"})
	if st != 201 {
		t.Fatalf("create space = %d body=%s", st, string(spaceRaw))
	}
	var space struct {
		SpaceId string `json:"spaceId"`
	}
	_ = json.Unmarshal(spaceRaw, &space)
	st, _, archSpaceRaw := call("", "POST", "/projects/"+projID+"/spaces", "aice-admin", "aice-space-arch-01", map[string]any{"name": "Archived Target"})
	if st != 201 {
		t.Fatalf("create archived-target space = %d body=%s", st, string(archSpaceRaw))
	}
	var archSpace struct {
		SpaceId string `json:"spaceId"`
	}
	_ = json.Unmarshal(archSpaceRaw, &archSpace)
	exec(`UPDATE spaces SET lifecycle='archived' WHERE id=$1`, archSpace.SpaceId)

	docBody := func(text string) map[string]any {
		return map[string]any{
			"schema":  "kdoc",
			"version": 1,
			"type":    "document",
			"content": []any{
				map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": text}}},
			},
		}
	}
	createDoc := func(key, title, text string) string {
		st, _, raw := call("", "POST", "/spaces/"+space.SpaceId+"/documents", "aice-editor", key, map[string]any{
			"locale":   "en",
			"title":    title,
			"audience": "Customer",
			"body":     docBody(text),
		})
		if st != 201 {
			t.Fatalf("create document %s = %d body=%s", title, st, string(raw))
		}
		var doc struct {
			DocumentId string `json:"documentId"`
		}
		_ = json.Unmarshal(raw, &doc)
		return doc.DocumentId
	}
	docOne := createDoc("aice-doc-one-00001", "Token Rotation", "Rotate tokens every 30 days.")
	docTwo := createDoc("aice-doc-two-00001", "Setup Script", "Run the setup script from the repository root.")
	docThree := createDoc("aice-doc-three-001", "Unused Third Document", "This document is never selected.")

	exec(`INSERT INTO faq_categories(id,project_id,name,sort_order,metadata_version) VALUES
		('aice-cat-a',$1,'Getting Started',1,'c1'),
		('aice-cat-b',$1,'Operations',2,'c2')`, projID)

	// API definition + exact revision through the real import endpoint.
	st, _, apiRaw := call("", "POST", "/projects/"+projID+"/api-definitions", "aice-editor", "aice-api-create-0001", map[string]any{
		"slug":        "pets-api",
		"name":        "Pets API",
		"description": "Pet operations",
	})
	if st != 201 {
		t.Fatalf("create api definition = %d body=%s", st, string(apiRaw))
	}
	var apiDef struct {
		ApiDefinitionId string `json:"apiDefinitionId"`
	}
	_ = json.Unmarshal(apiRaw, &apiDef)
	st, _, revRaw := call("", "POST", "/api-definitions/"+apiDef.ApiDefinitionId+"/revisions", "aice-editor", "aice-api-rev-import-1", map[string]any{
		"document": openAPIDoc,
	})
	if st != 201 {
		t.Fatalf("import api revision = %d body=%s", st, string(revRaw))
	}
	guideAPIID.Store(apiDef.ApiDefinitionId)

	// ---- generateProjectFaqDrafts: permissions, masking, idempotency ----
	st, _, raw := call("generateProjectFaqDrafts", "POST", "/projects/"+projID+"/ai/generate-faq-drafts", "aice-viewer", "aice-faq-viewer-0001", map[string]any{
		"sourceDocumentIds": []string{docOne},
		"locale":            "en",
	})
	if st != 403 || !strings.Contains(string(raw), `"FORBIDDEN"`) {
		t.Fatalf("viewer generate faq = %d body=%s, want 403 FORBIDDEN", st, string(raw))
	}
	st, _, raw = call("", "POST", "/projects/"+projNoAI+"/ai/generate-faq-drafts", "aice-editor", "aice-faq-noai-00001", map[string]any{
		"sourceDocumentIds": []string{"aice-unknown-document"},
		"locale":            "en",
	})
	if st != 403 || !strings.Contains(string(raw), `"AI_FEATURE_DISABLED"`) {
		t.Fatalf("disabled ai generate faq = %d body=%s, want 403 AI_FEATURE_DISABLED", st, string(raw))
	}
	st, _, raw = call("", "POST", "/projects/"+projArchive+"/ai/generate-faq-drafts", "aice-editor", "aice-faq-arch-0001", map[string]any{
		"sourceDocumentIds": []string{docOne},
		"locale":            "en",
	})
	if st != 409 || !strings.Contains(string(raw), `"ARCHIVED"`) {
		t.Fatalf("archived project generate faq = %d body=%s, want 409 ARCHIVED", st, string(raw))
	}
	st, _, raw = call("generateProjectFaqDrafts", "POST", "/projects/"+projID+"/ai/generate-faq-drafts", "aice-editor", "aice-faq-unreadable01", map[string]any{
		"sourceDocumentIds": []string{docOne, "aice-unknown-document"},
		"locale":            "en",
	})
	if st != 422 || !strings.Contains(string(raw), `"AI_SOURCE_SCOPE_INVALID"`) {
		t.Fatalf("unreadable source generate faq = %d body=%s, want 422 AI_SOURCE_SCOPE_INVALID", st, string(raw))
	}
	if strings.Contains(string(raw), "Token Rotation") {
		t.Fatalf("masked scope leaked a source title: %s", string(raw))
	}
	st, _, raw = call("", "POST", "/projects/"+projID+"/ai/generate-faq-drafts", "aice-editor", "aice-faq-dup-000001", map[string]any{
		"sourceDocumentIds": []string{docOne, docOne},
		"locale":            "en",
	})
	if st != 422 || !strings.Contains(string(raw), `"VALIDATION_FAILED"`) {
		t.Fatalf("duplicate source generate faq = %d body=%s, want 422 VALIDATION_FAILED", st, string(raw))
	}
	st, _, raw = call("", "POST", "/projects/"+projID+"/ai/generate-faq-drafts", "aice-editor", "aice-faq-rev-000001", map[string]any{
		"sourceDocumentIds": []string{docOne},
		"locale":            "en",
		"basis":             "approved_revision",
	})
	if st != 422 || !strings.Contains(string(raw), `"AI_SOURCE_SCOPE_INVALID"`) {
		t.Fatalf("approved basis without revision = %d body=%s, want 422 AI_SOURCE_SCOPE_INVALID", st, string(raw))
	}
	st, _, raw = call("", "POST", "/projects/"+projID+"/ai/generate-faq-drafts", "aice-editor", "aice-faq-cat-000001", map[string]any{
		"sourceDocumentIds":  []string{docOne},
		"locale":             "en",
		"defaultCategoryIds": []string{"aice-missing-category"},
	})
	if st != 422 || !strings.Contains(string(raw), `"VALIDATION_FAILED"`) {
		t.Fatalf("unknown category generate faq = %d body=%s, want 422 VALIDATION_FAILED", st, string(raw))
	}

	faqRequest := map[string]any{
		"sourceDocumentIds":  []string{docOne, docTwo},
		"locale":             "en",
		"basis":              "working_copy",
		"maxItems":           4,
		"defaultCategoryIds": []string{"aice-cat-a"},
		"guidance":           "Keep answers short.",
	}
	st, _, faqJobRaw := call("generateProjectFaqDrafts", "POST", "/projects/"+projID+"/ai/generate-faq-drafts", "aice-editor", "aice-faq-idem-000001", faqRequest)
	if st != 202 {
		t.Fatalf("generate faq = %d body=%s, want 202", st, string(faqJobRaw))
	}
	var faqJob struct {
		JobId      string `json:"jobId"`
		JobType    string `json:"jobType"`
		TargetKind string `json:"targetKind"`
		Status     string `json:"status"`
	}
	_ = json.Unmarshal(faqJobRaw, &faqJob)
	if faqJob.JobType != "generate_faq_drafts" || faqJob.TargetKind != "project" || faqJob.Status != "queued" {
		t.Fatalf("unexpected faq job: %+v", faqJob)
	}
	st, _, replayRaw := call("generateProjectFaqDrafts", "POST", "/projects/"+projID+"/ai/generate-faq-drafts", "aice-editor", "aice-faq-idem-000001", faqRequest)
	if st != 202 || !strings.Contains(string(replayRaw), faqJob.JobId) {
		t.Fatalf("faq idempotency replay = %d body=%s", st, string(replayRaw))
	}
	st, _, raw = call("generateProjectFaqDrafts", "POST", "/projects/"+projID+"/ai/generate-faq-drafts", "aice-editor", "aice-faq-idem-000001", map[string]any{
		"sourceDocumentIds": []string{docThree},
		"locale":            "en",
	})
	if st != 409 || !strings.Contains(string(raw), `"IDEMPOTENCY_KEY_REUSED"`) {
		t.Fatalf("faq key reuse = %d body=%s, want 409 IDEMPOTENCY_KEY_REUSED", st, string(raw))
	}

	// ---- Worker stages the candidates; nothing is written to FAQs ----
	aiHandler := worker.AIJobHandler(pool, worker.AIJobConfig{
		EnvAI:        aiCfg,
		SecretKey:    secretKey,
		RetryBackoff: 20 * time.Millisecond,
	})
	runOutboxAIJob := func(jobID string) {
		t.Helper()
		var ev worker.Event
		err := pool.QueryRow(ctx, `
			SELECT id, project_id, event_type, aggregate_id, payload, attempts, occurred_at
			FROM outbox_events
			WHERE project_id = $1 AND event_type = $2 AND aggregate_id = $3 AND processed_at IS NULL
			ORDER BY occurred_at ASC
			LIMIT 1`, projID, worker.AIJobEventType, jobID,
		).Scan(&ev.ID, &ev.ProjectID, &ev.Type, &ev.AggregateID, &ev.Payload, &ev.Attempts, &ev.OccurredAt)
		if err != nil {
			t.Fatalf("expected queued outbox ai.job.v1 for %s: %v", jobID, err)
		}
		if err := aiHandler(ctx, ev); err != nil {
			t.Fatalf("worker AIJobHandler failed for %s: %v", jobID, err)
		}
		if _, err := pool.Exec(ctx, `UPDATE outbox_events SET processed_at = clock_timestamp() WHERE id=$1`, ev.ID); err != nil {
			t.Fatalf("mark outbox processed: %v", err)
		}
	}
	runOutboxAIJob(faqJob.JobId)
	if faqCalls != 1 {
		t.Fatalf("expected exactly one FAQ chat call, got %d", faqCalls)
	}
	st, _, jobStatusRaw := call("getAiJob", "GET", "/ai/jobs/"+faqJob.JobId, "aice-editor", "", nil)
	if st != 200 || !strings.Contains(string(jobStatusRaw), `"succeeded"`) || !strings.Contains(string(jobStatusRaw), `"appliedAt":null`) {
		t.Fatalf("faq job after worker = %d body=%s", st, string(jobStatusRaw))
	}
	var stagedFaq struct {
		ResultPayload struct {
			Items []struct {
				DraftKey   string         `json:"draftKey"`
				Question   string         `json:"question"`
				AnswerKdoc map[string]any `json:"answerKdoc"`
			} `json:"items"`
			Warnings []map[string]any `json:"warnings"`
		} `json:"resultPayload"`
	}
	_ = json.Unmarshal(jobStatusRaw, &stagedFaq)
	if len(stagedFaq.ResultPayload.Items) != 2 {
		t.Fatalf("expected 2 staged FAQ candidates, got %+v", stagedFaq.ResultPayload.Items)
	}
	for _, item := range stagedFaq.ResultPayload.Items {
		if verdict, issues := kdoc.NewFormal().Validate(item.AnswerKdoc); verdict != kdoc.VerdictValid {
			t.Fatalf("staged answer KDoc invalid: %v", issues)
		}
	}
	var faqCount int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM faqs WHERE project_id=$1`, projID).Scan(&faqCount)
	if faqCount != 0 {
		t.Fatalf("worker must not create FAQs, got %d", faqCount)
	}

	// /apply stays bound to translate_variant; a stage-2 job is a 409 conflict.
	st, _, raw = call("applyAiJob", "POST", "/ai/jobs/"+faqJob.JobId+"/apply", "aice-editor", "", map[string]any{})
	if st != 409 || !strings.Contains(string(raw), `"AI_JOB_NOT_APPLICABLE"`) {
		t.Fatalf("apply stage-2 job = %d body=%s, want 409 AI_JOB_NOT_APPLICABLE", st, string(raw))
	}
	st, _, raw = call("commitAiApiGuideJob", "POST", "/ai/jobs/"+faqJob.JobId+"/commit-api-guide", "aice-editor", "aice-guide-wrongjob01", map[string]any{"title": "Wrong"})
	if st != 409 || !strings.Contains(string(raw), `"AI_JOB_NOT_APPLICABLE"`) {
		t.Fatalf("commit guide on faq job = %d body=%s, want 409 AI_JOB_NOT_APPLICABLE", st, string(raw))
	}
	st, _, raw = call("commitAiFaqDraftsJob", "POST", "/ai/jobs/"+faqJob.JobId+"/commit-faq-drafts", "aice-viewer", "aice-faq-commit-viewer1", map[string]any{
		"items": []map[string]any{{"draftKey": "faq_1", "question": "How do I rotate a token?", "answerParagraphs": []string{"Rotate tokens every 30 days."}}},
	})
	if st != 403 || !strings.Contains(string(raw), `"FORBIDDEN"`) {
		t.Fatalf("viewer commit faq = %d body=%s, want 403 FORBIDDEN", st, string(raw))
	}

	// ---- commitAiFaqDraftsJob: 201, links, replay, double-apply ----
	commitFaqBody := map[string]any{
		"items": []map[string]any{
			{
				"draftKey": "faq_1",
				"question": "How do I rotate a token?",
				"answerParagraphs": []string{
					"Rotate tokens every 30 days.",
				},
				"categoryIds": []string{"aice-cat-a"},
				"audience":    "Internal",
			},
			{
				"draftKey":         "faq_2",
				"question":         "Where is the setup script?",
				"answerParagraphs": []string{"Run the setup script from the repository root."},
			},
		},
		"linkSourceDocuments": true,
	}
	st, _, faqCommitRaw := call("commitAiFaqDraftsJob", "POST", "/ai/jobs/"+faqJob.JobId+"/commit-faq-drafts", "aice-editor", "aice-faq-commit-idem1", commitFaqBody)
	if st != 201 {
		t.Fatalf("commit faq drafts = %d body=%s, want 201", st, string(faqCommitRaw))
	}
	var faqCommit struct {
		JobId string `json:"jobId"`
		Items []struct {
			FaqId              string `json:"faqId"`
			Locale             string `json:"locale"`
			Question           string `json:"question"`
			Audience           string `json:"audience"`
			EditorialState     string `json:"editorialState"`
			WorkingCopyVersion string `json:"workingCopyVersion"`
		} `json:"items"`
	}
	_ = json.Unmarshal(faqCommitRaw, &faqCommit)
	if faqCommit.JobId != faqJob.JobId || len(faqCommit.Items) != 2 {
		t.Fatalf("unexpected faq commit result: %s", string(faqCommitRaw))
	}
	if faqCommit.Items[0].Audience != "Internal" || faqCommit.Items[1].Audience != "Public" ||
		faqCommit.Items[0].EditorialState != "draft" || faqCommit.Items[0].WorkingCopyVersion == "" {
		t.Fatalf("unexpected committed FAQ items: %+v", faqCommit.Items)
	}
	var answerOne []byte
	if err := pool.QueryRow(ctx, `SELECT answer FROM faq_working_copies WHERE faq_id=$1 AND locale='en'`, faqCommit.Items[0].FaqId).Scan(&answerOne); err != nil {
		t.Fatal(err)
	}
	var answerDoc map[string]any
	_ = json.Unmarshal(answerOne, &answerDoc)
	if verdict, issues := kdoc.NewFormal().Validate(answerDoc); verdict != kdoc.VerdictValid {
		t.Fatalf("committed answer KDoc invalid: %v", issues)
	}
	links, linkIssues := kdoc.InspectDocumentLinks(answerDoc)
	if len(linkIssues) > 0 {
		t.Fatalf("committed answer has invalid document links: %v", linkIssues)
	}
	linkedDocs := map[string]bool{}
	for _, link := range links {
		linkedDocs[link.DocumentID] = true
	}
	if !linkedDocs[docOne] {
		t.Fatalf("expected the first candidate to link %s, links=%v", docOne, linkedDocs)
	}
	var faqVariantCount, faqRevisionCount, faqCategoryCount int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM faq_variants WHERE faq_id=$1 AND editorial_state='draft'`, faqCommit.Items[0].FaqId).Scan(&faqVariantCount)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM faq_revisions WHERE faq_id=$1`, faqCommit.Items[0].FaqId).Scan(&faqRevisionCount)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM faq_category_assignments WHERE faq_id=$1 AND category_id='aice-cat-a'`, faqCommit.Items[0].FaqId).Scan(&faqCategoryCount)
	if faqVariantCount != 1 || faqRevisionCount != 0 || faqCategoryCount != 1 {
		t.Fatalf("unexpected FAQ state: variants=%d revisions=%d categories=%d", faqVariantCount, faqRevisionCount, faqCategoryCount)
	}

	// Exact replay returns the same 201; a different key is AI_JOB_ALREADY_APPLIED.
	st, _, replayCommitRaw := call("commitAiFaqDraftsJob", "POST", "/ai/jobs/"+faqJob.JobId+"/commit-faq-drafts", "aice-editor", "aice-faq-commit-idem1", commitFaqBody)
	if st != 201 || !strings.Contains(string(replayCommitRaw), faqCommit.Items[0].FaqId) {
		t.Fatalf("faq commit replay = %d body=%s, want replayed 201", st, string(replayCommitRaw))
	}
	st, _, raw = call("commitAiFaqDraftsJob", "POST", "/ai/jobs/"+faqJob.JobId+"/commit-faq-drafts", "aice-editor", "aice-faq-commit-other1", commitFaqBody)
	if st != 409 || !strings.Contains(string(raw), `"AI_JOB_ALREADY_APPLIED"`) {
		t.Fatalf("second faq commit = %d body=%s, want 409 AI_JOB_ALREADY_APPLIED", st, string(raw))
	}

	// ---- commit revalidates source scope: a deleted source is masked 422 ----
	st, _, faqJob2Raw := call("generateProjectFaqDrafts", "POST", "/projects/"+projID+"/ai/generate-faq-drafts", "aice-editor", "aice-faq-idem-000002", map[string]any{
		"sourceDocumentIds": []string{docThree},
		"locale":            "en",
	})
	if st != 202 {
		t.Fatalf("generate faq job two = %d body=%s", st, string(faqJob2Raw))
	}
	var faqJob2 struct {
		JobId string `json:"jobId"`
	}
	_ = json.Unmarshal(faqJob2Raw, &faqJob2)
	runOutboxAIJob(faqJob2.JobId)
	exec(`UPDATE documents SET deleted_at=clock_timestamp(), deleted_by='aice-editor' WHERE id=$1`, docThree)
	st, _, raw = call("commitAiFaqDraftsJob", "POST", "/ai/jobs/"+faqJob2.JobId+"/commit-faq-drafts", "aice-editor", "aice-faq-commit-dead1", map[string]any{
		"items": []map[string]any{{"draftKey": "faq_1", "question": "Unused?", "answerParagraphs": []string{"Never."}}},
	})
	if st != 422 || !strings.Contains(string(raw), `"AI_SOURCE_SCOPE_INVALID"`) {
		t.Fatalf("deleted source commit = %d body=%s, want 422 AI_SOURCE_SCOPE_INVALID", st, string(raw))
	}
	exec(`UPDATE documents SET deleted_at=NULL, deleted_by=NULL WHERE id=$1`, docThree)

	// ---- generateApiDefinitionGuide: masked scope and idempotency ----
	st, _, raw = call("generateApiDefinitionGuide", "POST", "/api-definitions/"+apiDef.ApiDefinitionId+"/revisions/1/ai/generate-guide", "aice-viewer", "aice-guide-viewer-0001", map[string]any{
		"targetSpaceId": space.SpaceId,
		"locale":        "en",
	})
	if st != 422 || !strings.Contains(string(raw), `"AI_SOURCE_SCOPE_INVALID"`) {
		t.Fatalf("viewer generate guide = %d body=%s, want 422 AI_SOURCE_SCOPE_INVALID", st, string(raw))
	}
	st, _, raw = call("generateApiDefinitionGuide", "POST", "/api-definitions/"+apiDef.ApiDefinitionId+"/revisions/9/ai/generate-guide", "aice-editor", "aice-guide-badrev-0001", map[string]any{
		"targetSpaceId": space.SpaceId,
		"locale":        "en",
	})
	if st != 422 || !strings.Contains(string(raw), `"AI_SOURCE_SCOPE_INVALID"`) {
		t.Fatalf("missing revision generate guide = %d body=%s, want 422 AI_SOURCE_SCOPE_INVALID", st, string(raw))
	}
	st, _, raw = call("generateApiDefinitionGuide", "POST", "/api-definitions/"+apiDef.ApiDefinitionId+"/revisions/1/ai/generate-guide", "aice-editor", "aice-guide-badop-0001", map[string]any{
		"targetSpaceId": space.SpaceId,
		"locale":        "en",
		"operationIds":  []string{"fabricatedOperation"},
	})
	if st != 422 || !strings.Contains(string(raw), `"AI_SOURCE_SCOPE_INVALID"`) {
		t.Fatalf("unknown operation generate guide = %d body=%s, want 422 AI_SOURCE_SCOPE_INVALID", st, string(raw))
	}
	st, _, raw = call("generateApiDefinitionGuide", "POST", "/api-definitions/"+apiDef.ApiDefinitionId+"/revisions/1/ai/generate-guide", "aice-editor", "aice-guide-archsp-001", map[string]any{
		"targetSpaceId": archSpace.SpaceId,
		"locale":        "en",
	})
	if st != 422 || !strings.Contains(string(raw), `"AI_SOURCE_SCOPE_INVALID"`) {
		t.Fatalf("archived target space generate guide = %d body=%s, want 422 AI_SOURCE_SCOPE_INVALID", st, string(raw))
	}
	st, _, raw = call("generateApiDefinitionGuide", "POST", "/api-definitions/aice-unknown-api/revisions/1/ai/generate-guide", "aice-editor", "aice-guide-unknown-001", map[string]any{
		"targetSpaceId": space.SpaceId,
		"locale":        "en",
	})
	if st != 404 || !strings.Contains(string(raw), `"NOT_FOUND"`) {
		t.Fatalf("unknown api definition generate guide = %d body=%s, want 404 NOT_FOUND", st, string(raw))
	}

	guideRequest := map[string]any{
		"targetSpaceId": space.SpaceId,
		"locale":        "en",
		"operationIds":  []string{"listPets", "getPet"},
		"guideStyle":    "quickstart",
		"guidance":      "Start with authentication.",
	}
	st, _, guideJobRaw := call("generateApiDefinitionGuide", "POST", "/api-definitions/"+apiDef.ApiDefinitionId+"/revisions/1/ai/generate-guide", "aice-editor", "aice-guide-idem-000001", guideRequest)
	if st != 202 {
		t.Fatalf("generate guide = %d body=%s, want 202", st, string(guideJobRaw))
	}
	var guideJob struct {
		JobId      string `json:"jobId"`
		JobType    string `json:"jobType"`
		TargetKind string `json:"targetKind"`
		TargetId   string `json:"targetId"`
	}
	_ = json.Unmarshal(guideJobRaw, &guideJob)
	if guideJob.JobType != "generate_api_guide" || guideJob.TargetKind != "api_definition_revision" || guideJob.TargetId != apiDef.ApiDefinitionId {
		t.Fatalf("unexpected guide job: %+v", guideJob)
	}
	st, _, replayRaw = call("generateApiDefinitionGuide", "POST", "/api-definitions/"+apiDef.ApiDefinitionId+"/revisions/1/ai/generate-guide", "aice-editor", "aice-guide-idem-000001", guideRequest)
	if st != 202 || !strings.Contains(string(replayRaw), guideJob.JobId) {
		t.Fatalf("guide idempotency replay = %d body=%s", st, string(replayRaw))
	}

	// ---- Worker stages the guide; no Document exists yet ----
	runOutboxAIJob(guideJob.JobId)
	if guideCalls != 1 {
		t.Fatalf("expected exactly one guide chat call, got %d", guideCalls)
	}
	st, _, guideStatusRaw := call("getAiJob", "GET", "/ai/jobs/"+guideJob.JobId, "aice-editor", "", nil)
	if st != 200 || !strings.Contains(string(guideStatusRaw), `"succeeded"`) || !strings.Contains(string(guideStatusRaw), `"appliedAt":null`) {
		t.Fatalf("guide job after worker = %d body=%s", st, string(guideStatusRaw))
	}
	if !strings.Contains(string(guideStatusRaw), `"invalid_api_ref_stripped"`) {
		t.Fatalf("guide result should record the fabricated apiRef warning: %s", string(guideStatusRaw))
	}
	if strings.Contains(string(guideStatusRaw), `"g_ref_bad"`) {
		t.Fatalf("fabricated apiRef must be stripped from the staged body: %s", string(guideStatusRaw))
	}
	var guideDocumentCount int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM documents WHERE project_id=$1 AND space_id=$2`, projID, space.SpaceId).Scan(&guideDocumentCount)
	if guideDocumentCount != 3 {
		t.Fatalf("worker must not create a guide Document, got %d documents", guideDocumentCount)
	}

	st, _, raw = call("commitAiFaqDraftsJob", "POST", "/ai/jobs/"+guideJob.JobId+"/commit-faq-drafts", "aice-editor", "aice-faq-wrongjob02", map[string]any{
		"items": []map[string]any{{"draftKey": "faq_1", "question": "Question?", "answerParagraphs": []string{"Answer."}}},
	})
	if st != 409 || !strings.Contains(string(raw), `"AI_JOB_NOT_APPLICABLE"`) {
		t.Fatalf("commit faq on guide job = %d body=%s, want 409 AI_JOB_NOT_APPLICABLE", st, string(raw))
	}

	// A fabricated apiRef in an author-supplied body is rejected, not persisted.
	badGuideBody := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{"type": "apiRef", "id": "bad_ref", "attrs": map[string]any{"apiDefinitionId": apiDef.ApiDefinitionId, "operationId": "fabricatedOperation"}},
		},
	}
	st, _, raw = call("", "POST", "/ai/jobs/"+guideJob.JobId+"/commit-api-guide", "aice-editor", "aice-guide-commit-bad1", map[string]any{
		"title": "Rejected Guide",
		"body":  badGuideBody,
	})
	if st != 422 || !strings.Contains(string(raw), `"AI_SOURCE_SCOPE_INVALID"`) {
		t.Fatalf("fabricated apiRef commit = %d body=%s, want 422 AI_SOURCE_SCOPE_INVALID", st, string(raw))
	}

	// ---- commitAiApiGuideJob: 201, apiRef whitelist, replay, double-apply ----
	st, commitGuideHdr, guideCommitRaw := call("commitAiApiGuideJob", "POST", "/ai/jobs/"+guideJob.JobId+"/commit-api-guide", "aice-editor", "aice-guide-commit-idem1", map[string]any{
		"title":    "Pets API Quickstart",
		"audience": "Customer",
	})
	if st != 201 || commitGuideHdr.Get("ETag") == "" {
		t.Fatalf("commit api guide = %d etag=%q body=%s, want 201", st, commitGuideHdr.Get("ETag"), string(guideCommitRaw))
	}
	var guideCommit struct {
		JobId              string  `json:"jobId"`
		DocumentId         string  `json:"documentId"`
		SpaceId            string  `json:"spaceId"`
		Locale             string  `json:"locale"`
		Title              string  `json:"title"`
		Slug               string  `json:"slug"`
		Audience           string  `json:"audience"`
		ParentNodeId       *string `json:"parentNodeId"`
		NodeId             string  `json:"nodeId"`
		Position           int     `json:"position"`
		WorkingCopyVersion string  `json:"workingCopyVersion"`
	}
	_ = json.Unmarshal(guideCommitRaw, &guideCommit)
	if guideCommit.JobId != guideJob.JobId || guideCommit.DocumentId == "" || guideCommit.SpaceId != space.SpaceId ||
		guideCommit.Locale != "en" || guideCommit.Title != "Pets API Quickstart" || guideCommit.Audience != "Customer" ||
		guideCommit.NodeId != guideCommit.DocumentId || guideCommit.Position < 1 || guideCommit.ParentNodeId != nil {
		t.Fatalf("unexpected guide commit result: %+v", guideCommit)
	}
	var guideBodyRaw []byte
	var guideState, guideAudience string
	if err := pool.QueryRow(ctx, `
		SELECT w.body, v.editorial_state::text, w.audience::text
		FROM document_variants v
		JOIN document_working_copies w ON w.document_id=v.document_id AND w.locale=v.locale
		WHERE v.document_id=$1 AND v.locale='en'`, guideCommit.DocumentId,
	).Scan(&guideBodyRaw, &guideState, &guideAudience); err != nil {
		t.Fatalf("expected the new guide draft: %v", err)
	}
	if guideState != "draft" || guideAudience != "Customer" {
		t.Fatalf("unexpected guide draft metadata: state=%s audience=%s", guideState, guideAudience)
	}
	var guideBody map[string]any
	_ = json.Unmarshal(guideBodyRaw, &guideBody)
	if verdict, issues := kdoc.NewFormal().Validate(guideBody); verdict != kdoc.VerdictValid {
		t.Fatalf("committed guide KDoc invalid: %v", issues)
	}
	if refs := guideAPIRefOperationIDs(guideBody); len(refs) != 1 || refs[0] != "listPets" {
		t.Fatalf("fabricated apiRef survived commit: %v", refs)
	}
	var guideRevisionCount, guideNodeCount int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM document_revisions WHERE document_id=$1`, guideCommit.DocumentId).Scan(&guideRevisionCount)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM space_nodes WHERE space_id=$1 AND document_id=$2 AND kind='document'`, space.SpaceId, guideCommit.DocumentId).Scan(&guideNodeCount)
	if guideRevisionCount != 0 || guideNodeCount != 1 {
		t.Fatalf("unexpected guide side effects: revisions=%d nodes=%d", guideRevisionCount, guideNodeCount)
	}

	st, _, replayGuideRaw := call("commitAiApiGuideJob", "POST", "/ai/jobs/"+guideJob.JobId+"/commit-api-guide", "aice-editor", "aice-guide-commit-idem1", map[string]any{
		"title":    "Pets API Quickstart",
		"audience": "Customer",
	})
	if st != 201 || !strings.Contains(string(replayGuideRaw), guideCommit.DocumentId) {
		t.Fatalf("guide commit replay = %d body=%s, want replayed 201", st, string(replayGuideRaw))
	}
	st, _, raw = call("commitAiApiGuideJob", "POST", "/ai/jobs/"+guideJob.JobId+"/commit-api-guide", "aice-editor", "aice-guide-commit-other2", map[string]any{"title": "Another Title"})
	if st != 409 || !strings.Contains(string(raw), `"AI_JOB_ALREADY_APPLIED"`) {
		t.Fatalf("second guide commit = %d body=%s, want 409 AI_JOB_ALREADY_APPLIED", st, string(raw))
	}

	// Archived Project freezes commits even for a succeeded, unapplied job.
	st, _, faqJob3Raw := call("", "POST", "/projects/"+projID+"/ai/generate-faq-drafts", "aice-editor", "aice-faq-idem-000003", map[string]any{
		"sourceDocumentIds": []string{docOne},
		"locale":            "en",
	})
	if st != 202 {
		t.Fatalf("generate faq job three = %d body=%s", st, string(faqJob3Raw))
	}
	var faqJob3 struct {
		JobId string `json:"jobId"`
	}
	_ = json.Unmarshal(faqJob3Raw, &faqJob3)
	runOutboxAIJob(faqJob3.JobId)
	exec(`UPDATE projects SET lifecycle='archived' WHERE id=$1`, projID)
	st, _, raw = call("commitAiFaqDraftsJob", "POST", "/ai/jobs/"+faqJob3.JobId+"/commit-faq-drafts", "aice-editor", "aice-faq-commit-arch1", map[string]any{
		"items": []map[string]any{{"draftKey": "faq_1", "question": "Archived?", "answerParagraphs": []string{"Frozen."}}},
	})
	if st != 409 || !strings.Contains(string(raw), `"ARCHIVED"`) {
		t.Fatalf("archived project commit = %d body=%s, want 409 ARCHIVED", st, string(raw))
	}

	// ---- zero-content metering for both stage-2 features ----
	var faqUsage, guideUsage int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM ai_usage_events WHERE organization_id=$1 AND feature='generate_faq_drafts' AND status='succeeded'`, orgID).Scan(&faqUsage)
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM ai_usage_events WHERE organization_id=$1 AND feature='generate_api_guide' AND status='succeeded'`, orgID).Scan(&guideUsage)
	if faqUsage < 1 || guideUsage < 1 {
		t.Fatalf("expected stage-2 usage rows, faq=%d guide=%d", faqUsage, guideUsage)
	}
	var leaked int
	_ = pool.QueryRow(ctx, `
		SELECT count(*) FROM ai_usage_events
		WHERE organization_id=$1 AND (model LIKE '%Token Rotation%' OR error_code LIKE '%Rotate tokens%')`, orgID).Scan(&leaked)
	if leaked != 0 {
		t.Fatalf("ai_usage_events leaked content")
	}
	// Zero annotation reads: this suite never created annotation rows for the
	// source or generated documents.
	var annotations int
	_ = pool.QueryRow(ctx, `
		SELECT count(*) FROM document_annotation_threads
		WHERE document_id = ANY($1)`,
		[]string{docOne, docTwo, docThree, guideCommit.DocumentId}).Scan(&annotations)
	if annotations != 0 {
		t.Fatalf("cross-entity generation suite created annotation rows: %d", annotations)
	}
}
