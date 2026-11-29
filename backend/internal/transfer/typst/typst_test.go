package typst_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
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
