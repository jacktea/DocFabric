package core

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

const (
	opSiteDistributionGet     = "site-distribution-get"
	opSiteDistributionReplace = "site-distribution-replace"

	siteDistributionEventType = "site.distribution.v1"

	defaultLlmsFullMaxBytes = 2097152 // 2 MiB
	minLlmsFullMaxBytes     = 65536   // 64 KiB
	maxLlmsFullMaxBytes     = 10485760
	maxRobotsExtraRulesLen  = 4000
)

var robotsCrawlDelayPattern = regexp.MustCompile(`^[0-9]+(\.[0-9]+)?$`)

type siteDistributionRow struct {
	robotsDisallowAll        bool
	robotsExtraRules         string
	llmsTxtEnabled           bool
	llmsFullTxtEnabled       bool
	llmsFullMaxBytes         int
	markdownEndpointsEnabled bool
	mcpEnabled               bool
	version                  string
	updatedAt                *time.Time
}

func defaultSiteDistributionRow() siteDistributionRow {
	return siteDistributionRow{
		robotsDisallowAll:        false,
		robotsExtraRules:         "",
		llmsTxtEnabled:           true,
		llmsFullTxtEnabled:       true,
		llmsFullMaxBytes:         defaultLlmsFullMaxBytes,
		markdownEndpointsEnabled: true,
		mcpEnabled:               true,
		version:                  "empty",
		updatedAt:                nil,
	}
}

func siteDistributionETag(siteID, version string) string {
	return `"` + digest("site-distribution:"+siteID+":"+version) + `"`
}

func (s *projectSession) loadSiteDistributionRow(siteID string, write bool) (siteDistributionRow, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var row siteDistributionRow
	var updatedAt time.Time
	err := s.tx.QueryRow(s.ctx, `
		SELECT robots_disallow_all, robots_extra_rules, llms_txt_enabled,
		       llms_full_txt_enabled, llms_full_max_bytes, markdown_endpoints_enabled,
		       mcp_enabled, metadata_version, updated_at
		FROM site_distribution_settings
		WHERE site_id = $1`+lock, siteID).Scan(
		&row.robotsDisallowAll,
		&row.robotsExtraRules,
		&row.llmsTxtEnabled,
		&row.llmsFullTxtEnabled,
		&row.llmsFullMaxBytes,
		&row.markdownEndpointsEnabled,
		&row.mcpEnabled,
		&row.version,
		&updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return defaultSiteDistributionRow(), nil
	}
	if err != nil {
		return row, err
	}
	utc := updatedAt.UTC()
	row.updatedAt = &utc
	return row, nil
}

func toSiteDistributionSettingsDTO(siteID, projectID string, row siteDistributionRow) coreapi.SiteDistributionSettings {
	updatedAt := nullable.NewNullNullable[time.Time]()
	if row.updatedAt != nil {
		updatedAt = nullable.NewNullableWithValue(row.updatedAt.UTC())
	}
	return coreapi.SiteDistributionSettings{
		SiteId:                   siteID,
		ProjectId:                projectID,
		RobotsDisallowAll:        row.robotsDisallowAll,
		RobotsExtraRules:         row.robotsExtraRules,
		LlmsTxtEnabled:           row.llmsTxtEnabled,
		LlmsFullTxtEnabled:       row.llmsFullTxtEnabled,
		LlmsFullMaxBytes:         row.llmsFullMaxBytes,
		MarkdownEndpointsEnabled: row.markdownEndpointsEnabled,
		McpEnabled:               row.mcpEnabled,
		UpdatedAt:                updatedAt,
	}
}

// normalizeAndValidateRobotsExtraRules enforces `\n` line endings, the 4000
// character cap, and the controlled directive allowlist (`#` comments,
// `User-agent:`, `Allow:`, `Disallow:`, `Crawl-delay:`), explicitly forbidding
// `Sitemap:` or arbitrary directives.
func normalizeAndValidateRobotsExtraRules(raw string) (string, bool) {
	normalized := strings.ReplaceAll(raw, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	if !utf8.ValidString(normalized) || utf8.RuneCountInString(normalized) > maxRobotsExtraRulesLen {
		return "", false
	}
	for _, r := range normalized {
		if (r < 0x20 && r != '\n' && r != '\t') || r == 0x7f {
			return "", false
		}
	}
	lines := strings.Split(normalized, "\n")
	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		colon := strings.IndexByte(line, ':')
		if colon <= 0 {
			return "", false
		}
		directive := strings.ToLower(strings.TrimSpace(line[:colon]))
		value := strings.TrimSpace(line[colon+1:])
		if hash := strings.IndexByte(value, '#'); hash >= 0 {
			value = strings.TrimSpace(value[:hash])
		}
		switch directive {
		case "user-agent":
			if value == "" {
				return "", false
			}
		case "allow", "disallow":
			// Empty value (e.g. "Disallow:") is valid robots.txt syntax.
		case "crawl-delay":
			if !robotsCrawlDelayPattern.MatchString(value) {
				return "", false
			}
		default:
			return "", false
		}
	}
	return normalized, true
}

func decodeStrictJSONBool(raw json.RawMessage) (bool, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return false, false
	}
	var out bool
	if err := json.Unmarshal(raw, &out); err != nil {
		return false, false
	}
	return out, true
}

func decodeStrictJSONInt(raw json.RawMessage) (int, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return 0, false
	}
	var out int
	if err := json.Unmarshal(raw, &out); err != nil {
		return 0, false
	}
	return out, true
}

func decodeStrictJSONString(raw json.RawMessage) (string, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return "", false
	}
	var out string
	if err := json.Unmarshal(raw, &out); err != nil {
		return "", false
	}
	return out, true
}

type replaceDistributionInput struct {
	robotsDisallowAll        bool
	robotsExtraRules         string
	llmsTxtEnabled           bool
	llmsFullTxtEnabled       bool
	llmsFullMaxBytes         int
	markdownEndpointsEnabled bool
	mcpEnabled               bool
}

func validateReplaceSiteDistributionBody(body map[string]json.RawMessage) (replaceDistributionInput, *projectResponse) {
	var out replaceDistributionInput
	required := []string{
		"robotsDisallowAll",
		"robotsExtraRules",
		"llmsTxtEnabled",
		"llmsFullTxtEnabled",
		"llmsFullMaxBytes",
		"markdownEndpointsEnabled",
		"mcpEnabled",
	}
	allowed := map[string]bool{
		"robotsDisallowAll":        true,
		"robotsExtraRules":         true,
		"llmsTxtEnabled":           true,
		"llmsFullTxtEnabled":       true,
		"llmsFullMaxBytes":         true,
		"markdownEndpointsEnabled": true,
		"mcpEnabled":               true,
	}
	for k := range body {
		if !allowed[k] {
			return out, invalid("")
		}
	}
	for _, k := range required {
		if _, ok := body[k]; !ok {
			return out, invalid("/" + k)
		}
	}
	var ok bool
	if out.robotsDisallowAll, ok = decodeStrictJSONBool(body["robotsDisallowAll"]); !ok {
		return out, invalid("/robotsDisallowAll")
	}
	rawRules, ok := decodeStrictJSONString(body["robotsExtraRules"])
	if !ok {
		return out, invalid("/robotsExtraRules")
	}
	if out.robotsExtraRules, ok = normalizeAndValidateRobotsExtraRules(rawRules); !ok {
		return out, invalid("/robotsExtraRules")
	}
	if out.llmsTxtEnabled, ok = decodeStrictJSONBool(body["llmsTxtEnabled"]); !ok {
		return out, invalid("/llmsTxtEnabled")
	}
	if out.llmsFullTxtEnabled, ok = decodeStrictJSONBool(body["llmsFullTxtEnabled"]); !ok {
		return out, invalid("/llmsFullTxtEnabled")
	}
	if out.llmsFullMaxBytes, ok = decodeStrictJSONInt(body["llmsFullMaxBytes"]); !ok ||
		out.llmsFullMaxBytes < minLlmsFullMaxBytes || out.llmsFullMaxBytes > maxLlmsFullMaxBytes {
		return out, invalid("/llmsFullMaxBytes")
	}
	if out.markdownEndpointsEnabled, ok = decodeStrictJSONBool(body["markdownEndpointsEnabled"]); !ok {
		return out, invalid("/markdownEndpointsEnabled")
	}
	if out.mcpEnabled, ok = decodeStrictJSONBool(body["mcpEnabled"]); !ok {
		return out, invalid("/mcpEnabled")
	}
	return out, nil
}

// GetSiteDistributionSettings implements StrictServerInterface for reading Site
// SEO and AI-Ready distribution settings.
func (a *API) GetSiteDistributionSettings(ctx context.Context, r coreapi.GetSiteDistributionSettingsRequestObject) (coreapi.GetSiteDistributionSettingsResponseObject, error) {
	return a.projectOperation(ctx, opSiteDistributionGet, r.SiteId, nil)
}

// ReplaceSiteDistributionSettings implements StrictServerInterface for updating
// Site SEO and AI-Ready distribution settings.
func (a *API) ReplaceSiteDistributionSettings(ctx context.Context, r coreapi.ReplaceSiteDistributionSettingsRequestObject) (coreapi.ReplaceSiteDistributionSettingsResponseObject, error) {
	return a.projectOperation(ctx, opSiteDistributionReplace, r.SiteId, nil)
}

func (s *projectSession) siteDistributionSettings(siteID string, write bool) (*projectResponse, error) {
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, write)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, write)
	if err != nil {
		return nil, err
	}
	if write {
		if !canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId) {
			return problem("FORBIDDEN"), nil
		}
		if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
			return problem("ARCHIVED"), nil
		}
	}
	row, err := s.loadSiteDistributionRow(siteID, write)
	if err != nil {
		return nil, err
	}
	tag := siteDistributionETag(siteID, row.version)
	if !write {
		return &projectResponse{
			status: http.StatusOK,
			body:   toSiteDistributionSettingsDTO(siteID, project, row),
			etag:   tag,
		}, nil
	}
	if reject = s.siteCondition(tag); reject != nil {
		return reject, nil
	}
	in, reject := validateReplaceSiteDistributionBody(s.wire.body)
	if reject != nil {
		return reject, nil
	}

	newVersion := randomSecretToken()
	var updatedAt time.Time
	err = s.tx.QueryRow(s.ctx, `
		INSERT INTO site_distribution_settings (
			site_id, robots_disallow_all, robots_extra_rules,
			llms_txt_enabled, llms_full_txt_enabled, llms_full_max_bytes,
			markdown_endpoints_enabled, mcp_enabled, metadata_version, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, clock_timestamp(), clock_timestamp())
		ON CONFLICT (site_id) DO UPDATE SET
			robots_disallow_all = excluded.robots_disallow_all,
			robots_extra_rules = excluded.robots_extra_rules,
			llms_txt_enabled = excluded.llms_txt_enabled,
			llms_full_txt_enabled = excluded.llms_full_txt_enabled,
			llms_full_max_bytes = excluded.llms_full_max_bytes,
			markdown_endpoints_enabled = excluded.markdown_endpoints_enabled,
			mcp_enabled = excluded.mcp_enabled,
			metadata_version = excluded.metadata_version,
			updated_at = clock_timestamp()
		RETURNING updated_at`,
		siteID,
		in.robotsDisallowAll,
		in.robotsExtraRules,
		in.llmsTxtEnabled,
		in.llmsFullTxtEnabled,
		in.llmsFullMaxBytes,
		in.markdownEndpointsEnabled,
		in.mcpEnabled,
		newVersion,
	).Scan(&updatedAt)
	if err != nil {
		return nil, err
	}

	utc := updatedAt.UTC()
	savedRow := siteDistributionRow{
		robotsDisallowAll:        in.robotsDisallowAll,
		robotsExtraRules:         in.robotsExtraRules,
		llmsTxtEnabled:           in.llmsTxtEnabled,
		llmsFullTxtEnabled:       in.llmsFullTxtEnabled,
		llmsFullMaxBytes:         in.llmsFullMaxBytes,
		markdownEndpointsEnabled: in.markdownEndpointsEnabled,
		mcpEnabled:               in.mcpEnabled,
		version:                  newVersion,
		updatedAt:                &utc,
	}
	dto := toSiteDistributionSettingsDTO(siteID, project, savedRow)
	if err := s.recordSiteDistributionAuditEvent(project, siteID, dto, utc); err != nil {
		return nil, err
	}
	s.scheduleSiteInvalidation(siteID, "distribution_updated")
	return &projectResponse{
		status: http.StatusOK,
		body:   dto,
		etag:   siteDistributionETag(siteID, newVersion),
	}, nil
}

func (s *projectSession) recordSiteDistributionAuditEvent(projectID, siteID string, settings coreapi.SiteDistributionSettings, occurredAt time.Time) error {
	eventID := newEntityID("evt")
	payload, err := json.Marshal(map[string]any{
		"id":        eventID,
		"eventType": siteDistributionEventType,
		"projectId": projectID,
		"siteId":    siteID,
		"actorId":   s.principal,
		"operation": opSiteDistributionReplace,
		"settings":  settings,
	})
	if err != nil {
		return err
	}
	// Pre-mark processed_at so Worker outbox never claims it and core_change_audit
	// stays strictly aligned with the closed core.change.v1 kind set.
	_, err = s.tx.Exec(s.ctx, `
		INSERT INTO outbox_events (id, project_id, event_type, aggregate_id, payload, occurred_at, processed_at)
		VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6)`,
		eventID, projectID, siteDistributionEventType, siteID, string(payload), occurredAt)
	return err
}
