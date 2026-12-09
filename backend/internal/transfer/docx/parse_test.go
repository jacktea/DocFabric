package docx_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/docx"
)

func buildCustomDocx(t *testing.T, parts map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range parts {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("zip Create(%q): %v", name, err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatalf("zip Write(%q): %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zip Close: %v", err)
	}
	return buf.Bytes()
}

func assertDocxValidKDoc(t *testing.T, body map[string]any) {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("json.Marshal: %v", err)
	}
	var docAny any
	if err := json.Unmarshal(raw, &docAny); err != nil {
		t.Fatalf("json.Unmarshal: %v", err)
	}
	verdict, issues := kdoc.NewFormal().Validate(docAny)
	if verdict != kdoc.VerdictValid {
		t.Fatalf("kdoc.Validate failed: %+v\nbody=%s", issues, string(raw))
	}
}

func hasDocxWarning(warnings []coreapi.ImportWarning, code coreapi.ImportWarningCode) bool {
	for _, w := range warnings {
		if w.Code == code {
			return true
		}
	}
	return false
}

func TestRoundTripDocxExportAndParse(t *testing.T) {
	t.Parallel()

	pngBytes := makeTestPNG(400, 200)
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h1",
				"attrs":   map[string]any{"level": float64(1), "align": "center"},
				"content": []any{map[string]any{"type": "text", "text": "Architecture Spec"}},
			},
			map[string]any{
				"type":  "paragraph",
				"id":    "p1",
				"attrs": map[string]any{"align": "right", "indent": float64(2)},
				"content": []any{
					map[string]any{"type": "text", "text": "Bold", "marks": []any{map[string]any{"type": "bold"}}},
					map[string]any{"type": "text", "text": "Italic", "marks": []any{map[string]any{"type": "italic"}}},
					map[string]any{"type": "text", "text": "Under", "marks": []any{map[string]any{"type": "underline"}}},
					map[string]any{"type": "text", "text": "Strike", "marks": []any{map[string]any{"type": "strike"}}},
					map[string]any{"type": "text", "text": "fmt.Println()", "marks": []any{map[string]any{"type": "code"}}},
					map[string]any{"type": "text", "text": "Highlight", "marks": []any{map[string]any{"type": "highlight", "attrs": map[string]any{"color": "#FEF08A"}}}},
					map[string]any{"type": "text", "text": "Colored", "marks": []any{map[string]any{"type": "textStyle", "attrs": map[string]any{"color": "#DC2626", "fontSize": float64(18)}}}},
					map[string]any{"type": "text", "text": "Docs", "marks": []any{map[string]any{"type": "link", "attrs": map[string]any{"href": "https://example.org/docs"}}}},
				},
			},
			map[string]any{
				"type":    "codeBlock",
				"id":      "cb1",
				"attrs":   map[string]any{"language": "go"},
				"content": []any{map[string]any{"type": "text", "text": "package main\nfunc main() {}"}},
			},
			map[string]any{
				"type":  "callout",
				"id":    "co1",
				"attrs": map[string]any{"kind": "warning"},
				"content": []any{
					map[string]any{"type": "paragraph", "id": "cop1", "content": []any{map[string]any{"type": "text", "text": "Watch out!"}}},
				},
			},
			map[string]any{
				"type": "orderedList",
				"id":   "ol1",
				"attrs": map[string]any{
					"start": float64(3),
				},
				"content": []any{
					map[string]any{
						"type": "listItem", "id": "oli1",
						"content": []any{
							map[string]any{"type": "paragraph", "id": "olip1", "content": []any{map[string]any{"type": "text", "text": "Third step"}}},
							map[string]any{
								"type": "bulletList", "id": "bl1",
								"content": []any{
									map[string]any{
										"type": "listItem", "id": "bli1",
										"content": []any{map[string]any{"type": "paragraph", "id": "blip1", "content": []any{map[string]any{"type": "text", "text": "Nested bullet"}}}},
									},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "taskList",
				"id":   "tl1",
				"content": []any{
					map[string]any{"type": "taskItem", "id": "ti1", "attrs": map[string]any{"checked": true}, "content": []any{map[string]any{"type": "paragraph", "id": "tip1", "content": []any{map[string]any{"type": "text", "text": "Checked item"}}}}},
					map[string]any{"type": "taskItem", "id": "ti2", "attrs": map[string]any{"checked": false}, "content": []any{map[string]any{"type": "paragraph", "id": "tip2", "content": []any{map[string]any{"type": "text", "text": "Open item"}}}}},
				},
			},
			map[string]any{
				"type":  "image",
				"id":    "img1",
				"attrs": map[string]any{"assetId": "asset-png", "altText": "System Diagram", "width": float64(320)},
			},
			map[string]any{
				"type":  "mathBlock",
				"id":    "mb1",
				"attrs": map[string]any{"latex": `\frac{a^2 + b^2}{c}`, "align": "center"},
			},
			map[string]any{
				"type": "table",
				"id":   "tbl1",
				"content": []any{
					map[string]any{
						"type": "tableRow", "id": "tr1",
						"content": []any{
							map[string]any{"type": "tableHeader", "id": "th1", "attrs": map[string]any{"colspan": float64(2), "backgroundColor": "#3B82F6"}, "content": []any{map[string]any{"type": "paragraph", "id": "thp1", "content": []any{map[string]any{"type": "text", "text": "Span Header"}}}}},
						},
					},
					map[string]any{
						"type": "tableRow", "id": "tr2",
						"content": []any{
							map[string]any{"type": "tableCell", "id": "td1", "attrs": map[string]any{"rowspan": float64(2)}, "content": []any{map[string]any{"type": "paragraph", "id": "tdp1", "content": []any{map[string]any{"type": "text", "text": "Tall Cell"}}}}},
							map[string]any{"type": "tableCell", "id": "td2", "content": []any{map[string]any{"type": "paragraph", "id": "tdp2", "content": []any{map[string]any{"type": "text", "text": "Top Right"}}}}},
						},
					},
					map[string]any{
						"type": "tableRow", "id": "tr3",
						"content": []any{
							map[string]any{"type": "tableCell", "id": "td3", "content": []any{map[string]any{"type": "paragraph", "id": "tdp3", "content": []any{map[string]any{"type": "text", "text": "Bottom Right"}}}}},
						},
					},
				},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			return &transfer.ExportAsset{
				AssetID: assetID, Filename: "diagram.png", MediaType: "image/png", ByteSize: int64(len(pngBytes)), Data: pngBytes,
			}, nil
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-1", Locale: "zh-CN", Title: "Architecture Spec", Body: body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	exp, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}

	parsed, err := docx.Parse(exp.Data, docx.ParseOptions{FileName: "Architecture.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)

	if parsed.SuggestedTitle != "Architecture Spec" {
		t.Fatalf("expected title 'Architecture Spec', got %q", parsed.SuggestedTitle)
	}
	if len(parsed.Images) != 1 || len(parsed.ImageBytes) != 1 {
		t.Fatalf("expected 1 embedded image, got %d refs / %d bytes", len(parsed.Images), len(parsed.ImageBytes))
	}
	if parsed.Images[0].Kind != coreapi.ImportImageKindEmbedded || parsed.Images[0].MediaType.MustGet() != "image/png" {
		t.Fatalf("unexpected image ref: %+v", parsed.Images[0])
	}

	rawJSON, _ := json.Marshal(parsed.Body)
	s := string(rawJSON)
	for _, want := range []string{
		`"type":"heading"`, `"level":1`, `"align":"center"`,
		`"align":"right"`, `"indent":2`,
		`"type":"bold"`, `"type":"italic"`, `"type":"underline"`, `"type":"strike"`, `"type":"code"`,
		`"type":"highlight"`, `"color":"#DC2626"`, `"href":"https://example.org/docs"`,
		`"type":"codeBlock"`, `"language":"go"`,
		`"type":"callout"`, `"kind":"warning"`,
		`"type":"orderedList"`, `"start":3`, `"type":"bulletList"`,
		`"type":"taskList"`, `"checked":true`, `"checked":false`,
		`"type":"image"`, parsed.Images[0].PlaceholderAssetId,
		`"type":"mathBlock"`, `\frac{`,
		`"colspan":2`, `"rowspan":2`, `"backgroundColor":"#3B82F6"`,
	} {
		if !strings.Contains(s, want) {
			t.Fatalf("round-tripped docx KDoc missing %q in:\n%s", want, s)
		}
	}
}

func TestDocxStyleInheritanceAndUnsupportedElementWarnings(t *testing.T) {
	t.Parallel()

	stylesXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="CustomSubheading"><w:name w:val="Custom Subheading"/><w:basedOn w:val="Heading2"/></w:style>
</w:styles>`

	documentXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
            xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
            xmlns:v="urn:schemas-microsoft-com:vml">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="CustomSubheading"/></w:pPr>
      <w:r><w:t>Inherited Heading 2</w:t></w:r>
    </w:p>
    <w:p>
      <w:commentRangeStart w:id="1"/>
      <w:r><w:t>Keep </w:t></w:r>
      <w:ins w:id="2"><w:r><w:t>inserted</w:t></w:r></w:ins>
      <w:del w:id="3"><w:r><w:delText>deleted</w:delText></w:r></w:del>
      <w:commentReference w:id="1"/>
    </w:p>
    <w:p>
      <w:r>
        <mc:AlternateContent>
          <mc:Choice>
            <w:drawing>
              <w:txbxContent><w:p><w:r><w:t>Flattened Box Text</w:t></w:r></w:p></w:txbxContent>
            </w:drawing>
          </mc:Choice>
          <mc:Fallback>
            <w:pict><v:textbox><w:txbxContent><w:p><w:r><w:t>Fallback Duplicate Should Be Ignored</w:t></w:r></w:p></w:txbxContent></v:textbox></w:pict>
          </mc:Fallback>
        </mc:AlternateContent>
      </w:r>
    </w:p>
    <w:p>
      <w:r><w:pict><v:textpath string="WordArt Title"/></w:pict></w:r>
    </w:p>
    <w:p>
      <m:oMathPara><m:oMath><m:m><m:mr><m:e><m:r><m:t>a</m:t></m:r></m:e></m:mr></m:m></m:oMath></m:oMathPara>
    </w:p>
    <w:p>
      <w:r><w:drawing><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="rIdMissing"/></w:drawing></w:r>
    </w:p>
  </w:body>
</w:document>`

	pkg := buildCustomDocx(t, map[string]string{
		"word/document.xml":   documentXML,
		"word/styles.xml":     stylesXML,
		"word/comments.xml":   `<?xml version="1.0"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>`,
		"word/header1.xml":    `<?xml version="1.0"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>`,
		"word/vbaProject.bin": "MZ-fake-vba",
	})

	parsed, err := docx.Parse(pkg, docx.ParseOptions{FileName: "complex.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)

	rawJSON, _ := json.Marshal(parsed.Body)
	s := string(rawJSON)
	if !strings.Contains(s, `"level":2`) || !strings.Contains(s, "Inherited Heading 2") {
		t.Fatalf("expected inherited Heading2 from styles.xml: %s", s)
	}
	if !strings.Contains(s, "inserted") || strings.Contains(s, "deleted") {
		t.Fatalf("expected tracked insertion kept and deletion dropped: %s", s)
	}
	if !strings.Contains(s, "Flattened Box Text") || strings.Contains(s, "Fallback Duplicate") {
		t.Fatalf("expected mc:Choice textbox flattened once without mc:Fallback duplication: %s", s)
	}

	for _, wantCode := range []coreapi.ImportWarningCode{
		coreapi.ImportWarningCommentRemoved,
		coreapi.ImportWarningHeaderFooterIgnored,
		coreapi.ImportWarningMacroIgnored,
		coreapi.ImportWarningTrackedChangesFlattened,
		coreapi.ImportWarningTextBoxFlattened,
		coreapi.ImportWarningMathDegraded,
		coreapi.ImportWarningImageUnavailable,
	} {
		if !hasDocxWarning(parsed.Warnings, wantCode) {
			t.Fatalf("expected warning %q, got %+v", wantCode, parsed.Warnings)
		}
	}
}

func TestDocxHeadingWithAutomaticNumberingStaysHeading(t *testing.T) {
	t.Parallel()

	stylesXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="H2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
</w:styles>`

	numberingXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="6">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="第%1章 "/></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:isLgl/><w:lvlText w:val="%1.%2."/></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="18">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2."/></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="20">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="6"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="18"/></w:num>
  <w:num w:numId="3"><w:abstractNumId w:val="20"/></w:num>
</w:numbering>`

	// Headings 1-2 carry paragraph-level numbering (numId=2); the appendix
	// headings inherit numbering from the heading styles (numId=1, chinese
	// counting). The plain numbered paragraph must still become a list.
	documentXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="H1"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>目的</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="H1"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>范围</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="H2"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>标准</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>附录</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="H2"/></w:pPr><w:r><w:t>附录A</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>参考文献</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>列表项</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="H1"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr></w:p>
  </w:body>
</w:document>`

	pkg := buildCustomDocx(t, map[string]string{
		"word/document.xml":  documentXML,
		"word/styles.xml":    stylesXML,
		"word/numbering.xml": numberingXML,
	})

	parsed, err := docx.Parse(pkg, docx.ParseOptions{FileName: "numbered-headings.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)

	blocks, _ := parsed.Body["content"].([]any)
	var headingTexts []string
	var headingLevels []int
	var listTexts []string
	for _, blk := range blocks {
		m, ok := blk.(map[string]any)
		if !ok {
			continue
		}
		switch m["type"] {
		case "heading":
			headingTexts = append(headingTexts, inlinePlainText(m["content"]))
			attrs, _ := m["attrs"].(map[string]any)
			level, _ := attrs["level"].(float64)
			headingLevels = append(headingLevels, int(level))
		case "orderedList", "bulletList":
			listTexts = append(listTexts, inlinePlainText(m["content"]))
		}
	}

	wantTexts := []string{"1. 目的", "2. 范围", "2.1. 标准", "第一章 附录", "1.1. 附录A", "第二章 参考文献", ""}
	if len(headingTexts) != len(wantTexts) {
		raw, _ := json.Marshal(blocks)
		t.Fatalf("expected %d headings, got %d: %v\nblocks=%s", len(wantTexts), len(headingTexts), headingTexts, raw)
	}
	for i, want := range wantTexts {
		if headingTexts[i] != want {
			t.Fatalf("heading %d text = %q, want %q (all=%v)", i, headingTexts[i], want, headingTexts)
		}
	}
	wantLevels := []int{1, 1, 2, 1, 2, 1, 1}
	for i, want := range wantLevels {
		if headingLevels[i] != want {
			t.Fatalf("heading %d level = %d, want %d (all=%v)", i, headingLevels[i], want, headingLevels)
		}
	}
	if len(listTexts) != 1 || !strings.Contains(listTexts[0], "列表项") {
		raw, _ := json.Marshal(blocks)
		t.Fatalf("numbered non-heading paragraph must remain a list, got %v\nblocks=%s", listTexts, raw)
	}
}

func inlinePlainText(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case []any:
		var b strings.Builder
		for _, item := range x {
			b.WriteString(inlinePlainText(item))
		}
		return b.String()
	case map[string]any:
		if txt, ok := x["text"].(string); ok {
			return txt
		}
		return inlinePlainText(x["content"])
	default:
		return ""
	}
}

func TestDocxImageCaptionRoundTripNoDuplicateParagraph(t *testing.T) {
	t.Parallel()

	pngBytes := makeTestPNG(100, 50)
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "image",
				"id":    "img1",
				"attrs": map[string]any{"assetId": "asset-png", "altText": "Fig 1.2 同一时间段内的生产力", "align": "center"},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "p-after",
				"content": []any{map[string]any{"type": "text", "text": "Following body paragraph."}},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			return &transfer.ExportAsset{
				AssetID: assetID, Filename: "fig.png", MediaType: "image/png", ByteSize: int64(len(pngBytes)), Data: pngBytes,
			}, nil
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-cap", Locale: "zh-CN", Title: "Caption RT", Body: body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	exp, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}

	parsed, err := docx.Parse(exp.Data, docx.ParseOptions{FileName: "caption.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)

	blocks, _ := parsed.Body["content"].([]any)
	if len(blocks) != 2 {
		raw, _ := json.Marshal(blocks)
		t.Fatalf("expected exactly 2 blocks (image + following paragraph, no duplicate caption paragraph), got %d: %s", len(blocks), raw)
	}
	imgBlk, _ := blocks[0].(map[string]any)
	if imgBlk["type"] != "image" {
		t.Fatalf("expected first block image, got %+v", imgBlk)
	}
	attrs, _ := imgBlk["attrs"].(map[string]any)
	if attrs["altText"] != "Fig 1.2 同一时间段内的生产力" {
		t.Fatalf("expected altText preserved, got %+v", attrs)
	}
	if len(parsed.Images) != 1 || parsed.Images[0].AltText.MustGet() != "Fig 1.2 同一时间段内的生产力" {
		t.Fatalf("unexpected parsed image refs: %+v", parsed.Images)
	}

	// Also verify an external .docx with Caption style and no docPr descr folds caption into image altText.
	stylesXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/></w:style>
</w:styles>`
	relsXML := `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pic.png"/>
</Relationships>`
	docXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    <w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="476250"/><wp:docPr id="1" name="Picture 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Caption"/></w:pPr><w:r><w:t>External Word Caption</w:t></w:r></w:p>
  </w:body>
</w:document>`

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, data := range map[string][]byte{
		"word/document.xml":            []byte(docXML),
		"word/styles.xml":              []byte(stylesXML),
		"word/_rels/document.xml.rels": []byte(relsXML),
		"word/media/pic.png":           pngBytes,
	} {
		fw, _ := zw.Create(name)
		_, _ = fw.Write(data)
	}
	_ = zw.Close()

	extParsed, err := docx.Parse(buf.Bytes(), docx.ParseOptions{FileName: "ext.docx"})
	if err != nil {
		t.Fatalf("external docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, extParsed.Body)
	extBlocks, _ := extParsed.Body["content"].([]any)
	if len(extBlocks) != 1 {
		raw, _ := json.Marshal(extBlocks)
		t.Fatalf("expected 1 folded image block, got %d: %s", len(extBlocks), raw)
	}
	extImg, _ := extBlocks[0].(map[string]any)
	extAttrs, _ := extImg["attrs"].(map[string]any)
	if extAttrs["altText"] != "External Word Caption" {
		t.Fatalf("expected folded altText 'External Word Caption', got %+v", extAttrs)
	}
	if len(extParsed.Images) != 1 || extParsed.Images[0].AltText.MustGet() != "External Word Caption" {
		t.Fatalf("expected folded image ref AltText, got %+v", extParsed.Images)
	}
}

// P2-T113 验收暴露的真实缺陷回归：真实 Word 文件中的空标题/空段落没有 inline
// run，解析器曾把 content 写成 nil slice，JSON 序列化为 `content: null`；提交
// 阶段（JSON round trip 后过 schema）因此 422 拒绝整次导入。空块必须序列化为
// `content: []`。
func TestDocxEmptyHeadingAndParagraphEmitJSONArrays(t *testing.T) {
	t.Parallel()

	stylesXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
</w:styles>`

	documentXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr></w:p>
    <w:p><w:r><w:t>Real heading</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t></w:t></w:r></w:p>
    <w:p/>
  </w:body>
</w:document>`

	pkg := buildCustomDocx(t, map[string]string{
		"word/document.xml": documentXML,
		"word/styles.xml":   stylesXML,
	})

	parsed, err := docx.Parse(pkg, docx.ParseOptions{FileName: "empty-headings.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	// 该断言先 JSON 往返再跑 schema：nil slice 会在这一步暴露为 `content: null`。
	assertDocxValidKDoc(t, parsed.Body)

	rawJSON, _ := json.Marshal(parsed.Body)
	if strings.Contains(string(rawJSON), `"content":null`) {
		t.Fatalf("empty blocks must serialize content as [] not null: %s", rawJSON)
	}

	blocks, _ := parsed.Body["content"].([]any)
	emptyHeadings := 0
	for _, item := range blocks {
		block, _ := item.(map[string]any)
		if block["type"] != "heading" {
			continue
		}
		content, ok := block["content"].([]any)
		if !ok {
			t.Fatalf("heading content must be an array: %+v", block)
		}
		if len(content) == 0 && content == nil {
			t.Fatalf("heading content must be a non-nil empty array: %+v", block)
		}
		if len(content) == 0 {
			emptyHeadings++
		}
	}
	if emptyHeadings != 2 {
		t.Fatalf("expected two empty headings preserved, got %d (blocks=%s)", emptyHeadings, rawJSON)
	}
}

func TestDocxRoundTripStripsLocalizedCalloutLabels(t *testing.T) {
	t.Parallel()

	body := map[string]any{
		"schema": "kdoc", "version": float64(1), "type": "document",
		"content": []any{
			map[string]any{"type": "callout", "id": "c-1", "attrs": map[string]any{"kind": "info"}, "content": []any{
				map[string]any{"type": "paragraph", "id": "p-1", "content": []any{map[string]any{"type": "text", "text": "Keep only body one"}}},
			}},
			map[string]any{"type": "callout", "id": "c-2", "attrs": map[string]any{"kind": "danger"}, "content": []any{
				map[string]any{"type": "paragraph", "id": "p-2", "content": []any{map[string]any{"type": "text", "text": "Keep only body two"}}},
			}},
		},
	}

	for _, locale := range []string{"zh-CN", "en-US", "fr-FR"} {
		bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
			DocumentID: "doc-rt-" + locale, Locale: locale, Title: "RT", Body: body,
		}, nil)
		if err != nil {
			t.Fatalf("BuildSingleDocumentBundle(%s): %v", locale, err)
		}
		exp, err := docx.ExportSingleDocument(bundle, docx.Options{})
		if err != nil {
			t.Fatalf("ExportSingleDocument(%s): %v", locale, err)
		}
		parsed, err := docx.Parse(exp.Data, docx.ParseOptions{FileName: "rt.docx"})
		if err != nil {
			t.Fatalf("docx.Parse(%s): %v", locale, err)
		}
		assertDocxValidKDoc(t, parsed.Body)
		raw, _ := json.Marshal(parsed.Body)
		s := string(raw)
		for _, leaked := range []string{`"Note"`, `"Important"`, `"说明"`, `"重要"`, `"Avertissement"`} {
			if strings.Contains(s, leaked) {
				t.Fatalf("locale %s round-trip leaked callout title %s into body: %s", locale, leaked, s)
			}
		}
		if !strings.Contains(s, "Keep only body one") || !strings.Contains(s, "Keep only body two") {
			t.Fatalf("locale %s round-trip lost callout body: %s", locale, s)
		}
	}
}

func collectKDocTextNodes(body map[string]any) []map[string]any {
	var out []map[string]any
	var walk func(v any)
	walk = func(v any) {
		switch x := v.(type) {
		case []any:
			for _, item := range x {
				walk(item)
			}
		case map[string]any:
			if x["type"] == "text" {
				out = append(out, x)
				return
			}
			walk(x["content"])
		}
	}
	walk(body["content"])
	return out
}

func textNodeLinkHref(node map[string]any) (href string, hasLink bool) {
	marks, _ := node["marks"].([]any)
	for _, raw := range marks {
		m, _ := raw.(map[string]any)
		if m["type"] == "link" {
			attrs, _ := m["attrs"].(map[string]any)
			h, _ := attrs["href"].(string)
			return h, true
		}
	}
	return "", false
}

func textNodeHasMark(node map[string]any, markType string) bool {
	marks, _ := node["marks"].([]any)
	for _, raw := range marks {
		m, _ := raw.(map[string]any)
		if m["type"] == markType {
			return true
		}
	}
	return false
}

func TestDocxWPSComplexFieldHyperlinkAndNumericStyles(t *testing.T) {
	t.Parallel()

	// Isomorphic to real WPS Writer output:
	// - No hyperlink entries in word/_rels/document.xml.rels
	// - Numeric styleId="11" (FollowedHyperlink) and styleId="12" (Hyperlink)
	// - Complex field HYPERLINK split across two runs with _GoBack bookmark in between
	stylesXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="1"><w:name w:val="Normal"/></w:style>
  <w:style w:type="character" w:styleId="11">
    <w:name w:val="FollowedHyperlink"/>
    <w:rPr><w:color w:val="800080"/><w:u w:val="single"/></w:rPr>
  </w:style>
  <w:style w:type="character" w:styleId="12">
    <w:name w:val="Hyperlink"/>
    <w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr>
  </w:style>
</w:styles>`

	relsXML := `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`

	documentXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>访问</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK "https://www.baidu.com" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:rPr><w:rStyle w:val="11"/></w:rPr><w:t>百</w:t></w:r>
      <w:bookmarkStart w:id="1" w:name="_GoBack"/><w:bookmarkEnd w:id="1"/>
      <w:r><w:rPr><w:rStyle w:val="11"/></w:rPr><w:t>度</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
      <w:r><w:t>或</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK "https://docs.example.com" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:rPr><w:rStyle w:val="12"/><w:b/></w:rPr><w:t>文档</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:p>
  </w:body>
</w:document>`

	pkg := buildCustomDocx(t, map[string]string{
		"word/document.xml":            documentXML,
		"word/styles.xml":              stylesXML,
		"word/_rels/document.xml.rels": relsXML,
	})

	parsed, err := docx.Parse(pkg, docx.ParseOptions{FileName: "wps-sample.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)
	if hasDocxWarning(parsed.Warnings, coreapi.ImportWarningLinkTargetUnresolved) {
		t.Fatalf("unexpected unresolved link warning: %+v", parsed.Warnings)
	}

	nodes := collectKDocTextNodes(parsed.Body)
	want := []struct {
		text string
		href string
		bold bool
	}{
		{text: "访问", href: "", bold: false},
		{text: "百", href: "https://www.baidu.com", bold: false},
		{text: "度", href: "https://www.baidu.com", bold: false},
		{text: "或", href: "", bold: false},
		{text: "文档", href: "https://docs.example.com", bold: true},
	}
	if len(nodes) != len(want) {
		raw, _ := json.Marshal(nodes)
		t.Fatalf("expected %d text nodes, got %d: %s", len(want), len(nodes), raw)
	}
	for i, w := range want {
		n := nodes[i]
		if n["text"] != w.text {
			t.Fatalf("node[%d] text = %v, want %q", i, n["text"], w.text)
		}
		gotHref, hasLink := textNodeLinkHref(n)
		if (w.href != "") != hasLink || gotHref != w.href {
			t.Fatalf("node[%d] (%s) link = (%q, %v), want %q", i, w.text, gotHref, hasLink, w.href)
		}
		if textNodeHasMark(n, "textStyle") || textNodeHasMark(n, "underline") {
			t.Fatalf("node[%d] (%s) must not emit redundant textStyle/underline marks from Hyperlink/FollowedHyperlink style: %+v", i, w.text, n)
		}
		if textNodeHasMark(n, "bold") != w.bold {
			t.Fatalf("node[%d] (%s) bold = %v, want %v", i, w.text, textNodeHasMark(n, "bold"), w.bold)
		}
	}
}

func TestDocxFieldHyperlinkInstructionVariantsAndNesting(t *testing.T) {
	t.Parallel()

	documentXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPER</w:instrText></w:r>
      <w:r><w:instrText xml:space="preserve">LINK "https://example.com/guide" </w:instrText></w:r>
      <w:r><w:instrText xml:space="preserve">\o "Guide \"Tip\"" \t "_blank" \* MERGEFORMAT </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>SplitInstr</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:p>
    <w:p>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK https://example.org/unquoted \n \m \h </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>Unquoted</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:p>
    <w:p>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK \l "sec_2" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>AnchorOnly</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:p>
    <w:p>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK "https://example.org/page" \l "part1" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>UrlAndAnchor</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:p>
    <w:p>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK "https://outer.example/toc" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>Page </w:t></w:r>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> PAGEREF _Toc1 \h </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>7</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
      <w:r><w:t> Tail</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:p>
    <w:p>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> MERGEFIELD UserName </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>Alice</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
    </w:p>
  </w:body>
</w:document>`

	pkg := buildCustomDocx(t, map[string]string{
		"word/document.xml": documentXML,
	})
	parsed, err := docx.Parse(pkg, docx.ParseOptions{FileName: "field-variants.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)

	nodes := collectKDocTextNodes(parsed.Body)
	want := []struct {
		text string
		href string
	}{
		{text: "SplitInstr", href: "https://example.com/guide"},
		{text: "Unquoted", href: "https://example.org/unquoted"},
		{text: "AnchorOnly", href: "#sec_2"},
		{text: "UrlAndAnchor", href: "https://example.org/page#part1"},
		{text: "Page ", href: "https://outer.example/toc"},
		{text: "7", href: "https://outer.example/toc"},
		{text: " Tail", href: "https://outer.example/toc"},
		{text: "Alice", href: ""},
	}
	if len(nodes) != len(want) {
		raw, _ := json.Marshal(nodes)
		t.Fatalf("expected %d text nodes, got %d: %s", len(want), len(nodes), raw)
	}
	for i, w := range want {
		if nodes[i]["text"] != w.text {
			t.Fatalf("node[%d] text = %v, want %q", i, nodes[i]["text"], w.text)
		}
		gotHref, hasLink := textNodeLinkHref(nodes[i])
		if (w.href != "") != hasLink || gotHref != w.href {
			t.Fatalf("node[%d] (%s) link = (%q, %v), want %q", i, w.text, gotHref, hasLink, w.href)
		}
	}
}

func TestDocxFldSimpleRecursiveHyperlinkAndCaseInsensitiveRels(t *testing.T) {
	t.Parallel()

	stylesXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="character" w:styleId="21">
    <w:name w:val="Hyperlink"/>
    <w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr>
  </w:style>
</w:styles>`

	relsXML := `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://docs.example.com/guide" TargetMode="External"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://docs.example.com/nested" TargetMode="External"/>
</Relationships>`

	documentXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:fldSimple w:instr=' HYPERLINK "https://simple.example.com/page" '>
        <w:r><w:rPr><w:rStyle w:val="21"/></w:rPr><w:t>SimpleLink</w:t></w:r>
      </w:fldSimple>
      <w:fldSimple w:instr=" PAGE ">
        <w:r><w:t>42</w:t></w:r>
      </w:fldSimple>
      <w:hyperlink w:id="wrongLocalId" r:id="rId1" w:anchor="intro">
        <w:r><w:t>WithAnchor</w:t></w:r>
      </w:hyperlink>
      <w:hyperlink r:id="rId2">
        <w:smartTag w:element="tag">
          <w:customXml>
            <w:sdt><w:sdtContent>
              <w:ins w:id="10">
                <w:r><w:rPr><w:rStyle w:val="21"/></w:rPr><w:t>DeepNested</w:t></w:r>
              </w:ins>
            </w:sdtContent></w:sdt>
          </w:customXml>
        </w:smartTag>
      </w:hyperlink>
    </w:p>
  </w:body>
</w:document>`

	pkg := buildCustomDocx(t, map[string]string{
		"word/document.xml":            documentXML,
		"word/styles.xml":              stylesXML,
		"word/_rels/Document.xml.rels": relsXML,
	})
	parsed, err := docx.Parse(pkg, docx.ParseOptions{FileName: "nested-hyperlink.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)

	nodes := collectKDocTextNodes(parsed.Body)
	want := []struct {
		text string
		href string
	}{
		{text: "SimpleLink", href: "https://simple.example.com/page"},
		{text: "42", href: ""},
		{text: "WithAnchor", href: "https://docs.example.com/guide#intro"},
		{text: "DeepNested", href: "https://docs.example.com/nested"},
	}
	if len(nodes) != len(want) {
		raw, _ := json.Marshal(nodes)
		t.Fatalf("expected %d text nodes, got %d: %s", len(want), len(nodes), raw)
	}
	for i, w := range want {
		if nodes[i]["text"] != w.text {
			t.Fatalf("node[%d] text = %v, want %q", i, nodes[i]["text"], w.text)
		}
		gotHref, hasLink := textNodeLinkHref(nodes[i])
		if (w.href != "") != hasLink || gotHref != w.href {
			t.Fatalf("node[%d] (%s) link = (%q, %v), want %q", i, w.text, gotHref, hasLink, w.href)
		}
		if textNodeHasMark(nodes[i], "textStyle") || textNodeHasMark(nodes[i], "underline") {
			t.Fatalf("node[%d] (%s) must not keep redundant Hyperlink styling: %+v", i, w.text, nodes[i])
		}
	}
}

func TestDocxHyperlinkNormalizationAndSecurityWarnings(t *testing.T) {
	t.Parallel()

	relsXML := `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdBadJS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
</Relationships>`

	documentXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:fldSimple w:instr=' HYPERLINK "  HTTPS://Example.COM/a b?q=c d  " '><w:r><w:t>NormHttps</w:t></w:r></w:fldSimple>
      <w:fldSimple w:instr=' HYPERLINK "HTTP://example.org/x" '><w:r><w:t>NormHttp</w:t></w:r></w:fldSimple>
      <w:fldSimple w:instr=' HYPERLINK "MAILTO:User@Example.COM" '><w:r><w:t>NormMailto</w:t></w:r></w:fldSimple>
      <w:fldSimple w:instr=' HYPERLINK "  www.baidu.com/s?wd=hello world  " '><w:r><w:t>NormWww</w:t></w:r></w:fldSimple>
    </w:p>
    <w:p>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK "javascript:alert(1)" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>BadJSField</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
      <w:r><w:fldChar w:fldCharType="begin"/></w:r>
      <w:r><w:instrText xml:space="preserve"> HYPERLINK "file:///etc/passwd" </w:instrText></w:r>
      <w:r><w:fldChar w:fldCharType="separate"/></w:r>
      <w:r><w:t>BadFile</w:t></w:r>
      <w:r><w:fldChar w:fldCharType="end"/></w:r>
      <w:fldSimple w:instr=' HYPERLINK "data:text/html,xss" '><w:r><w:t>BadData</w:t></w:r></w:fldSimple>
      <w:fldSimple w:instr=' HYPERLINK "vbscript:msgbox(1)" '><w:r><w:t>BadVbs</w:t></w:r></w:fldSimple>
      <w:fldSimple w:instr=' HYPERLINK \l "_bad_anchor" '><w:r><w:t>BadAnchor</w:t></w:r></w:fldSimple>
      <w:fldSimple w:instr=' HYPERLINK '><w:r><w:t>EmptyHyperlink</w:t></w:r></w:fldSimple>
      <w:hyperlink r:id="rIdBadJS"><w:r><w:t>BadRelJS</w:t></w:r></w:hyperlink>
      <w:hyperlink r:id="rIdMissing"><w:r><w:t>MissingRel</w:t></w:r></w:hyperlink>
    </w:p>
  </w:body>
</w:document>`

	pkg := buildCustomDocx(t, map[string]string{
		"word/document.xml":            documentXML,
		"word/_rels/document.xml.rels": relsXML,
	})
	parsed, err := docx.Parse(pkg, docx.ParseOptions{FileName: "security-norm.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)

	if !hasDocxWarning(parsed.Warnings, coreapi.ImportWarningLinkTargetUnresolved) {
		t.Fatalf("expected ImportWarningLinkTargetUnresolved warning, got %+v", parsed.Warnings)
	}

	nodes := collectKDocTextNodes(parsed.Body)
	want := []struct {
		text string
		href string
	}{
		{text: "NormHttps", href: "https://Example.COM/a%20b?q=c%20d"},
		{text: "NormHttp", href: "http://example.org/x"},
		{text: "NormMailto", href: "mailto:User@Example.COM"},
		{text: "NormWww", href: "https://www.baidu.com/s?wd=hello%20world"},
		{text: "BadJSField", href: ""},
		{text: "BadFile", href: ""},
		{text: "BadData", href: ""},
		{text: "BadVbs", href: ""},
		{text: "BadAnchor", href: ""},
		{text: "EmptyHyperlink", href: ""},
		{text: "BadRelJS", href: ""},
		{text: "MissingRel", href: ""},
	}
	if len(nodes) != len(want) {
		raw, _ := json.Marshal(nodes)
		t.Fatalf("expected %d text nodes, got %d: %s", len(want), len(nodes), raw)
	}
	for i, w := range want {
		if nodes[i]["text"] != w.text {
			t.Fatalf("node[%d] text = %v, want %q", i, nodes[i]["text"], w.text)
		}
		gotHref, hasLink := textNodeLinkHref(nodes[i])
		if (w.href != "") != hasLink || gotHref != w.href {
			t.Fatalf("node[%d] (%s) link = (%q, %v), want %q", i, w.text, gotHref, hasLink, w.href)
		}
	}

	// Verify each dangerous/unresolved form independently emits ImportWarningLinkTargetUnresolved.
	badCases := []struct {
		name string
		body string
	}{
		{
			name: "javascript_complex_field",
			body: `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "JAVASCRIPT:alert(1)" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Click</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`,
		},
		{
			name: "file_fldSimple",
			body: `<w:fldSimple w:instr=' HYPERLINK "file:///C:/secret.txt" '><w:r><w:t>File</w:t></w:r></w:fldSimple>`,
		},
		{
			name: "data_fldSimple",
			body: `<w:fldSimple w:instr=' HYPERLINK "data:text/plain,hello" '><w:r><w:t>Data</w:t></w:r></w:fldSimple>`,
		},
		{
			name: "missing_rel_hyperlink",
			body: `<w:hyperlink r:id="rIdNonExistent"><w:r><w:t>Broken</w:t></w:r></w:hyperlink>`,
		},
	}
	for _, bc := range badCases {
		t.Run(bc.name, func(t *testing.T) {
			doc := `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>` + bc.body + `</w:p></w:body></w:document>`
			p := buildCustomDocx(t, map[string]string{"word/document.xml": doc})
			res, err := docx.Parse(p, docx.ParseOptions{FileName: bc.name + ".docx"})
			if err != nil {
				t.Fatalf("docx.Parse: %v", err)
			}
			assertDocxValidKDoc(t, res.Body)
			if !hasDocxWarning(res.Warnings, coreapi.ImportWarningLinkTargetUnresolved) {
				t.Fatalf("%s: expected ImportWarningLinkTargetUnresolved, got %+v", bc.name, res.Warnings)
			}
			for _, tn := range collectKDocTextNodes(res.Body) {
				if href, ok := textNodeLinkHref(tn); ok {
					t.Fatalf("%s: unexpected link mark %q on %+v", bc.name, href, tn)
				}
			}
		})
	}
}
