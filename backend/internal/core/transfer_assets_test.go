package core

// P2-T111 unit coverage for the pure parts of import image ingestion: the
// whitelist/size gate, the placeholder rewrite with link degradation and the
// warning ceiling. The database, deduplication and SSRF paths are covered by
// the real-PostgreSQL integration suites.

import (
	"bytes"
	"encoding/base64"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/source"
)

const assetsTestPNG = "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAXklEQVR42u3VsQmAQBBE0W3Gyg6syA5swnouEky0AxswOS6QgQc/HvZFW0u7oisAAAAAgCnAth+f9fMe6q+dSjkUAAAAAABgCJDyoQEAAAAA5gBtfaIDAAAAAACI7gV9L1+XEntFFgAAAABJRU5ErkJggg=="

func assetsTestPNGBytes(t *testing.T) []byte {
	t.Helper()
	decoded, err := decodeStdBase64ForTest(assetsTestPNG)
	if err != nil {
		t.Fatal(err)
	}
	return decoded
}

func TestValidateImportImageBytesWhitelistAndSize(t *testing.T) {
	png := assetsTestPNGBytes(t)
	if mediaType, ok := validateImportImageBytes(png, "logo.png"); !ok || mediaType != "image/png" {
		t.Fatalf("valid PNG rejected: %q ok=%v", mediaType, ok)
	}
	// A format outside the frozen whitelist is refused (never silently upgraded).
	if _, ok := validateImportImageBytes([]byte("%PDF-1.4\n%%EOF\n"), "doc.pdf"); ok {
		t.Fatal("a PDF passed the image whitelist")
	}
	if _, ok := validateImportImageBytes([]byte("not an image"), "broken.png"); ok {
		t.Fatal("arbitrary bytes passed as an image")
	}
	if _, ok := validateImportImageBytes(nil, "empty.png"); ok {
		t.Fatal("empty bytes passed as an image")
	}
	// The per-image ceiling is the same 8 MiB management limit.
	oversized := append(append([]byte{}, png...), bytes.Repeat([]byte{0x00}, int(maxAssetBytes))...)
	if _, ok := validateImportImageBytes(oversized, "huge.png"); ok {
		t.Fatal("bytes above maxAssetBytes passed the image gate")
	}
}

func TestImportImagePlaceholdersResolveAndDegrade(t *testing.T) {
	body := map[string]any{
		"schema": "kdoc", "version": float64(1), "type": "document",
		"content": []any{
			map[string]any{"type": "heading", "id": "h1", "attrs": map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "Title"}}},
			map[string]any{"type": "image", "id": "img-local",
				"attrs": map[string]any{"assetId": "imp_img_local", "altText": "logo"}},
			map[string]any{"type": "image", "id": "img-external",
				"attrs": map[string]any{"assetId": "imp_img_external", "altText": "remote"}},
			map[string]any{"type": "image", "id": "img-missing",
				"attrs": map[string]any{"assetId": "imp_img_missing", "altText": "gone"}},
		},
	}
	refs := []coreapi.ImportImageRef{
		{Kind: coreapi.ImportImageKindLocal, SourceRef: "logo.png", PlaceholderAssetId: "imp_img_local"},
		{Kind: coreapi.ImportImageKindExternal, SourceRef: "https://example.test/remote.png", PlaceholderAssetId: "imp_img_external"},
		{Kind: coreapi.ImportImageKindLocal, SourceRef: "missing.png", PlaceholderAssetId: "imp_img_missing"},
	}
	updated, err := replaceImportImagePlaceholders(body, map[string]string{"imp_img_local": "a_stored"}, refs)
	if err != nil {
		t.Fatalf("replace: %v", err)
	}
	content, _ := updated["content"].([]any)
	if len(content) != 4 {
		t.Fatalf("content blocks = %d", len(content))
	}
	// The resolved image keeps its block identity and now names the stored Asset.
	resolved, _ := content[1].(map[string]any)
	attrs, _ := resolved["attrs"].(map[string]any)
	if resolved["type"] != "image" || attrs["assetId"] != "a_stored" {
		t.Fatalf("resolved image = %+v", resolved)
	}
	// The unresolved external image degrades to a link that keeps alt text + URL.
	external, _ := content[2].(map[string]any)
	if external["type"] != "paragraph" || external["id"] != "img-external" {
		t.Fatalf("external degradation = %+v", external)
	}
	if text := exportBlockText(external); !strings.Contains(text, "remote") {
		t.Fatalf("external degradation lost the alt text: %q", text)
	}
	// The URL survives as the link target, not as the visible text.
	if href := blockLinkHref(external); href != "https://example.test/remote.png" {
		t.Fatalf("external degradation lost the link target: %q (%+v)", href, external)
	}
	// The unresolved local image degrades to explicit unavailable text.
	missing, _ := content[3].(map[string]any)
	if missing["type"] != "paragraph" || !strings.Contains(exportBlockText(missing), "gone") {
		t.Fatalf("local degradation = %+v", missing)
	}
	// The input is never mutated.
	original, _ := body["content"].([]any)
	originalAttrs, _ := original[1].(map[string]any)["attrs"].(map[string]any)
	if originalAttrs["assetId"] != "imp_img_local" {
		t.Fatalf("input body was mutated: %+v", originalAttrs)
	}
	// The produced body still passes the formal KDoc validator.
	if err := transfer.ValidateKDocBody(updated); err != nil {
		t.Fatalf("degraded body is not valid KDoc: %v", err)
	}
}

func TestDocumentLinkPlaceholderRewrite(t *testing.T) {
	body := map[string]any{
		"schema": "kdoc", "version": float64(1), "type": "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p1", "content": []any{
				map[string]any{"type": "text", "text": "see install", "marks": []any{
					map[string]any{"type": "documentLink", "attrs": map[string]any{
						"occurrenceId": "occ_1", "documentId": "imp_doc_2_abcdef",
					}},
				}},
			}},
		},
	}
	rewriteDocumentLinkPlaceholders(body, map[string]string{"imp_doc_2_abcdef": "d_real"})
	attrs, _ := body["content"].([]any)[0].(map[string]any)["content"].([]any)[0].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)
	if attrs["documentId"] != "d_real" {
		t.Fatalf("documentLink target = %v", attrs["documentId"])
	}
}

func TestMergeImportWarningsCeiling(t *testing.T) {
	first := make([]coreapi.ImportWarning, 600)
	second := make([]coreapi.ImportWarning, 600)
	for i := range first {
		first[i] = source.NewCoreAPIImportWarning(coreapi.ImportWarningHTMLStripped, "one", "a")
		second[i] = source.NewCoreAPIImportWarning(coreapi.ImportWarningHTMLStripped, "two", "b")
	}
	merged := mergeImportWarnings(first, second)
	if len(merged) != transfer.MaxImportWarnings {
		t.Fatalf("merged warnings = %d, want the frozen ceiling %d", len(merged), transfer.MaxImportWarnings)
	}
	if len(mergeImportWarnings(nil, nil)) != 0 {
		t.Fatal("an empty merge must not invent warnings")
	}
}

func blockLinkHref(block map[string]any) string {
	content, _ := block["content"].([]any)
	for _, raw := range content {
		inline, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		marks, _ := inline["marks"].([]any)
		for _, rawMark := range marks {
			mark, ok := rawMark.(map[string]any)
			if !ok || mark["type"] != "link" {
				continue
			}
			attrs, _ := mark["attrs"].(map[string]any)
			if href, ok := attrs["href"].(string); ok {
				return href
			}
		}
	}
	return ""
}

func exportBlockText(block map[string]any) string {
	content, _ := block["content"].([]any)
	var out strings.Builder
	for _, raw := range content {
		if inline, ok := raw.(map[string]any); ok {
			if text, ok := inline["text"].(string); ok {
				out.WriteString(text)
			}
		}
	}
	return out.String()
}

func decodeStdBase64ForTest(value string) ([]byte, error) {
	return base64.StdEncoding.DecodeString(value)
}
