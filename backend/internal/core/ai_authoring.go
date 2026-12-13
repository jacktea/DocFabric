package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

const (
	maxAiInstructionRunes   = 2000
	maxAiSelectedTextRunes  = 8000
	maxAiDocumentTextRunes  = 32000
	maxAiSurroundingRunes   = 4000
	aiUsageRecordingTimeout = 3 * time.Second
)

func (a *API) authoringContextProvider() ai.AuthoringContextProvider {
	if a.authoringCtx == nil {
		return newCoreAuthoringContextProvider(a)
	}
	return a.authoringCtx
}

// WithAuthoringContextProvider overrides the AI authoring context provider
// (Phase A uses DefaultAuthoringContextProvider; P9-T008 injects RAG context).
func (a *API) WithAuthoringContextProvider(provider ai.AuthoringContextProvider) *API {
	if provider == nil {
		a.authoringCtx = newCoreAuthoringContextProvider(a)
		a.authoringCtxCustom = false
		return a
	}
	a.authoringCtx = provider
	a.authoringCtxCustom = true
	return a
}

// WithAILogger overrides the structured logger used by AI authoring telemetry.
func (a *API) WithAILogger(logger *slog.Logger) *API {
	a.aiLogger = logger
	return a
}

func (a *API) aiStructuredLogger() *slog.Logger {
	if a.aiLogger != nil {
		return a.aiLogger
	}
	return slog.Default()
}

// StreamProjectAiAuthoring implements StrictServerInterface for skeleton probes
// when no database pool is attached; running servers serve SSE through ProjectHandler.
func (a *API) StreamProjectAiAuthoring(ctx context.Context, r coreapi.StreamProjectAiAuthoringRequestObject) (coreapi.StreamProjectAiAuthoringResponseObject, error) {
	return nil, ErrNotImplemented
}

// TranslateDocumentVariant enqueues an asynchronous structured translation job
// for a Document Locale variant via PostgreSQL ai_jobs and outbox_events.
func (a *API) TranslateDocumentVariant(ctx context.Context, r coreapi.TranslateDocumentVariantRequestObject) (coreapi.TranslateDocumentVariantResponseObject, error) {
	return a.projectOperation(ctx, opTranslateDocumentVariant, r.DocumentId, r)
}

// StreamTranslateDocumentVariant implements StrictServerInterface for skeleton
// probes; running servers serve SSE through ProjectHandler.
func (a *API) StreamTranslateDocumentVariant(ctx context.Context, r coreapi.StreamTranslateDocumentVariantRequestObject) (coreapi.StreamTranslateDocumentVariantResponseObject, error) {
	return nil, ErrNotImplemented
}

// ApplyAiJob applies a succeeded staged translation job into the target
// WorkingCopy under strong If-Match optimistic concurrency control.
func (a *API) ApplyAiJob(ctx context.Context, r coreapi.ApplyAiJobRequestObject) (coreapi.ApplyAiJobResponseObject, error) {
	return a.projectOperation(ctx, opAiJobApply, r.JobId, r)
}

type parsedAuthoringStreamRequest struct {
	targetType          string
	entityID            string
	locale              string
	action              string
	scope               string
	instruction         string
	selectedText        string
	selectedKdoc        map[string]any
	singleSourceBlockID string
	singleSourceType    string
	surroundingContext  string
	targetLocale        string
	tone                string
	useProjectKnowledge bool
}

type preparedAuthoringStream struct {
	orgID      string
	projectID  string
	actorID    string
	endpoint   ai.ResolvedEndpoint
	contextReq ai.AuthoringContextRequest
	req        parsedAuthoringStreamRequest
}

func (a *API) streamProjectAiAuthoringHTTP(ctx context.Context, w http.ResponseWriter, projectID string, wire *projectWire) {
	if a.db == nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	prepared, reject, err := a.prepareAuthoringStream(ctx, projectID, wire)
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	if reject != nil {
		_ = reject.write(w)
		return
	}

	// Phase 2: zero DB locks held; resolve bounded context and proxy LLM SSE chunks.
	authCtx, ctxErr := a.authoringContextProvider().ResolveAuthoringContext(ctx, prepared.contextReq)
	if ctxErr != nil {
		reason := "project_knowledge_unavailable"
		authCtx = ai.AuthoringContext{
			TargetTitle:     strings.TrimSpace(prepared.contextReq.Title),
			OutlineHeadings: ai.ExtractKDocHeadings(prepared.contextReq.Body, 24),
			LocalExcerpt:    strings.TrimSpace(prepared.req.surroundingContext),
			Meta: ai.AuthoringKnowledgeMeta{
				KnowledgeRequested: prepared.req.useProjectKnowledge,
				KnowledgeAvailable: false,
				DegradedReason:     &reason,
			},
		}
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	rc := http.NewResponseController(w)
	_ = rc.Flush()

	writeSSE := func(eventName string, payload any) error {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", eventName, encoded); err != nil {
			return err
		}
		_ = rc.Flush()
		return nil
	}

	chatReq := buildAuthoringChatRequest(prepared, authCtx)
	started := time.Now()
	var writeErr error
	chatResp, streamErr := a.aiHTTPClient().ChatCompletionStream(ctx, prepared.endpoint, chatReq, func(chunk ai.ChatStreamChunk) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if chunk.Delta == "" {
			return nil
		}
		if err := writeSSE("delta", map[string]any{"text": chunk.Delta}); err != nil {
			writeErr = err
			return err
		}
		return nil
	})
	latencyMs := int(time.Since(started).Milliseconds())
	if latencyMs < 0 {
		latencyMs = 0
	}

	if ctx.Err() != nil || errors.Is(streamErr, context.Canceled) || writeErr != nil {
		errCode := "CLIENT_CANCELLED"
		a.recordAuthoringUsage(prepared, latencyMs, chatResp.Usage, ai.UsageStatusCancelled, &errCode)
		a.aiStructuredLogger().InfoContext(ctx, "ai authoring stream cancelled",
			"organizationId", prepared.orgID,
			"projectId", prepared.projectID,
			"actorId", prepared.actorID,
			"targetType", prepared.req.targetType,
			"action", prepared.req.action,
			"model", prepared.endpoint.Model,
			"latencyMs", latencyMs,
		)
		return
	}

	if streamErr != nil {
		diagCode := "AI_UNAVAILABLE"
		msg := "upstream AI provider unavailable"
		var uErr *ai.UpstreamError
		if errors.As(streamErr, &uErr) && uErr.DiagnosticCode != "" {
			diagCode = uErr.DiagnosticCode
			if uErr.Message != "" {
				msg = uErr.Message
			}
		}
		a.recordAuthoringUsage(prepared, latencyMs, chatResp.Usage, ai.UsageStatusFailed, &diagCode)
		a.aiStructuredLogger().WarnContext(ctx, "ai authoring stream failed",
			"organizationId", prepared.orgID,
			"projectId", prepared.projectID,
			"actorId", prepared.actorID,
			"targetType", prepared.req.targetType,
			"action", prepared.req.action,
			"model", prepared.endpoint.Model,
			"diagnosticCode", diagCode,
			"latencyMs", latencyMs,
		)
		_ = writeSSE("error", map[string]any{
			"code":    "AI_UNAVAILABLE",
			"message": msg,
			"status":  http.StatusServiceUnavailable,
		})
		return
	}

	singleSourceBlockID := prepared.req.singleSourceBlockID
	singleSourceType := prepared.req.singleSourceType
	if prepared.req.scope == "document" {
		singleSourceBlockID = ""
		singleSourceType = ""
	}
	convRes, convErr := ai.ConvertAuthoringOutputToKDoc(chatResp.Content, ai.ConvertOptions{
		SingleSourceBlockID:   singleSourceBlockID,
		SingleSourceBlockType: singleSourceType,
	})
	if convErr != nil {
		code := "CONVERSION_FAILED"
		a.recordAuthoringUsage(prepared, latencyMs, chatResp.Usage, ai.UsageStatusFailed, &code)
		_ = writeSSE("error", map[string]any{
			"code":    "AI_UNAVAILABLE",
			"message": "failed to validate generated content as KDoc V1",
			"status":  http.StatusServiceUnavailable,
		})
		return
	}

	if err := writeSSE("delta", map[string]any{
		"text":        "",
		"kdocPreview": convRes.Document,
	}); err != nil {
		errCode := "CLIENT_CANCELLED"
		a.recordAuthoringUsage(prepared, latencyMs, chatResp.Usage, ai.UsageStatusCancelled, &errCode)
		return
	}

	if len(authCtx.KnowledgeChunks) > 0 {
		citations := make([]map[string]any, 0, len(authCtx.KnowledgeChunks))
		for idx, item := range authCtx.KnowledgeChunks {
			entry := map[string]any{
				"index":       idx + 1,
				"kind":        item.Kind,
				"id":          item.ID,
				"title":       item.Title,
				"headingPath": item.HeadingPath,
				"snippet":     item.Snippet,
			}
			if item.BlockID != "" {
				entry["blockId"] = item.BlockID
			}
			citations = append(citations, entry)
		}
		if err := writeSSE("citations", map[string]any{"citations": citations}); err != nil {
			errCode := "CLIENT_CANCELLED"
			a.recordAuthoringUsage(prepared, latencyMs, chatResp.Usage, ai.UsageStatusCancelled, &errCode)
			return
		}
	}

	finishReason := "stop"
	if chatResp.FinishReason == "cancelled" || chatResp.FinishReason == "grounded_refusal" {
		finishReason = chatResp.FinishReason
	}
	if err := writeSSE("done", map[string]any{
		"finishReason": finishReason,
		"usage": map[string]any{
			"promptTokens":     chatResp.Usage.PromptTokens,
			"completionTokens": chatResp.Usage.CompletionTokens,
		},
		"contextMeta": authCtx.Meta,
	}); err != nil {
		errCode := "CLIENT_CANCELLED"
		a.recordAuthoringUsage(prepared, latencyMs, chatResp.Usage, ai.UsageStatusCancelled, &errCode)
		return
	}

	usedModel := chatResp.Model
	if usedModel == "" {
		usedModel = prepared.endpoint.Model
	}
	prepared.endpoint.Model = usedModel
	a.recordAuthoringUsage(prepared, latencyMs, chatResp.Usage, ai.UsageStatusSucceeded, nil)
	a.aiStructuredLogger().InfoContext(ctx, "ai authoring stream completed",
		"organizationId", prepared.orgID,
		"projectId", prepared.projectID,
		"actorId", prepared.actorID,
		"targetType", prepared.req.targetType,
		"action", prepared.req.action,
		"model", usedModel,
		"promptTokens", chatResp.Usage.PromptTokens,
		"completionTokens", chatResp.Usage.CompletionTokens,
		"latencyMs", latencyMs,
		"knowledgeRequested", authCtx.Meta.KnowledgeRequested,
		"knowledgeAvailable", authCtx.Meta.KnowledgeAvailable,
		"preservedSourceBlockId", convRes.PreservedSourceID,
		"degradedBlocks", convRes.DegradedCount,
	)
}

func (a *API) prepareAuthoringStream(ctx context.Context, projectID string, wire *projectWire) (preparedAuthoringStream, *projectResponse, error) {
	var out preparedAuthoringStream
	if len(wire.request.URL.Query()) > 0 {
		return out, problem("MALFORMED_REQUEST"), nil
	}

	tx, err := a.db.Begin(ctx)
	if err != nil {
		return out, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	auth, reject, err := readRequestPrincipal(ctx, tx, wire.request, false)
	if reject != nil || err != nil {
		return out, reject, err
	}
	if auth.Method != "bearer" {
		if rej := a.csrfReject(wire.request); rej != nil {
			return out, rej, nil
		}
	}
	if auth.MustChangePassword {
		return out, problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if reject := readOnlyBearerWriteReject(auth, wire.request.Method); reject != nil {
		return out, reject, nil
	}
	if !idPattern.MatchString(projectID) {
		return out, invalid("/projectId"), nil
	}

	s := &projectSession{
		ctx:       ctx,
		tx:        tx,
		principal: auth.UserID,
		auth:      auth,
		wire:      wire,
		api:       a,
	}

	proj, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return out, reject, err
	}

	parsed, rej := parseAuthoringStreamRequest(wire.body)
	if rej != nil {
		return out, rej, nil
	}

	title, bodyMap, reject, err := s.authorizeAuthoringTarget(proj, parsed)
	if reject != nil || err != nil {
		return out, reject, err
	}

	orgRow, err := s.loadOrgAISettings(proj.OrganizationId, false)
	if err != nil {
		return out, nil, err
	}
	projRow, err := s.loadProjectAISettings(projectID, proj.OrganizationId, false)
	if err != nil {
		return out, nil, err
	}
	if !orgRow.enabled || !projRow.authoringEnabled {
		return out, problem("AI_FEATURE_DISABLED"), nil
	}

	orgCfg, err := a.buildOrgAIConfig(orgRow)
	if err != nil {
		return out, nil, err
	}
	ep, epErr := ai.ResolveCapability(orgCfg, a.aiConfig, ai.CapabilityChat, false)
	if epErr != nil && !errors.Is(epErr, ai.ErrProviderUnconfigured) {
		if errors.Is(epErr, ai.ErrOrganizationDisabled) {
			return out, problem("AI_FEATURE_DISABLED"), nil
		}
		return out, nil, epErr
	}

	rpmLimit := a.aiConfig.MaxRateLimitRPM
	if rpmLimit <= 0 || rpmLimit > ai.DefaultMaxRateLimitRPM {
		rpmLimit = ai.DefaultMaxRateLimitRPM
	}
	decision := a.aiLimiter.Allow("authoring:"+projectID+":"+auth.UserID, rpmLimit)
	if !decision.Allowed {
		modelName := ep.Model
		if modelName == "" {
			modelName = "unconfigured"
		}
		errCode := "AI_RATE_LIMITED"
		projCopy := projectID
		actorCopy := auth.UserID
		_ = tx.Rollback(ctx)
		ai.RecordBestEffort(context.Background(), a.aiUsage, ai.UsageEvent{
			OrganizationID: proj.OrganizationId,
			ProjectID:      &projCopy,
			ActorUserID:    &actorCopy,
			Feature:        "authoring",
			Model:          modelName,
			Status:         ai.UsageStatusRateLimited,
			ErrorCode:      &errCode,
			CreatedAt:      time.Now().UTC(),
		})
		return out, rateLimitedResponse(decision), nil
	}

	if ep.Source == ai.SourceUnconfigured || ep.BaseURL == "" || ep.Model == "" {
		return out, problem("AI_UNAVAILABLE"), nil
	}
	if _, err := ai.ValidateEndpointURLSSRF(ep.BaseURL, a.aiConfig.AllowLoopback, a.aiConfig.AllowPrivate); err != nil {
		return out, problem("AI_UNAVAILABLE"), nil
	}

	out = preparedAuthoringStream{
		orgID:     proj.OrganizationId,
		projectID: projectID,
		actorID:   auth.UserID,
		endpoint:  ep,
		req:       parsed,
		contextReq: ai.AuthoringContextRequest{
			OrganizationID:      proj.OrganizationId,
			ProjectID:           projectID,
			TargetType:          parsed.targetType,
			EntityID:            parsed.entityID,
			Locale:              parsed.locale,
			Title:               title,
			Body:                bodyMap,
			Action:              parsed.action,
			Instruction:         parsed.instruction,
			SelectedText:        parsed.selectedText,
			SurroundingContext:  parsed.surroundingContext,
			TargetLocale:        parsed.targetLocale,
			Tone:                parsed.tone,
			UseProjectKnowledge: parsed.useProjectKnowledge,
			ActorUserID:         auth.UserID,
		},
	}
	return out, nil, nil
}

func (s *projectSession) authorizeAuthoringTarget(proj coreapi.Project, parsed parsedAuthoringStreamRequest) (title string, bodyMap map[string]any, reject *projectResponse, err error) {
	switch parsed.targetType {
	case "document":
		var docProj string
		err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM documents WHERE id = $1 AND deleted_at IS NULL`, parsed.entityID).Scan(&docProj)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && docProj != string(proj.ProjectId)) {
			return "", nil, problem("NOT_FOUND"), nil
		}
		if err != nil {
			return "", nil, nil, err
		}
		docRow, reject, err := s.loadDocument(parsed.entityID, false)
		if reject != nil || err != nil {
			return "", nil, reject, err
		}
		if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("edit")) {
			return "", nil, problem("FORBIDDEN"), nil
		}
		if proj.Lifecycle == "archived" || docRow.projectArchived || docRow.spaceArchived {
			return "", nil, problem("ARCHIVED"), nil
		}
		var state string
		var rawBody []byte
		err = s.tx.QueryRow(s.ctx, `
			SELECT v.editorial_state, w.title, w.body
			FROM document_variants v
			JOIN document_working_copies w USING (document_id, locale)
			WHERE v.document_id = $1 AND v.locale = $2 AND v.deleted_at IS NULL`,
			parsed.entityID, parsed.locale,
		).Scan(&state, &title, &rawBody)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil, problem("NOT_FOUND"), nil
		}
		if err != nil {
			return "", nil, nil, err
		}
		if state == "archived" {
			return "", nil, problem("ARCHIVED"), nil
		}
		if err := json.Unmarshal(rawBody, &bodyMap); err != nil {
			slog.Error("decode AI authoring body", "error", err)
		}
		return title, bodyMap, nil, nil

	case "faq":
		var faqProj string
		err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM faqs WHERE id = $1 AND deleted_at IS NULL`, parsed.entityID).Scan(&faqProj)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && faqProj != string(proj.ProjectId)) {
			return "", nil, problem("NOT_FOUND"), nil
		}
		if err != nil {
			return "", nil, nil, err
		}
		if !slices.Contains(actionsFor(string(proj.Authorization.Role)), coreapi.PermissionAction("edit")) {
			return "", nil, problem("FORBIDDEN"), nil
		}
		if proj.Lifecycle == "archived" {
			return "", nil, problem("ARCHIVED"), nil
		}
		var state string
		var rawAnswer []byte
		err = s.tx.QueryRow(s.ctx, `
			SELECT v.editorial_state, w.question, w.answer
			FROM faq_variants v
			JOIN faq_working_copies w ON w.faq_id = v.faq_id AND w.locale = v.locale
			WHERE v.faq_id = $1 AND v.locale = $2 AND v.deleted_at IS NULL`,
			parsed.entityID, parsed.locale,
		).Scan(&state, &title, &rawAnswer)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", nil, problem("NOT_FOUND"), nil
		}
		if err != nil {
			return "", nil, nil, err
		}
		if state == "archived" {
			return "", nil, problem("ARCHIVED"), nil
		}
		if err := json.Unmarshal(rawAnswer, &bodyMap); err != nil {
			slog.Error("decode AI authoring answer", "error", err)
		}
		return title, bodyMap, nil, nil
	}
	return "", nil, invalid("/targetType"), nil
}

func parseAuthoringStreamRequest(body map[string]json.RawMessage) (parsedAuthoringStreamRequest, *projectResponse) {
	var out parsedAuthoringStreamRequest
	out.scope = "selection"
	if len(body) == 0 {
		return out, invalid("")
	}
	for k := range body {
		switch k {
		case "targetType", "entityId", "locale", "action", "scope",
			"instruction", "selectedText", "selectedKdoc",
			"surroundingContext", "targetLocale", "tone", "useProjectKnowledge":
		default:
			return out, invalid("")
		}
	}
	if !decodeNonEmptyString(body, "targetType", &out.targetType) || (out.targetType != "document" && out.targetType != "faq") {
		return out, invalid("/targetType")
	}
	if !decodeNonEmptyString(body, "entityId", &out.entityID) || !idPattern.MatchString(out.entityID) {
		return out, invalid("/entityId")
	}
	if !decodeNonEmptyString(body, "locale", &out.locale) || !localePattern.MatchString(out.locale) {
		return out, invalid("/locale")
	}
	if !decodeNonEmptyString(body, "action", &out.action) || !coreapi.AiAuthoringAction(out.action).Valid() {
		return out, invalid("/action")
	}
	if rawScope, ok := body["scope"]; ok && string(rawScope) != "null" {
		var parsedScope string
		if json.Unmarshal(rawScope, &parsedScope) != nil || !coreapi.AiAuthoringScope(parsedScope).Valid() {
			return out, invalid("/scope")
		}
		out.scope = parsedScope
	}

	if rej := decodeOptionalBoundedString(body, "instruction", maxAiInstructionRunes, &out.instruction); rej != nil {
		return out, rej
	}
	selectedTextLimit := maxAiSelectedTextRunes
	if out.scope == "document" {
		selectedTextLimit = maxAiDocumentTextRunes
	}
	if rej := decodeOptionalBoundedString(body, "selectedText", selectedTextLimit, &out.selectedText); rej != nil {
		return out, rej
	}
	if rej := decodeOptionalBoundedString(body, "surroundingContext", maxAiSurroundingRunes, &out.surroundingContext); rej != nil {
		return out, rej
	}
	if rawTargetLoc, ok := body["targetLocale"]; ok && string(rawTargetLoc) != "null" {
		if json.Unmarshal(rawTargetLoc, &out.targetLocale) != nil || !localePattern.MatchString(out.targetLocale) {
			return out, invalid("/targetLocale")
		}
	}
	if rawTone, ok := body["tone"]; ok && string(rawTone) != "null" {
		if json.Unmarshal(rawTone, &out.tone) != nil || !coreapi.AiAuthoringTone(out.tone).Valid() {
			return out, invalid("/tone")
		}
	}
	if rawKnowledge, ok := body["useProjectKnowledge"]; ok {
		if string(rawKnowledge) == "null" || json.Unmarshal(rawKnowledge, &out.useProjectKnowledge) != nil {
			return out, invalid("/useProjectKnowledge")
		}
	}
	if rawKdoc, ok := body["selectedKdoc"]; ok && string(rawKdoc) != "null" {
		var docAny any
		if json.Unmarshal(rawKdoc, &docAny) != nil {
			return out, invalid("/selectedKdoc")
		}
		verdict, _ := documentValidator.Validate(docAny)
		if verdict != kdoc.VerdictValid {
			return out, invalid("/selectedKdoc")
		}
		docMap, _ := docAny.(map[string]any)
		out.selectedKdoc = docMap
		out.singleSourceBlockID, out.singleSourceType, _ = ai.ExtractSingleSourceBlock(docMap)
	}

	switch out.action {
	case "translate_selection":
		if out.targetLocale == "" {
			return out, invalid("/targetLocale")
		}
		if out.scope != "document" && strings.TrimSpace(out.selectedText) == "" && len(out.selectedKdoc) == 0 {
			return out, invalid("/selectedText")
		}
	case "tone":
		if out.tone == "" {
			return out, invalid("/tone")
		}
		if out.scope != "document" && strings.TrimSpace(out.selectedText) == "" && len(out.selectedKdoc) == 0 {
			return out, invalid("/selectedText")
		}
	case "draft":
		if out.scope != "document" && strings.TrimSpace(out.instruction) == "" && strings.TrimSpace(out.selectedText) == "" && strings.TrimSpace(out.surroundingContext) == "" {
			return out, invalid("/instruction")
		}
	case "continue":
		if out.scope != "document" && strings.TrimSpace(out.instruction) == "" && strings.TrimSpace(out.selectedText) == "" && strings.TrimSpace(out.surroundingContext) == "" {
			return out, invalid("/surroundingContext")
		}
	default:
		if out.scope != "document" && strings.TrimSpace(out.selectedText) == "" && len(out.selectedKdoc) == 0 && strings.TrimSpace(out.instruction) == "" {
			return out, invalid("/selectedText")
		}
	}
	return out, nil
}

func decodeNonEmptyString(body map[string]json.RawMessage, key string, dst *string) bool {
	raw, ok := body[key]
	if !ok || string(raw) == "null" {
		return false
	}
	var s string
	if json.Unmarshal(raw, &s) != nil || strings.TrimSpace(s) == "" {
		return false
	}
	*dst = s
	return true
}

func decodeOptionalBoundedString(body map[string]json.RawMessage, key string, maxRunes int, dst *string) *projectResponse {
	raw, ok := body[key]
	if !ok || string(raw) == "null" {
		return nil
	}
	var s string
	if json.Unmarshal(raw, &s) != nil || len(s) == 0 || utf8.RuneCountInString(s) > maxRunes {
		return invalid("/" + key)
	}
	*dst = s
	return nil
}

func rateLimitedResponse(decision ai.RateLimitDecision) *projectResponse {
	retrySec := int((decision.RetryAfter + time.Second - 1) / time.Second)
	if retrySec < 1 {
		retrySec = 1
	}
	resetEpoch := decision.ResetAt.UTC().Unix()
	if resetEpoch < 1 {
		resetEpoch = time.Now().UTC().Add(time.Duration(retrySec) * time.Second).Unix()
	}
	resp := problem("AI_RATE_LIMITED")
	resp.retryAfter = retrySec
	resp.headers = map[string]string{
		"X-RateLimit-Limit":     strconv.Itoa(max(decision.Limit, 1)),
		"X-RateLimit-Remaining": strconv.Itoa(max(decision.Remaining, 0)),
		"X-RateLimit-Reset":     strconv.FormatInt(resetEpoch, 10),
	}
	return resp
}

func authoringActionGuidance(action, tone, targetLocale string) string {
	switch action {
	case "polish":
		return "Action task: Polish the selected text for clarity, fluency, and accuracy while preserving its original meaning, scope, and block/paragraph granularity (if the selection is a single paragraph, output a single polished paragraph of comparable length unless the instruction explicitly asks to split or expand it)."
	case "rewrite":
		return "Action task: Rewrite ONLY the selected text so it reads more clearly and effectively while preserving its core meaning and bounded scope."
	case "expand":
		return "Action task: Elaborate on ONLY the selected text with concrete explanation and helpful technical detail, staying strictly within the topic of the selected text."
	case "shorten":
		return "Action task: Condense ONLY the selected text concisely while keeping its key technical meaning."
	case "tone":
		if tone != "" {
			return fmt.Sprintf("Action task: Rewrite ONLY the selected text in a %s tone while keeping its core meaning intact.", tone)
		}
		return "Action task: Adjust the tone of ONLY the selected text while keeping its core meaning intact."
	case "fix_grammar":
		return "Action task: Fix only grammar, spelling, typos, and punctuation in the selected text with minimal edits; preserve original wording and structure wherever already correct."
	case "translate_selection":
		if targetLocale != "" {
			return fmt.Sprintf("Action task: Translate ONLY the selected text faithfully into %s, preserving technical terminology and Markdown formatting.", targetLocale)
		}
		return "Action task: Translate ONLY the selected text faithfully into the target locale."
	case "structurize":
		return "Action task: Reorganize ONLY the selected text (or draft per instruction if no selection is given) into clean structured Markdown blocks (such as :::steps, :::tabs, :::details, callouts, tables, or lists)."
	case "continue":
		return "Action task: Continue writing naturally right after the selected text or cursor position. Output ONLY the new continuation; do not repeat the selected text or surrounding context."
	case "draft":
		return "Action task: Draft new content fulfilling the instruction and consistent with the surrounding context. Output ONLY the newly drafted content; do not repeat the surrounding context."
	default:
		return "Action task: Fulfill the requested authoring action concisely within the bounded target scope."
	}
}

func authoringDocumentActionGuidance(action, tone, targetLocale string) string {
	switch action {
	case "polish":
		return "Action task: Polish the entire document body for clarity, fluency, consistency, and professional technical style while preserving its original meaning, factual accuracy, and Markdown structure."
	case "rewrite":
		return "Action task: Rewrite the entire document body so it reads more clearly, logically, and effectively while preserving its core meaning, technical facts, and Markdown structure."
	case "expand":
		return "Action task: Expand the entire document body with helpful explanations, concrete examples, edge cases, and practical technical detail while preserving existing factual accuracy and code blocks."
	case "shorten":
		return "Action task: Condense the entire document body concisely, removing redundancy while preserving all key technical points, steps, and essential code examples."
	case "tone":
		if tone != "" {
			return fmt.Sprintf("Action task: Rewrite the entire document body in a %s tone while keeping its core technical meaning and structure intact.", tone)
		}
		return "Action task: Adjust the tone of the entire document body while keeping its core technical meaning intact."
	case "fix_grammar":
		return "Action task: Fix grammar, spelling, typos, and punctuation across the entire document body with minimal edits; preserve original wording, terminology, and structure wherever already correct."
	case "translate_selection":
		if targetLocale != "" {
			return fmt.Sprintf("Action task: Translate the entire document body faithfully into %s, preserving technical terminology and Markdown structure.", targetLocale)
		}
		return "Action task: Translate the entire document body faithfully into the target locale."
	case "structurize":
		return "Action task: Reorganize the entire document body into clean, well-structured Markdown blocks (headings, :::steps, :::tabs, :::details, callouts, tables, or lists)."
	case "continue":
		return "Action task: Continue and complete the document body naturally in the same style and structure."
	case "draft":
		return "Action task: Rewrite or draft the complete document body fulfilling the user instruction, aligned with the document title and context."
	default:
		return "Action task: Transform the entire document body according to the requested action."
	}
}

const authoringMarkdownFormatRules = "Produce clean Markdown using only standard headings, paragraphs, lists, task lists, blockquotes, callouts (> [!TIP]), fenced code blocks, dividers, pipe tables, :::steps, :::tabs, or :::details containers. " +
	"Container rules: use a plain ordered list (1. 2. 3.) for simple sequential points; reserve :::steps for multi-stage procedural workflows and wrap each step in its own :::step[Title] ... ::: block (omit redundant leading numbers like '1.' in Title, and never put a single ordered list inside :::steps); wrap each tab inside :::tabs with :::tab[Label] ... :::. " +
	"Never output raw HTML, <script> tags, javascript: URLs, or invented image/document/snippet/api references."

func buildAuthoringChatRequest(prepared preparedAuthoringStream, authCtx ai.AuthoringContext) ai.ChatRequest {
	if prepared.req.scope == "document" {
		docContent := strings.TrimSpace(prepared.req.selectedText)
		if docContent == "" && len(prepared.contextReq.Body) > 0 {
			docContent = ai.ExtractKDocPlainExcerpt(prepared.contextReq.Body, maxAiDocumentTextRunes)
		}
		sysPrompt := "You are DocFabric's controlled technical authoring assistant. " +
			"Output ONLY the complete updated document body in clean Markdown. " +
			"Do not add conversational preamble, explanations, labels like 'Result:', or outer markdown code fences wrapping the whole response. " +
			authoringDocumentActionGuidance(prepared.req.action, prepared.req.tone, prepared.req.targetLocale) + " " +
			authoringMarkdownFormatRules

		var user strings.Builder
		fmt.Fprintf(&user, "TargetType: %s\nLocale: %s\nScope: document\nAction: %s\n", prepared.req.targetType, prepared.req.locale, prepared.req.action)
		if prepared.req.tone != "" {
			fmt.Fprintf(&user, "Tone: %s\n", prepared.req.tone)
		}
		if prepared.req.targetLocale != "" {
			fmt.Fprintf(&user, "TargetLocale: %s\n", prepared.req.targetLocale)
		}
		if prepared.req.instruction != "" {
			fmt.Fprintf(&user, "Instruction: %s\n", prepared.req.instruction)
		}
		if authCtx.TargetTitle != "" {
			fmt.Fprintf(&user, "DocumentTitle: %s\n", authCtx.TargetTitle)
		}
		if docContent != "" {
			fmt.Fprintf(&user, "\nDocumentBody (transform this full document body):\n<<<DOCUMENT_BODY>>>\n%s\n<<<END_DOCUMENT_BODY>>>\n", docContent)
		}
		if len(authCtx.OutlineHeadings) > 0 {
			fmt.Fprintf(&user, "\nOutline: %s\n", strings.Join(authCtx.OutlineHeadings, " | "))
		}
		appendAuthoringKnowledgeContext(&user, authCtx.KnowledgeChunks)
		return ai.ChatRequest{
			Messages: []ai.ChatMessage{
				{Role: "system", Content: sysPrompt},
				{Role: "user", Content: user.String()},
			},
			Temperature:     prepared.endpoint.Temperature,
			MaxOutputTokens: prepared.endpoint.MaxOutputTokens,
		}
	}

	isInsertAction := prepared.req.action == "draft" || prepared.req.action == "continue"
	selectedBlockText := ""
	if prepared.req.selectedText == "" && len(prepared.req.selectedKdoc) > 0 {
		selectedBlockText = ai.ExtractKDocPlainExcerpt(prepared.req.selectedKdoc, 2000)
	}
	hasTargetSelection := prepared.req.selectedText != "" || selectedBlockText != ""
	// For selection-transform actions (rewrite, polish, expand, shorten, tone,
	// fix_grammar, translate_selection, or structurize with selected text),
	// omit the full document outline and surrounding paragraphs so the LLM stays
	// strictly scoped to the selected text instead of rewriting the whole doc.
	includeOutlineAndExcerpt := isInsertAction || !hasTargetSelection

	scopeRule := "Output ONLY the direct replacement for SelectedText. "
	if isInsertAction {
		scopeRule = "Output ONLY the new content to insert. "
	}

	sysPrompt := "You are DocFabric's controlled technical authoring assistant. " +
		scopeRule +
		"Never repeat, summarize, or rewrite ReferenceContext (Title, Outline, or SurroundingContext), and never generate extra sections or headings unless explicitly requested. " +
		"Do not add conversational preamble, explanations, labels like 'Result:', or outer markdown code fences wrapping the whole response. " +
		authoringActionGuidance(prepared.req.action, prepared.req.tone, prepared.req.targetLocale) + " " +
		authoringMarkdownFormatRules

	var user strings.Builder
	fmt.Fprintf(&user, "TargetType: %s\nLocale: %s\nAction: %s\n", prepared.req.targetType, prepared.req.locale, prepared.req.action)
	if prepared.req.tone != "" {
		fmt.Fprintf(&user, "Tone: %s\n", prepared.req.tone)
	}
	if prepared.req.targetLocale != "" {
		fmt.Fprintf(&user, "TargetLocale: %s\n", prepared.req.targetLocale)
	}
	if prepared.req.instruction != "" {
		fmt.Fprintf(&user, "Instruction: %s\n", prepared.req.instruction)
	}
	if prepared.req.selectedText != "" {
		fmt.Fprintf(&user, "\nSelectedText (transform this target text only):\n<<<SELECTED_TEXT>>>\n%s\n<<<END_SELECTED_TEXT>>>\n", prepared.req.selectedText)
	} else if selectedBlockText != "" {
		fmt.Fprintf(&user, "\nSelectedBlockText (transform this target block only):\n<<<SELECTED_TEXT>>>\n%s\n<<<END_SELECTED_TEXT>>>\n", selectedBlockText)
	}
	hasReferenceContext := authCtx.TargetTitle != "" ||
		(includeOutlineAndExcerpt && (len(authCtx.OutlineHeadings) > 0 || authCtx.LocalExcerpt != ""))
	if hasReferenceContext {
		user.WriteString("\nReferenceContext (read-only background; DO NOT copy, summarize, or generate sections for this):\n<<<REFERENCE_CONTEXT>>>\n")
		if authCtx.TargetTitle != "" {
			fmt.Fprintf(&user, "Title: %s\n", authCtx.TargetTitle)
		}
		if includeOutlineAndExcerpt && len(authCtx.OutlineHeadings) > 0 {
			fmt.Fprintf(&user, "Outline: %s\n", strings.Join(authCtx.OutlineHeadings, " | "))
		}
		if includeOutlineAndExcerpt && authCtx.LocalExcerpt != "" {
			fmt.Fprintf(&user, "SurroundingContext:\n%s\n", authCtx.LocalExcerpt)
		}
		user.WriteString("<<<END_REFERENCE_CONTEXT>>>\n")
	}
	appendAuthoringKnowledgeContext(&user, authCtx.KnowledgeChunks)
	return ai.ChatRequest{
		Messages: []ai.ChatMessage{
			{Role: "system", Content: sysPrompt},
			{Role: "user", Content: user.String()},
		},
		Temperature:     prepared.endpoint.Temperature,
		MaxOutputTokens: prepared.endpoint.MaxOutputTokens,
	}
}

func (a *API) recordAuthoringUsage(prepared preparedAuthoringStream, latencyMs int, usage ai.TokenUsage, status ai.UsageStatus, errorCode *string) {
	ctx, cancel := context.WithTimeout(context.Background(), aiUsageRecordingTimeout)
	defer cancel()
	projID := prepared.projectID
	actorID := prepared.actorID
	model := prepared.endpoint.Model
	if model == "" {
		model = "unconfigured"
	}
	ai.RecordBestEffort(ctx, a.aiUsage, ai.UsageEvent{
		OrganizationID:   prepared.orgID,
		ProjectID:        &projID,
		ActorUserID:      &actorID,
		Feature:          "authoring",
		Model:            model,
		PromptTokens:     max(usage.PromptTokens, 0),
		CompletionTokens: max(usage.CompletionTokens, 0),
		LatencyMs:        max(latencyMs, 0),
		Status:           status,
		ErrorCode:        errorCode,
		CreatedAt:        time.Now().UTC(),
	})
}

func appendAuthoringKnowledgeContext(user *strings.Builder, chunks []ai.AuthoringCitationSnippet) {
	if len(chunks) == 0 {
		return
	}
	user.WriteString("\nProjectKnowledgeContext (read-only authorized project references; use for factual accuracy without copying verbatim structure):\n<<<PROJECT_KNOWLEDGE>>>\n")
	for idx, c := range chunks {
		heading := strings.Join(c.HeadingPath, " > ")
		if heading == "" {
			heading = "(root)"
		}
		anchor := ""
		if c.BlockID != "" {
			anchor = " #" + c.BlockID
		}
		fmt.Fprintf(user, "[%d] (%s) %s | %s%s\n%s\n\n", idx+1, c.Kind, c.Title, heading, anchor, c.Snippet)
	}
	user.WriteString("<<<END_PROJECT_KNOWLEDGE>>>\n")
}
