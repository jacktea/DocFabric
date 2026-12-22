package docx_test

import (
	"archive/zip"
	"bytes"
	"context"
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

	"github.com/jacktea/DocFabric/pkg/transfer"
	"github.com/jacktea/DocFabric/pkg/transfer/docx"
)

func makeTestPNG(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: 59, G: 130, B: 246, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func loadRichDocumentFixture(t *testing.T) map[string]any {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "packages", "kdoc-schema", "fixtures", "rich-document.json"))
	if err != nil {
		t.Fatalf("read rich-document.json: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("unmarshal rich-document.json: %v", err)
	}
	return doc
}

func validateAllXMLParts(t *testing.T, docxBytes []byte) map[string][]byte {
	t.Helper()
	r, err := zip.NewReader(bytes.NewReader(docxBytes), int64(len(docxBytes)))
	if err != nil {
		t.Fatalf("zip.NewReader: %v", err)
	}
	entries := make(map[string][]byte, len(r.File))
	for _, f := range r.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("open %s: %v", f.Name, err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatalf("read %s: %v", f.Name, err)
		}
		entries[f.Name] = data
		if strings.HasSuffix(f.Name, ".xml") || strings.HasSuffix(f.Name, ".rels") {
			dec := xml.NewDecoder(bytes.NewReader(data))
			for {
				if _, err := dec.Token(); err != nil {
					if err == io.EOF {
						break
					}
					t.Fatalf("invalid XML in %s: %v\ncontent:\n%s", f.Name, err, string(data))
				}
			}
		}
	}
	for _, required := range []string{
		"[Content_Types].xml",
		"_rels/.rels",
		"word/document.xml",
		"word/styles.xml",
		"word/numbering.xml",
		"word/_rels/document.xml.rels",
	} {
		if _, ok := entries[required]; !ok {
			t.Fatalf("missing required OOXML part %s", required)
		}
	}
	return entries
}

func TestLatexToOMMLBaseSubsetAndDegradation(t *testing.T) {
	t.Parallel()

	supported := []struct {
		latex   string
		display bool
		wants   []string
	}{
		{
			latex:   `\frac{a^2 + b^2}{c_1}`,
			display: true,
			wants:   []string{"<m:oMathPara>", "<m:f>", "<m:num>", "<m:den>", "<m:sSup>", "<m:sSub>"},
		},
		{
			latex:   `\sqrt[3]{x} + \sqrt{y}`,
			display: false,
			wants:   []string{"<m:oMath>", "<m:rad>", `<m:degHide m:val="1"/>`},
		},
		{
			latex:   `\sum_{i=1}^{n} x_i + \int_{0}^{\infty} e^{-t} dt`,
			display: true,
			wants:   []string{"<m:nary>", `m:val="∑"`, `m:val="∫"`, "∞"},
		},
		{
			latex:   `\left( \alpha + \beta \right) \leq \gamma`,
			display: false,
			wants:   []string{"<m:d>", `m:begChr m:val="("`, `m:endChr m:val=")"`, "α", "β", "≤", "γ"},
		},
		{
			latex:   `\text{Energy} = mc^2`,
			display: false,
			wants:   []string{"<m:nor/>", "Energy"},
		},
	}

	for _, tc := range supported {
		got, err := docx.LatexToOMML(tc.latex, tc.display)
		if err != nil {
			t.Fatalf("LatexToOMML(%q) unexpected error: %v", tc.latex, err)
		}
		for _, want := range tc.wants {
			if !strings.Contains(got, want) {
				t.Fatalf("LatexToOMML(%q) missing %q in:\n%s", tc.latex, want, got)
			}
		}
		// Wrap with namespace and verify well-formed XML.
		wrapped := `<root xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">` + got + `</root>`
		dec := xml.NewDecoder(strings.NewReader(wrapped))
		for {
			if _, err := dec.Token(); err != nil {
				if err == io.EOF {
					break
				}
				t.Fatalf("LatexToOMML(%q) produced invalid XML: %v", tc.latex, err)
			}
		}
	}

	unsupported := []string{
		`\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}`,
		`\tikz \draw (0,0) -- (1,1);`,
		`\unknownmacro{x}`,
	}
	for _, latex := range unsupported {
		if _, err := docx.LatexToOMML(latex, true); err == nil {
			t.Fatalf("expected ErrUnsupportedLaTeX for %q", latex)
		}
	}
}

func TestDocxRichFixtureTablesImagesOMMLAndDegradation(t *testing.T) {
	t.Parallel()

	pngBytes := makeTestPNG(1200, 600)
	svgBytes := []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50" fill="#10B981"/></svg>`)
	rich := loadRichDocumentFixture(t)

	// Append extra blocks covering merged cells with opacity, complex LaTeX,
	// textStyle colors, and internal documentLink bookmark.
	content := rich["content"].([]any)
	content = append(content,
		map[string]any{
			"type": "paragraph",
			"id":   "extra-marks",
			"content": []any{
				map[string]any{
					"type": "text",
					"text": "Styled & <escaped>",
					"marks": []any{
						map[string]any{"type": "textStyle", "attrs": map[string]any{"color": "#DC2626", "fontSize": float64(18)}},
						map[string]any{"type": "highlight", "attrs": map[string]any{"color": "#3B82F6", "opacity": float64(50)}},
					},
				},
				map[string]any{
					"type": "text",
					"text": "Jump to top",
					"marks": []any{
						map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ-top", "documentId": "doc-rich", "blockId": "rich-top"}},
					},
				},
				map[string]any{
					"type":  "inlineMath",
					"attrs": map[string]any{"latex": `\custominline{x}`},
				},
			},
		},
		map[string]any{
			"type":  "image",
			"id":    "img-svg",
			"attrs": map[string]any{"assetId": "asset-svg-logo", "altText": "Vector Logo", "align": "center", "width": float64(200)},
		},
		map[string]any{
			"type":  "mathBlock",
			"id":    "math-complex",
			"attrs": map[string]any{"latex": `\begin{cases} x & x > 0 \\ 0 & x \le 0 \end{cases}`, "align": "center"},
		},
		map[string]any{
			"type":  "table",
			"id":    "tbl-complex",
			"attrs": map[string]any{"borderStyle": "dashed", "borderWidth": float64(2), "borderColor": "#1E293B", "borderOpacity": float64(50)},
			"content": []any{
				map[string]any{
					"type": "tableRow",
					"id":   "r1",
					"content": []any{
						map[string]any{
							"type":  "tableHeader",
							"id":    "c11",
							"attrs": map[string]any{"colspan": float64(2), "backgroundColor": "#3B82F6", "backgroundOpacity": float64(20), "colwidth": []any{float64(200), float64(250)}},
							"content": []any{
								map[string]any{"type": "paragraph", "id": "p11", "content": []any{map[string]any{"type": "text", "text": "Merged Span"}}},
							},
						},
					},
				},
				map[string]any{
					"type": "tableRow",
					"id":   "r2",
					"content": []any{
						map[string]any{
							"type":    "tableCell",
							"id":      "c21",
							"attrs":   map[string]any{"rowspan": float64(2), "borderStyle": "dotted", "borderColor": "#EF4444", "borderWidth": float64(1)},
							"content": []any{map[string]any{"type": "paragraph", "id": "p21", "content": []any{map[string]any{"type": "text", "text": "Row Span"}}}},
						},
						map[string]any{
							"type":    "tableCell",
							"id":      "c22",
							"content": []any{map[string]any{"type": "paragraph", "id": "p22", "content": []any{map[string]any{"type": "text", "text": "Right Top"}}}},
						},
					},
				},
				map[string]any{
					"type": "tableRow",
					"id":   "r3",
					"content": []any{
						map[string]any{
							"type":    "tableCell",
							"id":      "c32",
							"content": []any{map[string]any{"type": "paragraph", "id": "p32", "content": []any{map[string]any{"type": "text", "text": "Right Bottom"}}}},
						},
					},
				},
			},
		},
	)
	rich["content"] = content

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			switch assetID {
			case "asset-dashboard-cn", "asset-onboarding":
				return &transfer.ExportAsset{AssetID: assetID, Filename: assetID + ".png", MediaType: "image/png", ByteSize: int64(len(pngBytes)), Data: pngBytes}, nil
			case "asset-svg-logo":
				return &transfer.ExportAsset{AssetID: assetID, Filename: "logo.svg", MediaType: "image/svg+xml", ByteSize: int64(len(svgBytes)), Data: svgBytes}, nil
			case "asset-spec-v2":
				return &transfer.ExportAsset{AssetID: assetID, Filename: "spec.pdf", MediaType: "application/pdf", ByteSize: 2048}, nil
			default:
				return nil, os.ErrNotExist
			}
		},
		Snippet: func(_ context.Context, snippetID string, rev int64) (*transfer.SnippetContent, error) {
			return &transfer.SnippetContent{
				SnippetID: snippetID,
				Revision:  rev,
				Blocks:    []map[string]any{{"type": "paragraph", "id": "snip-p", "content": []any{map[string]any{"type": "text", "text": "Snippet body"}}}},
			}, nil
		},
		DocumentRef: func(_ context.Context, docID, blockID string) (*transfer.DocumentRefContent, error) {
			return &transfer.DocumentRefContent{
				DocumentID:    docID,
				DocumentTitle: "Glossary",
				BlockID:       blockID,
				Blocks:        []map[string]any{{"type": "paragraph", "id": blockID, "content": []any{map[string]any{"type": "text", "text": "Excerpt body"}}}},
			}, nil
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-rich",
		Locale:     "zh-CN",
		Title:      "Rich Document",
		Body:       rich,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle err: %v", err)
	}
	res, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument err: %v", err)
	}
	if res.MediaType != docx.MediaTypeDOCX || res.IsZip {
		t.Fatalf("unexpected docx result metadata: %q isZip=%v", res.MediaType, res.IsZip)
	}

	entries := validateAllXMLParts(t, res.Data)
	// Confirm 7-part OOXML structure including word/media/*
	if _, ok := entries["word/media/image1.png"]; !ok {
		t.Fatalf("missing word/media/image1.png")
	}
	if _, ok := entries["word/media/image2.png"]; !ok {
		t.Fatalf("missing word/media/image2.png (onboarding)")
	}
	if _, ok := entries["word/media/image3.png"]; !ok {
		t.Fatalf("missing word/media/image3.png (rasterized SVG)")
	}

	docXML := string(entries["word/document.xml"])
	stylesXML := string(entries["word/styles.xml"])
	numberingXML := string(entries["word/numbering.xml"])
	relsXML := string(entries["word/_rels/document.xml.rels"])

	for _, want := range []string{
		`<w:pStyle w:val="Heading1"/>`,
		`<w:pStyle w:val="Heading6"/>`,
		`<w:gridSpan w:val="2"/>`,
		`<w:vMerge w:val="restart"/>`,
		`<w:vMerge/>`,
		`<w:tblHeader/>`,
		`w:fill="D8E6FD"`, // #3B82F6 at 20% opacity over white = (59*0.2+255*0.8=216=D8, 130*0.2+255*0.8=230=E6, 246*0.2+255*0.8=253=FD)
		`<w:color w:val="DC2626"/>`,
		`Styled &amp; &lt;escaped&gt;`,
		`<w:hyperlink w:anchor="blk_rich_top">`,
		`<w:bookmarkStart`,
		`name="blk_rich_top"`,
		`<m:oMathPara><m:oMath>`,
		`<m:sSup>`,
		`w:color="F59E0B"`, // warning callout accent bar
		`w:color="EF4444"`, // danger callout accent bar
		`\begin{cases}`,    // degraded complex LaTeX preserved in monospace box
	} {
		if !strings.Contains(docXML, want) {
			t.Fatalf("document.xml missing %q", want)
		}
	}

	for _, wantStyle := range []string{`w:styleId="Heading1"`, `w:styleId="Heading6"`, `<w:outlineLvl w:val="0"/>`, `<w:outlineLvl w:val="5"/>`} {
		if !strings.Contains(stylesXML, wantStyle) {
			t.Fatalf("styles.xml missing %q", wantStyle)
		}
	}
	if !strings.Contains(numberingXML, `<w:startOverride w:val="4"/>`) {
		t.Fatalf("numbering.xml missing custom start=4 override:\n%s", numberingXML)
	}
	if !strings.Contains(relsXML, `Target="https://example.org/rich"`) || !strings.Contains(relsXML, `Target="media/image1.png"`) {
		t.Fatalf("document.xml.rels missing hyperlink or image relationship:\n%s", relsXML)
	}

	codes := bundle.WarningCodes()
	hasMathWarn := false
	for _, c := range codes {
		if c == transfer.ExportWarningMathDegraded {
			hasMathWarn = true
		}
	}
	if !hasMathWarn {
		t.Fatalf("expected ExportWarningMathDegraded in %v", codes)
	}
}

func TestDocxSpaceZipSymmetricStructure(t *testing.T) {
	t.Parallel()

	simple := func(id, title string) map[string]any {
		return map[string]any{
			"schema":  "kdoc",
			"version": float64(1),
			"type":    "document",
			"content": []any{
				map[string]any{"type": "heading", "id": id, "attrs": map[string]any{"level": float64(1)}, "content": []any{map[string]any{"type": "text", "text": title}}},
			},
		}
	}
	bundle, err := transfer.BuildSpaceBundle(context.Background(), transfer.SpaceBundleInput{
		SpaceID:     "sp-docx",
		SpaceName:   "Manual",
		Locale:      "zh-CN",
		ContentMode: transfer.ContentModeLatestDraft,
		Roots: []*transfer.TreeNodeInput{
			{
				ID:        "doc-parent",
				Kind:      transfer.NodeKindDocument,
				Title:     "Guide",
				Readable:  true,
				HasLocale: true,
				Content:   &transfer.DocumentContent{DocumentID: "doc-parent", Locale: "zh-CN", Title: "Guide", Body: simple("h1", "Guide")},
				Children: []*transfer.TreeNodeInput{
					{
						ID:        "doc-child",
						Kind:      transfer.NodeKindDocument,
						Title:     "Child",
						Readable:  true,
						HasLocale: true,
						Content:   &transfer.DocumentContent{DocumentID: "doc-child", Locale: "zh-CN", Title: "Child", Body: simple("h2", "Child")},
					},
				},
			},
		},
	}, nil)
	if err != nil {
		t.Fatalf("BuildSpaceBundle err: %v", err)
	}

	res, err := docx.ExportSpaceZip(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSpaceZip err: %v", err)
	}
	if !res.IsZip || res.Filename != "Manual-docx.zip" {
		t.Fatalf("unexpected result: isZip=%v filename=%q", res.IsZip, res.Filename)
	}

	r, err := zip.NewReader(bytes.NewReader(res.Data), int64(len(res.Data)))
	if err != nil {
		t.Fatalf("zip.NewReader: %v", err)
	}
	seen := make(map[string][]byte)
	for _, f := range r.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("open %s: %v", f.Name, err)
		}
		data, _ := io.ReadAll(rc)
		_ = rc.Close()
		seen[f.Name] = data
	}
	for _, expectedPath := range []string{"Guide/Guide.docx", "Guide/Child.docx"} {
		docxBytes, ok := seen[expectedPath]
		if !ok {
			t.Fatalf("missing expected docx entry %s", expectedPath)
		}
		validateAllXMLParts(t, docxBytes)
	}
}

func TestDocxImageVisibleCaptionAndDefaultAltFallback(t *testing.T) {
	t.Parallel()

	pngBytes := makeTestPNG(800, 400)
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "image",
				"id":    "img-override",
				"attrs": map[string]any{"assetId": "asset-chart", "altText": "Fig 1.2 同一时间段内的生产力", "align": "center"},
			},
			map[string]any{
				"type":  "image",
				"id":    "img-inherited",
				"attrs": map[string]any{"assetId": "asset-chart"},
			},
			map[string]any{
				"type":  "image",
				"id":    "img-suppressed",
				"attrs": map[string]any{"assetId": "asset-chart", "altText": ""},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			return &transfer.ExportAsset{
				AssetID:        assetID,
				Filename:       "chart.png",
				MediaType:      "image/png",
				ByteSize:       int64(len(pngBytes)),
				Data:           pngBytes,
				DefaultAltText: "Default Asset Description",
			}, nil
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-img",
		Locale:     "zh-CN",
		Title:      "Image Captions",
		Body:       body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	res, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}

	entries := validateAllXMLParts(t, res.Data)
	docXML := string(entries["word/document.xml"])
	stylesXML := string(entries["word/styles.xml"])

	if !strings.Contains(stylesXML, `w:styleId="Caption"`) {
		t.Fatalf("styles.xml missing Caption style")
	}
	for _, want := range []string{
		`descr="Fig 1.2 同一时间段内的生产力"`,
		`<w:pStyle w:val="Caption"/><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">Fig 1.2 同一时间段内的生产力</w:t></w:r>`,
		`descr="Default Asset Description"`,
		`<w:pStyle w:val="Caption"/><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">Default Asset Description</w:t></w:r>`,
		`<w:keepNext/>`,
	} {
		if !strings.Contains(docXML, want) {
			t.Fatalf("document.xml missing %q\n%s", want, docXML)
		}
	}
	// Suppressed image (explicit altText: "") must NOT render a third Caption paragraph.
	if got := strings.Count(docXML, `<w:pStyle w:val="Caption"/>`); got != 2 {
		t.Fatalf("expected exactly 2 Caption paragraphs (override + inherited), got %d:\n%s", got, docXML)
	}
}

func TestDocxMermaidBlockExportWarningAndRoundTripImport(t *testing.T) {
	t.Parallel()

	srcCode := "flowchart LR\n  A[Start] --> B[Finish]"
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "mermaidBlock",
				"id":    "mmd-docx-1",
				"attrs": map[string]any{"code": srcCode},
			},
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-mmd",
		Locale:     "zh-CN",
		Title:      "Mermaid DOCX RoundTrip",
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	res, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}
	hasWarn := false
	for _, c := range bundle.WarningCodes() {
		if c == transfer.ExportWarningMermaidDegraded {
			hasWarn = true
			break
		}
	}
	if !hasWarn {
		t.Fatalf("expected ExportWarningMermaidDegraded warning, got %v", bundle.WarningCodes())
	}

	parsed, err := docx.Parse(res.Data, docx.ParseOptions{FileName: "mmd.docx"})
	if err != nil {
		t.Fatalf("ParseDOCX round-trip err: %v", err)
	}
	if err := transfer.ValidateKDocBody(parsed.Body); err != nil {
		t.Fatalf("ValidateKDocBody err: %v", err)
	}
	blocks, _ := parsed.Body["content"].([]any)
	if len(blocks) != 1 {
		t.Fatalf("expected 1 block after round-trip, got %+v", blocks)
	}
	blk, _ := blocks[0].(map[string]any)
	if blk["type"] != "mermaidBlock" {
		t.Fatalf("expected mermaidBlock round-tripped from docx, got %+v", blk)
	}
	attrs, _ := blk["attrs"].(map[string]any)
	if attrs["code"] != srcCode {
		t.Fatalf("expected mermaid code %q, got %+v", srcCode, attrs)
	}
}

func TestDocxEmbedsCachedMermaidPNGWithoutDegradedWarning(t *testing.T) {
	t.Parallel()

	srcCode := "flowchart LR\n  A[Start] --> B[Finish]"
	expectedSha := transfer.MermaidCodeSha256(srcCode)
	pngBytes := makeTestPNG(480, 180)
	resolver := transfer.FuncResolver{
		Mermaid: func(_ context.Context, sha string) (*transfer.MermaidRender, error) {
			if sha != expectedSha {
				return nil, nil
			}
			return &transfer.MermaidRender{
				CodeSha256: sha,
				MediaType:  "image/png",
				ByteSize:   int64(len(pngBytes)),
				WidthPx:    480,
				HeightPx:   180,
				Data:       pngBytes,
			}, nil
		},
	}

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "mermaidBlock",
				"id":    "mmd-docx-cached",
				"attrs": map[string]any{"code": srcCode, "align": "center"},
			},
			map[string]any{
				"type":    "codeBlock",
				"id":      "cb-after-mmd",
				"attrs":   map[string]any{"language": "typescript"},
				"content": []any{map[string]any{"type": "text", "text": "const ok = true;"}},
			},
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-mmd-cached",
		Locale:     "zh-CN",
		Title:      "Mermaid Cached DOCX",
		Body:       body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	res, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}
	for _, c := range bundle.WarningCodes() {
		if c == transfer.ExportWarningMermaidDegraded {
			t.Fatalf("cached mermaid should not emit ExportWarningMermaidDegraded, got %v", bundle.WarningCodes())
		}
	}
	zr, err := zip.NewReader(bytes.NewReader(res.Data), int64(len(res.Data)))
	if err != nil {
		t.Fatalf("zip.NewReader: %v", err)
	}
	var docXML string
	var mediaFound bool
	for _, f := range zr.File {
		rc, _ := f.Open()
		b, _ := io.ReadAll(rc)
		_ = rc.Close()
		if strings.HasSuffix(f.Name, ".xml") || strings.HasSuffix(f.Name, ".rels") {
			dec := xml.NewDecoder(bytes.NewReader(b))
			for {
				if _, err := dec.Token(); err != nil {
					if err == io.EOF {
						break
					}
					t.Fatalf("malformed XML in %s: %v\n%s", f.Name, err, string(b))
				}
			}
		}
		if f.Name == "word/media/image1.png" {
			mediaFound = true
		}
		if f.Name == "word/document.xml" {
			docXML = string(b)
		}
	}
	if !mediaFound {
		t.Fatalf("expected word/media/image1.png in exported docx")
	}
	if !strings.Contains(docXML, `<w:drawing>`) {
		t.Fatalf("expected <w:drawing> in exported docx document.xml:\n%s", docXML)
	}
	if !strings.Contains(docXML, `const ok = true;`) {
		t.Fatalf("expected codeBlock after mermaidBlock in exported docx document.xml:\n%s", docXML)
	}
}

func TestDocxCodeBlockWithWrapAndUnknownLanguageDegradesCleanly(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "codeBlock",
				"id":    "cb-wrap-custom",
				"attrs": map[string]any{"language": "c#", "wrap": true},
				"content": []any{
					map[string]any{"type": "text", "text": "var longLine = \"0123456789abcdef0123456789abcdef\";"},
				},
			},
			map[string]any{
				"type":  "codeBlock",
				"id":    "cb-unknown",
				"attrs": map[string]any{"language": "custom-dsl"},
				"content": []any{
					map[string]any{"type": "text", "text": "rule x -> y;"},
				},
			},
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-code-degrade",
		Locale:     "zh-CN",
		Title:      "CodeBlock DOCX Degradation",
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	res, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(res.Data), int64(len(res.Data)))
	if err != nil {
		t.Fatalf("zip.NewReader: %v", err)
	}
	var docXML string
	for _, f := range zr.File {
		if f.Name == "word/document.xml" {
			rc, _ := f.Open()
			b, _ := io.ReadAll(rc)
			_ = rc.Close()
			docXML = string(b)
		}
	}
	for _, want := range []string{"c#", "custom-dsl", "var longLine", "rule x -&gt; y;"} {
		if !strings.Contains(docXML, want) {
			t.Fatalf("expected %q in degraded docx codeBlock output:\n%s", want, docXML)
		}
	}
}

func TestDocxTableWidthMatchesNarrowTablesAndPreservesWideOrUnsetTables(t *testing.T) {
	t.Parallel()

	cell := func(id, text string, colwidth []any) map[string]any {
		attrs := map[string]any{}
		if colwidth != nil {
			attrs["colwidth"] = colwidth
		}
		out := map[string]any{
			"type": "tableCell",
			"id":   id,
			"content": []any{
				map[string]any{
					"type":    "paragraph",
					"id":      id + "-p",
					"content": []any{map[string]any{"type": "text", "text": text}},
				},
			},
		}
		if len(attrs) > 0 {
			out["attrs"] = attrs
		}
		return out
	}

	exportTable := func(t *testing.T, id string, w1, w2 []any) string {
		t.Helper()
		body := map[string]any{
			"schema":  "kdoc",
			"version": float64(1),
			"type":    "document",
			"content": []any{
				map[string]any{
					"type": "table",
					"id":   "tbl-" + id,
					"content": []any{
						map[string]any{
							"type":    "tableRow",
							"id":      "r1-" + id,
							"content": []any{cell("c1-"+id, "A", w1), cell("c2-"+id, "B", w2)},
						},
					},
				},
			},
		}
		bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
			DocumentID: "doc-" + id,
			Locale:     "zh-CN",
			Title:      "Table " + id,
			Body:       body,
		}, nil)
		if err != nil {
			t.Fatalf("BuildSingleDocumentBundle(%s): %v", id, err)
		}
		res, err := docx.ExportSingleDocument(bundle, docx.Options{})
		if err != nil {
			t.Fatalf("ExportSingleDocument(%s): %v", id, err)
		}
		entries := validateAllXMLParts(t, res.Data)
		return string(entries["word/document.xml"])
	}

	// Narrow table: 100px + 100px = 200px = 3000 twips < 9028 twips.
	narrowXML := exportTable(t, "narrow", []any{float64(100)}, []any{float64(100)})
	for _, want := range []string{
		`<w:tblW w:w="3000" w:type="dxa"/>`,
		`<w:tblLayout w:type="fixed"/>`,
		`<w:gridCol w:w="1500"/>`,
		`<w:tcW w:w="1500" w:type="dxa"/>`,
	} {
		if !strings.Contains(narrowXML, want) {
			t.Fatalf("narrow table missing %q:\n%s", want, narrowXML)
		}
	}

	// Wide table: 400px + 400px = 800px = 12000 twips >= 9028 twips -> existing logic (availWidth 9028).
	wideXML := exportTable(t, "wide", []any{float64(400)}, []any{float64(400)})
	if !strings.Contains(wideXML, `<w:tblW w:w="9028" w:type="dxa"/>`) {
		t.Fatalf("wide table should keep availWidth 9028:\n%s", wideXML)
	}
	if strings.Contains(wideXML, `<w:tblLayout w:type="fixed"/>`) {
		t.Fatalf("wide table should preserve existing layout without fixed tblLayout:\n%s", wideXML)
	}

	// Unset legacy table: keeps availWidth 9028.
	unsetXML := exportTable(t, "unset", nil, nil)
	if !strings.Contains(unsetXML, `<w:tblW w:w="9028" w:type="dxa"/>`) {
		t.Fatalf("unset table should keep availWidth 9028:\n%s", unsetXML)
	}
	if strings.Contains(unsetXML, `<w:tblLayout w:type="fixed"/>`) {
		t.Fatalf("unset table should not emit fixed tblLayout:\n%s", unsetXML)
	}
}

func TestDocxCalloutAndBlockLabelsFollowLocale(t *testing.T) {
	t.Parallel()

	mkBody := func() map[string]any {
		return map[string]any{
			"schema": "kdoc", "version": float64(1), "type": "document",
			"content": []any{
				map[string]any{"type": "callout", "id": "c-info", "attrs": map[string]any{"kind": "info"}, "content": []any{
					map[string]any{"type": "paragraph", "id": "p-1", "content": []any{map[string]any{"type": "text", "text": "Info body"}}},
				}},
				map[string]any{"type": "callout", "id": "c-tip", "attrs": map[string]any{"kind": "tip"}, "content": []any{
					map[string]any{"type": "paragraph", "id": "p-2", "content": []any{map[string]any{"type": "text", "text": "Tip body"}}},
				}},
				map[string]any{"type": "callout", "id": "c-warn", "attrs": map[string]any{"kind": "warning"}, "content": []any{
					map[string]any{"type": "paragraph", "id": "p-3", "content": []any{map[string]any{"type": "text", "text": "Warn body"}}},
				}},
				map[string]any{"type": "callout", "id": "c-danger", "attrs": map[string]any{"kind": "danger"}, "content": []any{
					map[string]any{"type": "paragraph", "id": "p-4", "content": []any{map[string]any{"type": "text", "text": "Danger body"}}},
				}},
				map[string]any{"type": "steps", "id": "st-1", "content": []any{
					map[string]any{"type": "step", "id": "st-s1", "content": []any{
						map[string]any{"type": "paragraph", "id": "st-p1", "content": []any{map[string]any{"type": "text", "text": "Do A"}}},
					}},
				}},
				map[string]any{"type": "attachment", "id": "att-1", "attrs": map[string]any{"assetId": "missing-att"}},
				map[string]any{"type": "details", "id": "dt-1", "attrs": map[string]any{"summary": "FAQ"}, "content": []any{
					map[string]any{"type": "paragraph", "id": "dt-p1", "content": []any{map[string]any{"type": "text", "text": "Hidden"}}},
				}},
			},
		}
	}

	exportFor := func(locale string) string {
		bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
			DocumentID: "doc-" + locale,
			Locale:     locale,
			Title:      "Callout Locale " + locale,
			Body:       mkBody(),
		}, nil)
		if err != nil {
			t.Fatalf("BuildSingleDocumentBundle(%s): %v", locale, err)
		}
		res, err := docx.ExportSingleDocument(bundle, docx.Options{})
		if err != nil {
			t.Fatalf("ExportSingleDocument(%s): %v", locale, err)
		}
		entries := validateAllXMLParts(t, res.Data)
		return string(entries["word/document.xml"])
	}

	zhXML := exportFor("zh-CN")
	for _, want := range []string{`>说明</w:t>`, `>提示</w:t>`, `>警告</w:t>`, `>重要</w:t>`, `>步骤 1</w:t>`, `>附件不可用</w:t>`} {
		if !strings.Contains(zhXML, want) {
			t.Fatalf("zh-CN docx missing %s:\n%s", want, zhXML)
		}
	}
	for _, legacy := range []string{`>信息</w:t>`, `>危险</w:t>`} {
		if strings.Contains(zhXML, legacy) {
			t.Fatalf("zh-CN docx must align with editor/preview instead of legacy %s", legacy)
		}
	}

	enXML := exportFor("en-US")
	for _, want := range []string{`>Note</w:t>`, `>Tip</w:t>`, `>Warning</w:t>`, `>Important</w:t>`, `>Step 1</w:t>`, `>Attachment unavailable</w:t>`} {
		if !strings.Contains(enXML, want) {
			t.Fatalf("en-US docx missing %s:\n%s", want, enXML)
		}
	}
	for _, zh := range []string{`>说明</w:t>`, `>提示</w:t>`, `>警告</w:t>`, `>重要</w:t>`, `>步骤 1</w:t>`} {
		if strings.Contains(enXML, zh) {
			t.Fatalf("en-US docx leaked Chinese label %s", zh)
		}
	}

	jaXML := exportFor("ja-JP")
	for _, want := range []string{`>注記</w:t>`, `>ヒント</w:t>`, `>警告</w:t>`, `>重要</w:t>`} {
		if !strings.Contains(jaXML, want) {
			t.Fatalf("ja-JP docx missing %s:\n%s", want, jaXML)
		}
	}
}

func TestDocxTableCellSpacingAlignmentAndSeparateOrderedLists(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "orderedList",
				"id":    "ol-top",
				"attrs": map[string]any{"start": float64(1)},
				"content": []any{
					map[string]any{"type": "listItem", "id": "top-li-1", "content": []any{
						map[string]any{"type": "paragraph", "id": "top-p-1", "content": []any{map[string]any{"type": "text", "text": "Top 1"}}},
					}},
					map[string]any{"type": "listItem", "id": "top-li-2", "content": []any{
						map[string]any{"type": "paragraph", "id": "top-p-2", "content": []any{map[string]any{"type": "text", "text": "Top 2"}}},
					}},
					map[string]any{"type": "listItem", "id": "top-li-3", "content": []any{
						map[string]any{"type": "paragraph", "id": "top-p-3", "content": []any{map[string]any{"type": "text", "text": "Top 3"}}},
					}},
				},
			},
			map[string]any{
				"type": "table",
				"id":   "tbl-layout",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "r1",
						"content": []any{
							map[string]any{
								"type":  "tableHeader",
								"id":    "th-1",
								"attrs": map[string]any{"colspan": float64(2)},
								"content": []any{
									map[string]any{"type": "paragraph", "id": "thp-1", "attrs": map[string]any{"align": "center"}, "content": []any{map[string]any{"type": "text", "text": "Header Span"}}},
								},
							},
							map[string]any{
								"type": "tableCell",
								"id":   "td-1",
								"content": []any{
									map[string]any{"type": "paragraph", "id": "tdp-1", "attrs": map[string]any{"align": "center"}, "content": []any{map[string]any{"type": "text", "text": "Single Cell"}}},
								},
							},
						},
					},
					map[string]any{
						"type": "tableRow",
						"id":   "r2",
						"content": []any{
							map[string]any{
								"type": "tableCell",
								"id":   "td-21",
								"content": []any{
									map[string]any{
										"type":    "heading",
										"id":      "tdh-21",
										"attrs":   map[string]any{"level": float64(2)},
										"content": []any{map[string]any{"type": "text", "text": "Cell Heading"}},
									},
									map[string]any{
										"type":  "orderedList",
										"id":    "ol-cell",
										"attrs": map[string]any{"start": float64(1)},
										"content": []any{
											map[string]any{"type": "listItem", "id": "c-li-1", "content": []any{
												map[string]any{"type": "paragraph", "id": "c-p-1", "content": []any{map[string]any{"type": "text", "text": "Cell Ordered 1"}}},
											}},
											map[string]any{"type": "listItem", "id": "c-li-2", "content": []any{
												map[string]any{"type": "paragraph", "id": "c-p-2", "content": []any{map[string]any{"type": "text", "text": "Cell Ordered 2"}}},
											}},
										},
									},
									map[string]any{
										"type": "bulletList",
										"id":   "bl-cell",
										"content": []any{
											map[string]any{"type": "listItem", "id": "b-li-1", "content": []any{
												map[string]any{"type": "paragraph", "id": "b-p-1", "content": []any{map[string]any{"type": "text", "text": "Bullet 1"}}},
											}},
											map[string]any{"type": "listItem", "id": "b-li-2", "content": []any{
												map[string]any{"type": "paragraph", "id": "b-p-2", "content": []any{map[string]any{"type": "text", "text": "Bullet Last"}}},
											}},
										},
									},
								},
							},
							map[string]any{
								"type": "tableCell",
								"id":   "td-22",
								"content": []any{
									map[string]any{
										"type":    "codeBlock",
										"id":      "cb-22",
										"attrs":   map[string]any{"language": "go"},
										"content": []any{map[string]any{"type": "text", "text": "fmt.Println(1)"}},
									},
								},
							},
							map[string]any{
								"type":    "tableCell",
								"id":      "td-23",
								"content": []any{map[string]any{"type": "paragraph", "id": "tdp-23", "content": []any{}}},
							},
						},
					},
				},
			},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-table-polish",
		Locale:     "zh-CN",
		Title:      "Table Polish",
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	res, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}
	entries := validateAllXMLParts(t, res.Data)
	docXML := string(entries["word/document.xml"])
	numberingXML := string(entries["word/numbering.xml"])

	// 1. tableHeader gets vertical center alignment; single-paragraph cells reset before/after spacing to 0.
	if !strings.Contains(docXML, `<w:vAlign w:val="center"/>`) {
		t.Fatalf("expected <w:vAlign w:val=\"center\"/> for tableHeader cell")
	}
	for _, want := range []string{
		`<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">Header Span</w:t>`,
		`<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">Single Cell</w:t>`,
		`<w:pStyle w:val="Heading2"/><w:spacing w:before="0" w:after="100" w:line="240" w:lineRule="auto"/>`,
		`<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">Bullet Last</w:t>`,
		`<w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>`,
	} {
		if !strings.Contains(docXML, want) {
			t.Fatalf("document.xml missing expected cell spacing fragment %q\n%s", want, docXML)
		}
	}

	// 2. Ordered list inside the table cell gets a new numId (3) with startOverride=1 so it restarts at 1 instead of 4.
	if !strings.Contains(docXML, `<w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">Top 1</w:t>`) {
		t.Fatalf("expected top-level ordered list to use numId=2")
	}
	if !strings.Contains(docXML, `<w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">Cell Ordered 1</w:t>`) {
		t.Fatalf("expected second ordered list (in table cell) to allocate separate numId=3")
	}
	if !strings.Contains(numberingXML, `<w:num w:numId="3"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`) {
		t.Fatalf("expected numbering.xml startOverride=1 for numId=3, got:\n%s", numberingXML)
	}
}

func TestDocxImageCaptionCenteredInBodyAndTableCells(t *testing.T) {
	t.Parallel()

	pngBytes := makeTestPNG(600, 160)
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "image",
				"id":    "img-narrow-left",
				"attrs": map[string]any{"assetId": "asset-logo", "altText": "Left Logo", "align": "left", "width": float64(200)},
			},
			map[string]any{
				"type":  "image",
				"id":    "img-narrow-right",
				"attrs": map[string]any{"assetId": "asset-logo", "altText": "Right Logo", "align": "right", "width": float64(200)},
			},
			map[string]any{
				"type": "table",
				"id":   "tbl-img",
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
										"id":    "img-cell",
										"attrs": map[string]any{"assetId": "asset-logo", "altText": "skyla"},
									},
									map[string]any{
										"type":    "paragraph",
										"id":      "p-after",
										"content": []any{map[string]any{"type": "text", "text": "表格中有图片"}},
									},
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
				Filename:  "logo.png",
				MediaType: "image/png",
				ByteSize:  int64(len(pngBytes)),
				Data:      pngBytes,
			}, nil
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-img-align",
		Locale:     "zh-CN",
		Title:      "Image Alignment",
		Body:       body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	res, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}
	entries := validateAllXMLParts(t, res.Data)
	docXML := string(entries["word/document.xml"])

	for _, want := range []string{
		// Narrow left-aligned image (200px = 3000 twips on 9028 twips page -> right indent 6028).
		`<w:pStyle w:val="Caption"/><w:jc w:val="center"/><w:ind w:right="6028"/></w:pPr><w:r><w:t xml:space="preserve">Left Logo</w:t>`,
		// Narrow right-aligned image (left indent 6028).
		`<w:pStyle w:val="Caption"/><w:jc w:val="center"/><w:ind w:left="6028"/></w:pPr><w:r><w:t xml:space="preserve">Right Logo</w:t>`,
		// Table cell image + centered caption + spacing before following paragraph.
		`<w:spacing w:before="0" w:after="80" w:line="240" w:lineRule="auto"/><w:keepNext/>`,
		`<w:pStyle w:val="Caption"/><w:spacing w:before="0" w:after="120" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">skyla</w:t>`,
	} {
		if !strings.Contains(docXML, want) {
			t.Fatalf("document.xml missing expected caption alignment fragment %q\n%s", want, docXML)
		}
	}
}

func TestDocxMathBlockAlignmentOMMLParaPrAndRoundTrip(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{"type": "mathBlock", "id": "m-left", "attrs": map[string]any{"latex": `E = mc^2`, "align": "left"}},
			map[string]any{"type": "mathBlock", "id": "m-center", "attrs": map[string]any{"latex": `a + b = c`, "align": "center"}},
			map[string]any{"type": "mathBlock", "id": "m-right", "attrs": map[string]any{"latex": `x^2 + y^2`, "align": "right"}},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-math-align",
		Locale:     "zh-CN",
		Title:      "Math Alignment",
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	res, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}
	entries := validateAllXMLParts(t, res.Data)
	docXML := string(entries["word/document.xml"])

	for _, want := range []string{
		`<w:jc w:val="left"/></w:pPr><m:oMathPara><m:oMathParaPr><m:jc m:val="left"/></m:oMathParaPr><m:oMath>`,
		`<w:jc w:val="center"/></w:pPr><m:oMathPara><m:oMath>`,
		`<w:jc w:val="right"/></w:pPr><m:oMathPara><m:oMathParaPr><m:jc m:val="right"/></m:oMathParaPr><m:oMath>`,
	} {
		if !strings.Contains(docXML, want) {
			t.Fatalf("document.xml missing expected OMML alignment fragment %q\n%s", want, docXML)
		}
	}

	parsed, err := docx.Parse(res.Data, docx.ParseOptions{FileName: "math-align.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)
	blocks, _ := parsed.Body["content"].([]any)
	if len(blocks) != 3 {
		t.Fatalf("expected 3 mathBlocks after round-trip, got %d", len(blocks))
	}
	wantAligns := []string{"left", "center", "right"}
	for i, want := range wantAligns {
		blk, _ := blocks[i].(map[string]any)
		attrs, _ := blk["attrs"].(map[string]any)
		if attrs["align"] != want {
			t.Fatalf("round-trip mathBlock[%d] expected align=%q, got %+v", i, want, attrs)
		}
	}
}

func TestDocxCodeBlockTitleCollapsedAndHeightExportFullContentAndRoundTrip(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "codeBlock",
				"id":   "cb-full",
				"attrs": map[string]any{
					"language":  "java",
					"title":     "需求测试",
					"collapsed": true,
					"height":    float64(120),
				},
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "line 1\nline 2\nline 3\nline 4\nline 5",
					},
				},
			},
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-code-full",
		Locale:     "zh-CN",
		Title:      "CodeBlock Full DOCX",
		Body:       body,
	}, nil)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	res, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}
	entries := validateAllXMLParts(t, res.Data)
	docXML := string(entries["word/document.xml"])
	for _, want := range []string{"需求测试", "java", "line 1", "line 5"} {
		if !strings.Contains(docXML, want) {
			t.Fatalf("expected %q in exported docx codeBlock:\n%s", want, docXML)
		}
	}

	parsed, err := docx.Parse(res.Data, docx.ParseOptions{FileName: "code-full.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)
	blocks, _ := parsed.Body["content"].([]any)
	if len(blocks) != 1 {
		t.Fatalf("expected 1 codeBlock after round-trip, got %d", len(blocks))
	}
	blk, _ := blocks[0].(map[string]any)
	attrs, _ := blk["attrs"].(map[string]any)
	if attrs["title"] != "需求测试" || attrs["language"] != "java" {
		t.Fatalf("round-trip codeBlock expected title=需求测试 language=java, got %+v", attrs)
	}
	if _, hasCollapsed := attrs["collapsed"]; hasCollapsed {
		t.Fatalf("round-trip codeBlock should not persist collapsed from DOCX, got %+v", attrs)
	}
	if _, hasHeight := attrs["height"]; hasHeight {
		t.Fatalf("round-trip codeBlock should not persist height from DOCX, got %+v", attrs)
	}
}
