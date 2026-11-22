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
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/core"
)

func TestSiteRuntimeAndEntrypointsIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run with DOCFABRIC_CORE_INTEGRATION=1 for disposable PostgreSQL and HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	scalar := func(sql string, args ...any) string {
		t.Helper()
		var s string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&s); e != nil {
			t.Fatal(e)
		}
		return s
	}

	const rendererSecret = "renderer-shared-secret-token-p3-t020"

	// Mock multi-site renderer server handling /_healthz, /_internal/invalidate,
	// and /.well-known/docfabric-verify challenges.
	var (
		mu              sync.Mutex
		invalidations   []map[string]string
		challengeToken  string
		healthShould302 bool
	)
	rendererSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/_healthz":
			mu.Lock()
			doRedirect := healthShould302
			mu.Unlock()
			if doRedirect {
				http.Redirect(w, r, "http://169.254.169.254/_healthz", http.StatusFound)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"status":"ok","mode":"multi-site","version":"0.72.0"}`)
		case r.Method == http.MethodPost && r.URL.Path == "/_internal/invalidate":
			if r.Header.Get("X-DocFabric-Renderer-Token") != rendererSecret {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			var payload map[string]string
			_ = json.NewDecoder(r.Body).Decode(&payload)
			mu.Lock()
			invalidations = append(invalidations, payload)
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/.well-known/docfabric-verify"):
			mu.Lock()
			tok := challengeToken
			mu.Unlock()
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			_, _ = io.WriteString(w, tok)
		default:
			http.NotFound(w, r)
		}
	}))
	defer rendererSrv.Close()

	parsedRendererURL, err := url.Parse(rendererSrv.URL)
	if err != nil {
		t.Fatal(err)
	}
	rendererHost := parsedRendererURL.Host

	exec(`
		INSERT INTO organizations(id, name) VALUES ('rte_org1', 'Runtime Org 1'), ('rte_org2', 'Runtime Org 2');
		INSERT INTO users(id, display_name) VALUES
			('rte_admin', 'Org Admin'),
			('rte_owner', 'Site Owner'),
			('rte_viewer', 'Project Viewer'),
			('rte_foreign', 'Foreign Admin'),
			('rte_org3admin', 'Org3 Admin'),
			('rte_org3viewer', 'Org3 Viewer');
		INSERT INTO organization_memberships(organization_id, user_id, role) VALUES
			('rte_org1', 'rte_admin', 'administrator'),
			('rte_org1', 'rte_owner', 'viewer'),
			('rte_org1', 'rte_viewer', 'viewer'),
			('rte_org2', 'rte_foreign', 'administrator');
		INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES
			('rte_proj1', 'rte_org1', 'Runtime Project 1', 'en-US', 'srp0'),
			('rte_proj2', 'rte_org1', 'Runtime Project 2', 'en-US', 'srp0'),
			('rte_projf', 'rte_org2', 'Foreign Project', 'en-US', 'srp0');
		INSERT INTO project_memberships(project_id, user_id, role) VALUES
			('rte_proj1', 'rte_admin', 'administrator'),
			('rte_proj1', 'rte_owner', 'viewer'),
			('rte_proj1', 'rte_viewer', 'viewer'),
			('rte_proj2', 'rte_admin', 'administrator'),
			('rte_projf', 'rte_foreign', 'administrator');
		INSERT INTO project_versions(id, project_id, key, name, status, metadata_version) VALUES
			('rte_v1', 'rte_proj1', 'v1.0', 'v1.0', 'active', 'srv0'),
			('rte_v2', 'rte_proj2', 'v1.0', 'v1.0', 'active', 'srv0');
		UPDATE projects SET default_product_version_id = 'rte_v1' WHERE id = 'rte_proj1';
		UPDATE projects SET default_product_version_id = 'rte_v2' WHERE id = 'rte_proj2';
	`)

	tokens := map[string]string{}
	for i, user := range []string{"rte_admin", "rte_owner", "rte_viewer", "rte_foreign", "rte_org3admin", "rte_org3viewer"} {
		tok := fmt.Sprintf("rtetok_%d_%s", i+1, strings.Repeat("x", 36))
		tokens[user] = tok
		sum := sha256.Sum256([]byte(tok))
		exec(`INSERT INTO identity_credentials(token_hash, user_id, expires_at) VALUES ($1, $2, clock_timestamp() + interval '1 day')`,
			hex.EncodeToString(sum[:]), user)
	}

	coreAPI := core.New(pool).WithRenderer(core.RendererConfig{
		PublicURL:     rendererSrv.URL,
		InternalURL:   rendererSrv.URL,
		RoutingMode:   "path",
		Secret:        rendererSecret,
		AllowLoopback: true,
	})
	if err := coreAPI.SyncBootstrapSiteRuntimes(ctx); err != nil {
		t.Fatalf("SyncBootstrapSiteRuntimes failed: %v", err)
	}

	// Org 3 is seeded AFTER the bootstrap sync so it starts without any
	// SiteRuntime: its first Site keeps zero managed_default rows until an
	// administrator binds one explicitly (P3-T030 first-binding path).
	exec(`
		INSERT INTO organizations(id, name) VALUES ('rte_org3', 'Runtime Org 3');
		INSERT INTO organization_memberships(organization_id, user_id, role) VALUES
			('rte_org3', 'rte_org3admin', 'administrator'),
			('rte_org3', 'rte_org3viewer', 'viewer');
		INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES
			('rte_proj3', 'rte_org3', 'Runtime Project 3', 'en-US', 'srp0');
		INSERT INTO project_memberships(project_id, user_id, role) VALUES
			('rte_proj3', 'rte_org3admin', 'administrator'),
			('rte_proj3', 'rte_org3viewer', 'viewer');
	`)

	srv := httptest.NewServer(NewRouter(pool, coreAPI))
	defer srv.Close()

	resolveOperationID := func(method, path string) string {
		route := strings.Split(path, "?")[0]
		switch {
		case route == "/internal/runtime/resolve":
			return "resolveRuntimeEntrypoint"
		case strings.HasPrefix(route, "/organizations/") && strings.HasSuffix(route, "/site-runtimes"):
			if method == http.MethodPost {
				return "createOrganizationSiteRuntime"
			}
			return "listOrganizationSiteRuntimes"
		case strings.HasPrefix(route, "/organizations/") && strings.HasSuffix(route, "/health-check"):
			return "checkOrganizationSiteRuntimeHealth"
		case strings.HasPrefix(route, "/organizations/") && strings.Contains(route, "/site-runtimes/"):
			if method == http.MethodPatch {
				return "updateOrganizationSiteRuntime"
			}
			return "getOrganizationSiteRuntime"
		case strings.HasPrefix(route, "/sites/") && strings.HasSuffix(route, "/entrypoints"):
			if method == http.MethodPost {
				return "createSiteEntrypoint"
			}
			return "listSiteEntrypoints"
		case strings.HasPrefix(route, "/sites/") && strings.HasSuffix(route, "/verify"):
			return "verifySiteEntrypoint"
		case strings.HasPrefix(route, "/sites/") && strings.HasSuffix(route, "/set-primary"):
			return "setSitePrimaryEntrypoint"
		case strings.HasPrefix(route, "/sites/") && strings.HasSuffix(route, "/revoke"):
			return "revokeSiteEntrypoint"
		case strings.HasPrefix(route, "/sites/") && strings.HasSuffix(route, "/restore"):
			return "restoreSiteEntrypoint"
		case strings.HasPrefix(route, "/sites/") && strings.HasSuffix(route, "/release"):
			return "releaseSiteEntrypoint"
		case strings.HasPrefix(route, "/sites/") && strings.HasSuffix(route, "/slug"):
			return "updateSiteSlug"
		case strings.HasPrefix(route, "/sites/") && strings.HasSuffix(route, "/default-runtime") && method == http.MethodPut:
			return "setSiteDefaultRuntime"
		case strings.HasSuffix(route, "/sites") && method == http.MethodPost:
			return "createSite"
		case strings.HasSuffix(route, "/sites") && method == http.MethodGet:
			return "listSites"
		case strings.HasSuffix(route, "/deactivate") && method == http.MethodPost:
			return "deactivateSite"
		case strings.HasPrefix(route, "/sites/") && method == http.MethodGet:
			return "getSite"
		default:
			return ""
		}
	}

	request := func(method, path, user string, body any, headers map[string]string) liveProjectResult {
		t.Helper()
		var reader io.Reader
		if body != nil {
			encoded, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			reader = bytes.NewReader(encoded)
		}
		req, err := http.NewRequest(method, srv.URL+"/api/v1"+path, reader)
		if err != nil {
			t.Fatal(err)
		}
		if tokens[user] != "" {
			req.Header.Set("Authorization", "Bearer "+tokens[user])
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var decoded map[string]any
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &decoded); err != nil {
				t.Fatalf("decode %s %s (%d): %v: %s", method, path, resp.StatusCode, err, string(raw))
			}
		}
		op := resolveOperationID(method, path)
		if op != "" && resp.StatusCode < 500 {
			h := map[string]string{
				"content-type":  resp.Header.Get("Content-Type"),
				"cache-control": resp.Header.Get("Cache-Control"),
			}
			if v := resp.Header.Get("ETag"); v != "" {
				h["etag"] = v
			}
			if v := resp.Header.Get("WWW-Authenticate"); v != "" {
				h["www-authenticate"] = v
			}
			capture, _ := json.Marshal(map[string]any{
				"operationId": op,
				"status":      resp.StatusCode,
				"input": map[string]any{
					"headers": h,
					"body":    decoded,
				},
			})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return liveProjectResult{
			status: resp.StatusCode,
			body:   decoded,
			raw:    raw,
			etag:   resp.Header.Get("ETag"),
		}
	}

	want := func(r liveProjectResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want status=%d code=%q, got status=%d body=%s", status, code, r.status, string(r.raw))
		}
	}

	waitForInvalidation := func(siteID, reason string) {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			mu.Lock()
			for _, item := range invalidations {
				if item["siteId"] == siteID && (reason == "" || item["reason"] == reason) {
					mu.Unlock()
					return
				}
			}
			mu.Unlock()
			time.Sleep(15 * time.Millisecond)
		}
		mu.Lock()
		defer mu.Unlock()
		t.Fatalf("timed out waiting for invalidation siteId=%q reason=%q; got=%+v", siteID, reason, invalidations)
	}

	// Renderer-only credential used by every internal runtime resolution call.
	rendererHeaders := map[string]string{"X-DocFabric-Renderer-Token": rendererSecret}

	// 1. Organization SiteRuntime list & get: bootstrap runtime exists; non-admin masks internalUrl.
	want(request(http.MethodGet, "/organizations/rte_org1/site-runtimes", "", nil, nil), 401, "UNAUTHENTICATED")
	want(request(http.MethodGet, "/organizations/rte_org1/site-runtimes", "rte_foreign", nil, nil), 404, "NOT_FOUND")

	adminList := request(http.MethodGet, "/organizations/rte_org1/site-runtimes", "rte_admin", nil, nil)
	want(adminList, 200, "")
	rtItems := adminList.body["items"].([]any)
	if len(rtItems) != 1 {
		t.Fatalf("expected 1 bootstrap runtime, got %d", len(rtItems))
	}
	bootstrapRT := rtItems[0].(map[string]any)
	bootstrapID := bootstrapRT["runtimeId"].(string)
	if bootstrapRT["internalUrl"] != rendererSrv.URL || bootstrapRT["isDefault"] != true {
		t.Fatalf("admin should see bootstrap internalUrl and isDefault=true, got %+v", bootstrapRT)
	}

	viewerList := request(http.MethodGet, "/organizations/rte_org1/site-runtimes", "rte_viewer", nil, nil)
	want(viewerList, 200, "")
	viewerRT := viewerList.body["items"].([]any)[0].(map[string]any)
	if viewerRT["internalUrl"] != nil {
		t.Fatalf("non-admin must have internalUrl masked as null, got %v", viewerRT["internalUrl"])
	}

	adminGetRT := request(http.MethodGet, "/organizations/rte_org1/site-runtimes/"+bootstrapID, "rte_admin", nil, nil)
	want(adminGetRT, 200, "")
	if adminGetRT.etag == "" || adminGetRT.body["internalUrl"] != rendererSrv.URL {
		t.Fatalf("expected strong ETag and internalUrl for admin getOrganizationSiteRuntime")
	}
	viewerGetRT := request(http.MethodGet, "/organizations/rte_org1/site-runtimes/"+bootstrapID, "rte_viewer", nil, nil)
	want(viewerGetRT, 200, "")
	if viewerGetRT.body["internalUrl"] != nil {
		t.Fatalf("expected null internalUrl for viewer getOrganizationSiteRuntime")
	}

	// 2. Create Site: auto-allocates Organization-unique slug and verified primary managed_default entrypoint.
	s1 := request(http.MethodPost, "/projects/rte_proj1/sites", "rte_admin", map[string]any{
		"name":        "AirPLM Help",
		"template":    "help-center",
		"ownerUserId": "rte_owner",
	}, map[string]string{"Idempotency-Key": "sr-create-site-0001"})
	want(s1, 201, "")
	site1ID := s1.body["siteId"].(string)
	if s1.body["slug"] != "airplm-help" || s1.body["servingReady"] != false {
		t.Fatalf("unexpected site1 slug/servingReady: slug=%v servingReady=%v", s1.body["slug"], s1.body["servingReady"])
	}
	pe1, ok := s1.body["primaryEntrypoint"].(map[string]any)
	if !ok || pe1["basePath"] != "/s/airplm-help" || pe1["kind"] != "managed_default" || pe1["verified"] != true {
		t.Fatalf("unexpected site1 primaryEntrypoint: %+v", s1.body["primaryEntrypoint"])
	}

	// Second site in another Project of the same Organization with the same title gets -2 suffix.
	s2 := request(http.MethodPost, "/projects/rte_proj2/sites", "rte_admin", map[string]any{
		"name":        "AirPLM Help",
		"template":    "developer-portal",
		"ownerUserId": "rte_admin",
	}, map[string]string{"Idempotency-Key": "sr-create-site-0002"})
	want(s2, 201, "")
	site2ID := s2.body["siteId"].(string)
	if s2.body["slug"] != "airplm-help-2" {
		t.Fatalf("expected Organization-unique slug airplm-help-2, got %v", s2.body["slug"])
	}

	// 3. SiteRuntime protections, CRUD, SSRF checks and health check.
	// Cannot disable sole active default runtime while sites depend on it.
	adminGetRT = request(http.MethodGet, "/organizations/rte_org1/site-runtimes/"+bootstrapID, "rte_admin", nil, nil)
	want(request(http.MethodPatch, "/organizations/rte_org1/site-runtimes/"+bootstrapID, "rte_admin", map[string]any{
		"state": "disabled",
	}, map[string]string{"If-Match": adminGetRT.etag}), 409, "DEFAULT_RUNTIME_REQUIRED")
	want(request(http.MethodPatch, "/organizations/rte_org1/site-runtimes/"+bootstrapID, "rte_admin", map[string]any{
		"name": "Missing If-Match",
	}, nil), 428, "PRECONDITION_REQUIRED")
	want(request(http.MethodPatch, "/organizations/rte_org1/site-runtimes/"+bootstrapID, "rte_admin", map[string]any{
		"name": "Stale If-Match",
	}, map[string]string{"If-Match": `"staleetag0000000000"`}), 412, "RESOURCE_CONFLICT")

	// Non-admin cannot create or update SiteRuntime.
	want(request(http.MethodPost, "/organizations/rte_org1/site-runtimes", "rte_owner", map[string]any{
		"name":          "Unauthorized Runtime",
		"kind":          "external_static",
		"publicBaseUrl": "https://static.airplm.test",
	}, map[string]string{"Idempotency-Key": "sr-unauth-create-0001"}), 403, "FORBIDDEN")

	// SSRF check blocks link-local IMDS on createOrganizationSiteRuntime.
	want(request(http.MethodPost, "/organizations/rte_org1/site-runtimes", "rte_admin", map[string]any{
		"name":          "IMDS Runtime",
		"kind":          "managed_multi_site",
		"publicBaseUrl": "https://docs.airplm.test",
		"internalUrl":   "http://169.254.169.254/latest",
	}, map[string]string{"Idempotency-Key": "sr-ssrf-create-0001"}), 422, "VALIDATION_FAILED")

	// Create an external_static runtime + idempotency replay + key reuse check.
	extCreateBody := map[string]any{
		"name":          "CDN Static Export",
		"kind":          "external_static",
		"publicBaseUrl": "https://cdn.airplm.test",
		"isDefault":     false,
	}
	extRT := request(http.MethodPost, "/organizations/rte_org1/site-runtimes", "rte_admin", extCreateBody,
		map[string]string{"Idempotency-Key": "sr-create-ext-rt-0001"})
	want(extRT, 201, "")
	extRTID := extRT.body["runtimeId"].(string)
	extReplay := request(http.MethodPost, "/organizations/rte_org1/site-runtimes", "rte_admin", extCreateBody,
		map[string]string{"Idempotency-Key": "sr-create-ext-rt-0001"})
	want(extReplay, 201, "")
	if extReplay.body["runtimeId"] != extRTID || extReplay.etag != extRT.etag {
		t.Fatalf("idempotent replay mismatch for createOrganizationSiteRuntime")
	}
	want(request(http.MethodPost, "/organizations/rte_org1/site-runtimes", "rte_admin", map[string]any{
		"name":          "Changed Payload",
		"kind":          "external_static",
		"publicBaseUrl": "https://cdn.airplm.test",
	}, map[string]string{"Idempotency-Key": "sr-create-ext-rt-0001"}), 409, "IDEMPOTENCY_KEY_REUSED")

	// Update runtime name and verify organization_change_outbox audit record.
	extUpd := request(http.MethodPatch, "/organizations/rte_org1/site-runtimes/"+extRTID, "rte_admin", map[string]any{
		"name": "CDN Static Export Updated",
	}, map[string]string{"If-Match": extRT.etag})
	want(extUpd, 200, "")
	if scalar(`SELECT count(*)::text FROM organization_change_audit WHERE organization_id='rte_org1' AND operation IN ('site-runtime-create','site-runtime-update')`) != "2" {
		t.Fatalf("expected 2 organization_change_audit entries for site-runtime create/update")
	}

	// Health check: allowed for Org Admin and Site Owner, forbidden for ordinary Viewer.
	want(request(http.MethodPost, "/organizations/rte_org1/site-runtimes/"+bootstrapID+"/health-check", "rte_viewer", nil, nil), 403, "FORBIDDEN")
	hcHealthy := request(http.MethodPost, "/organizations/rte_org1/site-runtimes/"+bootstrapID+"/health-check", "rte_owner", nil, nil)
	want(hcHealthy, 200, "")
	if hcHealthy.body["status"] != "healthy" || hcHealthy.body["rendererMode"] != "multi-site" || hcHealthy.body["version"] != "0.72.0" {
		t.Fatalf("unexpected healthy probe result: %+v", hcHealthy.body)
	}
	hcExternal := request(http.MethodPost, "/organizations/rte_org1/site-runtimes/"+extRTID+"/health-check", "rte_admin", nil, nil)
	want(hcExternal, 200, "")
	if hcExternal.body["status"] != "external" {
		t.Fatalf("expected external status for external_static runtime, got %+v", hcExternal.body)
	}
	mu.Lock()
	healthShould302 = true
	mu.Unlock()
	hcRedirect := request(http.MethodPost, "/organizations/rte_org1/site-runtimes/"+bootstrapID+"/health-check", "rte_owner", nil, nil)
	mu.Lock()
	healthShould302 = false
	mu.Unlock()
	want(hcRedirect, 200, "")
	if hcRedirect.body["status"] != "unhealthy" || hcRedirect.body["diagnosticCode"] != "REDIRECT_REJECTED" {
		t.Fatalf("expected REDIRECT_REJECTED on 302 healthz response, got %+v", hcRedirect.body)
	}
	if strings.Contains(string(hcRedirect.raw), rendererSrv.URL) || strings.Contains(string(hcRedirect.raw), "169.254") {
		t.Fatalf("health check leaked internalUrl or redirect target: %s", string(hcRedirect.raw))
	}

	// 4. SiteEntrypoints: create custom_domain, anti-takeover conflict, token masking, HTTP challenge verify, set-primary, revoke.
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints", "rte_viewer", map[string]any{
		"kind": "custom_domain",
		"host": "custom.airplm.test",
	}, map[string]string{"Idempotency-Key": "sr-ept-forbidden-01"}), 403, "FORBIDDEN")

	// Register custom domain pointing at our local challenge server host + /custom-docs prefix.
	customEpt := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints", "rte_owner", map[string]any{
		"kind":     "custom_domain",
		"scheme":   "http",
		"host":     rendererHost,
		"basePath": "/custom-docs",
		"priority": 10,
	}, map[string]string{"Idempotency-Key": "sr-ept-custom-0001"})
	want(customEpt, 201, "")
	customEptID := customEpt.body["entrypointId"].(string)
	verifyTok, ok := customEpt.body["verificationToken"].(string)
	if !ok || !strings.HasPrefix(verifyTok, "dfv_") || customEpt.body["verified"] != false {
		t.Fatalf("expected dfv_ verificationToken on unverified custom_domain, got %+v", customEpt.body)
	}

	// Replay idempotency and test key reuse.
	customReplay := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints", "rte_owner", map[string]any{
		"kind":     "custom_domain",
		"scheme":   "http",
		"host":     rendererHost,
		"basePath": "/custom-docs",
		"priority": 10,
	}, map[string]string{"Idempotency-Key": "sr-ept-custom-0001"})
	want(customReplay, 201, "")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints", "rte_owner", map[string]any{
		"kind":     "custom_domain",
		"scheme":   "http",
		"host":     rendererHost,
		"basePath": "/other-docs",
	}, map[string]string{"Idempotency-Key": "sr-ept-custom-0001"}), 409, "IDEMPOTENCY_KEY_REUSED")

	// Anti-takeover: site2 cannot claim (rendererHost, /custom-docs).
	want(request(http.MethodPost, "/sites/"+site2ID+"/entrypoints", "rte_admin", map[string]any{
		"kind":     "custom_domain",
		"scheme":   "http",
		"host":     rendererHost,
		"basePath": "/custom-docs",
	}, map[string]string{"Idempotency-Key": "sr-ept-hijack-0001"}), 409, "ENTRYPOINT_CONFLICT")

	// Viewer listing entrypoints sees verificationToken masked as null; owner sees token.
	listViewer := request(http.MethodGet, "/sites/"+site1ID+"/entrypoints", "rte_viewer", nil, nil)
	want(listViewer, 200, "")
	for _, rawItem := range listViewer.body["items"].([]any) {
		item := rawItem.(map[string]any)
		if item["verificationToken"] != nil {
			t.Fatalf("viewer must not see verificationToken, got %v", item["verificationToken"])
		}
	}

	// Cannot promote unverified entrypoint to primary.
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+customEptID+"/set-primary", "rte_owner", nil, nil), 409, "ENTRYPOINT_NOT_VERIFIED")

	// Verify via http_challenge: wrong token fails with 422, matching token succeeds with 200.
	mu.Lock()
	challengeToken = "wrong-token"
	mu.Unlock()
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+customEptID+"/verify", "rte_owner", map[string]any{
		"mode": "http_challenge",
	}, nil), 422, "VALIDATION_FAILED")

	mu.Lock()
	challengeToken = verifyTok
	mu.Unlock()
	verifiedEpt := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+customEptID+"/verify", "rte_owner", map[string]any{
		"mode": "http_challenge",
	}, nil)
	want(verifiedEpt, 200, "")
	if verifiedEpt.body["verified"] != true || verifiedEpt.body["verificationToken"] != nil || verifiedEpt.body["verifiedAt"] == nil {
		t.Fatalf("expected verified entrypoint with cleared token, got %+v", verifiedEpt.body)
	}
	waitForInvalidation(site1ID, "site-entrypoint-verify")

	// Promote custom entrypoint to primary atomically.
	promoted := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+customEptID+"/set-primary", "rte_owner", nil, nil)
	want(promoted, 200, "")
	if promoted.body["isPrimary"] != true {
		t.Fatalf("expected isPrimary=true after set-primary")
	}
	waitForInvalidation(site1ID, "site-entrypoint-set-primary")

	// Verify manual_attest and revoke on a secondary custom domain.
	secEpt := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints", "rte_owner", map[string]any{
		"kind":   "custom_domain",
		"scheme": "https",
		"host":   "legacy.airplm.test",
	}, map[string]string{"Idempotency-Key": "sr-ept-legacy-0001"})
	want(secEpt, 201, "")
	secEptID := secEpt.body["entrypointId"].(string)
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+secEptID+"/verify", "rte_owner", map[string]any{
		"mode": "manual_attest",
	}, nil), 200, "")
	revokedEpt := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+secEptID+"/revoke", "rte_owner", map[string]any{
		"confirmed": true,
	}, nil)
	want(revokedEpt, 200, "")
	if revokedEpt.body["state"] != "revoked" || revokedEpt.body["revokedAt"] == nil {
		t.Fatalf("expected revoked state, got %+v", revokedEpt.body)
	}
	// Revoked entrypoint cannot be verified, promoted, or reclaimed by another Site.
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+secEptID+"/verify", "rte_owner", map[string]any{
		"mode": "manual_attest",
	}, nil), 409, "ENTRYPOINT_REVOKED")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+secEptID+"/set-primary", "rte_owner", nil, nil), 409, "ENTRYPOINT_REVOKED")
	want(request(http.MethodPost, "/sites/"+site2ID+"/entrypoints", "rte_admin", map[string]any{
		"kind":   "custom_domain",
		"scheme": "https",
		"host":   "legacy.airplm.test",
	}, map[string]string{"Idempotency-Key": "sr-ept-reclaim-0001"}), 409, "ENTRYPOINT_CONFLICT")

	// P3-T026 restore: same-Site scope, forced re-verification for custom domains,
	// idempotent replay, strong ETag and one audit event per real state change.
	want(request(http.MethodPost, "/sites/"+site2ID+"/entrypoints/"+secEptID+"/restore", "rte_admin", map[string]any{}, nil), 404, "NOT_FOUND")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+secEptID+"/restore", "rte_viewer", map[string]any{}, nil), 403, "FORBIDDEN")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+secEptID+"/restore", "rte_owner", map[string]any{
		"verified": true,
	}, nil), 422, "VALIDATION_FAILED")
	restored := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+secEptID+"/restore", "rte_owner", map[string]any{}, nil)
	want(restored, 200, "")
	if restored.body["state"] != "active" || restored.body["verified"] != false ||
		restored.body["revokedAt"] != nil || restored.body["verifiedAt"] != nil ||
		restored.body["isPrimary"] != false {
		t.Fatalf("expected an unverified restored custom_domain, got %+v", restored.body)
	}
	restoreToken, ok := restored.body["verificationToken"].(string)
	if !ok || !strings.HasPrefix(restoreToken, "dfv_") {
		t.Fatalf("expected a fresh dfv_ verificationToken after restore, got %+v", restored.body)
	}
	if len(restored.etag) < 3 || !strings.HasPrefix(restored.etag, `"`) {
		t.Fatalf("expected a strong ETag on restore, got %q", restored.etag)
	}
	waitForInvalidation(site1ID, "site-entrypoint-restore")
	// A restored but unverified row cannot become primary.
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+secEptID+"/set-primary", "rte_owner", nil, nil), 409, "ENTRYPOINT_NOT_VERIFIED")
	idempotent := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+secEptID+"/restore", "rte_owner", map[string]any{}, nil)
	want(idempotent, 200, "")
	if idempotent.etag != restored.etag || idempotent.body["state"] != "active" {
		t.Fatalf("expected idempotent restore to keep the representation and ETag, got %+v", idempotent.body)
	}
	if scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='rte_proj1' AND operation='site-entrypoint-restore'`) != "1" {
		t.Fatalf("expected exactly one site-entrypoint-restore audit event")
	}
	// The restored custom domain serves only after a fresh verification. This
	// host is not reachable from the test network, so the same manual_attest
	// mode that verified it before applies; the gate entrypoint below proves the
	// HTTP challenge with the rotated token.
	reverified := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+secEptID+"/verify", "rte_owner", map[string]any{
		"mode": "manual_attest",
	}, nil)
	want(reverified, 200, "")
	if reverified.body["verified"] != true {
		t.Fatalf("expected the restored custom_domain to verify again, got %+v", reverified.body)
	}

	// A restored custom_domain stays out of runtime resolution until the fresh
	// token is verified; the DNS/route already points at the renderer host.
	gateEpt := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints", "rte_owner", map[string]any{
		"kind":     "custom_domain",
		"scheme":   "http",
		"host":     rendererHost,
		"basePath": "/restored-gate",
	}, map[string]string{"Idempotency-Key": "sr-ept-gate-0001"})
	want(gateEpt, 201, "")
	gateID := gateEpt.body["entrypointId"].(string)
	gateToken := gateEpt.body["verificationToken"].(string)
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/verify", "rte_owner", map[string]any{
		"mode": "manual_attest",
	}, nil), 200, "")
	resolvedGate := request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/restored-gate/page", "", nil, rendererHeaders)
	want(resolvedGate, 200, "")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/revoke", "rte_owner", map[string]any{
		"confirmed": true,
	}, nil), 200, "")
	want(request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/restored-gate/page", "", nil, rendererHeaders), 404, "NOT_FOUND")
	gateRestored := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/restore", "rte_owner", map[string]any{}, nil)
	want(gateRestored, 200, "")
	gateRestoredToken, ok := gateRestored.body["verificationToken"].(string)
	if !ok || !strings.HasPrefix(gateRestoredToken, "dfv_") || gateRestoredToken == gateToken {
		t.Fatalf("expected a new dfv_ token after restore, got %+v", gateRestored.body)
	}
	want(request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/restored-gate/page", "", nil, rendererHeaders), 404, "NOT_FOUND")
	mu.Lock()
	challengeToken = gateRestoredToken
	mu.Unlock()
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/verify", "rte_owner", map[string]any{
		"mode": "http_challenge",
	}, nil), 200, "")
	// The runtime query only serves state='active' AND verified=true.
	resolvedGate = request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/restored-gate/page", "", nil, rendererHeaders)
	want(resolvedGate, 200, "")
	if resolvedGate.body["entrypointId"] != gateID {
		t.Fatalf("expected the re-verified custom entrypoint to resolve, got %+v", resolvedGate.body)
	}

	// P3-T027 release: only revoked rows can be released, the typed address must
	// match exactly, released is terminal, and the freed address is claimable by
	// another Site under the normal verification rules.
	gateTarget := rendererHost + "/restored-gate"
	want(request(http.MethodPost, "/sites/"+site2ID+"/entrypoints/"+gateID+"/release", "rte_admin", map[string]any{
		"confirmed": true, "confirmTarget": gateTarget,
	}, nil), 404, "NOT_FOUND")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/release", "rte_viewer", map[string]any{
		"confirmed": true, "confirmTarget": gateTarget,
	}, nil), 403, "FORBIDDEN")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/release", "rte_owner", map[string]any{
		"confirmed": true, "confirmTarget": "wrong.example.test/restored-gate",
	}, nil), 422, "VALIDATION_FAILED")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/release", "rte_owner", map[string]any{
		"confirmed": true, "confirmTarget": gateTarget,
	}, nil), 409, "ENTRYPOINT_NOT_REVOKED")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/revoke", "rte_owner", map[string]any{
		"confirmed": true,
	}, nil), 200, "")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/release", "rte_owner", map[string]any{
		"confirmed": true, "confirmTarget": gateTarget + "/",
	}, nil), 422, "VALIDATION_FAILED")
	released := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/release", "rte_owner", map[string]any{
		"confirmed": true, "confirmTarget": gateTarget,
	}, nil)
	want(released, 200, "")
	if released.body["state"] != "released" || released.body["releasedAt"] == nil ||
		released.body["revokedAt"] != nil || released.body["verified"] != false ||
		released.body["verifiedAt"] != nil || released.body["verificationToken"] != nil ||
		released.body["isPrimary"] != false {
		t.Fatalf("expected a terminal released entrypoint, got %+v", released.body)
	}
	if len(released.etag) < 3 || !strings.HasPrefix(released.etag, `"`) {
		t.Fatalf("expected a strong ETag on release, got %q", released.etag)
	}
	waitForInvalidation(site1ID, "site-entrypoint-release")
	replayed := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/release", "rte_owner", map[string]any{
		"confirmed": true, "confirmTarget": gateTarget,
	}, nil)
	want(replayed, 200, "")
	if replayed.etag != released.etag || replayed.body["state"] != "released" {
		t.Fatalf("expected idempotent release to keep the representation and ETag, got %+v", replayed.body)
	}
	if scalar(`SELECT count(*)::text FROM core_change_audit WHERE project_id='rte_proj1' AND operation='site-entrypoint-release'`) != "1" {
		t.Fatalf("expected exactly one site-entrypoint-release audit event")
	}
	if scalar(`SELECT state FROM site_entrypoints WHERE id = $1`, gateID) != "released" {
		t.Fatalf("expected the released row to remain for audit")
	}
	// The terminal state rejects restore, revoke, verify and primary promotion.
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/restore", "rte_owner", map[string]any{}, nil), 409, "ENTRYPOINT_RELEASED")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/revoke", "rte_owner", map[string]any{
		"confirmed": true,
	}, nil), 409, "ENTRYPOINT_RELEASED")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/verify", "rte_owner", map[string]any{
		"mode": "manual_attest",
	}, nil), 409, "ENTRYPOINT_RELEASED")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+gateID+"/set-primary", "rte_owner", nil, nil), 409, "ENTRYPOINT_RELEASED")
	// Another Site can now register the same address; custom domains stay out of
	// runtime resolution until the new row passes verification.
	reclaimed := request(http.MethodPost, "/sites/"+site2ID+"/entrypoints", "rte_admin", map[string]any{
		"kind": "custom_domain", "scheme": "http", "host": rendererHost, "basePath": "/restored-gate",
	}, map[string]string{"Idempotency-Key": "sr-ept-reclaim-released-0001"})
	want(reclaimed, 201, "")
	reclaimedID := reclaimed.body["entrypointId"].(string)
	if reclaimedID == gateID || reclaimed.body["verified"] != false {
		t.Fatalf("expected a new unverified row after releasing the address, got %+v", reclaimed.body)
	}
	want(request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/restored-gate/page", "", nil, rendererHeaders), 404, "NOT_FOUND")
	want(request(http.MethodPost, "/sites/"+site2ID+"/entrypoints/"+reclaimedID+"/verify", "rte_admin", map[string]any{
		"mode": "manual_attest",
	}, nil), 200, "")
	reclaimedResolve := request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/restored-gate/page", "", nil, rendererHeaders)
	want(reclaimedResolve, 200, "")
	if reclaimedResolve.body["siteId"] != site2ID || reclaimedResolve.body["entrypointId"] != reclaimedID {
		t.Fatalf("expected the reclaimed address to resolve to site2, got %+v", reclaimedResolve.body)
	}

	// 5. Seed an active publication head on site1 to test servingReady, updateSiteSlug immutability, and /internal/runtime/resolve.
	exec(`INSERT INTO publications(id, site_id, project_id, snapshot_no, created_by, manifest, effective_theme, summary, metadata_version) VALUES ('rte_pub1', $1, 'rte_proj1', 1, 'rte_admin', '{"schema":"publication","version":1,"site":{"access":{"mode":"public"}}}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'srpm1')`, site1ID)
	exec(`INSERT INTO publication_builds(id, publication_id, site_id, project_id, build_no, state, created_by, metadata_version) VALUES ('rte_bld1', 'rte_pub1', $1, 'rte_proj1', 1, 'queued', 'rte_admin', 'srbm1')`, site1ID)
	exec(`
		UPDATE publication_builds SET state = 'resolving' WHERE id = 'rte_bld1';
		UPDATE publication_builds SET state = 'validating' WHERE id = 'rte_bld1';
		UPDATE publication_builds SET state = 'building' WHERE id = 'rte_bld1';
		INSERT INTO publication_build_artifacts(build_id, object_key, sha256, byte_size, media_type)
		VALUES ('rte_bld1', 'sr-obj-1', repeat('a', 64), 128, 'application/zip');
		UPDATE publication_builds SET state = 'succeeded' WHERE id = 'rte_bld1';
	`)
	exec(`UPDATE sites SET current_publication_id = 'rte_pub1' WHERE id = $1`, site1ID)
	exec(`INSERT INTO site_activation_heads(site_id, build_id, metadata_version) VALUES ($1, 'rte_bld1', 'srah1')`, site1ID)
	pubDigestBefore := scalar(`SELECT encode(sha256(convert_to(manifest::text, 'UTF8')), 'hex') FROM publications WHERE id = 'rte_pub1'`)

	s1Active := request(http.MethodGet, "/sites/"+site1ID, "rte_owner", nil, nil)
	want(s1Active, 200, "")
	if s1Active.body["servingReady"] != true {
		t.Fatalf("expected servingReady=true when serving with active publication and verified primary entrypoint, got %v", s1Active.body["servingReady"])
	}

	// 6. updateSiteSlug (P3-T030): ETag preconditions, Organization uniqueness,
	// in-place platform address migration, publication immutability.
	want(request(http.MethodPatch, "/sites/"+site1ID+"/slug", "rte_owner", map[string]any{
		"slug": "airplm-help-2",
	}, map[string]string{"If-Match": s1Active.etag}), 409, "SITE_SLUG_EXISTS")
	want(request(http.MethodPatch, "/sites/"+site1ID+"/slug", "rte_owner", map[string]any{
		"slug": "airplm-docs",
	}, nil), 428, "PRECONDITION_REQUIRED")
	want(request(http.MethodPatch, "/sites/"+site1ID+"/slug", "rte_owner", map[string]any{
		"slug": "airplm-docs",
	}, map[string]string{"If-Match": `"staleetag0000000000"`}), 412, "RESOURCE_CONFLICT")
	// The retired syncDefaultEntrypoint=false is rejected; a no-change rename
	// keeps the strong ETag.
	want(request(http.MethodPatch, "/sites/"+site1ID+"/slug", "rte_owner", map[string]any{
		"slug": "airplm-docs", "syncDefaultEntrypoint": false,
	}, map[string]string{"If-Match": s1Active.etag}), 422, "VALIDATION_FAILED")

	slugUpd := request(http.MethodPatch, "/sites/"+site1ID+"/slug", "rte_owner", map[string]any{
		"slug":                  "airplm-docs",
		"syncDefaultEntrypoint": true,
	}, map[string]string{"If-Match": s1Active.etag})
	want(slugUpd, 200, "")
	if slugUpd.body["slug"] != "airplm-docs" {
		t.Fatalf("expected updated slug airplm-docs, got %v", slugUpd.body["slug"])
	}
	if slugUpd.etag == "" || slugUpd.etag == s1Active.etag {
		t.Fatalf("expected a fresh strong ETag after the rename, got %q", slugUpd.etag)
	}
	waitForInvalidation(site1ID, "site-slug-update")

	noop := request(http.MethodPatch, "/sites/"+site1ID+"/slug", "rte_owner", map[string]any{
		"slug": "airplm-docs",
	}, map[string]string{"If-Match": slugUpd.etag})
	want(noop, 200, "")
	if noop.etag != slugUpd.etag {
		t.Fatalf("expected a slug no-op to keep the ETag, got %q vs %q", noop.etag, slugUpd.etag)
	}

	// Historical publication manifest must remain byte-for-byte identical after slug update.
	if scalar(`SELECT encode(sha256(convert_to(manifest::text, 'UTF8')), 'hex') FROM publications WHERE id = 'rte_pub1'`) != pubDigestBefore {
		t.Fatalf("updateSiteSlug mutated historical publications row")
	}
	// The rename migrated the platform address IN PLACE: one managed_default
	// row, same id, no revoke/insert, address follows the new slug.
	site1ManagedID := scalar(`SELECT id FROM site_entrypoints WHERE site_id = $1 AND kind = 'managed_default' AND state <> 'released'`, site1ID)
	if scalar(`SELECT count(*)::text FROM site_entrypoints WHERE site_id = $1 AND kind = 'managed_default' AND state <> 'released'`, site1ID) != "1" {
		t.Fatalf("expected exactly one managed_default row after the rename")
	}
	if scalar(`SELECT host || base_path FROM site_entrypoints WHERE id = $1`, site1ManagedID) != rendererHost+"/s/airplm-docs" {
		t.Fatalf("expected the managed_default address to follow the rename in place")
	}
	if scalar(`SELECT state || '/' || verified::text FROM site_entrypoints WHERE id = $1`, site1ManagedID) != "active/true" {
		t.Fatalf("expected the managed_default row to stay active+verified")
	}
	slugDefault, ok := slugUpd.body["defaultEntrypoint"].(map[string]any)
	if !ok || slugDefault["entrypointId"] != site1ManagedID || slugDefault["basePath"] != "/s/airplm-docs" ||
		slugDefault["kind"] != "managed_default" || slugDefault["verified"] != true {
		t.Fatalf("expected defaultEntrypoint to project the derived platform address, got %+v", slugUpd.body["defaultEntrypoint"])
	}

	// Renaming back to a previously used slug must succeed: the in-place
	// migration released the old address instead of parking it on a revoked row.
	slugBack := request(http.MethodPatch, "/sites/"+site1ID+"/slug", "rte_owner", map[string]any{
		"slug": "airplm-help",
	}, map[string]string{"If-Match": slugUpd.etag})
	want(slugBack, 200, "")
	if slugBack.body["slug"] != "airplm-help" {
		t.Fatalf("expected the rename back to airplm-help to succeed, got %v", slugBack.body)
	}
	backDefault, ok := slugBack.body["defaultEntrypoint"].(map[string]any)
	if !ok || backDefault["entrypointId"] != site1ManagedID || backDefault["basePath"] != "/s/airplm-help" {
		t.Fatalf("expected the managed_default row to migrate back in place, got %+v", slugBack.body["defaultEntrypoint"])
	}
	if scalar(`SELECT host || base_path || '/' || state || '/' || verified::text FROM site_entrypoints WHERE id = $1`, site1ManagedID) !=
		rendererHost+"/s/airplm-help/active/true" {
		t.Fatalf("expected the managed_default row to return to the original address in place")
	}
	// Restore the forward slug for the steps below.
	slugForward := request(http.MethodPatch, "/sites/"+site1ID+"/slug", "rte_owner", map[string]any{
		"slug": "airplm-docs",
	}, map[string]string{"If-Match": slugBack.etag})
	want(slugForward, 200, "")

	// 7. Internal Runtime Resolution: token auth isolation, path validation, longest-prefix routing, and deactivation reflection.
	want(request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/airplm-docs", "", nil, nil), 401, "UNAUTHENTICATED")
	// User Bearer token without X-DocFabric-Renderer-Token must still be rejected with 401.
	want(request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/airplm-docs", "rte_admin", nil, nil), 401, "UNAUTHENTICATED")
	rendererHeaders = map[string]string{"X-DocFabric-Renderer-Token": rendererSecret}

	// Reject %-escaped or .. path traversal and unknown query params.
	want(request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/%2e%2e/secret", "", nil, rendererHeaders), 422, "VALIDATION_FAILED")
	want(request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/airplm-docs&extra=1", "", nil, rendererHeaders), 400, "MALFORMED_REQUEST")

	// The old slug address was released by the rename and no longer resolves.
	want(request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/airplm-help/intro", "", nil, rendererHeaders), 404, "NOT_FOUND")

	// P3-T030: the managed_default row is a derived projection — every
	// lifecycle action on it is rejected with ENTRYPOINT_MANAGED_DERIVED while
	// set-primary keeps working.
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+site1ManagedID+"/revoke", "rte_owner", map[string]any{
		"confirmed": true,
	}, nil), 409, "ENTRYPOINT_MANAGED_DERIVED")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+site1ManagedID+"/restore", "rte_owner", map[string]any{}, nil), 409, "ENTRYPOINT_MANAGED_DERIVED")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+site1ManagedID+"/release", "rte_owner", map[string]any{
		"confirmed": true, "confirmTarget": rendererHost + "/s/airplm-docs",
	}, nil), 409, "ENTRYPOINT_MANAGED_DERIVED")
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+site1ManagedID+"/verify", "rte_owner", map[string]any{
		"mode": "manual_attest",
	}, nil), 409, "ENTRYPOINT_MANAGED_DERIVED")
	promotedManaged := request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+site1ManagedID+"/set-primary", "rte_owner", nil, nil)
	want(promotedManaged, 200, "")
	if promotedManaged.body["isPrimary"] != true {
		t.Fatalf("expected set-primary to keep working on the managed_default row")
	}
	waitForInvalidation(site1ID, "site-entrypoint-set-primary")
	// Hand the primary flag back to the verified custom domain entry.
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints/"+customEptID+"/set-primary", "rte_owner", nil, nil), 200, "")

	// createSiteEntrypoint(kind=managed_default) only performs the first-ever
	// binding; an existing row redirects to setSiteDefaultRuntime.
	want(request(http.MethodPost, "/sites/"+site1ID+"/entrypoints", "rte_owner", map[string]any{
		"kind": "managed_default",
	}, map[string]string{"Idempotency-Key": "sr-ept-managed-dup-01"}), 409, "ENTRYPOINT_MANAGED_DERIVED")

	// P3-T030 slug reuse: the old slug was released at rename time, so a
	// same-titled Site reclaims airplm-help immediately without suffixes.
	thirdSite := request(http.MethodPost, "/projects/rte_proj1/sites", "rte_admin", map[string]any{
		"name":        "AirPLM Help",
		"template":    "help-center",
		"ownerUserId": "rte_owner",
	}, map[string]string{"Idempotency-Key": "sr-create-site-0003"})
	want(thirdSite, 201, "")
	if thirdSite.body["slug"] != "airplm-help" {
		t.Fatalf("expected the released slug airplm-help to be immediately reusable, got %v", thirdSite.body["slug"])
	}
	thirdSiteID := thirdSite.body["siteId"].(string)
	resolvedReused := request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/airplm-help/intro", "", nil, rendererHeaders)
	want(resolvedReused, 200, "")
	if resolvedReused.body["siteId"] != thirdSiteID {
		t.Fatalf("expected /s/airplm-help to resolve to the new Site, got %+v", resolvedReused.body)
	}

	// Cross-Organization same-host conflict: Org 2 shares the renderer host, so
	// renaming its Site onto site1's slug must fail on the global address
	// preflight while a different-host duplicate stays legal.
	foreignSite := request(http.MethodPost, "/projects/rte_projf/sites", "rte_foreign", map[string]any{
		"name":        "AirPLM Docs",
		"template":    "help-center",
		"ownerUserId": "rte_foreign",
	}, map[string]string{"Idempotency-Key": "sr-foreign-site-0001"})
	want(foreignSite, 201, "")
	foreignSiteID := foreignSite.body["siteId"].(string)
	foreignGet := request(http.MethodGet, "/sites/"+foreignSiteID, "rte_foreign", nil, nil)
	want(foreignGet, 200, "")
	want(request(http.MethodPatch, "/sites/"+foreignSiteID+"/slug", "rte_foreign", map[string]any{
		"slug": "airplm-docs",
	}, map[string]string{"If-Match": foreignGet.etag}), 409, "ENTRYPOINT_CONFLICT")

	// setSiteDefaultRuntime: first binding creates the managed row. Org 3 has
	// no runtime and its Site is seeded directly via SQL (the API createSite
	// path would auto-provision a bootstrap runtime), so it starts without a
	// platform address.
	exec(`INSERT INTO sites(id,project_id,organization_id,owner_user_id,slug,draft,metadata_version) VALUES
		('rte_org3site','rte_proj3','rte_org3','rte_org3admin','partner-hub','{"name":"Partner Hub","description":"","basePath":"/","canonicalUrl":"","defaultLocale":"en-US","enabledLocales":["en-US"],"missingLocalePolicy":"hide","fallbackLocale":null,"productVersionId":null,"accessMode":"public","themePreset":"partner-portal"}'::jsonb,'s3meta1')`)
	org3SiteID := "rte_org3site"
	org3Get := request(http.MethodGet, "/sites/"+org3SiteID, "rte_org3admin", nil, nil)
	want(org3Get, 200, "")
	if org3Get.body["defaultEntrypoint"] != nil {
		t.Fatalf("expected a null defaultEntrypoint before any runtime exists, got %+v", org3Get.body["defaultEntrypoint"])
	}
	org3RT := request(http.MethodPost, "/organizations/rte_org3/site-runtimes", "rte_org3admin", map[string]any{
		"name":          "Org3 Renderer",
		"kind":          "managed_multi_site",
		"publicBaseUrl": "https://org3.airplm.test",
		"isDefault":     true,
	}, map[string]string{"Idempotency-Key": "sr-org3-runtimes-0001"})
	want(org3RT, 201, "")
	org3RTID := org3RT.body["runtimeId"].(string)
	org3Ext := request(http.MethodPost, "/organizations/rte_org3/site-runtimes", "rte_org3admin", map[string]any{
		"name":          "Org3 CDN",
		"kind":          "external_static",
		"publicBaseUrl": "https://cdn-org3.airplm.test",
	}, map[string]string{"Idempotency-Key": "sr-org3-runtimes-0002"})
	want(org3Ext, 201, "")
	want(request(http.MethodPut, "/sites/"+org3SiteID+"/default-runtime", "rte_org3admin", map[string]any{
		"runtimeId": org3RTID,
	}, nil), 428, "PRECONDITION_REQUIRED")
	want(request(http.MethodPut, "/sites/"+org3SiteID+"/default-runtime", "rte_org3admin", map[string]any{
		"runtimeId": org3RTID,
	}, map[string]string{"If-Match": `"staleetag0000000000"`}), 412, "RESOURCE_CONFLICT")
	// Foreign-Organization runtime and external_static runtime are both unusable.
	want(request(http.MethodPut, "/sites/"+org3SiteID+"/default-runtime", "rte_org3admin", map[string]any{
		"runtimeId": bootstrapID,
	}, map[string]string{"If-Match": org3Get.etag}), 422, "VALIDATION_FAILED")
	want(request(http.MethodPut, "/sites/"+org3SiteID+"/default-runtime", "rte_org3admin", map[string]any{
		"runtimeId": org3Ext.body["runtimeId"].(string),
	}, map[string]string{"If-Match": org3Get.etag}), 422, "VALIDATION_FAILED")
	want(request(http.MethodPut, "/sites/"+org3SiteID+"/default-runtime", "rte_org3viewer", map[string]any{
		"runtimeId": org3RTID,
	}, map[string]string{"If-Match": org3Get.etag}), 403, "FORBIDDEN")
	firstBind := request(http.MethodPut, "/sites/"+org3SiteID+"/default-runtime", "rte_org3admin", map[string]any{
		"runtimeId": org3RTID,
	}, map[string]string{"If-Match": org3Get.etag})
	want(firstBind, 200, "")
	org3ManagedID := scalar(`SELECT id FROM site_entrypoints WHERE site_id = $1 AND kind = 'managed_default' AND state <> 'released'`, org3SiteID)
	if org3ManagedID == "" {
		t.Fatalf("expected the first binding to create a managed_default row")
	}
	if scalar(`SELECT host || base_path FROM site_entrypoints WHERE id = $1`, org3ManagedID) != "org3.airplm.test/s/partner-hub" {
		t.Fatalf("expected the created managed row at org3.airplm.test/s/partner-hub")
	}
	if scalar(`SELECT is_primary::text FROM site_entrypoints WHERE id = $1`, org3ManagedID) != "true" {
		t.Fatalf("expected the first binding to become primary without another primary")
	}
	bindDefault, ok := firstBind.body["defaultEntrypoint"].(map[string]any)
	if !ok || bindDefault["entrypointId"] != org3ManagedID {
		t.Fatalf("expected defaultEntrypoint after the first binding, got %+v", firstBind.body["defaultEntrypoint"])
	}
	resolvedOrg3 := request(http.MethodGet, "/internal/runtime/resolve?host=org3.airplm.test&path=/s/partner-hub/page", "", nil, rendererHeaders)
	want(resolvedOrg3, 200, "")
	if resolvedOrg3.body["siteId"] != org3SiteID {
		t.Fatalf("expected the org3 platform address to resolve, got %+v", resolvedOrg3.body)
	}

	// Rebinding migrates the same row in place and keeps the primary flag.
	org3RT2 := request(http.MethodPost, "/organizations/rte_org3/site-runtimes", "rte_org3admin", map[string]any{
		"name":          "Org3 Alt Renderer",
		"kind":          "managed_multi_site",
		"publicBaseUrl": "https://alt3.airplm.test",
	}, map[string]string{"Idempotency-Key": "sr-org3-runtimes-0003"})
	want(org3RT2, 201, "")
	org3RT2ID := org3RT2.body["runtimeId"].(string)
	org3Cur := request(http.MethodGet, "/sites/"+org3SiteID, "rte_org3admin", nil, nil)
	want(org3Cur, 200, "")
	rebind := request(http.MethodPut, "/sites/"+org3SiteID+"/default-runtime", "rte_org3admin", map[string]any{
		"runtimeId": org3RT2ID,
	}, map[string]string{"If-Match": org3Cur.etag})
	want(rebind, 200, "")
	if scalar(`SELECT id FROM site_entrypoints WHERE site_id = $1 AND kind = 'managed_default' AND state <> 'released'`, org3SiteID) != org3ManagedID {
		t.Fatalf("expected the rebinding to reuse the same managed row id")
	}
	if scalar(`SELECT host || '/' || base_path || '/' || runtime_id FROM site_entrypoints WHERE id = $1`, org3ManagedID) != "alt3.airplm.test//s/partner-hub/"+org3RT2ID {
		t.Fatalf("expected the rebinding to rewrite runtime and address in place")
	}
	if scalar(`SELECT is_primary::text FROM site_entrypoints WHERE id = $1`, org3ManagedID) != "true" {
		t.Fatalf("expected the rebinding to keep the primary flag")
	}
	want(request(http.MethodGet, "/internal/runtime/resolve?host=org3.airplm.test&path=/s/partner-hub/page", "", nil, rendererHeaders), 404, "NOT_FOUND")
	resolvedOrg3Alt := request(http.MethodGet, "/internal/runtime/resolve?host=alt3.airplm.test&path=/s/partner-hub/page", "", nil, rendererHeaders)
	want(resolvedOrg3Alt, 200, "")
	if resolvedOrg3Alt.body["entrypointId"] != org3ManagedID {
		t.Fatalf("expected the rebound platform address to resolve to the same row, got %+v", resolvedOrg3Alt.body)
	}

	// Runtime configuration changes cascade to every managed address bound to
	// the runtime inside one transaction (site1 + thirdSite share rt2).
	rt2 := request(http.MethodPost, "/organizations/rte_org1/site-runtimes", "rte_admin", map[string]any{
		"name":          "Alt Renderer",
		"kind":          "managed_multi_site",
		"publicBaseUrl": "https://alt.airplm.test",
	}, map[string]string{"Idempotency-Key": "sr-rt2-create-0001"})
	want(rt2, 201, "")
	rt2ID := rt2.body["runtimeId"].(string)
	site1Cur := request(http.MethodGet, "/sites/"+site1ID, "rte_owner", nil, nil)
	want(site1Cur, 200, "")
	switch1 := request(http.MethodPut, "/sites/"+site1ID+"/default-runtime", "rte_owner", map[string]any{
		"runtimeId": rt2ID,
	}, map[string]string{"If-Match": site1Cur.etag})
	want(switch1, 200, "")
	if scalar(`SELECT host || base_path FROM site_entrypoints WHERE id = $1`, site1ManagedID) != "alt.airplm.test/s/airplm-docs" {
		t.Fatalf("expected site1's platform address to follow the runtime switch")
	}
	want(request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/airplm-docs", "", nil, rendererHeaders), 404, "NOT_FOUND")
	thirdCur := request(http.MethodGet, "/sites/"+thirdSiteID, "rte_admin", nil, nil)
	want(thirdCur, 200, "")
	switch3 := request(http.MethodPut, "/sites/"+thirdSiteID+"/default-runtime", "rte_admin", map[string]any{
		"runtimeId": rt2ID,
	}, map[string]string{"If-Match": thirdCur.etag})
	want(switch3, 200, "")

	rt2Cur := request(http.MethodGet, "/organizations/rte_org1/site-runtimes/"+rt2ID, "rte_admin", nil, nil)
	want(rt2Cur, 200, "")
	cascade := request(http.MethodPatch, "/organizations/rte_org1/site-runtimes/"+rt2ID, "rte_admin", map[string]any{
		"publicBaseUrl": "https://renamed.airplm.test",
	}, map[string]string{"If-Match": rt2Cur.etag})
	want(cascade, 200, "")
	if scalar(`SELECT host || base_path FROM site_entrypoints WHERE id = $1`, site1ManagedID) != "renamed.airplm.test/s/airplm-docs" {
		t.Fatalf("expected the runtime rename to cascade to site1's address")
	}
	thirdManagedID := scalar(`SELECT id FROM site_entrypoints WHERE site_id = $1 AND kind = 'managed_default' AND state <> 'released'`, thirdSiteID)
	if scalar(`SELECT host || base_path FROM site_entrypoints WHERE id = $1`, thirdManagedID) != "renamed.airplm.test/s/airplm-help" {
		t.Fatalf("expected the runtime rename to cascade to thirdSite's address")
	}
	want(request(http.MethodGet, "/internal/runtime/resolve?host=alt.airplm.test&path=/s/airplm-docs", "", nil, rendererHeaders), 404, "NOT_FOUND")
	resolvedRenamed := request(http.MethodGet, "/internal/runtime/resolve?host=renamed.airplm.test&path=/s/airplm-docs/guides/start", "", nil, rendererHeaders)
	want(resolvedRenamed, 200, "")
	if resolvedRenamed.body["siteId"] != site1ID ||
		resolvedRenamed.body["servingState"] != "serving" ||
		resolvedRenamed.body["activePublicationId"] != "rte_pub1" ||
		resolvedRenamed.body["activeBuildId"] != "rte_bld1" {
		t.Fatalf("unexpected resolve payload after the cascade: %+v", resolvedRenamed.body)
	}

	// A conflicting cascade is rejected atomically: a tenant custom_domain row
	// occupies the would-be derived address, so the runtime update fails with
	// 409 and NO site is partially migrated.
	squatter := request(http.MethodPost, "/sites/"+site2ID+"/entrypoints", "rte_admin", map[string]any{
		"kind":     "custom_domain",
		"scheme":   "https",
		"host":     "docs.airplm.test",
		"basePath": "/s/airplm-help",
	}, map[string]string{"Idempotency-Key": "sr-ept-squatter-0001"})
	want(squatter, 201, "")
	rt2Cur = request(http.MethodGet, "/organizations/rte_org1/site-runtimes/"+rt2ID, "rte_admin", nil, nil)
	want(rt2Cur, 200, "")
	want(request(http.MethodPatch, "/organizations/rte_org1/site-runtimes/"+rt2ID, "rte_admin", map[string]any{
		"publicBaseUrl": "https://docs.airplm.test",
	}, map[string]string{"If-Match": rt2Cur.etag}), 409, "ENTRYPOINT_CONFLICT")
	if scalar(`SELECT host || base_path FROM site_entrypoints WHERE id = $1`, site1ManagedID) != "renamed.airplm.test/s/airplm-docs" {
		t.Fatalf("expected no partial migration when the cascade conflicts")
	}
	if scalar(`SELECT host || base_path FROM site_entrypoints WHERE id = $1`, thirdManagedID) != "renamed.airplm.test/s/airplm-help" {
		t.Fatalf("expected no partial migration for the sibling site either")
	}
	rt2After := request(http.MethodGet, "/organizations/rte_org1/site-runtimes/"+rt2ID, "rte_admin", nil, nil)
	want(rt2After, 200, "")
	if rt2After.body["publicBaseUrl"] != "https://renamed.airplm.test" || rt2After.etag != rt2Cur.etag {
		t.Fatalf("expected the conflicting runtime update to be fully rolled back, got %+v", rt2After.body)
	}

	// The same slug on a DIFFERENT host stays legal: site1 now serves
	// airplm-docs on renamed.airplm.test, so Org 2 may take the slug on the
	// shared bootstrap host (it was only blocked while site1 held that host).
	foreignCur := request(http.MethodGet, "/sites/"+foreignSiteID, "rte_foreign", nil, nil)
	want(foreignCur, 200, "")
	foreignRename := request(http.MethodPatch, "/sites/"+foreignSiteID+"/slug", "rte_foreign", map[string]any{
		"slug": "airplm-docs",
	}, map[string]string{"If-Match": foreignCur.etag})
	want(foreignRename, 200, "")
	if scalar(`SELECT count(*)::text FROM site_entrypoints WHERE base_path = '/s/airplm-docs' AND state <> 'released'`) != "2" {
		t.Fatalf("expected the same slug to coexist on two different hosts")
	}

	// Active new slug path resolves to site1 and active head pointers.
	resolvedManaged := request(http.MethodGet, "/internal/runtime/resolve?host=renamed.airplm.test&path=/s/airplm-docs/guides/start", "", nil, rendererHeaders)
	want(resolvedManaged, 200, "")
	if resolvedManaged.body["siteId"] != site1ID ||
		resolvedManaged.body["organizationId"] != "rte_org1" ||
		resolvedManaged.body["mountPrefix"] != "/s/airplm-docs" ||
		resolvedManaged.body["servingState"] != "serving" ||
		resolvedManaged.body["accessMode"] != "public" {
		t.Fatalf("unexpected resolve payload: %+v", resolvedManaged.body)
	}
	if strings.Contains(string(resolvedManaged.raw), "AirPLM Help") {
		t.Fatalf("resolve leaked draft title metadata: %s", string(resolvedManaged.raw))
	}

	// Custom domain prefix /custom-docs on the same host also resolves to site1 with mountPrefix /custom-docs.
	resolvedCustom := request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/custom-docs/page", "", nil, rendererHeaders)
	want(resolvedCustom, 200, "")
	if resolvedCustom.body["entrypointId"] != customEptID || resolvedCustom.body["mountPrefix"] != "/custom-docs" {
		t.Fatalf("expected custom entrypoint match, got %+v", resolvedCustom.body)
	}

	// Deactivating site1 triggers async invalidation and clears active head pointers in resolve.
	deact := request(http.MethodPost, "/sites/"+site1ID+"/deactivate", "rte_owner", map[string]any{
		"confirmed": true,
		"reason":    "scheduled maintenance",
	}, map[string]string{"Idempotency-Key": "sr-deact-site1-0001"})
	want(deact, 201, "")
	waitForInvalidation(site1ID, "site-deactivate")

	resolvedDeact := request(http.MethodGet, "/internal/runtime/resolve?host=renamed.airplm.test&path=/s/airplm-docs", "", nil, rendererHeaders)
	want(resolvedDeact, 200, "")
	if resolvedDeact.body["servingState"] != "deactivated" || resolvedDeact.body["activePublicationId"] != nil || resolvedDeact.body["activeBuildId"] != nil {
		t.Fatalf("expected deactivated resolve state with null active pointers, got %+v", resolvedDeact.body)
	}

	// 8. Project archive freezes entrypoint and slug mutations while keeping listSiteEntrypoints readable.
	s2Cur := request(http.MethodGet, "/sites/"+site2ID, "rte_admin", nil, nil)
	want(s2Cur, 200, "")
	exec(`UPDATE projects SET lifecycle = 'archived' WHERE id = 'rte_proj2'`)
	want(request(http.MethodPost, "/sites/"+site2ID+"/entrypoints", "rte_admin", map[string]any{
		"kind":   "custom_domain",
		"scheme": "https",
		"host":   "archived.airplm.test",
	}, map[string]string{"Idempotency-Key": "sr-arch-ept-0001"}), 409, "ARCHIVED")
	want(request(http.MethodPatch, "/sites/"+site2ID+"/slug", "rte_admin", map[string]any{
		"slug": "archived-slug",
	}, map[string]string{"If-Match": s2Cur.etag}), 409, "ARCHIVED")
	want(request(http.MethodGet, "/sites/"+site2ID+"/entrypoints", "rte_admin", nil, nil), 200, "")
	// Restore is frozen with the same archive rule.
	s2Entrypoints := request(http.MethodGet, "/sites/"+site2ID+"/entrypoints", "rte_admin", nil, nil)
	want(s2Entrypoints, 200, "")
	s2EntrypointID := s2Entrypoints.body["items"].([]any)[0].(map[string]any)["entrypointId"].(string)
	want(request(http.MethodPost, "/sites/"+site2ID+"/entrypoints/"+s2EntrypointID+"/restore", "rte_admin", map[string]any{}, nil), 409, "ARCHIVED")
	// Release is frozen with the same archive rule; archive wins before the
	// typed address or the revoked-only state is evaluated.
	s2Target := s2Entrypoints.body["items"].([]any)[0].(map[string]any)
	want(request(http.MethodPost, "/sites/"+site2ID+"/entrypoints/"+s2EntrypointID+"/release", "rte_admin", map[string]any{
		"confirmed":     true,
		"confirmTarget": s2Target["host"].(string) + s2Target["basePath"].(string),
	}, nil), 409, "ARCHIVED")
}
