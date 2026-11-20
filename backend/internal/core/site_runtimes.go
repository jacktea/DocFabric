package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const (
	defaultRendererHTTPTimeout = 3 * time.Second
	maxHealthResponseBytes     = 16 << 10
)

var (
	runtimeHostPattern        = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$`)
	entrypointBasePathPattern = regexp.MustCompile(`^(|/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*)$`)
	errSSRFBlocked            = errors.New("outbound target blocked by SSRF policy")
	errRedirectRejected       = errors.New("outbound HTTP redirect rejected")
)

type siteRuntimeRow struct {
	dto         coreapi.SiteRuntime
	isBootstrap bool
	version     string
}

// normalizeRuntimeURL validates and canonicalizes an HTTP(S) runtime URL.
// It rejects whitespace, control characters, userinfo, query strings and
// fragments, lowercases scheme and host, and strips any trailing slash.
func normalizeRuntimeURL(raw string) (string, *url.URL, error) {
	if raw == "" || !utf8.ValidString(raw) || len(raw) > 2048 {
		return "", nil, errors.New("runtime URL length out of range")
	}
	if strings.ContainsAny(raw, "?#") {
		return "", nil, errors.New("runtime URL cannot include query or fragment")
	}
	for _, r := range raw {
		if r <= 0x20 || r == 0x7f {
			return "", nil, errors.New("runtime URL contains whitespace or control character")
		}
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", nil, err
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", nil, errors.New("runtime URL scheme must be http or https")
	}
	if parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", nil, errors.New("runtime URL cannot include userinfo, query or fragment")
	}
	hostname := parsed.Hostname()
	if hostname == "" {
		return "", nil, errors.New("runtime URL host is required")
	}
	if portStr := parsed.Port(); portStr != "" {
		port, err := strconv.Atoi(portStr)
		if err != nil || port < 1 || port > 65535 {
			return "", nil, errors.New("runtime URL port out of range")
		}
	}
	parsed.Scheme = scheme
	parsed.Host = strings.ToLower(parsed.Host)
	normalized := strings.TrimRight(parsed.String(), "/")
	if len(normalized) > 2048 {
		return "", nil, errors.New("normalized runtime URL exceeds 2048 bytes")
	}
	reParsed, err := url.Parse(normalized)
	if err != nil {
		return "", nil, err
	}
	return normalized, reParsed, nil
}

func validatePublicBaseURLForMode(raw, routingMode string) (string, *url.URL, error) {
	normalized, parsed, err := normalizeRuntimeURL(raw)
	if err != nil {
		return "", nil, err
	}
	if !runtimeHostPattern.MatchString(parsed.Host) {
		return "", nil, errors.New("publicBaseUrl host is invalid")
	}
	basePath := strings.TrimRight(parsed.Path, "/")
	if routingMode == "subdomain" && basePath != "" {
		return "", nil, errors.New("publicBaseUrl cannot include a base path in subdomain routing mode")
	}
	if !entrypointBasePathPattern.MatchString(basePath) {
		return "", nil, errors.New("publicBaseUrl path contains unsupported characters")
	}
	return normalized, parsed, nil
}

func isForbiddenMetadataHost(hostname string) bool {
	h := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(hostname), "."))
	return h == "" ||
		h == "metadata" ||
		h == "metadata.google.internal" ||
		strings.HasSuffix(h, ".metadata.google.internal") ||
		h == "169.254.169.254" ||
		h == "fd00:ec2::254"
}

func isLoopbackHostname(hostname string) bool {
	h := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(hostname), "."))
	return h == "localhost" || strings.HasSuffix(h, ".localhost")
}

// validateResolvedIP enforces destination IP restrictions to prevent SSRF to
// link-local/IMDS, multicast, unspecified, and (unless allowed) loopback or
// private address space.
func validateResolvedIP(addr netip.Addr, allowLoopback, allowPrivate bool) error {
	ip := addr.Unmap()
	if !ip.IsValid() || ip.IsUnspecified() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsInterfaceLocalMulticast() {
		return errSSRFBlocked
	}
	// AWS/ECS IPv6 IMDS lives at fd00:ec2::254 even when ULA/private space is allowed.
	if ip == netip.MustParseAddr("fd00:ec2::254") {
		return errSSRFBlocked
	}
	if ip.IsLoopback() {
		if !allowLoopback {
			return errSSRFBlocked
		}
		return nil
	}
	if !allowPrivate {
		if ip.IsPrivate() {
			return errSSRFBlocked
		}
		// Carrier-grade NAT 100.64.0.0/10 is internal/non-public space.
		if ip.Is4() {
			v4 := ip.As4()
			if v4[0] == 100 && v4[1] >= 64 && v4[1] <= 127 {
				return errSSRFBlocked
			}
		}
	}
	return nil
}

// validateRuntimeURLSSRF validates a configured URL at write time (or pre-dial)
// against forbidden hosts and IP literals without failing on unresolved internal
// Kubernetes/Docker service DNS names during offline config writes.
func validateRuntimeURLSSRF(rawURL string, allowLoopback bool) (*url.URL, error) {
	_, parsed, err := normalizeRuntimeURL(rawURL)
	if err != nil {
		return nil, err
	}
	hostname := parsed.Hostname()
	if isForbiddenMetadataHost(hostname) {
		return nil, errSSRFBlocked
	}
	if isLoopbackHostname(hostname) && !allowLoopback {
		return nil, errSSRFBlocked
	}
	if addr, err := netip.ParseAddr(hostname); err == nil {
		if err := validateResolvedIP(addr, allowLoopback, true); err != nil {
			return nil, err
		}
	}
	return parsed, nil
}

// validateChallengeURLTarget performs static host/IP validation on an external
// custom-domain verification URL before dialing.
func validateChallengeURLTarget(rawURL string, allowLoopback bool) (*url.URL, error) {
	parsed, err := validateRuntimeURLSSRF(rawURL, allowLoopback)
	if err != nil {
		return nil, err
	}
	if addr, err := netip.ParseAddr(parsed.Hostname()); err == nil {
		if err := validateResolvedIP(addr, allowLoopback, false); err != nil {
			return nil, err
		}
	}
	return parsed, nil
}

// newSSRFSafeHTTPClient builds an HTTP client that resolves DNS right before
// dialing, validates every resolved IP against the SSRF policy, dials the
// pinned IP directly (mitigating DNS rebinding), and refuses all HTTP redirects.
func newSSRFSafeHTTPClient(allowLoopback, allowPrivate bool, timeout time.Duration) *http.Client {
	if timeout <= 0 {
		timeout = defaultRendererHTTPTimeout
	}
	dialer := &net.Dialer{Timeout: timeout}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, errSSRFBlocked
			}
			if isForbiddenMetadataHost(host) {
				return nil, errSSRFBlocked
			}
			if isLoopbackHostname(host) && !allowLoopback {
				return nil, errSSRFBlocked
			}
			var targets []netip.Addr
			if ip, err := netip.ParseAddr(host); err == nil {
				if err := validateResolvedIP(ip, allowLoopback, allowPrivate); err != nil {
					return nil, err
				}
				targets = []netip.Addr{ip.Unmap()}
			} else {
				resolved, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
				if err != nil {
					return nil, err
				}
				for _, ip := range resolved {
					if err := validateResolvedIP(ip, allowLoopback, allowPrivate); err != nil {
						return nil, errSSRFBlocked
					}
					targets = append(targets, ip.Unmap())
				}
				if len(targets) == 0 {
					return nil, errSSRFBlocked
				}
			}
			var lastErr error
			for _, ip := range targets {
				conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			return nil, lastErr
		},
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return errRedirectRejected
		},
	}
}

func (a *API) rendererClient(allowPrivate bool) *http.Client {
	if a.rendererHTTPClient != nil {
		return a.rendererHTTPClient
	}
	return newSSRFSafeHTTPClient(a.renderer.AllowLoopback, allowPrivate, defaultRendererHTTPTimeout)
}

// SyncBootstrapSiteRuntimes provisions or updates bootstrap SiteRuntimes across
// existing Organizations when DOCFABRIC_RENDERER_PUBLIC_URL is configured.
// Manually created or edited runtimes (is_bootstrap = false) are never altered.
func (a *API) SyncBootstrapSiteRuntimes(ctx context.Context) error {
	if a.db == nil || strings.TrimSpace(a.renderer.PublicURL) == "" {
		return nil
	}
	tx, err := a.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	rows, err := tx.Query(ctx, `SELECT id FROM organizations ORDER BY id COLLATE "C" ASC`)
	if err != nil {
		return err
	}
	var orgIDs []string
	for rows.Next() {
		var orgID string
		if err := rows.Scan(&orgID); err != nil {
			rows.Close()
			return err
		}
		orgIDs = append(orgIDs, orgID)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	for _, orgID := range orgIDs {
		if err := ensureBootstrapRuntimeTx(ctx, tx, orgID, a.renderer); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func ensureBootstrapRuntimeTx(ctx context.Context, tx pgx.Tx, orgID string, cfg RendererConfig) error {
	if strings.TrimSpace(cfg.PublicURL) == "" {
		return nil
	}
	mode := strings.ToLower(strings.TrimSpace(cfg.RoutingMode))
	if mode == "" {
		mode = "path"
	}
	pubNormalized, _, err := validatePublicBaseURLForMode(cfg.PublicURL, mode)
	if err != nil {
		return err
	}
	var internalPtr *string
	if strings.TrimSpace(cfg.InternalURL) != "" {
		internalNormalized, _, err := normalizeRuntimeURL(cfg.InternalURL)
		if err != nil {
			return err
		}
		if _, err := validateRuntimeURLSSRF(internalNormalized, cfg.AllowLoopback); err != nil {
			return err
		}
		internalPtr = &internalNormalized
	}

	var bootstrapID, curPub, curMode string
	var curInternal *string
	err = tx.QueryRow(ctx, `
		SELECT id, public_base_url, routing_mode, internal_url
		FROM site_runtimes
		WHERE organization_id = $1 AND is_bootstrap = true
		ORDER BY created_at ASC, id COLLATE "C" ASC
		LIMIT 1 FOR UPDATE`, orgID).Scan(&bootstrapID, &curPub, &curMode, &curInternal)
	if err == nil {
		sameInternal := (curInternal == nil && internalPtr == nil) ||
			(curInternal != nil && internalPtr != nil && *curInternal == *internalPtr)
		if curPub == pubNormalized && curMode == mode && sameInternal {
			return nil
		}
		_, err = tx.Exec(ctx, `
			UPDATE site_runtimes
			SET public_base_url = $2, routing_mode = $3, internal_url = $4,
				updated_at = clock_timestamp(), metadata_version = $5
			WHERE id = $1`,
			bootstrapID, pubNormalized, mode, internalPtr, randomSecretToken())
		return err
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}

	var count int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM site_runtimes WHERE organization_id = $1`, orgID).Scan(&count); err != nil {
		return err
	}
	if count > 0 {
		// Existing manual configuration already manages runtimes for this Organization.
		return nil
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO site_runtimes(
			id, organization_id, name, kind, public_base_url, routing_mode,
			internal_url, is_default, is_bootstrap, state, metadata_version
		) VALUES ($1, $2, $3, 'managed_multi_site', $4, $5, $6, true, true, 'active', $7)`,
		newEntityID("rt"), orgID, "Default Site Renderer", pubNormalized, mode, internalPtr, randomSecretToken())
	return err
}

func scanSiteRuntime(row pgx.Row) (siteRuntimeRow, error) {
	var r siteRuntimeRow
	var kind, routingMode, state string
	var internalURL *string
	err := row.Scan(
		&r.dto.RuntimeId,
		&r.dto.OrganizationId,
		&r.dto.Name,
		&kind,
		&r.dto.PublicBaseUrl,
		&routingMode,
		&internalURL,
		&r.dto.IsDefault,
		&r.isBootstrap,
		&state,
		&r.dto.SiteCount,
		&r.dto.CreatedAt,
		&r.dto.UpdatedAt,
		&r.version,
	)
	if err != nil {
		return r, err
	}
	r.dto.Kind = coreapi.SiteRuntimeKind(kind)
	r.dto.RoutingMode = coreapi.SiteRuntimeRoutingMode(routingMode)
	r.dto.State = coreapi.SiteRuntimeState(state)
	r.dto.InternalUrl = nullable.NewNullNullable[coreapi.AbsoluteUrl]()
	if internalURL != nil {
		r.dto.InternalUrl = nullable.NewNullableWithValue(*internalURL)
	}
	return r, nil
}

const selectSiteRuntimeCols = `
SELECT r.id, r.organization_id, r.name, r.kind, r.public_base_url, r.routing_mode,
       r.internal_url, r.is_default, r.is_bootstrap, r.state,
       (SELECT count(DISTINCT e.site_id) FROM site_entrypoints e WHERE e.runtime_id = r.id AND e.state = 'active')::int AS site_count,
       r.created_at, r.updated_at, r.metadata_version
FROM site_runtimes r`

func siteRuntimeView(dto coreapi.SiteRuntime, isAdmin bool) coreapi.SiteRuntime {
	if !isAdmin {
		dto.InternalUrl = nullable.NewNullNullable[coreapi.AbsoluteUrl]()
	}
	return dto
}

func siteRuntimeETag(dto coreapi.SiteRuntime, version string) string {
	b, _ := json.Marshal(dto)
	return `"` + digest(version+string(b)) + `"`
}

func (s *projectSession) authorizeOrganizationSiteRuntime(orgID string, requireAdmin bool) (string, *projectResponse, error) {
	role, reject, err := s.organization(orgID)
	if reject != nil || err != nil {
		return "", reject, err
	}
	auth, reject, err := s.authenticate(s.wire.request)
	if reject != nil || err != nil {
		return "", reject, err
	}
	if auth.UserID != s.principal || derefString(auth.OrganizationScope) != derefString(s.auth.OrganizationScope) {
		return "", problem("UNAUTHENTICATED"), nil
	}
	if auth.MustChangePassword {
		return "", problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if requireAdmin && role != "administrator" {
		return "", problem("FORBIDDEN"), nil
	}
	return role, nil, nil
}

func (s *projectSession) listOrganizationSiteRuntimes(orgID string) (*projectResponse, error) {
	role, reject, err := s.authorizeOrganizationSiteRuntime(orgID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	isAdmin := role == "administrator"
	rows, err := s.tx.Query(s.ctx, selectSiteRuntimeCols+`
		WHERE r.organization_id = $1
		ORDER BY r.is_default DESC, r.created_at ASC, r.id COLLATE "C" ASC`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []coreapi.SiteRuntime{}
	for rows.Next() {
		r, err := scanSiteRuntime(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, siteRuntimeView(r.dto, isAdmin))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return &projectResponse{
		status: 200,
		body: coreapi.SiteRuntimeList{
			OrganizationId: orgID,
			Items:          items,
		},
	}, nil
}

func (s *projectSession) getOrganizationSiteRuntime(orgID, runtimeID string) (*projectResponse, error) {
	if !idPattern.MatchString(runtimeID) {
		return invalid("/runtimeId"), nil
	}
	role, reject, err := s.authorizeOrganizationSiteRuntime(orgID, false)
	if reject != nil || err != nil {
		return reject, err
	}
	row, err := scanSiteRuntime(s.tx.QueryRow(s.ctx, selectSiteRuntimeCols+`
		WHERE r.organization_id = $1 AND r.id = $2`, orgID, runtimeID))
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	view := siteRuntimeView(row.dto, role == "administrator")
	return &projectResponse{status: 200, body: view, etag: siteRuntimeETag(view, row.version)}, nil
}

func (s *projectSession) createOrganizationSiteRuntime(orgID string) (*projectResponse, error) {
	role, reject, err := s.authorizeOrganizationSiteRuntime(orgID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	_ = role
	body := s.wire.body
	allowedKeys := []string{"name", "kind", "publicBaseUrl", "routingMode", "internalUrl", "isDefault"}
	for k := range body {
		if !slices.Contains(allowedKeys, k) {
			return invalid(""), nil
		}
	}
	var rawName, rawKind, rawPub string
	if json.Unmarshal(body["name"], &rawName) != nil || string(body["name"]) == "null" {
		return invalid("/name"), nil
	}
	trimmedName := strings.TrimSpace(rawName)
	if trimmedName == "" || utf8.RuneCountInString(rawName) > 200 || strings.ContainsRune(rawName, 0) {
		return invalid("/name"), nil
	}
	if json.Unmarshal(body["kind"], &rawKind) != nil || string(body["kind"]) == "null" ||
		(rawKind != "managed_multi_site" && rawKind != "external_static") {
		return invalid("/kind"), nil
	}
	if json.Unmarshal(body["publicBaseUrl"], &rawPub) != nil || string(body["publicBaseUrl"]) == "null" {
		return invalid("/publicBaseUrl"), nil
	}
	routingMode := "path"
	if rawMode, ok := body["routingMode"]; ok {
		var m string
		if string(rawMode) == "null" || json.Unmarshal(rawMode, &m) != nil || (m != "path" && m != "subdomain") {
			return invalid("/routingMode"), nil
		}
		routingMode = m
	}
	pubNormalized, _, err := validatePublicBaseURLForMode(rawPub, routingMode)
	if err != nil {
		return invalid("/publicBaseUrl"), nil
	}
	var internalPtr *string
	if rawInt, ok := body["internalUrl"]; ok && string(rawInt) != "null" {
		var sInt string
		if json.Unmarshal(rawInt, &sInt) != nil {
			return invalid("/internalUrl"), nil
		}
		if rawKind == "external_static" {
			return invalid("/internalUrl"), nil
		}
		normInt, _, err := normalizeRuntimeURL(sInt)
		if err != nil {
			return invalid("/internalUrl"), nil
		}
		if _, err := validateRuntimeURLSSRF(normInt, s.api.renderer.AllowLoopback); err != nil {
			return invalid("/internalUrl"), nil
		}
		internalPtr = &normInt
	}
	isDefault := false
	if rawDef, ok := body["isDefault"]; ok {
		if string(rawDef) == "null" || json.Unmarshal(rawDef, &isDefault) != nil {
			return invalid("/isDefault"), nil
		}
	}

	key, reject, err := s.idempotencyKey()
	if reject != nil || err != nil {
		return reject, err
	}
	fingerprint := digest(orgID + ":" + canonicalFingerprint(body))
	var savedFP, savedTag string
	var savedBody []byte
	err = s.tx.QueryRow(s.ctx, `
		SELECT fingerprint, response_body, response_etag
		FROM site_runtime_create_requests
		WHERE principal_id = $1 AND organization_id = $2 AND request_key = $3
		  AND completed_at > clock_timestamp() - interval '24 hours'`,
		s.principal, orgID, key).Scan(&savedFP, &savedBody, &savedTag)
	if err == nil {
		if savedFP != fingerprint {
			return problem("IDEMPOTENCY_KEY_REUSED"), nil
		}
		var out coreapi.SiteRuntime
		if err := json.Unmarshal(savedBody, &out); err != nil {
			return nil, err
		}
		return &projectResponse{status: 201, body: out, etag: savedTag}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}

	if isDefault {
		if _, err := s.tx.Exec(s.ctx, `
			UPDATE site_runtimes
			SET is_default = false, updated_at = clock_timestamp(), metadata_version = $2
			WHERE organization_id = $1 AND is_default = true`,
			orgID, randomSecretToken()); err != nil {
			return nil, err
		}
	}
	runtimeID := newEntityID("rt")
	version := randomSecretToken()
	if _, err := s.tx.Exec(s.ctx, `
		INSERT INTO site_runtimes(
			id, organization_id, name, kind, public_base_url, routing_mode,
			internal_url, is_default, is_bootstrap, state, metadata_version
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, 'active', $9)`,
		runtimeID, orgID, trimmedName, rawKind, pubNormalized, routingMode, internalPtr, isDefault, version); err != nil {
		return nil, err
	}
	created, err := scanSiteRuntime(s.tx.QueryRow(s.ctx, selectSiteRuntimeCols+` WHERE r.id = $1`, runtimeID))
	if err != nil {
		return nil, err
	}
	tag := siteRuntimeETag(created.dto, created.version)
	encoded, _ := json.Marshal(created.dto)
	if _, err := s.tx.Exec(s.ctx, `
		INSERT INTO site_runtime_create_requests(
			principal_id, organization_id, request_key, fingerprint, runtime_id, response_body, response_etag
		) VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT (principal_id, organization_id, request_key) DO UPDATE SET
			fingerprint = excluded.fingerprint,
			runtime_id = excluded.runtime_id,
			response_body = excluded.response_body,
			response_etag = excluded.response_etag,
			completed_at = clock_timestamp()`,
		s.principal, orgID, key, fingerprint, runtimeID, encoded, tag); err != nil {
		return nil, err
	}
	return &projectResponse{status: 201, body: created.dto, etag: tag}, nil
}

func (s *projectSession) updateOrganizationSiteRuntime(orgID, runtimeID string) (*projectResponse, error) {
	if !idPattern.MatchString(runtimeID) {
		return invalid("/runtimeId"), nil
	}
	_, reject, err := s.authorizeOrganizationSiteRuntime(orgID, true)
	if reject != nil || err != nil {
		return reject, err
	}
	row, err := scanSiteRuntime(s.tx.QueryRow(s.ctx, selectSiteRuntimeCols+`
		WHERE r.organization_id = $1 AND r.id = $2 FOR UPDATE`, orgID, runtimeID))
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}
	currentETag := siteRuntimeETag(row.dto, row.version)
	if reject := s.siteCondition(currentETag); reject != nil {
		return reject, nil
	}

	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	allowedKeys := []string{"name", "publicBaseUrl", "routingMode", "internalUrl", "isDefault", "state"}
	for k := range body {
		if !slices.Contains(allowedKeys, k) {
			return invalid(""), nil
		}
	}

	nextName := row.dto.Name
	if rawName, ok := body["name"]; ok {
		var nameVal string
		if string(rawName) == "null" || json.Unmarshal(rawName, &nameVal) != nil || strings.ContainsRune(nameVal, 0) {
			return invalid("/name"), nil
		}
		trimmed := strings.TrimSpace(nameVal)
		if trimmed == "" || utf8.RuneCountInString(nameVal) > 200 {
			return invalid("/name"), nil
		}
		nextName = trimmed
	}

	nextMode := string(row.dto.RoutingMode)
	if rawMode, ok := body["routingMode"]; ok {
		var m string
		if string(rawMode) == "null" || json.Unmarshal(rawMode, &m) != nil || (m != "path" && m != "subdomain") {
			return invalid("/routingMode"), nil
		}
		nextMode = m
	}

	nextPub := row.dto.PublicBaseUrl
	if rawPub, ok := body["publicBaseUrl"]; ok {
		var p string
		if string(rawPub) == "null" || json.Unmarshal(rawPub, &p) != nil {
			return invalid("/publicBaseUrl"), nil
		}
		normPub, _, err := validatePublicBaseURLForMode(p, nextMode)
		if err != nil {
			return invalid("/publicBaseUrl"), nil
		}
		nextPub = normPub
	} else if _, _, err := validatePublicBaseURLForMode(nextPub, nextMode); err != nil {
		return invalid("/routingMode"), nil
	}

	var nextInternal *string
	if v, err := row.dto.InternalUrl.Get(); err == nil {
		nextInternal = &v
	}
	if rawInt, ok := body["internalUrl"]; ok {
		if string(rawInt) == "null" {
			nextInternal = nil
		} else {
			var sInt string
			if json.Unmarshal(rawInt, &sInt) != nil {
				return invalid("/internalUrl"), nil
			}
			if row.dto.Kind == "external_static" {
				return invalid("/internalUrl"), nil
			}
			normInt, _, err := normalizeRuntimeURL(sInt)
			if err != nil {
				return invalid("/internalUrl"), nil
			}
			if _, err := validateRuntimeURLSSRF(normInt, s.api.renderer.AllowLoopback); err != nil {
				return invalid("/internalUrl"), nil
			}
			nextInternal = &normInt
		}
	}

	nextState := string(row.dto.State)
	if rawState, ok := body["state"]; ok {
		var st string
		if string(rawState) == "null" || json.Unmarshal(rawState, &st) != nil || (st != "active" && st != "disabled") {
			return invalid("/state"), nil
		}
		nextState = st
	}

	nextDefault := row.dto.IsDefault
	_, isDefaultExplicit := body["isDefault"]
	if rawDef, ok := body["isDefault"]; ok {
		if string(rawDef) == "null" || json.Unmarshal(rawDef, &nextDefault) != nil {
			return invalid("/isDefault"), nil
		}
	}
	if nextState == "disabled" && isDefaultExplicit && nextDefault {
		return invalid("/isDefault"), nil
	}
	if nextState == "disabled" && !isDefaultExplicit && row.dto.IsDefault {
		nextDefault = false
	}

	// No-op update keeps ETag and emits no change event or invalidation.
	var curInternal string
	if v, err := row.dto.InternalUrl.Get(); err == nil {
		curInternal = v
	}
	var nextIntStr string
	if nextInternal != nil {
		nextIntStr = *nextInternal
	}
	if nextName == row.dto.Name &&
		nextPub == row.dto.PublicBaseUrl &&
		nextMode == string(row.dto.RoutingMode) &&
		nextIntStr == curInternal &&
		nextDefault == row.dto.IsDefault &&
		nextState == string(row.dto.State) {
		return &projectResponse{status: 200, body: row.dto, etag: currentETag}, nil
	}

	// Guard against removing the sole active default runtime while active sites still use it.
	if row.dto.IsDefault && row.dto.State == "active" && (!nextDefault || nextState == "disabled") {
		var hasOtherActiveDefault bool
		if err := s.tx.QueryRow(s.ctx, `
			SELECT EXISTS(
				SELECT 1 FROM site_runtimes
				WHERE organization_id = $1 AND id <> $2 AND state = 'active' AND is_default = true
			)`, orgID, runtimeID).Scan(&hasOtherActiveDefault); err != nil {
			return nil, err
		}
		if !hasOtherActiveDefault && row.dto.SiteCount > 0 {
			return problem("DEFAULT_RUNTIME_REQUIRED"), nil
		}
	}

	if _, err := s.tx.Exec(s.ctx, `SELECT set_config('docfabric.target_runtime_id', $1, true)`, runtimeID); err != nil {
		return nil, err
	}
	// public_base_url / routing_mode changes cascade to every managed_default
	// address bound to this runtime (ADR-053 addendum 2026-11-20): recompute
	// in the same transaction and reject the whole update on any conflict so
	// no Site is left partially migrated.
	if nextPub != row.dto.PublicBaseUrl || nextMode != string(row.dto.RoutingMode) {
		reject, cascErr := s.cascadeManagedAddresses(runtimeID, nextPub, nextMode)
		if reject != nil || cascErr != nil {
			return reject, cascErr
		}
	}
	if nextDefault && !row.dto.IsDefault {
		if _, err := s.tx.Exec(s.ctx, `
			UPDATE site_runtimes
			SET is_default = false, updated_at = clock_timestamp(), metadata_version = $2
			WHERE organization_id = $1 AND id <> $3 AND is_default = true`,
			orgID, randomSecretToken(), runtimeID); err != nil {
			return nil, err
		}
	}

	newVersion := randomSecretToken()
	if _, err := s.tx.Exec(s.ctx, `
		UPDATE site_runtimes
		SET name = $2, public_base_url = $3, routing_mode = $4, internal_url = $5,
			is_default = $6, is_bootstrap = false, state = $7,
			updated_at = clock_timestamp(), metadata_version = $8
		WHERE id = $1`,
		runtimeID, nextName, nextPub, nextMode, nextInternal, nextDefault, nextState, newVersion); err != nil {
		return nil, err
	}

	updated, err := scanSiteRuntime(s.tx.QueryRow(s.ctx, selectSiteRuntimeCols+` WHERE r.id = $1`, runtimeID))
	if err != nil {
		return nil, err
	}
	if nextPub != row.dto.PublicBaseUrl || nextIntStr != curInternal || nextMode != string(row.dto.RoutingMode) || nextState != string(row.dto.State) {
		s.scheduleRuntimeInvalidation(runtimeID, "site-runtime-update", curInternal)
	}
	return &projectResponse{status: 200, body: updated.dto, etag: siteRuntimeETag(updated.dto, updated.version)}, nil
}

// cascadeManagedAddresses recomputes every managed_default (host, base_path)
// bound to the runtime from the next publicBaseUrl/routingMode and the Sites'
// current slugs. All targets are validated before any row is written, so a
// conflict rejects the runtime update with no partial migration.
func (s *projectSession) cascadeManagedAddresses(runtimeID, publicBaseURL, routingMode string) (*projectResponse, error) {
	normalized, _, err := validatePublicBaseURLForMode(publicBaseURL, routingMode)
	if err != nil {
		return invalid("/publicBaseUrl"), nil
	}
	rt := siteRuntimeRow{dto: coreapi.SiteRuntime{
		PublicBaseUrl: normalized,
		RoutingMode:   coreapi.SiteRuntimeRoutingMode(routingMode),
	}}
	rows, err := s.tx.Query(s.ctx, `
		SELECT e.id, s.slug
		FROM site_entrypoints e
		JOIN sites s ON s.id = e.site_id
		WHERE e.runtime_id = $1 AND e.kind = 'managed_default' AND e.state <> 'released'
		ORDER BY s.slug COLLATE "C" ASC, e.id COLLATE "C" ASC
		FOR UPDATE OF e`, runtimeID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type managedTarget struct {
		id                     string
		scheme, host, basePath string
	}
	targets := make([]managedTarget, 0, 8)
	for rows.Next() {
		var t managedTarget
		var slug string
		if err := rows.Scan(&t.id, &slug); err != nil {
			return nil, err
		}
		scheme, host, basePath, dErr := deriveManagedEntrypoint(rt, slug)
		if dErr != nil {
			return invalid("/publicBaseUrl"), nil
		}
		t.scheme, t.host, t.basePath = scheme, host, basePath
		targets = append(targets, t)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, t := range targets {
		var occupied bool
		if err := s.tx.QueryRow(s.ctx, `
			SELECT EXISTS(SELECT 1 FROM site_entrypoints
			WHERE host = $1 AND base_path = $2 AND state <> 'released' AND id <> $3)`,
			t.host, t.basePath, t.id).Scan(&occupied); err != nil {
			return nil, err
		}
		if occupied {
			return problem("ENTRYPOINT_CONFLICT"), nil
		}
	}
	for _, t := range targets {
		if _, err := s.tx.Exec(s.ctx, `
			UPDATE site_entrypoints
			SET scheme = $2, host = $3, base_path = $4, metadata_version = $5
			WHERE id = $1`, t.id, t.scheme, t.host, t.basePath, randomSecretToken()); err != nil {
			return nil, err
		}
	}
	return nil, nil
}

func (a *API) checkOrganizationSiteRuntimeHealth(ctx context.Context, r coreapi.CheckOrganizationSiteRuntimeHealthRequestObject) (coreapi.CheckOrganizationSiteRuntimeHealthResponseObject, error) {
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
	if !idPattern.MatchString(r.OrganizationId) {
		return invalid("/organizationId"), nil
	}
	if !idPattern.MatchString(r.RuntimeId) {
		return invalid("/runtimeId"), nil
	}

	// Phase 1: short transaction to verify caller access and read runtime target.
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
	if auth.OrganizationScope != nil && *auth.OrganizationScope != r.OrganizationId {
		_ = tx.Rollback(ctx)
		return problem("NOT_FOUND"), nil
	}
	var orgRole string
	err = tx.QueryRow(ctx, `SELECT role FROM organization_memberships WHERE organization_id = $1 AND user_id = $2`,
		r.OrganizationId, auth.UserID).Scan(&orgRole)
	if errors.Is(err, pgx.ErrNoRows) {
		_ = tx.Rollback(ctx)
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	permitted := orgRole == "administrator"
	if !permitted {
		err = tx.QueryRow(ctx, `
			SELECT EXISTS(
				SELECT 1 FROM projects p
				WHERE p.organization_id = $1 AND core_project_role(p.id, $2) = 'administrator'
			) OR EXISTS(
				SELECT 1 FROM sites s
				JOIN projects p ON p.id = s.project_id
				WHERE p.organization_id = $1
				  AND s.owner_user_id = $2
				  AND core_project_role(p.id, $2) IS NOT NULL
			)`, r.OrganizationId, auth.UserID).Scan(&permitted)
		if err != nil {
			_ = tx.Rollback(ctx)
			return nil, err
		}
	}
	if !permitted {
		_ = tx.Rollback(ctx)
		return problem("FORBIDDEN"), nil
	}

	var kind, state string
	var internalURL *string
	err = tx.QueryRow(ctx, `
		SELECT kind, state, internal_url
		FROM site_runtimes
		WHERE organization_id = $1 AND id = $2`,
		r.OrganizationId, r.RuntimeId).Scan(&kind, &state, &internalURL)
	_ = tx.Rollback(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	out := coreapi.SiteRuntimeHealthResult{
		RuntimeId:      r.RuntimeId,
		OrganizationId: r.OrganizationId,
		CheckedAt:      now,
		LatencyMs:      nullable.NewNullNullable[int](),
		RendererMode:   nullable.NewNullNullable[string](),
		Version:        nullable.NewNullNullable[string](),
		DiagnosticCode: nullable.NewNullNullable[string](),
	}
	if kind == "external_static" {
		out.Status = coreapi.SiteRuntimeHealthStatusExternal
		return &projectResponse{status: 200, body: out}, nil
	}
	if state == "disabled" {
		out.Status = coreapi.SiteRuntimeHealthStatusUnhealthy
		out.DiagnosticCode = nullable.NewNullableWithValue("RUNTIME_DISABLED")
		return &projectResponse{status: 200, body: out}, nil
	}
	if internalURL == nil || strings.TrimSpace(*internalURL) == "" {
		out.Status = coreapi.SiteRuntimeHealthStatusUnhealthy
		out.DiagnosticCode = nullable.NewNullableWithValue("INTERNAL_URL_UNCONFIGURED")
		return &projectResponse{status: 200, body: out}, nil
	}

	// Phase 2: outbound probe completely outside any DB transaction/lock.
	if _, err := validateRuntimeURLSSRF(*internalURL, a.renderer.AllowLoopback); err != nil {
		out.Status = coreapi.SiteRuntimeHealthStatusUnhealthy
		out.DiagnosticCode = nullable.NewNullableWithValue("SSRF_BLOCKED")
		return &projectResponse{status: 200, body: out}, nil
	}
	probeCtx, cancel := context.WithTimeout(ctx, defaultRendererHTTPTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, strings.TrimRight(*internalURL, "/")+"/_healthz", nil)
	if err != nil {
		out.Status = coreapi.SiteRuntimeHealthStatusUnhealthy
		out.DiagnosticCode = nullable.NewNullableWithValue("INVALID_INTERNAL_URL")
		return &projectResponse{status: 200, body: out}, nil
	}
	req.Header.Set("Accept", "application/json")
	started := time.Now()
	resp, err := a.rendererClient(true).Do(req)
	latency := int(time.Since(started).Milliseconds())
	if latency < 0 {
		latency = 0
	}
	if err != nil {
		out.Status = coreapi.SiteRuntimeHealthStatusUnhealthy
		out.DiagnosticCode = nullable.NewNullableWithValue(classifyProbeError(err))
		return &projectResponse{status: 200, body: out}, nil
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		out.Status = coreapi.SiteRuntimeHealthStatusUnhealthy
		out.LatencyMs = nullable.NewNullableWithValue(latency)
		out.DiagnosticCode = nullable.NewNullableWithValue(fmt.Sprintf("HTTP_%d", resp.StatusCode))
		return &projectResponse{status: 200, body: out}, nil
	}
	rawBody, err := io.ReadAll(io.LimitReader(resp.Body, maxHealthResponseBytes))
	if err != nil {
		out.Status = coreapi.SiteRuntimeHealthStatusUnhealthy
		out.LatencyMs = nullable.NewNullableWithValue(latency)
		out.DiagnosticCode = nullable.NewNullableWithValue("READ_FAILED")
		return &projectResponse{status: 200, body: out}, nil
	}
	var healthPayload struct {
		Status  string `json:"status"`
		Mode    string `json:"mode"`
		Version string `json:"version"`
	}
	if json.Unmarshal(rawBody, &healthPayload) != nil || strings.ToLower(strings.TrimSpace(healthPayload.Status)) != "ok" {
		out.Status = coreapi.SiteRuntimeHealthStatusUnhealthy
		out.LatencyMs = nullable.NewNullableWithValue(latency)
		out.DiagnosticCode = nullable.NewNullableWithValue("INVALID_HEALTH_PAYLOAD")
		return &projectResponse{status: 200, body: out}, nil
	}

	out.Status = coreapi.SiteRuntimeHealthStatusHealthy
	out.LatencyMs = nullable.NewNullableWithValue(latency)
	if mode := strings.TrimSpace(healthPayload.Mode); mode != "" && len(mode) <= 64 {
		out.RendererMode = nullable.NewNullableWithValue(mode)
	}
	if ver := strings.TrimSpace(healthPayload.Version); ver != "" && len(ver) <= 64 {
		out.Version = nullable.NewNullableWithValue(ver)
	}
	return &projectResponse{status: 200, body: out}, nil
}

func classifyProbeError(err error) string {
	switch {
	case errors.Is(err, errSSRFBlocked):
		return "SSRF_BLOCKED"
	case errors.Is(err, errRedirectRejected):
		return "REDIRECT_REJECTED"
	case errors.Is(err, context.DeadlineExceeded):
		return "TIMEOUT"
	default:
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() {
			return "TIMEOUT"
		}
		return "UNREACHABLE"
	}
}
