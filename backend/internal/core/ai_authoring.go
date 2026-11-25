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
	maxAiSurroundingRunes   = 4000
	aiUsageRecordingTimeout = 3 * time.Second
)

func (a *API) authoringContextProvider() ai.AuthoringContextProvider {
	if a.authoringCtx == nil {
		return ai.DefaultAuthoringContextProvider{}
	}
	return a.authoringCtx
}

// WithAuthoringContextProvider overrides the AI authoring context provider
// (Phase A uses DefaultAuthoringContextProvider; P9-T008 injects RAG context).
func (a *API) WithAuthoringContextProvider(provider ai.AuthoringContextProvider) *API {
	if provider == nil {
		a.authoringCtx = ai.DefaultAuthoringContextProvider{}
		return a
	}
	a.authoringCtx = provider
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

// TranslateDocumentVariant awaits P9-T004 asynchronous Worker translation after
// P9-T003 transport/authorization preflight in ProjectHandler/pendingHandler.
func (a *API) TranslateDocumentVariant(ctx context.Context, r coreapi.TranslateDocumentVariantRequestObject) (coreapi.TranslateDocumentVariantResponseObject, error) {
	return nil, ErrNotImplemented
}

// ApplyAiJob awaits P9-T004 conditional draft application after P9-T003
// preflight checks in pendingHandler.
func (a *API) ApplyAiJob(ctx context.Context, r coreapi.ApplyAiJobRequestObject) (coreapi.ApplyAiJobResponseObject, error) {
	return nil, ErrNotImplemented
}

type parsedAuthoringStreamRequest struct {
	targetType          string
	entityID            string
	locale              string
	action              string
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

	convRes, convErr := ai.ConvertAuthoringOutputToKDoc(chatResp.Content, ai.ConvertOptions{
		SingleSourceBlockID:   prepared.req.singleSourceBlockID,
		SingleSourceBlockType: prepared.req.singleSourceType,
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

	auth, reject, err := readRequestPrincipal(ctx, tx, wire.request, true)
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
		err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM documents WHERE id = $1`, parsed.entityID).Scan(&docProj)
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
			WHERE v.document_id = $1 AND v.locale = $2`,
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
		_ = json.Unmarshal(rawBody, &bodyMap)
		return title, bodyMap, nil, nil

	case "faq":
		var faqProj string
		err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM faqs WHERE id = $1`, parsed.entityID).Scan(&faqProj)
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
			WHERE v.faq_id = $1 AND v.locale = $2`,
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
		_ = json.Unmarshal(rawAnswer, &bodyMap)
		return title, bodyMap, nil, nil
	}
	return "", nil, invalid("/targetType"), nil
}

func parseAuthoringStreamRequest(body map[string]json.RawMessage) (parsedAuthoringStreamRequest, *projectResponse) {
	var out parsedAuthoringStreamRequest
	if len(body) == 0 {
		return out, invalid("")
	}
	for k := range body {
		switch k {
		case "targetType", "entityId", "locale", "action",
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

	if rej := decodeOptionalBoundedString(body, "instruction", maxAiInstructionRunes, &out.instruction); rej != nil {
		return out, rej
	}
	if rej := decodeOptionalBoundedString(body, "selectedText", maxAiSelectedTextRunes, &out.selectedText); rej != nil {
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
		if strings.TrimSpace(out.selectedText) == "" && len(out.selectedKdoc) == 0 {
			return out, invalid("/selectedText")
		}
	case "tone":
		if out.tone == "" {
			return out, invalid("/tone")
		}
		if strings.TrimSpace(out.selectedText) == "" && len(out.selectedKdoc) == 0 {
			return out, invalid("/selectedText")
		}
	case "draft":
		if strings.TrimSpace(out.instruction) == "" && strings.TrimSpace(out.selectedText) == "" && strings.TrimSpace(out.surroundingContext) == "" {
			return out, invalid("/instruction")
		}
	case "continue":
		if strings.TrimSpace(out.instruction) == "" && strings.TrimSpace(out.selectedText) == "" && strings.TrimSpace(out.surroundingContext) == "" {
			return out, invalid("/surroundingContext")
		}
	default:
		if strings.TrimSpace(out.selectedText) == "" && len(out.selectedKdoc) == 0 && strings.TrimSpace(out.instruction) == "" {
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

func buildAuthoringChatRequest(prepared preparedAuthoringStream, authCtx ai.AuthoringContext) ai.ChatRequest {
	sysPrompt := "You are DocFabric's controlled technical authoring assistant. " +
		"Produce clean Markdown using only standard headings, paragraphs, lists, task lists, blockquotes, callouts (> [!TIP]), fenced code blocks, dividers, pipe tables, :::steps, :::tabs, or :::details containers. " +
		"Never output raw HTML, <script> tags, javascript: URLs, or invented image/document/snippet/api references."

	var user strings.Builder
	fmt.Fprintf(&user, "TargetType: %s\nLocale: %s\nAction: %s\n", prepared.req.targetType, prepared.req.locale, prepared.req.action)
	if authCtx.TargetTitle != "" {
		fmt.Fprintf(&user, "Title: %s\n", authCtx.TargetTitle)
	}
	if len(authCtx.OutlineHeadings) > 0 {
		fmt.Fprintf(&user, "Outline: %s\n", strings.Join(authCtx.OutlineHeadings, " | "))
	}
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
		fmt.Fprintf(&user, "SelectedText:\n%s\n", prepared.req.selectedText)
	} else if len(prepared.req.selectedKdoc) > 0 {
		if txt := ai.ExtractKDocPlainExcerpt(prepared.req.selectedKdoc, 2000); txt != "" {
			fmt.Fprintf(&user, "SelectedBlockText:\n%s\n", txt)
		}
	}
	if authCtx.LocalExcerpt != "" {
		fmt.Fprintf(&user, "SurroundingContext:\n%s\n", authCtx.LocalExcerpt)
	}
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

func (s *projectSession) pendingApplyAiJob(jobID string) (*projectResponse, error) {
	if len(s.wire.request.URL.Query()) > 0 {
		return problem("MALFORMED_REQUEST"), nil
	}
	if !idPattern.MatchString(jobID) {
		return invalid("/jobId"), nil
	}
	var orgID string
	var projectID *string
	err := s.tx.QueryRow(s.ctx, `SELECT organization_id, project_id FROM ai_jobs WHERE id = $1`, jobID).Scan(&orgID, &projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if projectID == nil {
		return problem("NOT_FOUND"), nil
	}
	proj, _, reject, err := s.loadProject(*projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(string(proj.Authorization.Role)), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if proj.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	orgRow, err := s.loadOrgAISettings(orgID, false)
	if err != nil {
		return nil, err
	}
	projRow, err := s.loadProjectAISettings(*projectID, orgID, false)
	if err != nil {
		return nil, err
	}
	if !orgRow.enabled || !projRow.authoringEnabled {
		return problem("AI_FEATURE_DISABLED"), nil
	}
	vals := s.wire.request.Header.Values("If-Match")
	if len(vals) == 0 {
		return problem("PRECONDITION_REQUIRED"), nil
	}
	if len(vals) != 1 || !etagPattern.MatchString(vals[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	return &projectResponse{status: http.StatusOK}, nil
}

func (s *projectSession) pendingTranslateVariant(docID string) (*projectResponse, error) {
	if len(s.wire.request.URL.Query()) > 0 {
		return problem("MALFORMED_REQUEST"), nil
	}
	if !idPattern.MatchString(docID) {
		return invalid("/documentId"), nil
	}
	var projectID string
	err := s.tx.QueryRow(s.ctx, `SELECT project_id FROM documents WHERE id = $1`, docID).Scan(&projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	proj, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	docRow, reject, err := s.loadDocument(docID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if !slices.Contains(actionsFor(docRow.role()), coreapi.PermissionAction("edit")) {
		return problem("FORBIDDEN"), nil
	}
	if proj.Lifecycle == "archived" || docRow.projectArchived || docRow.spaceArchived {
		return problem("ARCHIVED"), nil
	}
	orgRow, err := s.loadOrgAISettings(proj.OrganizationId, false)
	if err != nil {
		return nil, err
	}
	projRow, err := s.loadProjectAISettings(projectID, proj.OrganizationId, false)
	if err != nil {
		return nil, err
	}
	if !orgRow.enabled || !projRow.authoringEnabled {
		return problem("AI_FEATURE_DISABLED"), nil
	}
	keys := s.wire.request.Header.Values("Idempotency-Key")
	if len(keys) != 1 || !keyPattern.MatchString(keys[0]) {
		return problem("MALFORMED_REQUEST"), nil
	}
	return &projectResponse{status: http.StatusOK}, nil
}
