package core

import (
	"context"
	"crypto/subtle"
	"net/http"
	"strings"
	"unicode/utf8"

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
		       ) AS reader_qa_enabled
		FROM site_entrypoints e
		JOIN sites s ON s.id = e.site_id
		LEFT JOIN site_activation_heads h ON h.site_id = s.id
		LEFT JOIN publications p ON p.id = s.current_publication_id AND p.site_id = s.id
		WHERE e.host = $1 AND e.state = 'active' AND e.verified = true
		ORDER BY length(e.base_path) DESC, e.is_primary DESC, e.priority DESC, e.id COLLATE "C" ASC`,
		host)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var entrypointID, siteID, orgID, scheme, rowHost, basePath, servingState, accessMode string
		var pubID, buildID *string
		var readerQaEnabled bool
		if err := rows.Scan(&entrypointID, &siteID, &orgID, &scheme, &rowHost, &basePath, &servingState, &pubID, &buildID, &accessMode, &readerQaEnabled); err != nil {
			return nil, err
		}
		if !matchEntrypointPrefix(basePath, reqPath) {
			continue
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
		}
		return &projectResponse{status: 200, body: out}, nil
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return problem("NOT_FOUND"), nil
}
