package markdown_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/markdown"
)

func loadRichDocumentFixture(t *testing.T) map[string]any {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "kdoc-schema", "fixtures", "rich-document.json"))
	if err != nil {
		t.Fatalf("read rich-document.json: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("unmarshal rich-document.json: %v", err)
	}
	return doc
}

func testAssetResolver() transfer.FuncResolver {
	pngBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}
	return transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			switch assetID {
			case "asset-dashboard-cn":
				return &transfer.ExportAsset{
					AssetID:   assetID,
					Filename:  "dashboard.png",
					MediaType: "image/png",
					ByteSize:  int64(len(pngBytes)),
					Data:      pngBytes,
				}, nil
			case "asset-onboarding":
				return &transfer.ExportAsset{
					AssetID:   assetID,
					Filename:  "onboarding.png",
					MediaType: "image/png",
					ByteSize:  int64(len(pngBytes)),
					Data:      pngBytes,
				}, nil
			case "asset-spec-v2":
				return &transfer.ExportAsset{
					AssetID:   assetID,
					Filename:  "api-spec-v2.pdf",
					MediaType: "application/pdf",
					ByteSize:  4096,
				}, nil
			default:
				return nil, os.ErrNotExist
			}
		},
		Snippet: func(_ context.Context, snippetID string, rev int64) (*transfer.SnippetContent, error) {
			return &transfer.SnippetContent{
				SnippetID: snippetID,
				Revision:  rev,
				Blocks: []map[string]any{
					{
						"type":    "paragraph",
						"id":      "snip-body-1",
						"content": []any{map[string]any{"type": "text", "text": "Copyright DocFabric."}},
					},
				},
			}, nil
		},
		DocumentRef: func(_ context.Context, docID, blockID string) (*transfer.DocumentRefContent, error) {
			return &transfer.DocumentRefContent{
				DocumentID:    docID,
				DocumentTitle: "Glossary",
				BlockID:       blockID,
				Blocks: []map[string]any{
					{
						"type":    "paragraph",
						"id":      blockID,
						"content": []any{map[string]any{"type": "text", "text": "KDoc is canonical."}},
					},
				},
			}, nil
		},
		User: func(_ context.Context, userID string) (string, bool) {
			if userID == "user-reviewer-7" {
				return "Alice Reviewer", true
			}
			return "", false
		},
		API: func(_ context.Context, apiID, opID string) (*transfer.APIRefInfo, bool) {
			return &transfer.APIRefInfo{
				APIDefinitionID: apiID,
				Title:           "Billing API",
				Method:          "POST",
				Path:            "/v1/invoices",
			}, true
		},
	}
}

func TestSingleDocumentWithoutImagesOutputsRawMarkdown(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "heading",
				"id":    "h1",
				"attrs": map[string]any{"level": float64(1)},
				"content": []any{
					map[string]any{"type": "text", "text": "Hello Markdown"},
				},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "p1",
				"content": []any{
					map[string]any{"type": "text", "text": "Bold", "marks": []any{map[string]any{"type": "bold"}}},
					map[string]any{"type": "text", "text": " and "},
					map[string]any{"type": "text", "text": "Code", "marks": []any{map[string]any{"type": "code"}}},
					map[string]any{"type": "text", "text": " and "},
					map[string]any{"type": "text", "text": "Hi", "marks": []any{map[string]any{"type": "highlight", "attrs": map[string]any{"color": "#FEF08A"}}}},
					map[string]any{"type": "text", "text": " and "},
					map[string]any{"type": "text", "text": "Color", "marks": []any{map[string]any{"type": "textStyle", "attrs": map[string]any{"color": "#2563EB", "fontSize": float64(16)}}}},
				},
			},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-no-img",
		Locale:     "zh-CN",
		Title:      "No Image Doc",
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}
	res, err := markdown.ExportSingleDocument(bundle, markdown.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument err: %v", err)
	}
	if res.IsZip || res.MediaType != "text/markdown; charset=utf-8" || res.Filename != "No Image Doc.md" {
		t.Fatalf("unexpected metadata: isZip=%v media=%q file=%q", res.IsZip, res.MediaType, res.Filename)
	}
	md := string(res.Data)
	for _, want := range []string{"# Hello Markdown", "**Bold**", "`Code`", "==Hi==", "Color"} {
		if !strings.Contains(md, want) {
			t.Fatalf("expected %q in markdown:\n%s", want, md)
		}
	}
}

func TestRichDocumentFixtureAll20BlocksAndZipWithAssets(t *testing.T) {
	t.Parallel()

	rich := loadRichDocumentFixture(t)
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-rich",
		Locale:     "zh-CN",
		Title:      "Rich Document",
		Body:       rich,
	}, testAssetResolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}
	res, err := markdown.ExportSingleDocument(bundle, markdown.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument err: %v", err)
	}
	if !res.IsZip || res.MediaType != "application/zip" {
		t.Fatalf("expected ZIP for rich document with images, got isZip=%v media=%q", res.IsZip, res.MediaType)
	}

	files := unzipEntries(t, res.Data)
	mdBytes, ok := files["Rich Document.md"]
	if !ok {
		t.Fatalf("missing Rich Document.md in zip entries: %v", keysOf(files))
	}
	if _, ok := files["assets/dashboard.png"]; !ok {
		t.Fatalf("missing assets/dashboard.png in zip entries: %v", keysOf(files))
	}
	if _, ok := files["assets/onboarding.png"]; !ok {
		t.Fatalf("missing assets/onboarding.png in zip entries: %v", keysOf(files))
	}

	md := string(mdBytes)
	checks := []string{
		"###### **All***seven*marks~~one~~`run`==each==[link](https://example.org/rich)",
		"@Alice Reviewer reviewed this page.",
		"```go\nfmt.Println(\"kdoc\")\n```",
		"![产品仪表盘截图](./assets/dashboard.png)",
		"`api-spec-v2.pdf`",
		"> [!WARNING]",
		"> [!CAUTION]",
		"#### [Tab: With images]",
		"> **摘要**: Data sources",
		"Copyright DocFabric.",
		"> **引用: Glossary**",
		"Billing API (`POST /v1/invoices`)",
		"https://www.youtube.com/watch?v=dQw4w9WgXcQ",
		"https://vimeo.com/7",
		"$$\nE = mc^2\n$$",
		"$a^2 + b^2 = c^2$",
		"- [x] Parent task",
		"4. Starts at four",
	}
	for _, want := range checks {
		if !strings.Contains(md, want) {
			t.Fatalf("missing expected markdown fragment %q in:\n%s", want, md)
		}
	}
	// Ensure <script> outside code block isn't raw-injected and code block preserves literal text.
	if !strings.Contains(md, "<script>alert('literal, not html')</script>") {
		t.Fatalf("expected literal codeBlock script text preserved")
	}
}

func TestSpaceZipSymmetricPathsRelativeAssetsAndDocumentLinks(t *testing.T) {
	t.Parallel()

	pngBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}
	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			return &transfer.ExportAsset{
				AssetID:   assetID,
				Filename:  "arch.png",
				MediaType: "image/png",
				ByteSize:  int64(len(pngBytes)),
				Data:      pngBytes,
			}, nil
		},
	}

	containerBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h-guide",
				"attrs":   map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "Guide Overview"}},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "p-link",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "See Setup",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ-setup",
									"documentId":   "doc-setup",
									"blockId":      "h-prereq",
								},
							},
						},
					},
					map[string]any{"type": "text", "text": " and "},
					map[string]any{
						"type": "text",
						"text": "External Hidden",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ-ext",
									"documentId":   "doc-secret",
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "image",
				"id":    "img-1",
				"attrs": map[string]any{"assetId": "asset-arch", "altText": "Architecture"},
			},
			map[string]any{
				"type": "table",
				"id":   "tbl-merged",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "tr-1",
						"content": []any{
							map[string]any{
								"type":    "tableHeader",
								"id":      "th-1",
								"attrs":   map[string]any{"colspan": float64(2)},
								"content": []any{map[string]any{"type": "paragraph", "id": "th-p1", "content": []any{map[string]any{"type": "text", "text": "Merged Header"}}}},
							},
						},
					},
					map[string]any{
						"type": "tableRow",
						"id":   "tr-2",
						"content": []any{
							map[string]any{
								"type":    "tableCell",
								"id":      "td-1",
								"content": []any{map[string]any{"type": "paragraph", "id": "td-p1", "content": []any{map[string]any{"type": "text", "text": "A"}}}},
							},
							map[string]any{
								"type":    "tableCell",
								"id":      "td-2",
								"content": []any{map[string]any{"type": "paragraph", "id": "td-p2", "content": []any{map[string]any{"type": "text", "text": "B"}}}},
							},
						},
					},
				},
			},
		},
	}

	setupBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h-prereq",
				"attrs":   map[string]any{"level": float64(2)},
				"content": []any{map[string]any{"type": "text", "text": "Prerequisites"}},
			},
		},
	}

	bundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "sp-1",
		SpaceName:   "Engineering/Docs",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeLatestDraft,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:        "doc-guide",
				Kind:      transfer.NodeKindDocument,
				Title:     "Guide",
				Readable:  true,
				HasLocale: true,
				Content:   &transfer.DocumentContent{DocumentID: "doc-guide", Locale: "zh-CN", Title: "Guide", Body: containerBody},
				Children: []*transfer.TreeNodeInput{
					{
						ID:        "doc-setup",
						Kind:      transfer.NodeKindDocument,
						Title:     "Setup",
						Readable:  true,
						HasLocale: true,
						Content:   &transfer.DocumentContent{DocumentID: "doc-setup", Locale: "zh-CN", Title: "Setup", Body: setupBody},
					},
				},
			},
		},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle err: %v", err)
	}

	res, err := markdown.ExportSpaceZip(bundle, markdown.Options{})
	if err != nil {
		t.Fatalf("ExportSpaceZip err: %v", err)
	}
	if res.Filename != "Engineering-Docs-markdown.zip" {
		t.Fatalf("unexpected zip filename: %q", res.Filename)
	}
	files := unzipEntries(t, res.Data)
	guideMD := string(files["Guide/Guide.md"])
	if !strings.Contains(guideMD, "[See Setup](./Setup.md#prerequisites)") {
		t.Fatalf("expected relative documentLink rewrite in Guide/Guide.md:\n%s", guideMD)
	}
	if !strings.Contains(guideMD, "and External Hidden") || strings.Contains(guideMD, "doc-secret") {
		t.Fatalf("expected outside link degraded to plain text without target ID leak:\n%s", guideMD)
	}
	if !strings.Contains(guideMD, "![Architecture](../assets/arch.png)") {
		t.Fatalf("expected ../assets/arch.png relative path in nested container doc:\n%s", guideMD)
	}
	if !strings.Contains(guideMD, "| Merged Header |  |") {
		t.Fatalf("expected flattened 2-col table row:\n%s", guideMD)
	}

	codes := bundle.WarningCodes()
	if !hasWarningCode(codes, coreapi.ExportWarningTableMergedCellsFlattened) ||
		!hasWarningCode(codes, coreapi.ExportWarningLinkTargetOutsideScope) {
		t.Fatalf("expected table_merged_cells_flattened and link_target_outside_scope, got %v", codes)
	}
}

func TestInDocumentAnchorLinkMarkRewritesHeadingSlug(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h-setup",
				"attrs":   map[string]any{"level": float64(2)},
				"content": []any{map[string]any{"type": "text", "text": "Quick Setup"}},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "p-anchor",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "Jump to Setup",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "#h-setup"}},
						},
					},
					map[string]any{"type": "text", "text": " / "},
					map[string]any{
						"type": "text",
						"text": "Jump to Body",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "#p-target"}},
						},
					},
				},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "p-target",
				"content": []any{map[string]any{"type": "text", "text": "Target paragraph."}},
			},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-anchors",
		Locale:     "en",
		Title:      "Anchor MD",
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}
	res, err := markdown.ExportSingleDocument(bundle, markdown.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument err: %v", err)
	}
	md := string(res.Data)
	if !strings.Contains(md, "[Jump to Setup](#quick-setup)") {
		t.Fatalf("expected heading anchor rewritten to GitHub heading slug:\n%s", md)
	}
	if !strings.Contains(md, "[Jump to Body](#p-target)") {
		t.Fatalf("expected non-heading anchor preserved:\n%s", md)
	}
}

func unzipEntries(t *testing.T, zipBytes []byte) map[string][]byte {
	t.Helper()
	r, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		t.Fatalf("zip.NewReader: %v", err)
	}
	out := make(map[string][]byte, len(r.File))
	for _, f := range r.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("open zip entry %s: %v", f.Name, err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatalf("read zip entry %s: %v", f.Name, err)
		}
		out[f.Name] = data
	}
	return out
}

func keysOf(m map[string][]byte) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func hasWarningCode(codes []coreapi.ExportWarningCode, target coreapi.ExportWarningCode) bool {
	for _, c := range codes {
		if c == target {
			return true
		}
	}
	return false
}

func TestExportMarkdownMermaidBlockRoundTrip(t *testing.T) {
	t.Parallel()

	srcCode := "sequenceDiagram\n  Author->>Reviewer: Request\n  Reviewer-->>Author: Approved"
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "mermaidBlock",
				"id":    "mmd-exp-1",
				"attrs": map[string]any{"code": srcCode, "align": "left"},
			},
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-mmd",
		Locale:     "zh-CN",
		Title:      "Mermaid MD RoundTrip",
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}
	res, err := markdown.ExportSingleDocument(bundle, markdown.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument err: %v", err)
	}
	md := string(res.Data)
	if !strings.Contains(md, "```mermaid\n"+srcCode+"\n```") {
		t.Fatalf("expected fenced mermaid block in exported markdown:\n%s", md)
	}
	if hasWarningCode(bundle.WarningCodes(), coreapi.ExportWarningMermaidDegraded) {
		t.Fatalf("markdown export should not emit mermaid_degraded warning")
	}

	parsed, err := markdown.Parse(res.Data, markdown.ParseOptions{FileName: "mmd.md"})
	if err != nil {
		t.Fatalf("re-import Parse err: %v", err)
	}
	blocks, _ := parsed.Body["content"].([]any)
	found := false
	for _, raw := range blocks {
		blk, _ := raw.(map[string]any)
		if blk["type"] == "mermaidBlock" {
			attrs, _ := blk["attrs"].(map[string]any)
			if attrs["code"] == srcCode {
				found = true
			}
		}
	}
	if !found {
		t.Fatalf("expected round-tripped mermaidBlock in %+v", blocks)
	}
}

func TestExportSpaceZipToWriterLazyOpenStreamAndErrorPropagation(t *testing.T) {
	t.Parallel()
	imgBytes := []byte("fake-png-payload-for-streaming-zip")
	build := func(lazy bool, injectErr error) *transfer.ExportBundle {
		resolver := transfer.FuncResolver{
			Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
				a := &transfer.ExportAsset{
					AssetID:   assetID,
					Filename:  "hero.png",
					MediaType: "image/png",
					ByteSize:  int64(len(imgBytes)),
				}
				if lazy {
					a.OpenStream = func(context.Context) (io.ReadCloser, error) {
						if injectErr != nil {
							return nil, injectErr
						}
						return io.NopCloser(bytes.NewReader(imgBytes)), nil
					}
				} else {
					a.Data = imgBytes
				}
				return a, nil
			},
		}
		bundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
			SpaceID:   "spc_1",
			SpaceName: "Handbook",
			Locale:    "en",
			Roots: []*transfer.TreeNodeInput{
				{
					ID: "n1", Kind: transfer.NodeKindDocument, DocumentID: "doc_1",
					Readable: true, HasLocale: true,
					Content: &transfer.DocumentContent{
						DocumentID: "doc_1", Locale: "en", Title: "Home",
						Body: map[string]any{
							"schema": "kdoc", "version": float64(1), "type": "document",
							"content": []any{
								map[string]any{
									"type":  "image",
									"id":    "img_1",
									"attrs": map[string]any{"assetId": "ast_1"},
								},
							},
						},
					},
				},
			},
		}, resolver)
		if err != nil {
			t.Fatalf("BuildSpaceBundle: %v", err)
		}
		return bundle
	}

	eagerRes, err := markdown.ExportSpaceZip(build(false, nil), markdown.Options{})
	if err != nil {
		t.Fatalf("eager ExportSpaceZip: %v", err)
	}
	var streamed bytes.Buffer
	mt, fn, err := markdown.ExportSpaceZipToWriter(context.Background(), &streamed, build(true, nil), markdown.Options{})
	if err != nil {
		t.Fatalf("lazy ExportSpaceZipToWriter: %v", err)
	}
	if mt != eagerRes.MediaType || fn != eagerRes.Filename || !bytes.Equal(streamed.Bytes(), eagerRes.Data) {
		t.Fatalf("streamed ZIP differs from eager ExportSpaceZip (mt=%q/%q fn=%q/%q len=%d/%d)",
			mt, eagerRes.MediaType, fn, eagerRes.Filename, streamed.Len(), len(eagerRes.Data))
	}

	// Stream open failure must propagate loudly instead of silently emitting corrupt ZIP.
	wantErr := errors.New("corrupt stream")
	if _, _, err := markdown.ExportSpaceZipToWriter(context.Background(), io.Discard, build(true, wantErr), markdown.Options{}); !errors.Is(err, wantErr) {
		t.Fatalf("expected OpenStream error %v, got %v", wantErr, err)
	}
}
