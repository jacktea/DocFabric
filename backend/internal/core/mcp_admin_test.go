package core

import (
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
	want := []string{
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
	}
	if !slices.Equal(names, want) {
		t.Fatalf("registered tools = %v, want %v", names, want)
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
