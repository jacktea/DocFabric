package core

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	wellKnownVerifyPath    = "/.well-known/docfabric-verify"
	maxVerifyResponseBytes = 4 << 10
)

type siteEntrypointRow struct {
	dto               coreapi.SiteEntrypoint
	verificationToken *string
	version           string
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func canManageSiteEntrypoints(projectRole, principalID, ownerUserID string) bool {
	return projectRole == "administrator" || principalID == ownerUserID
}

func entrypointURL(scheme, host, basePath string) string {
	return scheme + "://" + host + basePath
}

func normalizeEntrypointHost(raw string) (string, bool) {
	host := strings.ToLower(strings.TrimSpace(raw))
	if host == "" || len(host) > 255 || !runtimeHostPattern.MatchString(host) || strings.Contains(host, "..") {
		return "", false
	}
	if idx := strings.LastIndex(host, ":"); idx >= 0 {
		port, err := strconv.Atoi(host[idx+1:])
		if err != nil || port < 1 || port > 65535 {
			return "", false
		}
	}
	return host, true
}

func normalizeEntrypointBasePath(raw string) (string, bool) {
	if raw == "/" {
		return "", true
	}
	if len(raw) > 256 || !entrypointBasePathPattern.MatchString(raw) {
		return "", false
	}
	return raw, true
}

// allocateSiteSlug generates an Organization-unique readable slug from the
// Site title, reusing the content slug transliteration rules and appending a
// numeric suffix on collision. Revoked managed_default entrypoints still own
// their /s/{slug} path; released rows are terminal and no longer reserve it.
func allocateSiteSlug(ctx context.Context, tx pgx.Tx, orgID, name string) (string, error) {
	base := slugFromTitle(name, "site")
	if !contentSlugPattern.MatchString(base) {
		base = "site"
	}
	defaultRT, hasDefaultRT, err := loadActiveDefaultManagedRuntime(ctx, tx, orgID)
	if err != nil {
		return "", err
	}
	candidate := truncateSlug(base, maxContentSlug)
	for suffix := 1; suffix <= 10000; suffix++ {
		if suffix > 1 {
			tail := "-" + strconv.Itoa(suffix)
			head := strings.TrimRight(truncateSlug(base, maxContentSlug-len(tail)), "-")
			if head == "" {
				head = "site"
			}
			candidate = head + tail
		}
		var exists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS(SELECT 1 FROM sites WHERE organization_id = $1 AND slug = $2)`,
			orgID, candidate).Scan(&exists); err != nil {
			return "", err
		}
		if exists {
			continue
		}
		if hasDefaultRT {
			if _, dHost, dBasePath, dErr := deriveManagedEntrypoint(defaultRT, candidate); dErr == nil {
				var epExists bool
				if err := tx.QueryRow(ctx, `
					SELECT EXISTS(SELECT 1 FROM site_entrypoints WHERE host = $1 AND base_path = $2 AND state <> 'released')`,
					dHost, dBasePath).Scan(&epExists); err != nil {
					return "", err
				}
				if epExists {
					continue
				}
			}
		}
		return candidate, nil
	}
	return "", errors.New("site slug space exhausted")
}

// deriveManagedEntrypoint calculates scheme, host and basePath from an active
// managed_multi_site runtime and the Site's Organization-unique slug.
func deriveManagedEntrypoint(rt siteRuntimeRow, slug string) (scheme, host, basePath string, err error) {
	if !contentSlugPattern.MatchString(slug) {
		return "", "", "", errors.New("invalid site slug")
	}
	mode := string(rt.dto.RoutingMode)
	_, parsed, err := validatePublicBaseURLForMode(rt.dto.PublicBaseUrl, mode)
	if err != nil {
		return "", "", "", err
	}
	scheme = parsed.Scheme
	switch mode {
	case "path":
		host = parsed.Host
		rtBase := strings.TrimRight(parsed.Path, "/")
		basePath = rtBase + "/s/" + slug
		if len(basePath) > 256 || !entrypointBasePathPattern.MatchString(basePath) {
			return "", "", "", errors.New("derived basePath exceeds limit or pattern")
		}
	case "subdomain":
		host = slug + "." + parsed.Host
		basePath = ""
		if len(host) > 255 || !runtimeHostPattern.MatchString(host) {
			return "", "", "", errors.New("derived subdomain host exceeds limit or pattern")
		}
	default:
		return "", "", "", fmt.Errorf("unsupported routing mode %q", mode)
	}
	return scheme, host, basePath, nil
}

const selectSiteEntrypointCols = `
SELECT e.id, e.site_id, s.project_id, e.kind, e.scheme, e.host, e.base_path,
       e.runtime_id, r.name, r.kind, r.state,
       e.priority, e.verified, e.is_primary, e.state, e.verification_token,
       e.created_at, e.verified_at, e.revoked_at, e.released_at, e.metadata_version
FROM site_entrypoints e
JOIN sites s ON s.id = e.site_id
LEFT JOIN site_runtimes r ON r.id = e.runtime_id`

func scanSiteEntrypoint(row pgx.Row, revealToken bool) (siteEntrypointRow, error) {
	var out siteEntrypointRow
	var kind, scheme, state string
	var runtimeID, runtimeName, runtimeKind, runtimeState *string
	var verifiedAt, revokedAt, releasedAt *time.Time
	err := row.Scan(
		&out.dto.EntrypointId,
		&out.dto.SiteId,
		&out.dto.ProjectId,
		&kind,
		&scheme,
		&out.dto.Host,
		&out.dto.BasePath,
		&runtimeID,
		&runtimeName,
		&runtimeKind,
		&runtimeState,
		&out.dto.Priority,
		&out.dto.Verified,
		&out.dto.IsPrimary,
		&state,
		&out.verificationToken,
		&out.dto.CreatedAt,
		&verifiedAt,
		&revokedAt,
		&releasedAt,
		&out.version,
	)
	if err != nil {
		return out, err
	}
	out.dto.Kind = coreapi.SiteEntrypointKind(kind)
	out.dto.Scheme = coreapi.SiteEntrypointScheme(scheme)
	out.dto.State = coreapi.SiteEntrypointState(state)
	out.dto.Url = entrypointURL(scheme, out.dto.Host, out.dto.BasePath)
	out.dto.RuntimeId = nullable.NewNullNullable[string]()
	if runtimeID != nil {
		out.dto.RuntimeId = nullable.NewNullableWithValue(*runtimeID)
	}
	out.dto.RuntimeName = nullable.NewNullNullable[string]()
	if runtimeName != nil {
		out.dto.RuntimeName = nullable.NewNullableWithValue(*runtimeName)
	}
	out.dto.RuntimeKind = nullable.NewNullNullable[coreapi.SiteRuntimeKind]()
	if runtimeKind != nil {
		out.dto.RuntimeKind = nullable.NewNullableWithValue(coreapi.SiteRuntimeKind(*runtimeKind))
	}
	out.dto.RuntimeState = nullable.NewNullNullable[coreapi.SiteRuntimeState]()
	if runtimeState != nil {
		out.dto.RuntimeState = nullable.NewNullableWithValue(coreapi.SiteRuntimeState(*runtimeState))
	}
	out.dto.VerificationToken = nullable.NewNullNullable[string]()
	if revealToken && !out.dto.Verified && out.dto.State == coreapi.SiteEntrypointStateActive && out.verificationToken != nil && *out.verificationToken != "" {
		out.dto.VerificationToken = nullable.NewNullableWithValue(*out.verificationToken)
	}
	out.dto.VerifiedAt = nullable.NewNullNullable[time.Time]()
	if verifiedAt != nil {
		out.dto.VerifiedAt = nullable.NewNullableWithValue(*verifiedAt)
	}
	out.dto.RevokedAt = nullable.NewNullNullable[time.Time]()
	if revokedAt != nil {
		out.dto.RevokedAt = nullable.NewNullableWithValue(*revokedAt)
	}
	out.dto.ReleasedAt = nullable.NewNullNullable[time.Time]()
	if releasedAt != nil {
		out.dto.ReleasedAt = nullable.NewNullableWithValue(*releasedAt)
	}
	return out, nil
}

func siteEntrypointETag(dto coreapi.SiteEntrypoint, version string) string {
	return `"` + etagFromJSON(version, dto) + `"`
}

func loadPrimaryEntrypointSummary(ctx context.Context, tx pgx.Tx, siteID string) (*coreapi.SiteEntrypointSummary, error) {
	return loadEntrypointSummary(ctx, tx, siteID, `e.state = 'active' AND e.is_primary = true`)
}

func loadDefaultEntrypointSummary(ctx context.Context, tx pgx.Tx, siteID string) (*coreapi.SiteEntrypointSummary, error) {
	return loadEntrypointSummary(ctx, tx, siteID, `e.kind = 'managed_default' AND e.state = 'active' AND e.verified = true`)
}

func loadEntrypointSummary(ctx context.Context, tx pgx.Tx, siteID, condition string) (*coreapi.SiteEntrypointSummary, error) {
	var summary coreapi.SiteEntrypointSummary
	var scheme, kind string
	var runtimeID, runtimeName, runtimeKind *string
	err := tx.QueryRow(ctx, `
		SELECT e.id, e.scheme, e.host, e.base_path, e.kind, e.verified,
		       e.runtime_id, r.name, r.kind
		FROM site_entrypoints e
		LEFT JOIN site_runtimes r ON r.id = e.runtime_id
		WHERE e.site_id = $1 AND `+condition+`
		LIMIT 1`, siteID).Scan(
		&summary.EntrypointId, &scheme, &summary.Host, &summary.BasePath,
		&kind, &summary.Verified, &runtimeID, &runtimeName, &runtimeKind,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	summary.Scheme = coreapi.SiteEntrypointScheme(scheme)
	summary.Kind = coreapi.SiteEntrypointKind(kind)
	summary.Url = entrypointURL(scheme, summary.Host, summary.BasePath)
	summary.RuntimeId = nullable.NewNullNullable[string]()
	if runtimeID != nil {
		summary.RuntimeId = nullable.NewNullableWithValue(*runtimeID)
	}
	summary.RuntimeName = nullable.NewNullNullable[string]()
	if runtimeName != nil {
		summary.RuntimeName = nullable.NewNullableWithValue(*runtimeName)
	}
	summary.RuntimeKind = nullable.NewNullNullable[coreapi.SiteRuntimeKind]()
	if runtimeKind != nil {
		summary.RuntimeKind = nullable.NewNullableWithValue(coreapi.SiteRuntimeKind(*runtimeKind))
	}
	return &summary, nil
}

func loadActiveDefaultManagedRuntime(ctx context.Context, tx pgx.Tx, orgID string) (siteRuntimeRow, bool, error) {
	row, err := scanSiteRuntime(tx.QueryRow(ctx, selectSiteRuntimeCols+`
		WHERE r.organization_id = $1 AND r.state = 'active' AND r.is_default = true AND r.kind = 'managed_multi_site'
		LIMIT 1`, orgID))
	if errors.Is(err, pgx.ErrNoRows) {
		return siteRuntimeRow{}, false, nil
	}
	if err != nil {
		return siteRuntimeRow{}, false, err
	}
	return row, true, nil
}

func (s *projectSession) listSiteEntrypoints(siteID string) (*projectResponse, error) {
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, false)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, false)
	if err != nil {
		return nil, err
	}
	revealToken := canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId)

	rows, err := s.tx.Query(s.ctx, selectSiteEntrypointCols+`
		WHERE e.site_id = $1
		ORDER BY e.is_primary DESC, e.priority DESC, e.created_at ASC, e.id COLLATE "C" ASC`, siteID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.SiteEntrypoint{}
	for rows.Next() {
		item, err := scanSiteEntrypoint(rows, revealToken)
		if err != nil {
			return nil, err
		}
		items = append(items, item.dto)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	slug := ""
	if siteRow.site.Slug != nil {
		slug = *siteRow.site.Slug
	}
	return &projectResponse{
		status: 200,
		body: coreapi.SiteEntrypointList{
			SiteId:    siteID,
			ProjectId: project,
			SiteSlug:  slug,
			Items:     items,
		},
	}, nil
}

func (s *projectSession) createSiteEntrypoint(siteID string) (*projectResponse, error) {
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, true)
	if err != nil {
		return nil, err
	}
	if !canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}

	body := s.wire.body
	allowedKeys := []string{"kind", "runtimeId", "scheme", "host", "basePath", "priority", "setAsPrimary"}
	for k := range body {
		if !slices.Contains(allowedKeys, k) {
			return invalid(""), nil
		}
	}
	var rawKind string
	if json.Unmarshal(body["kind"], &rawKind) != nil || string(body["kind"]) == "null" ||
		(rawKind != "managed_default" && rawKind != "custom_domain" && rawKind != "external") {
		return invalid("/kind"), nil
	}

	var runtimeIDPtr *string
	if rawRT, ok := body["runtimeId"]; ok && string(rawRT) != "null" {
		var rtID string
		if json.Unmarshal(rawRT, &rtID) != nil || !idPattern.MatchString(rtID) {
			return invalid("/runtimeId"), nil
		}
		runtimeIDPtr = &rtID
	}

	var explicitScheme string
	if rawScheme, ok := body["scheme"]; ok {
		if string(rawScheme) == "null" || json.Unmarshal(rawScheme, &explicitScheme) != nil ||
			(explicitScheme != "http" && explicitScheme != "https") {
			return invalid("/scheme"), nil
		}
	}

	var explicitHost string
	hasExplicitHost := false
	if rawHost, ok := body["host"]; ok {
		var h string
		if string(rawHost) == "null" || json.Unmarshal(rawHost, &h) != nil {
			return invalid("/host"), nil
		}
		normH, validH := normalizeEntrypointHost(h)
		if !validH {
			return invalid("/host"), nil
		}
		explicitHost = normH
		hasExplicitHost = true
	}

	var explicitBasePath string
	hasExplicitBasePath := false
	if rawBP, ok := body["basePath"]; ok {
		var bp string
		if string(rawBP) == "null" || json.Unmarshal(rawBP, &bp) != nil {
			return invalid("/basePath"), nil
		}
		normBP, validBP := normalizeEntrypointBasePath(bp)
		if !validBP {
			return invalid("/basePath"), nil
		}
		explicitBasePath = normBP
		hasExplicitBasePath = true
	}

	priority := 0
	if rawPrio, ok := body["priority"]; ok {
		if string(rawPrio) == "null" || json.Unmarshal(rawPrio, &priority) != nil {
			return invalid("/priority"), nil
		}
	}

	setAsPrimary := false
	if rawPrimary, ok := body["setAsPrimary"]; ok {
		if string(rawPrimary) == "null" || json.Unmarshal(rawPrimary, &setAsPrimary) != nil {
			return invalid("/setAsPrimary"), nil
		}
	}

	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := digest(siteID + ":" + canonicalFingerprint(body))
	var savedFP, savedTag string
	var savedBody []byte
	err = s.tx.QueryRow(s.ctx, `
		SELECT fingerprint, response_body, response_etag
		FROM site_entrypoint_create_requests
		WHERE principal_id = $1 AND site_id = $2 AND request_key = $3
		  AND completed_at > clock_timestamp() - interval '24 hours'`,
		s.principal, siteID, key).Scan(&savedFP, &savedBody, &savedTag)
	if err == nil {
		if savedFP != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var out coreapi.SiteEntrypoint
		if err := json.Unmarshal(savedBody, &out); err != nil {
			return nil, err
		}
		return &projectResponse{status: 201, body: out, etag: savedTag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	// A managed_default row is a derived projection of the Site slug, so
	// creating one is only the first-ever binding; rebinding goes through
	// setSiteDefaultRuntime.
	if rawKind == "managed_default" {
		var hasManaged bool
		if err := s.tx.QueryRow(s.ctx, `
			SELECT EXISTS(SELECT 1 FROM site_entrypoints
			WHERE site_id = $1 AND kind = 'managed_default' AND state <> 'released')`, siteID).Scan(&hasManaged); err != nil {
			return nil, err
		}
		if hasManaged {
			return problem("ENTRYPOINT_MANAGED_DERIVED"), nil
		}
	}

	var targetRuntime *siteRuntimeRow
	if runtimeIDPtr != nil {
		rt, err := scanSiteRuntime(s.tx.QueryRow(s.ctx, selectSiteRuntimeCols+`
			WHERE r.organization_id = $1 AND r.id = $2`, p.OrganizationId, *runtimeIDPtr))
		if errors.Is(err, pgx.ErrNoRows) {
			return invalid("/runtimeId"), nil
		}
		if err != nil {
			return nil, err
		}
		if rt.dto.State != coreapi.SiteRuntimeStateActive {
			return invalid("/runtimeId"), nil
		}
		if rawKind == "managed_default" && rt.dto.Kind != coreapi.ManagedMultiSite {
			return invalid("/runtimeId"), nil
		}
		if rawKind == "external" && rt.dto.Kind != coreapi.ExternalStatic {
			return invalid("/runtimeId"), nil
		}
		targetRuntime = &rt
	}

	var scheme, host, basePath string
	var verified bool
	var verifiedAt *time.Time
	var verificationToken *string
	switch rawKind {
	case "managed_default":
		if targetRuntime == nil {
			rt, found, err := loadActiveDefaultManagedRuntime(s.ctx, s.tx, p.OrganizationId)
			if err != nil {
				return nil, err
			}
			if !found {
				return invalid("/runtimeId"), nil
			}
			targetRuntime = &rt
			runtimeIDPtr = &rt.dto.RuntimeId
		}
		slug := ""
		if siteRow.site.Slug != nil {
			slug = *siteRow.site.Slug
		}
		dScheme, dHost, dBasePath, err := deriveManagedEntrypoint(*targetRuntime, slug)
		if err != nil {
			return invalid("/runtimeId"), nil
		}
		if explicitScheme != "" && explicitScheme != dScheme {
			return invalid("/scheme"), nil
		}
		if hasExplicitHost && explicitHost != dHost {
			return invalid("/host"), nil
		}
		if hasExplicitBasePath && explicitBasePath != dBasePath {
			return invalid("/basePath"), nil
		}
		scheme, host, basePath = dScheme, dHost, dBasePath
		now := time.Now().UTC()
		verified = true
		verifiedAt = &now
	case "custom_domain", "external":
		if !hasExplicitHost {
			return invalid("/host"), nil
		}
		if setAsPrimary {
			return invalid("/setAsPrimary"), nil
		}
		scheme = explicitScheme
		if scheme == "" {
			scheme = "https"
		}
		host = explicitHost
		basePath = explicitBasePath
		tok := "dfv_" + randomSecretToken()
		verificationToken = &tok
		if rawKind == "custom_domain" && runtimeIDPtr == nil {
			rt, found, err := loadActiveDefaultManagedRuntime(s.ctx, s.tx, p.OrganizationId)
			if err != nil {
				return nil, err
			}
			if found {
				targetRuntime = &rt
				runtimeIDPtr = &rt.dto.RuntimeId
			}
		}
	}

	isPrimary := false
	if verified {
		var hasPrimary bool
		if err := s.tx.QueryRow(s.ctx, `
			SELECT EXISTS(SELECT 1 FROM site_entrypoints WHERE site_id = $1 AND state = 'active' AND is_primary = true)`,
			siteID).Scan(&hasPrimary); err != nil {
			return nil, err
		}
		if setAsPrimary || !hasPrimary {
			isPrimary = true
			if hasPrimary {
				if _, err := s.tx.Exec(s.ctx, `
					UPDATE site_entrypoints
					SET is_primary = false, metadata_version = $2
					WHERE site_id = $1 AND state = 'active' AND is_primary = true`,
					siteID, randomSecretToken()); err != nil {
					return nil, err
				}
			}
		}
	}

	entrypointID := newEntityID("ept")
	version := randomSecretToken()
	if _, err := s.tx.Exec(s.ctx, `
		INSERT INTO site_entrypoints(
			id, site_id, runtime_id, kind, scheme, host, base_path,
			renderer_url, priority, verified, is_primary, state,
			verification_token, verified_at, metadata_version
		) VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9, $10, 'active', $11, $12, $13)`,
		entrypointID, siteID, runtimeIDPtr, rawKind, scheme, host, basePath,
		priority, verified, isPrimary, verificationToken, verifiedAt, version); err != nil {
		if isUniqueViolation(err) {
			return problem("ENTRYPOINT_CONFLICT"), nil
		}
		return nil, err
	}

	created, err := scanSiteEntrypoint(s.tx.QueryRow(s.ctx, selectSiteEntrypointCols+` WHERE e.id = $1`, entrypointID), true)
	if err != nil {
		return nil, err
	}
	tag := siteEntrypointETag(created.dto, created.version)
	encoded, err := json.Marshal(created.dto)
	if err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `
		INSERT INTO site_entrypoint_create_requests(
			principal_id, site_id, request_key, fingerprint, entrypoint_id, response_body, response_etag
		) VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT (principal_id, site_id, request_key) DO UPDATE SET
			fingerprint = excluded.fingerprint,
			entrypoint_id = excluded.entrypoint_id,
			response_body = excluded.response_body,
			response_etag = excluded.response_etag,
			completed_at = clock_timestamp()`,
		s.principal, siteID, key, fingerprint, entrypointID, encoded, tag); err != nil {
		return nil, err
	}
	if verified {
		s.scheduleSiteInvalidation(siteID, "site-entrypoint-create")
	}
	return &projectResponse{status: 201, body: created.dto, etag: tag}, nil
}

func (a *API) verifySiteEntrypoint(ctx context.Context, r coreapi.VerifySiteEntrypointRequestObject) (coreapi.VerifySiteEntrypointResponseObject, error) {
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
	if !idPattern.MatchString(r.SiteId) {
		return invalid("/siteId"), nil
	}
	if !idPattern.MatchString(r.EntrypointId) {
		return invalid("/entrypointId"), nil
	}
	if len(wire.body) != 1 {
		return invalid(""), nil
	}
	var mode string
	if string(wire.body["mode"]) == "null" || json.Unmarshal(wire.body["mode"], &mode) != nil ||
		(mode != string(coreapi.ManualAttest) && mode != string(coreapi.HttpChallenge)) {
		return invalid("/mode"), nil
	}

	// Phase 1: short transaction to authorize caller and read entrypoint challenge info.
	tx, err := a.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	readSess := &projectSession{ctx: ctx, tx: tx, wire: wire, api: a, storage: a.storage}
	auth, reject, err := readRequestPrincipal(ctx, tx, wire.request, false)
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		return reject, err
	}
	readSess.auth = auth
	readSess.principal = auth.UserID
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
	project, reject, err := readSess.siteProject(r.SiteId)
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		return reject, err
	}
	p, _, reject, err := readSess.loadProject(project, false)
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		return reject, err
	}
	siteRow, err := readSess.loadSite(r.SiteId, p, false)
	if err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	if !canManageSiteEntrypoints(string(p.Authorization.Role), readSess.principal, siteRow.site.OwnerUserId) {
		_ = tx.Rollback(ctx)
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
		_ = tx.Rollback(ctx)
		return problem("ARCHIVED"), nil
	}
	entry, err := scanSiteEntrypoint(tx.QueryRow(ctx, selectSiteEntrypointCols+`
		WHERE e.site_id = $1 AND e.id = $2`, r.SiteId, r.EntrypointId), true)
	_ = tx.Rollback(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if entry.dto.Kind == coreapi.SiteEntrypointKindManagedDefault {
		return problem("ENTRYPOINT_MANAGED_DERIVED"), nil
	}
	if entry.dto.State == coreapi.SiteEntrypointStateRevoked {
		return problem("ENTRYPOINT_REVOKED"), nil
	}
	if entry.dto.State == coreapi.SiteEntrypointStateReleased {
		return problem("ENTRYPOINT_RELEASED"), nil
	}
	if entry.dto.Verified {
		return &projectResponse{status: 200, body: entry.dto}, nil
	}

	// Phase 2: outbound HTTP challenge strictly outside any DB transaction/lock.
	if mode == string(coreapi.HttpChallenge) {
		expectedToken := ""
		if entry.verificationToken != nil {
			expectedToken = *entry.verificationToken
		}
		if expectedToken == "" {
			return invalid("/mode"), nil
		}
		targetURL := entrypointURL(string(entry.dto.Scheme), entry.dto.Host, entry.dto.BasePath) + wellKnownVerifyPath
		if _, err := validateChallengeURLTarget(targetURL, a.renderer.AllowLoopback); err != nil {
			return invalid("/mode"), nil
		}
		reqCtx, cancel := context.WithTimeout(ctx, defaultRendererHTTPTimeout)
		defer cancel()
		httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
		if err != nil {
			return invalid("/mode"), nil
		}
		resp, err := a.rendererClient(false).Do(httpReq)
		if err != nil {
			return invalid("/mode"), nil
		}
		rawToken, readErr := io.ReadAll(io.LimitReader(resp.Body, maxVerifyResponseBytes))
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK || readErr != nil {
			return invalid("/mode"), nil
		}
		got := strings.TrimSpace(string(rawToken))
		if len(got) != len(expectedToken) || subtle.ConstantTimeCompare([]byte(got), []byte(expectedToken)) != 1 {
			return invalid("/mode"), nil
		}
	}

	// Phase 3: short write transaction to persist verification atomically.
	writeTx, err := a.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = writeTx.Rollback(ctx) }()
	s := &projectSession{ctx: ctx, tx: writeTx, wire: wire, api: a, storage: a.storage}
	wAuth, wReject, err := readRequestPrincipal(ctx, writeTx, wire.request, false)
	if wReject != nil || err != nil {
		return wReject, err
	}
	s.auth = wAuth
	s.principal = wAuth.UserID
	if wAuth.MustChangePassword {
		return problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if reject := readOnlyBearerWriteReject(wAuth, wire.request.Method); reject != nil {
		return reject, nil
	}
	if _, err = writeTx.Exec(ctx, `SELECT set_config('docfabric.actor_id',$1,true),
 set_config('docfabric.operation',$2,true),set_config('docfabric.mutation_id',$3,true)`,
		s.principal, "site-entrypoint-verify", randomSecretToken()); err != nil {
		return nil, err
	}
	wp, _, wRej, err := s.loadProject(project, true)
	if wRej != nil || err != nil {
		return wRej, err
	}
	wSite, err := s.loadSite(r.SiteId, wp, true)
	if err != nil {
		return nil, err
	}
	if !canManageSiteEntrypoints(string(wp.Authorization.Role), s.principal, wSite.site.OwnerUserId) {
		return problem("FORBIDDEN"), nil
	}
	if wp.Lifecycle == "archived" || wSite.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	locked, err := scanSiteEntrypoint(writeTx.QueryRow(ctx, selectSiteEntrypointCols+`
		WHERE e.site_id = $1 AND e.id = $2 FOR UPDATE OF e`, r.SiteId, r.EntrypointId), true)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if locked.dto.State == coreapi.SiteEntrypointStateRevoked {
		return problem("ENTRYPOINT_REVOKED"), nil
	}
	if locked.dto.State == coreapi.SiteEntrypointStateReleased {
		return problem("ENTRYPOINT_RELEASED"), nil
	}
	if locked.dto.Verified {
		return &projectResponse{status: 200, body: locked.dto}, nil
	}
	var hasPrimary bool
	if err := writeTx.QueryRow(ctx, `
		SELECT EXISTS(SELECT 1 FROM site_entrypoints WHERE site_id = $1 AND state = 'active' AND is_primary = true)`,
		r.SiteId).Scan(&hasPrimary); err != nil {
		return nil, err
	}
	promote := !hasPrimary
	if _, err := writeTx.Exec(ctx, `
		UPDATE site_entrypoints
		SET verified = true, verified_at = clock_timestamp(), verification_token = NULL,
			is_primary = CASE WHEN $2 THEN true ELSE is_primary END,
			metadata_version = $3
		WHERE id = $1`, r.EntrypointId, promote, randomSecretToken()); err != nil {
		return nil, err
	}
	updated, err := scanSiteEntrypoint(writeTx.QueryRow(ctx, selectSiteEntrypointCols+` WHERE e.id = $1`, r.EntrypointId), true)
	if err != nil {
		return nil, err
	}
	s.scheduleSiteInvalidation(r.SiteId, "site-entrypoint-verify")
	if err := writeTx.Commit(ctx); err != nil {
		return nil, err
	}
	for _, fn := range s.afterCommit {
		fn()
	}
	return &projectResponse{status: 200, body: updated.dto}, nil
}

func (s *projectSession) setSitePrimaryEntrypoint(siteID, entrypointID string) (*projectResponse, error) {
	if !idPattern.MatchString(entrypointID) {
		return invalid("/entrypointId"), nil
	}
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, true)
	if err != nil {
		return nil, err
	}
	if !canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	entry, err := scanSiteEntrypoint(s.tx.QueryRow(s.ctx, selectSiteEntrypointCols+`
		WHERE e.site_id = $1 AND e.id = $2 FOR UPDATE OF e`, siteID, entrypointID), true)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if entry.dto.State == coreapi.SiteEntrypointStateRevoked {
		return problem("ENTRYPOINT_REVOKED"), nil
	}
	if entry.dto.State == coreapi.SiteEntrypointStateReleased {
		return problem("ENTRYPOINT_RELEASED"), nil
	}
	if !entry.dto.Verified {
		return problem("ENTRYPOINT_NOT_VERIFIED"), nil
	}
	if entry.dto.IsPrimary {
		return &projectResponse{status: 200, body: entry.dto}, nil
	}
	if _, err := s.tx.Exec(s.ctx, `
		UPDATE site_entrypoints
		SET is_primary = false, metadata_version = $2
		WHERE site_id = $1 AND id <> $3 AND state = 'active' AND is_primary = true`,
		siteID, randomSecretToken(), entrypointID); err != nil {
		return nil, err
	}
	if _, err := s.tx.Exec(s.ctx, `
		UPDATE site_entrypoints
		SET is_primary = true, metadata_version = $2
		WHERE id = $1`, entrypointID, randomSecretToken()); err != nil {
		return nil, err
	}
	updated, err := scanSiteEntrypoint(s.tx.QueryRow(s.ctx, selectSiteEntrypointCols+` WHERE e.id = $1`, entrypointID), true)
	if err != nil {
		return nil, err
	}
	s.scheduleSiteInvalidation(siteID, "site-entrypoint-set-primary")
	return &projectResponse{status: 200, body: updated.dto}, nil
}

func (s *projectSession) revokeSiteEntrypoint(siteID, entrypointID string) (*projectResponse, error) {
	if !idPattern.MatchString(entrypointID) {
		return invalid("/entrypointId"), nil
	}
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, true)
	if err != nil {
		return nil, err
	}
	if !canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	var confirmed bool
	if len(s.wire.body) != 1 || json.Unmarshal(s.wire.body["confirmed"], &confirmed) != nil || !confirmed {
		return invalid("/confirmed"), nil
	}
	entry, err := scanSiteEntrypoint(s.tx.QueryRow(s.ctx, selectSiteEntrypointCols+`
		WHERE e.site_id = $1 AND e.id = $2 FOR UPDATE OF e`, siteID, entrypointID), false)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if entry.dto.Kind == coreapi.SiteEntrypointKindManagedDefault {
		return problem("ENTRYPOINT_MANAGED_DERIVED"), nil
	}
	if entry.dto.State == coreapi.SiteEntrypointStateRevoked {
		return &projectResponse{status: 200, body: entry.dto}, nil
	}
	if entry.dto.State == coreapi.SiteEntrypointStateReleased {
		return problem("ENTRYPOINT_RELEASED"), nil
	}
	// Collect invalidation targets BEFORE revoking so the target runtime still receives invalidation.
	s.scheduleSiteInvalidation(siteID, "site-entrypoint-revoke")
	if _, err := s.tx.Exec(s.ctx, `
		UPDATE site_entrypoints
		SET state = 'revoked', is_primary = false, revoked_at = clock_timestamp(),
			verification_token = NULL, metadata_version = $2
		WHERE id = $1`, entrypointID, randomSecretToken()); err != nil {
		return nil, err
	}
	updated, err := scanSiteEntrypoint(s.tx.QueryRow(s.ctx, selectSiteEntrypointCols+` WHERE e.id = $1`, entrypointID), false)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: updated.dto}, nil
}

// restoreSiteEntrypoint reverses a same-Site revocation. `managed_default`
// resumes serving immediately with verified=true; `custom_domain`/`external`
// must pass verification again, so the runtime query (state='active' AND
// verified=true) cannot serve them before a fresh token is confirmed. Restore
// never rebinds (host, basePath), never promotes the entry and never rewrites a
// historical Publication.
func (s *projectSession) restoreSiteEntrypoint(siteID, entrypointID string) (*projectResponse, error) {
	if !idPattern.MatchString(entrypointID) {
		return invalid("/entrypointId"), nil
	}
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, true)
	if err != nil {
		return nil, err
	}
	if !canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	// The contract requires the empty `{}` object; any client-supplied field
	// could otherwise be mistaken for a way to skip re-verification.
	if len(s.wire.body) != 0 {
		return invalid(""), nil
	}
	entry, err := scanSiteEntrypoint(s.tx.QueryRow(s.ctx, selectSiteEntrypointCols+`
		WHERE e.site_id = $1 AND e.id = $2 FOR UPDATE OF e`, siteID, entrypointID), true)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if entry.dto.Kind == coreapi.SiteEntrypointKindManagedDefault {
		return problem("ENTRYPOINT_MANAGED_DERIVED"), nil
	}
	if entry.dto.State == coreapi.SiteEntrypointStateActive {
		return &projectResponse{status: 200, body: entry.dto, etag: siteEntrypointETag(entry.dto, entry.version)}, nil
	}
	// A released entrypoint is terminal: it freed (host, basePath) and can only
	// be re-registered as a new row, never restored or re-verified.
	if entry.dto.State == coreapi.SiteEntrypointStateReleased {
		return problem("ENTRYPOINT_RELEASED"), nil
	}
	if entry.dto.Kind == coreapi.SiteEntrypointKindManagedDefault {
		if _, err := s.tx.Exec(s.ctx, `
			UPDATE site_entrypoints
			SET state = 'active', revoked_at = NULL, is_primary = false,
				verified = true, verified_at = COALESCE(verified_at, clock_timestamp()),
				verification_token = NULL, metadata_version = $2
			WHERE id = $1`, entrypointID, randomSecretToken()); err != nil {
			return nil, err
		}
	} else {
		token := "dfv_" + randomSecretToken()
		if _, err := s.tx.Exec(s.ctx, `
			UPDATE site_entrypoints
			SET state = 'active', revoked_at = NULL, is_primary = false,
				verified = false, verified_at = NULL, verification_token = $2,
				metadata_version = $3
			WHERE id = $1`, entrypointID, token, randomSecretToken()); err != nil {
			return nil, err
		}
	}
	updated, err := scanSiteEntrypoint(s.tx.QueryRow(s.ctx, selectSiteEntrypointCols+` WHERE e.id = $1`, entrypointID), true)
	if err != nil {
		return nil, err
	}
	// Collected after the state change so a restored managed_default joins the
	// invalidated runtime set; custom_domain/external stay out until verified.
	s.scheduleSiteInvalidation(siteID, "site-entrypoint-restore")
	return &projectResponse{status: 200, body: updated.dto, etag: siteEntrypointETag(updated.dto, updated.version)}, nil
}

// releaseSiteEntrypoint terminally releases a revoked entrypoint. The row stays
// in place for audit (the 0045 identity trigger still rejects DELETE and
// rebinding), but (host, basePath) is no longer reserved: any Site may register
// the same address again under the normal verification rules. Release clears
// verification, primary status and revoked_at, and cannot promote or resurrect
// an entrypoint. Historical Publications are never rewritten.
func (s *projectSession) releaseSiteEntrypoint(siteID, entrypointID string) (*projectResponse, error) {
	if !idPattern.MatchString(entrypointID) {
		return invalid("/entrypointId"), nil
	}
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, true)
	if err != nil {
		return nil, err
	}
	if !canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	body := s.wire.body
	for k := range body {
		if k != "confirmed" && k != "confirmTarget" {
			return invalid(""), nil
		}
	}
	var confirmed bool
	if raw, ok := body["confirmed"]; !ok || string(raw) == "null" ||
		json.Unmarshal(raw, &confirmed) != nil || !confirmed {
		return invalid("/confirmed"), nil
	}
	var confirmTarget string
	if raw, ok := body["confirmTarget"]; !ok || string(raw) == "null" ||
		json.Unmarshal(raw, &confirmTarget) != nil || confirmTarget == "" || len(confirmTarget) > 512 {
		return invalid("/confirmTarget"), nil
	}
	entry, err := scanSiteEntrypoint(s.tx.QueryRow(s.ctx, selectSiteEntrypointCols+`
		WHERE e.site_id = $1 AND e.id = $2 FOR UPDATE OF e`, siteID, entrypointID), false)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	if entry.dto.Kind == coreapi.SiteEntrypointKindManagedDefault {
		return problem("ENTRYPOINT_MANAGED_DERIVED"), nil
	}
	// Releasing frees the address for other Sites, so a mismatched typed target
	// must never be treated as confirmation.
	if confirmTarget != entry.dto.Host+entry.dto.BasePath {
		return invalid("/confirmTarget"), nil
	}
	if entry.dto.State == coreapi.SiteEntrypointStateReleased {
		return &projectResponse{status: 200, body: entry.dto, etag: siteEntrypointETag(entry.dto, entry.version)}, nil
	}
	if entry.dto.State != coreapi.SiteEntrypointStateRevoked {
		return problem("ENTRYPOINT_NOT_REVOKED"), nil
	}
	// Collect invalidation targets BEFORE releasing, matching revoke: the target
	// runtime must still be reachable through the entrypoint's Site.
	s.scheduleSiteInvalidation(siteID, "site-entrypoint-release")
	if _, err := s.tx.Exec(s.ctx, `
		UPDATE site_entrypoints
		SET state = 'released', released_at = clock_timestamp(), revoked_at = NULL,
			is_primary = false, verified = false, verified_at = NULL,
			verification_token = NULL, metadata_version = $2
		WHERE id = $1`, entrypointID, randomSecretToken()); err != nil {
		return nil, err
	}
	updated, err := scanSiteEntrypoint(s.tx.QueryRow(s.ctx, selectSiteEntrypointCols+` WHERE e.id = $1`, entrypointID), false)
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: updated.dto, etag: siteEntrypointETag(updated.dto, updated.version)}, nil
}

// updateSiteSlug renames the Site and migrates the platform address in place
// (ADR-053 addendum 2026-11-20): sites.slug and the single managed_default
// row's (scheme, host, base_path) change in one transaction. No row is
// revoked, inserted or restored; the row keeps its id, primary flag and
// runtime binding. The old slug and address are released immediately and the
// renderer drops them within its resolution cache TTL via the invalidation
// push. Global preflight rejects an Organization slug duplicate with
// SITE_SLUG_EXISTS and a derived address already held by any other
// non-released row with ENTRYPOINT_CONFLICT. syncDefaultEntrypoint is retired:
// the address always follows the slug, so the field may only be omitted or
// true. A no-change rename keeps the strong ETag and emits no event.
func (s *projectSession) updateSiteSlug(siteID string) (*projectResponse, error) {
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, true)
	if err != nil {
		return nil, err
	}
	if !canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject := s.siteCondition(siteETag(siteRow)); reject != nil {
		return reject, nil
	}

	body := s.wire.body
	for k := range body {
		if k != "slug" && k != "syncDefaultEntrypoint" {
			return invalid(""), nil
		}
	}
	var nextSlug string
	if string(body["slug"]) == "null" || json.Unmarshal(body["slug"], &nextSlug) != nil ||
		!utf8.ValidString(nextSlug) || len(nextSlug) < 1 || len(nextSlug) > maxContentSlug || !contentSlugPattern.MatchString(nextSlug) {
		return invalid("/slug"), nil
	}
	if rawSync, ok := body["syncDefaultEntrypoint"]; ok {
		var syncDefault bool
		if string(rawSync) == "null" || json.Unmarshal(rawSync, &syncDefault) != nil || !syncDefault {
			return invalid("/syncDefaultEntrypoint"), nil
		}
	}

	currentSlug := ""
	if siteRow.site.Slug != nil {
		currentSlug = *siteRow.site.Slug
	}
	if nextSlug == currentSlug {
		return &projectResponse{status: 200, body: siteRow.site, etag: siteETag(siteRow)}, nil
	}

	var slugTaken bool
	if err := s.tx.QueryRow(s.ctx, `
		SELECT EXISTS(SELECT 1 FROM sites WHERE organization_id = $1 AND slug = $2 AND id <> $3)`,
		p.OrganizationId, nextSlug, siteID).Scan(&slugTaken); err != nil {
		return nil, err
	}
	if slugTaken {
		return problem("SITE_SLUG_EXISTS"), nil
	}

	// The platform address is a projection of the bound runtime plus the slug,
	// so the rename migrates the single managed_default row in place.
	var managedID *string
	var managedRuntimeID *string
	if err := s.tx.QueryRow(s.ctx, `
		SELECT id, runtime_id FROM site_entrypoints
		WHERE site_id = $1 AND kind = 'managed_default' AND state <> 'released'
		ORDER BY is_primary DESC, created_at ASC, id COLLATE "C" ASC
		LIMIT 1 FOR UPDATE`, siteID).Scan(&managedID, &managedRuntimeID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	if managedID != nil {
		rt, hasRT, err := s.managedDerivationRuntime(p.OrganizationId, managedRuntimeID)
		if err != nil {
			return nil, err
		}
		if hasRT {
			dScheme, dHost, dBasePath, dErr := deriveManagedEntrypoint(rt, nextSlug)
			if dErr != nil {
				return invalid("/slug"), nil
			}
			var occupied bool
			if err := s.tx.QueryRow(s.ctx, `
				SELECT EXISTS(SELECT 1 FROM site_entrypoints
				WHERE host = $1 AND base_path = $2 AND state <> 'released' AND id <> $3)`,
				dHost, dBasePath, *managedID).Scan(&occupied); err != nil {
				return nil, err
			}
			if occupied {
				return problem("ENTRYPOINT_CONFLICT"), nil
			}
			if _, err := s.tx.Exec(s.ctx, `
				UPDATE site_entrypoints
				SET scheme = $2, host = $3, base_path = $4, metadata_version = $5
				WHERE id = $1`,
				*managedID, dScheme, dHost, dBasePath, randomSecretToken()); err != nil {
				return nil, err
			}
		}
	}

	newSiteVersion := randomSecretToken()
	if _, err := s.tx.Exec(s.ctx, `UPDATE sites SET slug = $2, metadata_version = $3 WHERE id = $1`,
		siteID, nextSlug, newSiteVersion); err != nil {
		if isUniqueViolation(err) {
			return problem("SITE_SLUG_EXISTS"), nil
		}
		return nil, err
	}

	reloaded, err := s.loadSite(siteID, p, false)
	if err != nil {
		return nil, err
	}
	s.scheduleSiteInvalidation(siteID, "site-slug-update")
	return &projectResponse{status: 200, body: reloaded.site, etag: siteETag(reloaded)}, nil
}

// managedDerivationRuntime resolves the runtime a managed_default row derives
// its address from: the bound runtime row first, else the Organization's
// active default managed runtime.
func (s *projectSession) managedDerivationRuntime(orgID string, boundRuntimeID *string) (siteRuntimeRow, bool, error) {
	if boundRuntimeID != nil {
		rt, err := scanSiteRuntime(s.tx.QueryRow(s.ctx, selectSiteRuntimeCols+`
			WHERE r.organization_id = $1 AND r.id = $2 AND r.kind = 'managed_multi_site'`,
			orgID, *boundRuntimeID))
		if err == nil {
			return rt, true, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return siteRuntimeRow{}, false, err
		}
	}
	return loadActiveDefaultManagedRuntime(s.ctx, s.tx, orgID)
}

// setSiteDefaultRuntime binds or rebinds the Site's platform address to a
// managed_multi_site runtime (ADR-053 addendum 2026-11-20). Without a
// managed_default row one is created from the current slug (becoming primary
// when the Site has no other primary); otherwise the existing row's
// runtime_id and derived address are updated in place, keeping the primary
// flag. The derived (host, base_path) is globally unique across non-released
// rows; a conflict returns 409 with no partial change.
func (s *projectSession) setSiteDefaultRuntime(siteID string) (*projectResponse, error) {
	project, reject, err := s.siteProject(siteID)
	if reject != nil || err != nil {
		return reject, err
	}
	p, _, reject, err := s.loadProject(project, true)
	if reject != nil || err != nil {
		return reject, err
	}
	siteRow, err := s.loadSite(siteID, p, true)
	if err != nil {
		return nil, err
	}
	if !canManageSiteEntrypoints(string(p.Authorization.Role), s.principal, siteRow.site.OwnerUserId) {
		return problem("FORBIDDEN"), nil
	}
	if p.Lifecycle == "archived" || siteRow.site.Lifecycle == "archived" {
		return problem("ARCHIVED"), nil
	}
	if reject := s.siteCondition(siteETag(siteRow)); reject != nil {
		return reject, nil
	}

	body := s.wire.body
	if len(body) != 1 {
		return invalid(""), nil
	}
	var runtimeID string
	if string(body["runtimeId"]) == "null" || json.Unmarshal(body["runtimeId"], &runtimeID) != nil ||
		!idPattern.MatchString(runtimeID) {
		return invalid("/runtimeId"), nil
	}

	rt, err := scanSiteRuntime(s.tx.QueryRow(s.ctx, selectSiteRuntimeCols+`
		WHERE r.organization_id = $1 AND r.id = $2 FOR UPDATE OF r`, p.OrganizationId, runtimeID))
	if errors.Is(err, pgx.ErrNoRows) {
		return invalid("/runtimeId"), nil
	}
	if err != nil {
		return nil, err
	}
	if rt.dto.State != coreapi.SiteRuntimeStateActive || rt.dto.Kind != coreapi.ManagedMultiSite {
		return invalid("/runtimeId"), nil
	}

	slug := ""
	if siteRow.site.Slug != nil {
		slug = *siteRow.site.Slug
	}
	dScheme, dHost, dBasePath, dErr := deriveManagedEntrypoint(rt, slug)
	if dErr != nil {
		return invalid("/runtimeId"), nil
	}

	var managedID *string
	if err := s.tx.QueryRow(s.ctx, `
		SELECT id FROM site_entrypoints
		WHERE site_id = $1 AND kind = 'managed_default' AND state <> 'released'
		ORDER BY is_primary DESC, created_at ASC, id COLLATE "C" ASC
		LIMIT 1 FOR UPDATE`, siteID).Scan(&managedID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	if managedID == nil {
		var hasPrimary bool
		if err := s.tx.QueryRow(s.ctx, `
			SELECT EXISTS(SELECT 1 FROM site_entrypoints WHERE site_id = $1 AND state = 'active' AND is_primary = true)`,
			siteID).Scan(&hasPrimary); err != nil {
			return nil, err
		}
		if _, err := s.tx.Exec(s.ctx, `
			INSERT INTO site_entrypoints(
				id, site_id, runtime_id, kind, scheme, host, base_path,
				renderer_url, priority, verified, is_primary, state,
				verified_at, metadata_version
			) VALUES ($1, $2, $3, 'managed_default', $4, $5, $6, NULL, 0, true, $7, 'active', clock_timestamp(), $8)`,
			newEntityID("ept"), siteID, runtimeID, dScheme, dHost, dBasePath, !hasPrimary, randomSecretToken()); err != nil {
			if isUniqueViolation(err) {
				return problem("ENTRYPOINT_CONFLICT"), nil
			}
			return nil, err
		}
	} else {
		var occupied bool
		if err := s.tx.QueryRow(s.ctx, `
			SELECT EXISTS(SELECT 1 FROM site_entrypoints
			WHERE host = $1 AND base_path = $2 AND state <> 'released' AND id <> $3)`,
			dHost, dBasePath, *managedID).Scan(&occupied); err != nil {
			return nil, err
		}
		if occupied {
			return problem("ENTRYPOINT_CONFLICT"), nil
		}
		if _, err := s.tx.Exec(s.ctx, `
			UPDATE site_entrypoints
			SET runtime_id = $2, scheme = $3, host = $4, base_path = $5, metadata_version = $6
			WHERE id = $1`,
			*managedID, runtimeID, dScheme, dHost, dBasePath, randomSecretToken()); err != nil {
			return nil, err
		}
	}

	reloaded, err := s.loadSite(siteID, p, false)
	if err != nil {
		return nil, err
	}
	s.scheduleSiteInvalidation(siteID, "site-default-runtime-set")
	return &projectResponse{status: 200, body: reloaded.site, etag: siteETag(reloaded)}, nil
}
