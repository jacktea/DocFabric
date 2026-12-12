package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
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

type stubAdminSearchClient struct {
	lastAdminParams *search.SearchQueryParams
	readerCalled    bool
	hits            []search.AdminSearchResultHit
}

func (s *stubAdminSearchClient) SearchAdmin(_ context.Context, params search.SearchQueryParams) (*search.AdminSearchResult, error) {
	cp := params
	s.lastAdminParams = &cp
	return &search.AdminSearchResult{
		Hits:               s.hits,
		EstimatedTotalHits: len(s.hits),
		FacetDistribution: map[string]map[string]int{
			"kind":           {"document": len(s.hits)},
			"editorialState": {"draft": len(s.hits)},
		},
	}, nil
}

func (s *stubAdminSearchClient) SearchReader(context.Context, search.SearchQueryParams) (*search.ReaderSearchResult, error) {
	s.readerCalled = true
	return nil, errors.New("SearchReader must never be called from /mcp/v1")
}

func TestAdminMCPReadOnlyEndpointIntegration(t *testing.T) {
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

	hashOf := func(raw string) string {
		sum := sha256.Sum256([]byte(raw))
		return hex.EncodeToString(sum[:])
	}

	adminToken := "mcp_admin_rw_" + strings.Repeat("a", 32)
	adminROToken := "mcp_admin_ro_" + strings.Repeat("b", 32)
	viewerToken := "mcp_viewer_rw_" + strings.Repeat("c", 32)
	editorToken := "mcp_editor_rw_" + strings.Repeat("d", 32)
	org2Token := "mcp_org2_rw_" + strings.Repeat("e", 32)
	mustChangeToken := "mcp_temp_pw_" + strings.Repeat("f", 32)
	revokedToken := "mcp_revoked_" + strings.Repeat("g", 32)
	sessionCookie := "mcp_cookie_sess_" + strings.Repeat("h", 32)

	exec(`
		INSERT INTO organizations(id, name) VALUES
			('mcpr_org1', 'MCP Read Org 1'),
			('mcpr_org2', 'MCP Read Org 2');
		INSERT INTO users(id, display_name, status, must_change_password) VALUES
			('mcpr_u_admin', 'Admin User', 'active', false),
			('mcpr_u_editor', 'Editor User', 'active', false),
			('mcpr_u_viewer', 'Viewer User', 'active', false),
			('mcpr_u_org2', 'Org2 Admin', 'active', false),
			('mcpr_u_temp', 'Temp Password User', 'active', true);
		INSERT INTO organization_memberships(organization_id, user_id, role) VALUES
			('mcpr_org1', 'mcpr_u_admin', 'administrator'),
			('mcpr_org1', 'mcpr_u_editor', 'editor'),
			('mcpr_org1', 'mcpr_u_viewer', 'viewer'),
			('mcpr_org1', 'mcpr_u_temp', 'administrator'),
			('mcpr_org2', 'mcpr_u_org2', 'administrator');
		INSERT INTO projects(id, organization_id, name, default_locale, lifecycle, metadata_version) VALUES
			('mcpr_p1', 'mcpr_org1', 'Active Docs Project', 'en-US', 'active', 'pv1'),
			('mcpr_p_arch', 'mcpr_org1', 'Archived Docs Project', 'en-US', 'archived', 'pv2'),
			('mcpr_p2', 'mcpr_org2', 'Foreign Org Project', 'en-US', 'active', 'pv3');
		INSERT INTO project_memberships(project_id, user_id, role) VALUES
			('mcpr_p1', 'mcpr_u_admin', 'administrator'),
			('mcpr_p1', 'mcpr_u_editor', 'editor'),
			('mcpr_p1', 'mcpr_u_viewer', 'viewer'),
			('mcpr_p_arch', 'mcpr_u_admin', 'administrator'),
			('mcpr_p2', 'mcpr_u_org2', 'administrator');
		INSERT INTO spaces(id, project_id, name, slug, default_locale, permission_mode, lifecycle, metadata_version) VALUES
			('mcpr_s_pub', 'mcpr_p1', 'Public Space', 'public-space', 'en-US', 'inherit', 'active', 'sv1'),
			('mcpr_s_priv', 'mcpr_p1', 'Restricted Space', 'restricted-space', 'en-US', 'restricted', 'active', 'sv2'),
			('mcpr_s_arch', 'mcpr_p_arch', 'Archived Space', 'archived-space', 'en-US', 'inherit', 'archived', 'sv3');
		INSERT INTO space_role_grants(space_id, user_id, role) VALUES
			('mcpr_s_priv', 'mcpr_u_editor', 'editor');
	`)
	exec(`INSERT INTO auth_sessions(id, organization_id, user_id, provider_id, token_hash, expires_at, auth_method)
		VALUES ('mcpr_sess1', 'mcpr_org1', 'mcpr_u_admin', NULL, $1, clock_timestamp() + interval '1 day', 'password')`, hashOf(sessionCookie))
	exec(`INSERT INTO identity_credentials(token_hash, id, user_id, organization_id, name, token_prefix, created_by, expires_at, access_scope) VALUES
		($1, 'tok_mcpr_admin_rw', 'mcpr_u_admin', 'mcpr_org1', 'Admin RW', 'McprAdRW', 'mcpr_u_admin', clock_timestamp() + interval '1 day', 'read_write'),
		($2, 'tok_mcpr_admin_ro', 'mcpr_u_admin', 'mcpr_org1', 'Admin RO', 'McprAdRO', 'mcpr_u_admin', clock_timestamp() + interval '1 day', 'read_only'),
		($3, 'tok_mcpr_viewer_rw', 'mcpr_u_viewer', 'mcpr_org1', 'Viewer RW', 'McprVwRW', 'mcpr_u_admin', clock_timestamp() + interval '1 day', 'read_write'),
		($4, 'tok_mcpr_editor_rw', 'mcpr_u_editor', 'mcpr_org1', 'Editor RW', 'McprEdRW', 'mcpr_u_admin', clock_timestamp() + interval '1 day', 'read_write'),
		($5, 'tok_mcpr_org2_rw', 'mcpr_u_org2', 'mcpr_org2', 'Org2 RW', 'McprO2RW', 'mcpr_u_org2', clock_timestamp() + interval '1 day', 'read_write'),
		($6, 'tok_mcpr_temp_rw', 'mcpr_u_temp', 'mcpr_org1', 'Temp PW', 'McprTemp', 'mcpr_u_admin', clock_timestamp() + interval '1 day', 'read_write')`,
		hashOf(adminToken), hashOf(adminROToken), hashOf(viewerToken), hashOf(editorToken), hashOf(org2Token), hashOf(mustChangeToken))
	exec(`INSERT INTO identity_credentials(token_hash, id, user_id, organization_id, name, token_prefix, created_by, expires_at, revoked_at, access_scope)
		VALUES ($1, 'tok_mcpr_revoked', 'mcpr_u_admin', 'mcpr_org1', 'Revoked', 'McprRev1', 'mcpr_u_admin', clock_timestamp() + interval '1 day', clock_timestamp(), 'read_only')`,
		hashOf(revokedToken))

	// Seed documents (including rich blocks: drawingBlock, snippetRef, documentRef, apiRef; custom-restricted parent; archived doc),
	// annotations, FAQs (referencing readable & unreadable docs), and API definition + revision.
	richKDoc := `{
		"type":"document","schema":"kdoc","version":1,
		"content":[
			{"type":"heading","id":"h1","attrs":{"level":1},"content":[{"type":"text","text":"Architecture Overview"}]},
			{"type":"paragraph","id":"p1","content":[{"type":"text","text":"See the diagram below."}]},
			{"type":"drawingBlock","id":"drw_blk1","attrs":{"drawingId":"mcpr_drw1","version":1,"title":"System Diagram"}},
			{"type":"snippetRef","id":"snp_blk1","attrs":{"snippetId":"mcpr_snp1","revision":1}},
			{"type":"documentRef","id":"dref_blk1","attrs":{"documentId":"mcpr_doc_child","blockId":"h_child"}},
			{"type":"apiRef","id":"api_blk1","attrs":{"apiDefinitionId":"mcpr_api1","operationId":"getItem"}}
		]
	}`
	childKDoc := `{"type":"document","schema":"kdoc","version":1,"content":[{"type":"heading","id":"h_child","attrs":{"level":2},"content":[{"type":"text","text":"Child Guide"}]},{"type":"paragraph","id":"p_child","content":[{"type":"text","text":"Readable child content."}]}]}`
	faqAnswerKDoc := `{"type":"document","schema":"kdoc","version":1,"content":[{"type":"paragraph","id":"fp1","content":[{"type":"text","text":"Answer paragraph referencing docs."}]},{"type":"documentRef","id":"fdref_vis","attrs":{"documentId":"mcpr_doc_child","blockId":"h_child"}},{"type":"documentRef","id":"fdref_sec","attrs":{"documentId":"mcpr_doc_secret","blockId":"p_sec"}}]}`
	secretKDoc := `{"type":"document","schema":"kdoc","version":1,"content":[{"type":"paragraph","id":"p_sec","content":[{"type":"text","text":"Top secret content."}]}]}`
	archKDoc := `{"type":"document","schema":"kdoc","version":1,"content":[{"type":"paragraph","id":"p_arch","content":[{"type":"text","text":"Archived handbook."}]}]}`

	exec(`
		INSERT INTO documents(id, project_id, space_id, owner_user_id, slug, permission_mode, metadata_version) VALUES
			('mcpr_doc_rich', 'mcpr_p1', 'mcpr_s_pub', 'mcpr_u_admin', 'arch-overview', 'inherit', 'dv1'),
			('mcpr_doc_secret', 'mcpr_p1', 'mcpr_s_pub', 'mcpr_u_admin', 'secret-parent', 'custom', 'dv2'),
			('mcpr_doc_child', 'mcpr_p1', 'mcpr_s_pub', 'mcpr_u_admin', 'child-guide', 'inherit', 'dv3'),
			('mcpr_doc_priv', 'mcpr_p1', 'mcpr_s_priv', 'mcpr_u_editor', 'priv-doc', 'inherit', 'dv4'),
			('mcpr_doc_arch', 'mcpr_p_arch', 'mcpr_s_arch', 'mcpr_u_admin', 'arch-doc', 'inherit', 'dv5');
		INSERT INTO document_role_grants(document_id, user_id, role) VALUES
			('mcpr_doc_secret', 'mcpr_u_editor', 'editor');
		INSERT INTO space_nodes(id, space_id, kind, parent_node_id, position, document_id, metadata_version) VALUES
			('mcpr_doc_rich', 'mcpr_s_pub', 'document', NULL, 1, 'mcpr_doc_rich', 'nv1'),
			('mcpr_doc_secret', 'mcpr_s_pub', 'document', NULL, 2, 'mcpr_doc_secret', 'nv2'),
			('mcpr_doc_child', 'mcpr_s_pub', 'document', 'mcpr_doc_secret', 1, 'mcpr_doc_child', 'nv3'),
			('mcpr_doc_priv', 'mcpr_s_priv', 'document', NULL, 1, 'mcpr_doc_priv', 'nv4'),
			('mcpr_doc_arch', 'mcpr_s_arch', 'document', NULL, 1, 'mcpr_doc_arch', 'nv5');
		INSERT INTO document_variants(document_id, locale, editorial_state, approved_revision) VALUES
			('mcpr_doc_rich', 'en-US', 'draft', NULL),
			('mcpr_doc_secret', 'en-US', 'draft', NULL),
			('mcpr_doc_child', 'en-US', 'draft', NULL),
			('mcpr_doc_priv', 'en-US', 'draft', NULL),
			('mcpr_doc_arch', 'en-US', 'draft', NULL);
	`)
	exec(`INSERT INTO document_working_copies(document_id, locale, version, title, audience, body) VALUES
		('mcpr_doc_rich', 'en-US', 'wcv_rich_1', 'Architecture Overview', 'Internal', $1::jsonb),
		('mcpr_doc_secret', 'en-US', 'wcv_sec_1', 'Secret Parent', 'Private', $2::jsonb),
		('mcpr_doc_child', 'en-US', 'wcv_child_1', 'Child Guide', 'Public', $3::jsonb),
		('mcpr_doc_priv', 'en-US', 'wcv_priv_1', 'Private Space Doc', 'Internal', $3::jsonb),
		('mcpr_doc_arch', 'en-US', 'wcv_arch_1', 'Archived Doc', 'Public', $4::jsonb)`, richKDoc, secretKDoc, childKDoc, archKDoc)
	exec(`INSERT INTO document_revisions(document_id, locale, revision_no, source_working_copy_version, title, audience, body) VALUES
		('mcpr_doc_child', 'en-US', 1, 'wcv_child_1', 'Child Guide', 'Public', $1::jsonb),
		('mcpr_doc_arch', 'en-US', 1, 'wcv_arch_1', 'Archived Doc', 'Public', $2::jsonb)`, childKDoc, archKDoc)
	exec(`UPDATE document_variants SET editorial_state='approved', approved_revision=1 WHERE document_id IN ('mcpr_doc_child', 'mcpr_doc_arch')`)

	// Annotation thread + comment on mcpr_doc_rich.
	exec(`
		INSERT INTO document_annotation_threads(id, organization_id, project_id, document_id, locale, status, created_by_user_id, anchor_kind, anchor_payload, anchor_context, comment_count, metadata_version)
		VALUES ('mcpr_th1', 'mcpr_org1', 'mcpr_p1', 'mcpr_doc_rich', 'en-US', 'open', 'mcpr_u_editor', 'block', '{"blockId":"p1"}'::jsonb, '{"excerpt":"See the diagram"}'::jsonb, 1, 'thm1');
		INSERT INTO document_annotation_comments(id, thread_id, organization_id, project_id, document_id, author_user_id, is_root, body, metadata_version)
		VALUES ('mcpr_cm1', 'mcpr_th1', 'mcpr_org1', 'mcpr_p1', 'mcpr_doc_rich', 'mcpr_u_editor', true, 'Please clarify component A.', 'cmm1');
	`)

	// FAQ + category + API definition + revision.
	openAPISpec := `{
		"openapi":"3.1.0",
		"info":{"title":"Items API","version":"1.2.0"},
		"paths":{
			"/items/{id}":{
				"get":{
					"operationId":"getItem",
					"summary":"Fetch item by ID",
					"responses":{"200":{"description":"OK"}}
				}
			}
		}
	}`
	exec(`
		INSERT INTO faq_categories(id, project_id, name, sort_order, lifecycle, metadata_version)
		VALUES ('mcpr_cat1', 'mcpr_p1', 'General', 1, 'active', 'catm1');
		INSERT INTO faqs(id, project_id, metadata_version) VALUES ('mcpr_faq1', 'mcpr_p1', 'fm1');
		INSERT INTO faq_variants(faq_id, locale, editorial_state) VALUES ('mcpr_faq1', 'en-US', 'draft');
		INSERT INTO api_definitions(id, project_id, slug, name, description, lifecycle, metadata_version)
		VALUES ('mcpr_api1', 'mcpr_p1', 'items-api', 'Items API', 'Manage items', 'active', 'apim1');
	`)
	exec(`INSERT INTO faq_working_copies(faq_id, locale, version, question, audience, answer)
		VALUES ('mcpr_faq1', 'en-US', 'fwcv1', 'How do items work?', 'Public', $1::jsonb)`, faqAnswerKDoc)
	exec(`INSERT INTO faq_category_assignments(faq_id, category_id) VALUES ('mcpr_faq1', 'mcpr_cat1')`)
	exec(`INSERT INTO api_definition_revisions(api_definition_id, revision_no, api_version, openapi_version, source_format, document, byte_size, sha256, stats, validation, imported_by)
		VALUES ('mcpr_api1', 1, '1.2.0', '3.1.0', 'json', $1, $2, $3, '{"pathCount":1,"operationCount":1,"tagCount":0,"schemaCount":0,"warningCount":0}'::jsonb, '{"state":"valid","issues":[]}'::jsonb, 'mcpr_u_admin')`, openAPISpec, len(openAPISpec), hashOf(openAPISpec))

	searchStub := &stubAdminSearchClient{
		hits: []search.AdminSearchResultHit{
			{
				AdminSearchHit: search.AdminSearchHit{
					AdminDocument: search.AdminDocument{
						IndexID:        "doc:mcpr_doc_rich:en-US",
						DocumentKey:    "mcpr_doc_rich",
						Kind:           "document",
						ProjectID:      "mcpr_p1",
						SpaceID:        "mcpr_s_pub",
						DocumentID:     "mcpr_doc_rich",
						Locale:         "en-US",
						EditorialState: "draft",
						Title:          "Architecture Overview",
						BodyText:       "See the diagram below.",
						Audience:       "Internal",
					},
				},
			},
		},
	}

	coreAPI := core.New(pool).WithSearch(searchStub)
	srv := httptest.NewServer(NewRouter(pool, coreAPI))
	defer srv.Close()

	doMCP := func(method string, token string, cookie string, body any) (*http.Response, map[string]any, string) {
		t.Helper()
		var reader io.Reader
		if body != nil {
			raw, e := json.Marshal(body)
			if e != nil {
				t.Fatal(e)
			}
			reader = bytes.NewReader(raw)
		}
		req, e := http.NewRequest(method, srv.URL+"/mcp/v1", reader)
		if e != nil {
			t.Fatal(e)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: "docfabric_session", Value: cookie})
		}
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
		resp, decoded, raw := doMCP(http.MethodPost, token, "", map[string]any{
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

	// 1. Auth checks: cookie-only 401, revoked 401, must_change_password 403, no CORS wildcard.
	respCookie, _, rawCookie := doMCP(http.MethodPost, "", sessionCookie, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"})
	if respCookie.StatusCode != http.StatusUnauthorized || respCookie.Header.Get("WWW-Authenticate") != "Bearer" {
		t.Fatalf("cookie-only expected 401 + Bearer, got %d (%v) %s", respCookie.StatusCode, respCookie.Header.Get("WWW-Authenticate"), rawCookie)
	}
	if respCookie.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("unexpected CORS header on /mcp/v1: %q", respCookie.Header.Get("Access-Control-Allow-Origin"))
	}

	respRevoked, _, _ := doMCP(http.MethodPost, revokedToken, "", map[string]any{"jsonrpc": "2.0", "id": 2, "method": "ping"})
	if respRevoked.StatusCode != http.StatusUnauthorized || respRevoked.Header.Get("WWW-Authenticate") != "Bearer" {
		t.Fatalf("revoked token expected 401 + Bearer, got %d", respRevoked.StatusCode)
	}

	respTemp, tempBody, rawTemp := doMCP(http.MethodPost, mustChangeToken, "", map[string]any{"jsonrpc": "2.0", "id": 3, "method": "ping"})
	if respTemp.StatusCode != http.StatusForbidden || tempBody["code"] != "PASSWORD_CHANGE_REQUIRED" {
		t.Fatalf("must_change_password expected 403 PASSWORD_CHANGE_REQUIRED, got %d %s", respTemp.StatusCode, rawTemp)
	}

	// 2. initialize (includes tree-modeling instructions) + tools/list (read_only exposes exact 14 read-only tools) + resources/list -> -32601.
	respInit, initBody, rawInit := doMCP(http.MethodPost, adminROToken, "", map[string]any{
		"jsonrpc": "2.0",
		"id":      "init-1",
		"method":  "initialize",
		"params":  map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "test", "version": "1.0"}},
	})
	if respInit.StatusCode != http.StatusOK || initBody["result"].(map[string]any)["protocolVersion"] != "2025-06-18" {
		t.Fatalf("initialize failed: %d %s", respInit.StatusCode, rawInit)
	}
	if instr, _ := initBody["result"].(map[string]any)["instructions"].(string); !strings.Contains(instr, "Document-under-Document") || !strings.Contains(instr, "NEVER create a folder under a 'document'") {
		t.Fatalf("initialize missing expected instructions, got %q", instr)
	}

	_, resListBody, rawResList := doMCP(http.MethodPost, adminROToken, "", map[string]any{"jsonrpc": "2.0", "id": "rl", "method": "resources/list"})
	if int(resListBody["error"].(map[string]any)["code"].(float64)) != -32601 {
		t.Fatalf("resources/list expected -32601, got %s", rawResList)
	}

	_, listBody, rawList := doMCP(http.MethodPost, adminROToken, "", map[string]any{"jsonrpc": "2.0", "id": "tl", "method": "tools/list"})
	toolDefs := listBody["result"].(map[string]any)["tools"].([]any)
	if len(toolDefs) != 14 {
		t.Fatalf("expected 14 read-only tools, got %d (%s)", len(toolDefs), rawList)
	}

	// 3. list_projects: org1 token sees only mcpr_org1 projects (never mcpr_p2).
	_, isErr, projList := callTool(adminROToken, "list_projects", map[string]any{})
	if isErr {
		t.Fatalf("list_projects failed: %+v", projList)
	}
	projItems := projList["items"].([]any)
	projIDs := make([]string, 0, len(projItems))
	for _, it := range projItems {
		projIDs = append(projIDs, it.(map[string]any)["projectId"].(string))
	}
	if !slices.Contains(projIDs, "mcpr_p1") || !slices.Contains(projIDs, "mcpr_p_arch") || slices.Contains(projIDs, "mcpr_p2") {
		t.Fatalf("unexpected list_projects IDs: %v", projIDs)
	}

	// 4. list_spaces: viewer sees only mcpr_s_pub; editor sees both mcpr_s_pub & mcpr_s_priv; org2 cross-org masked NOT_FOUND.
	_, isErr, viewerSpaces := callTool(viewerToken, "list_spaces", map[string]any{"projectId": "mcpr_p1"})
	if isErr {
		t.Fatalf("viewer list_spaces failed: %+v", viewerSpaces)
	}
	if len(viewerSpaces["items"].([]any)) != 1 || viewerSpaces["items"].([]any)[0].(map[string]any)["spaceId"] != "mcpr_s_pub" {
		t.Fatalf("viewer should see only mcpr_s_pub, got %+v", viewerSpaces)
	}
	_, isErr, editorSpaces := callTool(editorToken, "list_spaces", map[string]any{"projectId": "mcpr_p1"})
	if isErr || len(editorSpaces["items"].([]any)) != 2 {
		t.Fatalf("editor expected 2 spaces, got %+v", editorSpaces)
	}
	_, isErr, crossOrgSpaces := callTool(org2Token, "list_spaces", map[string]any{"projectId": "mcpr_p1"})
	if !isErr || crossOrgSpaces["code"] != "NOT_FOUND" {
		t.Fatalf("cross-org list_spaces expected NOT_FOUND, got isErr=%v %+v", isErr, crossOrgSpaces)
	}

	// 5. get_space_tree: viewer omits mcpr_doc_secret and lifts mcpr_doc_child to root!
	_, isErr, tree := callTool(viewerToken, "get_space_tree", map[string]any{"spaceId": "mcpr_s_pub"})
	if isErr {
		t.Fatalf("get_space_tree failed: %+v", tree)
	}
	treeNodes := tree["nodes"].([]any)
	nodeIDs := make([]string, 0, len(treeNodes))
	for _, n := range treeNodes {
		nm := n.(map[string]any)
		nodeIDs = append(nodeIDs, nm["nodeId"].(string))
		if nm["nodeId"] == "mcpr_doc_child" && nm["parentNodeId"] != nil {
			t.Fatalf("expected lifted mcpr_doc_child to have nil parentNodeId, got %v", nm["parentNodeId"])
		}
	}
	if slices.Contains(nodeIDs, "mcpr_doc_secret") || !slices.Contains(nodeIDs, "mcpr_doc_child") {
		t.Fatalf("RBAC tree leak or missing lifted child: %v", nodeIDs)
	}
	_, isErr, privTree := callTool(viewerToken, "get_space_tree", map[string]any{"spaceId": "mcpr_s_priv"})
	if !isErr || privTree["code"] != "NOT_FOUND" {
		t.Fatalf("viewer on restricted space expected NOT_FOUND mask, got isErr=%v %+v", isErr, privTree)
	}

	// 6. search_admin: uses physically isolated admin index and trims forbidden spaces/custom docs.
	_, isErr, searchRes := callTool(viewerToken, "search_admin", map[string]any{"projectId": "mcpr_p1", "query": "diagram"})
	if isErr {
		t.Fatalf("search_admin failed: %+v", searchRes)
	}
	if searchStub.readerCalled || searchStub.lastAdminParams == nil {
		t.Fatal("expected SearchAdmin to be called and SearchReader never called")
	}
	if !strings.Contains(searchStub.lastAdminParams.Filter, "mcpr_doc_secret") || strings.Contains(searchStub.lastAdminParams.Filter, "mcpr_s_priv") {
		t.Fatalf("expected filter to exclude mcpr_doc_secret and omit mcpr_s_priv, got %q", searchStub.lastAdminParams.Filter)
	}
	_, isErr, searchPriv := callTool(viewerToken, "search_admin", map[string]any{"projectId": "mcpr_p1", "query": "diagram", "spaceId": "mcpr_s_priv"})
	if !isErr || searchPriv["code"] != "NOT_FOUND" {
		t.Fatalf("viewer searching restricted space expected NOT_FOUND mask, got isErr=%v %+v", isErr, searchPriv)
	}

	// 7. get_document: Markdown export, strong ETag matching REST, editorialState, lossyBlocks, archived readable, NOT_FOUND mask.
	_, isErr, richDoc := callTool(adminROToken, "get_document", map[string]any{"documentId": "mcpr_doc_rich", "includeKdoc": true})
	if isErr {
		t.Fatalf("get_document failed: %+v", richDoc)
	}
	if richDoc["editorialState"] != "draft" || richDoc["etag"] == "" {
		t.Fatalf("unexpected editorialState/etag: %+v", richDoc)
	}
	mdText, _ := richDoc["markdown"].(string)
	if !strings.Contains(mdText, "# Architecture Overview") || !strings.Contains(mdText, "See the diagram below.") {
		t.Fatalf("unexpected exported markdown: %q", mdText)
	}
	if richDoc["kdoc"] == nil {
		t.Fatal("expected kdoc when includeKdoc=true")
	}
	lossyRaw := richDoc["lossyBlocks"].([]any)
	lossy := make([]string, len(lossyRaw))
	for i, v := range lossyRaw {
		lossy[i] = v.(string)
	}
	if !slices.Equal(lossy, []string{"drawingBlock", "snippetRef", "documentRef", "apiRef"}) {
		t.Fatalf("lossyBlocks = %v, want [drawingBlock snippetRef documentRef apiRef]", lossy)
	}

	// Verify strong ETag matches REST GET /documents/{id}/draft ETag.
	wcReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/v1/documents/mcpr_doc_rich/draft?locale=en-US", nil)
	wcReq.Header.Set("Authorization", "Bearer "+adminROToken)
	wcResp, err := srv.Client().Do(wcReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = wcResp.Body.Close()
	if wcResp.StatusCode != http.StatusOK || wcResp.Header.Get("ETag") != richDoc["etag"] {
		t.Fatalf("MCP etag %v != REST WorkingCopy ETag %q (status %d)", richDoc["etag"], wcResp.Header.Get("ETag"), wcResp.StatusCode)
	}

	// Archived project document remains readable.
	_, isErr, archDoc := callTool(adminROToken, "get_document", map[string]any{"documentId": "mcpr_doc_arch"})
	if isErr || !strings.Contains(archDoc["markdown"].(string), "Archived handbook.") {
		t.Fatalf("archived document read failed: isErr=%v %+v", isErr, archDoc)
	}

	// Viewer cannot read custom-restricted doc -> NOT_FOUND mask.
	_, isErr, secretMask := callTool(viewerToken, "get_document", map[string]any{"documentId": "mcpr_doc_secret"})
	if !isErr || secretMask["code"] != "NOT_FOUND" {
		t.Fatalf("viewer on custom doc expected NOT_FOUND mask, got isErr=%v %+v", isErr, secretMask)
	}

	// 8. list_document_annotations: readable returns threads; unreadable returns NOT_FOUND.
	_, isErr, ann := callTool(viewerToken, "list_document_annotations", map[string]any{"documentId": "mcpr_doc_rich"})
	if isErr || int(ann["openCount"].(float64)) != 1 || len(ann["items"].([]any)) != 1 {
		t.Fatalf("list_document_annotations failed: isErr=%v %+v", isErr, ann)
	}
	_, isErr, annMask := callTool(viewerToken, "list_document_annotations", map[string]any{"documentId": "mcpr_doc_secret"})
	if !isErr || annMask["code"] != "NOT_FOUND" {
		t.Fatalf("unreadable annotations expected NOT_FOUND mask, got isErr=%v %+v", isErr, annMask)
	}

	// 9. list_faqs + get_faq (includes Markdown, etag, lossyBlocks, and masks unreadable related doc).
	_, isErr, faqList := callTool(viewerToken, "list_faqs", map[string]any{"projectId": "mcpr_p1"})
	if isErr || len(faqList["items"].([]any)) != 1 {
		t.Fatalf("list_faqs failed: isErr=%v %+v", isErr, faqList)
	}
	_, isErr, faqDetail := callTool(viewerToken, "get_faq", map[string]any{"faqId": "mcpr_faq1"})
	if isErr {
		t.Fatalf("get_faq failed: %+v", faqDetail)
	}
	if !strings.Contains(faqDetail["answerMarkdown"].(string), "Answer paragraph referencing docs.") {
		t.Fatalf("unexpected faq answerMarkdown: %q", faqDetail["answerMarkdown"])
	}
	if faqDetail["etag"] == "" || faqDetail["editorialState"] != "draft" {
		t.Fatalf("unexpected faq etag/state: %+v", faqDetail)
	}
	relDocs := faqDetail["relatedDocuments"].([]any)
	if len(relDocs) != 2 {
		t.Fatalf("expected 2 relatedDocuments, got %+v", relDocs)
	}
	if relDocs[1].(map[string]any)["state"] != "unavailable" {
		t.Fatalf("expected unreadable related document masked as unavailable, got %+v", relDocs[1])
	}
	_, isErr, faqCross := callTool(org2Token, "get_faq", map[string]any{"faqId": "mcpr_faq1"})
	if !isErr || faqCross["code"] != "NOT_FOUND" {
		t.Fatalf("cross-org get_faq expected NOT_FOUND, got isErr=%v %+v", isErr, faqCross)
	}

	// 10. get_project_governance: viewer summary counts only the 2 readable docs (excludes mcpr_doc_secret & mcpr_doc_priv).
	_, isErr, gov := callTool(viewerToken, "get_project_governance", map[string]any{"projectId": "mcpr_p1"})
	if isErr {
		t.Fatalf("get_project_governance failed: %+v", gov)
	}
	if int(gov["summary"].(map[string]any)["documents"].(float64)) != 2 {
		t.Fatalf("viewer governance documents = %v, want 2", gov["summary"])
	}

	// 11. list_api_definitions + get_api_contract.
	_, isErr, apiList := callTool(viewerToken, "list_api_definitions", map[string]any{"projectId": "mcpr_p1"})
	if isErr || len(apiList["items"].([]any)) != 1 {
		t.Fatalf("list_api_definitions failed: isErr=%v %+v", isErr, apiList)
	}
	_, isErr, contract := callTool(viewerToken, "get_api_contract", map[string]any{"apiDefinitionId": "mcpr_api1"})
	if isErr || contract["apiVersion"] != "1.2.0" {
		t.Fatalf("get_api_contract failed: isErr=%v %+v", isErr, contract)
	}
	_, isErr, contractCross := callTool(org2Token, "get_api_contract", map[string]any{"apiDefinitionId": "mcpr_api1"})
	if !isErr || contractCross["code"] != "NOT_FOUND" {
		t.Fatalf("cross-org get_api_contract expected NOT_FOUND, got isErr=%v %+v", isErr, contractCross)
	}
}
