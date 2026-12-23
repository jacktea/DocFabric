package core

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

func TestSiteIncludesNonKdocFilesDefault(t *testing.T) {
	if !siteIncludesNonKdocFiles(coreapi.SiteDraft{}) {
		t.Fatal("expected nil IncludeNonKdocFiles to default to true")
	}
	yes := true
	if !siteIncludesNonKdocFiles(coreapi.SiteDraft{IncludeNonKdocFiles: &yes}) {
		t.Fatal("expected true IncludeNonKdocFiles to return true")
	}
	no := false
	if siteIncludesNonKdocFiles(coreapi.SiteDraft{IncludeNonKdocFiles: &no}) {
		t.Fatal("expected false IncludeNonKdocFiles to return false")
	}
}

func TestPublicationFileAndBoardPathsAndMediaStrip(t *testing.T) {
	if got := PublicationFilePath("file_1", 2, ".PDF"); got != "files/file_1/v2.pdf" {
		t.Fatalf("PublicationFilePath(.PDF) = %q", got)
	}
	if got := PublicationFilePath("file_1", 1, ""); got != "files/file_1/v1.bin" {
		t.Fatalf("PublicationFilePath(empty) = %q", got)
	}
	if got := PublicationFilePath("file_1", 1, ".tar.gz"); got != "files/file_1/v1.bin" {
		t.Fatalf("PublicationFilePath(.tar.gz) = %q", got)
	}
	if got := PublicationDrawingPNGPath("drw_9", 3); got != "assets/drawings/drw_9-v3.png" {
		t.Fatalf("PublicationDrawingPNGPath = %q", got)
	}
	if got := stripMediaTypeParams("text/plain; charset=utf-8"); got != "text/plain" {
		t.Fatalf("stripMediaTypeParams = %q", got)
	}
}

func TestPublicResourceSecurityHeaders(t *testing.T) {
	// Non-previewable download forces attachment + nosniff + sandbox.
	h := publicResourceSecurityHeaders("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "report.docx", ".docx", "download", "sha", `"sha"`, "public, max-age=60", false, true, false)
	if h["Content-Type"] != "application/octet-stream" ||
		!strings.HasPrefix(h["Content-Disposition"], "attachment;") ||
		h["X-Content-Type-Options"] != "nosniff" ||
		h["Content-Security-Policy"] != "sandbox" {
		t.Fatalf("unexpected non-previewable headers: %v", h)
	}
	// Active HTML/XML/JS always force attachment + sandbox even without ?download=1.
	for _, tc := range []struct{ name, ext string }{
		{"page.html", ".html"},
		{"page.xhtml", ".xhtml"},
		{"data.xml", ".xml"},
		{"app.js", ".js"},
	} {
		wh := publicResourceSecurityHeaders("text/plain", tc.name, tc.ext, "text", "sha", `"sha"`, "public, max-age=60", false, true, false)
		if !strings.HasPrefix(wh["Content-Disposition"], "attachment;") ||
			wh["X-Content-Type-Options"] != "nosniff" ||
			wh["Content-Security-Policy"] != "sandbox" {
			t.Fatalf("expected forced attachment+sandbox for %s, got %v", tc.name, wh)
		}
	}
	// PDF preview omits Content-Disposition: attachment unless ?download=1.
	pdfInline := publicResourceSecurityHeaders("application/pdf", "guide.pdf", ".pdf", "pdf", "sha", `"sha"`, "public, max-age=60", false, true, false)
	if pdfInline["Content-Type"] != "application/pdf" || pdfInline["Content-Disposition"] != "" || pdfInline["X-Content-Type-Options"] != "nosniff" {
		t.Fatalf("unexpected pdf inline headers: %v", pdfInline)
	}
	pdfDownload := publicResourceSecurityHeaders("application/pdf", "guide.pdf", ".pdf", "pdf", "sha", `"sha"`, "public, max-age=60", true, true, false)
	if !strings.HasPrefix(pdfDownload["Content-Disposition"], "attachment;") || pdfDownload["Content-Security-Policy"] != "sandbox" {
		t.Fatalf("unexpected pdf download headers: %v", pdfDownload)
	}
	// UTF-8 text preview restores charset parameter while keeping sandbox.
	txt := publicResourceSecurityHeaders("text/plain; charset=utf-8", "notes.txt", ".txt", "text", "sha", `"sha"`, "public, max-age=60", false, true, false)
	if txt["Content-Type"] != "text/plain; charset=utf-8" || txt["Content-Security-Policy"] != "sandbox" {
		t.Fatalf("unexpected text preview headers: %v", txt)
	}
}

func TestArchiveMatchesManifestMultiLocaleFilesBoardsAndSharedDrawing(t *testing.T) {
	pdf := []byte("%PDF-1.4\n%%EOF\n")
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`)
	png := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}
	theme := json.RawMessage(`{"brandPrimary":"#000000"}`)

	manifestMap := map[string]any{
		"schema": "publication", "version": 3,
		"drawings": []any{
			map[string]any{"drawingId": "drw_1", "version": 1, "resource": map[string]any{"path": "assets/drawings/drw_1-v1.svg", "sha256": digest(string(svg)), "mediaType": "image/svg+xml"}},
		},
		"files": []any{
			map[string]any{"documentId": "file_1", "version": 1, "extension": ".pdf", "resource": map[string]any{"path": "files/file_1/v1.pdf", "sha256": digest(string(pdf)), "mediaType": "application/pdf"}},
			map[string]any{"documentId": "file_1", "version": 1, "extension": ".pdf", "resource": map[string]any{"path": "files/file_1/v1.pdf", "sha256": digest(string(pdf)), "mediaType": "application/pdf"}},
		},
		"boards": []any{
			map[string]any{
				"documentId": "brd_1", "version": 1, "drawingId": "drw_1", "drawingVersion": 1,
				"svg": map[string]any{"path": "assets/drawings/drw_1-v1.svg", "sha256": digest(string(svg)), "mediaType": "image/svg+xml"},
				"png": map[string]any{"path": "assets/drawings/drw_1-v1.png", "sha256": digest(string(png)), "mediaType": "image/png"},
			},
			map[string]any{
				"documentId": "brd_1", "version": 1, "drawingId": "drw_1", "drawingVersion": 1,
				"svg": map[string]any{"path": "assets/drawings/drw_1-v1.svg", "sha256": digest(string(svg)), "mediaType": "image/svg+xml"},
				"png": map[string]any{"path": "assets/drawings/drw_1-v1.png", "sha256": digest(string(png)), "mediaType": "image/png"},
			},
		},
	}
	manifestRaw, _ := json.Marshal(manifestMap)
	archive := map[string][]byte{
		"manifest.json":                manifestRaw,
		"effective-theme.json":         theme,
		"files/file_1/v1.pdf":          pdf,
		"assets/drawings/drw_1-v1.svg": svg,
		"assets/drawings/drw_1-v1.png": png,
	}
	if !activationArchiveMatches(manifestRaw, theme, archive) {
		t.Fatal("expected deduplicated multi-locale files/boards archive to match manifest")
	}

	// Conflicting digest for the same file path across locales must be rejected.
	manifestMap["files"].([]any)[1].(map[string]any)["resource"].(map[string]any)["sha256"] = strings.Repeat("0", 64)
	conflictRaw, _ := json.Marshal(manifestMap)
	archive["manifest.json"] = conflictRaw
	if activationArchiveMatches(conflictRaw, theme, archive) {
		t.Fatal("expected conflicting multi-locale file digest to be rejected")
	}
}

func TestExpandSubtreeForManifestFilesAndBoards(t *testing.T) {
	nodes := []*subtreeSpaceNode{
		testFolderNode("f_root", "", 1, "Root", nil),
		testDocNode("f_pdf", "f_root", 1, testStrPtr("guide-pdf")),
		testDocNode("b_arch", "f_root", 2, testStrPtr("arch-board")),
	}
	tree := buildNavigationSubtree("f_root", nodes)
	stored := []navEntry{{
		node:  &coreapi.SiteNavigationNode{Kind: "subtree", NodeId: "sub1", Label: "Docs", Route: "/docs"},
		depth: 1,
	}}
	routes, _, ok := assignSubtreeRoutes(stored, map[string]*navigationSubtree{"sub1": tree})
	if !ok {
		t.Fatal("assignSubtreeRoutes failed")
	}
	visible := visibleNavItems(
		nil,
		map[string]*pinnedFile{"f_pdf": {document: "f_pdf", title: "Guide PDF"}},
		map[string]*pinnedBoard{"b_arch": {document: "b_arch", title: "Arch Board"}},
	)
	budget := maxNavigationNodes
	items, ok := expandSubtreeForManifest("sub1", "Docs", 1, tree, visible, routes["sub1"], "/", "en", "", map[string]bool{"sub1": true}, map[string]bool{"sub1": true}, &budget, func(_, _, _ string) bool { return true })
	if !ok || len(items) != 1 {
		t.Fatalf("expected 1 group, got ok=%v items=%v", ok, items)
	}
	children := items[0]["children"].([]map[string]any)
	if len(children) != 2 {
		t.Fatalf("expected 2 children, got %v", children)
	}
	if children[0]["target"].(map[string]any)["kind"] != "file" || children[1]["target"].(map[string]any)["kind"] != "board" {
		t.Fatalf("expected file and board nav targets, got %v", children)
	}
}

func TestPublicResourceRawResponseAppliesSecurityHeadersAndVary(t *testing.T) {
	headers := publicResourceSecurityHeaders("application/pdf", "guide.pdf", ".pdf", "pdf", "deadbeef", `"deadbeef"`, "no-store", true, true, false)
	headers["Vary"] = "Cookie, Authorization"
	resp := publicResourceRawResponse{
		Headers: headers,
		Length:  5,
		Body:    []byte("%PDF-"),
	}
	rec := httptest.NewRecorder()
	if err := resp.VisitGetPublicSitePublicationResourceResponse(rec); err != nil {
		t.Fatalf("visit raw response: %v", err)
	}
	if rec.Header().Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(rec.Header().Get("Content-Disposition"), "attachment;") ||
		rec.Header().Get("Content-Security-Policy") != "sandbox" ||
		rec.Header().Get("X-Content-Type-Options") != "nosniff" ||
		rec.Header().Get("Vary") != "Cookie, Authorization" ||
		rec.Header().Get("X-DocFabric-Sha256") != "deadbeef" ||
		rec.Header().Get("ETag") != `"deadbeef"` ||
		rec.Header().Get("Cache-Control") != "no-store" ||
		rec.Header().Get("Content-Length") != "5" {
		t.Fatalf("unexpected raw fallback headers: %v", rec.Header())
	}
	if rec.Body.String() != "%PDF-" {
		t.Fatalf("unexpected raw body: %q", rec.Body.String())
	}
}

func TestPublicResourceMethodContextDoesNotStoreHTTPRequest(t *testing.T) {
	ctx := WithPublicResourceMethod(httptest.NewRequest(http.MethodHead, "/", nil).Context(), http.MethodHead)
	if got := publicResourceMethodFrom(ctx); got != http.MethodHead {
		t.Fatalf("publicResourceMethodFrom = %q, want HEAD", got)
	}
}
