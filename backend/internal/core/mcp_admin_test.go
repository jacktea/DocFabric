package core

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/mcp"
)

func TestAdminMCPRegistryMatchesWriteToolList(t *testing.T) {
	srv := (&API{}).newAdminMCPServer()
	if got, want := srv.WriteToolNames(), mcp.AdminMCPWriteToolNames; !slices.Equal(got, want) {
		t.Fatalf("admin MCP write tools = %v, want shared list %v", got, want)
	}
	// The bundled Agent Skill cheat sheet is pinned to the shared read list,
	// so the registry and that list must stay in the same order.
	readOnlyDefs := srv.ToolsForScope(mcp.AccessScopeReadOnly)
	readOnly := make([]string, len(readOnlyDefs))
	for i, d := range readOnlyDefs {
		readOnly[i] = d.Name
	}
	if got, want := readOnly, mcp.AdminMCPReadToolNames; !slices.Equal(got, want) {
		t.Fatalf("admin MCP read tools = %v, want shared list %v", got, want)
	}
	registered := srv.RegisteredToolNames()
	for _, stale := range []string{"create_faq_draft", "update_faq_draft"} {
		if slices.Contains(registered, stale) {
			t.Fatalf("retired tool %q is still registered", stale)
		}
	}
	if !slices.Contains(registered, "upsert_faq_draft") {
		t.Fatal("upsert_faq_draft must be registered")
	}
}

func TestScanLossyKDocBlocks(t *testing.T) {
	doc := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"content": []any{
					map[string]any{"type": "text", "text": "hello"},
				},
			},
			map[string]any{
				"type": "callout",
				"content": []any{
					map[string]any{
						"type": "snippetRef",
						"attrs": map[string]any{
							"snippetId": "snp_1",
							"revision":  1,
						},
					},
					map[string]any{
						"type": "drawingBlock",
						"attrs": map[string]any{
							"drawingId": "drw_1",
							"version":   1,
						},
					},
				},
			},
			map[string]any{
				"type": "tabs",
				"content": []any{
					map[string]any{
						"type": "tab",
						"content": []any{
							map[string]any{"type": "apiRef", "attrs": map[string]any{"apiDefinitionId": "api_1"}},
							map[string]any{"type": "documentRef", "attrs": map[string]any{"documentId": "doc_2", "blockId": "b1"}},
							map[string]any{"type": "drawingBlock", "attrs": map[string]any{"drawingId": "drw_2", "version": 1}},
						},
					},
				},
			},
		},
	}

	got := ScanLossyKDocBlocks(doc)
	want := []string{"drawingBlock", "snippetRef", "documentRef", "apiRef"}
	if !slices.Equal(got, want) {
		t.Fatalf("ScanLossyKDocBlocks = %v, want %v", got, want)
	}

	empty := ScanLossyKDocBlocks(map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"content": []any{map[string]any{"type": "paragraph"}},
	})
	if empty == nil || len(empty) != 0 {
		t.Fatalf("expected non-nil empty slice, got %#v", empty)
	}
}

func TestAdminMCPToolRegistryAndCookieRejectionWithoutDB(t *testing.T) {
	api := New()
	srv := api.newAdminMCPServer()
	names := srv.RegisteredToolNames()
	wantAll := []string{
		"list_projects",
		"list_spaces",
		"get_space_tree",
		"search_admin",
		"get_document",
		"list_document_annotations",
		"list_faqs",
		"get_faq",
		"get_project_governance",
		"list_api_definitions",
		"get_api_contract",
		"list_organizations",
		"list_assets",
		"get_asset",
		"create_document_draft",
		"update_document_draft",
		"submit_document_for_review",
		"add_document_annotation",
		"upsert_faq_draft",
		"submit_faq_for_review",
		"create_project",
		"create_space",
		"create_space_folder",
		"import_asset_from_url",
		"upload_asset",
	}
	if !slices.Equal(names, wantAll) {
		t.Fatalf("registered tools = %v, want %v", names, wantAll)
	}

	readOnlyDefs := srv.ToolsForScope(mcp.AccessScopeReadOnly)
	readOnlyNames := make([]string, len(readOnlyDefs))
	for i, d := range readOnlyDefs {
		readOnlyNames[i] = d.Name
		if !d.Annotations.ReadOnlyHint {
			t.Fatalf("read-only tool %q must set readOnlyHint=true", d.Name)
		}
	}
	wantReadOnly := wantAll[:14]
	if !slices.Equal(readOnlyNames, wantReadOnly) {
		t.Fatalf("read_only tools = %v, want %v", readOnlyNames, wantReadOnly)
	}

	readWriteDefs := srv.ToolsForScope(mcp.AccessScopeReadWrite)
	if len(readWriteDefs) != 25 {
		t.Fatalf("read_write tools count = %d, want 25", len(readWriteDefs))
	}
	for _, d := range readWriteDefs[14:] {
		if d.Annotations.ReadOnlyHint {
			t.Fatalf("write tool %q must set readOnlyHint=false", d.Name)
		}
	}

	// Verify tool descriptions carry tree modeling guidance.
	byName := make(map[string]mcp.ToolDefinition, len(readWriteDefs))
	for _, d := range readWriteDefs {
		byName[d.Name] = d
	}
	if !strings.Contains(byName["create_space_folder"].Description, "never under a 'document'") {
		t.Fatalf("create_space_folder description missing document-parent prohibition: %q", byName["create_space_folder"].Description)
	}
	if !strings.Contains(byName["get_space_tree"].Description, "parentNodeId") {
		t.Fatalf("get_space_tree description missing parentNodeId guidance: %q", byName["get_space_tree"].Description)
	}
	parentProp := byName["create_document_draft"].InputSchema["properties"].(map[string]any)["parentNodeId"].(map[string]any)["description"].(string)
	if !strings.Contains(parentProp, "document-under-document") {
		t.Fatalf("create_document_draft parentNodeId description missing document-under-document guidance: %q", parentProp)
	}

	forbidden := []string{"approve", "reject", "activate", "rollback", "deactivate", "purge", "delete", "permission", "role", "member", "token", "oidc", "secret"}
	for _, name := range names {
		for _, bad := range forbidden {
			if strings.Contains(name, bad) {
				t.Fatalf("tool %q violates redline substring %q", name, bad)
			}
		}
	}

	// Cookie-only request must get 401 + WWW-Authenticate: Bearer even in skeleton mode.
	handler := api.AdminMCPHandler()
	req := httptest.NewRequest(http.MethodPost, "/mcp/v1", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: strings.Repeat("a", 40)})
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("cookie-only status = %d, want 401", rec.Code)
	}
	if got := rec.Header().Get("WWW-Authenticate"); got != "Bearer" {
		t.Fatalf("WWW-Authenticate = %q, want Bearer", got)
	}

	// Verify adminMCPInstructions content and that mcp.Server emits it on initialize.
	for _, substr := range []string{"Max Depth 10", "Document-under-Document", "Folder-under-Folder", "NEVER create a folder under a 'document'", "docfabric://asset/{assetId}", "assetRefs"} {
		if !strings.Contains(adminMCPInstructions, substr) {
			t.Fatalf("adminMCPInstructions missing %q: %q", substr, adminMCPInstructions)
		}
	}
	instrSrv := mcp.NewServer(mcp.ServerConfig{
		Surface:      mcp.SurfaceAdmin,
		Instructions: adminMCPInstructions,
	})
	initReq := httptest.NewRequest(http.MethodPost, "/mcp/v1", strings.NewReader(`{"jsonrpc":"2.0","id":"init-admin","method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}`))
	initReq.Header.Set("Content-Type", "application/json")
	initRec := httptest.NewRecorder()
	instrSrv.ServeHTTP(initRec, initReq)
	if initRec.Code != http.StatusOK {
		t.Fatalf("initialize status = %d, want 200", initRec.Code)
	}
	var initResp struct {
		Result struct {
			Instructions string `json:"instructions"`
		} `json:"result"`
	}
	if err := json.Unmarshal(initRec.Body.Bytes(), &initResp); err != nil {
		t.Fatal(err)
	}
	if initResp.Result.Instructions != adminMCPInstructions {
		t.Fatalf("initialize instructions mismatch: got %q", initResp.Result.Instructions)
	}
}

func TestParseMCPMarkdownAndAudienceHelpers(t *testing.T) {
	body, warnings, toolErr := parseMCPMarkdown("# Heading\n\n<script>alert(1)</script>\n\nSafe **text**.", "doc.md", "/markdown")
	if toolErr != nil {
		t.Fatalf("parseMCPMarkdown unexpected error: %+v", toolErr)
	}
	if body["schema"] != "kdoc" || body["type"] != "document" {
		t.Fatalf("unexpected KDoc envelope: %+v", body)
	}
	if len(warnings) == 0 {
		t.Fatalf("expected raw HTML warning when stripping <script>, got %+v", warnings)
	}

	if _, _, badErr := parseMCPMarkdown(string([]byte{0xff, 0xfe}), "bad.md", "/markdown"); badErr == nil || badErr.Code != mcp.ToolErrValidationFailed {
		t.Fatalf("expected VALIDATION_FAILED for invalid UTF-8, got %+v", badErr)
	}

	cases := map[string]coreapi.Audience{
		"Public":     "Public",
		"public":     "Public",
		"internal":   "Internal",
		"restricted": "Private",
		"Private":    "Private",
		"Customer":   "Customer",
		"partner":    "Partner",
	}
	for input, want := range cases {
		in := input
		got, err := normalizeMCPAudience(&in, "Customer")
		if err != nil || got != want {
			t.Fatalf("normalizeMCPAudience(%q) = (%q, %+v), want %q", input, got, err, want)
		}
	}
	badAud := "secret_only"
	if _, err := normalizeMCPAudience(&badAud, "Customer"); err == nil || err.Code != mcp.ToolErrValidationFailed {
		t.Fatalf("expected VALIDATION_FAILED for bad audience, got %+v", err)
	}
}

func TestParseMCPMarkdownWithAssets(t *testing.T) {
	md := strings.Join([]string{
		"# Visual Guide",
		"",
		`![Hero](./imgs/hero%20(1).png)`,
		"",
		`<img src="img/cover.webp" width="40%" alt="Book Cover"/>`,
		"",
		`![Direct](docfabric://asset/a_direct123)`,
	}, "\n")

	assetRefs := map[string]string{
		"./imgs/hero (1).png": "a_hero123",
		"img/cover.webp":      "a_cover456",
	}

	body, warnings, assetIDs, toolErr := parseMCPMarkdownWithAssets(md, "guide.md", "/markdown", assetRefs)
	if toolErr != nil {
		t.Fatalf("parseMCPMarkdownWithAssets unexpected error: %+v", toolErr)
	}
	if len(warnings) != 0 {
		t.Fatalf("expected 0 warnings when all images are bound, got %+v", warnings)
	}
	if !slices.Equal(assetIDs, []string{"a_cover456", "a_direct123", "a_hero123"}) {
		t.Fatalf("referenced assetIDs = %v, want [a_cover456 a_direct123 a_hero123]", assetIDs)
	}

	content, _ := body["content"].([]any)
	var gotImages []map[string]any
	for _, rawBlk := range content {
		blk, _ := rawBlk.(map[string]any)
		if blk["type"] == "image" {
			gotImages = append(gotImages, blk["attrs"].(map[string]any))
		}
	}
	if len(gotImages) != 3 {
		t.Fatalf("expected 3 KDoc image blocks, got %d (%+v)", len(gotImages), content)
	}
	if gotImages[0]["assetId"] != "a_hero123" || gotImages[1]["assetId"] != "a_cover456" || gotImages[1]["altText"] != "Book Cover" || gotImages[2]["assetId"] != "a_direct123" {
		t.Fatalf("unexpected bound image attrs: %+v", gotImages)
	}

	// Reject invalid assetId in assetRefs.
	_, _, _, badRefErr := parseMCPMarkdownWithAssets("![x](x.png)", "x.md", "/markdown", map[string]string{"x.png": "bad/asset"})
	if badRefErr == nil || badRefErr.Code != mcp.ToolErrValidationFailed {
		t.Fatalf("expected VALIDATION_FAILED for bad assetRef id, got %+v", badRefErr)
	}
}
