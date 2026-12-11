package core

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

const rendererTokenHeader = "X-DocFabric-Renderer-Token"

func (a *API) authenticateRendererRequest(r *http.Request) bool {
	if r == nil {
		return false
	}
	expected := strings.TrimSpace(a.renderer.Secret)
	if len(expected) < 16 {
		return false
	}
	values := r.Header.Values(rendererTokenHeader)
	if len(values) != 1 {
		return false
	}
	provided := values[0]
	return len(provided) == len(expected) &&
		subtle.ConstantTimeCompare([]byte(provided), []byte(expected)) == 1
}

func rendererUnauthenticated() *projectResponse {
	resp := problem("UNAUTHENTICATED")
	resp.noWWWAuthenticate = true
	return resp
}

func validateRuntimeResolvePath(raw string) bool {
	if raw == "" || len(raw) > 1024 || !utf8.ValidString(raw) || raw[0] != '/' {
		return false
	}
	if strings.ContainsAny(raw, "%?#\\") {
		return false
	}
	for _, r := range raw {
		if r <= 0x20 || r == 0x7f {
			return false
		}
	}
	for _, seg := range strings.Split(raw, "/") {
		if seg == "." || seg == ".." {
			return false
		}
	}
	return true
}

func matchEntrypointPrefix(basePath, reqPath string) bool {
	if basePath == "" {
		return strings.HasPrefix(reqPath, "/")
	}
	if reqPath == basePath {
		return true
	}
	return strings.HasPrefix(reqPath, basePath+"/")
}

func resolveInnerPath(mountPrefix, reqPath string) string {
	inner := reqPath
	if mountPrefix != "" {
		if reqPath == mountPrefix {
			return "/"
		}
		inner = strings.TrimPrefix(reqPath, mountPrefix)
		if inner == "" {
			return "/"
		}
	}
	if len(inner) > 1 && strings.HasSuffix(inner, "/") {
		inner = inner[:len(inner)-1]
	}
	return inner
}

func resolveRuntimeRedirectLocation(mountPrefix, targetPath string) string {
	if !strings.HasPrefix(targetPath, "/") || mountPrefix == "" {
		return targetPath
	}
	pathPart := targetPath
	suffix := ""
	if idx := strings.IndexAny(targetPath, "?#"); idx >= 0 {
		pathPart = targetPath[:idx]
		suffix = targetPath[idx:]
	}
	if pathPart == "" || pathPart == "/" {
		return mountPrefix + suffix
	}
	return mountPrefix + pathPart + suffix
}

func (a *API) runtimeResolveHTTP(w http.ResponseWriter, r *http.Request) {
	wire := &projectWire{request: r}
	ctx := context.WithValue(r.Context(), projectWireKey{}, wire)
	resp, err := a.resolveRuntimeEntrypoint(ctx, coreapi.ResolveRuntimeEntrypointRequestObject{
		Params: coreapi.ResolveRuntimeEntrypointParams{
			Host: r.URL.Query().Get("host"),
			Path: r.URL.Query().Get("path"),
		},
	})
	if err != nil {
		_ = problem("INTERNAL_ERROR").write(w)
		return
	}
	_ = resp.VisitResolveRuntimeEntrypointResponse(w)
}

func (a *API) resolveRuntimeEntrypoint(ctx context.Context, r coreapi.ResolveRuntimeEntrypointRequestObject) (coreapi.ResolveRuntimeEntrypointResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	wire, _ := ctx.Value(projectWireKey{}).(*projectWire)
	var httpReq *http.Request
	if wire != nil {
		httpReq = wire.request
	}
	if !a.authenticateRendererRequest(httpReq) {
		return rendererUnauthenticated(), nil
	}
	if httpReq != nil {
		q := httpReq.URL.Query()
		for k, vals := range q {
			if (k != "host" && k != "path") || len(vals) != 1 {
				return problem("MALFORMED_REQUEST"), nil
			}
		}
		if len(q["host"]) != 1 || len(q["path"]) != 1 {
			return problem("MALFORMED_REQUEST"), nil
		}
	}

	host, okHost := normalizeEntrypointHost(r.Params.Host)
	if !okHost {
		return invalid("/host"), nil
	}
	reqPath := r.Params.Path
	if !validateRuntimeResolvePath(reqPath) {
		return invalid("/path"), nil
	}

	rows, err := a.db.Query(ctx, `
		SELECT e.id, e.site_id, s.organization_id, e.scheme, e.host, e.base_path,
		       s.serving_state, s.current_publication_id, h.build_id,
		       COALESCE(p.manifest->'site'->'access'->>'mode', s.draft->'access'->>'mode', s.draft->>'accessMode', 'public'),
		       (
		         COALESCE((SELECT enabled FROM organization_ai_settings WHERE organization_id = s.organization_id), false)
		         AND COALESCE((SELECT reader_qa_enabled FROM site_ai_settings WHERE site_id = s.id), false)
		       ) AS reader_qa_enabled,
		       COALESCE(d.robots_disallow_all, false),
		       COALESCE(d.robots_extra_rules, ''),
		       COALESCE(d.llms_txt_enabled, true),
		       COALESCE(d.llms_full_txt_enabled, true),
		       COALESCE(d.llms_full_max_bytes, 2097152),
		       COALESCE(d.markdown_endpoints_enabled, true),
		       COALESCE(d.mcp_enabled, true)
		FROM site_entrypoints e
		JOIN sites s ON s.id = e.site_id
		LEFT JOIN site_activation_heads h ON h.site_id = s.id
		LEFT JOIN publications p ON p.id = s.current_publication_id AND p.site_id = s.id
		LEFT JOIN site_distribution_settings d ON d.site_id = s.id
		WHERE e.host = $1 AND e.state = 'active' AND e.verified = true
		ORDER BY length(e.base_path) DESC, e.is_primary DESC, e.priority DESC, e.id COLLATE "C" ASC`,
		host)
	if err != nil {
		return nil, err
	}

	var matched bool
	var entrypointID, siteID, orgID, scheme, rowHost, basePath, servingState, accessMode string
	var pubID, buildID *string
	var readerQaEnabled bool
	var dist coreapi.RuntimeSiteDistribution

	for rows.Next() {
		if err := rows.Scan(
			&entrypointID, &siteID, &orgID, &scheme, &rowHost, &basePath,
			&servingState, &pubID, &buildID, &accessMode, &readerQaEnabled,
			&dist.RobotsDisallowAll, &dist.RobotsExtraRules,
			&dist.LlmsTxtEnabled, &dist.LlmsFullTxtEnabled,
			&dist.LlmsFullMaxBytes, &dist.MarkdownEndpointsEnabled, &dist.McpEnabled,
		); err != nil {
			rows.Close()
			return nil, err
		}
		if matchEntrypointPrefix(basePath, reqPath) {
			matched = true
			break
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	if !matched {
		return problem("NOT_FOUND"), nil
	}

	if accessMode != "restricted" {
		accessMode = "public"
	}
	activePub := nullable.NewNullNullable[string]()
	activeBuild := nullable.NewNullNullable[string]()
	if servingState == "serving" && pubID != nil && buildID != nil && *pubID != "" && *buildID != "" {
		activePub = nullable.NewNullableWithValue(*pubID)
		activeBuild = nullable.NewNullableWithValue(*buildID)
	}

	redirectDirective := nullable.NewNullNullable[coreapi.RuntimeRedirectDirective]()
	innerPath := resolveInnerPath(basePath, reqPath)
	if innerPath != "/" {
		var targetPath string
		var statusCode int
		err := a.db.QueryRow(ctx, `
			SELECT target_path, status_code
			FROM site_redirects
			WHERE site_id = $1 AND source_path = $2`,
			siteID, innerPath).Scan(&targetPath, &statusCode)
		if err == nil {
			redirectDirective = nullable.NewNullableWithValue(coreapi.RuntimeRedirectDirective{
				StatusCode: coreapi.SiteRedirectStatusCode(statusCode),
				Location:   resolveRuntimeRedirectLocation(basePath, targetPath),
			})
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}

	out := coreapi.RuntimeEntrypointResolution{
		Matched:             coreapi.RuntimeEntrypointResolutionMatchedTrue,
		EntrypointId:        entrypointID,
		SiteId:              siteID,
		OrganizationId:      orgID,
		MountPrefix:         basePath,
		ServingState:        coreapi.ServingState(servingState),
		AccessMode:          coreapi.RuntimeEntrypointResolutionAccessMode(accessMode),
		ActivePublicationId: activePub,
		ActiveBuildId:       activeBuild,
		CanonicalBaseUrl:    entrypointURL(scheme, rowHost, basePath),
		ReaderQaEnabled:     &readerQaEnabled,
		Distribution:        &dist,
		Redirect:            redirectDirective,
	}
	return &projectResponse{status: 200, body: out}, nil
}
