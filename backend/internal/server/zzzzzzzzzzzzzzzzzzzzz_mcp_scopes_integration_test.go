package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/core"
)

func TestApiTokenAccessScopeAndGlobalReadOnlyGuardIntegration(t *testing.T) {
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

	bootstrapRaw := "mcpscope_boot_" + strings.Repeat("a", 32)
	bootstrapHash := sha256.Sum256([]byte(bootstrapRaw))
	exec(`
		INSERT INTO organizations(id, name) VALUES ('mcp_org1', 'MCP Scope Org');
		INSERT INTO users(id, display_name) VALUES ('mcp_admin', 'MCP Admin');
		INSERT INTO organization_memberships(organization_id, user_id, role)
			VALUES ('mcp_org1', 'mcp_admin', 'administrator');
		INSERT INTO projects(id, organization_id, name, default_locale, metadata_version)
			VALUES ('mcp_proj1', 'mcp_org1', 'MCP Project', 'en-US', 'mp0');
		INSERT INTO project_memberships(project_id, user_id, role)
			VALUES ('mcp_proj1', 'mcp_admin', 'administrator');
		INSERT INTO spaces(id, project_id, name, default_locale, metadata_version)
			VALUES ('mcp_space1', 'mcp_proj1', 'Docs', 'en-US', 'ms0');
		INSERT INTO documents(id, project_id, space_id, slug, metadata_version)
			VALUES ('mcp_doc1', 'mcp_proj1', 'mcp_space1', 'intro', 'md0');
		INSERT INTO sites(id, project_id, organization_id, slug, owner_user_id, draft, metadata_version)
			VALUES ('mcp_site1', 'mcp_proj1', 'mcp_org1', 'mcp-site-1', 'mcp_admin', '{"name":"MCP Site"}'::jsonb, 'msite0');
	`)
	exec(`INSERT INTO identity_credentials(token_hash, id, user_id, organization_id, name, token_prefix, created_by, expires_at)
		VALUES ($1, 'tok_mcp_boot', 'mcp_admin', 'mcp_org1', 'Bootstrap Admin', 'McpBoot1', 'mcp_admin', clock_timestamp() + interval '1 day')`,
		hex.EncodeToString(bootstrapHash[:]))

	srv := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer srv.Close()

	doJSON := func(method, path, token string, body any, headers map[string]string) (int, map[string]any, string) {
		t.Helper()
		var reader io.Reader
		if body != nil {
			raw, e := json.Marshal(body)
			if e != nil {
				t.Fatal(e)
			}
			reader = bytes.NewReader(raw)
		}
		req, e := http.NewRequest(method, srv.URL+"/api/v1"+path, reader)
		if e != nil {
			t.Fatal(e)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, e := srv.Client().Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		rawBytes, _ := io.ReadAll(resp.Body)
		rawStr := string(rawBytes)
		var decoded map[string]any
		_ = json.Unmarshal(rawBytes, &decoded)
		return resp.StatusCode, decoded, rawStr
	}

	// 1. Create tokens: default (omitted -> read_write), explicit read_only, and invalid scope (422).
	status, badBody, badRaw := doJSON(http.MethodPost, "/organizations/mcp_org1/api-tokens", bootstrapRaw, map[string]any{
		"name":          "Invalid Scope Token",
		"userId":        "mcp_admin",
		"expiresInDays": 30,
		"accessScope":   "admin",
	}, map[string]string{"Idempotency-Key": "mcp-scope-bad-0001"})
	if status != http.StatusUnprocessableEntity || badBody["code"] != "VALIDATION_FAILED" {
		t.Fatalf("expected 422 VALIDATION_FAILED for invalid accessScope, got %d %s", status, badRaw)
	}

	status, rwBody, rwRaw := doJSON(http.MethodPost, "/organizations/mcp_org1/api-tokens", bootstrapRaw, map[string]any{
		"name":          "Default RW Token",
		"userId":        "mcp_admin",
		"expiresInDays": 30,
	}, map[string]string{"Idempotency-Key": "mcp-scope-rw-00001"})
	if status != http.StatusCreated {
		t.Fatalf("expected 201 for default RW token, got %d %s", status, rwRaw)
	}
	rwToken := rwBody["token"].(string)
	rwMeta := rwBody["apiToken"].(map[string]any)
	if rwMeta["accessScope"] != "read_write" {
		t.Fatalf("expected default accessScope=read_write, got %v", rwMeta["accessScope"])
	}

	status, roBody, roRaw := doJSON(http.MethodPost, "/organizations/mcp_org1/api-tokens", bootstrapRaw, map[string]any{
		"name":          "ReadOnly Token",
		"userId":        "mcp_admin",
		"expiresInDays": 30,
		"accessScope":   "read_only",
	}, map[string]string{"Idempotency-Key": "mcp-scope-ro-00001"})
	if status != http.StatusCreated {
		t.Fatalf("expected 201 for read_only token, got %d %s", status, roRaw)
	}
	roToken := roBody["token"].(string)
	roMeta := roBody["apiToken"].(map[string]any)
	roTokenID := roMeta["tokenId"].(string)
	if roMeta["accessScope"] != "read_only" {
		t.Fatalf("expected explicit accessScope=read_only, got %v", roMeta["accessScope"])
	}

	// 2. List tokens returns accurate accessScope values.
	status, listBody, listRaw := doJSON(http.MethodGet, "/organizations/mcp_org1/api-tokens?limit=50", roToken, nil, nil)
	if status != http.StatusOK {
		t.Fatalf("read_only token failed GET /api-tokens: %d %s", status, listRaw)
	}
	seenScopes := map[string]string{}
	for _, item := range listBody["items"].([]any) {
		m := item.(map[string]any)
		seenScopes[m["tokenId"].(string)] = m["accessScope"].(string)
	}
	if seenScopes[rwMeta["tokenId"].(string)] != "read_write" || seenScopes[roTokenID] != "read_only" {
		t.Fatalf("unexpected listed token scopes: %+v", seenScopes)
	}

	// 3. read_only Bearer token succeeds on safe GET endpoints.
	for _, getPath := range []string{
		"/projects?organizationId=mcp_org1",
		"/projects/mcp_proj1/spaces",
		"/spaces/mcp_space1/tree",
		"/sites/mcp_site1/distribution-settings",
	} {
		st, _, raw := doJSON(http.MethodGet, getPath, roToken, nil, nil)
		if st != http.StatusOK {
			t.Fatalf("read_only GET %s failed: %d %s", getPath, st, raw)
		}
	}

	// 4. read_only Bearer token is blocked with 403 FORBIDDEN on ALL unsafe write routes.
	writeChecks := []struct {
		name    string
		method  string
		path    string
		body    any
		headers map[string]string
	}{
		{
			name:    "projectOperation POST space",
			method:  http.MethodPost,
			path:    "/projects/mcp_proj1/spaces",
			body:    map[string]any{"name": "Blocked Space", "defaultLocale": "en-US"},
			headers: map[string]string{"Idempotency-Key": "ro-block-space-001"},
		},
		{
			name:    "projectOperation PUT distribution-settings",
			method:  http.MethodPut,
			path:    "/sites/mcp_site1/distribution-settings",
			body:    map[string]any{"robotsDisallowAll": false, "robotsExtraRules": "", "llmsTxtEnabled": true, "llmsFullTxtEnabled": true, "llmsFullMaxBytes": 2097152, "markdownEndpointsEnabled": true, "mcpEnabled": false},
			headers: map[string]string{"If-Match": `"anything"`},
		},
		{
			name:    "projectOperation DELETE token",
			method:  http.MethodDelete,
			path:    "/organizations/mcp_org1/api-tokens/" + roTokenID,
			body:    nil,
			headers: nil,
		},
		{
			name:    "asset_import POST import-url",
			method:  http.MethodPost,
			path:    "/projects/mcp_proj1/assets/import-url",
			body:    map[string]any{"url": "https://example.test/a.png"},
			headers: map[string]string{"Idempotency-Key": "ro-block-asset-001"},
		},
		{
			name:    "site_entrypoints POST verify",
			method:  http.MethodPost,
			path:    "/sites/mcp_site1/entrypoints/ept_missing/verify",
			body:    map[string]any{"mode": "manual_attest"},
			headers: nil,
		},
		{
			name:    "site_runtimes POST health-check",
			method:  http.MethodPost,
			path:    "/organizations/mcp_org1/site-runtimes/rt_missing/health-check",
			body:    nil,
			headers: nil,
		},
		{
			name:    "ai.go POST ai/test-connection",
			method:  http.MethodPost,
			path:    "/organizations/mcp_org1/ai/test-connection",
			body:    map[string]any{"slot": "chat"},
			headers: nil,
		},
		{
			name:    "ai_authoring POST authoring/stream",
			method:  http.MethodPost,
			path:    "/projects/mcp_proj1/ai/authoring/stream",
			body:    map[string]any{"targetType": "document", "entityId": "mcp_doc1", "locale": "en-US", "action": "rewrite"},
			headers: nil,
		},
		{
			name:    "ai_translate POST translate-variant",
			method:  http.MethodPost,
			path:    "/documents/mcp_doc1/ai/translate-variant",
			body:    map[string]any{"sourceLocale": "en-US", "targetLocale": "zh-CN"},
			headers: map[string]string{"Idempotency-Key": "ro-block-trans-001"},
		},
		{
			name:    "ai_translate POST translate-variant/stream",
			method:  http.MethodPost,
			path:    "/documents/mcp_doc1/ai/translate-variant/stream",
			body:    map[string]any{"sourceLocale": "en-US", "targetLocale": "zh-CN"},
			headers: nil,
		},
		{
			name:    "ai_rag POST projects/ai/ask",
			method:  http.MethodPost,
			path:    "/projects/mcp_proj1/ai/ask",
			body:    map[string]any{"question": "hello"},
			headers: nil,
		},
		{
			name:    "public reader POST public/sites/ai/ask",
			method:  http.MethodPost,
			path:    "/public/sites/mcp_site1/ai/ask",
			body:    map[string]any{"question": "hello"},
			headers: nil,
		},
		{
			name:    "public reader POST analytics/page-views",
			method:  http.MethodPost,
			path:    "/public/sites/mcp_site1/analytics/page-views",
			body:    map[string]any{"route": "/"},
			headers: nil,
		},
	}

	for _, tc := range writeChecks {
		st, body, raw := doJSON(tc.method, tc.path, roToken, tc.body, tc.headers)
		if st != http.StatusForbidden || body["code"] != "FORBIDDEN" {
			t.Fatalf("%s with read_only token expected 403 FORBIDDEN, got %d %s", tc.name, st, raw)
		}
	}

	// Multipart ImportHTTP write must also return 403 FORBIDDEN for read_only token.
	var mpBuf bytes.Buffer
	mpWriter := multipart.NewWriter(&mpBuf)
	part, err := mpWriter.CreateFormFile("file", "note.md")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(part, "# Hello\n")
	_ = mpWriter.Close()
	impReq, err := http.NewRequest(http.MethodPost, srv.URL+"/api/v1/spaces/mcp_space1/import/preview", &mpBuf)
	if err != nil {
		t.Fatal(err)
	}
	impReq.Header.Set("Content-Type", mpWriter.FormDataContentType())
	impReq.Header.Set("Authorization", "Bearer "+roToken)
	impReq.Header.Set("Idempotency-Key", "ro-block-import-001")
	impResp, err := srv.Client().Do(impReq)
	if err != nil {
		t.Fatal(err)
	}
	impBytes, _ := io.ReadAll(impResp.Body)
	_ = impResp.Body.Close()
	var impBody map[string]any
	_ = json.Unmarshal(impBytes, &impBody)
	if impResp.StatusCode != http.StatusForbidden || impBody["code"] != "FORBIDDEN" {
		t.Fatalf("ImportHTTP with read_only token expected 403 FORBIDDEN, got %d %s", impResp.StatusCode, string(impBytes))
	}

	// 5. Invalid Bearer token still gets 401 UNAUTHENTICATED (no probing leak).
	stBadTok, badTokBody, badTokRaw := doJSON(http.MethodPost, "/projects/mcp_proj1/spaces", "invalid-token-0000000000000000000000", map[string]any{
		"name": "Nope", "defaultLocale": "en-US",
	}, map[string]string{"Idempotency-Key": "invalid-tok-00001"})
	if stBadTok != http.StatusUnauthorized || badTokBody["code"] != "UNAUTHENTICATED" {
		t.Fatalf("invalid token expected 401 UNAUTHENTICATED, got %d %s", stBadTok, badTokRaw)
	}

	// 6. read_write token continues to succeed on write routes.
	stRW, _, rawRW := doJSON(http.MethodPost, "/projects/mcp_proj1/spaces", rwToken, map[string]any{
		"name":          "Writable Space",
		"defaultLocale": "en-US",
	}, map[string]string{"Idempotency-Key": "rw-allow-space-001"})
	if stRW != http.StatusCreated {
		t.Fatalf("read_write token expected 201 on space create, got %d %s", stRW, rawRW)
	}

	// 7. Revoke read_only token -> subsequent GET returns 401 UNAUTHENTICATED.
	stRev, _, rawRev := doJSON(http.MethodDelete, "/organizations/mcp_org1/api-tokens/"+roTokenID, rwToken, nil, nil)
	if stRev != http.StatusNoContent {
		t.Fatalf("expected 204 revoking read_only token, got %d %s", stRev, rawRev)
	}
	stAfterRev, afterRevBody, afterRevRaw := doJSON(http.MethodGet, "/projects?organizationId=mcp_org1", roToken, nil, nil)
	if stAfterRev != http.StatusUnauthorized || afterRevBody["code"] != "UNAUTHENTICATED" {
		t.Fatalf("revoked token expected 401 UNAUTHENTICATED, got %d %s", stAfterRev, afterRevRaw)
	}
}
