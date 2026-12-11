package core

import (
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/mcp"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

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
		"create_document_draft",
		"update_document_draft",
		"submit_document_for_review",
		"add_document_annotation",
		"upsert_faq_draft",
		"submit_faq_for_review",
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
	wantReadOnly := wantAll[:11]
	if !slices.Equal(readOnlyNames, wantReadOnly) {
		t.Fatalf("read_only tools = %v, want %v", readOnlyNames, wantReadOnly)
	}

	readWriteDefs := srv.ToolsForScope(mcp.AccessScopeReadWrite)
	if len(readWriteDefs) != 17 {
		t.Fatalf("read_write tools count = %d, want 17", len(readWriteDefs))
	}
	for _, d := range readWriteDefs[11:] {
		if d.Annotations.ReadOnlyHint {
			t.Fatalf("write tool %q must set readOnlyHint=false", d.Name)
		}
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
