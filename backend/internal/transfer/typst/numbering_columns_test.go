package typst_test

import (
	"context"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nestedfixture"
	"github.com/jacktea/DocFabric/backend/internal/transfer/typst"
)

func TestTypstNumberingListCyclesAndColumnsCompile(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h-unnum",
				"attrs":   map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "Cover Intro"}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "h-num-1",
				"attrs":   map[string]any{"level": float64(1), "numbering": true},
				"content": []any{map[string]any{"type": "text", "text": "System Architecture"}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "h-num-2",
				"attrs":   map[string]any{"level": float64(2), "numbering": true, "numberingStart": float64(4)},
				"content": []any{map[string]any{"type": "text", "text": "Layout Grid"}},
			},
			map[string]any{
				"type": "bulletList",
				"id":   "bl-1",
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "li-b1",
						"content": []any{
							map[string]any{"type": "paragraph", "id": "pb1", "content": []any{map[string]any{"type": "text", "text": "Bullet L1"}}},
							map[string]any{
								"type": "bulletList",
								"id":   "bl-2",
								"content": []any{
									map[string]any{
										"type": "listItem",
										"id":   "li-b2",
										"content": []any{
											map[string]any{"type": "paragraph", "id": "pb2", "content": []any{map[string]any{"type": "text", "text": "Bullet L2"}}},
											map[string]any{
												"type": "bulletList",
												"id":   "bl-3",
												"content": []any{
													map[string]any{"type": "listItem", "id": "li-b3", "content": []any{map[string]any{"type": "paragraph", "id": "pb3", "content": []any{map[string]any{"type": "text", "text": "Bullet L3"}}}}},
												},
											},
										},
									},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "orderedList",
				"id":    "ol-1",
				"attrs": map[string]any{"start": float64(3)},
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "li-o1",
						"content": []any{
							map[string]any{"type": "paragraph", "id": "po1", "content": []any{map[string]any{"type": "text", "text": "Ordered L1 start 3"}}},
							map[string]any{
								"type":  "orderedList",
								"id":    "ol-2",
								"attrs": map[string]any{"start": float64(1)},
								"content": []any{
									map[string]any{"type": "listItem", "id": "li-o2", "content": []any{map[string]any{"type": "paragraph", "id": "po2", "content": []any{map[string]any{"type": "text", "text": "Ordered L2 alpha"}}}}},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "columns",
				"id":    "cols-typst",
				"attrs": map[string]any{"gap": float64(16)},
				"content": []any{
					map[string]any{
						"type":  "column",
						"id":    "col-1",
						"attrs": map[string]any{"width": float64(40)},
						"content": []any{
							map[string]any{
								"type": "table",
								"id":   "tbl-col",
								"content": []any{
									map[string]any{
										"type": "tableRow",
										"id":   "tr-col",
										"content": []any{
											map[string]any{"type": "tableCell", "id": "tc-col", "content": []any{map[string]any{"type": "paragraph", "id": "pt", "content": []any{map[string]any{"type": "text", "text": "Nested table"}}}}},
										},
									},
								},
							},
						},
					},
					map[string]any{
						"type":  "column",
						"id":    "col-2",
						"attrs": map[string]any{"width": float64(60)},
						"content": []any{
							map[string]any{"type": "image", "id": "img-col", "attrs": map[string]any{"assetId": "asset-mx-png", "altText": "Parallel Diagram"}},
						},
					},
				},
			},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-typst-num-cols",
		Locale:     "zh-CN",
		Title:      "Typst Numbering & Columns",
		Body:       body,
	}, nestedfixture.Resolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: false, CoverDate: "2026-12-09"})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}

	// Verify explicit numbered heading suppresses double numbering with numbering: none.
	if !strings.Contains(pkg.MainTypst, `#heading(level: 2, numbering: none)[#text(fill: rgb("#64748B"), weight: "semibold")[1] System Architecture]`) {
		t.Errorf("expected explicit numbered heading with numbering: none, got:\n%s", pkg.MainTypst)
	}
	if !strings.Contains(pkg.MainTypst, `#heading(level: 3, numbering: none)[#text(fill: rgb("#64748B"), weight: "semibold")[1.4] Layout Grid]`) {
		t.Errorf("expected explicit restarted heading 1.4, got:\n%s", pkg.MainTypst)
	}
	// Verify #grid columns output with proportional fr tracks & nested container guards.
	if !strings.Contains(pkg.MainTypst, `columns: (40fr, 60fr),`) || !strings.Contains(pkg.MainTypst, `column-gutter: 12.00pt,`) {
		t.Errorf("expected typst #grid with proportional columns and gutter, got:\n%s", pkg.MainTypst)
	}
	if !strings.Contains(pkg.MainTypst, `#df-nested-media(`) {
		t.Errorf("expected image inside column to use #df-nested-media")
	}

	// Verify template.typ includes 3-layer cyclic list & enum directives.
	var templateTyp string
	for _, f := range pkg.Files {
		if f.RelPath == "template.typ" {
			templateTyp = string(f.Data)
			break
		}
	}
	for _, needle := range []string{`circle(radius: 0.17em, fill: rgb("#0F172A"))`, `circle(radius: 0.17em, stroke: 0.75pt + rgb("#0F172A"))`, `square(size: 0.29em, fill: rgb("#0F172A"))`, `numbering("a.", val)`, `numbering("i.", val)`} {
		if !strings.Contains(templateTyp, needle) {
			t.Errorf("template.typ missing %s", needle)
		}
	}

	binPath, err := exec.LookPath("typst")
	if err != nil {
		t.Skip("typst binary not installed; skipping real Typst PDF compile check")
		return
	}

	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		Timeout:         20 * time.Second,
		PackageCacheDir: filepath.Join(t.TempDir(), "cache"),
	})
	res, err := typst.ExportPDF(ctx, bundle, typst.Options{SingleDocument: false, CoverDate: "2026-12-09"}, nestedfixture.Resolver(), compiler)
	if err != nil {
		t.Fatalf("typst.ExportPDF: %v", err)
	}
	if len(res.PDF) < 1000 || !strings.HasPrefix(string(res.PDF[:5]), "%PDF-") {
		t.Fatalf("expected valid compiled PDF bytes, got %d bytes", len(res.PDF))
	}
}
