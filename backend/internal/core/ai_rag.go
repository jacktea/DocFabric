package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

const (
	maxAiAskQueryRunes       = 1000
	maxAiAskHistoryItems     = 20
	maxAiAskHistoryTurnRunes = 4000
	maxSearchEmbedTimeout    = 5 * time.Second
)

// AskProjectAi implements StrictServerInterface for skeleton probes when no
// database pool is attached; running servers serve SSE through ProjectHandler.
func (a *API) AskProjectAi(ctx context.Context, r coreapi.AskProjectAiRequestObject) (coreapi.AskProjectAiResponseObject, error) {
	return nil, ErrNotImplemented
}

// AskPublicSiteAi implements StrictServerInterface for skeleton probes when no
// database pool is attached; running servers serve SSE through ProjectHandler.
func (a *API) AskPublicSiteAi(ctx context.Context, r coreapi.AskPublicSiteAiRequestObject) (coreapi.AskPublicSiteAiResponseObject, error) {
	return nil, ErrNotImplemented
}

type resolvedOrgEmbedding struct {
	Endpoint ai.ResolvedEndpoint
	ModelKey string
	Embedder string
}

func (a *API) resolveOrgEmbeddingFromRow(row orgAISettingsRow) (resolvedOrgEmbedding, bool) {
	if !row.enabled {
		return resolvedOrgEmbedding{}, false
	}
	orgCfg, err := a.buildOrgAIConfig(row)
	if err != nil {
		return resolvedOrgEmbedding{}, false
	}
	ep, epErr := ai.ResolveCapability(orgCfg, a.aiConfig, ai.CapabilityEmbedding, false)
	if epErr != nil || ep.Source == ai.SourceUnconfigured || ep.BaseURL == "" || ep.Model == "" || ep.Dimensions <= 0 {
		return resolvedOrgEmbedding{}, false
	}
	if _, ssrfErr := ai.ValidateEndpointURLSSRF(ep.BaseURL, a.aiConfig.AllowLoopback, a.aiConfig.AllowPrivate); ssrfErr != nil {
		return resolvedOrgEmbedding{}, false
	}
	embedder, err := search.ChunkEmbedderName(ep.Dimensions)
	if err != nil {
		return resolvedOrgEmbedding{}, false
	}
	modelKey := search.EmbeddingModelKey(ep.BaseURL, ep.Model, ep.Dimensions)
	return resolvedOrgEmbedding{
		Endpoint: ep,
		ModelKey: modelKey,
		Embedder: embedder,
	}, true
}

func (a *API) resolveOrgEmbeddingQuery(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, orgID string) (resolvedOrgEmbedding, bool) {
	var row orgAISettingsRow
	err := q.QueryRow(ctx, `
		SELECT enabled, embedding_config, embedding_api_key_encrypted
		FROM organization_ai_settings
		WHERE organization_id = $1`, orgID,
	).Scan(&row.enabled, &row.embedRaw, &row.embedKeyEnc)
	if err != nil {
		return resolvedOrgEmbedding{}, false
	}
	return a.resolveOrgEmbeddingFromRow(row)
}

func (a *API) embedQueryVector(
	ctx context.Context,
	orgID string,
	projectID *string,
	siteID *string,
	actorUserID *string,
	sessionHash *string,
	feature string,
	emb resolvedOrgEmbedding,
	queryText string,
) ([]float32, bool) {
	trimmed := strings.TrimSpace(queryText)
	if trimmed == "" {
		return nil, false
	}
	callCtx := ctx
	var cancel context.CancelFunc
	timeout := a.aiConfig.RequestTimeout
	if timeout <= 0 || timeout > maxSearchEmbedTimeout {
		timeout = maxSearchEmbedTimeout
	}
	callCtx, cancel = context.WithTimeout(ctx, timeout)
	defer cancel()

	recordEmbedUsage := func(modelName string, promptTokens, latencyMs int, status ai.UsageStatus, errCode *string) {
		uCtx, uCancel := context.WithTimeout(context.Background(), aiUsageRecordingTimeout)
		defer uCancel()
		ai.RecordBestEffort(uCtx, a.aiUsage, ai.UsageEvent{
			OrganizationID: orgID,
			ProjectID:      projectID,
			SiteID:         siteID,
			ActorUserID:    actorUserID,
			SessionHash:    sessionHash,
			Feature:        feature,
			Model:          modelName,
			PromptTokens:   max(promptTokens, 0),
			LatencyMs:      latencyMs,
			Status:         status,
			ErrorCode:      errCode,
			CreatedAt:      time.Now().UTC(),
		})
	}

	started := time.Now()
	res, err := a.aiHTTPClient().CreateEmbeddings(callCtx, emb.Endpoint, ai.EmbeddingRequest{Inputs: []string{trimmed}})
	latencyMs := max(int(time.Since(started).Milliseconds()), 0)
	if err != nil {
		errCode := "EMBEDDING_UNAVAILABLE"
		var upErr *ai.UpstreamError
		if errors.As(err, &upErr) && upErr.DiagnosticCode != "" {
			errCode = upErr.DiagnosticCode
		}
		recordEmbedUsage(emb.Endpoint.Model, 0, latencyMs, ai.UsageStatusFailed, &errCode)
		return nil, false
	}
	if len(res.Embeddings) != 1 || len(res.Embeddings[0]) != emb.Endpoint.Dimensions {
		errCode := "EMBEDDING_DIMENSION_MISMATCH"
		recordEmbedUsage(emb.Endpoint.Model, 0, latencyMs, ai.UsageStatusFailed, &errCode)
		return nil, false
	}
	modelName := strings.TrimSpace(res.Model)
	if modelName == "" {
		modelName = emb.Endpoint.Model
	}
	recordEmbedUsage(modelName, res.Usage.PromptTokens, latencyMs, ai.UsageStatusSucceeded, nil)
	return res.Embeddings[0], true
}

type parsedAiAskRequest struct {
	query              string
	history            []ai.AskHistoryTurn
	locale             string
	anonymousSessionId string
}

func parseAiAskRequest(body map[string]json.RawMessage) (parsedAiAskRequest, *projectResponse) {
	var out parsedAiAskRequest
	if len(body) == 0 {
		return out, invalid("")
	}
	for k := range body {
		switch k {
		case "query", "history", "locale", "anonymousSessionId":
		default:
			return out, invalid("")
		}
	}
	if !decodeNonEmptyString(body, "query", &out.query) || utf8.RuneCountInString(strings.TrimSpace(out.query)) > maxAiAskQueryRunes {
		return out, invalid("/query")
	}
	out.query = strings.TrimSpace(out.query)

	if rawLocale, ok := body["locale"]; ok && string(rawLocale) != "null" {
		var loc string
		if json.Unmarshal(rawLocale, &loc) != nil || !localePattern.MatchString(loc) {
			return out, invalid("/locale")
		}
		out.locale = loc
	}

	if rawAnon, ok := body["anonymousSessionId"]; ok && string(rawAnon) != "null" {
		var anon string
		if json.Unmarshal(rawAnon, &anon) != nil || len(anon) < 16 || len(anon) > 128 {
			return out, invalid("/anonymousSessionId")
		}
		for _, ch := range anon {
			if !((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-') {
				return out, invalid("/anonymousSessionId")
			}
		}
		out.anonymousSessionId = anon
	}

	if rawHistory, ok := body["history"]; ok && string(rawHistory) != "null" {
		var rawTurns []json.RawMessage
		if json.Unmarshal(rawHistory, &rawTurns) != nil || len(rawTurns) > maxAiAskHistoryItems {
			return out, invalid("/history")
		}
		for _, rawTurn := range rawTurns {
			var m map[string]json.RawMessage
			if json.Unmarshal(rawTurn, &m) != nil || len(m) == 0 {
				return out, invalid("/history")
			}
			for k := range m {
				if k != "role" && k != "content" {
					return out, invalid("/history")
				}
			}
			var role, content string
			if !decodeNonEmptyString(m, "role", &role) || (role != "user" && role != "assistant") {
				return out, invalid("/history")
			}
			if !decodeNonEmptyString(m, "content", &content) || utf8.RuneCountInString(strings.TrimSpace(content)) > maxAiAskHistoryTurnRunes {
				return out, invalid("/history")
			}
			out.history = append(out.history, ai.AskHistoryTurn{
				Role:    role,
				Content: strings.TrimSpace(content),
			})
		}
	}
	return out, nil
}

func (a *API) streamProjectAiAskHTTP(ctx context.Context, w http.ResponseWriter, projectID string, wire *projectWire) {
	if a.db == nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	if len(wire.request.URL.Query()) > 0 {
		_ = problem("MALFORMED_REQUEST").write(w)
		return
	}

	tx, err := a.db.Begin(ctx)
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	auth, reject, err := readRequestPrincipal(ctx, tx, wire.request, false)
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	if reject != nil {
		_ = reject.write(w)
		return
	}
	if auth.Method != "bearer" {
		if rej := a.csrfReject(wire.request); rej != nil {
			_ = rej.write(w)
			return
		}
	}
	if auth.MustChangePassword {
		_ = problem("PASSWORD_CHANGE_REQUIRED").write(w)
		return
	}
	if reject := readOnlyBearerWriteReject(auth, wire.request.Method); reject != nil {
		_ = reject.write(w)
		return
	}
	if !idPattern.MatchString(projectID) {
		_ = invalid("/projectId").write(w)
		return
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
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	if reject != nil {
		_ = reject.write(w)
		return
	}

	orgRow, err := s.loadOrgAISettings(proj.OrganizationId, false)
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	projRow, err := s.loadProjectAISettings(projectID, proj.OrganizationId, false)
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	if !orgRow.enabled || !projRow.knowledgeAssistantEnabled {
		_ = problem("AI_FEATURE_DISABLED").write(w)
		return
	}

	parsed, rej := parseAiAskRequest(wire.body)
	if rej != nil {
		_ = rej.write(w)
		return
	}

	orgCfg, err := a.buildOrgAIConfig(orgRow)
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	chatEp, epErr := ai.ResolveCapability(orgCfg, a.aiConfig, ai.CapabilityChat, false)
	if epErr != nil && !errors.Is(epErr, ai.ErrProviderUnconfigured) {
		if errors.Is(epErr, ai.ErrOrganizationDisabled) {
			_ = problem("AI_FEATURE_DISABLED").write(w)
			return
		}
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}

	rpmLimit := a.aiMaxRateLimitRPM()
	decision := a.aiLimiter.Allow("ask-admin:"+projectID+":"+auth.UserID, rpmLimit)
	if !decision.Allowed {
		modelName := chatEp.Model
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
			Feature:        "rag_admin",
			Model:          modelName,
			Status:         ai.UsageStatusRateLimited,
			ErrorCode:      &errCode,
			CreatedAt:      time.Now().UTC(),
		})
		_ = rateLimitedResponse(decision).write(w)
		return
	}

	if chatEp.Source == ai.SourceUnconfigured || chatEp.BaseURL == "" || chatEp.Model == "" {
		_ = problem("AI_UNAVAILABLE").write(w)
		return
	}
	if _, err := ai.ValidateEndpointURLSSRF(chatEp.BaseURL, a.aiConfig.AllowLoopback, a.aiConfig.AllowPrivate); err != nil {
		_ = problem("AI_UNAVAILABLE").write(w)
		return
	}
	if a.search == nil {
		_ = problem("AI_UNAVAILABLE").write(w)
		return
	}

	scope, scopeReject, err := resolveAdminSearchScope(ctx, tx, projectID, auth.UserID, string(proj.Authorization.Role), "", nil, nil, "", "")
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	if scopeReject != nil {
		_ = scopeReject.write(w)
		return
	}

	embCfg, embConfigured := a.resolveOrgEmbeddingFromRow(orgRow)
	_ = tx.Rollback(ctx)

	trimmedHistory := ai.TrimHistory(parsed.history, ai.DefaultRAGMaxHistoryTurns, ai.DefaultRAGMaxHistoryRunes)
	searchQuery, rewriteUsage, _ := ai.ContextualizeQuery(ctx, a.aiClient, chatEp, parsed.query, trimmedHistory)

	var hits []search.HybridChunkHit
	usedVector := false
	if !scope.provablyEmpty {
		filter := scope.filter
		if parsed.locale != "" {
			filter += fmt.Sprintf(" AND (locale = %q OR kind = \"api_contract\")", parsed.locale)
		}
		var vec []float32
		if embConfigured {
			projCopy := projectID
			actorCopy := auth.UserID
			vec, usedVector = a.embedQueryVector(ctx, proj.OrganizationId, &projCopy, nil, &actorCopy, nil, "rag_embedding", embCfg, searchQuery)
		}
		var retrieveErr error
		hits, usedVector, retrieveErr = a.retrieveAdminRAGChunks(ctx, projectID, filter, searchQuery, embCfg, embConfigured, vec, usedVector)
		if retrieveErr != nil {
			_ = problem("AI_UNAVAILABLE").write(w)
			return
		}
	}

	projCopy := projectID
	actorCopy := auth.UserID
	a.executeGroundedRAGStream(ctx, w, ragStreamParams{
		orgID:        proj.OrganizationId,
		projectID:    &projCopy,
		actorUserID:  &actorCopy,
		feature:      "rag_admin",
		query:        parsed.query,
		locale:       parsed.locale,
		history:      trimmedHistory,
		chatEp:       chatEp,
		hits:         hits,
		usedVector:   usedVector,
		includeRoute: false,
		rewriteUsage: rewriteUsage,
	})
}

func (a *API) retrieveAdminRAGChunks(
	ctx context.Context,
	projectID, filter, searchQuery string,
	embCfg resolvedOrgEmbedding,
	embConfigured bool,
	vec []float32,
	usedVector bool,
) ([]search.HybridChunkHit, bool, error) {
	if chunkClient, ok := a.search.(ChunkSearchClient); ok {
		params := search.HybridChunkQueryParams{
			Q:      searchQuery,
			Filter: filter,
			Offset: 0,
			Limit:  16,
		}
		if usedVector && embConfigured && len(vec) > 0 {
			params.Filter = filter + fmt.Sprintf(" AND embeddingModelKey = %q", embCfg.ModelKey)
			params.Embedder = embCfg.Embedder
			params.Vector = vec
			params.SemanticRatio = 0.7
		}
		res, err := chunkClient.SearchAdminChunks(ctx, params)
		if err == nil {
			if len(res.Hits) > 0 {
				return res.Hits, usedVector, nil
			}
			// If hybrid with modelKey had 0 hits, check if chunk index is unbuilt/rebuilding for that modelKey.
			if usedVector {
				hasChunks, hcErr := chunkClient.HasAdminChunks(ctx, projectID, embCfg.ModelKey)
				if hcErr == nil && hasChunks {
					return nil, true, nil
				}
				// Try keyword chunk search without modelKey filter before falling back to document index.
				kwRes, kwErr := chunkClient.SearchAdminChunks(ctx, search.HybridChunkQueryParams{
					Q:      searchQuery,
					Filter: filter,
					Offset: 0,
					Limit:  16,
				})
				if kwErr == nil && len(kwRes.Hits) > 0 {
					return kwRes.Hits, false, nil
				}
			} else {
				hasAny, hcErr := chunkClient.HasAdminChunks(ctx, projectID, "")
				if hcErr == nil && hasAny {
					return nil, false, nil
				}
			}
		} else if usedVector && !isMeiliConnectionErr(err) {
			// Fallback to keyword chunk search if embedder/index unavailable.
			kwRes, kwErr := chunkClient.SearchAdminChunks(ctx, search.HybridChunkQueryParams{
				Q:      searchQuery,
				Filter: filter,
				Offset: 0,
				Limit:  16,
			})
			if kwErr == nil && len(kwRes.Hits) > 0 {
				return kwRes.Hits, false, nil
			}
		}
	}

	// Fallback to existing admin document BM25 index when chunk index is absent or empty.
	docRes, err := a.search.SearchAdmin(ctx, search.SearchQueryParams{
		Q:      searchQuery,
		Filter: filter,
		Offset: 0,
		Limit:  12,
	})
	if err != nil {
		return nil, false, err
	}
	out := make([]search.HybridChunkHit, 0, len(docRes.Hits))
	for _, h := range docRes.Hits {
		entityID := h.DocumentID
		if h.Kind == "faq" && h.FaqID != "" {
			entityID = h.FaqID
		} else if h.Kind == "api_contract" && h.APIDefinitionID != "" {
			entityID = h.APIDefinitionID
		}
		out = append(out, search.HybridChunkHit{
			ChunkKey:    h.DocumentKey,
			IndexID:     h.IndexID,
			Kind:        h.Kind,
			ProjectID:   h.ProjectID,
			EntityID:    entityID,
			Locale:      h.Locale,
			Title:       h.Title,
			HeadingPath: []string{},
			BodyText:    h.BodyText,
		})
	}
	return out, false, nil
}

func (a *API) streamPublicSiteAiAskHTTP(ctx context.Context, w http.ResponseWriter, siteID string, r *http.Request) {
	writePublicProblem := func(status int, body any, extraHeaders map[string]string) {
		w.Header().Set("Content-Type", "application/problem+json")
		w.Header().Set("Cache-Control", "no-store")
		for k, v := range extraHeaders {
			w.Header().Set(k, v)
		}
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(body)
	}

	if a.db == nil {
		writePublicProblem(http.StatusInternalServerError, map[string]any{
			"type": "urn:docfabric:problem:internal-error", "title": "Internal error", "status": 500, "code": "INTERNAL_ERROR", "traceId": newTraceID(),
		}, nil)
		return
	}
	if !idPattern.MatchString(siteID) {
		writePublicProblem(http.StatusNotFound, publicNotFoundProblem(), nil)
		return
	}

	serving, err := search.LoadServingPublicationMeta(ctx, a.db, siteID)
	if err != nil {
		writePublicProblem(http.StatusServiceUnavailable, coreapi.AiUnavailableProblem{
			Code: "AI_UNAVAILABLE", Status: 503, Title: "AI provider unavailable", TraceId: newTraceID(), Type: "urn:docfabric:problem:ai-unavailable",
		}, nil)
		return
	}
	if serving == nil {
		writePublicProblem(http.StatusNotFound, publicNotFoundProblem(), nil)
		return
	}

	var restrictedActorID *string
	switch serving.AccessMode {
	case "public":
		// Public mode ignores any supplied credential.
	case "restricted":
		if authErr := a.authorizePublicReader(ctx, serving.ProjectID); authErr != nil {
			switch authErr {
			case errPublicUnauthenticated:
				writePublicProblem(http.StatusUnauthorized, publicUnauthenticatedProblem(), map[string]string{"WWW-Authenticate": "Bearer"})
			case errPublicForbidden:
				writePublicProblem(http.StatusForbidden, publicForbiddenProblem(), nil)
			default:
				writePublicProblem(http.StatusServiceUnavailable, coreapi.AiUnavailableProblem{
					Code: "AI_UNAVAILABLE", Status: 503, Title: "AI provider unavailable", TraceId: newTraceID(), Type: "urn:docfabric:problem:ai-unavailable",
				}, nil)
			}
			return
		}
		if principal, ok := publicReaderPrincipalFrom(ctx); ok {
			uid := principal.UserID
			restrictedActorID = &uid
		}
	default:
		writePublicProblem(http.StatusNotFound, publicNotFoundProblem(), nil)
		return
	}

	if len(r.URL.Query()) > 0 {
		writePublicProblem(http.StatusBadRequest, publicMalformedProblem(), nil)
		return
	}
	bodyMap, status := readJSONObject(w, r, 1<<20)
	if status != readBodyOK {
		writePublicProblem(http.StatusBadRequest, publicMalformedProblem(), nil)
		return
	}

	tx, err := a.db.Begin(ctx)
	if err != nil {
		writePublicProblem(http.StatusInternalServerError, map[string]any{
			"type": "urn:docfabric:problem:internal-error", "title": "Internal error", "status": 500, "code": "INTERNAL_ERROR", "traceId": newTraceID(),
		}, nil)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var orgID string
	if err := tx.QueryRow(ctx, `SELECT organization_id FROM projects WHERE id = $1`, serving.ProjectID).Scan(&orgID); err != nil {
		writePublicProblem(http.StatusNotFound, publicNotFoundProblem(), nil)
		return
	}
	s := &projectSession{ctx: ctx, tx: tx, api: a}
	orgRow, err := s.loadOrgAISettings(orgID, false)
	if err != nil {
		writePublicProblem(http.StatusServiceUnavailable, coreapi.AiUnavailableProblem{
			Code: "AI_UNAVAILABLE", Status: 503, Title: "AI provider unavailable", TraceId: newTraceID(), Type: "urn:docfabric:problem:ai-unavailable",
		}, nil)
		return
	}
	siteRow, err := s.loadSiteAISettings(siteID, orgID, false)
	if err != nil {
		writePublicProblem(http.StatusServiceUnavailable, coreapi.AiUnavailableProblem{
			Code: "AI_UNAVAILABLE", Status: 503, Title: "AI provider unavailable", TraceId: newTraceID(), Type: "urn:docfabric:problem:ai-unavailable",
		}, nil)
		return
	}
	if !orgRow.enabled || !siteRow.readerQaEnabled {
		_ = problem("AI_FEATURE_DISABLED").write(w)
		return
	}

	parsed, rej := parseAiAskRequest(bodyMap)
	if rej != nil {
		_ = rej.write(w)
		return
	}

	orgCfg, err := a.buildOrgAIConfig(orgRow)
	if err != nil {
		writePublicProblem(http.StatusServiceUnavailable, coreapi.AiUnavailableProblem{
			Code: "AI_UNAVAILABLE", Status: 503, Title: "AI provider unavailable", TraceId: newTraceID(), Type: "urn:docfabric:problem:ai-unavailable",
		}, nil)
		return
	}
	chatEp, epErr := ai.ResolveCapability(orgCfg, a.aiConfig, ai.CapabilityChat, false)
	if epErr != nil && !errors.Is(epErr, ai.ErrProviderUnconfigured) {
		if errors.Is(epErr, ai.ErrOrganizationDisabled) {
			_ = problem("AI_FEATURE_DISABLED").write(w)
			return
		}
		writePublicProblem(http.StatusServiceUnavailable, coreapi.AiUnavailableProblem{
			Code: "AI_UNAVAILABLE", Status: 503, Title: "AI provider unavailable", TraceId: newTraceID(), Type: "urn:docfabric:problem:ai-unavailable",
		}, nil)
		return
	}

	rpmLimit := siteRow.rateLimitRpm
	maxRPM := a.aiMaxRateLimitRPM()
	if rpmLimit <= 0 {
		rpmLimit = 20
	}
	if rpmLimit > maxRPM {
		rpmLimit = maxRPM
	}
	clientIP := a.extractClientIP(r)
	anonSession := parsed.anonymousSessionId
	if anonSession == "" {
		anonSession = strings.TrimSpace(r.Header.Get("X-DocFabric-Anonymous-Session"))
	}
	if anonSession == "" {
		if c, cErr := r.Cookie("docfabric_anon"); cErr == nil {
			anonSession = strings.TrimSpace(c.Value)
		}
	}
	sessionSum := sha256.Sum256([]byte("site:" + siteID + ":" + clientIP + ":" + anonSession))
	sessionHash := hex.EncodeToString(sessionSum[:])
	// Rate-limit key never trusts client-controlled anonymousSessionId: public
	// asks are keyed by verified clientIP (with IPv6 normalized to /64 to prevent
	// SLAAC address-rotation bypass), restricted asks by authenticated user.
	limiterKey := "ask-site:" + siteID + ":" + normalizeRateLimitIP(clientIP)
	if restrictedActorID != nil && *restrictedActorID != "" {
		limiterKey = "ask-site:" + siteID + ":user:" + *restrictedActorID
	}
	decision := a.aiLimiter.Allow(limiterKey, rpmLimit)
	if !decision.Allowed {
		modelName := chatEp.Model
		if modelName == "" {
			modelName = "unconfigured"
		}
		errCode := "AI_RATE_LIMITED"
		projCopy := serving.ProjectID
		siteCopy := siteID
		_ = tx.Rollback(ctx)
		ai.RecordBestEffort(context.Background(), a.aiUsage, ai.UsageEvent{
			OrganizationID: orgID,
			ProjectID:      &projCopy,
			SiteID:         &siteCopy,
			ActorUserID:    restrictedActorID,
			SessionHash:    &sessionHash,
			Feature:        "rag_reader",
			Model:          modelName,
			Status:         ai.UsageStatusRateLimited,
			ErrorCode:      &errCode,
			CreatedAt:      time.Now().UTC(),
		})
		_ = rateLimitedResponse(decision).write(w)
		return
	}

	if chatEp.Source == ai.SourceUnconfigured || chatEp.BaseURL == "" || chatEp.Model == "" {
		_ = problem("AI_UNAVAILABLE").write(w)
		return
	}
	if _, err := ai.ValidateEndpointURLSSRF(chatEp.BaseURL, a.aiConfig.AllowLoopback, a.aiConfig.AllowPrivate); err != nil {
		_ = problem("AI_UNAVAILABLE").write(w)
		return
	}
	if a.search == nil {
		_ = problem("AI_UNAVAILABLE").write(w)
		return
	}

	embCfg, embConfigured := a.resolveOrgEmbeddingFromRow(orgRow)
	_ = tx.Rollback(ctx)

	trimmedHistory := ai.TrimHistory(parsed.history, ai.DefaultRAGMaxHistoryTurns, ai.DefaultRAGMaxHistoryRunes)
	searchQuery, rewriteUsage, _ := ai.ContextualizeQuery(ctx, a.aiClient, chatEp, parsed.query, trimmedHistory)

	filter := fmt.Sprintf("siteId = %q AND publicationId = %q", siteID, serving.PublicationID)
	if parsed.locale != "" {
		filter += fmt.Sprintf(" AND locale = %q", parsed.locale)
	}

	var vec []float32
	usedVector := false
	if embConfigured {
		projCopy := serving.ProjectID
		siteCopy := siteID
		vec, usedVector = a.embedQueryVector(ctx, orgID, &projCopy, &siteCopy, restrictedActorID, &sessionHash, "rag_embedding", embCfg, searchQuery)
	}
	hits, usedVector, retrieveErr := a.retrieveReaderRAGChunks(ctx, siteID, serving.PublicationID, filter, searchQuery, embCfg, embConfigured, vec, usedVector)
	if retrieveErr != nil {
		_ = problem("AI_UNAVAILABLE").write(w)
		return
	}

	projCopy := serving.ProjectID
	siteCopy := siteID
	a.executeGroundedRAGStream(ctx, w, ragStreamParams{
		orgID:        orgID,
		projectID:    &projCopy,
		siteID:       &siteCopy,
		actorUserID:  restrictedActorID,
		sessionHash:  &sessionHash,
		feature:      "rag_reader",
		query:        parsed.query,
		locale:       parsed.locale,
		history:      trimmedHistory,
		chatEp:       chatEp,
		hits:         hits,
		usedVector:   usedVector,
		includeRoute: true,
		rewriteUsage: rewriteUsage,
	})
}

func (a *API) retrieveReaderRAGChunks(
	ctx context.Context,
	siteID, publicationID, filter, searchQuery string,
	embCfg resolvedOrgEmbedding,
	embConfigured bool,
	vec []float32,
	usedVector bool,
) ([]search.HybridChunkHit, bool, error) {
	if chunkClient, ok := a.search.(ChunkSearchClient); ok {
		params := search.HybridChunkQueryParams{
			Q:      searchQuery,
			Filter: filter,
			Offset: 0,
			Limit:  16,
		}
		if usedVector && embConfigured && len(vec) > 0 {
			params.Filter = filter + fmt.Sprintf(" AND embeddingModelKey = %q", embCfg.ModelKey)
			params.Embedder = embCfg.Embedder
			params.Vector = vec
			params.SemanticRatio = 0.7
		}
		res, err := chunkClient.SearchReaderChunks(ctx, params)
		if err == nil {
			if len(res.Hits) > 0 {
				return res.Hits, usedVector, nil
			}
			if usedVector {
				hasChunks, hcErr := chunkClient.HasReaderChunks(ctx, siteID, publicationID, embCfg.ModelKey)
				if hcErr == nil && hasChunks {
					return nil, true, nil
				}
				kwRes, kwErr := chunkClient.SearchReaderChunks(ctx, search.HybridChunkQueryParams{
					Q:      searchQuery,
					Filter: filter,
					Offset: 0,
					Limit:  16,
				})
				if kwErr == nil && len(kwRes.Hits) > 0 {
					return kwRes.Hits, false, nil
				}
			} else {
				hasAny, hcErr := chunkClient.HasReaderChunks(ctx, siteID, publicationID, "")
				if hcErr == nil && hasAny {
					return nil, false, nil
				}
			}
		} else if usedVector && !isMeiliConnectionErr(err) {
			kwRes, kwErr := chunkClient.SearchReaderChunks(ctx, search.HybridChunkQueryParams{
				Q:      searchQuery,
				Filter: filter,
				Offset: 0,
				Limit:  16,
			})
			if kwErr == nil && len(kwRes.Hits) > 0 {
				return kwRes.Hits, false, nil
			}
		}
	}

	docRes, err := a.search.SearchReader(ctx, search.SearchQueryParams{
		Q:      searchQuery,
		Filter: filter,
		Offset: 0,
		Limit:  12,
	})
	if err != nil {
		return nil, false, err
	}
	out := make([]search.HybridChunkHit, 0, len(docRes.Hits))
	for _, h := range docRes.Hits {
		entityID := h.DocumentID
		if h.Kind == "faq" && h.FaqID != "" {
			entityID = h.FaqID
		} else if h.Kind == "api_contract" && h.APIDefinitionID != "" {
			entityID = h.APIDefinitionID
		}
		out = append(out, search.HybridChunkHit{
			ChunkKey:    h.DocumentKey,
			IndexID:     h.IndexID,
			Kind:        h.Kind,
			SiteID:      h.SiteID,
			EntityID:    entityID,
			Locale:      h.Locale,
			Title:       h.Title,
			HeadingPath: []string{},
			BodyText:    h.BodyText,
			Route:       h.Route,
		})
	}
	return out, false, nil
}

type ragStreamParams struct {
	orgID        string
	projectID    *string
	siteID       *string
	actorUserID  *string
	sessionHash  *string
	feature      string
	query        string
	locale       string
	history      []ai.AskHistoryTurn
	chatEp       ai.ResolvedEndpoint
	hits         []search.HybridChunkHit
	usedVector   bool
	includeRoute bool
	rewriteUsage ai.TokenUsage
}

func (a *API) executeGroundedRAGStream(ctx context.Context, w http.ResponseWriter, params ragStreamParams) {
	minScore := ai.DefaultRAGMinKeywordScore
	if params.usedVector {
		minScore = ai.DefaultRAGMinHybridScore
	}
	selected, grounded := ai.SelectTopChunks(params.hits, ai.DefaultRAGTopK, minScore)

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

	if !grounded {
		refusalText := ai.DefaultGroundedRefusalMessage(params.locale, params.query)
		if err := writeSSE("delta", map[string]any{"text": refusalText}); err != nil {
			errCode := "CLIENT_CANCELLED"
			a.recordRAGUsage(params, 0, params.rewriteUsage, ai.UsageStatusCancelled, &errCode)
			return
		}
		if err := writeSSE("done", map[string]any{
			"finishReason": "grounded_refusal",
			"usage": map[string]any{
				"promptTokens":     max(params.rewriteUsage.PromptTokens, 0),
				"completionTokens": max(params.rewriteUsage.CompletionTokens, 0),
			},
		}); err != nil {
			errCode := "CLIENT_CANCELLED"
			a.recordRAGUsage(params, 0, params.rewriteUsage, ai.UsageStatusCancelled, &errCode)
			return
		}
		a.recordRAGUsage(params, 0, params.rewriteUsage, ai.UsageStatusSucceeded, nil)
		return
	}

	citations := ai.BuildCitations(selected, params.includeRoute)
	chatReq := ai.BuildRAGChatRequest(params.query, params.history, selected, params.chatEp, params.locale)

	started := time.Now()
	var writeErr error
	var prefixBuf strings.Builder
	passthrough := false
	llmRefused := false

	chatResp, streamErr := a.aiHTTPClient().ChatCompletionStream(ctx, params.chatEp, chatReq, func(chunk ai.ChatStreamChunk) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if chunk.Delta == "" {
			return nil
		}
		if passthrough {
			if err := writeSSE("delta", map[string]any{"text": chunk.Delta}); err != nil {
				writeErr = err
				return err
			}
			return nil
		}
		prefixBuf.WriteString(chunk.Delta)
		accumulated := prefixBuf.String()
		trimmed := strings.TrimLeft(accumulated, " \t\r\n")
		if trimmed == "" {
			return nil
		}
		if strings.HasPrefix(trimmed, ai.GroundedRefusalPrefix) {
			llmRefused = true
			passthrough = true
			cleaned := strings.TrimLeft(strings.TrimPrefix(trimmed, ai.GroundedRefusalPrefix), " \t")
			if cleaned != "" {
				if err := writeSSE("delta", map[string]any{"text": cleaned}); err != nil {
					writeErr = err
					return err
				}
			}
			return nil
		}
		if strings.HasPrefix(ai.GroundedRefusalPrefix, trimmed) {
			// Still matches prefix of INSUFFICIENT_EVIDENCE: — wait for more bytes.
			return nil
		}
		passthrough = true
		if err := writeSSE("delta", map[string]any{"text": accumulated}); err != nil {
			writeErr = err
			return err
		}
		return nil
	})
	latencyMs := max(int(time.Since(started).Milliseconds()), 0)

	totalUsage := ai.TokenUsage{
		PromptTokens:     max(params.rewriteUsage.PromptTokens, 0) + max(chatResp.Usage.PromptTokens, 0),
		CompletionTokens: max(params.rewriteUsage.CompletionTokens, 0) + max(chatResp.Usage.CompletionTokens, 0),
	}

	if ctx.Err() != nil || errors.Is(streamErr, context.Canceled) || writeErr != nil {
		errCode := "CLIENT_CANCELLED"
		a.recordRAGUsage(params, latencyMs, totalUsage, ai.UsageStatusCancelled, &errCode)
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
		a.recordRAGUsage(params, latencyMs, totalUsage, ai.UsageStatusFailed, &diagCode)
		_ = writeSSE("error", map[string]any{
			"code":    "AI_UNAVAILABLE",
			"message": msg,
			"status":  http.StatusServiceUnavailable,
		})
		return
	}

	if !passthrough && prefixBuf.Len() > 0 {
		refused, cleaned := ai.ParseRAGRefusalPrefix(prefixBuf.String())
		if refused {
			llmRefused = true
			if cleaned == "" {
				cleaned = ai.DefaultGroundedRefusalMessage(params.locale, params.query)
			}
			if err := writeSSE("delta", map[string]any{"text": cleaned}); err != nil {
				errCode := "CLIENT_CANCELLED"
				a.recordRAGUsage(params, latencyMs, totalUsage, ai.UsageStatusCancelled, &errCode)
				return
			}
		} else {
			if err := writeSSE("delta", map[string]any{"text": prefixBuf.String()}); err != nil {
				errCode := "CLIENT_CANCELLED"
				a.recordRAGUsage(params, latencyMs, totalUsage, ai.UsageStatusCancelled, &errCode)
				return
			}
		}
	}

	finishReason := "stop"
	if llmRefused || chatResp.FinishReason == "grounded_refusal" {
		finishReason = "grounded_refusal"
	} else if chatResp.FinishReason == "cancelled" {
		finishReason = "cancelled"
	}

	if finishReason != "grounded_refusal" && len(citations) > 0 {
		if err := writeSSE("citations", map[string]any{"citations": citations}); err != nil {
			errCode := "CLIENT_CANCELLED"
			a.recordRAGUsage(params, latencyMs, totalUsage, ai.UsageStatusCancelled, &errCode)
			return
		}
	}

	if err := writeSSE("done", map[string]any{
		"finishReason": finishReason,
		"usage": map[string]any{
			"promptTokens":     totalUsage.PromptTokens,
			"completionTokens": totalUsage.CompletionTokens,
		},
	}); err != nil {
		errCode := "CLIENT_CANCELLED"
		a.recordRAGUsage(params, latencyMs, totalUsage, ai.UsageStatusCancelled, &errCode)
		return
	}

	usedModel := chatResp.Model
	if usedModel == "" {
		usedModel = params.chatEp.Model
	}
	params.chatEp.Model = usedModel
	a.recordRAGUsage(params, latencyMs, totalUsage, ai.UsageStatusSucceeded, nil)
}

func (a *API) recordRAGUsage(params ragStreamParams, latencyMs int, usage ai.TokenUsage, status ai.UsageStatus, errorCode *string) {
	ctx, cancel := context.WithTimeout(context.Background(), aiUsageRecordingTimeout)
	defer cancel()
	model := params.chatEp.Model
	if model == "" {
		model = "unconfigured"
	}
	ai.RecordBestEffort(ctx, a.aiUsage, ai.UsageEvent{
		OrganizationID:   params.orgID,
		ProjectID:        params.projectID,
		SiteID:           params.siteID,
		ActorUserID:      params.actorUserID,
		SessionHash:      params.sessionHash,
		Feature:          params.feature,
		Model:            model,
		PromptTokens:     max(usage.PromptTokens, 0),
		CompletionTokens: max(usage.CompletionTokens, 0),
		LatencyMs:        max(latencyMs, 0),
		Status:           status,
		ErrorCode:        errorCode,
		CreatedAt:        time.Now().UTC(),
	})
}

func (a *API) extractClientIP(r *http.Request) string {
	var trusted []netip.Prefix
	if a != nil {
		trusted = a.trustedProxies
	}
	return extractTrustedClientIP(r, trusted)
}

func extractTrustedClientIP(r *http.Request, trustedProxies []netip.Prefix) string {
	if r == nil {
		return "unknown"
	}
	peerAddr, hasPeer := parseIPToken(r.RemoteAddr)
	if hasPeer && isTrustedProxyAddr(peerAddr, trustedProxies) {
		if xff := strings.TrimSpace(strings.Join(r.Header.Values("X-Forwarded-For"), ", ")); xff != "" {
			parts := strings.Split(xff, ",")
			var lastValid *netip.Addr
			for i := len(parts) - 1; i >= 0; i-- {
				addr, ok := parseIPToken(parts[i])
				if !ok {
					continue
				}
				if lastValid == nil {
					copyAddr := addr
					lastValid = &copyAddr
				}
				if !isTrustedProxyAddr(addr, trustedProxies) {
					return addr.String()
				}
			}
			if lastValid != nil {
				return lastValid.String()
			}
		}
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			if addr, ok := parseIPToken(xri); ok {
				return addr.String()
			}
		}
	}
	if hasPeer {
		return peerAddr.String()
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	if strings.TrimSpace(r.RemoteAddr) != "" {
		return strings.TrimSpace(r.RemoteAddr)
	}
	return "unknown"
}

func normalizeRateLimitIP(raw string) string {
	addr, ok := parseIPToken(raw)
	if !ok {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return "unknown"
		}
		return trimmed
	}
	if addr.Is6() {
		return netip.PrefixFrom(addr, 64).Masked().String()
	}
	return addr.String()
}

func parseIPToken(raw string) (netip.Addr, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return netip.Addr{}, false
	}
	if host, _, err := net.SplitHostPort(s); err == nil && host != "" {
		s = host
	}
	if zoneIdx := strings.IndexByte(s, '%'); zoneIdx != -1 {
		s = s[:zoneIdx]
	}
	addr, err := netip.ParseAddr(s)
	if err != nil {
		return netip.Addr{}, false
	}
	return addr.Unmap(), true
}

func isTrustedProxyAddr(addr netip.Addr, trustedProxies []netip.Prefix) bool {
	if !addr.IsValid() || len(trustedProxies) == 0 {
		return false
	}
	for _, prefix := range trustedProxies {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

func isMeiliConnectionErr(err error) bool {
	if err == nil {
		return false
	}
	var meiliErr *search.MeiliError
	if errors.As(err, &meiliErr) {
		return meiliErr.Status >= 500
	}
	return true
}

// coreAuthoringContextProvider implements ai.AuthoringContextProvider backed by
// live Space/Document ACL resolution and admin chunk hybrid/keyword retrieval (P9-T008).
type coreAuthoringContextProvider struct {
	api *API
}

func newCoreAuthoringContextProvider(api *API) ai.AuthoringContextProvider {
	return &coreAuthoringContextProvider{api: api}
}

func (p *coreAuthoringContextProvider) ResolveAuthoringContext(ctx context.Context, req ai.AuthoringContextRequest) (ai.AuthoringContext, error) {
	base, _ := ai.DefaultAuthoringContextProvider{}.ResolveAuthoringContext(ctx, req)
	if !req.UseProjectKnowledge {
		return base, nil
	}
	if p == nil || p.api == nil || p.api.db == nil {
		return base, nil
	}

	degrade := func(reason string) ai.AuthoringContext {
		r := reason
		base.Meta = ai.AuthoringKnowledgeMeta{
			KnowledgeRequested: true,
			KnowledgeAvailable: false,
			DegradedReason:     &r,
		}
		return base
	}

	tx, err := p.api.db.Begin(ctx)
	if err != nil {
		return degrade("project_knowledge_unavailable"), nil
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var orgEnabled, knowledgeEnabled bool
	err = tx.QueryRow(ctx, `
		SELECT COALESCE((SELECT enabled FROM organization_ai_settings WHERE organization_id = $1), false),
		       COALESCE((SELECT knowledge_assistant_enabled FROM project_ai_settings WHERE project_id = $2), false)`,
		req.OrganizationID, req.ProjectID,
	).Scan(&orgEnabled, &knowledgeEnabled)
	if err != nil {
		return degrade("project_knowledge_unavailable"), nil
	}
	if !orgEnabled || !knowledgeEnabled {
		return degrade("project_knowledge_not_enabled"), nil
	}
	if p.api.search == nil {
		return degrade("project_knowledge_unavailable"), nil
	}

	var userRole string
	err = tx.QueryRow(ctx, `SELECT COALESCE(core_project_role($1, $2), '')`, req.ProjectID, req.ActorUserID).Scan(&userRole)
	if err != nil || userRole == "" {
		return degrade("project_knowledge_unavailable"), nil
	}

	scope, scopeReject, err := resolveAdminSearchScope(ctx, tx, req.ProjectID, req.ActorUserID, userRole, "", nil, nil, "", "")
	if err != nil || scopeReject != nil {
		return degrade("project_knowledge_unavailable"), nil
	}

	embCfg, embConfigured := p.api.resolveOrgEmbeddingQuery(ctx, tx, req.OrganizationID)
	_ = tx.Rollback(ctx)

	if scope.provablyEmpty {
		base.Meta = ai.AuthoringKnowledgeMeta{
			KnowledgeRequested: true,
			KnowledgeAvailable: true,
			DegradedReason:     nil,
		}
		return base, nil
	}

	queryParts := make([]string, 0, 3)
	if s := strings.TrimSpace(req.Instruction); s != "" {
		queryParts = append(queryParts, s)
	}
	if s := strings.TrimSpace(req.SelectedText); s != "" {
		queryParts = append(queryParts, s)
	}
	if s := strings.TrimSpace(req.Title); s != "" && len(queryParts) == 0 {
		queryParts = append(queryParts, s)
	}
	searchQuery := strings.Join(queryParts, " ")
	if runes := []rune(searchQuery); len(runes) > 300 {
		searchQuery = string(runes[:300])
	}
	if strings.TrimSpace(searchQuery) == "" {
		base.Meta = ai.AuthoringKnowledgeMeta{
			KnowledgeRequested: true,
			KnowledgeAvailable: true,
			DegradedReason:     nil,
		}
		return base, nil
	}

	filter := scope.filter
	if req.Locale != "" {
		filter += fmt.Sprintf(" AND (locale = %q OR kind = \"api_contract\")", req.Locale)
	}

	var vec []float32
	usedVector := false
	if embConfigured {
		projCopy := req.ProjectID
		actorCopy := req.ActorUserID
		vec, usedVector = p.api.embedQueryVector(ctx, req.OrganizationID, &projCopy, nil, &actorCopy, nil, "authoring_embedding", embCfg, searchQuery)
	}
	hits, _, retrieveErr := p.api.retrieveAdminRAGChunks(ctx, req.ProjectID, filter, searchQuery, embCfg, embConfigured, vec, usedVector)
	if retrieveErr != nil {
		return degrade("project_knowledge_unavailable"), nil
	}

	selected, _ := ai.SelectTopChunks(hits, 4, 0)
	citations := ai.BuildCitations(selected, false)
	snippets := make([]ai.AuthoringCitationSnippet, 0, len(citations))
	for _, c := range citations {
		blockID := ""
		if c.BlockID != nil {
			blockID = *c.BlockID
		}
		snippets = append(snippets, ai.AuthoringCitationSnippet{
			Kind:        c.Kind,
			ID:          c.ID,
			Title:       c.Title,
			HeadingPath: c.HeadingPath,
			BlockID:     blockID,
			Snippet:     c.Snippet,
		})
	}
	base.KnowledgeChunks = snippets
	base.Meta = ai.AuthoringKnowledgeMeta{
		KnowledgeRequested: true,
		KnowledgeAvailable: true,
		DegradedReason:     nil,
	}
	return base, nil
}
