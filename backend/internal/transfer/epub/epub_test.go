package epub

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"image"
	"image/color"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/oapi-codegen/nullable"
)

func normalizeJSON(t *testing.T, v map[string]any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func tinyPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: 29, G: 78, B: 216, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func assertValidXML(t *testing.T, name string, data []byte) {
	t.Helper()
	dec := xml.NewDecoder(bytes.NewReader(data))
	for {
		if _, err := dec.Token(); err != nil {
			if err == io.EOF {
				return
			}
			t.Fatalf("%s invalid XML: %v\n%s", name, err, string(data))
		}
	}
}

func readZipEntries(t *testing.T, data []byte) ([]*zip.File, map[string][]byte) {
	t.Helper()
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatalf("open epub zip: %v", err)
	}
	files := make([]*zip.File, 0, len(zr.File))
	contents := make(map[string][]byte, len(zr.File))
	for _, f := range zr.File {
		files = append(files, f)
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("open entry %s: %v", f.Name, err)
		}
		b, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatalf("read entry %s: %v", f.Name, err)
		}
		contents[f.Name] = b
	}
	return files, contents
}

func TestExportSpaceRejectsEmptyBundle(t *testing.T) {
	if _, err := ExportSpace(nil, Options{}); err != transfer.ErrEmptyScope {
		t.Fatalf("expected ErrEmptyScope, got %v", err)
	}
	empty := transfer.NewExportBundle("sp1", "Docs", "Proj", "", "zh-CN", transfer.ContentModeApproved)
	if _, err := ExportSpace(empty, Options{}); err != transfer.ErrEmptyScope {
		t.Fatalf("expected ErrEmptyScope for empty bundle, got %v", err)
	}
}

func TestExportSpaceFullStructureAndAllKDocBlocks(t *testing.T) {
	ctx := context.Background()
	pngBytes := tinyPNG(t)
	mermaidCode := "graph TD\n  A-->B"
	mSum := sha256.Sum256([]byte(transfer.CanonicalMermaidCode(mermaidCode)))
	mSha := hex.EncodeToString(mSum[:])

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			if assetID == "ast-img" {
				return &transfer.ExportAsset{
					AssetID:        "ast-img",
					Filename:       "arch.png",
					MediaType:      "image/png",
					ByteSize:       int64(len(pngBytes)),
					Data:           pngBytes,
					DefaultAltText: "Architecture",
				}, nil
			}
			if assetID == "ast-att" {
				return &transfer.ExportAsset{
					AssetID:   "ast-att",
					Filename:  "spec.pdf",
					MediaType: "application/pdf",
					ByteSize:  2048,
				}, nil
			}
			return nil, nil
		},
		Snippet: func(_ context.Context, snippetID string, revision int64) (*transfer.SnippetContent, error) {
			if snippetID == "snp-1" && revision == 2 {
				return &transfer.SnippetContent{
					SnippetID: "snp-1",
					Revision:  2,
					Locale:    "zh-CN",
					Blocks: []map[string]any{
						{
							"type": "paragraph",
							"id":   "snp-p1",
							"content": []any{
								map[string]any{"type": "text", "text": "Snippet body content"},
							},
						},
					},
				}, nil
			}
			return nil, nil
		},
		DocumentRef: func(_ context.Context, documentID, blockID string) (*transfer.DocumentRefContent, error) {
			if documentID == "doc-2" {
				return &transfer.DocumentRefContent{
					DocumentID:    "doc-2",
					DocumentTitle: "API 概览",
					BlockID:       blockID,
					Blocks: []map[string]any{
						{
							"type": "paragraph",
							"id":   "ref-p1",
							"content": []any{
								map[string]any{"type": "text", "text": "Referenced excerpt"},
							},
						},
					},
				}, nil
			}
			return nil, nil
		},
		User: func(_ context.Context, userID string) (string, bool) {
			if userID == "usr-1" {
				return "Alice", true
			}
			return "", false
		},
		API: func(_ context.Context, apiDefID, opID string) (*transfer.APIRefInfo, bool) {
			return &transfer.APIRefInfo{
				APIDefinitionID: apiDefID,
				Title:           "Create Item",
				OperationID:     opID,
				Method:          "POST",
				Path:            "/v1/items",
			}, true
		},
		Mermaid: func(_ context.Context, codeSha256 string) (*transfer.MermaidRender, error) {
			if codeSha256 == mSha {
				return &transfer.MermaidRender{
					CodeSha256: mSha,
					MediaType:  "image/png",
					ByteSize:   int64(len(pngBytes)),
					WidthPx:    2,
					HeightPx:   2,
					Data:       pngBytes,
				}, nil
			}
			return nil, nil
		},
	}

	doc1Body := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "heading",
				"id":    "h-intro",
				"attrs": map[string]any{"level": 1},
				"content": []any{
					map[string]any{"type": "text", "text": "快速开始"},
				},
			},
			map[string]any{
				"type":  "paragraph",
				"id":    "p-marks",
				"attrs": map[string]any{"align": "left", "indent": 1},
				"content": []any{
					map[string]any{"type": "text", "text": "Text & <script>alert(1)</script> "},
					map[string]any{"type": "text", "text": "bold", "marks": []any{map[string]any{"type": "bold"}}},
					map[string]any{"type": "text", "text": " "},
					map[string]any{"type": "text", "text": "去 API 概览", "marks": []any{
						map[string]any{"type": "documentLink", "attrs": map[string]any{"documentId": "doc-2", "blockId": "h-api", "occurrenceId": "occ-1"}},
					}},
					map[string]any{"type": "text", "text": " "},
					map[string]any{"type": "text", "text": "外部悬空文档", "marks": []any{
						map[string]any{"type": "documentLink", "attrs": map[string]any{"documentId": "doc-outside", "occurrenceId": "occ-2"}},
					}},
					map[string]any{"type": "hardBreak"},
					map[string]any{"type": "mention", "attrs": map[string]any{"userId": "usr-1"}},
					map[string]any{"type": "inlineMath", "attrs": map[string]any{"latex": `\alpha + \frac{1}{2}`}},
				},
			},
			map[string]any{
				"type": "blockquote",
				"id":   "bq-1",
				"content": []any{
					map[string]any{"type": "paragraph", "id": "bq-p1", "content": []any{map[string]any{"type": "text", "text": "Quoted text"}}},
				},
			},
			map[string]any{
				"type":  "codeBlock",
				"id":    "cb-1",
				"attrs": map[string]any{"language": "go"},
				"content": []any{
					map[string]any{"type": "text", "text": `fmt.Println("hi & bye")`},
				},
			},
			map[string]any{"type": "divider", "id": "div-1"},
			map[string]any{
				"type": "bulletList",
				"id":   "bl-1",
				"content": []any{
					map[string]any{"type": "listItem", "id": "li-1", "content": []any{
						map[string]any{"type": "paragraph", "id": "bl-p1", "content": []any{map[string]any{"type": "text", "text": "Bullet A"}}},
					}},
				},
			},
			map[string]any{
				"type":  "orderedList",
				"id":    "ol-1",
				"attrs": map[string]any{"start": 3},
				"content": []any{
					map[string]any{"type": "listItem", "id": "li-2", "content": []any{
						map[string]any{"type": "paragraph", "id": "ol-p1", "content": []any{map[string]any{"type": "text", "text": "Step Three"}}},
					}},
				},
			},
			map[string]any{
				"type": "taskList",
				"id":   "tl-1",
				"content": []any{
					map[string]any{"type": "taskItem", "id": "ti-1", "attrs": map[string]any{"checked": true}, "content": []any{
						map[string]any{"type": "paragraph", "id": "tl-p1", "content": []any{map[string]any{"type": "text", "text": "Done task"}}},
					}},
				},
			},
			map[string]any{
				"type": "table",
				"id":   "tbl-1",
				"content": []any{
					map[string]any{"type": "tableRow", "id": "tr-1", "content": []any{
						map[string]any{"type": "tableHeader", "id": "thc-1", "attrs": map[string]any{"colspan": 2}, "content": []any{
							map[string]any{"type": "paragraph", "id": "th-1", "content": []any{map[string]any{"type": "text", "text": "Header"}}},
						}},
					}},
					map[string]any{"type": "tableRow", "id": "tr-2", "content": []any{
						map[string]any{"type": "tableCell", "id": "tdc-1", "attrs": map[string]any{"backgroundColor": "#EFF6FF"}, "content": []any{
							map[string]any{"type": "paragraph", "id": "td-1", "content": []any{map[string]any{"type": "text", "text": "Cell A"}}},
						}},
						map[string]any{"type": "tableCell", "id": "tdc-2", "content": []any{
							map[string]any{"type": "paragraph", "id": "td-2", "content": []any{map[string]any{"type": "text", "text": "Cell B"}}},
						}},
					}},
				},
			},
			map[string]any{
				"type":  "callout",
				"id":    "co-1",
				"attrs": map[string]any{"kind": "tip"},
				"content": []any{
					map[string]any{"type": "paragraph", "id": "co-p1", "content": []any{map[string]any{"type": "text", "text": "Helpful tip"}}},
				},
			},
			map[string]any{
				"type": "steps",
				"id":   "st-1",
				"content": []any{
					map[string]any{"type": "step", "id": "stp-1", "content": []any{
						map[string]any{"type": "paragraph", "id": "st-p1", "content": []any{map[string]any{"type": "text", "text": "First step"}}},
					}},
				},
			},
			map[string]any{
				"type": "tabs",
				"id":   "tb-1",
				"content": []any{
					map[string]any{"type": "tab", "id": "tab-1", "attrs": map[string]any{"label": "Go"}, "content": []any{
						map[string]any{"type": "paragraph", "id": "tb-p1", "content": []any{map[string]any{"type": "text", "text": "Go SDK"}}},
					}},
				},
			},
			map[string]any{
				"type":  "details",
				"id":    "dt-1",
				"attrs": map[string]any{"summary": "More info"},
				"content": []any{
					map[string]any{"type": "paragraph", "id": "dt-p1", "content": []any{map[string]any{"type": "text", "text": "Expanded detail"}}},
				},
			},
			map[string]any{"type": "image", "id": "img-1", "attrs": map[string]any{"assetId": "ast-img", "altText": "Diagram", "width": 320}},
			map[string]any{"type": "attachment", "id": "att-1", "attrs": map[string]any{"assetId": "ast-att"}},
			map[string]any{"type": "snippetRef", "id": "snp-ref-1", "attrs": map[string]any{"snippetId": "snp-1", "revision": 2}},
			map[string]any{"type": "documentRef", "id": "doc-ref-1", "attrs": map[string]any{"documentId": "doc-2", "blockId": "h-api"}},
			map[string]any{"type": "documentRef", "id": "doc-ref-secret", "attrs": map[string]any{"documentId": "doc-secret-999", "blockId": "p-hidden"}},
			map[string]any{"type": "apiRef", "id": "api-1", "attrs": map[string]any{"apiDefinitionId": "api-def-1", "operationId": "createItem"}},
			map[string]any{"type": "embed", "id": "emb-1", "attrs": map[string]any{"provider": "youtube", "resourceId": "dQw4w9WgXcQ"}},
			map[string]any{"type": "mathBlock", "id": "mb-1", "attrs": map[string]any{"latex": `\sum_{i=1}^{n} x_i^2`, "align": "center"}},
			map[string]any{"type": "mathBlock", "id": "mb-2", "attrs": map[string]any{"latex": `\begin{pmatrix}1 & 2\\3 & 4\end{pmatrix}`}},
			map[string]any{"type": "mermaidBlock", "id": "mm-1", "attrs": map[string]any{"code": mermaidCode}},
			map[string]any{"type": "mermaidBlock", "id": "mm-2", "attrs": map[string]any{"code": "sequenceDiagram\n  A->>B: Hi"}},
		},
	}
	doc2Body := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "heading",
				"id":    "h-api",
				"attrs": map[string]any{"level": 2},
				"content": []any{
					map[string]any{"type": "text", "text": "接口细节"},
				},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "p-api",
				"content": []any{
					map[string]any{"type": "text", "text": "API body."},
				},
			},
		},
	}

	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:     "spc-1",
		SpaceName:   "产品知识库",
		ProjectName: "DocFabric",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:       "fld-1",
				Kind:     transfer.NodeKindFolder,
				Title:    "入门指南",
				Slug:     "getting-started",
				Position: 1,
				Children: []*transfer.TreeNodeInput{
					{
						ID:                  "doc-1",
						Kind:                transfer.NodeKindDocument,
						Title:               "快速开始",
						Slug:                "quickstart",
						Position:            1,
						DocumentID:          "doc-1",
						Readable:            true,
						HasLocale:           true,
						HasApprovedRevision: true,
						Content:             &transfer.DocumentContent{DocumentID: "doc-1", Locale: "zh-CN", Title: "快速开始", Slug: "quickstart", Body: normalizeJSON(t, doc1Body)},
					},
				},
			},
			{
				ID:                  "doc-2",
				Kind:                transfer.NodeKindDocument,
				Title:               "API 概览",
				Slug:                "api-overview",
				Position:            2,
				DocumentID:          "doc-2",
				Readable:            true,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content:             &transfer.DocumentContent{DocumentID: "doc-2", Locale: "zh-CN", Title: "API 概览", Slug: "api-overview", Body: normalizeJSON(t, doc2Body)},
			},
			{
				ID:                  "doc-hidden",
				Kind:                transfer.NodeKindDocument,
				Title:               "TOP_SECRET_TITLE",
				Slug:                "secret",
				Position:            3,
				DocumentID:          "doc-secret-999",
				Readable:            false,
				HasLocale:           true,
				HasApprovedRevision: true,
			},
		},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}

	res, err := ExportSpace(bundle, Options{Modified: time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC)})
	if err != nil {
		t.Fatalf("ExportSpace: %v", err)
	}
	if res.MediaType != MediaType || !strings.HasSuffix(res.Filename, ".epub") {
		t.Fatalf("unexpected result metadata: %+v", res)
	}

	files, contents := readZipEntries(t, res.Data)
	if len(files) < 8 {
		t.Fatalf("expected at least 8 zip entries, got %d", len(files))
	}
	// EPUB spec requires `mimetype` as the first entry stored uncompressed.
	if files[0].Name != "mimetype" || files[0].Method != zip.Store || string(contents["mimetype"]) != MediaType {
		t.Fatalf("invalid mimetype entry: name=%q method=%d body=%q", files[0].Name, files[0].Method, contents["mimetype"])
	}

	for name, b := range contents {
		if strings.HasSuffix(name, ".xml") || strings.HasSuffix(name, ".opf") || strings.HasSuffix(name, ".ncx") || strings.HasSuffix(name, ".xhtml") {
			assertValidXML(t, name, b)
		}
	}

	opf := string(contents["OEBPS/content.opf"])
	if !strings.Contains(opf, `properties="nav"`) {
		t.Fatalf("content.opf missing nav property")
	}
	if !strings.Contains(opf, `properties="mathml"`) {
		t.Fatalf("content.opf missing mathml property on chapter 1")
	}

	doc1XHTML := string(contents["OEBPS/chapters/doc-001.xhtml"])
	if strings.Contains(doc1XHTML, "<script>alert(1)</script>") {
		t.Fatalf("unescaped script tag leaked into XHTML")
	}
	if strings.Contains(doc1XHTML, "TOP_SECRET_TITLE") || strings.Contains(doc1XHTML, "doc-secret-999") {
		t.Fatalf("restricted document leaked into XHTML")
	}
	if !strings.Contains(doc1XHTML, `href="doc-002.xhtml#blk-h-api"`) {
		t.Fatalf("expected cross-doc documentLink to resolve to doc-002.xhtml#blk-h-api, got:\n%s", doc1XHTML)
	}
	if strings.Contains(doc1XHTML, "doc-outside") {
		t.Fatalf("out-of-scope documentLink should degrade to plain text")
	}
	if !strings.Contains(doc1XHTML, "<math xmlns=\"http://www.w3.org/1998/Math/MathML\"") {
		t.Fatalf("expected MathML formula in doc-001.xhtml")
	}
	if !strings.Contains(doc1XHTML, "mermaid-") {
		t.Fatalf("expected pre-rendered mermaid image in doc-001.xhtml")
	}

	nav := string(contents["OEBPS/nav.xhtml"])
	if !strings.Contains(nav, `chapters/sec-001.xhtml`) || !strings.Contains(nav, `chapters/doc-001.xhtml`) || !strings.Contains(nav, `chapters/doc-002.xhtml`) {
		t.Fatalf("nav.xhtml missing expected TOC links:\n%s", nav)
	}
	if strings.Contains(nav, "TOP_SECRET_TITLE") {
		t.Fatalf("restricted document leaked into nav.xhtml")
	}

	// Verify expected degradation warnings were recorded.
	codes := make(map[coreapi.ExportWarningCode]bool)
	for _, w := range bundle.Warnings {
		codes[w.Code] = true
	}
	for _, expected := range []coreapi.ExportWarningCode{
		coreapi.ExportWarningLinkTargetOutsideScope,
		coreapi.ExportWarningDocumentRefUnavailable,
		coreapi.ExportWarningMathDegraded,
		coreapi.ExportWarningMermaidDegraded,
	} {
		if !codes[expected] {
			t.Fatalf("expected warning %s in %+v", expected, bundle.Warnings)
		}
	}
}

func TestExportSpaceRichFixtureAndContainerDocHierarchy(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "kdoc-schema", "fixtures", "rich-document.json"))
	if err != nil {
		t.Fatalf("read rich-document.json: %v", err)
	}
	var richBody map[string]any
	if err := json.Unmarshal(raw, &richBody); err != nil {
		t.Fatalf("unmarshal rich-document.json: %v", err)
	}
	pngBytes := tinyPNG(t)
	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			if assetID == "asset-spec-v2" {
				return &transfer.ExportAsset{AssetID: assetID, Filename: "spec.pdf", MediaType: "application/pdf", ByteSize: 1024}, nil
			}
			return &transfer.ExportAsset{AssetID: assetID, Filename: assetID + ".png", MediaType: "image/png", ByteSize: int64(len(pngBytes)), Data: pngBytes}, nil
		},
		Snippet: func(_ context.Context, snippetID string, rev int64) (*transfer.SnippetContent, error) {
			return &transfer.SnippetContent{
				SnippetID: snippetID, Revision: rev,
				Blocks: []map[string]any{{"type": "paragraph", "id": "snp-p", "content": []any{map[string]any{"type": "text", "text": "Snippet text"}}}},
			}, nil
		},
		DocumentRef: func(_ context.Context, docID, blockID string) (*transfer.DocumentRefContent, error) {
			return &transfer.DocumentRefContent{
				DocumentID: docID, DocumentTitle: "Child Doc", BlockID: blockID,
				Blocks: []map[string]any{{"type": "paragraph", "id": blockID, "content": []any{map[string]any{"type": "text", "text": "Ref text"}}}},
			}, nil
		},
	}

	childBody := normalizeJSON(t, map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "ch-p1", "content": []any{map[string]any{"type": "text", "text": "Child content"}}},
		},
	})

	bundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "sp-rich",
		SpaceName:   "Rich Space",
		ProjectName: "DocFabric",
		Locale:      "en",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:                  "doc-parent",
				Kind:                transfer.NodeKindDocument,
				Title:               "Parent Guide",
				Slug:                "parent-guide",
				Position:            1,
				DocumentID:          "doc-parent",
				Readable:            true,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content:             &transfer.DocumentContent{DocumentID: "doc-parent", Locale: "en", Title: "Parent Guide", Slug: "parent-guide", Body: richBody},
				Children: []*transfer.TreeNodeInput{
					{
						ID:                  "doc-child",
						Kind:                transfer.NodeKindDocument,
						Title:               "Child Doc",
						Slug:                "child-doc",
						Position:            1,
						DocumentID:          "doc-child",
						Readable:            true,
						HasLocale:           true,
						HasApprovedRevision: true,
						Content:             &transfer.DocumentContent{DocumentID: "doc-child", Locale: "en", Title: "Child Doc", Slug: "child-doc", Body: childBody},
					},
				},
			},
		},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}

	res, err := ExportSpace(bundle, Options{})
	if err != nil {
		t.Fatalf("ExportSpace: %v", err)
	}
	files, contents := readZipEntries(t, res.Data)
	if files[0].Name != "mimetype" || files[0].Method != zip.Store {
		t.Fatalf("unexpected mimetype header")
	}
	for name, b := range contents {
		if strings.HasSuffix(name, ".xml") || strings.HasSuffix(name, ".opf") || strings.HasSuffix(name, ".ncx") || strings.HasSuffix(name, ".xhtml") {
			assertValidXML(t, name, b)
		}
	}
	ncx := string(contents["OEBPS/toc.ncx"])
	if !strings.Contains(ncx, "Parent Guide") || !strings.Contains(ncx, "Child Doc") {
		t.Fatalf("toc.ncx missing parent/child hierarchy:\n%s", ncx)
	}
}

func TestExportSpaceCoverInheritOverrideNoneAndDisabled(t *testing.T) {
	ctx := context.Background()
	spaceCover := tinyPNG(t)
	customCover := tinyPNG(t)
	logoBytes := tinyPNG(t)

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			switch assetID {
			case "ast-space-cover":
				return &transfer.ExportAsset{AssetID: assetID, Filename: "space-cover.png", MediaType: "image/png", Data: spaceCover}, nil
			case "ast-custom-cover":
				return &transfer.ExportAsset{AssetID: assetID, Filename: "custom-cover.png", MediaType: "image/png", Data: customCover}, nil
			case "ast-logo":
				return &transfer.ExportAsset{AssetID: assetID, Filename: "logo.png", MediaType: "image/png", Data: logoBytes}, nil
			default:
				return nil, os.ErrNotExist
			}
		},
	}

	docBody := normalizeJSON(t, map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": "Hello EPUB"}}},
		},
	})
	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:                "sp-cov",
		SpaceName:              "Cover Space",
		SpaceCoverImageAssetID: "ast-space-cover",
		ProjectName:            "DocFabric",
		Locale:                 "zh-CN",
		ContentMode:            transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:                  "doc-1",
				Kind:                transfer.NodeKindDocument,
				Title:               "Doc One",
				Slug:                "doc-one",
				Position:            1,
				DocumentID:          "doc-1",
				Readable:            true,
				HasLocale:           true,
				HasApprovedRevision: true,
				Content:             &transfer.DocumentContent{DocumentID: "doc-1", Locale: "zh-CN", Title: "Doc One", Slug: "doc-one", Body: docBody},
			},
		},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}

	// 1. Default / inherit uses Space cover image & embeds OPF cover metadata
	resInherit, err := ExportSpaceWithResolver(ctx, bundle, Options{}, resolver)
	if err != nil {
		t.Fatalf("ExportSpaceWithResolver inherit: %v", err)
	}
	_, contentsInherit := readZipEntries(t, resInherit.Data)
	opfInherit := string(contentsInherit["OEBPS/content.opf"])
	if !strings.Contains(opfInherit, `properties="cover-image"`) || !strings.Contains(opfInherit, `<meta name="cover" content="cover-image"/>`) {
		t.Fatalf("expected OPF cover-image metadata in inherit mode:\n%s", opfInherit)
	}
	coverInherit := string(contentsInherit["OEBPS/cover.xhtml"])
	if !strings.Contains(coverInherit, `class="df-cover-image"`) {
		t.Fatalf("expected df-cover-image in OEBPS/cover.xhtml:\n%s", coverInherit)
	}
	assertValidXML(t, "OEBPS/cover.xhtml", contentsInherit["OEBPS/cover.xhtml"])
	assertValidXML(t, "OEBPS/content.opf", contentsInherit["OEBPS/content.opf"])

	// 2. Manual override (custom) with logo & footer
	customMode := coreapi.CoverImageModeCustom
	customID := coreapi.Id("ast-custom-cover")
	logoID := coreapi.Id("ast-logo")
	resCustom, err := ExportSpaceWithResolver(ctx, bundle, Options{
		EpubOptions: &coreapi.EpubOptions{
			CoverImageMode:    &customMode,
			CoverImageAssetId: nullable.NewNullableWithValue(customID),
			CoverLogoAssetId:  nullable.NewNullableWithValue(logoID),
			CoverTitle:        nullable.NewNullableWithValue("定制封面标题"),
			CoverFooterText:   nullable.NewNullableWithValue("© 2026 定制页脚"),
		},
	}, resolver)
	if err != nil {
		t.Fatalf("ExportSpaceWithResolver custom: %v", err)
	}
	_, contentsCustom := readZipEntries(t, resCustom.Data)
	coverCustom := string(contentsCustom["OEBPS/cover.xhtml"])
	if !strings.Contains(coverCustom, "定制封面标题") ||
		!strings.Contains(coverCustom, "© 2026 定制页脚") ||
		!strings.Contains(coverCustom, `class="df-cover-logo"`) ||
		!strings.Contains(coverCustom, `class="df-cover-image"`) {
		t.Fatalf("expected custom cover title, logo, image and footer:\n%s", coverCustom)
	}

	// 3. CoverImageModeNone suppresses cover image while keeping cover.xhtml
	noneMode := coreapi.CoverImageModeNone
	resNone, err := ExportSpaceWithResolver(ctx, bundle, Options{
		EpubOptions: &coreapi.EpubOptions{
			CoverImageMode: &noneMode,
		},
	}, resolver)
	if err != nil {
		t.Fatalf("ExportSpaceWithResolver none: %v", err)
	}
	_, contentsNone := readZipEntries(t, resNone.Data)
	if strings.Contains(string(contentsNone["OEBPS/content.opf"]), `properties="cover-image"`) {
		t.Fatalf("CoverImageModeNone should not emit cover-image in OPF")
	}
	if strings.Contains(string(contentsNone["OEBPS/cover.xhtml"]), `df-cover-image`) {
		t.Fatalf("CoverImageModeNone should not render df-cover-image")
	}

	// 4. IncludeCover=false omits cover.xhtml completely
	incFalse := false
	resNoCover, err := ExportSpaceWithResolver(ctx, bundle, Options{
		EpubOptions: &coreapi.EpubOptions{
			IncludeCover: &incFalse,
		},
	}, resolver)
	if err != nil {
		t.Fatalf("ExportSpaceWithResolver includeCover=false: %v", err)
	}
	_, contentsNoCover := readZipEntries(t, resNoCover.Data)
	if _, exists := contentsNoCover["OEBPS/cover.xhtml"]; exists {
		t.Fatalf("includeCover=false must not write OEBPS/cover.xhtml")
	}
	if strings.Contains(string(contentsNoCover["OEBPS/content.opf"]), `cover.xhtml`) {
		t.Fatalf("includeCover=false must not reference cover.xhtml in content.opf")
	}
	assertValidXML(t, "OEBPS/nav.xhtml", contentsNoCover["OEBPS/nav.xhtml"])
}

func TestEpubCalloutLabelsAlignAcrossLocales(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema": "kdoc", "version": float64(1), "type": "document",
		"content": []any{
			map[string]any{"type": "callout", "id": "c-1", "attrs": map[string]any{"kind": "info"}, "content": []any{
				map[string]any{"type": "paragraph", "id": "p-1", "content": []any{map[string]any{"type": "text", "text": "Body 1"}}},
			}},
			map[string]any{"type": "callout", "id": "c-2", "attrs": map[string]any{"kind": "tip"}, "content": []any{
				map[string]any{"type": "paragraph", "id": "p-2", "content": []any{map[string]any{"type": "text", "text": "Body 2"}}},
			}},
			map[string]any{"type": "callout", "id": "c-3", "attrs": map[string]any{"kind": "danger"}, "content": []any{
				map[string]any{"type": "paragraph", "id": "p-3", "content": []any{map[string]any{"type": "text", "text": "Body 3"}}},
			}},
		},
	}

	exportChapter := func(locale string) string {
		bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
			DocumentID: "doc-epub-" + locale, Locale: locale, Title: "EPUB " + locale, Slug: "epub", Body: body,
		}, nil)
		if err != nil {
			t.Fatalf("BuildSingleDocumentBundle(%s): %v", locale, err)
		}
		res, err := ExportSpace(bundle, Options{})
		if err != nil {
			t.Fatalf("ExportSpace(%s): %v", locale, err)
		}
		_, contents := readZipEntries(t, res.Data)
		for name, b := range contents {
			if strings.HasPrefix(name, "OEBPS/chapters/") && strings.HasSuffix(name, ".xhtml") {
				return string(b)
			}
		}
		t.Fatalf("no chapter xhtml found for %s", locale)
		return ""
	}

	zhXHTML := exportChapter("zh-CN")
	for _, want := range []string{`<div class="df-callout-title">说明</div>`, `<div class="df-callout-title">提示</div>`, `<div class="df-callout-title">重要</div>`} {
		if !strings.Contains(zhXHTML, want) {
			t.Fatalf("zh-CN epub missing %s:\n%s", want, zhXHTML)
		}
	}

	enXHTML := exportChapter("en-US")
	for _, want := range []string{`<div class="df-callout-title">Note</div>`, `<div class="df-callout-title">Tip</div>`, `<div class="df-callout-title">Important</div>`} {
		if !strings.Contains(enXHTML, want) {
			t.Fatalf("en-US epub missing %s:\n%s", want, enXHTML)
		}
	}

	frXHTML := exportChapter("fr-FR")
	if !strings.Contains(frXHTML, `<div class="df-callout-title">Astuce</div>`) {
		t.Fatalf("fr-FR epub missing Astuce:\n%s", frXHTML)
	}
}

func TestEpubMathBlockAlignmentClassesAndCSS(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{"type": "mathBlock", "id": "m-l", "attrs": map[string]any{"latex": `E = mc^2`, "align": "left"}},
			map[string]any{"type": "mathBlock", "id": "m-c", "attrs": map[string]any{"latex": `a + b`, "align": "center"}},
			map[string]any{"type": "mathBlock", "id": "m-r", "attrs": map[string]any{"latex": `x^2`, "align": "right"}},
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-epub-math-align", Locale: "zh-CN", Title: "Math Align", Slug: "math-align", Body: body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	res, err := ExportSpace(bundle, Options{})
	if err != nil {
		t.Fatalf("ExportSpace: %v", err)
	}
	_, contents := readZipEntries(t, res.Data)
	css := string(contents["OEBPS/styles/book.css"])
	for _, wantCSS := range []string{
		`div.df-math-left math[display="block"] { margin-left: 0; margin-right: auto; }`,
		`div.df-math-right math[display="block"] { margin-left: auto; margin-right: 0; }`,
	} {
		if !strings.Contains(css, wantCSS) {
			t.Fatalf("handbook.css missing %q", wantCSS)
		}
	}
	var chapter string
	for name, b := range contents {
		if strings.HasPrefix(name, "OEBPS/chapters/") && strings.HasSuffix(name, ".xhtml") {
			chapter = string(b)
			break
		}
	}
	for _, wantClass := range []string{`class="df-math-block df-math-left"`, `class="df-math-block"`, `class="df-math-block df-math-right"`} {
		if !strings.Contains(chapter, wantClass) {
			t.Fatalf("chapter xhtml missing %q:\n%s", wantClass, chapter)
		}
	}
}
