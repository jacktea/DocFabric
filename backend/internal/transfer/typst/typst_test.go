package typst_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/typst"
	"github.com/oapi-codegen/nullable"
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

func testResolver() transfer.FuncResolver {
	// Generate a valid 16x16 PNG at runtime so Typst decodes it cleanly.
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	for y := 0; y < 16; y++ {
		for x := 0; x < 16; x++ {
			img.Set(x, y, color.RGBA{R: 37, G: 99, B: 235, A: 255})
		}
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		panic(err)
	}
	pngBytes := pngBuf.Bytes()
	return transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			switch assetID {
			case "asset-dashboard-cn", "asset-onboarding", "asset-logo":
				return &transfer.ExportAsset{
					AssetID:   assetID,
					Filename:  assetID + ".png",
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

func TestGenerateAll20KDocBlocksAndInjectionEscaping(t *testing.T) {
	t.Parallel()

	rich := loadRichDocumentFixture(t)
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-rich",
		Locale:     "zh-CN",
		Title:      "Rich Document",
		Body:       rich,
	}, testResolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{
		SingleDocument: true,
		CoverDate:      "2026-11-29",
	})
	if err != nil {
		t.Fatalf("typst.Generate err: %v", err)
	}
	if !pkg.UsesMitex {
		t.Fatalf("expected rich document math blocks to enable mitex import")
	}

	src := pkg.MainTypst
	checks := []string{
		`#import "@preview/mitex:0.2.7": mitex, mi`,
		`#import "template.typ": *`,
		`paper: "a4"`,
		`include-cover: false`,
		`include-toc: false`,
		`number-sections: false`,
		`#strong[All]`,
		`#emph[seven]`,
		`#underline[marks]`,
		`#strike[one]`,
		`#raw("run", block: false)`,
		`#highlight(fill: rgb("#FEF08A"))[each]`,
		`#link("https://example.org/rich")[link]`,
		`\@Alice Reviewer`,
		`#df-quote[`,
		`#df-codeblock("go", "fmt.Println(\"kdoc\")")`,
		`#line(length: 100%`,
		`table.header(`,
		`repeat: true`,
		`#df-callout("warning"`,
		`#df-callout("danger"`,
		`#df-step(1,`,
		`#df-tab("With images"`,
		`#df-details("Data sources"`,
		`Copyright DocFabric.`,
		`#df-card("引用: Glossary"`,
		`#df-card("API 引用"`,
		`#df-card("YouTube 视频"`,
		`#df-card("Vimeo 视频"`,
		`mitex("E = mc^2")`,
		`#mi("a^2 + b^2 = c^2")`,
		`☑`,
		`#enum(start: 4,`,
	}
	for _, want := range checks {
		if !strings.Contains(src, want) {
			t.Fatalf("expected %q in generated typst source:\n%s", want, src)
		}
	}

	// Verify asset files are staged in sandbox source package.
	fileMap := make(map[string]bool)
	for _, f := range pkg.Files {
		fileMap[f.RelPath] = true
	}
	for _, wantFile := range []string{"template.typ", "assets/asset-dashboard-cn.png", "assets/asset-onboarding.png"} {
		if !fileMap[wantFile] {
			t.Fatalf("missing staged file %q in %v", wantFile, fileMap)
		}
	}
}

func TestTypstInjectionEscapingAndMergedTableSpans(t *testing.T) {
	t.Parallel()

	malicious := `#import "/etc/passwd": * // $a$ @bad <evil> [brackets] *bold* _em_ ` + "`raw`" + ` = heading`
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   "blk-inj",
				"content": []any{
					map[string]any{"type": "text", "text": malicious},
				},
			},
			map[string]any{
				"type": "table",
				"id":   "blk-tbl",
				"attrs": map[string]any{
					"borderColor":   "#2563EB",
					"borderOpacity": float64(50),
				},
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "r1",
						"content": []any{
							map[string]any{
								"type":  "tableHeader",
								"id":    "h1",
								"attrs": map[string]any{"colspan": float64(2), "backgroundColor": "#DBEAFE", "backgroundOpacity": float64(50)},
								"content": []any{
									map[string]any{"type": "paragraph", "id": "hp1", "content": []any{map[string]any{"type": "text", "text": "Merged Header"}}},
								},
							},
						},
					},
					map[string]any{
						"type": "tableRow",
						"id":   "r2",
						"content": []any{
							map[string]any{
								"type":  "tableCell",
								"id":    "c1",
								"attrs": map[string]any{"rowspan": float64(1)},
								"content": []any{
									map[string]any{"type": "paragraph", "id": "cp1", "content": []any{map[string]any{"type": "text", "text": "A"}}},
								},
							},
							map[string]any{
								"type": "tableCell",
								"id":   "c2",
								"content": []any{
									map[string]any{"type": "paragraph", "id": "cp2", "content": []any{map[string]any{"type": "text", "text": "B"}}},
								},
							},
						},
					},
				},
			},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-inj",
		Locale:     "zh-CN",
		Title:      `Inject #panic("x")`,
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
	if err != nil {
		t.Fatalf("Generate err: %v", err)
	}
	if strings.Contains(pkg.MainTypst, `#import "/etc/passwd"`) {
		t.Fatalf("unescaped #import directive leaked into Typst source:\n%s", pkg.MainTypst)
	}
	if !strings.Contains(pkg.MainTypst, `\#import`) || !strings.Contains(pkg.MainTypst, `\<evil\>`) || !strings.Contains(pkg.MainTypst, `\$a\$`) {
		t.Fatalf("expected strict escaping of Typst metacharacters:\n%s", pkg.MainTypst)
	}
	if !strings.Contains(pkg.MainTypst, `colspan: 2`) || !strings.Contains(pkg.MainTypst, `table.header(`) {
		t.Fatalf("expected merged colspan and table.header in table:\n%s", pkg.MainTypst)
	}
}

// kdocTableBody builds a single-document KDoc body containing one table.
func kdocTableBody(rows ...[]any) map[string]any {
	rowNodes := make([]any, 0, len(rows))
	for rowIndex, cells := range rows {
		rowNodes = append(rowNodes, map[string]any{
			"type":    "tableRow",
			"id":      fmt.Sprintf("row-%d", rowIndex),
			"content": cells,
		})
	}
	return map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "table",
				"id":      "tbl-1",
				"attrs":   map[string]any{},
				"content": rowNodes,
			},
		},
	}
}

func kdocTableCell(cellType, id string, attrs map[string]any, text string) map[string]any {
	cell := map[string]any{
		"type": cellType,
		"id":   id,
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      id + "-p",
				"content": []any{map[string]any{"type": "text", "text": text}},
			},
		},
	}
	if attrs != nil {
		cell["attrs"] = attrs
	}
	return cell
}

func TestTypstTableColumnsFollowCellColwidth(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		body map[string]any
		want string
	}{
		{
			name: "known widths keep ratios and unsized columns fall back to the mean",
			body: kdocTableBody(
				[]any{
					kdocTableCell("tableHeader", "h1", map[string]any{"colwidth": []any{float64(151)}}, "H1"),
					kdocTableCell("tableHeader", "h2", map[string]any{"colwidth": []any{float64(230)}}, "H2"),
					kdocTableCell("tableHeader", "h3", map[string]any{"colwidth": []any{float64(96)}}, "H3"),
					kdocTableCell("tableHeader", "h4", nil, "H4"),
				},
				[]any{
					kdocTableCell("tableCell", "c1", map[string]any{"colwidth": []any{float64(151)}}, "A"),
					kdocTableCell("tableCell", "c2", map[string]any{"colwidth": []any{float64(230)}}, "B"),
					kdocTableCell("tableCell", "c3", map[string]any{"colwidth": []any{float64(96)}}, "C"),
					kdocTableCell("tableCell", "c4", nil, "D"),
				},
			),
			want: "columns: (151fr, 230fr, 96fr, 159fr)",
		},
		{
			name: "colspan colwidth entries map onto grid columns",
			body: kdocTableBody(
				[]any{
					kdocTableCell("tableHeader", "h1", map[string]any{"colspan": float64(2), "colwidth": []any{float64(200), float64(300)}}, "Merged"),
					kdocTableCell("tableHeader", "h2", map[string]any{"colwidth": []any{float64(100)}}, "H3"),
				},
				[]any{
					kdocTableCell("tableCell", "c1", map[string]any{"colwidth": []any{float64(200)}}, "A"),
					kdocTableCell("tableCell", "c2", map[string]any{"colwidth": []any{float64(300)}}, "B"),
					kdocTableCell("tableCell", "c3", map[string]any{"colwidth": []any{float64(100)}}, "C"),
				},
			),
			want: "columns: (200fr, 300fr, 100fr)",
		},
		{
			name: "rowspan cells keep later rows aligned with their grid columns",
			body: kdocTableBody(
				[]any{
					kdocTableCell("tableHeader", "h1", map[string]any{"rowspan": float64(2), "colwidth": []any{float64(120)}}, "Tall"),
					kdocTableCell("tableHeader", "h2", map[string]any{"colwidth": []any{float64(240)}}, "H2"),
				},
				[]any{
					kdocTableCell("tableCell", "c2", map[string]any{"colwidth": []any{float64(240)}}, "B"),
				},
			),
			want: "columns: (120fr, 240fr)",
		},
		{
			name: "tables without authored widths stay equal",
			body: kdocTableBody(
				[]any{
					kdocTableCell("tableHeader", "h1", nil, "H1"),
					kdocTableCell("tableHeader", "h2", nil, "H2"),
				},
				[]any{
					kdocTableCell("tableCell", "c1", nil, "A"),
					kdocTableCell("tableCell", "c2", nil, "B"),
				},
			),
			want: "columns: (1fr, 1fr)",
		},
		{
			name: "fully sized table wraps in df-sized-table with exact pt width",
			body: kdocTableBody(
				[]any{
					kdocTableCell("tableHeader", "h1", map[string]any{"colwidth": []any{float64(100)}}, "H1"),
					kdocTableCell("tableHeader", "h2", map[string]any{"colwidth": []any{float64(100)}}, "H2"),
				},
				[]any{
					kdocTableCell("tableCell", "c1", map[string]any{"colwidth": []any{float64(100)}}, "A"),
					kdocTableCell("tableCell", "c2", map[string]any{"colwidth": []any{float64(100)}}, "B"),
				},
			),
			want: "#df-sized-table(150.00pt, table(",
		},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
				DocumentID: "doc-table-width",
				Locale:     "zh-CN",
				Title:      "Table width",
				Body:       tc.body,
			}, nil)
			if err != nil {
				t.Fatalf("BuildSingleDocumentBundle err: %v", err)
			}
			pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
			if err != nil {
				t.Fatalf("Generate err: %v", err)
			}
			if !strings.Contains(pkg.MainTypst, tc.want) {
				t.Fatalf("expected %q in generated Typst source:\n%s", tc.want, pkg.MainTypst)
			}
		})
	}

	t.Run("partial or unset tables do not use df-sized-table and sized narrow/wide tables compile cleanly", func(t *testing.T) {
		t.Parallel()
		for _, body := range []map[string]any{cases[0].body, cases[3].body} {
			bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
				DocumentID: "doc-table-unsized",
				Locale:     "zh-CN",
				Title:      "Table unsized",
				Body:       body,
			}, nil)
			if err != nil {
				t.Fatalf("BuildSingleDocumentBundle err: %v", err)
			}
			pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
			if err != nil {
				t.Fatalf("Generate err: %v", err)
			}
			if strings.Contains(pkg.MainTypst, "#df-sized-table(") {
				t.Fatalf("unexpected df-sized-table for partial/unset table:\n%s", pkg.MainTypst)
			}
		}

		compiler := typst.NewCompiler(typst.CompilerConfig{BinPath: "typst"})
		if _, err := compiler.ResolveBinary(); err != nil {
			t.Skipf("typst binary not available: %v", err)
		}
		for _, tc := range []struct {
			id   string
			body map[string]any
		}{
			{id: "narrow", body: cases[4].body},
			{id: "wide", body: cases[1].body},
		} {
			bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
				DocumentID: "doc-compile-" + tc.id,
				Locale:     "zh-CN",
				Title:      "Compile " + tc.id,
				Body:       tc.body,
			}, nil)
			if err != nil {
				t.Fatalf("BuildSingleDocumentBundle(%s) err: %v", tc.id, err)
			}
			pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
			if err != nil {
				t.Fatalf("Generate(%s) err: %v", tc.id, err)
			}
			res, err := compiler.Compile(context.Background(), pkg)
			if err != nil {
				t.Fatalf("Compile(%s) err: %v", tc.id, err)
			}
			if !strings.HasPrefix(string(res.PDF), "%PDF-") {
				t.Fatalf("Compile(%s) invalid PDF header", tc.id)
			}
		}
	})
}

func TestSpaceBookOptionsHeadingOffsetAndCrossDocLinks(t *testing.T) {
	t.Parallel()

	rev1 := int64(1)
	introBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "intro-h1",
				"attrs":   map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "概述"}},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "intro-p1",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "查看安装指南",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ-install",
									"documentId":   "doc-install",
									"blockId":      "install-prereq",
								},
							},
						},
					},
					map[string]any{"type": "text", "text": " 或 "},
					map[string]any{
						"type": "text",
						"text": "外部保密文档",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ-outside",
									"documentId":   "doc-outside",
								},
							},
						},
					},
				},
			},
		},
	}
	installBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "install-prereq",
				"attrs":   map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "前置要求"}},
			},
		},
	}

	bundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "sp-1",
		SpaceName:   "开发者手册",
		ProjectName: "DocFabric",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:       "fld-start",
				Kind:     transfer.NodeKindFolder,
				Title:    "快速开始",
				Position: 1,
				Children: []*transfer.TreeNodeInput{
					{
						ID:                  "doc-intro",
						DocumentID:          "doc-intro",
						Kind:                transfer.NodeKindDocument,
						Title:               "产品简介",
						Position:            1,
						Readable:            true,
						HasLocale:           true,
						HasApprovedRevision: true,
						Content:             &transfer.DocumentContent{DocumentID: "doc-intro", Locale: "zh-CN", Title: "产品简介", Revision: &rev1, Body: introBody},
					},
					{
						ID:                  "doc-install",
						DocumentID:          "doc-install",
						Kind:                transfer.NodeKindDocument,
						Title:               "安装部署",
						Position:            2,
						Readable:            true,
						HasLocale:           true,
						HasApprovedRevision: true,
						Content:             &transfer.DocumentContent{DocumentID: "doc-install", Locale: "zh-CN", Title: "安装部署", Revision: &rev1, Body: installBody},
					},
				},
			},
		},
	}, testResolver())
	if err != nil {
		t.Fatalf("BuildSpaceBundle err: %v", err)
	}

	paper := coreapi.Letter
	tocDepth := 4
	logoID := coreapi.Id("asset-logo")
	logoAsset, _ := testResolver().ResolveAsset(context.Background(), "asset-logo")

	pkg, err := typst.Generate(bundle, typst.Options{
		SingleDocument: false,
		CoverLogoAsset: logoAsset,
		CoverDate:      "2026-11-29",
		PdfOptions: &coreapi.PdfOptions{
			PaperSize:        &paper,
			CoverTitle:       nullable.NewNullableWithValue("定制封面标题"),
			CoverSubtitle:    nullable.NewNullableWithValue("定制副标题"),
			CoverLogoAssetId: nullable.NewNullableWithValue(logoID),
			TocDepth:         &tocDepth,
			HeaderText:       nullable.NewNullableWithValue("内部发行"),
			FooterText:       nullable.NewNullableWithValue("版权所有"),
		},
	})
	if err != nil {
		t.Fatalf("Generate err: %v", err)
	}

	src := pkg.MainTypst
	// Folder is level 1, docs inside folder are level 2, internal H1 inside doc is offset by 2 -> level 3.
	for _, want := range []string{
		`paper: "us-letter"`,
		`include-cover: true`,
		`cover-title: "定制封面标题"`,
		`cover-subtitle: "定制副标题"`,
		`cover-logo: "assets/cover-logo.png"`,
		`include-toc: true`,
		`toc-depth: 4`,
		`number-sections: true`,
		`header-text: "内部发行"`,
		`footer-text: "版权所有"`,
		`#heading(level: 1)[快速开始] <sec-fld-start>`,
		`#heading(level: 2)[产品简介] <doc-doc-intro>`,
		`#heading(level: 3)[概述] <blk-doc-intro-intro-h1>`,
		`#heading(level: 2)[安装部署] <doc-doc-install>`,
		`#heading(level: 3)[前置要求] <blk-doc-install-install-prereq>`,
		`#link(<blk-doc-install-install-prereq>)[查看安装指南]`,
	} {
		if !strings.Contains(src, want) {
			t.Fatalf("missing expected %q in:\n%s", want, src)
		}
	}
	// Out-of-scope documentLink must degrade to plain text without #link(<...>).
	if strings.Contains(src, `doc-outside`) {
		t.Fatalf("out-of-scope document ID must not appear as label/link:\n%s", src)
	}
}

func TestComplexAndMalformedMathDegradesSafelyWithWarning(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "mathBlock",
				"id":    "math-ok",
				"attrs": map[string]any{"latex": `\frac{\alpha + \beta}{\sqrt{x^2 + 1}}`},
			},
			map[string]any{
				"type":  "mathBlock",
				"id":    "math-tikz",
				"attrs": map[string]any{"latex": `\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}`},
			},
			map[string]any{
				"type":  "mathBlock",
				"id":    "math-unclosed",
				"attrs": map[string]any{"latex": `\frac{a+b`},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "p-inline-math",
				"content": []any{
					map[string]any{"type": "inlineMath", "attrs": map[string]any{"latex": `\newcommand{\foo}{1}`}},
				},
			},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-math",
		Locale:     "zh-CN",
		Title:      "Math Test",
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}
	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
	if err != nil {
		t.Fatalf("Generate err: %v", err)
	}

	if !strings.Contains(pkg.MainTypst, `mitex("\\frac{\\alpha + \\beta}{\\sqrt{x^2 + 1}}")`) {
		t.Fatalf("expected valid math rendered via mitex:\n%s", pkg.MainTypst)
	}
	if !strings.Contains(pkg.MainTypst, `#df-codebox("LaTeX 公式源码",`) {
		t.Fatalf("expected degraded mathBlock rendered as df-codebox:\n%s", pkg.MainTypst)
	}
	if strings.Contains(pkg.MainTypst, `tikzpicture`) && strings.Contains(pkg.MainTypst, `#mitex("\\begin{tikzpicture}`) {
		t.Fatalf("tikzpicture must not be passed to mitex")
	}
	if !strings.Contains(pkg.MainTypst, `#raw("\\newcommand{\\foo}{1}", block: false)`) {
		t.Fatalf("expected unsupported inlineMath degraded to inline #raw")
	}

	codes := bundle.WarningCodes()
	found := false
	for _, c := range codes {
		if c == coreapi.ExportWarningMathDegraded {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected ExportWarningMathDegraded warning, got %v", codes)
	}
}

func TestCompilerMissingBinaryReturnsErrRendererUnavailable(t *testing.T) {
	t.Parallel()

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-1",
		Locale:     "zh-CN",
		Title:      "Test",
		Body: map[string]any{
			"schema": "kdoc", "version": float64(1), "type": "document",
			"content": []any{
				map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": "hello"}}},
			},
		},
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}

	for _, bin := range []string{"", "/nonexistent/typst-binary-for-test"} {
		compiler := typst.NewCompiler(typst.CompilerConfig{BinPath: bin})
		_, err := typst.ExportPDF(context.Background(), bundle, typst.Options{SingleDocument: true}, nil, compiler)
		if !errors.Is(err, typst.ErrRendererUnavailable) {
			t.Fatalf("BinPath=%q expected ErrRendererUnavailable, got %v", bin, err)
		}
		if !strings.Contains(err.Error(), typst.ErrorCodeRendererUnavailable) {
			t.Fatalf("expected error message to carry %s, got %q", typst.ErrorCodeRendererUnavailable, err.Error())
		}
	}
}

func TestCompilerSandboxFlagsEnvAndTimeout(t *testing.T) {
	t.Parallel()

	tmpBinDir := t.TempDir()
	argsFile := filepath.Join(tmpBinDir, "captured-args.txt")
	envFile := filepath.Join(tmpBinDir, "captured-env.txt")

	fakeBin := filepath.Join(tmpBinDir, "fake-typst")
	script := "#!/bin/sh\n" +
		"echo \"$@\" > " + argsFile + "\n" +
		"env > " + envFile + "\n" +
		"if [ \"$1\" = \"compile\" ]; then\n" +
		"  eval out=\"\\$$#\"\n" +
		"  printf '%%PDF-1.7\\n%%fake\\n' > \"$out\"\n" +
		"  exit 0\n" +
		"fi\n" +
		"exit 1\n"
	if err := os.WriteFile(fakeBin, []byte(script), 0o755); err != nil {
		t.Fatalf("write fake typst: %v", err)
	}

	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         fakeBin,
		FontDir:         "/opt/docfabric/fonts",
		PackageCacheDir: "/opt/docfabric/typst-packages",
		Timeout:         10 * time.Second,
	})
	res, err := compiler.Compile(context.Background(), &typst.SourcePackage{
		MainTypst: "hello",
		Files:     []typst.SourceFile{{RelPath: "template.typ", Data: []byte("// tpl")}},
	})
	if err != nil {
		t.Fatalf("Compile with fake binary failed: %v", err)
	}
	if !strings.HasPrefix(string(res.PDF), "%PDF-") {
		t.Fatalf("expected PDF header, got %q", string(res.PDF))
	}

	gotArgsBytes, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatalf("read captured args: %v", err)
	}
	gotArgs := string(gotArgsBytes)
	if !strings.Contains(gotArgs, "--root ") || !strings.Contains(gotArgs, "--font-path /opt/docfabric/fonts") {
		t.Fatalf("expected --root and --font-path flags, got: %s", gotArgs)
	}

	gotEnvBytes, err := os.ReadFile(envFile)
	if err != nil {
		t.Fatalf("read captured env: %v", err)
	}
	if !strings.Contains(string(gotEnvBytes), "TYPST_PACKAGE_CACHE_PATH=/opt/docfabric/typst-packages") {
		t.Fatalf("expected TYPST_PACKAGE_CACHE_PATH in sandbox env, got:\n%s", string(gotEnvBytes))
	}

	// Verify timeout kills slow subprocesses and returns ErrCompileTimeout.
	slowBin := filepath.Join(tmpBinDir, "slow-typst")
	if err := os.WriteFile(slowBin, []byte("#!/bin/sh\nsleep 5\n"), 0o755); err != nil {
		t.Fatalf("write slow typst: %v", err)
	}
	slowCompiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath: slowBin,
		Timeout: 80 * time.Millisecond,
	})
	_, err = slowCompiler.Compile(context.Background(), &typst.SourcePackage{MainTypst: "hello"})
	if !errors.Is(err, typst.ErrCompileTimeout) {
		t.Fatalf("expected ErrCompileTimeout, got %v", err)
	}
}

func TestCompilerRejectsPathTraversalInSourceFiles(t *testing.T) {
	t.Parallel()

	tmpBinDir := t.TempDir()
	fakeBin := filepath.Join(tmpBinDir, "fake-typst")
	if err := os.WriteFile(fakeBin, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatalf("write fake typst: %v", err)
	}
	compiler := typst.NewCompiler(typst.CompilerConfig{BinPath: fakeBin})
	_, err := compiler.Compile(context.Background(), &typst.SourcePackage{
		MainTypst: "hello",
		Files:     []typst.SourceFile{{RelPath: "../../etc/passwd", Data: []byte("x")}},
	})
	if err == nil {
		t.Fatalf("expected path traversal in SourcePackage.Files to be rejected")
	}
}

func TestRealTypstCompileIfAvailable(t *testing.T) {
	rich := loadRichDocumentFixture(t)
	resolver := testResolver()

	singleBundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-real",
		Locale:     "zh-CN",
		Title:      "Real Typst Document",
		Body:       rich,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}
	singlePkg, err := typst.Generate(singleBundle, typst.Options{SingleDocument: true, CoverDate: "2026-11-29"})
	if err != nil {
		t.Fatalf("Generate single err: %v", err)
	}

	rev1 := int64(1)
	introBody := map[string]any{
		"schema": "kdoc", "version": float64(1), "type": "document",
		"content": []any{
			map[string]any{
				"type": "heading", "id": "intro-h1", "attrs": map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "系统概述"}},
			},
			map[string]any{
				"type": "paragraph", "id": "intro-p1",
				"content": []any{
					map[string]any{"type": "text", "text": "中文排版与跨文档跳转测试：请阅读 "},
					map[string]any{
						"type": "text", "text": "部署与公式章节",
						"marks": []any{map[string]any{"type": "documentLink", "attrs": map[string]any{
							"occurrenceId": "occ-deploy", "documentId": "doc-deploy", "blockId": "deploy-math",
						}}},
					},
					map[string]any{"type": "text", "text": `，并验证安全转义：#import "/etc/passwd" <evil> $x$`},
				},
			},
			map[string]any{
				"type": "mathBlock", "id": "intro-m1",
				"attrs": map[string]any{"latex": `\int_{0}^{\infty} e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}`},
			},
		},
	}
	deployBody := map[string]any{
		"schema": "kdoc", "version": float64(1), "type": "document",
		"content": []any{
			map[string]any{
				"type": "heading", "id": "deploy-math", "attrs": map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "公式与长代码块"}},
			},
			map[string]any{
				"type": "mathBlock", "id": "deploy-bad-math",
				"attrs": map[string]any{"latex": `\begin{tikzpicture}\draw (0,0)--(1,1);\end{tikzpicture}`},
			},
			map[string]any{
				"type": "codeBlock", "id": "deploy-long-code", "attrs": map[string]any{"language": "text"},
				"content": []any{map[string]any{"type": "text", "text": "very_long_token_without_spaces_0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"}},
			},
		},
	}

	spaceBundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID: "sp-handbook", SpaceName: "DocFabric 产品技术手册", ProjectName: "DocFabric Enterprise",
		Locale: "zh-CN", ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID: "fld-1", Kind: transfer.NodeKindFolder, Title: "第一篇 架构与入门", Position: 1,
				Children: []*transfer.TreeNodeInput{
					{
						ID: "doc-intro", DocumentID: "doc-intro", Kind: transfer.NodeKindDocument, Title: "产品概览", Position: 1,
						Readable: true, HasLocale: true, HasApprovedRevision: true,
						Content: &transfer.DocumentContent{DocumentID: "doc-intro", Locale: "zh-CN", Title: "产品概览", Revision: &rev1, Body: introBody},
					},
					{
						ID: "doc-deploy", DocumentID: "doc-deploy", Kind: transfer.NodeKindDocument, Title: "安装与数学", Position: 2,
						Readable: true, HasLocale: true, HasApprovedRevision: true,
						Content: &transfer.DocumentContent{DocumentID: "doc-deploy", Locale: "zh-CN", Title: "安装与数学", Revision: &rev1, Body: deployBody},
					},
				},
			},
			{
				ID: "doc-rich-book", DocumentID: "doc-rich-book", Kind: transfer.NodeKindDocument, Title: "全要素附录", Position: 2,
				Readable: true, HasLocale: true, HasApprovedRevision: true,
				Content: &transfer.DocumentContent{DocumentID: "doc-rich-book", Locale: "zh-CN", Title: "全要素附录", Revision: &rev1, Body: rich},
			},
		},
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSpaceBundle err: %v", err)
	}
	logoAsset, _ := resolver.ResolveAsset(context.Background(), "asset-logo")
	paper := coreapi.A4
	tocDepth := 3
	spacePkg, err := typst.Generate(spaceBundle, typst.Options{
		SingleDocument: false,
		CoverLogoAsset: logoAsset,
		CoverDate:      "2026-11-29",
		PdfOptions: &coreapi.PdfOptions{
			PaperSize:     &paper,
			CoverSubtitle: nullable.NewNullableWithValue("离线 Typst 出版级 PDF 验收样本"),
			TocDepth:      &tocDepth,
			HeaderText:    nullable.NewNullableWithValue("DocFabric 内部技术文档"),
			FooterText:    nullable.NewNullableWithValue("机密等级：内部公开"),
		},
	})
	if err != nil {
		t.Fatalf("Generate space err: %v", err)
	}

	if dumpDir := os.Getenv("DOCFABRIC_TYPST_DUMP_DIR"); dumpDir != "" {
		writeSourcePackageForTest(t, filepath.Join(dumpDir, "single"), singlePkg)
		writeSourcePackageForTest(t, filepath.Join(dumpDir, "book"), spacePkg)
	}

	binPath, err := exec.LookPath("typst")
	if err != nil {
		t.Skip("typst binary not installed in current host environment")
	}
	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
		PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
		Timeout:         60 * time.Second,
	})
	for name, pkg := range map[string]*typst.SourcePackage{"single": singlePkg, "book": spacePkg} {
		res, err := compiler.Compile(context.Background(), pkg)
		if err != nil {
			t.Fatalf("real typst compile %s err: %v", name, err)
		}
		if !strings.HasPrefix(string(res.PDF), "%PDF-") {
			t.Fatalf("%s expected %%PDF- prefix", name)
		}
	}
}

func writeSourcePackageForTest(t *testing.T, dir string, pkg *typst.SourcePackage) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", dir, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "main.typ"), []byte(pkg.MainTypst), 0o644); err != nil {
		t.Fatalf("write main.typ: %v", err)
	}
	for _, f := range pkg.Files {
		p := filepath.Join(dir, filepath.FromSlash(f.RelPath))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatalf("mkdir asset %s: %v", p, err)
		}
		if err := os.WriteFile(p, f.Data, 0o644); err != nil {
			t.Fatalf("write file %s: %v", p, err)
		}
	}
}

func TestInDocumentAnchorLinksAndMissingTargetDegradation(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "sec-intro",
				"attrs":   map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "Introduction"}},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "p-links",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "Jump to Summary",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "#sec-summary"}},
						},
					},
					map[string]any{"type": "text", "text": " | "},
					map[string]any{
						"type": "text",
						"text": "Jump to Note",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "#p-target"}},
						},
					},
					map[string]any{"type": "text", "text": " | "},
					map[string]any{
						"type": "text",
						"text": "Missing Block",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "#blk-does-not-exist"}},
						},
					},
					map[string]any{"type": "text", "text": " | "},
					map[string]any{
						"type": "text",
						"text": "List Item Container",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "#li-1"}},
						},
					},
					map[string]any{"type": "text", "text": " | "},
					map[string]any{
						"type": "text",
						"text": "Snippet Inner Block",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "#snip-body-1"}},
						},
					},
					map[string]any{"type": "text", "text": " | "},
					map[string]any{
						"type": "text",
						"text": "External Anchor",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "https://example.org/docs#api"}},
						},
					},
				},
			},
			map[string]any{
				"type": "bulletList",
				"id":   "ul-1",
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "li-1",
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "p-target",
								"content": []any{map[string]any{"type": "text", "text": "Target paragraph inside list."}},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "snippetRef",
				"id":   "sr-1",
				"attrs": map[string]any{
					"snippetId": "snip-1",
					"revision":  float64(1),
				},
			},
			map[string]any{
				"type":  "heading",
				"id":    "sec-summary",
				"attrs": map[string]any{"level": float64(2)},
				"content": []any{
					map[string]any{"type": "text", "text": "Summary ("},
					map[string]any{
						"type":  "text",
						"text":  "Back to Intro",
						"marks": []any{map[string]any{"type": "link", "attrs": map[string]any{"href": "#sec-intro"}}},
					},
					map[string]any{"type": "text", "text": ")"},
				},
			},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-anchor",
		Locale:     "en",
		Title:      "Anchor Test",
		Body:       body,
	}, testResolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true, CoverDate: "2026-11-30"})
	if err != nil {
		t.Fatalf("Generate err: %v", err)
	}

	src := pkg.MainTypst
	for _, want := range []string{
		`#link(<blk-doc-anchor-sec-summary>)[Jump to Summary]`,
		`#link(<blk-doc-anchor-p-target>)[Jump to Note]`,
		`#link(<blk-doc-anchor-sec-intro>)[Back to Intro]`,
		`#link("https://example.org/docs#api")[External Anchor]`,
		`Missing Block`,
		`List Item Container`,
		`Snippet Inner Block`,
	} {
		if !strings.Contains(src, want) {
			t.Fatalf("expected %q in generated typst source:\n%s", want, src)
		}
	}
	for _, forbid := range []string{
		`blk-does-not-exist`,
		`#link(<blk-doc-anchor-li-1>)`,
		`#link(<blk-doc-anchor-snip-body-1>)`,
	} {
		if strings.Contains(src, forbid) {
			t.Fatalf("forbidden dangling/unsafe link %q found in:\n%s", forbid, src)
		}
	}

	binPath, err := exec.LookPath("typst")
	if err != nil {
		t.Skip("typst binary not installed in current host environment")
	}
	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
		PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
		Timeout:         60 * time.Second,
	})
	res, err := compiler.Compile(context.Background(), pkg)
	if err != nil {
		t.Fatalf("real typst compile anchor doc err: %v", err)
	}
	if !strings.HasPrefix(string(res.PDF), "%PDF-") {
		t.Fatalf("expected %%PDF- header")
	}
	if qpdfPath, err := exec.LookPath("qpdf"); err == nil {
		pdfPath := filepath.Join(t.TempDir(), "anchor.pdf")
		if wrErr := os.WriteFile(pdfPath, res.PDF, 0o600); wrErr != nil {
			t.Fatalf("write temp pdf: %v", wrErr)
		}
		out, qErr := exec.Command(qpdfPath, "--qdf", "--object-streams=disable", pdfPath, "-").CombinedOutput()
		if qErr != nil {
			t.Fatalf("qpdf inspect failed: %v\n%s", qErr, string(out))
		}
		qdf := string(out)
		// Typst emits one /Subtype /Link rect per wrapped line, so a wrapped URI may produce >=1 URI annotation.
		if strings.Count(qdf, "/Subtype /Link") < 4 {
			t.Fatalf("expected at least 4 Link annotations (3 internal /Dest + >=1 external /URI), got %d in:\n%s", strings.Count(qdf, "/Subtype /Link"), qdf)
		}
		if strings.Count(qdf, "/Dest ") < 3 {
			t.Fatalf("expected at least 3 internal /Dest link destinations in PDF annotations, got %d", strings.Count(qdf, "/Dest "))
		}
		for _, wantDest := range []string{
			"/Dest (blk-doc-anchor-sec-summary)",
			"/Dest (blk-doc-anchor-sec-intro)",
		} {
			if !strings.Contains(qdf, wantDest) {
				t.Fatalf("expected internal destination %q in PDF annotations", wantDest)
			}
		}
		if !strings.Contains(qdf, "https://example.org/docs#api") {
			t.Fatalf("expected external URI annotation preserved alongside internal Dest links")
		}
	}
}

func TestLocaleMatrixZhAndEnAndTypographyParams(t *testing.T) {
	t.Parallel()

	makeDoc := func(docID, locale, title, h1Text, bodyText string) *transfer.DocumentContent {
		return &transfer.DocumentContent{
			DocumentID: docID,
			Locale:     locale,
			Title:      title,
			Body: map[string]any{
				"schema":  "kdoc",
				"version": float64(1),
				"type":    "document",
				"content": []any{
					map[string]any{
						"type":    "heading",
						"id":      docID + "-h1",
						"attrs":   map[string]any{"level": float64(1)},
						"content": []any{map[string]any{"type": "text", "text": h1Text}},
					},
					map[string]any{
						"type":    "paragraph",
						"id":      docID + "-p1",
						"content": []any{map[string]any{"type": "text", "text": bodyText}},
					},
					map[string]any{
						"type":  "callout",
						"id":    docID + "-c1",
						"attrs": map[string]any{"kind": "tip"},
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      docID + "-cp1",
								"content": []any{map[string]any{"type": "text", "text": "Callout note"}},
							},
						},
					},
					map[string]any{
						"type":  "attachment",
						"id":    docID + "-att1",
						"attrs": map[string]any{"assetId": "missing-asset"},
					},
					map[string]any{
						"type":  "details",
						"id":    docID + "-d1",
						"attrs": map[string]any{"summary": "More"},
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      docID + "-dp1",
								"content": []any{map[string]any{"type": "text", "text": "Hidden detail"}},
							},
						},
					},
				},
			},
		}
	}

	buildBook := func(locale, spaceName, docTitle, h1Text, bodyText string) *typst.SourcePackage {
		rev := int64(1)
		b, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
			SpaceID:     "sp-" + locale,
			SpaceName:   spaceName,
			ProjectName: "DocFabric",
			Locale:      locale,
			ContentMode: transfer.ContentModeApproved,
			Roots: []*transfer.TreeNodeInput{
				{
					ID:                  "doc-" + locale,
					DocumentID:          "doc-" + locale,
					Kind:                transfer.NodeKindDocument,
					Title:               docTitle,
					Position:            1,
					Readable:            true,
					HasLocale:           true,
					HasApprovedRevision: true,
					Content:             makeDoc("doc-"+locale, locale, docTitle, h1Text, bodyText),
				},
			},
		}, nil)
		_ = rev
		if err != nil {
			t.Fatalf("BuildSpaceBundle(%s) err: %v", locale, err)
		}
		pkg, err := typst.Generate(b, typst.Options{SingleDocument: false, CoverDate: "2026-11-30"})
		if err != nil {
			t.Fatalf("Generate(%s) err: %v", locale, err)
		}
		return pkg
	}

	buildSingle := func(locale, docTitle, h1Text, bodyText string) *typst.SourcePackage {
		b, err := transfer.BuildSingleDocumentBundle(context.Background(), makeDoc("single-"+locale, locale, docTitle, h1Text, bodyText), nil)
		if err != nil {
			t.Fatalf("BuildSingleDocumentBundle(%s) err: %v", locale, err)
		}
		pkg, err := typst.Generate(b, typst.Options{SingleDocument: true, CoverDate: "2026-11-30"})
		if err != nil {
			t.Fatalf("Generate single(%s) err: %v", locale, err)
		}
		return pkg
	}

	zhSingle := buildSingle("zh-CN", "中文单篇", "概述", "中文正文测试段落内容。")
	enSingle := buildSingle("en", "English Single", "Overview", "English prose body paragraph.")
	zhBook := buildBook("zh-CN", "中文手册", "第一章", "中文小节", "中文整库正文段落内容。")
	enBook := buildBook("en", "Clean Architecture", "Chapter One", "Introduction", "English book body paragraph.")

	if !strings.Contains(zhBook.MainTypst, `locale: "zh"`) || !strings.Contains(zhBook.MainTypst, `#df-card("附件"`) {
		t.Fatalf("expected zh locale and Chinese fallback labels in zhBook")
	}
	if !strings.Contains(enBook.MainTypst, `locale: "en"`) || !strings.Contains(enBook.MainTypst, `#df-card("Attachment"`) {
		t.Fatalf("expected en locale and English fallback labels in enBook:\n%s", enBook.MainTypst)
	}

	// Verify template typography and font stack decisions in embedded template.typ.
	var tplData string
	for _, f := range enBook.Files {
		if f.RelPath == "template.typ" {
			tplData = string(f.Data)
			break
		}
	}
	for _, want := range []string{
		`if is-compact { 9.5pt } else { 10.5pt }`,
		`cjk-latin-spacing: auto`,
		`leading: body-leading, spacing: body-spacing, justify: true`,
		`if is-exec { 0.9em } else { 0.85em }`,
		`if is-exec { 1.25em } else { 1.2em }`,
		`left: 22mm, right: 22mm`,
		`if it.level == 1 { if is-exec { 1.25em } else { 1.15em } }`,
		`sticky: true`,
		`Page #counter(page).display("1") of #counter(page).final().first()`,
		`else { "Contents" }`,
		`思源黑体`,
	} {
		if !strings.Contains(tplData, want) {
			t.Fatalf("template.typ missing expected %q", want)
		}
	}
	if strings.Contains(tplData, `let body-fonts = ("Noto Sans CJK SC", "Noto Serif CJK SC"`) {
		t.Fatalf("body-fonts must not mix Noto Serif CJK SC with Noto Sans CJK SC")
	}
	if strings.Contains(tplData, `DocFabric Technical Handbook`) {
		t.Fatalf("template.typ must not hardcode 'DocFabric Technical Handbook' in cover footer")
	}

	binPath, err := exec.LookPath("typst")
	if err != nil {
		t.Skip("typst binary not installed in current host environment")
	}
	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
		PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
		Timeout:         60 * time.Second,
	})

	matrix := map[string]*typst.SourcePackage{
		"zh-single": zhSingle,
		"zh-book":   zhBook,
		"en-single": enSingle,
		"en-book":   enBook,
	}
	pdftotextPath, pdfErr := exec.LookPath("pdftotext")
	tmpDir := t.TempDir()
	for name, pkg := range matrix {
		res, err := compiler.Compile(context.Background(), pkg)
		if err != nil {
			t.Fatalf("compile %s err: %v", name, err)
		}
		if !strings.HasPrefix(string(res.PDF), "%PDF-") {
			t.Fatalf("%s expected %%PDF- prefix", name)
		}
		if pdfErr != nil {
			continue
		}
		pdfPath := filepath.Join(tmpDir, name+".pdf")
		if err := os.WriteFile(pdfPath, res.PDF, 0o600); err != nil {
			t.Fatalf("write %s pdf: %v", name, err)
		}
		txtBytes, err := exec.Command(pdftotextPath, pdfPath, "-").CombinedOutput()
		if err != nil {
			t.Fatalf("pdftotext %s err: %v\n%s", name, err, string(txtBytes))
		}
		txt := string(txtBytes)
		switch name {
		case "en-book":
			if !strings.Contains(txt, "Contents") || !strings.Contains(txt, "Page ") || !strings.Contains(txt, " of ") {
				t.Fatalf("en-book PDF missing English Contents/Page X of Y:\n%s", txt)
			}
			if strings.Contains(txt, "目录") || strings.Contains(txt, "第 1 页") {
				t.Fatalf("en-book PDF leaked Chinese TOC/footer:\n%s", txt)
			}
		case "en-single":
			if !strings.Contains(txt, "Page 1 of 1") {
				t.Fatalf("en-single PDF missing 'Page 1 of 1':\n%s", txt)
			}
		case "zh-book":
			compact := strings.ReplaceAll(txt, " ", "")
			if !strings.Contains(compact, "目录") || !strings.Contains(compact, "第2页/共3页") {
				t.Fatalf("zh-book PDF missing Chinese 目录/页码:\n%s", txt)
			}
			if strings.Contains(txt, "Contents") || strings.Contains(txt, "Page ") {
				t.Fatalf("zh-book PDF leaked English TOC/footer:\n%s", txt)
			}
		case "zh-single":
			compact := strings.ReplaceAll(txt, " ", "")
			if !strings.Contains(compact, "第1页/共1页") {
				t.Fatalf("zh-single PDF missing '第1页/共1页':\n%s", txt)
			}
		}
	}
}

func TestSpaceBookPaginationFoldersAndDirDocs(t *testing.T) {
	t.Parallel()

	simpleDoc := func(id, title, bodyText string) *transfer.DocumentContent {
		return &transfer.DocumentContent{
			DocumentID: id,
			Locale:     "zh-CN",
			Title:      title,
			Body: map[string]any{
				"schema":  "kdoc",
				"version": float64(1),
				"type":    "document",
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      id + "-p1",
						"content": []any{map[string]any{"type": "text", "text": bodyText}},
					},
				},
			},
		}
	}

	bundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "sp-page",
		SpaceName:   "Pagination Space",
		ProjectName: "DocFabric",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:       "fld-1",
				Kind:     transfer.NodeKindFolder,
				Title:    "第一部分",
				Position: 1,
				Children: []*transfer.TreeNodeInput{
					{
						ID:                  "doc-1",
						DocumentID:          "doc-1",
						Kind:                transfer.NodeKindDocument,
						Title:               "文档一",
						Position:            1,
						Readable:            true,
						HasLocale:           true,
						HasApprovedRevision: true,
						Content:             simpleDoc("doc-1", "文档一", "第一篇正文"),
					},
					{
						ID:                  "doc-2",
						DocumentID:          "doc-2",
						Kind:                transfer.NodeKindDocument,
						Title:               "文档二",
						Position:            2,
						Readable:            true,
						HasLocale:           true,
						HasApprovedRevision: true,
						Content:             simpleDoc("doc-2", "文档二", "第二篇正文"),
						Children: []*transfer.TreeNodeInput{
							{
								ID:                  "doc-2-child",
								DocumentID:          "doc-2-child",
								Kind:                transfer.NodeKindDocument,
								Title:               "文档二子篇",
								Position:            1,
								Readable:            true,
								HasLocale:           true,
								HasApprovedRevision: true,
								Content:             simpleDoc("doc-2-child", "文档二子篇", "子篇正文"),
							},
						},
					},
				},
			},
			{
				ID:       "fld-2",
				Kind:     transfer.NodeKindFolder,
				Title:    "第二部分",
				Position: 2,
				Children: []*transfer.TreeNodeInput{
					{
						ID:       "fld-2a",
						Kind:     transfer.NodeKindFolder,
						Title:    "子分组",
						Position: 1,
						Children: []*transfer.TreeNodeInput{
							{
								ID:                  "doc-3",
								DocumentID:          "doc-3",
								Kind:                transfer.NodeKindDocument,
								Title:               "文档三",
								Position:            1,
								Readable:            true,
								HasLocale:           true,
								HasApprovedRevision: true,
								Content:             simpleDoc("doc-3", "文档三", "第三篇正文"),
							},
						},
					},
				},
			},
		},
	}, nil)
	if err != nil {
		t.Fatalf("BuildSpaceBundle err: %v", err)
	}

	// Default for Space books: pageBreakPerDocument=true
	pkgDefault, err := typst.Generate(bundle, typst.Options{SingleDocument: false, CoverDate: "2026-11-30"})
	if err != nil {
		t.Fatalf("Generate default err: %v", err)
	}
	src := pkgDefault.MainTypst
	// No pagebreak between Folder 1 and Doc 1
	if strings.Contains(src, "<sec-fld-1>\n\n#pagebreak(weak: true)") {
		t.Fatalf("must not emit pagebreak between Folder 1 and its first child doc:\n%s", src)
	}
	// Pagebreak before Doc 2, before Doc 2 child, and before Folder 2 (but NOT between Folder 2 / Subfolder 2a / Doc 3)
	for _, want := range []string{
		"#pagebreak(weak: true)\n\n#heading(level: 2)[文档二] <doc-doc-2>",
		"#pagebreak(weak: true)\n\n#heading(level: 3)[文档二子篇] <doc-doc-2-child>",
		"#pagebreak(weak: true)\n\n#heading(level: 1)[第二部分] <sec-fld-2>",
	} {
		if !strings.Contains(src, want) {
			t.Fatalf("missing expected pagebreak sequence %q in:\n%s", want, src)
		}
	}
	if strings.Contains(src, "<sec-fld-2>\n\n#pagebreak(weak: true)") ||
		strings.Contains(src, "<sec-fld-2a>\n\n#pagebreak(weak: true)") {
		t.Fatalf("must not emit pagebreak between nested empty folder headings and first child doc:\n%s", src)
	}

	// Explicit false disables document pagebreaks
	pageBreakOff := false
	pkgNoBreak, err := typst.Generate(bundle, typst.Options{
		SingleDocument: false,
		CoverDate:      "2026-11-30",
		PdfOptions:     &coreapi.PdfOptions{PageBreakPerDocument: &pageBreakOff},
	})
	if err != nil {
		t.Fatalf("Generate no-break err: %v", err)
	}
	if strings.Contains(pkgNoBreak.MainTypst, "#pagebreak(weak: true)") {
		t.Fatalf("expected no pagebreak in body when pageBreakPerDocument=false:\n%s", pkgNoBreak.MainTypst)
	}
}

func TestAllTemplatesCoverImageCoverFooterAndRealCompile(t *testing.T) {
	t.Parallel()

	makeDoc := func(id, title, text string) *transfer.DocumentContent {
		return &transfer.DocumentContent{
			DocumentID: id,
			Locale:     "zh-CN",
			Title:      title,
			Body: map[string]any{
				"schema":  "kdoc",
				"version": float64(1),
				"type":    "document",
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      id + "-p1",
						"content": []any{map[string]any{"type": "text", "text": text}},
					},
					map[string]any{
						"type":  "callout",
						"id":    id + "-c1",
						"attrs": map[string]any{"kind": "info"},
						"content": []any{
							map[string]any{"type": "paragraph", "id": id + "-cp1", "content": []any{map[string]any{"type": "text", "text": "模板提示框"}}},
						},
					},
					map[string]any{
						"type": "steps",
						"id":   id + "-s1",
						"content": []any{
							map[string]any{"type": "step", "id": id + "-st1", "content": []any{
								map[string]any{"type": "paragraph", "id": id + "-sp1", "content": []any{map[string]any{"type": "text", "text": "步骤内容"}}},
							}},
						},
					},
				},
			},
		}
	}

	bundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "sp-tpl",
		SpaceName:   "整洁架构手册",
		ProjectName: "AirEdge 帮助中心",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeApproved,
		Roots: []*transfer.TreeNodeInput{
			{
				ID: "d1", DocumentID: "d1", Kind: transfer.NodeKindDocument, Title: "第一章", Position: 1,
				Readable: true, HasLocale: true, HasApprovedRevision: true, Content: makeDoc("d1", "第一章", "第一章内容。"),
			},
			{
				ID: "d2", DocumentID: "d2", Kind: transfer.NodeKindDocument, Title: "第二章", Position: 2,
				Readable: true, HasLocale: true, HasApprovedRevision: true, Content: makeDoc("d2", "第二章", "第二章内容。"),
			},
		},
	}, testResolver())
	if err != nil {
		t.Fatalf("BuildSpaceBundle err: %v", err)
	}

	logoAsset, _ := testResolver().ResolveAsset(context.Background(), "asset-logo")
	coverAsset, _ := testResolver().ResolveAsset(context.Background(), "asset-dashboard-cn")

	binPath, err := exec.LookPath("typst")
	if err != nil {
		t.Skip("typst binary not installed in current host environment")
	}
	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
		PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
		Timeout:         60 * time.Second,
	})
	pdftotextPath, pdfErr := exec.LookPath("pdftotext")
	tmpDir := t.TempDir()

	templates := []coreapi.PdfTemplate{
		coreapi.TechnicalHandbook,
		coreapi.ExecutiveReport,
		coreapi.CompactPrint,
	}
	for _, tpl := range templates {
		tplCopy := tpl
		pkg, err := typst.Generate(bundle, typst.Options{
			SingleDocument:  false,
			CoverLogoAsset:  logoAsset,
			CoverImageAsset: coverAsset,
			CoverDate:       "2026-11-30",
			PdfOptions: &coreapi.PdfOptions{
				Template:        &tplCopy,
				CoverFooterText: nullable.NewNullableWithValue("© 2026 AirEdge 内部参考"),
				AccentColor:     nullable.NewNullableWithValue("#0F766E"),
			},
		})
		if err != nil {
			t.Fatalf("Generate(%s) err: %v", tpl, err)
		}
		for _, want := range []string{
			fmt.Sprintf(`template: %q`, tpl),
			`cover-logo: "assets/cover-logo.png"`,
			`cover-image: "assets/cover-image.png"`,
			`cover-footer: "© 2026 AirEdge 内部参考"`,
			`accent-color: "#0F766E"`,
		} {
			if !strings.Contains(pkg.MainTypst, want) {
				t.Fatalf("template %s missing %q in MainTypst:\n%s", tpl, want, pkg.MainTypst)
			}
		}

		res, err := compiler.Compile(context.Background(), pkg)
		if err != nil {
			t.Fatalf("compile(%s) err: %v", tpl, err)
		}
		if !strings.HasPrefix(string(res.PDF), "%PDF-") {
			t.Fatalf("compile(%s) invalid PDF header", tpl)
		}
		if pdfErr == nil {
			pdfPath := filepath.Join(tmpDir, string(tpl)+".pdf")
			if err := os.WriteFile(pdfPath, res.PDF, 0o600); err != nil {
				t.Fatalf("write pdf err: %v", err)
			}
			txtBytes, err := exec.Command(pdftotextPath, pdfPath, "-").CombinedOutput()
			if err != nil {
				t.Fatalf("pdftotext(%s) err: %v", tpl, err)
			}
			txt := string(txtBytes)
			if !strings.Contains(txt, "AirEdge 内部参考") {
				t.Fatalf("pdf(%s) missing custom cover footer:\n%s", tpl, txt)
			}
			if strings.Contains(txt, "DocFabric Technical Handbook") {
				t.Fatalf("pdf(%s) unexpectedly contains hardcoded footer:\n%s", tpl, txt)
			}
			// Cover (p1) + TOC (p2) + Doc1 (p3) + Doc2 (p4) => 4 pages because pageBreakPerDocument=true
			compact := strings.ReplaceAll(txt, " ", "")
			if !strings.Contains(compact, "第4页/共4页") {
				t.Fatalf("pdf(%s) expected 4 pages with pageBreakPerDocument=true, got text:\n%s", tpl, txt)
			}
		}
	}

	// Missing cover image asset resolves gracefully with image_unavailable warning
	missingID := coreapi.Id("asset-missing")
	resMissing, err := typst.ExportPDF(context.Background(), bundle, typst.Options{
		SingleDocument: false,
		PdfOptions: &coreapi.PdfOptions{
			CoverImageAssetId: nullable.NewNullableWithValue(missingID),
		},
	}, testResolver(), compiler)
	if err != nil {
		t.Fatalf("ExportPDF with missing cover image should degrade gracefully, got err: %v", err)
	}
	foundWarn := false
	for _, w := range resMissing.Warnings {
		if w.Code == coreapi.ExportWarningImageUnavailable && strings.Contains(w.Message, "cover image") {
			foundWarn = true
			break
		}
	}
	if !foundWarn {
		t.Fatalf("expected ExportWarningImageUnavailable for missing cover image, got %+v", resMissing.Warnings)
	}
}

func TestTypstGeneratesMermaidCodeboxAndDegradedWarning(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "mermaidBlock",
				"id":    "mmd-pdf-1",
				"attrs": map[string]any{"code": "flowchart LR\n  A --> B"},
			},
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-mmd",
		Locale:     "zh-CN",
		Title:      "Mermaid Export",
		Body:       body,
	}, testResolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}
	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
	if err != nil {
		t.Fatalf("typst.Generate err: %v", err)
	}
	if !strings.Contains(pkg.MainTypst, `#df-codebox("Mermaid 图表源码",`) {
		t.Fatalf("expected mermaidBlock rendered as df-codebox in Typst:\n%s", pkg.MainTypst)
	}
	if !strings.Contains(pkg.MainTypst, `flowchart LR`) {
		t.Fatalf("expected mermaid code inside Typst source box:\n%s", pkg.MainTypst)
	}
	codes := bundle.WarningCodes()
	found := false
	for _, c := range codes {
		if c == coreapi.ExportWarningMermaidDegraded {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected ExportWarningMermaidDegraded warning, got %v", codes)
	}
}

func TestTypstEmbedsCachedMermaidPNGWithoutDegradedWarning(t *testing.T) {
	t.Parallel()

	srcCode := "flowchart LR\n  A[Start] --> B[End]"
	expectedSha := transfer.MermaidCodeSha256(srcCode)
	pngImg := image.NewRGBA(image.Rect(0, 0, 320, 140))
	for y := 0; y < 140; y++ {
		for x := 0; x < 320; x++ {
			pngImg.Set(x, y, color.RGBA{R: 30, G: 64, B: 175, A: 255})
		}
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, pngImg); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	pngBytes := pngBuf.Bytes()

	resolver := testResolver()
	resolver.Mermaid = func(_ context.Context, sha string) (*transfer.MermaidRender, error) {
		if sha != expectedSha {
			return nil, nil
		}
		return &transfer.MermaidRender{
			CodeSha256: sha,
			MediaType:  "image/png",
			ByteSize:   int64(len(pngBytes)),
			WidthPx:    320,
			HeightPx:   140,
			Data:       pngBytes,
		}, nil
	}

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "mermaidBlock",
				"id":    "mmd-cached-1",
				"attrs": map[string]any{"code": srcCode, "align": "right"},
			},
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-mmd-cached",
		Locale:     "zh-CN",
		Title:      "Mermaid Cached Export",
		Body:       body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}
	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
	if err != nil {
		t.Fatalf("typst.Generate err: %v", err)
	}
	if strings.Contains(pkg.MainTypst, `#df-codebox(`) {
		t.Fatalf("cached mermaid should render as image, not codebox:\n%s", pkg.MainTypst)
	}
	if !strings.Contains(pkg.MainTypst, `image("assets/mermaid-`) {
		t.Fatalf("expected embedded mermaid image in Typst:\n%s", pkg.MainTypst)
	}
	for _, c := range bundle.WarningCodes() {
		if c == coreapi.ExportWarningMermaidDegraded {
			t.Fatalf("cached mermaid should not emit ExportWarningMermaidDegraded, got %v", bundle.WarningCodes())
		}
	}
	foundFile := false
	for _, f := range pkg.Files {
		if strings.HasPrefix(f.RelPath, "assets/mermaid-") && bytes.Equal(f.Data, pngBytes) {
			foundFile = true
			break
		}
	}
	if !foundFile {
		t.Fatalf("expected mermaid PNG staged in SourcePackage.Files")
	}
}

func TestTypstCodeBlockWithWrapAndUnknownLanguageDegradesCleanly(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "codeBlock",
				"id":    "cb-wrap-1",
				"attrs": map[string]any{"language": "c#", "wrap": true},
				"content": []any{
					map[string]any{"type": "text", "text": "var line = \"very_long_string_0123456789\";"},
				},
			},
			map[string]any{
				"type":  "codeBlock",
				"id":    "cb-unknown-1",
				"attrs": map[string]any{"language": "custom-dsl"},
				"content": []any{
					map[string]any{"type": "text", "text": "rule a -> b;"},
				},
			},
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-code-typst",
		Locale:     "zh-CN",
		Title:      "CodeBlock PDF Degradation",
		Body:       body,
	}, testResolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}
	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
	if err != nil {
		t.Fatalf("typst.Generate err: %v", err)
	}
	for _, want := range []string{`#df-codeblock("c#"`, `#df-codeblock("custom-dsl"`, `rule a -> b;`} {
		if !strings.Contains(pkg.MainTypst, want) {
			t.Fatalf("expected %q in generated Typst source:\n%s", want, pkg.MainTypst)
		}
	}
}

func TestTypstCoverImageModeInheritCustomNone(t *testing.T) {
	t.Parallel()
	binPath, err := exec.LookPath("typst")
	if err != nil {
		t.Skip("typst binary not installed in current host environment")
	}
	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
		PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
		Timeout:         60 * time.Second,
	})
	ctx := context.Background()

	docBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{"type": "paragraph", "id": "p1", "content": []any{map[string]any{"type": "text", "text": "Cover test"}}},
		},
	}
	bundle, err := transfer.BuildSpaceBundle(ctx, transfer.SpaceBundleInput{
		SpaceID:                "sp-pdf-cov",
		SpaceName:              "PDF Cover Space",
		SpaceCoverImageAssetID: "asset-dashboard-cn",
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
	}, testResolver())
	if err != nil {
		t.Fatalf("BuildSpaceBundle: %v", err)
	}

	// 1. Inherit space cover (succeeds with real asset-dashboard-cn)
	inheritMode := coreapi.CoverImageModeInherit
	resInherit, err := typst.ExportPDF(ctx, bundle, typst.Options{
		SingleDocument: false,
		PdfOptions:     &coreapi.PdfOptions{CoverImageMode: &inheritMode},
	}, testResolver(), compiler)
	if err != nil {
		t.Fatalf("ExportPDF inherit failed: %v", err)
	}
	if len(resInherit.Warnings) != 0 {
		t.Fatalf("expected zero warnings when inheriting valid Space cover, got %+v", resInherit.Warnings)
	}

	// 2. None mode suppresses Space cover without warning even if SpaceCoverImageAssetID is missing
	bundleMissing := *bundle
	bundleMissing.SpaceCoverImageAssetID = "asset-missing-space-cover"
	noneMode := coreapi.CoverImageModeNone
	resNone, err := typst.ExportPDF(ctx, &bundleMissing, typst.Options{
		SingleDocument: false,
		PdfOptions:     &coreapi.PdfOptions{CoverImageMode: &noneMode},
	}, testResolver(), compiler)
	if err != nil {
		t.Fatalf("ExportPDF none failed: %v", err)
	}
	if len(resNone.Warnings) != 0 {
		t.Fatalf("expected zero warnings when coverImageMode=none, got %+v", resNone.Warnings)
	}

	// 3. Custom mode overrides SpaceCoverImageAssetID with asset-onboarding
	customMode := coreapi.CoverImageModeCustom
	customID := coreapi.Id("asset-onboarding")
	resCustom, err := typst.ExportPDF(ctx, &bundleMissing, typst.Options{
		SingleDocument: false,
		PdfOptions: &coreapi.PdfOptions{
			CoverImageMode:    &customMode,
			CoverImageAssetId: nullable.NewNullableWithValue(customID),
		},
	}, testResolver(), compiler)
	if err != nil {
		t.Fatalf("ExportPDF custom failed: %v", err)
	}
	if len(resCustom.Warnings) != 0 {
		t.Fatalf("expected zero warnings when custom cover overrides missing space cover, got %+v", resCustom.Warnings)
	}
}

func TestTypstCalloutLabelsAlignAcrossLocalesAndCompile(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	templateSrc, err := os.ReadFile("template.typ")
	if err != nil {
		t.Fatalf("read template.typ: %v", err)
	}
	tpl := string(templateSrc)
	for _, want := range []string{
		`zh: "说明"`, `zh: "提示"`, `zh: "警告"`, `zh: "重要"`,
		`en: "Note"`, `en: "Tip"`, `en: "Warning"`, `en: "Important"`,
		`ja: "注記"`, `fr: "Astuce"`, `de: "Warnung"`, `es: "Importante"`,
	} {
		if !strings.Contains(tpl, want) {
			t.Fatalf("template.typ missing aligned callout label %s", want)
		}
	}

	body := map[string]any{
		"schema": "kdoc", "version": float64(1), "type": "document",
		"content": []any{
			map[string]any{"type": "callout", "id": "c-1", "attrs": map[string]any{"kind": "info"}, "content": []any{
				map[string]any{"type": "paragraph", "id": "p-1", "content": []any{map[string]any{"type": "text", "text": "Body info"}}},
			}},
			map[string]any{"type": "callout", "id": "c-2", "attrs": map[string]any{"kind": "danger"}, "content": []any{
				map[string]any{"type": "paragraph", "id": "p-2", "content": []any{map[string]any{"type": "text", "text": "Body danger"}}},
			}},
		},
	}

	// Single-doc generation for French emits lang "fr" so template picks fr callout labels.
	frBundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-fr", Locale: "fr-FR", Title: "Guide FR", Body: body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	frPkg, err := typst.Generate(frBundle, typst.Options{SingleDocument: true, CoverDate: "2026-12-05"})
	if err != nil {
		t.Fatalf("typst.Generate(fr-FR): %v", err)
	}
	if !strings.Contains(frPkg.MainTypst, `locale: "fr"`) {
		t.Fatalf("expected locale: \"fr\" in MainTypst:\n%s", frPkg.MainTypst)
	}

	// Real typst compile smoke check across en-US and fr-FR when typst is installed.
	if binPath, err := exec.LookPath("typst"); err == nil {
		compiler := typst.NewCompiler(typst.CompilerConfig{
			BinPath:         binPath,
			FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
			PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
			Timeout:         60 * time.Second,
		})
		for _, loc := range []string{"zh-CN", "en-US", "fr-FR"} {
			b, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
				DocumentID: "doc-" + loc, Locale: loc, Title: "PDF " + loc, Body: body,
			}, nil)
			if err != nil {
				t.Fatalf("bundle(%s): %v", loc, err)
			}
			res, err := typst.ExportPDF(ctx, b, typst.Options{SingleDocument: true, CoverDate: "2026-12-05"}, nil, compiler)
			if err != nil {
				t.Fatalf("ExportPDF(%s): %v", loc, err)
			}
			if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) {
				t.Fatalf("ExportPDF(%s) did not return a PDF", loc)
			}
		}
	}
}

func TestTypstTableCellHeadingSpacingAndCompile(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "table",
				"id":   "tbl-cell-heading",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "row-1",
						"content": []any{
							map[string]any{
								"type":  "tableCell",
								"id":    "c-11",
								"attrs": map[string]any{"colspan": float64(2)},
								"content": []any{
									map[string]any{
										"type":    "paragraph",
										"id":      "p-11",
										"attrs":   map[string]any{"align": "center"},
										"content": []any{map[string]any{"type": "text", "text": "标题 1 标题 2"}},
									},
								},
							},
							map[string]any{
								"type": "tableCell",
								"id":   "c-13",
								"content": []any{
									map[string]any{
										"type":    "paragraph",
										"id":      "p-13",
										"attrs":   map[string]any{"align": "center"},
										"content": []any{map[string]any{"type": "text", "text": "标题 3"}},
									},
								},
							},
						},
					},
					map[string]any{
						"type": "tableRow",
						"id":   "row-2",
						"content": []any{
							map[string]any{
								"type": "tableCell",
								"id":   "c-21",
								"content": []any{
									map[string]any{
										"type":    "heading",
										"id":      "h-21",
										"attrs":   map[string]any{"level": float64(2)},
										"content": []any{map[string]any{"type": "text", "text": "标题 2"}},
									},
									map[string]any{
										"type":  "orderedList",
										"id":    "ol-21",
										"attrs": map[string]any{"start": float64(1)},
										"content": []any{
											map[string]any{"type": "listItem", "id": "oli-1", "content": []any{
												map[string]any{"type": "paragraph", "id": "olp-1", "content": []any{map[string]any{"type": "text", "text": "有序列表 1"}}},
											}},
											map[string]any{"type": "listItem", "id": "oli-2", "content": []any{
												map[string]any{"type": "paragraph", "id": "olp-2", "content": []any{map[string]any{"type": "text", "text": "有序列表 2"}}},
											}},
										},
									},
									map[string]any{
										"type": "bulletList",
										"id":   "bl-21",
										"content": []any{
											map[string]any{"type": "listItem", "id": "bli-1", "content": []any{
												map[string]any{"type": "paragraph", "id": "blp-1", "content": []any{map[string]any{"type": "text", "text": "无序列表"}}},
											}},
										},
									},
								},
							},
							map[string]any{"type": "tableCell", "id": "c-22", "content": []any{
								map[string]any{"type": "paragraph", "id": "p-22", "content": []any{}},
							}},
							map[string]any{"type": "tableCell", "id": "c-23", "content": []any{
								map[string]any{"type": "paragraph", "id": "p-23", "content": []any{}},
							}},
						},
					},
				},
			},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-tbl-cell-heading",
		Locale:     "zh-CN",
		Title:      "Cell Heading Spacing",
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}
	if !strings.Contains(pkg.MainTypst, `#block(above: 1.05em, below: 1.2em, sticky: true)[#set par(leading: 0.65em); #text(weight: "bold", size: 1.25em, fill: rgb("#0F172A"))[标题 2]]`) {
		t.Fatalf("expected cell heading with generous below spacing and em sizing, got:\n%s", pkg.MainTypst)
	}
	if strings.Contains(pkg.MainTypst, "below: 0.3em") {
		t.Fatalf("cramped below: 0.3em should no longer be emitted for cell headings")
	}

	if binPath, err := exec.LookPath("typst"); err == nil {
		compiler := typst.NewCompiler(typst.CompilerConfig{
			BinPath:         binPath,
			FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
			PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
			Timeout:         60 * time.Second,
		})
		res, err := typst.ExportPDF(ctx, bundle, typst.Options{SingleDocument: true}, nil, compiler)
		if err != nil {
			t.Fatalf("ExportPDF: %v", err)
		}
		if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) {
			t.Fatalf("ExportPDF did not return a PDF")
		}
	}
}

func TestTypstFigureNoNumberPrefixAndNestedMediaCenteredCaption(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	pngImg := image.NewRGBA(image.Rect(0, 0, 600, 160))
	for y := 0; y < 160; y++ {
		for x := 0; x < 600; x++ {
			pngImg.Set(x, y, color.RGBA{R: 30, G: 64, B: 175, A: 255})
		}
	}
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, pngImg); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	pngBytes := pngBuf.Bytes()
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "image",
				"id":    "img-top",
				"attrs": map[string]any{"assetId": "asset-news", "altText": "新闻图片 1", "width": float64(600), "height": float64(160)},
			},
			map[string]any{
				"type": "table",
				"id":   "tbl-media",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "r1",
						"content": []any{
							map[string]any{
								"type": "tableCell",
								"id":   "c1",
								"content": []any{
									map[string]any{
										"type":  "image",
										"id":    "img-nested",
										"attrs": map[string]any{"assetId": "asset-news", "altText": "skyla", "width": float64(400), "height": float64(107)},
									},
									map[string]any{
										"type":    "paragraph",
										"id":      "p-below",
										"content": []any{map[string]any{"type": "text", "text": "表格中有图片"}},
									},
								},
							},
							map[string]any{
								"type": "tableCell",
								"id":   "c2",
								"content": []any{
									map[string]any{"type": "paragraph", "id": "p-empty", "content": []any{}},
								},
							},
						},
					},
				},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			return &transfer.ExportAsset{
				AssetID:   assetID,
				Filename:  "news.png",
				MediaType: "image/png",
				ByteSize:  int64(len(pngBytes)),
				Data:      pngBytes,
			}, nil
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-media-caption",
		Locale:     "zh-CN",
		Title:      "Media Captions",
		Body:       body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}
	var tpl string
	for _, f := range pkg.Files {
		if f.RelPath == "template.typ" {
			tpl = string(f.Data)
			break
		}
	}
	if strings.Contains(tpl, "caption: caption") {
		t.Fatalf("df-figure must not use Typst numbered figure(caption:) which prepends '图 1' / 'Figure 1'")
	}
	if !strings.Contains(tpl, "req-h * (target-w / req-w)") {
		t.Fatalf("df-nested-media must proportionally scale target-h when target-w is clamped")
	}
	if !strings.Contains(tpl, "align(center, {") {
		t.Fatalf("template.typ must center captions inside df-figure and df-nested-media")
	}

	if binPath, err := exec.LookPath("typst"); err == nil {
		compiler := typst.NewCompiler(typst.CompilerConfig{
			BinPath:         binPath,
			FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
			PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
			Timeout:         60 * time.Second,
		})
		res, err := typst.ExportPDF(ctx, bundle, typst.Options{SingleDocument: true}, nil, compiler)
		if err != nil {
			t.Fatalf("ExportPDF: %v", err)
		}
		if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) {
			t.Fatalf("ExportPDF did not return a PDF")
		}
	}
}

func TestTypstMathBlockAlignmentLeftCenterRightAndCompile(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{"type": "mathBlock", "id": "m-left", "attrs": map[string]any{"latex": `E = mc^2`, "align": "left"}},
			map[string]any{"type": "mathBlock", "id": "m-center", "attrs": map[string]any{"latex": `a^2 + b^2 = c^2`, "align": "center"}},
			map[string]any{"type": "mathBlock", "id": "m-right", "attrs": map[string]any{"latex": `\int_0^1 x\,dx`, "align": "right"}},
			map[string]any{"type": "mathBlock", "id": "m-default", "attrs": map[string]any{"latex": `y = kx + b`}},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-math-align",
		Locale:     "zh-CN",
		Title:      "Math Align",
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}
	for _, want := range []string{
		`#df-math-block(left, mitex("E = mc^2"))`,
		`#df-math-block(center, mitex("a^2 + b^2 = c^2"))`,
		`#df-math-block(right, mitex("\\int_0^1 x\\,dx"))`,
		`#df-math-block(center, mitex("y = kx + b"))`,
	} {
		if !strings.Contains(pkg.MainTypst, want) {
			t.Fatalf("MainTypst missing %q:\n%s", want, pkg.MainTypst)
		}
	}

	if binPath, err := exec.LookPath("typst"); err == nil {
		compiler := typst.NewCompiler(typst.CompilerConfig{
			BinPath:         binPath,
			FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
			PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
			Timeout:         60 * time.Second,
		})
		if pkgCache := os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"); pkgCache != "" || os.Getenv("HOME") != "" {
			res, err := typst.ExportPDF(ctx, bundle, typst.Options{SingleDocument: true}, nil, compiler)
			if err == nil && !bytes.HasPrefix(res.PDF, []byte("%PDF-")) {
				t.Fatalf("ExportPDF did not return a PDF")
			}
		}
	}
}

func TestGenerate_InlineExpressionsFollowedByPunctuationAndParens(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   "p-vtable",
				"content": []any{
					map[string]any{"type": "text", "text": "In C++, every virtual function in a class has a pointer in a table called "},
					map[string]any{"type": "text", "text": "vtable", "marks": []any{map[string]any{"type": "code"}}},
					map[string]any{"type": "text", "text": "(virtual function table). Also check "},
					map[string]any{"type": "text", "text": "config", "marks": []any{map[string]any{"type": "code"}}},
					map[string]any{"type": "text", "text": ".yaml; next item "},
					map[string]any{"type": "text", "text": "arr", "marks": []any{map[string]any{"type": "code"}}},
					map[string]any{"type": "text", "text": "[0]."},
				},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "p-marks",
				"content": []any{
					map[string]any{"type": "text", "text": "Bold", "marks": []any{map[string]any{"type": "bold"}}},
					map[string]any{"type": "text", "text": "(note) and "},
					map[string]any{"type": "text", "text": "Italic", "marks": []any{map[string]any{"type": "italic"}}},
					map[string]any{"type": "text", "text": ".field; "},
					map[string]any{
						"type":  "text",
						"text":  "Docs",
						"marks": []any{map[string]any{"type": "link", "attrs": map[string]any{"href": "https://example.org"}}},
					},
					map[string]any{"type": "text", "text": "(external) and "},
					map[string]any{
						"type": "mention",
						"attrs": map[string]any{
							"userId": "u1",
						},
					},
					map[string]any{"type": "text", "text": "(owner). Nested "},
					map[string]any{
						"type":  "text",
						"text":  "boldCode",
						"marks": []any{map[string]any{"type": "code"}, map[string]any{"type": "bold"}},
					},
					map[string]any{"type": "text", "text": "(nested) and degraded math "},
					map[string]any{"type": "inlineMath", "attrs": map[string]any{"latex": `\newcommand{\foo}{1}`}},
					map[string]any{"type": "text", "text": "(fallback); ok."},
				},
			},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-inline-term",
		Locale:     "en-US",
		Title:      "Inline Termination",
		Body:       body,
	}, transfer.FuncResolver{
		User: func(_ context.Context, userID string) (string, bool) {
			if userID == "u1" {
				return "Alice", true
			}
			return "", false
		},
	})
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true, CoverDate: "2026-12-13"})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}

	for _, want := range []string{
		`#raw("vtable", block: false);(virtual function table)`,
		`#raw("config", block: false);.yaml; next item`,
		`#raw("arr", block: false);\[0\].`,
		`#strong[Bold];(note)`,
		`#emph[Italic];.field;`,
		`#link("https://example.org")[Docs];(external)`,
		`#text(weight: "semibold", fill: rgb("#1D4ED8"))[\@Alice];(owner)`,
		`#strong[#raw("boldCode", block: false)];(nested)`,
		`#raw("\\newcommand{\\foo}{1}", block: false);(fallback); ok.`,
	} {
		if !strings.Contains(pkg.MainTypst, want) {
			t.Fatalf("MainTypst missing %q:\n%s", want, pkg.MainTypst)
		}
	}

	binPath, err := exec.LookPath("typst")
	if err != nil {
		t.Skip("typst binary not installed; skipping real Typst PDF compile check")
	}
	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
		PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
		Timeout:         60 * time.Second,
	})
	res, err := typst.ExportPDF(ctx, bundle, typst.Options{SingleDocument: true, CoverDate: "2026-12-13"}, nil, compiler)
	if err != nil {
		t.Fatalf("typst.ExportPDF failed: %v\nmain.typ:\n%s", err, pkg.MainTypst)
	}
	if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) || len(res.PDF) == 0 {
		t.Fatalf("ExportPDF returned invalid PDF (%d bytes)", len(res.PDF))
	}
}

func TestTypstEmbedsAttachmentsIntoPDFAndManagesWarnings(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	attPayload := []byte("%PDF-1.4\n%embedded-spec-payload\n")

	makeDoc := func(id string, content []any) *transfer.DocumentContent {
		return &transfer.DocumentContent{
			DocumentID: id,
			Locale:     "zh-CN",
			Title:      "附件集成文档",
			Body: map[string]any{
				"schema":  "kdoc",
				"version": float64(1),
				"type":    "document",
				"content": content,
			},
		}
	}

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			switch assetID {
			case "ast-embedded":
				return &transfer.ExportAsset{
					AssetID:   assetID,
					Filename:  "领域驱动设计参考：定义和模式总结（中文版）.pdf",
					MediaType: "application/pdf; charset=utf-8",
					ByteSize:  int64(len(attPayload)),
					Data:      attPayload,
				}, nil
			case "ast-meta-only":
				return &transfer.ExportAsset{
					AssetID:      assetID,
					Filename:     "metadata-only.zip",
					MediaType:    "application/zip",
					ByteSize:     1024,
					MetadataOnly: true,
				}, nil
			default:
				return nil, os.ErrNotExist
			}
		},
	}

	// 1. Two blocks referencing the same attachment should embed it once and suppress attachment_metadata_only.
	bundleEmbedded, err := transfer.BuildSingleDocumentBundle(ctx, makeDoc("doc-att-ok", []any{
		map[string]any{"type": "attachment", "id": "att-1", "attrs": map[string]any{"assetId": "ast-embedded"}},
		map[string]any{"type": "attachment", "id": "att-2", "attrs": map[string]any{"assetId": "ast-embedded"}},
	}), resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	pkg, err := typst.Generate(bundleEmbedded, typst.Options{SingleDocument: true, CoverDate: "2026-12-17"})
	if err != nil {
		t.Fatalf("typst.Generate: %v", err)
	}
	if count := strings.Count(pkg.MainTypst, "#pdf.attach("); count != 1 {
		t.Fatalf("expected exactly 1 #pdf.attach call for duplicate asset, got %d:\n%s", count, pkg.MainTypst)
	}
	if !strings.Contains(pkg.MainTypst, `mime-type: "application/pdf"`) {
		t.Fatalf("expected mime-type parameter stripped to application/pdf:\n%s", pkg.MainTypst)
	}
	if len(pkg.Warnings) != 0 {
		t.Fatalf("expected attachment_metadata_only warning suppressed when all attachments embedded, got %+v", pkg.Warnings)
	}
	foundStaged := false
	for _, f := range pkg.Files {
		if strings.HasPrefix(f.RelPath, "attachments/") && bytes.Equal(f.Data, attPayload) {
			foundStaged = true
		}
	}
	if !foundStaged {
		t.Fatalf("expected staged attachment payload in SourcePackage.Files")
	}

	// 2. Metadata-only / missing-bytes attachment keeps attachment_metadata_only warning.
	bundleMetaOnly, err := transfer.BuildSingleDocumentBundle(ctx, makeDoc("doc-att-meta", []any{
		map[string]any{"type": "attachment", "id": "att-m", "attrs": map[string]any{"assetId": "ast-meta-only"}},
	}), resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle(metaOnly): %v", err)
	}
	pkgMeta, err := typst.Generate(bundleMetaOnly, typst.Options{SingleDocument: true, CoverDate: "2026-12-17"})
	if err != nil {
		t.Fatalf("typst.Generate(metaOnly): %v", err)
	}
	if strings.Contains(pkgMeta.MainTypst, "#pdf.attach(") {
		t.Fatalf("unexpected #pdf.attach for metadata-only asset")
	}
	hasMetaWarn := false
	for _, w := range pkgMeta.Warnings {
		if w.Code == coreapi.ExportWarningAttachmentMetadataOnly {
			hasMetaWarn = true
		}
	}
	if !hasMetaWarn {
		t.Fatalf("expected ExportWarningAttachmentMetadataOnly kept for metadata-only attachment")
	}

	// 3. Real Typst compile embeds /EmbeddedFiles into PDF bytes.
	binPath, err := exec.LookPath("typst")
	if err != nil {
		t.Skip("typst binary not installed; skipping real Typst PDF attachment compile check")
	}
	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
		PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
		Timeout:         60 * time.Second,
	})
	res, err := typst.ExportPDF(ctx, bundleEmbedded, typst.Options{SingleDocument: true, CoverDate: "2026-12-17"}, nil, compiler)
	if err != nil {
		t.Fatalf("typst.ExportPDF with attachment failed: %v\nmain.typ:\n%s", err, pkg.MainTypst)
	}
	if len(res.Warnings) != 0 {
		t.Fatalf("expected zero ExportPDF warnings when attachment embedded, got %+v", res.Warnings)
	}
	if !bytes.Contains(res.PDF, []byte("EmbeddedFiles")) {
		t.Fatalf("expected compiled PDF to contain /EmbeddedFiles dictionary")
	}
}

func TestTypstTextStyleFontSizeScaling(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	doc := &transfer.DocumentContent{
		DocumentID: "doc-fontsize",
		Locale:     "zh-CN",
		Title:      "字号缩放测试",
		Body: map[string]any{
			"schema":  "kdoc",
			"version": float64(1),
			"type":    "document",
			"content": []any{
				map[string]any{
					"type": "paragraph",
					"id":   "p-fs",
					"content": []any{
						map[string]any{"type": "text", "text": "默认"},
						map[string]any{"type": "text", "text": "小号12", "marks": []any{map[string]any{"type": "textStyle", "attrs": map[string]any{"fontSize": float64(12)}}}},
						map[string]any{"type": "text", "text": "小号14", "marks": []any{map[string]any{"type": "textStyle", "attrs": map[string]any{"color": "#047857", "fontSize": float64(14)}}}},
						map[string]any{"type": "text", "text": "基准16", "marks": []any{map[string]any{"type": "textStyle", "attrs": map[string]any{"fontSize": float64(16)}}}},
						map[string]any{"type": "text", "text": "大号20", "marks": []any{map[string]any{"type": "textStyle", "attrs": map[string]any{"color": "#D97706", "fontSize": float64(20)}}}},
						map[string]any{"type": "text", "text": "大号24", "marks": []any{map[string]any{"type": "textStyle", "attrs": map[string]any{"fontSize": float64(24)}}}},
					},
				},
			},
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(ctx, doc, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	// Default / executive templates use 10.5pt body (16px editor baseline -> 10.50pt).
	pkg, err := typst.Generate(bundle, typst.Options{SingleDocument: true, CoverDate: "2026-12-17"})
	if err != nil {
		t.Fatalf("typst.Generate(default): %v", err)
	}
	for _, want := range []string{
		`#text(size: 7.88pt)[小号12]`,
		`#text(fill: rgb("#047857"), size: 9.19pt)[小号14]`,
		`#text(size: 10.50pt)[基准16]`,
		`#text(fill: rgb("#D97706"), size: 13.12pt)[大号20]`,
		`#text(size: 15.75pt)[大号24]`,
	} {
		if !strings.Contains(pkg.MainTypst, want) {
			t.Fatalf("default template missing %q in MainTypst:\n%s", want, pkg.MainTypst)
		}
	}

	// compact_print template uses 9.5pt body (16px editor baseline -> 9.50pt).
	compactTpl := coreapi.CompactPrint
	compactPkg, err := typst.Generate(bundle, typst.Options{
		SingleDocument: true,
		CoverDate:      "2026-12-17",
		PdfOptions:     &coreapi.PdfOptions{Template: &compactTpl},
	})
	if err != nil {
		t.Fatalf("typst.Generate(compact_print): %v", err)
	}
	for _, want := range []string{
		`#text(fill: rgb("#047857"), size: 8.31pt)[小号14]`,
		`#text(size: 9.50pt)[基准16]`,
		`#text(fill: rgb("#D97706"), size: 11.88pt)[大号20]`,
	} {
		if !strings.Contains(compactPkg.MainTypst, want) {
			t.Fatalf("compact_print template missing %q in MainTypst:\n%s", want, compactPkg.MainTypst)
		}
	}

	binPath, err := exec.LookPath("typst")
	if err != nil {
		t.Skip("typst binary not installed; skipping real Typst font-size PDF compile check")
	}
	compiler := typst.NewCompiler(typst.CompilerConfig{
		BinPath:         binPath,
		FontDir:         os.Getenv("DOCFABRIC_TYPST_FONT_DIR"),
		PackageCacheDir: os.Getenv("DOCFABRIC_TYPST_PACKAGE_CACHE"),
		Timeout:         60 * time.Second,
	})
	res, err := typst.ExportPDF(ctx, bundle, typst.Options{SingleDocument: true, CoverDate: "2026-12-17"}, nil, compiler)
	if err != nil {
		t.Fatalf("typst.ExportPDF failed: %v\nmain.typ:\n%s", err, pkg.MainTypst)
	}
	if !bytes.HasPrefix(res.PDF, []byte("%PDF-")) {
		t.Fatalf("expected valid %%PDF- output")
	}
}
