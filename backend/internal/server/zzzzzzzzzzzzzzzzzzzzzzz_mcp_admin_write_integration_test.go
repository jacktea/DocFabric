package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/core"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

func TestAdminMCPWriteEndpointIntegration(t *testing.T) {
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
		var out string
		if e := pool.QueryRow(ctx, sql, args...).Scan(&out); e != nil {
			t.Fatal(e)
		}
		return out
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if e := pool.QueryRow(ctx, sql, args...).Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}

	hashOf := func(raw string) string {
		sum := sha256.Sum256([]byte(raw))
		return hex.EncodeToString(sum[:])
	}

	adminRWToken := "mcpw_admin_rw_" + strings.Repeat("a", 32)
	editorRWToken := "mcpw_editor_rw_" + strings.Repeat("b", 32)
	editorROToken := "mcpw_editor_ro_" + strings.Repeat("c", 32)
	viewerRWToken := "mcpw_viewer_rw_" + strings.Repeat("d", 32)
	org2RWToken := "mcpw_org2_rw_" + strings.Repeat("e", 32)

	exec(`
		INSERT INTO organizations(id, name) VALUES
			('mcpw_org1', 'MCP Write Org 1'),
			('mcpw_org2', 'MCP Write Org 2');
		INSERT INTO users(id, display_name, status, must_change_password) VALUES
			('mcpw_u_admin', 'Write Admin', 'active', false),
			('mcpw_u_editor', 'Write Editor', 'active', false),
			('mcpw_u_viewer', 'Write Viewer', 'active', false),
			('mcpw_u_outsider', 'Write Outsider', 'active', false),
			('mcpw_u_org2', 'Org2 Admin', 'active', false);
		INSERT INTO organization_memberships(organization_id, user_id, role) VALUES
			('mcpw_org1', 'mcpw_u_admin', 'administrator'),
			('mcpw_org1', 'mcpw_u_editor', 'editor'),
			('mcpw_org1', 'mcpw_u_viewer', 'viewer'),
			('mcpw_org1', 'mcpw_u_outsider', 'viewer'),
			('mcpw_org2', 'mcpw_u_org2', 'administrator');
		INSERT INTO projects(id, organization_id, name, default_locale, lifecycle, metadata_version) VALUES
			('mcpw_p1', 'mcpw_org1', 'Active Write Project', 'en-US', 'active', 'wpv1'),
			('mcpw_p_arch', 'mcpw_org1', 'Archived Write Project', 'en-US', 'active', 'wpv2'),
			('mcpw_p2', 'mcpw_org2', 'Foreign Write Project', 'en-US', 'active', 'wpv3');
		INSERT INTO project_memberships(project_id, user_id, role) VALUES
			('mcpw_p1', 'mcpw_u_admin', 'administrator'),
			('mcpw_p1', 'mcpw_u_editor', 'editor'),
			('mcpw_p1', 'mcpw_u_viewer', 'viewer'),
			('mcpw_p_arch', 'mcpw_u_editor', 'editor'),
			('mcpw_p2', 'mcpw_u_org2', 'administrator');
		INSERT INTO spaces(id, project_id, name, slug, default_audience, default_locale, permission_mode, lifecycle, metadata_version) VALUES
			('mcpw_s_pub', 'mcpw_p1', 'Public Space', 'pub-space', 'Public', 'en-US', 'inherit', 'active', 'wsv1'),
			('mcpw_s_arch', 'mcpw_p1', 'Archived Space', 'arch-space', 'Internal', 'en-US', 'inherit', 'active', 'wsv2'),
			('mcpw_s_p_arch', 'mcpw_p_arch', 'Archived Project Space', 'arch-proj-space', 'Public', 'en-US', 'inherit', 'active', 'wsv3');
	`)
	exec(`INSERT INTO identity_credentials(token_hash, id, user_id, organization_id, name, token_prefix, created_by, expires_at, access_scope) VALUES
		($1, 'tok_mcpw_admin_rw', 'mcpw_u_admin', 'mcpw_org1', 'Admin RW', 'McpwAdRW', 'mcpw_u_admin', clock_timestamp() + interval '1 day', 'read_write'),
		($2, 'tok_mcpw_editor_rw', 'mcpw_u_editor', 'mcpw_org1', 'Editor RW', 'McpwEdRW', 'mcpw_u_admin', clock_timestamp() + interval '1 day', 'read_write'),
		($3, 'tok_mcpw_editor_ro', 'mcpw_u_editor', 'mcpw_org1', 'Editor RO', 'McpwEdRO', 'mcpw_u_admin', clock_timestamp() + interval '1 day', 'read_only'),
		($4, 'tok_mcpw_viewer_rw', 'mcpw_u_viewer', 'mcpw_org1', 'Viewer RW', 'McpwVwRW', 'mcpw_u_admin', clock_timestamp() + interval '1 day', 'read_write'),
		($5, 'tok_mcpw_org2_rw', 'mcpw_u_org2', 'mcpw_org2', 'Org2 RW', 'McpwO2RW', 'mcpw_u_org2', clock_timestamp() + interval '1 day', 'read_write')`,
		hashOf(adminRWToken), hashOf(editorRWToken), hashOf(editorROToken), hashOf(viewerRWToken), hashOf(org2RWToken))

	richKDoc := `{
		"type":"document","schema":"kdoc","version":1,
		"content":[
			{"type":"heading","id":"h1","attrs":{"level":1},"content":[{"type":"text","text":"Rich Draft"}]},
			{"type":"paragraph","id":"p1","content":[{"type":"text","text":"Contains rich blocks."}]},
			{"type":"drawingBlock","id":"drw_1","attrs":{"drawingId":"mcpw_drw1","version":1,"title":"Arch"}},
			{"type":"snippetRef","id":"snp_1","attrs":{"snippetId":"mcpw_snp1","revision":1}},
			{"type":"documentRef","id":"dref_1","attrs":{"documentId":"mcpw_doc_target","blockId":"h_tgt"}},
			{"type":"apiRef","id":"api_1","attrs":{"apiDefinitionId":"mcpw_api1","operationId":"getItem"}}
		]
	}`
	targetKDoc := `{"type":"document","schema":"kdoc","version":1,"content":[{"type":"heading","id":"h_tgt","attrs":{"level":2},"content":[{"type":"text","text":"Target Doc"}]},{"type":"paragraph","id":"p_tgt","content":[{"type":"text","text":"Target paragraph."}]}]}`
	secretKDoc := `{"type":"document","schema":"kdoc","version":1,"content":[{"type":"paragraph","id":"p_sec","content":[{"type":"text","text":"Secret doc."}]}]}`
	archKDoc := `{"type":"document","schema":"kdoc","version":1,"content":[{"type":"paragraph","id":"p_arch","content":[{"type":"text","text":"Archived doc."}]}]}`
	faqRichKDoc := `{"type":"document","schema":"kdoc","version":1,"content":[{"type":"paragraph","id":"fp1","content":[{"type":"text","text":"Rich FAQ answer."}]},{"type":"documentRef","id":"fdref1","attrs":{"documentId":"mcpw_doc_target","blockId":"h_tgt"}}]}`

	exec(`
		INSERT INTO documents(id, project_id, space_id, owner_user_id, slug, permission_mode, metadata_version) VALUES
			('mcpw_doc_target', 'mcpw_p1', 'mcpw_s_pub', 'mcpw_u_editor', 'target-doc', 'inherit', 'wdv0'),
			('mcpw_doc_rich', 'mcpw_p1', 'mcpw_s_pub', 'mcpw_u_editor', 'rich-doc', 'inherit', 'wdv1'),
			('mcpw_doc_secret', 'mcpw_p1', 'mcpw_s_pub', 'mcpw_u_admin', 'secret-doc', 'custom', 'wdv2'),
			('mcpw_doc_arch_space', 'mcpw_p1', 'mcpw_s_arch', 'mcpw_u_editor', 'arch-space-doc', 'inherit', 'wdv3'),
			('mcpw_doc_arch_proj', 'mcpw_p_arch', 'mcpw_s_p_arch', 'mcpw_u_editor', 'arch-proj-doc', 'inherit', 'wdv4');
		INSERT INTO space_nodes(id, space_id, kind, parent_node_id, position, document_id, metadata_version) VALUES
			('mcpw_doc_target', 'mcpw_s_pub', 'document', NULL, 1, 'mcpw_doc_target', 'wnv0'),
			('mcpw_doc_rich', 'mcpw_s_pub', 'document', NULL, 2, 'mcpw_doc_rich', 'wnv1'),
			('mcpw_doc_secret', 'mcpw_s_pub', 'document', NULL, 3, 'mcpw_doc_secret', 'wnv2'),
			('mcpw_doc_arch_space', 'mcpw_s_arch', 'document', NULL, 1, 'mcpw_doc_arch_space', 'wnv3'),
			('mcpw_doc_arch_proj', 'mcpw_s_p_arch', 'document', NULL, 1, 'mcpw_doc_arch_proj', 'wnv4');
		INSERT INTO document_variants(document_id, locale, editorial_state) VALUES
			('mcpw_doc_target', 'en-US', 'draft'),
			('mcpw_doc_rich', 'en-US', 'draft'),
			('mcpw_doc_secret', 'en-US', 'draft'),
			('mcpw_doc_arch_space', 'en-US', 'draft'),
			('mcpw_doc_arch_proj', 'en-US', 'draft');
	`)
	exec(`INSERT INTO document_working_copies(document_id, locale, version, title, audience, body) VALUES
		('mcpw_doc_target', 'en-US', 'wcv_tgt_1', 'Target Doc', 'Public', $1::jsonb),
		('mcpw_doc_rich', 'en-US', 'wcv_rich_1', 'Rich Draft', 'Internal', $2::jsonb),
		('mcpw_doc_secret', 'en-US', 'wcv_sec_1', 'Secret Doc', 'Private', $3::jsonb),
		('mcpw_doc_arch_space', 'en-US', 'wcv_as_1', 'Archived Space Doc', 'Internal', $4::jsonb),
		('mcpw_doc_arch_proj', 'en-US', 'wcv_ap_1', 'Archived Project Doc', 'Public', $4::jsonb)`,
		targetKDoc, richKDoc, secretKDoc, archKDoc)

	exec(`
		INSERT INTO faqs(id, project_id, metadata_version) VALUES
			('mcpw_faq_rich', 'mcpw_p1', 'wfm1'),
			('mcpw_faq_arch', 'mcpw_p_arch', 'wfm2');
		INSERT INTO faq_variants(faq_id, locale, editorial_state) VALUES
			('mcpw_faq_rich', 'en-US', 'draft'),
			('mcpw_faq_arch', 'en-US', 'draft');
	`)
	exec(`INSERT INTO faq_working_copies(faq_id, locale, version, question, audience, answer) VALUES
		('mcpw_faq_rich', 'en-US', 'wfwcv1', 'Rich FAQ?', 'Public', $1::jsonb),
		('mcpw_faq_arch', 'en-US', 'wfwcv2', 'Archived FAQ?', 'Public', $1::jsonb)`, faqRichKDoc)
	exec(`
		UPDATE spaces SET lifecycle='archived' WHERE id='mcpw_s_arch';
		UPDATE projects SET lifecycle='archived' WHERE id='mcpw_p_arch';
	`)

	coreAPI := core.New(pool)
	srv := httptest.NewServer(NewRouter(pool, coreAPI))
	defer srv.Close()

	doMCP := func(token string, body any) (*http.Response, map[string]any, string) {
		t.Helper()
		raw, e := json.Marshal(body)
		if e != nil {
			t.Fatal(e)
		}
		req, e := http.NewRequest(http.MethodPost, srv.URL+"/mcp/v1", bytes.NewReader(raw))
		if e != nil {
			t.Fatal(e)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		resp, e := srv.Client().Do(req)
		if e != nil {
			t.Fatal(e)
		}
		rawBytes, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		var decoded map[string]any
		_ = json.Unmarshal(rawBytes, &decoded)
		return resp, decoded, string(rawBytes)
	}

	callTool := func(token, name string, args map[string]any) (map[string]any, bool, map[string]any) {
		t.Helper()
		resp, decoded, raw := doMCP(token, map[string]any{
			"jsonrpc": "2.0",
			"id":      "tc_" + name,
			"method":  "tools/call",
			"params": map[string]any{
				"name":      name,
				"arguments": args,
			},
		})
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("tools/call %s HTTP %d: %s", name, resp.StatusCode, raw)
		}
		if decoded["error"] != nil {
			t.Fatalf("tools/call %s unexpected jsonrpc error: %s", name, raw)
		}
		res, ok := decoded["result"].(map[string]any)
		if !ok {
			t.Fatalf("tools/call %s missing result: %s", name, raw)
		}
		isErr, _ := res["isError"].(bool)
		sc, _ := res["structuredContent"].(map[string]any)
		return res, isErr, sc
	}

	// 1. tools/list: read_only sees 14 tools; read_write sees 25 tools; runtime redline zero exposure.
	_, roListBody, rawROList := doMCP(editorROToken, map[string]any{"jsonrpc": "2.0", "id": "tl-ro", "method": "tools/list"})
	roTools := roListBody["result"].(map[string]any)["tools"].([]any)
	if len(roTools) != 14 {
		t.Fatalf("read_only tools/list = %d, want 14 (%s)", len(roTools), rawROList)
	}
	_, rwListBody, rawRWList := doMCP(editorRWToken, map[string]any{"jsonrpc": "2.0", "id": "tl-rw", "method": "tools/list"})
	rwTools := rwListBody["result"].(map[string]any)["tools"].([]any)
	if len(rwTools) != 25 {
		t.Fatalf("read_write tools/list = %d, want 25 (%s)", len(rwTools), rawRWList)
	}
	forbiddenSubstrings := []string{"approve", "reject", "activate", "rollback", "deactivate", "purge", "delete", "permission", "role", "member", "token", "oidc", "secret"}
	for _, rawTool := range rwTools {
		toolName := rawTool.(map[string]any)["name"].(string)
		for _, bad := range forbiddenSubstrings {
			if strings.Contains(toolName, bad) {
				t.Fatalf("runtime /mcp/v1 tool %q violates redline substring %q", toolName, bad)
			}
		}
	}

	// 2. read_only token forced tools/call on all 11 write tools -> isError: true + TOKEN_SCOPE_READ_ONLY + 0 audit rows.
	auditBefore := count(`SELECT count(*) FROM core_change_audit WHERE project_id IN ('mcpw_p1', 'mcpw_p_arch')`)
	writeCalls := []struct {
		name string
		args map[string]any
	}{
		{"create_document_draft", map[string]any{"spaceId": "mcpw_s_pub", "title": "RO Blocked", "markdown": "# Blocked"}},
		{"update_document_draft", map[string]any{"documentId": "mcpw_doc_target", "etag": `"stale"`, "markdown": "# Blocked"}},
		{"submit_document_for_review", map[string]any{"documentId": "mcpw_doc_target", "etag": `"stale"`}},
		{"add_document_annotation", map[string]any{"documentId": "mcpw_doc_target", "body": "Blocked note"}},
		{"upsert_faq_draft", map[string]any{"projectId": "mcpw_p1", "question": "Blocked?", "answerMarkdown": "No"}},
		{"submit_faq_for_review", map[string]any{"faqId": "mcpw_faq_rich", "etag": `"stale"`}},
		{"create_project", map[string]any{"organizationId": "mcpw_org1", "name": "RO Blocked", "defaultLocale": "en-US"}},
		{"create_space", map[string]any{"projectId": "mcpw_p1", "name": "RO Blocked"}},
		{"create_space_folder", map[string]any{"spaceId": "mcpw_s_pub", "name": "RO Blocked"}},
		{"import_asset_from_url", map[string]any{"projectId": "mcpw_p1", "url": "https://example.com/a.png"}},
		{"upload_asset", map[string]any{"projectId": "mcpw_p1", "name": "a.png", "mediaType": "image/png", "contentBase64": "AQIDBA=="}},
	}
	for _, wc := range writeCalls {
		_, isErr, sc := callTool(editorROToken, wc.name, wc.args)
		if !isErr || sc["code"] != "TOKEN_SCOPE_READ_ONLY" {
			t.Fatalf("read_only %s expected TOKEN_SCOPE_READ_ONLY, got isErr=%v %+v", wc.name, isErr, sc)
		}
	}
	if got := count(`SELECT count(*) FROM core_change_audit WHERE project_id IN ('mcpw_p1', 'mcpw_p_arch')`); got != auditBefore {
		t.Fatalf("read_only calls mutated audit count: before=%d after=%d", auditBefore, got)
	}

	// 3. create_document_draft: viewer forbidden, cross-org NOT_FOUND, archived ARCHIVED, editor succeeds + HTML stripped.
	_, isErr, sc := callTool(viewerRWToken, "create_document_draft", map[string]any{
		"spaceId": "mcpw_s_pub", "title": "Viewer Draft", "markdown": "# Nope",
	})
	if !isErr || sc["code"] != "FORBIDDEN" {
		t.Fatalf("viewer create_document_draft expected FORBIDDEN, got isErr=%v %+v", isErr, sc)
	}
	_, isErr, sc = callTool(org2RWToken, "create_document_draft", map[string]any{
		"spaceId": "mcpw_s_pub", "title": "Foreign Draft", "markdown": "# Nope",
	})
	if !isErr || sc["code"] != "NOT_FOUND" {
		t.Fatalf("cross-org create_document_draft expected NOT_FOUND, got isErr=%v %+v", isErr, sc)
	}
	_, isErr, sc = callTool(editorRWToken, "create_document_draft", map[string]any{
		"spaceId": "mcpw_s_arch", "title": "Archived Space Draft", "markdown": "# Nope",
	})
	if !isErr || sc["code"] != "ARCHIVED" {
		t.Fatalf("archived space create_document_draft expected ARCHIVED, got isErr=%v %+v", isErr, sc)
	}
	_, isErr, sc = callTool(editorRWToken, "create_document_draft", map[string]any{
		"spaceId": "mcpw_s_p_arch", "title": "Archived Proj Draft", "markdown": "# Nope",
	})
	if !isErr || sc["code"] != "ARCHIVED" {
		t.Fatalf("archived project create_document_draft expected ARCHIVED, got isErr=%v %+v", isErr, sc)
	}

	_, isErr, createdDoc := callTool(editorRWToken, "create_document_draft", map[string]any{
		"spaceId":  "mcpw_s_pub",
		"title":    "MCP Guide",
		"markdown": "# MCP Guide\n\n<script>alert('xss')</script>\n\nHello **MCP** world.",
		"audience": "public",
	})
	if isErr {
		t.Fatalf("editor create_document_draft failed: %+v", createdDoc)
	}
	createdDocID := createdDoc["documentId"].(string)
	createdDocETag := createdDoc["etag"].(string)
	if createdDocID == "" || createdDoc["nodeId"] != createdDocID || createdDocETag == "" || createdDoc["locale"] != "en-US" {
		t.Fatalf("unexpected create_document_draft response: %+v", createdDoc)
	}
	if len(createdDoc["warnings"].([]any)) == 0 {
		t.Fatalf("expected raw HTML warning in create_document_draft, got %+v", createdDoc["warnings"])
	}
	_, isErr, readCreated := callTool(editorRWToken, "get_document", map[string]any{"documentId": createdDocID, "includeKdoc": true})
	if isErr || readCreated["etag"] != createdDocETag {
		t.Fatalf("get_document after create mismatch: isErr=%v %+v", isErr, readCreated)
	}
	if strings.Contains(readCreated["markdown"].(string), "<script>") {
		t.Fatalf("raw HTML survived markdown.Parse: %q", readCreated["markdown"])
	}

	// 4. update_document_draft: stale ETag -> PRECONDITION_FAILED, rich block protection, confirmLossyOverwrite=true, viewer/archived denials.
	_, isErr, sc = callTool(editorRWToken, "update_document_draft", map[string]any{
		"documentId": createdDocID,
		"etag":       `"stale-etag"`,
		"markdown":   "# Updated",
	})
	if !isErr || sc["code"] != "PRECONDITION_FAILED" || sc["details"].(map[string]any)["currentEtag"] != createdDocETag {
		t.Fatalf("stale etag expected PRECONDITION_FAILED with currentEtag=%s, got isErr=%v %+v", createdDocETag, isErr, sc)
	}

	_, isErr, richRead := callTool(editorRWToken, "get_document", map[string]any{"documentId": "mcpw_doc_rich"})
	if isErr {
		t.Fatalf("get_document mcpw_doc_rich failed: %+v", richRead)
	}
	richETag := richRead["etag"].(string)
	_, isErr, sc = callTool(editorRWToken, "update_document_draft", map[string]any{
		"documentId": "mcpw_doc_rich",
		"etag":       richETag,
		"markdown":   "# Overwritten without confirm",
	})
	if !isErr || sc["code"] != "LOSSY_OVERWRITE_REQUIRES_CONFIRMATION" {
		t.Fatalf("expected LOSSY_OVERWRITE_REQUIRES_CONFIRMATION, got isErr=%v %+v", isErr, sc)
	}
	lossyDetails := sc["details"].(map[string]any)["lossyBlocks"].([]any)
	if len(lossyDetails) != 4 {
		t.Fatalf("expected 4 lossyBlocks in details, got %+v", lossyDetails)
	}
	// Verify WorkingCopy was NOT mutated when blocked.
	_, isErr, richReadAfterBlock := callTool(editorRWToken, "get_document", map[string]any{"documentId": "mcpw_doc_rich"})
	if isErr || richReadAfterBlock["etag"] != richETag {
		t.Fatalf("blocked lossy overwrite changed ETag! before=%s after=%v", richETag, richReadAfterBlock["etag"])
	}

	// Explicit confirmation succeeds.
	_, isErr, updatedRich := callTool(editorRWToken, "update_document_draft", map[string]any{
		"documentId":            "mcpw_doc_rich",
		"etag":                  richETag,
		"markdown":              "# Confirmed Overwrite\n\nReplaced via MCP.",
		"title":                 "Confirmed Overwrite",
		"confirmLossyOverwrite": true,
	})
	if isErr {
		t.Fatalf("confirmLossyOverwrite=true failed: %+v", updatedRich)
	}
	if updatedRich["etag"] == richETag || len(updatedRich["overwrittenRichBlocks"].([]any)) != 4 {
		t.Fatalf("unexpected update_document_draft confirmed result: %+v", updatedRich)
	}

	// Viewer cannot update; archived space/project cannot update.
	_, isErr, sc = callTool(viewerRWToken, "update_document_draft", map[string]any{
		"documentId": createdDocID, "etag": createdDocETag, "markdown": "# Viewer Hack",
	})
	if !isErr || sc["code"] != "FORBIDDEN" {
		t.Fatalf("viewer update_document_draft expected FORBIDDEN, got isErr=%v %+v", isErr, sc)
	}
	_, isErr, sc = callTool(editorRWToken, "update_document_draft", map[string]any{
		"documentId": "mcpw_doc_arch_space", "etag": `"any"`, "markdown": "# Arch",
	})
	if !isErr || sc["code"] != "ARCHIVED" {
		t.Fatalf("archived space update_document_draft expected ARCHIVED, got isErr=%v %+v", isErr, sc)
	}

	// 5. add_document_annotation: viewer+ allowed, thread reply allowed, WorkingCopy ETag UNCHANGED, @mention permission enforced, custom doc masked NOT_FOUND.
	_, isErr, docBeforeAnn := callTool(editorRWToken, "get_document", map[string]any{"documentId": createdDocID})
	if isErr {
		t.Fatalf("get_document before annotation failed: %+v", docBeforeAnn)
	}
	etagBeforeAnn := docBeforeAnn["etag"].(string)

	// Viewer creates new open thread on createdDocID.
	_, isErr, annCreated := callTool(viewerRWToken, "add_document_annotation", map[string]any{
		"documentId": createdDocID,
		"body":       "Viewer suggests clarifying step 1.",
		"quote":      "Hello MCP world.",
	})
	if isErr || annCreated["status"] != "open" || annCreated["threadId"] == "" || annCreated["commentId"] == "" {
		t.Fatalf("viewer add_document_annotation failed: isErr=%v %+v", isErr, annCreated)
	}
	threadID := annCreated["threadId"].(string)

	// Editor replies to existing threadId.
	_, isErr, annReply := callTool(editorRWToken, "add_document_annotation", map[string]any{
		"documentId":       createdDocID,
		"threadId":         threadID,
		"body":             "Thanks, I will expand step 1.",
		"mentionedUserIds": []string{"mcpw_u_viewer"},
	})
	if isErr || annReply["threadId"] != threadID || annReply["commentId"] == "" {
		t.Fatalf("editor reply add_document_annotation failed: isErr=%v %+v", isErr, annReply)
	}

	// WorkingCopy ETag MUST be unchanged!
	_, isErr, docAfterAnn := callTool(editorRWToken, "get_document", map[string]any{"documentId": createdDocID})
	if isErr || docAfterAnn["etag"] != etagBeforeAnn {
		t.Fatalf("annotation changed WorkingCopy ETag! before=%s after=%v", etagBeforeAnn, docAfterAnn["etag"])
	}

	// Viewer cannot annotate invisible custom doc (NOT_FOUND mask).
	_, isErr, sc = callTool(viewerRWToken, "add_document_annotation", map[string]any{
		"documentId": "mcpw_doc_secret",
		"body":       "Probing secret doc.",
	})
	if !isErr || sc["code"] != "NOT_FOUND" {
		t.Fatalf("viewer on custom doc expected NOT_FOUND mask, got isErr=%v %+v", isErr, sc)
	}

	// @mention of user who cannot read mcpw_doc_secret must be rejected FORBIDDEN.
	_, isErr, sc = callTool(adminRWToken, "add_document_annotation", map[string]any{
		"documentId":       "mcpw_doc_secret",
		"body":             "Ping outsider on secret doc.",
		"mentionedUserIds": []string{"mcpw_u_outsider"},
	})
	if !isErr || sc["code"] != "FORBIDDEN" {
		t.Fatalf("forbidden @mention expected FORBIDDEN, got isErr=%v %+v", isErr, sc)
	}

	// Archived space annotation blocked with ARCHIVED.
	_, isErr, sc = callTool(editorRWToken, "add_document_annotation", map[string]any{
		"documentId": "mcpw_doc_arch_space",
		"body":       "Blocked on archived space.",
	})
	if !isErr || sc["code"] != "ARCHIVED" {
		t.Fatalf("archived annotation expected ARCHIVED, got isErr=%v %+v", isErr, sc)
	}

	// 6. submit_document_for_review: stale ETag -> PRECONDITION_FAILED; valid ETag -> exact Revision + in_review (never approved).
	_, isErr, sc = callTool(viewerRWToken, "submit_document_for_review", map[string]any{
		"documentId": createdDocID, "etag": createdDocETag,
	})
	if !isErr || sc["code"] != "FORBIDDEN" {
		t.Fatalf("viewer submit_document_for_review expected FORBIDDEN, got isErr=%v %+v", isErr, sc)
	}
	_, isErr, sc = callTool(editorRWToken, "submit_document_for_review", map[string]any{
		"documentId": createdDocID, "etag": `"stale"`,
	})
	if !isErr || sc["code"] != "PRECONDITION_FAILED" || sc["details"].(map[string]any)["currentEtag"] != createdDocETag {
		t.Fatalf("stale submit_document_for_review expected PRECONDITION_FAILED, got isErr=%v %+v", isErr, sc)
	}
	_, isErr, submittedDoc := callTool(editorRWToken, "submit_document_for_review", map[string]any{
		"documentId": createdDocID,
		"etag":       createdDocETag,
		"note":       "Ready for human editorial review",
	})
	if isErr || submittedDoc["editorialState"] != "in_review" || int(submittedDoc["revision"].(float64)) != 1 {
		t.Fatalf("submit_document_for_review failed: isErr=%v %+v", isErr, submittedDoc)
	}
	if state := scalar(`SELECT editorial_state::text || '|' || COALESCE(approved_revision::text,'null') FROM document_variants WHERE document_id=$1 AND locale='en-US'`, createdDocID); state != "in_review|null" {
		t.Fatalf("document variant state = %q, want in_review|null (must never auto-approve)", state)
	}

	// 7. upsert_faq_draft + submit_faq_for_review: create, rich-block protection, update, submit_for_review.
	_, isErr, sc = callTool(viewerRWToken, "upsert_faq_draft", map[string]any{
		"projectId": "mcpw_p1", "question": "Viewer FAQ?", "answerMarkdown": "No",
	})
	if !isErr || sc["code"] != "FORBIDDEN" {
		t.Fatalf("viewer upsert_faq_draft expected FORBIDDEN, got isErr=%v %+v", isErr, sc)
	}
	_, isErr, sc = callTool(editorRWToken, "upsert_faq_draft", map[string]any{
		"projectId": "mcpw_p_arch", "question": "Arch FAQ?", "answerMarkdown": "No",
	})
	if !isErr || sc["code"] != "ARCHIVED" {
		t.Fatalf("archived upsert_faq_draft expected ARCHIVED, got isErr=%v %+v", isErr, sc)
	}

	_, isErr, createdFaq := callTool(editorRWToken, "upsert_faq_draft", map[string]any{
		"projectId":      "mcpw_p1",
		"question":       "How do I connect MCP?",
		"answerMarkdown": "Use a **Bearer** API token on `/mcp/v1`.",
		"audience":       "public",
	})
	if isErr || createdFaq["created"] != true || createdFaq["faqId"] == "" || createdFaq["etag"] == "" {
		t.Fatalf("create upsert_faq_draft failed: isErr=%v %+v", isErr, createdFaq)
	}
	createdFaqID := createdFaq["faqId"].(string)
	createdFaqETag := createdFaq["etag"].(string)

	// Rich FAQ overwrite protection + stale ETag.
	_, isErr, richFaqRead := callTool(editorRWToken, "get_faq", map[string]any{"faqId": "mcpw_faq_rich"})
	if isErr {
		t.Fatalf("get_faq mcpw_faq_rich failed: %+v", richFaqRead)
	}
	richFaqETag := richFaqRead["etag"].(string)

	_, isErr, sc = callTool(editorRWToken, "upsert_faq_draft", map[string]any{
		"projectId":      "mcpw_p1",
		"faqId":          "mcpw_faq_rich",
		"etag":           `"stale-faq-etag"`,
		"question":       "Rich FAQ?",
		"answerMarkdown": "Plain overwrite",
	})
	if !isErr || sc["code"] != "PRECONDITION_FAILED" || sc["details"].(map[string]any)["currentEtag"] != richFaqETag {
		t.Fatalf("stale upsert_faq_draft expected PRECONDITION_FAILED, got isErr=%v %+v", isErr, sc)
	}
	_, isErr, sc = callTool(editorRWToken, "upsert_faq_draft", map[string]any{
		"projectId":      "mcpw_p1",
		"faqId":          "mcpw_faq_rich",
		"etag":           richFaqETag,
		"question":       "Rich FAQ?",
		"answerMarkdown": "Plain overwrite",
	})
	if !isErr || sc["code"] != "LOSSY_OVERWRITE_REQUIRES_CONFIRMATION" {
		t.Fatalf("rich FAQ overwrite expected LOSSY_OVERWRITE_REQUIRES_CONFIRMATION, got isErr=%v %+v", isErr, sc)
	}
	_, isErr, updatedRichFaq := callTool(editorRWToken, "upsert_faq_draft", map[string]any{
		"projectId":             "mcpw_p1",
		"faqId":                 "mcpw_faq_rich",
		"etag":                  richFaqETag,
		"question":              "Rich FAQ Updated?",
		"answerMarkdown":        "Confirmed plain overwrite.",
		"confirmLossyOverwrite": true,
	})
	if isErr || updatedRichFaq["created"] != false || len(updatedRichFaq["overwrittenRichBlocks"].([]any)) != 1 {
		t.Fatalf("confirmed upsert_faq_draft failed: isErr=%v %+v", isErr, updatedRichFaq)
	}

	// submit_faq_for_review: viewer forbidden, stale ETag -> PRECONDITION_FAILED, editor -> in_review.
	_, isErr, sc = callTool(viewerRWToken, "submit_faq_for_review", map[string]any{
		"faqId": createdFaqID, "etag": createdFaqETag,
	})
	if !isErr || sc["code"] != "FORBIDDEN" {
		t.Fatalf("viewer submit_faq_for_review expected FORBIDDEN, got isErr=%v %+v", isErr, sc)
	}
	_, isErr, sc = callTool(editorRWToken, "submit_faq_for_review", map[string]any{
		"faqId": createdFaqID, "etag": `"stale"`,
	})
	if !isErr || sc["code"] != "PRECONDITION_FAILED" || sc["details"].(map[string]any)["currentEtag"] != createdFaqETag {
		t.Fatalf("stale submit_faq_for_review expected PRECONDITION_FAILED, got isErr=%v %+v", isErr, sc)
	}
	_, isErr, submittedFaq := callTool(editorRWToken, "submit_faq_for_review", map[string]any{
		"faqId": createdFaqID,
		"etag":  createdFaqETag,
		"note":  "Please review FAQ",
	})
	if isErr || submittedFaq["editorialState"] != "in_review" || int(submittedFaq["revision"].(float64)) != 1 {
		t.Fatalf("submit_faq_for_review failed: isErr=%v %+v", isErr, submittedFaq)
	}
	if state := scalar(`SELECT editorial_state::text || '|' || COALESCE(approved_revision::text,'null') FROM faq_variants WHERE faq_id=$1 AND locale='en-US'`, createdFaqID); state != "in_review|null" {
		t.Fatalf("faq variant state = %q, want in_review|null", state)
	}

	// 8. Verify real core_change_audit & outbox_events + search projection trigger admission.
	expectedOps := []string{
		"mcp.create_document_draft",
		"mcp.update_document_draft",
		"mcp.submit_document_for_review",
		"mcp.upsert_faq_draft",
		"mcp.submit_faq_for_review",
	}
	for _, op := range expectedOps {
		n := count(`SELECT count(*) FROM core_change_audit a JOIN outbox_events e ON e.id=a.event_id WHERE a.project_id='mcpw_p1' AND a.actor_id='mcpw_u_editor' AND a.operation=$1 AND e.event_type='core.change.v1' AND e.payload->>'operation'=$1`, op)
		if n == 0 {
			t.Fatalf("missing core_change_audit / outbox_events pair for operation %q", op)
		}
	}
	if n := count(`SELECT count(*) FROM core_change_audit WHERE operation='mcp.add_document_annotation'`); n != 0 {
		t.Fatalf("add_document_annotation must not emit core_change_audit rows (ADR-062), got %d", n)
	}

	rows, err := pool.Query(ctx, `SELECT payload->'target'->>'kind', payload->>'operation' FROM outbox_events WHERE project_id='mcpw_p1' AND payload->>'operation' LIKE 'mcp.%'`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	admittedCount := 0
	var seenKinds []string
	for rows.Next() {
		var kind, op string
		if e := rows.Scan(&kind, &op); e != nil {
			t.Fatal(e)
		}
		seenKinds = append(seenKinds, kind+":"+op)
		if search.AdmittedTrigger(kind, op) {
			admittedCount++
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if admittedCount == 0 || !slices.Contains(seenKinds, "document_working_copy:mcp.update_document_draft") || !slices.Contains(seenKinds, "faq_working_copy:mcp.upsert_faq_draft") {
		t.Fatalf("expected admitted admin search projection triggers for MCP writes, got admitted=%d seen=%v", admittedCount, seenKinds)
	}
}
