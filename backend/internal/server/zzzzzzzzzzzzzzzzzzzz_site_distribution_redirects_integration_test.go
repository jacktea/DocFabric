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

func TestSiteDistributionAndRedirectsIntegration(t *testing.T) {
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

	const rendererSecret = "renderer-shared-secret-token-p3-t045"

	var (
		mu            sync.Mutex
		invalidations []map[string]string
	)
	rendererSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/_healthz":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"status":"ok","mode":"multi-site","version":"0.96.0"}`)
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
		INSERT INTO organizations(id, name) VALUES ('sdr_org1', 'Dist Org 1'), ('sdr_org2', 'Dist Org 2');
		INSERT INTO users(id, display_name) VALUES
			('sdr_admin', 'Dist Admin'),
			('sdr_owner', 'Site Owner'),
			('sdr_editor', 'Project Editor'),
			('sdr_viewer', 'Project Viewer'),
			('sdr_outsider', 'Org Outsider'),
			('sdr_foreign', 'Foreign Admin');
		INSERT INTO organization_memberships(organization_id, user_id, role) VALUES
			('sdr_org1', 'sdr_admin', 'administrator'),
			('sdr_org1', 'sdr_owner', 'viewer'),
			('sdr_org1', 'sdr_editor', 'editor'),
			('sdr_org1', 'sdr_viewer', 'viewer'),
			('sdr_org1', 'sdr_outsider', 'viewer'),
			('sdr_org2', 'sdr_foreign', 'administrator');
		INSERT INTO projects(id, organization_id, name, default_locale, metadata_version) VALUES
			('sdr_proj1', 'sdr_org1', 'Dist Project 1', 'en-US', 'sdp0'),
			('sdr_proj_arch', 'sdr_org1', 'Dist Archived Project', 'en-US', 'sdp0'),
			('sdr_projf', 'sdr_org2', 'Foreign Project', 'en-US', 'sdp0');
		INSERT INTO project_memberships(project_id, user_id, role) VALUES
			('sdr_proj1', 'sdr_admin', 'administrator'),
			('sdr_proj1', 'sdr_owner', 'viewer'),
			('sdr_proj1', 'sdr_editor', 'editor'),
			('sdr_proj1', 'sdr_viewer', 'viewer'),
			('sdr_proj_arch', 'sdr_admin', 'administrator'),
			('sdr_projf', 'sdr_foreign', 'administrator');
	`)

	tokens := map[string]string{}
	for i, user := range []string{"sdr_admin", "sdr_owner", "sdr_editor", "sdr_viewer", "sdr_outsider", "sdr_foreign"} {
		tok := fmt.Sprintf("sdrtok_%d_%s", i+1, strings.Repeat("y", 36))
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

	srv := httptest.NewServer(NewRouter(pool, coreAPI))
	defer srv.Close()

	resolveOperationID := func(method, path string) string {
		route := strings.Split(path, "?")[0]
		switch {
		case route == "/internal/runtime/resolve":
			return "resolveRuntimeEntrypoint"
		case strings.HasPrefix(route, "/sites/") && strings.HasSuffix(route, "/distribution-settings"):
			if method == http.MethodPut {
				return "replaceSiteDistributionSettings"
			}
			return "getSiteDistributionSettings"
		case strings.HasPrefix(route, "/sites/") && strings.HasSuffix(route, "/redirects"):
			if method == http.MethodPost {
				return "createSiteRedirect"
			}
			return "listSiteRedirects"
		case strings.HasPrefix(route, "/sites/") && strings.Contains(route, "/redirects/"):
			if method == http.MethodPatch {
				return "updateSiteRedirect"
			}
			if method == http.MethodDelete {
				return "deleteSiteRedirect"
			}
		}
		return ""
	}

	type reqResult struct {
		status int
		body   map[string]any
		raw    []byte
		etag   string
	}

	request := func(method, path, user string, body any, headers map[string]string) reqResult {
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
		if op := resolveOperationID(method, path); op != "" && resp.StatusCode < 500 {
			h := map[string]string{
				"cache-control": resp.Header.Get("Cache-Control"),
			}
			if v := resp.Header.Get("Content-Type"); v != "" {
				h["content-type"] = v
			}
			if v := resp.Header.Get("ETag"); v != "" {
				h["etag"] = v
			}
			if v := resp.Header.Get("WWW-Authenticate"); v != "" {
				h["www-authenticate"] = v
			}
			var captureBody any = nil
			if len(raw) > 0 {
				captureBody = decoded
			}
			capture, _ := json.Marshal(map[string]any{
				"operationId": op,
				"status":      resp.StatusCode,
				"input": map[string]any{
					"headers": h,
					"body":    captureBody,
				},
			})
			t.Logf("LIVE_CONTRACT %s", capture)
		}
		return reqResult{
			status: resp.StatusCode,
			body:   decoded,
			raw:    raw,
			etag:   resp.Header.Get("ETag"),
		}
	}

	want := func(r reqResult, status int, code string) {
		t.Helper()
		if r.status != status || (code != "" && r.body["code"] != code) {
			t.Fatalf("want status=%d code=%q, got status=%d body=%s", status, code, r.status, string(r.raw))
		}
	}

	clearInvalidations := func() {
		mu.Lock()
		invalidations = nil
		mu.Unlock()
	}

	waitForInvalidation := func(siteID, reason string) {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			mu.Lock()
			for _, item := range invalidations {
				if item["siteId"] == siteID && item["reason"] == reason {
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

	rendererHeaders := map[string]string{"X-DocFabric-Renderer-Token": rendererSecret}

	// Create primary Site (owned by sdr_owner), cap-test Site (for 500-rule limit), and archived Site.
	s1 := request(http.MethodPost, "/projects/sdr_proj1/sites", "sdr_admin", map[string]any{
		"name":        "Dist Portal",
		"template":    "help-center",
		"ownerUserId": "sdr_owner",
	}, map[string]string{"Idempotency-Key": "sdr-create-site-0001"})
	want(s1, 201, "")
	site1ID := s1.body["siteId"].(string)
	site1Slug := s1.body["slug"].(string)

	sCap := request(http.MethodPost, "/projects/sdr_proj1/sites", "sdr_admin", map[string]any{
		"name":        "Dist Cap Site",
		"template":    "blank",
		"ownerUserId": "sdr_admin",
	}, map[string]string{"Idempotency-Key": "sdr-create-site-0002"})
	want(sCap, 201, "")
	siteCapID := sCap.body["siteId"].(string)

	sArch := request(http.MethodPost, "/projects/sdr_proj_arch/sites", "sdr_admin", map[string]any{
		"name":        "Dist Archived Site",
		"template":    "blank",
		"ownerUserId": "sdr_admin",
	}, map[string]string{"Idempotency-Key": "sdr-create-site-0003"})
	want(sArch, 201, "")
	siteArchID := sArch.body["siteId"].(string)

	// Archive sdr_proj_arch after creating its Site.
	projArch := request(http.MethodGet, "/projects/sdr_proj_arch", "sdr_admin", nil, nil)
	want(projArch, 200, "")
	want(request(http.MethodPost, "/projects/sdr_proj_arch/archive", "sdr_admin", nil, map[string]string{
		"If-Match":        projArch.etag,
		"Idempotency-Key": "sdr-archive-proj-0001",
	}), 200, "")

	// 1. SiteDistributionSettings: default readback (missing row), permission boundaries, masking, validation, upsert, concurrency 412, invalidation.
	want(request(http.MethodGet, "/sites/"+site1ID+"/distribution-settings", "", nil, nil), 401, "UNAUTHENTICATED")
	want(request(http.MethodGet, "/sites/"+site1ID+"/distribution-settings", "sdr_outsider", nil, nil), 404, "NOT_FOUND")
	want(request(http.MethodGet, "/sites/"+site1ID+"/distribution-settings", "sdr_foreign", nil, nil), 404, "NOT_FOUND")

	distGet1 := request(http.MethodGet, "/sites/"+site1ID+"/distribution-settings", "sdr_viewer", nil, nil)
	want(distGet1, 200, "")
	if distGet1.etag == "" {
		t.Fatalf("expected strong ETag on default distribution settings")
	}
	if distGet1.body["robotsDisallowAll"] != false ||
		distGet1.body["robotsExtraRules"] != "" ||
		distGet1.body["llmsTxtEnabled"] != true ||
		distGet1.body["llmsFullTxtEnabled"] != true ||
		int(distGet1.body["llmsFullMaxBytes"].(float64)) != 2097152 ||
		distGet1.body["markdownEndpointsEnabled"] != true ||
		distGet1.body["mcpEnabled"] != true ||
		distGet1.body["updatedAt"] != nil {
		t.Fatalf("unexpected default distribution settings: %s", distGet1.raw)
	}

	// Deterministic ETag across default reads.
	distGet2 := request(http.MethodGet, "/sites/"+site1ID+"/distribution-settings", "sdr_owner", nil, nil)
	want(distGet2, 200, "")
	if distGet2.etag != distGet1.etag {
		t.Fatalf("expected deterministic ETag before first upsert: %q vs %q", distGet2.etag, distGet1.etag)
	}

	// Check resolveRuntimeEntrypoint before any site_distribution_settings row exists.
	resolveDefault := request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/"+site1Slug+"/docs/intro", "", nil, rendererHeaders)
	want(resolveDefault, 200, "")
	distObj, ok := resolveDefault.body["distribution"].(map[string]any)
	if !ok || distObj["robotsDisallowAll"] != false || int(distObj["llmsFullMaxBytes"].(float64)) != 2097152 || distObj["mcpEnabled"] != true || resolveDefault.body["redirect"] != nil {
		t.Fatalf("unexpected default resolve distribution/redirect: %s", resolveDefault.raw)
	}

	validDistPayload := map[string]any{
		"robotsDisallowAll":        false,
		"robotsExtraRules":         "# Allow docs bot\r\nUser-agent: GPTBot\r\nAllow: /docs/\r\nCrawl-delay: 2",
		"llmsTxtEnabled":           true,
		"llmsFullTxtEnabled":       true,
		"llmsFullMaxBytes":         1048576,
		"markdownEndpointsEnabled": false,
		"mcpEnabled":               false,
	}

	// Non-owner editor/viewer forbidden; outsider/foreign masked 404; archived 409.
	want(request(http.MethodPut, "/sites/"+site1ID+"/distribution-settings", "sdr_editor", validDistPayload, map[string]string{"If-Match": distGet1.etag}), 403, "FORBIDDEN")
	want(request(http.MethodPut, "/sites/"+site1ID+"/distribution-settings", "sdr_viewer", validDistPayload, map[string]string{"If-Match": distGet1.etag}), 403, "FORBIDDEN")
	want(request(http.MethodPut, "/sites/"+site1ID+"/distribution-settings", "sdr_foreign", validDistPayload, map[string]string{"If-Match": distGet1.etag}), 404, "NOT_FOUND")
	archDistGet := request(http.MethodGet, "/sites/"+siteArchID+"/distribution-settings", "sdr_admin", nil, nil)
	want(archDistGet, 200, "")
	want(request(http.MethodPut, "/sites/"+siteArchID+"/distribution-settings", "sdr_admin", validDistPayload, map[string]string{"If-Match": archDistGet.etag}), 409, "ARCHIVED")

	// Precondition checks: missing 428, stale 412.
	want(request(http.MethodPut, "/sites/"+site1ID+"/distribution-settings", "sdr_owner", validDistPayload, nil), 428, "PRECONDITION_REQUIRED")
	want(request(http.MethodPut, "/sites/"+site1ID+"/distribution-settings", "sdr_owner", validDistPayload, map[string]string{"If-Match": `"stale-etag-000"`}), 412, "RESOURCE_CONFLICT")

	// Validation: Sitemap: forbidden in robotsExtraRules, bounds on llmsFullMaxBytes.
	badRobots := map[string]any{
		"robotsDisallowAll":        false,
		"robotsExtraRules":         "User-agent: *\nSitemap: https://evil.test/sitemap.xml",
		"llmsTxtEnabled":           true,
		"llmsFullTxtEnabled":       true,
		"llmsFullMaxBytes":         2097152,
		"markdownEndpointsEnabled": true,
		"mcpEnabled":               true,
	}
	rBadRobots := request(http.MethodPut, "/sites/"+site1ID+"/distribution-settings", "sdr_owner", badRobots, map[string]string{"If-Match": distGet1.etag})
	want(rBadRobots, 422, "VALIDATION_FAILED")
	if errs, _ := rBadRobots.body["errors"].([]any); len(errs) == 0 || errs[0].(map[string]any)["pointer"] != "/robotsExtraRules" {
		t.Fatalf("expected /robotsExtraRules pointer, got %s", rBadRobots.raw)
	}

	badBytes := map[string]any{
		"robotsDisallowAll":        false,
		"robotsExtraRules":         "",
		"llmsTxtEnabled":           true,
		"llmsFullTxtEnabled":       true,
		"llmsFullMaxBytes":         65535,
		"markdownEndpointsEnabled": true,
		"mcpEnabled":               true,
	}
	want(request(http.MethodPut, "/sites/"+site1ID+"/distribution-settings", "sdr_owner", badBytes, map[string]string{"If-Match": distGet1.etag}), 422, "VALIDATION_FAILED")

	// First PUT upsert succeeds, rotates ETag, records outbox audit, triggers invalidation.
	clearInvalidations()
	distPut1 := request(http.MethodPut, "/sites/"+site1ID+"/distribution-settings", "sdr_owner", validDistPayload, map[string]string{"If-Match": distGet1.etag})
	want(distPut1, 200, "")
	if distPut1.etag == "" || distPut1.etag == distGet1.etag || distPut1.body["updatedAt"] == nil {
		t.Fatalf("expected new ETag and non-null updatedAt after first upsert, got etag=%q body=%s", distPut1.etag, distPut1.raw)
	}
	if distPut1.body["robotsExtraRules"] != "# Allow docs bot\nUser-agent: GPTBot\nAllow: /docs/\nCrawl-delay: 2" || distPut1.body["mcpEnabled"] != false {
		t.Fatalf("expected CRLF normalized robotsExtraRules and mcpEnabled=false, got %s", distPut1.raw)
	}
	resolveAfterPut := request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/"+site1Slug+"/docs/intro", "", nil, rendererHeaders)
	want(resolveAfterPut, 200, "")
	if distAfter, _ := resolveAfterPut.body["distribution"].(map[string]any); distAfter["mcpEnabled"] != false {
		t.Fatalf("expected resolve distribution mcpEnabled=false, got %s", resolveAfterPut.raw)
	}
	waitForInvalidation(site1ID, "distribution_updated")
	if scalar(`SELECT count(*)::text FROM outbox_events WHERE project_id='sdr_proj1' AND event_type='site.distribution.v1' AND aggregate_id=$1 AND processed_at IS NOT NULL`, site1ID) != "1" {
		t.Fatalf("expected site.distribution.v1 audit row")
	}
	if scalar(`SELECT count(*)::text FROM outbox_events WHERE project_id='sdr_proj1' AND event_type='core.change.v1' AND aggregate_id=$1 AND payload->>'operation' <> 'site-create'`, site1ID) != "0" {
		t.Fatalf("site distribution must not emit core.change.v1")
	}

	// Concurrent stale PUT using initial ETag returns 412.
	want(request(http.MethodPut, "/sites/"+site1ID+"/distribution-settings", "sdr_admin", validDistPayload, map[string]string{"If-Match": distGet1.etag}), 412, "RESOURCE_CONFLICT")

	// 2. SiteRedirects CRUD, Idempotency-Key, validation, reserved routes, conflict, cycles, 500-limit, pagination, resolve, invalidation.
	want(request(http.MethodGet, "/sites/"+site1ID+"/redirects", "", nil, nil), 401, "UNAUTHENTICATED")
	want(request(http.MethodGet, "/sites/"+site1ID+"/redirects", "sdr_outsider", nil, nil), 404, "NOT_FOUND")
	want(request(http.MethodGet, "/sites/"+site1ID+"/redirects", "sdr_foreign", nil, nil), 404, "NOT_FOUND")
	want(request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_editor", map[string]any{
		"sourcePath": "/old", "targetPath": "/new",
	}, map[string]string{"Idempotency-Key": "sdr-red-forbid-0001"}), 403, "FORBIDDEN")
	want(request(http.MethodPost, "/sites/"+siteArchID+"/redirects", "sdr_admin", map[string]any{
		"sourcePath": "/old", "targetPath": "/new",
	}, map[string]string{"Idempotency-Key": "sdr-red-arch-00001"}), 409, "ARCHIVED")

	// Reserved source paths and unsafe targets rejected with 422.
	for _, badSource := range []string{"/", "/robots.txt", "/sitemap.xml", "/llms.txt", "/llms-full.txt", "/search", "/_auth/login", "/_mcp", "/_mcp/tools", "/guide.md", "/a/../b", "/a//b"} {
		want(request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_owner", map[string]any{
			"sourcePath": badSource,
			"targetPath": "/docs/target",
		}, map[string]string{"Idempotency-Key": "sdr-bad-src-00000001"}), 422, "VALIDATION_FAILED")
	}
	for _, badTarget := range []string{"javascript:alert(1)", "data:text/html,hi", "//evil.example/x", "/a/../b"} {
		want(request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_owner", map[string]any{
			"sourcePath": "/safe-src",
			"targetPath": badTarget,
		}, map[string]string{"Idempotency-Key": "sdr-bad-tgt-00000001"}), 422, "VALIDATION_FAILED")
	}

	// Self-loop rejected with 422 SITE_REDIRECT_CYCLE pointing at /targetPath.
	selfCycle := request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_owner", map[string]any{
		"sourcePath": "/loop-self",
		"targetPath": "/loop-self?utm=1",
	}, map[string]string{"Idempotency-Key": "sdr-self-cycle-0001"})
	want(selfCycle, 422, "SITE_REDIRECT_CYCLE")
	if errs, _ := selfCycle.body["errors"].([]any); len(errs) == 0 || errs[0].(map[string]any)["pointer"] != "/targetPath" {
		t.Fatalf("expected /targetPath pointer on cycle, got %s", selfCycle.raw)
	}

	// Create first redirect with trailing slash normalization + query/fragment target + Idempotency-Key replay.
	clearInvalidations()
	createBody1 := map[string]any{
		"sourcePath": "/docs/old-guide/",
		"targetPath": "/docs/new-guide/?from=old#intro",
		"statusCode": 301,
		"note":       "Slug renamed",
	}
	red1 := request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_owner", createBody1, map[string]string{
		"Idempotency-Key": "sdr-create-red-0001",
	})
	want(red1, 201, "")
	red1ID := red1.body["redirectId"].(string)
	if red1.body["sourcePath"] != "/docs/old-guide" || red1.body["targetPath"] != "/docs/new-guide?from=old#intro" || red1.etag == "" || red1.body["etag"] != red1.etag {
		t.Fatalf("unexpected createSiteRedirect result: etag=%q body=%s", red1.etag, red1.raw)
	}
	waitForInvalidation(site1ID, "redirect_updated")

	// Idempotent replay & key reuse conflict.
	red1Replay := request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_owner", createBody1, map[string]string{
		"Idempotency-Key": "sdr-create-red-0001",
	})
	want(red1Replay, 201, "")
	if red1Replay.body["redirectId"] != red1ID || red1Replay.etag != red1.etag {
		t.Fatalf("expected identical replay, got %s", red1Replay.raw)
	}
	want(request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_owner", map[string]any{
		"sourcePath": "/docs/another",
		"targetPath": "/docs/new",
	}, map[string]string{"Idempotency-Key": "sdr-create-red-0001"}), 409, "IDEMPOTENCY_KEY_REUSED")

	// Duplicate sourcePath conflict -> 409 SITE_REDIRECT_CONFLICT.
	want(request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_owner", map[string]any{
		"sourcePath": "/docs/old-guide",
		"targetPath": "/docs/other",
	}, map[string]string{"Idempotency-Key": "sdr-dup-red-0000001"}), 409, "SITE_REDIRECT_CONFLICT")

	// Multi-hop cycle detection: /hop-a -> /hop-b, /hop-b -> /hop-c, then /hop-c -> /hop-a?x=1 fails with 422 SITE_REDIRECT_CYCLE.
	redA := request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_admin", map[string]any{
		"sourcePath": "/hop-a",
		"targetPath": "/hop-b",
		"statusCode": 302,
	}, map[string]string{"Idempotency-Key": "sdr-hop-a-000000001"})
	want(redA, 201, "")
	redB := request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_admin", map[string]any{
		"sourcePath": "/hop-b",
		"targetPath": "/hop-c",
		"statusCode": 307,
	}, map[string]string{"Idempotency-Key": "sdr-hop-b-000000001"})
	want(redB, 201, "")
	redC := request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_admin", map[string]any{
		"sourcePath": "/hop-c",
		"targetPath": "/hop-a?from=c",
	}, map[string]string{"Idempotency-Key": "sdr-hop-c-000000001"})
	want(redC, 422, "SITE_REDIRECT_CYCLE")

	// External URL & root target redirect creation.
	redExt := request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_owner", map[string]any{
		"sourcePath": "/external-legacy",
		"targetPath": "https://external.example.test/docs",
		"statusCode": 308,
	}, map[string]string{"Idempotency-Key": "sdr-ext-red-0000001"})
	want(redExt, 201, "")
	redRoot := request(http.MethodPost, "/sites/"+site1ID+"/redirects", "sdr_owner", map[string]any{
		"sourcePath": "/go-home",
		"targetPath": "/",
		"statusCode": 301,
	}, map[string]string{"Idempotency-Key": "sdr-root-red-000001"})
	want(redRoot, 201, "")

	// List with filter q, limit=1, and cursor pagination.
	listQ := request(http.MethodGet, "/sites/"+site1ID+"/redirects?q=OLD-GUIDE", "sdr_viewer", nil, nil)
	want(listQ, 200, "")
	if int(listQ.body["total"].(float64)) != 1 || len(listQ.body["items"].([]any)) != 1 {
		t.Fatalf("expected filtered total=1, got %s", listQ.raw)
	}

	page1 := request(http.MethodGet, "/sites/"+site1ID+"/redirects?limit=2", "sdr_viewer", nil, nil)
	want(page1, 200, "")
	if int(page1.body["total"].(float64)) != 5 || len(page1.body["items"].([]any)) != 2 || page1.body["nextCursor"] == nil {
		t.Fatalf("unexpected page1: %s", page1.raw)
	}
	cursor1 := page1.body["nextCursor"].(string)
	// Cursor bound to principal/limit/q.
	want(request(http.MethodGet, "/sites/"+site1ID+"/redirects?limit=2&cursor="+url.QueryEscape(cursor1), "sdr_owner", nil, nil), 400, "INVALID_CURSOR")
	want(request(http.MethodGet, "/sites/"+site1ID+"/redirects?limit=3&cursor="+url.QueryEscape(cursor1), "sdr_viewer", nil, nil), 400, "INVALID_CURSOR")

	page2 := request(http.MethodGet, "/sites/"+site1ID+"/redirects?limit=2&cursor="+url.QueryEscape(cursor1), "sdr_viewer", nil, nil)
	want(page2, 200, "")
	cursor2 := page2.body["nextCursor"].(string)
	page3 := request(http.MethodGet, "/sites/"+site1ID+"/redirects?limit=2&cursor="+url.QueryEscape(cursor2), "sdr_viewer", nil, nil)
	want(page3, 200, "")
	if len(page3.body["items"].([]any)) != 1 || page3.body["nextCursor"] != nil {
		t.Fatalf("unexpected page3: %s", page3.raw)
	}

	// Verify resolveRuntimeEntrypoint O(1) hit + mountPrefix joining (including trailing slash normalization and external URL).
	resHit := request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/"+site1Slug+"/docs/old-guide/", "", nil, rendererHeaders)
	want(resHit, 200, "")
	redirMap, ok := resHit.body["redirect"].(map[string]any)
	if !ok || int(redirMap["statusCode"].(float64)) != 301 || redirMap["location"] != "/s/"+site1Slug+"/docs/new-guide?from=old#intro" {
		t.Fatalf("unexpected resolve redirect hit: %s", resHit.raw)
	}
	resDist, ok := resHit.body["distribution"].(map[string]any)
	if !ok || int(resDist["llmsFullMaxBytes"].(float64)) != 1048576 || resDist["markdownEndpointsEnabled"] != false {
		t.Fatalf("unexpected resolve updated distribution: %s", resHit.raw)
	}

	resRootHit := request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/"+site1Slug+"/go-home", "", nil, rendererHeaders)
	want(resRootHit, 200, "")
	if resRootHit.body["redirect"].(map[string]any)["location"] != "/s/"+site1Slug {
		t.Fatalf("expected root redirect location /s/%s, got %s", site1Slug, resRootHit.raw)
	}

	resExtHit := request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/"+site1Slug+"/external-legacy", "", nil, rendererHeaders)
	want(resExtHit, 200, "")
	if resExtHit.body["redirect"].(map[string]any)["location"] != "https://external.example.test/docs" {
		t.Fatalf("expected external redirect unchanged, got %s", resExtHit.raw)
	}

	// Update redirect: permissions, preconditions, conflict, cycle, valid update + invalidation.
	want(request(http.MethodPatch, "/sites/"+site1ID+"/redirects/"+red1ID, "sdr_editor", map[string]any{"note": "x"}, map[string]string{"If-Match": red1.etag}), 403, "FORBIDDEN")
	want(request(http.MethodPatch, "/sites/"+site1ID+"/redirects/"+red1ID, "sdr_owner", map[string]any{"note": "x"}, nil), 428, "PRECONDITION_REQUIRED")
	want(request(http.MethodPatch, "/sites/"+site1ID+"/redirects/"+red1ID, "sdr_owner", map[string]any{"note": "x"}, map[string]string{"If-Match": `"stale-red-etag"`}), 412, "RESOURCE_CONFLICT")
	want(request(http.MethodPatch, "/sites/"+site1ID+"/redirects/"+red1ID, "sdr_owner", map[string]any{"sourcePath": "/hop-a"}, map[string]string{"If-Match": red1.etag}), 409, "SITE_REDIRECT_CONFLICT")
	// Updating /hop-b -> /hop-a forms cycle /hop-a -> /hop-b -> /hop-a.
	want(request(http.MethodPatch, "/sites/"+site1ID+"/redirects/"+redB.body["redirectId"].(string), "sdr_owner", map[string]any{
		"targetPath": "/hop-a",
	}, map[string]string{"If-Match": redB.etag}), 422, "SITE_REDIRECT_CYCLE")

	clearInvalidations()
	red1Updated := request(http.MethodPatch, "/sites/"+site1ID+"/redirects/"+red1ID, "sdr_owner", map[string]any{
		"targetPath": "/docs/v2-guide",
		"statusCode": 302,
		"note":       "Updated target",
	}, map[string]string{"If-Match": red1.etag})
	want(red1Updated, 200, "")
	if red1Updated.etag == "" || red1Updated.etag == red1.etag || red1Updated.body["etag"] != red1Updated.etag || int(red1Updated.body["statusCode"].(float64)) != 302 {
		t.Fatalf("unexpected updateSiteRedirect result: %s", red1Updated.raw)
	}
	waitForInvalidation(site1ID, "redirect_updated")

	// Delete redirect: preconditions, valid 204, hard-delete verified, resolve returns redirect: null.
	want(request(http.MethodDelete, "/sites/"+site1ID+"/redirects/"+red1ID, "sdr_editor", nil, map[string]string{"If-Match": red1Updated.etag}), 403, "FORBIDDEN")
	want(request(http.MethodDelete, "/sites/"+site1ID+"/redirects/"+red1ID, "sdr_owner", nil, nil), 428, "PRECONDITION_REQUIRED")
	want(request(http.MethodDelete, "/sites/"+site1ID+"/redirects/"+red1ID, "sdr_owner", nil, map[string]string{"If-Match": red1.etag}), 412, "RESOURCE_CONFLICT")

	clearInvalidations()
	delRes := request(http.MethodDelete, "/sites/"+site1ID+"/redirects/"+red1ID, "sdr_owner", nil, map[string]string{"If-Match": red1Updated.etag})
	want(delRes, 204, "")
	waitForInvalidation(site1ID, "redirect_updated")
	if scalar(`SELECT count(*)::text FROM site_redirects WHERE id=$1`, red1ID) != "0" {
		t.Fatalf("expected hard-deleted redirect row")
	}

	resAfterDelete := request(http.MethodGet, "/internal/runtime/resolve?host="+url.QueryEscape(rendererHost)+"&path=/s/"+site1Slug+"/docs/old-guide", "", nil, rendererHeaders)
	want(resAfterDelete, 200, "")
	if resAfterDelete.body["redirect"] != nil {
		t.Fatalf("expected null redirect after delete, got %s", resAfterDelete.raw)
	}

	// Verify 500-rule limit on siteCapID: seed 499 rules in SQL, 500th succeeds via API, 501st returns 422 SITE_REDIRECT_LIMIT_EXCEEDED.
	exec(`
		INSERT INTO site_redirects(id, site_id, source_path, target_path, status_code, note, metadata_version, created_by_user_id)
		SELECT 'red_cap_' || lpad(n::text, 3, '0'), $1, '/cap-' || n::text, '/target-' || n::text, 301, '', 'capv' || n::text, 'sdr_admin'
		FROM generate_series(1, 499) AS n`, siteCapID)
	want(request(http.MethodPost, "/sites/"+siteCapID+"/redirects", "sdr_admin", map[string]any{
		"sourcePath": "/cap-500",
		"targetPath": "/target-500",
	}, map[string]string{"Idempotency-Key": "sdr-cap-500-0000001"}), 201, "")
	want(request(http.MethodPost, "/sites/"+siteCapID+"/redirects", "sdr_admin", map[string]any{
		"sourcePath": "/cap-501",
		"targetPath": "/target-501",
	}, map[string]string{"Idempotency-Key": "sdr-cap-501-0000001"}), 422, "SITE_REDIRECT_LIMIT_EXCEEDED")
}
