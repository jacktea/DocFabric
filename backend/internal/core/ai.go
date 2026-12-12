package core

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	opOrgAiSettingsGet         = "org-ai-settings-get"
	opOrgAiSettingsReplace     = "org-ai-settings-replace"
	opOrgAiUsage               = "org-ai-usage"
	opProjectAiSettingsGet     = "project-ai-settings-get"
	opProjectAiSettingsPut     = "project-ai-settings-replace"
	opProjectAiJobsList        = "project-ai-jobs-list"
	opProjectAiUsage           = "project-ai-usage"
	opSiteAiSettingsGet        = "site-ai-settings-get"
	opSiteAiSettingsReplace    = "site-ai-settings-replace"
	opAiJobGet                 = "ai-job-get"
	opAiJobCancel              = "ai-job-cancel"
	opTranslateDocumentVariant = "doc-ai-translate-variant"
	opAiJobApply               = "ai-job-apply"
)

func (a *API) GetOrganizationAiSettings(ctx context.Context, r coreapi.GetOrganizationAiSettingsRequestObject) (coreapi.GetOrganizationAiSettingsResponseObject, error) {
	return a.projectOperation(ctx, opOrgAiSettingsGet, r.OrganizationId, r)
}

func (a *API) ReplaceOrganizationAiSettings(ctx context.Context, r coreapi.ReplaceOrganizationAiSettingsRequestObject) (coreapi.ReplaceOrganizationAiSettingsResponseObject, error) {
	return a.projectOperation(ctx, opOrgAiSettingsReplace, r.OrganizationId, r)
}

func (a *API) TestOrganizationAiConnection(ctx context.Context, r coreapi.TestOrganizationAiConnectionRequestObject) (coreapi.TestOrganizationAiConnectionResponseObject, error) {
	return a.testOrganizationAiConnection(ctx, r.OrganizationId)
}

func (a *API) GetOrganizationAiUsage(ctx context.Context, r coreapi.GetOrganizationAiUsageRequestObject) (coreapi.GetOrganizationAiUsageResponseObject, error) {
	return a.projectOperation(ctx, opOrgAiUsage, r.OrganizationId, r)
}

func (a *API) GetProjectAiSettings(ctx context.Context, r coreapi.GetProjectAiSettingsRequestObject) (coreapi.GetProjectAiSettingsResponseObject, error) {
	return a.projectOperation(ctx, opProjectAiSettingsGet, r.ProjectId, r)
}

func (a *API) ReplaceProjectAiSettings(ctx context.Context, r coreapi.ReplaceProjectAiSettingsRequestObject) (coreapi.ReplaceProjectAiSettingsResponseObject, error) {
	return a.projectOperation(ctx, opProjectAiSettingsPut, r.ProjectId, r)
}

func (a *API) ListProjectAiJobs(ctx context.Context, r coreapi.ListProjectAiJobsRequestObject) (coreapi.ListProjectAiJobsResponseObject, error) {
	return a.projectOperation(ctx, opProjectAiJobsList, r.ProjectId, r)
}

func (a *API) GetProjectAiUsage(ctx context.Context, r coreapi.GetProjectAiUsageRequestObject) (coreapi.GetProjectAiUsageResponseObject, error) {
	return a.projectOperation(ctx, opProjectAiUsage, r.ProjectId, r)
}

func (a *API) GetSiteAiSettings(ctx context.Context, r coreapi.GetSiteAiSettingsRequestObject) (coreapi.GetSiteAiSettingsResponseObject, error) {
	return a.projectOperation(ctx, opSiteAiSettingsGet, r.SiteId, r)
}

func (a *API) ReplaceSiteAiSettings(ctx context.Context, r coreapi.ReplaceSiteAiSettingsRequestObject) (coreapi.ReplaceSiteAiSettingsResponseObject, error) {
	return a.projectOperation(ctx, opSiteAiSettingsReplace, r.SiteId, r)
}

func (a *API) GetAiJob(ctx context.Context, r coreapi.GetAiJobRequestObject) (coreapi.GetAiJobResponseObject, error) {
	return a.projectOperation(ctx, opAiJobGet, r.JobId, r)
}

func (a *API) CancelAiJob(ctx context.Context, r coreapi.CancelAiJobRequestObject) (coreapi.CancelAiJobResponseObject, error) {
	return a.projectOperation(ctx, opAiJobCancel, r.JobId, r)
}

func (p *projectResponse) VisitGetOrganizationAiSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitReplaceOrganizationAiSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitTestOrganizationAiConnectionResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetOrganizationAiUsageResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetProjectAiSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitReplaceProjectAiSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitListProjectAiJobsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetProjectAiUsageResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetSiteAiSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitReplaceSiteAiSettingsResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitGetAiJobResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitCancelAiJobResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitTranslateDocumentVariantResponse(w http.ResponseWriter) error {
	return p.write(w)
}
func (p *projectResponse) VisitApplyAiJobResponse(w http.ResponseWriter) error {
	return p.write(w)
}

func (a *API) aiMaxRateLimitRPM() int {
	if a.aiConfig.MaxRateLimitRPM > 0 && a.aiConfig.MaxRateLimitRPM <= ai.DefaultMaxRateLimitRPM {
		return a.aiConfig.MaxRateLimitRPM
	}
	return ai.DefaultMaxRateLimitRPM
}

func (a *API) aiHTTPClient() *ai.Client {
	if a.aiClient != nil {
		return a.aiClient
	}
	return ai.NewClient(a.aiConfig)
}

type orgAISettingsRow struct {
	exists       bool
	enabled      bool
	chatRaw      []byte
	chatKeyEnc   []byte
	embedRaw     []byte
	embedKeyEnc  []byte
	visionRaw    []byte
	visionKeyEnc []byte
	version      string
	updatedAt    *time.Time
}

type storedAISlot struct {
	ProviderType    string   `json:"providerType"`
	BaseURL         string   `json:"baseUrl"`
	Model           string   `json:"model"`
	Temperature     *float32 `json:"temperature,omitempty"`
	MaxOutputTokens *int     `json:"maxOutputTokens,omitempty"`
	Dimensions      *int     `json:"dimensions,omitempty"`
}

func decodeStoredAISlot(raw []byte) *storedAISlot {
	if len(raw) <= 2 || string(raw) == "{}" || string(raw) == "null" {
		return nil
	}
	var slot storedAISlot
	if json.Unmarshal(raw, &slot) != nil || slot.BaseURL == "" || slot.Model == "" {
		return nil
	}
	return &slot
}

func (s *projectSession) loadOrgAISettings(orgID string, write bool) (orgAISettingsRow, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var r orgAISettingsRow
	var updatedAt time.Time
	err := s.tx.QueryRow(s.ctx, `
		SELECT enabled, chat_config, chat_api_key_encrypted,
		       embedding_config, embedding_api_key_encrypted,
		       vision_config, vision_api_key_encrypted,
		       metadata_version, updated_at
		FROM organization_ai_settings
		WHERE organization_id = $1`+lock, orgID).Scan(
		&r.enabled, &r.chatRaw, &r.chatKeyEnc,
		&r.embedRaw, &r.embedKeyEnc,
		&r.visionRaw, &r.visionKeyEnc,
		&r.version, &updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return orgAISettingsRow{
			chatRaw:   []byte("{}"),
			embedRaw:  []byte("{}"),
			visionRaw: []byte("{}"),
			version:   "empty",
		}, nil
	}
	if err != nil {
		return r, err
	}
	r.exists = true
	r.updatedAt = &updatedAt
	return r, nil
}

func (a *API) orgAISettingsDTO(orgID string, row orgAISettingsRow) coreapi.OrganizationAiSettings {
	envChat := a.aiConfig.Chat.Configured()
	envEmbed := a.aiConfig.Embedding.Configured()
	dto := coreapi.OrganizationAiSettings{
		OrganizationId:         coreapi.Id(orgID),
		Enabled:                row.enabled,
		Chat:                   nullable.NewNullNullable[coreapi.AiChatConfig](),
		Embedding:              nullable.NewNullNullable[coreapi.AiEmbeddingConfig](),
		Vision:                 nullable.NewNullNullable[coreapi.AiVisionConfig](),
		EnvChatConfigured:      &envChat,
		EnvEmbeddingConfigured: &envEmbed,
		UpdatedAt:              nullable.NewNullNullable[time.Time](),
	}
	if row.updatedAt != nil {
		dto.UpdatedAt = nullable.NewNullableWithValue(*row.updatedAt)
	}
	if chat := decodeStoredAISlot(row.chatRaw); chat != nil {
		cfg := coreapi.AiChatConfig{
			ProviderType:    coreapi.AiProviderType(chat.ProviderType),
			BaseUrl:         coreapi.AbsoluteUrl(chat.BaseURL),
			Model:           chat.Model,
			HasApiKey:       len(row.chatKeyEnc) > 0,
			Temperature:     nullable.NewNullNullable[float32](),
			MaxOutputTokens: nullable.NewNullNullable[int](),
		}
		if chat.Temperature != nil {
			cfg.Temperature = nullable.NewNullableWithValue(*chat.Temperature)
		}
		if chat.MaxOutputTokens != nil {
			cfg.MaxOutputTokens = nullable.NewNullableWithValue(*chat.MaxOutputTokens)
		}
		dto.Chat = nullable.NewNullableWithValue(cfg)
	}
	if emb := decodeStoredAISlot(row.embedRaw); emb != nil && emb.Dimensions != nil {
		dto.Embedding = nullable.NewNullableWithValue(coreapi.AiEmbeddingConfig{
			ProviderType: coreapi.AiProviderType(emb.ProviderType),
			BaseUrl:      coreapi.AbsoluteUrl(emb.BaseURL),
			Model:        emb.Model,
			Dimensions:   *emb.Dimensions,
			HasApiKey:    len(row.embedKeyEnc) > 0,
		})
	}
	if vis := decodeStoredAISlot(row.visionRaw); vis != nil {
		dto.Vision = nullable.NewNullableWithValue(coreapi.AiVisionConfig{
			ProviderType: coreapi.AiProviderType(vis.ProviderType),
			BaseUrl:      coreapi.AbsoluteUrl(vis.BaseURL),
			Model:        vis.Model,
			HasApiKey:    len(row.visionKeyEnc) > 0,
		})
	}
	return dto
}

func orgAISettingsETag(dto coreapi.OrganizationAiSettings, version string) string {
	b, _ := json.Marshal(dto)
	return `"` + digest(version+string(b)) + `"`
}

func (s *projectSession) organizationAiSettings(orgID string, write bool) (*projectResponse, error) {
	role, reject, err := s.organization(orgID)
	if reject != nil || err != nil {
		return reject, err
	}
	auth, reject, err := s.authenticate(s.wire.request)
	if reject != nil || err != nil {
		return reject, err
	}
	if auth.UserID != s.principal || derefString(auth.OrganizationScope) != derefString(s.auth.OrganizationScope) {
		return problem("UNAUTHENTICATED"), nil
	}
	if auth.MustChangePassword {
		return problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if write && role != "administrator" {
		return problem("FORBIDDEN"), nil
	}

	row, err := s.loadOrgAISettings(orgID, write)
	if err != nil {
		return nil, err
	}
	currentDTO := s.api.orgAISettingsDTO(orgID, row)
	currentTag := orgAISettingsETag(currentDTO, row.version)
	if !write {
		return &projectResponse{status: http.StatusOK, body: currentDTO, etag: currentTag}, nil
	}

	if reject := s.siteCondition(currentTag); reject != nil {
		return reject, nil
	}

	parsed, reject := s.parseReplaceOrgAISettings(s.wire.body, row)
	if reject != nil {
		return reject, nil
	}

	chatKeyEnc, err := s.resolveUpdatedSecret(parsed.chat, row.chatKeyEnc)
	if err != nil {
		return nil, err
	}
	embedKeyEnc, err := s.resolveUpdatedSecret(parsed.embedding, row.embedKeyEnc)
	if err != nil {
		return nil, err
	}
	visionKeyEnc, err := s.resolveUpdatedSecret(parsed.vision, row.visionKeyEnc)
	if err != nil {
		return nil, err
	}

	chatJSON, _ := json.Marshal(parsed.chat.toJSONMap())
	embedJSON, _ := json.Marshal(parsed.embedding.toJSONMap())
	visionJSON, _ := json.Marshal(parsed.vision.toJSONMap())
	newVersion := randomSecretToken()

	var updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `
		INSERT INTO organization_ai_settings (
			organization_id, enabled,
			chat_config, chat_api_key_encrypted,
			embedding_config, embedding_api_key_encrypted,
			vision_config, vision_api_key_encrypted,
			metadata_version, created_at, updated_at
		) VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6, $7::jsonb, $8, $9, clock_timestamp(), clock_timestamp())
		ON CONFLICT (organization_id) DO UPDATE SET
			enabled = EXCLUDED.enabled,
			chat_config = EXCLUDED.chat_config,
			chat_api_key_encrypted = EXCLUDED.chat_api_key_encrypted,
			embedding_config = EXCLUDED.embedding_config,
			embedding_api_key_encrypted = EXCLUDED.embedding_api_key_encrypted,
			vision_config = EXCLUDED.vision_config,
			vision_api_key_encrypted = EXCLUDED.vision_api_key_encrypted,
			metadata_version = EXCLUDED.metadata_version,
			updated_at = clock_timestamp()
		RETURNING updated_at`,
		orgID, parsed.enabled,
		string(chatJSON), chatKeyEnc,
		string(embedJSON), embedKeyEnc,
		string(visionJSON), visionKeyEnc,
		newVersion,
	).Scan(&updatedAt)
	if err != nil {
		return nil, err
	}

	slog.InfoContext(s.ctx, "organization ai settings updated",
		"organizationId", orgID,
		"actorId", s.principal,
		"enabled", parsed.enabled,
		"hasChat", parsed.chat != nil,
		"hasEmbedding", parsed.embedding != nil,
		"hasVision", parsed.vision != nil,
	)
	if orgSites, qErr := s.tx.Query(s.ctx, `SELECT id FROM sites WHERE organization_id = $1 AND serving_state = 'serving'`, orgID); qErr == nil {
		var siteIDs []string
		for orgSites.Next() {
			var sid string
			if orgSites.Scan(&sid) == nil && sid != "" {
				siteIDs = append(siteIDs, sid)
			}
		}
		orgSites.Close()
		for _, sid := range siteIDs {
			s.scheduleSiteInvalidation(sid, "org-ai-settings")
		}
	}

	nextRow := orgAISettingsRow{
		exists:       true,
		enabled:      parsed.enabled,
		chatRaw:      chatJSON,
		chatKeyEnc:   chatKeyEnc,
		embedRaw:     embedJSON,
		embedKeyEnc:  embedKeyEnc,
		visionRaw:    visionJSON,
		visionKeyEnc: visionKeyEnc,
		version:      newVersion,
		updatedAt:    &updatedAt,
	}
	nextDTO := s.api.orgAISettingsDTO(orgID, nextRow)
	return &projectResponse{
		status: http.StatusOK,
		body:   nextDTO,
		etag:   orgAISettingsETag(nextDTO, newVersion),
	}, nil
}

type parsedAISlotInput struct {
	capability      ai.Capability
	providerType    string
	baseURL         string
	model           string
	temperature     *float32
	maxOutputTokens *int
	dimensions      *int
	apiKeySet       bool
	apiKeyClear     bool
	apiKeyPlain     string
}

func (p *parsedAISlotInput) toJSONMap() map[string]any {
	if p == nil {
		return map[string]any{}
	}
	m := map[string]any{
		"providerType": p.providerType,
		"baseUrl":      p.baseURL,
		"model":        p.model,
	}
	if p.capability == ai.CapabilityChat {
		if p.temperature != nil {
			m["temperature"] = *p.temperature
		}
		if p.maxOutputTokens != nil {
			m["maxOutputTokens"] = *p.maxOutputTokens
		}
	}
	if p.capability == ai.CapabilityEmbedding && p.dimensions != nil {
		m["dimensions"] = *p.dimensions
	}
	return m
}

func (s *projectSession) resolveUpdatedSecret(slot *parsedAISlotInput, existing []byte) ([]byte, error) {
	if slot == nil {
		return nil, nil
	}
	if slot.apiKeyClear {
		return nil, nil
	}
	if slot.apiKeySet {
		sealed, err := s.api.sealSecret(slot.apiKeyPlain)
		if err != nil {
			return nil, err
		}
		return []byte(sealed), nil
	}
	if len(existing) == 0 {
		return nil, nil
	}
	cp := make([]byte, len(existing))
	copy(cp, existing)
	return cp, nil
}

type parsedReplaceOrgAISettings struct {
	enabled   bool
	chat      *parsedAISlotInput
	embedding *parsedAISlotInput
	vision    *parsedAISlotInput
}

func (s *projectSession) parseReplaceOrgAISettings(body map[string]json.RawMessage, _ orgAISettingsRow) (parsedReplaceOrgAISettings, *projectResponse) {
	var out parsedReplaceOrgAISettings
	if len(body) == 0 {
		return out, invalid("")
	}
	for k := range body {
		switch k {
		case "enabled", "chat", "embedding", "vision":
		default:
			return out, invalid("")
		}
	}
	rawEnabled, ok := body["enabled"]
	if !ok || string(rawEnabled) == "null" || json.Unmarshal(rawEnabled, &out.enabled) != nil {
		return out, invalid("/enabled")
	}

	if rawChat, ok := body["chat"]; ok && string(rawChat) != "null" {
		slot, reject := parseAISlotInput(rawChat, ai.CapabilityChat, true, s.api.aiConfig.AllowLoopback, s.api.aiConfig.AllowPrivate)
		if reject != nil {
			return out, reject
		}
		out.chat = slot
	}
	if rawEmbed, ok := body["embedding"]; ok && string(rawEmbed) != "null" {
		slot, reject := parseAISlotInput(rawEmbed, ai.CapabilityEmbedding, true, s.api.aiConfig.AllowLoopback, s.api.aiConfig.AllowPrivate)
		if reject != nil {
			return out, reject
		}
		out.embedding = slot
	}
	if rawVision, ok := body["vision"]; ok && string(rawVision) != "null" {
		slot, reject := parseAISlotInput(rawVision, ai.CapabilityVision, true, s.api.aiConfig.AllowLoopback, s.api.aiConfig.AllowPrivate)
		if reject != nil {
			return out, reject
		}
		out.vision = slot
	}
	return out, nil
}

func parseAISlotInput(raw json.RawMessage, cap ai.Capability, enforceSSRF, allowLoopback, allowPrivate bool) (*parsedAISlotInput, *projectResponse) {
	prefix := "/" + string(cap)
	var m map[string]json.RawMessage
	if json.Unmarshal(raw, &m) != nil || m == nil {
		return nil, invalid(prefix)
	}
	allowed := map[string]bool{
		"providerType": true,
		"baseUrl":      true,
		"model":        true,
		"apiKey":       true,
	}
	switch cap {
	case ai.CapabilityChat:
		allowed["temperature"] = true
		allowed["maxOutputTokens"] = true
	case ai.CapabilityEmbedding:
		allowed["dimensions"] = true
	}
	for k := range m {
		if !allowed[k] {
			return nil, invalid(prefix)
		}
	}

	var providerType, baseURL, model string
	if rawPT, ok := m["providerType"]; !ok || string(rawPT) == "null" || json.Unmarshal(rawPT, &providerType) != nil || providerType != "openai_compatible" {
		return nil, invalid(prefix + "/providerType")
	}
	if rawURL, ok := m["baseUrl"]; !ok || string(rawURL) == "null" || json.Unmarshal(rawURL, &baseURL) != nil {
		return nil, invalid(prefix + "/baseUrl")
	}
	normURL, _, err := ai.NormalizeEndpointURL(baseURL)
	if err != nil {
		return nil, invalid(prefix + "/baseUrl")
	}
	if enforceSSRF {
		if _, err := ai.ValidateEndpointURLSSRF(normURL, allowLoopback, allowPrivate); err != nil {
			return nil, invalid(prefix + "/baseUrl")
		}
	}
	if rawModel, ok := m["model"]; !ok || string(rawModel) == "null" || json.Unmarshal(rawModel, &model) != nil {
		return nil, invalid(prefix + "/model")
	}
	trimmedModel := strings.TrimSpace(model)
	if trimmedModel == "" || utf8.RuneCountInString(trimmedModel) > 200 || strings.ContainsRune(model, 0) {
		return nil, invalid(prefix + "/model")
	}

	out := &parsedAISlotInput{
		capability:   cap,
		providerType: providerType,
		baseURL:      normURL,
		model:        trimmedModel,
	}

	if rawKey, ok := m["apiKey"]; ok {
		if string(rawKey) == "null" {
			out.apiKeyClear = true
		} else {
			var k string
			if json.Unmarshal(rawKey, &k) != nil || len(k) < 1 || len(k) > 4096 || strings.ContainsRune(k, 0) {
				return nil, invalid(prefix + "/apiKey")
			}
			out.apiKeySet = true
			out.apiKeyPlain = k
		}
	}

	if cap == ai.CapabilityChat {
		if rawTemp, ok := m["temperature"]; ok && string(rawTemp) != "null" {
			var t float64
			if json.Unmarshal(rawTemp, &t) != nil || math.IsNaN(t) || math.IsInf(t, 0) || t < 0 || t > 2 {
				return nil, invalid(prefix + "/temperature")
			}
			f32 := float32(t)
			out.temperature = &f32
		}
		if rawMax, ok := m["maxOutputTokens"]; ok && string(rawMax) != "null" {
			var maxTok int
			if json.Unmarshal(rawMax, &maxTok) != nil || maxTok < 1 || maxTok > 128000 {
				return nil, invalid(prefix + "/maxOutputTokens")
			}
			out.maxOutputTokens = &maxTok
		}
	}

	if cap == ai.CapabilityEmbedding {
		var dims int
		if rawDims, ok := m["dimensions"]; !ok || string(rawDims) == "null" || json.Unmarshal(rawDims, &dims) != nil || dims < 1 || dims > 32768 {
			return nil, invalid(prefix + "/dimensions")
		}
		out.dimensions = &dims
	}

	return out, nil
}

func (a *API) testOrganizationAiConnection(ctx context.Context, orgID string) (coreapi.TestOrganizationAiConnectionResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	wire, ok := ctx.Value(projectWireKey{}).(*projectWire)
	if !ok {
		return nil, errors.New("project transport context missing")
	}
	if len(wire.request.URL.Query()) > 0 {
		return problem("MALFORMED_REQUEST"), nil
	}
	if !idPattern.MatchString(orgID) {
		return invalid("/organizationId"), nil
	}

	// Phase 1: short transaction for principal verification, org admin role check,
	// and reading saved org settings + decrypting saved key.
	tx, err := a.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	auth, reject, err := readRequestPrincipal(ctx, tx, wire.request, false)
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		return reject, err
	}
	if auth.Method != "bearer" {
		if rej := a.csrfReject(wire.request); rej != nil {
			_ = tx.Rollback(ctx)
			return rej, nil
		}
	}
	if auth.MustChangePassword {
		_ = tx.Rollback(ctx)
		return problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if reject := readOnlyBearerWriteReject(auth, wire.request.Method); reject != nil {
		_ = tx.Rollback(ctx)
		return reject, nil
	}
	if auth.OrganizationScope != nil && *auth.OrganizationScope != orgID {
		_ = tx.Rollback(ctx)
		return problem("NOT_FOUND"), nil
	}
	var orgRole string
	err = tx.QueryRow(ctx, `SELECT role FROM organization_memberships WHERE organization_id=$1 AND user_id=$2`, orgID, auth.UserID).Scan(&orgRole)
	if errors.Is(err, pgx.ErrNoRows) {
		_ = tx.Rollback(ctx)
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	if orgRole != "administrator" {
		_ = tx.Rollback(ctx)
		return problem("FORBIDDEN"), nil
	}

	// Validate request payload shape inside Phase 1 before rolling back DB tx.
	for k := range wire.body {
		switch k {
		case "capability", "chat", "embedding", "vision":
		default:
			_ = tx.Rollback(ctx)
			return invalid(""), nil
		}
	}
	var rawCap string
	if raw, ok := wire.body["capability"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &rawCap) != nil {
		_ = tx.Rollback(ctx)
		return invalid("/capability"), nil
	}
	var capability ai.Capability
	switch ai.Capability(rawCap) {
	case ai.CapabilityChat, ai.CapabilityEmbedding, ai.CapabilityVision:
		capability = ai.Capability(rawCap)
	default:
		_ = tx.Rollback(ctx)
		return invalid("/capability"), nil
	}

	var candidateSlot *parsedAISlotInput
	if rawSlot, ok := wire.body[string(capability)]; ok && string(rawSlot) != "null" {
		// Allow SSRF check to happen in ProbeConnection so the test response
		// surfaces diagnosticCode=SSRF_BLOCKED instead of failing HTTP validation.
		slot, rej := parseAISlotInput(rawSlot, capability, false, a.aiConfig.AllowLoopback, a.aiConfig.AllowPrivate)
		if rej != nil {
			_ = tx.Rollback(ctx)
			return rej, nil
		}
		candidateSlot = slot
	}
	// Also structurally validate other optional candidate slots if supplied.
	for _, otherCap := range []ai.Capability{ai.CapabilityChat, ai.CapabilityEmbedding, ai.CapabilityVision} {
		if otherCap == capability {
			continue
		}
		if rawSlot, ok := wire.body[string(otherCap)]; ok && string(rawSlot) != "null" {
			if _, rej := parseAISlotInput(rawSlot, otherCap, false, a.aiConfig.AllowLoopback, a.aiConfig.AllowPrivate); rej != nil {
				_ = tx.Rollback(ctx)
				return rej, nil
			}
		}
	}

	s := &projectSession{ctx: ctx, tx: tx, api: a}
	row, err := s.loadOrgAISettings(orgID, false)
	_ = tx.Rollback(ctx)
	if err != nil {
		return nil, err
	}

	orgCfg, err := a.buildOrgAIConfig(row)
	if err != nil {
		return nil, err
	}

	var ep ai.ResolvedEndpoint
	if candidateSlot != nil {
		apiKey := candidateSlot.apiKeyPlain
		if !candidateSlot.apiKeySet && !candidateSlot.apiKeyClear {
			// Only reuse stored organization secret if the candidate baseUrl matches
			// the already-saved organization baseUrl; never forward a secret to a new URL.
			var savedSlot *ai.SlotConfig
			switch capability {
			case ai.CapabilityChat:
				savedSlot = orgCfg.Chat
			case ai.CapabilityEmbedding:
				savedSlot = orgCfg.Embedding
			case ai.CapabilityVision:
				savedSlot = orgCfg.Vision
			}
			if savedSlot != nil && savedSlot.BaseURL == candidateSlot.baseURL {
				apiKey = savedSlot.APIKey
			}
		}
		ep = ai.ResolvedEndpoint{
			Capability:      capability,
			Source:          ai.SourceOrganization,
			BaseURL:         candidateSlot.baseURL,
			Model:           candidateSlot.model,
			APIKey:          apiKey,
			Temperature:     candidateSlot.temperature,
			MaxOutputTokens: candidateSlot.maxOutputTokens,
		}
		if candidateSlot.dimensions != nil {
			ep.Dimensions = *candidateSlot.dimensions
		}
	} else {
		ep, _ = ai.ResolveCapability(orgCfg, a.aiConfig, capability, true)
	}

	// Phase 2: outbound network probe with zero DB locks held.
	probe := a.aiHTTPClient().ProbeConnection(ctx, ep, capability)
	out := coreapi.AiConnectionTestResult{
		OrganizationId: coreapi.Id(orgID),
		Capability:     coreapi.AiConnectionTestResultCapability(capability),
		Ok:             probe.OK,
		Source:         coreapi.AiConnectionTestResultSource(probe.Source),
		Model:          nullable.NewNullNullable[string](),
		LatencyMs:      nullable.NewNullNullable[int](),
		DiagnosticCode: nullable.NewNullNullable[string](),
		ErrorMessage:   nullable.NewNullNullable[string](),
		CheckedAt:      probe.CheckedAt,
	}
	if probe.Model != "" {
		out.Model = nullable.NewNullableWithValue(probe.Model)
	}
	if probe.Source != ai.SourceUnconfigured && probe.DiagnosticCode != "SSRF_BLOCKED" {
		out.LatencyMs = nullable.NewNullableWithValue(probe.LatencyMs)
	}
	if probe.DiagnosticCode != "" {
		out.DiagnosticCode = nullable.NewNullableWithValue(probe.DiagnosticCode)
	}
	if probe.ErrorMessage != "" {
		out.ErrorMessage = nullable.NewNullableWithValue(probe.ErrorMessage)
	}
	return &projectResponse{status: http.StatusOK, body: out}, nil
}

func (a *API) buildOrgAIConfig(row orgAISettingsRow) (ai.OrganizationConfig, error) {
	cfg := ai.OrganizationConfig{Enabled: row.enabled}
	if slot := decodeStoredAISlot(row.chatRaw); slot != nil {
		key := ""
		if len(row.chatKeyEnc) > 0 {
			var err error
			key, err = a.openSecret(string(row.chatKeyEnc))
			if err != nil {
				return cfg, err
			}
		}
		cfg.Chat = &ai.SlotConfig{
			ProviderType:    slot.ProviderType,
			BaseURL:         slot.BaseURL,
			Model:           slot.Model,
			APIKey:          key,
			Temperature:     slot.Temperature,
			MaxOutputTokens: slot.MaxOutputTokens,
		}
	}
	if slot := decodeStoredAISlot(row.embedRaw); slot != nil && slot.Dimensions != nil {
		key := ""
		if len(row.embedKeyEnc) > 0 {
			var err error
			key, err = a.openSecret(string(row.embedKeyEnc))
			if err != nil {
				return cfg, err
			}
		}
		cfg.Embedding = &ai.SlotConfig{
			ProviderType: slot.ProviderType,
			BaseURL:      slot.BaseURL,
			Model:        slot.Model,
			APIKey:       key,
			Dimensions:   *slot.Dimensions,
		}
	}
	if slot := decodeStoredAISlot(row.visionRaw); slot != nil {
		key := ""
		if len(row.visionKeyEnc) > 0 {
			var err error
			key, err = a.openSecret(string(row.visionKeyEnc))
			if err != nil {
				return cfg, err
			}
		}
		cfg.Vision = &ai.SlotConfig{
			ProviderType: slot.ProviderType,
			BaseURL:      slot.BaseURL,
			Model:        slot.Model,
			APIKey:       key,
		}
	}
	return cfg, nil
}

func parseAIUsageWindow(q url.Values, now time.Time) (start, end time.Time, pointer string, ok bool) {
	utc := now.UTC()
	today := time.Date(utc.Year(), utc.Month(), utc.Day(), 0, 0, 0, 0, time.UTC)
	hasStart := q.Has("startDate")
	hasEnd := q.Has("endDate")
	if !hasStart && !hasEnd {
		return today.AddDate(0, 0, -29), today, "", true
	}
	if hasStart != hasEnd {
		if !hasStart {
			return time.Time{}, time.Time{}, "/startDate", false
		}
		return time.Time{}, time.Time{}, "/endDate", false
	}
	var err error
	start, err = time.Parse(time.DateOnly, q.Get("startDate"))
	if err != nil || start.Year() < 1970 || start.Year() > 9999 {
		return time.Time{}, time.Time{}, "/startDate", false
	}
	end, err = time.Parse(time.DateOnly, q.Get("endDate"))
	if err != nil || end.Year() < 1970 || end.Year() > 9999 || end.After(today) {
		return time.Time{}, time.Time{}, "/endDate", false
	}
	if start.After(end) {
		return time.Time{}, time.Time{}, "/startDate", false
	}
	// Inclusive span at most 90 UTC days.
	if end.Sub(start) > 89*24*time.Hour {
		return time.Time{}, time.Time{}, "/endDate", false
	}
	return start, end, "", true
}

func (s *projectSession) orgAiUsage(orgID string, q url.Values) (*projectResponse, error) {
	role, reject, err := s.organization(orgID)
	if reject != nil || err != nil {
		return reject, err
	}
	auth, reject, err := s.authenticate(s.wire.request)
	if reject != nil || err != nil {
		return reject, err
	}
	if auth.UserID != s.principal || derefString(auth.OrganizationScope) != derefString(s.auth.OrganizationScope) {
		return problem("UNAUTHENTICATED"), nil
	}
	if auth.MustChangePassword {
		return problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if role != "administrator" {
		return problem("FORBIDDEN"), nil
	}

	start, end, ptr, valid := parseAIUsageWindow(q, time.Now())
	if !valid {
		return invalid(ptr), nil
	}
	return s.queryAIUsageSummary(orgID, nil, start, end)
}

func (s *projectSession) projectAiUsage(projectID string, q url.Values) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	if p.Authorization.Role != "administrator" {
		return problem("FORBIDDEN"), nil
	}
	start, end, ptr, valid := parseAIUsageWindow(q, time.Now())
	if !valid {
		return invalid(ptr), nil
	}
	return s.queryAIUsageSummary(p.OrganizationId, &projectID, start, end)
}

func (s *projectSession) queryAIUsageSummary(orgID string, projectID *string, start, end time.Time) (*projectResponse, error) {
	endExclusive := end.AddDate(0, 0, 1)
	where := `organization_id = $1 AND created_at >= $2 AND created_at < $3`
	args := []any{orgID, start, endExclusive}
	if projectID != nil {
		where += ` AND project_id = $4`
		args = append(args, *projectID)
	}

	summary := coreapi.AiUsageSummary{
		OrganizationId: coreapi.Id(orgID),
		ProjectId:      nullable.NewNullNullable[coreapi.NullableId](),
		StartDate:      openapi_types.Date{Time: start},
		EndDate:        openapi_types.Date{Time: end},
		TimeZone:       coreapi.AiUsageSummaryTimeZoneUTC,
		RetentionDays:  coreapi.AiUsageSummaryRetentionDays(ai.UsageRetentionDays),
		Totals: coreapi.AiUsageTotals{
			AvgLatencyMs: nullable.NewNullNullable[int](),
		},
		ByFeature: []coreapi.AiUsageByFeature{},
		ByModel:   []coreapi.AiUsageByModel{},
	}
	if projectID != nil {
		summary.ProjectId = nullable.NewNullableWithValue(*projectID)
	}

	var avgLatency *float64
	err := s.tx.QueryRow(s.ctx, `
		SELECT count(*)::bigint,
		       count(*) FILTER (WHERE status = 'succeeded')::bigint,
		       count(*) FILTER (WHERE status <> 'succeeded')::bigint,
		       COALESCE(sum(prompt_tokens), 0)::bigint,
		       COALESCE(sum(completion_tokens), 0)::bigint,
		       avg(latency_ms)::double precision
		FROM ai_usage_events
		WHERE `+where, args...).Scan(
		&summary.Totals.Requests,
		&summary.Totals.SucceededRequests,
		&summary.Totals.FailedRequests,
		&summary.Totals.PromptTokens,
		&summary.Totals.CompletionTokens,
		&avgLatency,
	)
	if err != nil {
		return nil, err
	}
	summary.Totals.TotalTokens = summary.Totals.PromptTokens + summary.Totals.CompletionTokens
	if avgLatency != nil && summary.Totals.Requests > 0 {
		summary.Totals.AvgLatencyMs = nullable.NewNullableWithValue(int(math.Round(*avgLatency)))
	}

	fRows, err := s.tx.Query(s.ctx, `
		SELECT feature,
		       count(*)::bigint,
		       count(*) FILTER (WHERE status <> 'succeeded')::bigint,
		       COALESCE(sum(prompt_tokens), 0)::bigint,
		       COALESCE(sum(completion_tokens), 0)::bigint
		FROM ai_usage_events
		WHERE `+where+`
		GROUP BY feature
		ORDER BY (COALESCE(sum(prompt_tokens), 0) + COALESCE(sum(completion_tokens), 0)) DESC,
		         count(*) DESC, feature COLLATE "C" ASC`, args...)
	if err != nil {
		return nil, err
	}
	for fRows.Next() {
		var item coreapi.AiUsageByFeature
		if err := fRows.Scan(&item.Feature, &item.Requests, &item.FailedRequests, &item.PromptTokens, &item.CompletionTokens); err != nil {
			fRows.Close()
			return nil, err
		}
		item.TotalTokens = item.PromptTokens + item.CompletionTokens
		summary.ByFeature = append(summary.ByFeature, item)
	}
	if err := fRows.Err(); err != nil {
		fRows.Close()
		return nil, err
	}
	fRows.Close()

	mRows, err := s.tx.Query(s.ctx, `
		SELECT model,
		       count(*)::bigint,
		       count(*) FILTER (WHERE status <> 'succeeded')::bigint,
		       COALESCE(sum(prompt_tokens), 0)::bigint,
		       COALESCE(sum(completion_tokens), 0)::bigint
		FROM ai_usage_events
		WHERE `+where+`
		GROUP BY model
		ORDER BY (COALESCE(sum(prompt_tokens), 0) + COALESCE(sum(completion_tokens), 0)) DESC,
		         count(*) DESC, model COLLATE "C" ASC`, args...)
	if err != nil {
		return nil, err
	}
	for mRows.Next() {
		var item coreapi.AiUsageByModel
		if err := mRows.Scan(&item.Model, &item.Requests, &item.FailedRequests, &item.PromptTokens, &item.CompletionTokens); err != nil {
			mRows.Close()
			return nil, err
		}
		item.TotalTokens = item.PromptTokens + item.CompletionTokens
		summary.ByModel = append(summary.ByModel, item)
	}
	if err := mRows.Err(); err != nil {
		mRows.Close()
		return nil, err
	}
	mRows.Close()

	return &projectResponse{status: http.StatusOK, body: summary}, nil
}

type projectAISettingsRow struct {
	authoringEnabled          bool
	knowledgeAssistantEnabled bool
	orgAiEnabled              bool
	version                   string
	updatedAt                 *time.Time
}

func (s *projectSession) loadProjectAISettings(projectID, orgID string, write bool) (projectAISettingsRow, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var row projectAISettingsRow
	err := s.tx.QueryRow(s.ctx, `SELECT COALESCE((SELECT enabled FROM organization_ai_settings WHERE organization_id = $1), false)`, orgID).Scan(&row.orgAiEnabled)
	if err != nil {
		return row, err
	}
	var updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `
		SELECT authoring_enabled, knowledge_assistant_enabled, metadata_version, updated_at
		FROM project_ai_settings
		WHERE project_id = $1`+lock, projectID).Scan(
		&row.authoringEnabled, &row.knowledgeAssistantEnabled, &row.version, &updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		row.version = "empty"
		return row, nil
	}
	if err != nil {
		return row, err
	}
	row.updatedAt = &updatedAt
	return row, nil
}

func projectAISettingsDTO(projectID, orgID string, row projectAISettingsRow) coreapi.ProjectAiSettings {
	dto := coreapi.ProjectAiSettings{
		ProjectId:                 coreapi.Id(projectID),
		OrganizationId:            coreapi.Id(orgID),
		AuthoringEnabled:          row.authoringEnabled,
		KnowledgeAssistantEnabled: row.knowledgeAssistantEnabled,
		OrganizationAiEnabled:     row.orgAiEnabled,
		UpdatedAt:                 nullable.NewNullNullable[time.Time](),
	}
	if row.updatedAt != nil {
		dto.UpdatedAt = nullable.NewNullableWithValue(*row.updatedAt)
	}
	return dto
}

func projectAISettingsETag(dto coreapi.ProjectAiSettings, version string) string {
	b, _ := json.Marshal(dto)
	return `"` + digest(version+string(b)) + `"`
}

func (s *projectSession) projectAiSettings(projectID string, write bool) (*projectResponse, error) {
	p, _, reject, err := s.loadProject(projectID, write)
	if reject != nil || err != nil {
		return reject, err
	}
	if write {
		if reject := projectAdminGovernance(p); reject != nil {
			return reject, nil
		}
	}
	row, err := s.loadProjectAISettings(projectID, p.OrganizationId, write)
	if err != nil {
		return nil, err
	}
	currentDTO := projectAISettingsDTO(projectID, p.OrganizationId, row)
	currentTag := projectAISettingsETag(currentDTO, row.version)
	if !write {
		return &projectResponse{status: http.StatusOK, body: currentDTO, etag: currentTag}, nil
	}

	if reject := s.siteCondition(currentTag); reject != nil {
		return reject, nil
	}

	body := s.wire.body
	for k := range body {
		if k != "authoringEnabled" && k != "knowledgeAssistantEnabled" {
			return invalid(""), nil
		}
	}
	var authoringEnabled, knowledgeAssistantEnabled bool
	if raw, ok := body["authoringEnabled"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &authoringEnabled) != nil {
		return invalid("/authoringEnabled"), nil
	}
	if raw, ok := body["knowledgeAssistantEnabled"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &knowledgeAssistantEnabled) != nil {
		return invalid("/knowledgeAssistantEnabled"), nil
	}

	newVersion := randomSecretToken()
	var updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `
		INSERT INTO project_ai_settings (
			project_id, authoring_enabled, knowledge_assistant_enabled,
			metadata_version, created_at, updated_at
		) VALUES ($1, $2, $3, $4, clock_timestamp(), clock_timestamp())
		ON CONFLICT (project_id) DO UPDATE SET
			authoring_enabled = EXCLUDED.authoring_enabled,
			knowledge_assistant_enabled = EXCLUDED.knowledge_assistant_enabled,
			metadata_version = EXCLUDED.metadata_version,
			updated_at = clock_timestamp()
		RETURNING updated_at`,
		projectID, authoringEnabled, knowledgeAssistantEnabled, newVersion,
	).Scan(&updatedAt)
	if err != nil {
		return nil, err
	}

	slog.InfoContext(s.ctx, "project ai settings updated",
		"organizationId", p.OrganizationId,
		"projectId", projectID,
		"actorId", s.principal,
		"authoringEnabled", authoringEnabled,
		"knowledgeAssistantEnabled", knowledgeAssistantEnabled,
	)

	nextRow := projectAISettingsRow{
		authoringEnabled:          authoringEnabled,
		knowledgeAssistantEnabled: knowledgeAssistantEnabled,
		orgAiEnabled:              row.orgAiEnabled,
		version:                   newVersion,
		updatedAt:                 &updatedAt,
	}
	nextDTO := projectAISettingsDTO(projectID, p.OrganizationId, nextRow)
	return &projectResponse{
		status: http.StatusOK,
		body:   nextDTO,
		etag:   projectAISettingsETag(nextDTO, newVersion),
	}, nil
}

type siteAISettingsRow struct {
	hybridSearchEnabled bool
	readerQaEnabled     bool
	rateLimitRpm        int
	orgAiEnabled        bool
	version             string
	updatedAt           *time.Time
}

func (s *projectSession) loadSiteAISettings(siteID, orgID string, write bool) (siteAISettingsRow, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var row siteAISettingsRow
	row.rateLimitRpm = 20
	err := s.tx.QueryRow(s.ctx, `SELECT COALESCE((SELECT enabled FROM organization_ai_settings WHERE organization_id = $1), false)`, orgID).Scan(&row.orgAiEnabled)
	if err != nil {
		return row, err
	}
	var updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `
		SELECT hybrid_search_enabled, reader_qa_enabled, rate_limit_rpm, metadata_version, updated_at
		FROM site_ai_settings
		WHERE site_id = $1`+lock, siteID).Scan(
		&row.hybridSearchEnabled, &row.readerQaEnabled, &row.rateLimitRpm, &row.version, &updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		row.version = "empty"
		return row, nil
	}
	if err != nil {
		return row, err
	}
	row.updatedAt = &updatedAt
	return row, nil
}

func siteAISettingsDTO(siteID, projectID string, maxRPM int, row siteAISettingsRow) coreapi.SiteAiSettings {
	dto := coreapi.SiteAiSettings{
		SiteId:                coreapi.Id(siteID),
		ProjectId:             coreapi.Id(projectID),
		HybridSearchEnabled:   row.hybridSearchEnabled,
		ReaderQaEnabled:       row.readerQaEnabled,
		RateLimitRpm:          row.rateLimitRpm,
		MaxRateLimitRpm:       maxRPM,
		OrganizationAiEnabled: row.orgAiEnabled,
		UpdatedAt:             nullable.NewNullNullable[time.Time](),
	}
	if row.updatedAt != nil {
		dto.UpdatedAt = nullable.NewNullableWithValue(*row.updatedAt)
	}
	return dto
}

func siteAISettingsETag(dto coreapi.SiteAiSettings, version string) string {
	b, _ := json.Marshal(dto)
	return `"` + digest(version+string(b)) + `"`
}

func (s *projectSession) siteAiSettings(siteID string, write bool) (*projectResponse, error) {
	projectID, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(projectID, write)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, write)
	if err != nil {
		return nil, err
	}
	if write {
		if p.Authorization.Role != "administrator" && siteRow.site.OwnerUserId != s.principal {
			return problem("FORBIDDEN"), nil
		}
		if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
			return problem("ARCHIVED"), nil
		}
	}

	row, err := s.loadSiteAISettings(siteID, p.OrganizationId, write)
	if err != nil {
		return nil, err
	}
	maxRPM := s.api.aiMaxRateLimitRPM()
	currentDTO := siteAISettingsDTO(siteID, projectID, maxRPM, row)
	currentTag := siteAISettingsETag(currentDTO, row.version)
	if !write {
		return &projectResponse{status: http.StatusOK, body: currentDTO, etag: currentTag}, nil
	}

	if reject := s.siteCondition(currentTag); reject != nil {
		return reject, nil
	}

	body := s.wire.body
	for k := range body {
		if k != "hybridSearchEnabled" && k != "readerQaEnabled" && k != "rateLimitRpm" {
			return invalid(""), nil
		}
	}
	var hybridEnabled, readerQAEnabled bool
	var rateLimitRPM int
	if raw, ok := body["hybridSearchEnabled"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &hybridEnabled) != nil {
		return invalid("/hybridSearchEnabled"), nil
	}
	if raw, ok := body["readerQaEnabled"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &readerQAEnabled) != nil {
		return invalid("/readerQaEnabled"), nil
	}
	if raw, ok := body["rateLimitRpm"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &rateLimitRPM) != nil || rateLimitRPM < 1 || rateLimitRPM > maxRPM {
		return invalid("/rateLimitRpm"), nil
	}

	newVersion := randomSecretToken()
	var updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `
		INSERT INTO site_ai_settings (
			site_id, hybrid_search_enabled, reader_qa_enabled, rate_limit_rpm,
			metadata_version, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, clock_timestamp(), clock_timestamp())
		ON CONFLICT (site_id) DO UPDATE SET
			hybrid_search_enabled = EXCLUDED.hybrid_search_enabled,
			reader_qa_enabled = EXCLUDED.reader_qa_enabled,
			rate_limit_rpm = EXCLUDED.rate_limit_rpm,
			metadata_version = EXCLUDED.metadata_version,
			updated_at = clock_timestamp()
		RETURNING updated_at`,
		siteID, hybridEnabled, readerQAEnabled, rateLimitRPM, newVersion,
	).Scan(&updatedAt)
	if err != nil {
		return nil, err
	}

	slog.InfoContext(s.ctx, "site ai settings updated",
		"organizationId", p.OrganizationId,
		"projectId", projectID,
		"siteId", siteID,
		"actorId", s.principal,
		"hybridSearchEnabled", hybridEnabled,
		"readerQaEnabled", readerQAEnabled,
		"rateLimitRpm", rateLimitRPM,
	)
	s.scheduleSiteInvalidation(siteID, "site-ai-settings")

	nextRow := siteAISettingsRow{
		hybridSearchEnabled: hybridEnabled,
		readerQaEnabled:     readerQAEnabled,
		rateLimitRpm:        rateLimitRPM,
		orgAiEnabled:        row.orgAiEnabled,
		version:             newVersion,
		updatedAt:           &updatedAt,
	}
	nextDTO := siteAISettingsDTO(siteID, projectID, maxRPM, nextRow)
	return &projectResponse{
		status: http.StatusOK,
		body:   nextDTO,
		etag:   siteAISettingsETag(nextDTO, newVersion),
	}, nil
}

type aiJobCursor struct {
	CreatedAtUnixNano int64  `json:"t"`
	ID                string `json:"id"`
	ProjectID         string `json:"p"`
	Limit             int    `json:"l"`
	FilterKey         string `json:"f"`
	Principal         string `json:"u"`
}

func encodeAIJobCursor(c aiJobCursor) string {
	b, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(b)
}

func decodeAIJobCursor(token string) (aiJobCursor, bool) {
	var c aiJobCursor
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return c, false
	}
	if json.Unmarshal(raw, &c) != nil || c.ID == "" || c.ProjectID == "" {
		return c, false
	}
	return c, true
}

const selectAIJobCols = `
	SELECT id, organization_id, project_id, created_by_user_id,
	       job_type, status, target_kind, target_id,
	       progress_current, progress_total, attempts, max_attempts,
	       input_payload, result_payload, error_code, error_message,
	       applied_at, created_at, updated_at
	FROM ai_jobs`

func scanAIJob(row pgx.Row) (coreapi.AiJob, error) {
	var job coreapi.AiJob
	var projectID, createdByUserID, errorCode, errorMessage *string
	var appliedAt *time.Time
	var inputRaw, resultRaw []byte
	var jobType, status string
	err := row.Scan(
		&job.JobId,
		&job.OrganizationId,
		&projectID,
		&createdByUserID,
		&jobType,
		&status,
		&job.TargetKind,
		&job.TargetId,
		&job.ProgressCurrent,
		&job.ProgressTotal,
		&job.Attempts,
		&job.MaxAttempts,
		&inputRaw,
		&resultRaw,
		&errorCode,
		&errorMessage,
		&appliedAt,
		&job.CreatedAt,
		&job.UpdatedAt,
	)
	if err != nil {
		return job, err
	}
	job.JobType = coreapi.AiJobType(jobType)
	job.Status = coreapi.AiJobStatus(status)
	job.ProjectId = nullable.NewNullNullable[coreapi.NullableId]()
	if projectID != nil {
		job.ProjectId = nullable.NewNullableWithValue(*projectID)
	}
	job.CreatedByUserId = nullable.NewNullNullable[coreapi.NullableId]()
	if createdByUserID != nil {
		job.CreatedByUserId = nullable.NewNullableWithValue(*createdByUserID)
	}
	job.ErrorCode = nullable.NewNullNullable[string]()
	if errorCode != nil {
		job.ErrorCode = nullable.NewNullableWithValue(*errorCode)
	}
	job.ErrorMessage = nullable.NewNullNullable[string]()
	if errorMessage != nil {
		job.ErrorMessage = nullable.NewNullableWithValue(*errorMessage)
	}
	job.AppliedAt = nullable.NewNullNullable[time.Time]()
	if appliedAt != nil {
		job.AppliedAt = nullable.NewNullableWithValue(*appliedAt)
	}
	job.InputPayload = nullable.NewNullNullable[map[string]interface{}]()
	if len(inputRaw) > 0 && string(inputRaw) != "null" {
		var m map[string]interface{}
		if json.Unmarshal(inputRaw, &m) == nil {
			delete(m, "_idempotencyKey")
			delete(m, "_requestFingerprint")
			job.InputPayload = nullable.NewNullableWithValue(m)
		}
	}
	job.ResultPayload = nullable.NewNullNullable[map[string]interface{}]()
	if len(resultRaw) > 0 && string(resultRaw) != "null" {
		var m map[string]interface{}
		if json.Unmarshal(resultRaw, &m) == nil {
			job.ResultPayload = nullable.NewNullableWithValue(m)
		}
	}
	return job, nil
}

func (s *projectSession) listProjectAiJobs(projectID string, q url.Values) (*projectResponse, error) {
	_, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	limit, err := pageLimitValues(q)
	if err != nil {
		return invalid("/limit"), nil
	}
	statusFilter := q.Get("status")
	if q.Has("status") && !coreapi.AiJobStatus(statusFilter).Valid() {
		return invalid("/status"), nil
	}
	typeFilter := q.Get("jobType")
	if q.Has("jobType") && !coreapi.AiJobType(typeFilter).Valid() {
		return invalid("/jobType"), nil
	}
	filterKey := statusFilter + "|" + typeFilter

	var cursorTime *time.Time
	cursorID := ""
	if q.Has("cursor") {
		cur, ok := decodeAIJobCursor(q.Get("cursor"))
		if !ok || cur.ProjectID != projectID || cur.Limit != limit || cur.FilterKey != filterKey || cur.Principal != s.principal {
			return problem("INVALID_CURSOR"), nil
		}
		t := time.Unix(0, cur.CreatedAtUnixNano).UTC()
		cursorTime = &t
		cursorID = cur.ID
	}

	args := []any{projectID}
	conds := []string{"project_id = $1"}
	if statusFilter != "" {
		args = append(args, statusFilter)
		conds = append(conds, "status = $"+itoa(len(args)))
	}
	if typeFilter != "" {
		args = append(args, typeFilter)
		conds = append(conds, "job_type = $"+itoa(len(args)))
	}
	var total int
	if err = s.tx.QueryRow(s.ctx, `SELECT COUNT(*)::int FROM ai_jobs WHERE `+strings.Join(conds, " AND "), args...).Scan(&total); err != nil {
		return nil, err
	}
	if cursorTime != nil {
		args = append(args, *cursorTime, cursorID)
		tIdx := itoa(len(args) - 1)
		idIdx := itoa(len(args))
		conds = append(conds, "(created_at < $"+tIdx+" OR (created_at = $"+tIdx+" AND id COLLATE \"C\" < $"+idIdx+" COLLATE \"C\"))")
	}
	args = append(args, limit+1)
	limitIdx := itoa(len(args))

	rows, err := s.tx.Query(s.ctx, selectAIJobCols+`
		WHERE `+strings.Join(conds, " AND ")+`
		ORDER BY created_at DESC, id COLLATE "C" DESC
		LIMIT $`+limitIdx, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := []coreapi.AiJob{}
	hasMore := false
	for rows.Next() {
		job, err := scanAIJob(rows)
		if err != nil {
			return nil, err
		}
		if len(items) == limit {
			hasMore = true
			break
		}
		items = append(items, job)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	next := nullable.NewNullNullable[coreapi.CursorToken]()
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		next = nullable.NewNullableWithValue(coreapi.CursorToken(encodeAIJobCursor(aiJobCursor{
			CreatedAtUnixNano: last.CreatedAt.UTC().UnixNano(),
			ID:                string(last.JobId),
			ProjectID:         projectID,
			Limit:             limit,
			FilterKey:         filterKey,
			Principal:         s.principal,
		})))
	}

	return &projectResponse{
		status: http.StatusOK,
		body: coreapi.AiJobList{
			ProjectId:  coreapi.Id(projectID),
			Items:      items,
			NextCursor: next,
			Total:      &total,
		},
	}, nil
}

func (s *projectSession) aiJob(jobID string, cancel bool) (*projectResponse, error) {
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

	if projectID != nil {
		p, _, reject, err := s.loadProject(*projectID, cancel)
		if reject != nil || err != nil {
			return reject, err
		}
		if cancel {
			if !slices.Contains([]string{"administrator", "reviewer", "editor"}, string(p.Authorization.Role)) {
				return problem("FORBIDDEN"), nil
			}
			if p.Lifecycle == "archived" {
				return problem("ARCHIVED"), nil
			}
		}
	} else {
		role, reject, err := s.organization(orgID)
		if reject != nil || err != nil {
			return reject, err
		}
		if role != "administrator" {
			return problem("NOT_FOUND"), nil
		}
	}

	lock := " FOR SHARE"
	if cancel {
		lock = " FOR UPDATE"
	}
	job, err := scanAIJob(s.tx.QueryRow(s.ctx, selectAIJobCols+` WHERE id = $1`+lock, jobID))
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if !cancel {
		return &projectResponse{status: http.StatusOK, body: job}, nil
	}
	if job.Status != coreapi.AiJobStatusQueued && job.Status != coreapi.AiJobStatusRunning {
		return problem("AI_JOB_NOT_CANCELLABLE"), nil
	}
	updated, err := scanAIJob(s.tx.QueryRow(s.ctx, `
		UPDATE ai_jobs
		SET status = 'cancelled', updated_at = clock_timestamp()
		WHERE id = $1
		RETURNING id, organization_id, project_id, created_by_user_id,
		          job_type, status, target_kind, target_id,
		          progress_current, progress_total, attempts, max_attempts,
		          input_payload, result_payload, error_code, error_message,
		          applied_at, created_at, updated_at`, jobID))
	if err != nil {
		return nil, err
	}

	slog.InfoContext(s.ctx, "ai job cancelled",
		"organizationId", orgID,
		"projectId", derefString(projectID),
		"jobId", jobID,
		"actorId", s.principal,
	)

	return &projectResponse{status: http.StatusOK, body: updated}, nil
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [12]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
