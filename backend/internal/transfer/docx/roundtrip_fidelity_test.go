package docx_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/docx"
)

func TestDocxMainstreamRoundTripFidelity(t *testing.T) {
	t.Parallel()

	pngBytes := makeTestPNG(400, 200)
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h-1",
				"attrs":   map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "Title One"}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "h-2",
				"attrs":   map[string]any{"level": float64(2)},
				"content": []any{map[string]any{"type": "text", "text": "Section Two"}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "h-6",
				"attrs":   map[string]any{"level": float64(6)},
				"content": []any{map[string]any{"type": "text", "text": "Heading Six"}},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "p-marks",
				"content": []any{
					map[string]any{"type": "text", "text": "Plain "},
					map[string]any{"type": "text", "text": "Bold", "marks": []any{map[string]any{"type": "bold"}}},
					map[string]any{"type": "text", "text": " "},
					map[string]any{"type": "text", "text": "Italic", "marks": []any{map[string]any{"type": "italic"}}},
					map[string]any{"type": "text", "text": " "},
					map[string]any{"type": "text", "text": "Under", "marks": []any{map[string]any{"type": "underline"}}},
					map[string]any{"type": "text", "text": " "},
					map[string]any{"type": "text", "text": "Strike", "marks": []any{map[string]any{"type": "strike"}}},
					map[string]any{"type": "text", "text": " "},
					map[string]any{"type": "text", "text": "code()", "marks": []any{map[string]any{"type": "code"}}},
				},
			},
			map[string]any{
				"type": "bulletList",
				"id":   "bl-1",
				"content": []any{
					map[string]any{
						"type": "listItem", "id": "bli-1",
						"content": []any{
							map[string]any{"type": "paragraph", "id": "blip-1", "content": []any{map[string]any{"type": "text", "text": "Bullet A"}}},
						},
					},
				},
			},
			map[string]any{
				"type":  "orderedList",
				"id":    "ol-default",
				"attrs": map[string]any{"start": float64(1)},
				"content": []any{
					map[string]any{
						"type": "listItem", "id": "oldi-1",
						"content": []any{
							map[string]any{"type": "paragraph", "id": "oldip-1", "content": []any{map[string]any{"type": "text", "text": "Step One"}}},
						},
					},
				},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "p-sep",
				"content": []any{map[string]any{"type": "text", "text": "Separator between lists"}},
			},
			map[string]any{
				"type":  "orderedList",
				"id":    "ol-custom",
				"attrs": map[string]any{"start": float64(3)},
				"content": []any{
					map[string]any{
						"type": "listItem", "id": "olci-1",
						"content": []any{
							map[string]any{"type": "paragraph", "id": "olcip-1", "content": []any{map[string]any{"type": "text", "text": "Item Three"}}},
						},
					},
				},
			},
			map[string]any{
				"type": "taskList",
				"id":   "tl-1",
				"content": []any{
					map[string]any{
						"type": "taskItem", "id": "ti-1", "attrs": map[string]any{"checked": true},
						"content": []any{
							map[string]any{"type": "paragraph", "id": "tip-1", "content": []any{map[string]any{"type": "text", "text": "Done task"}}},
						},
					},
				},
			},
			map[string]any{
				"type": "blockquote",
				"id":   "bq-1",
				"content": []any{
					map[string]any{"type": "paragraph", "id": "bqp-1", "content": []any{map[string]any{"type": "text", "text": "Quoted text"}}},
				},
			},
			map[string]any{
				"type":  "callout",
				"id":    "co-1",
				"attrs": map[string]any{"kind": "info"},
				"content": []any{
					map[string]any{"type": "paragraph", "id": "cop-1", "content": []any{map[string]any{"type": "text", "text": "Helpful note"}}},
				},
			},
			map[string]any{
				"type":    "codeBlock",
				"id":      "cb-1",
				"attrs":   map[string]any{"language": "go"},
				"content": []any{map[string]any{"type": "text", "text": "fmt.Println(\"hi\")"}},
			},
			// Default table: must NOT materialize borderStyle/borderColor/colwidth/header #F1F5F9.
			map[string]any{
				"type": "table",
				"id":   "tbl-default",
				"content": []any{
					map[string]any{
						"type": "tableRow", "id": "dtr-1",
						"content": []any{
							map[string]any{"type": "tableHeader", "id": "dth-1", "content": []any{map[string]any{"type": "paragraph", "id": "dthp-1", "content": []any{map[string]any{"type": "text", "text": "Col A"}}}}},
							map[string]any{"type": "tableHeader", "id": "dth-2", "content": []any{map[string]any{"type": "paragraph", "id": "dthp-2", "content": []any{map[string]any{"type": "text", "text": "Col B"}}}}},
						},
					},
					map[string]any{
						"type": "tableRow", "id": "dtr-2",
						"content": []any{
							map[string]any{"type": "tableCell", "id": "dtd-1", "content": []any{map[string]any{"type": "paragraph", "id": "dtdp-1", "content": []any{map[string]any{"type": "text", "text": "V1"}}}}},
							map[string]any{"type": "tableCell", "id": "dtd-2", "content": []any{map[string]any{"type": "paragraph", "id": "dtdp-2", "content": []any{map[string]any{"type": "text", "text": "V2"}}}}},
						},
					},
				},
			},
			// Custom table: custom border, custom header fill, custom narrow colwidth must survive.
			map[string]any{
				"type":  "table",
				"id":    "tbl-custom",
				"attrs": map[string]any{"borderStyle": "dashed", "borderWidth": float64(2), "borderColor": "#DC2626"},
				"content": []any{
					map[string]any{
						"type": "tableRow", "id": "ctr-1",
						"content": []any{
							map[string]any{"type": "tableHeader", "id": "cth-1", "attrs": map[string]any{"backgroundColor": "#3B82F6", "colwidth": []any{float64(120)}}, "content": []any{map[string]any{"type": "paragraph", "id": "cthp-1", "content": []any{map[string]any{"type": "text", "text": "Custom A"}}}}},
							map[string]any{"type": "tableHeader", "id": "cth-2", "attrs": map[string]any{"colwidth": []any{float64(180)}}, "content": []any{map[string]any{"type": "paragraph", "id": "cthp-2", "content": []any{map[string]any{"type": "text", "text": "Custom B"}}}}},
						},
					},
				},
			},
			// Centered adaptive image (no width/height).
			map[string]any{
				"type":  "image",
				"id":    "img-adaptive",
				"attrs": map[string]any{"assetId": "asset-png", "align": "center"},
			},
			// Proportionally resized image (width only, height omitted).
			map[string]any{
				"type":  "image",
				"id":    "img-resized",
				"attrs": map[string]any{"assetId": "asset-png", "align": "right", "width": float64(200)},
			},
			map[string]any{
				"type": "divider",
				"id":   "div-1",
			},
			map[string]any{
				"type":  "mathBlock",
				"id":    "math-1",
				"attrs": map[string]any{"latex": `\frac{a+b}{c}`, "align": "center"},
			},
		},
	}

	resolver := transfer.FuncResolver{
		Asset: func(_ context.Context, assetID string) (*transfer.ExportAsset, error) {
			return &transfer.ExportAsset{
				AssetID: assetID, Filename: "sample.png", MediaType: "image/png", ByteSize: int64(len(pngBytes)), Data: pngBytes,
			}, nil
		},
	}
	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-fidelity", Locale: "zh-CN", Title: "Fidelity", Body: body,
	}, resolver)
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}
	exp, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}

	parsed, err := docx.Parse(exp.Data, docx.ParseOptions{FileName: "Fidelity.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)

	blocks := parsed.Body["content"].([]any)
	// Headings H1, H2, H6 must NOT inherit style-level bold.
	for _, wantLevel := range []float64{1, 2, 6} {
		found := false
		for _, item := range blocks {
			m := item.(map[string]any)
			if m["type"] != "heading" {
				continue
			}
			attrs := m["attrs"].(map[string]any)
			if attrs["level"] != wantLevel {
				continue
			}
			found = true
			for _, inl := range m["content"].([]any) {
				if textNodeHasMark(inl.(map[string]any), "bold") {
					raw, _ := json.Marshal(m)
					t.Fatalf("heading level %v unexpectedly inherited bold mark: %s", wantLevel, raw)
				}
			}
		}
		if !found {
			t.Fatalf("missing heading level %v in parsed output", wantLevel)
		}
	}

	// Default orderedList keeps required start=1 attr; custom orderedList keeps start=3.
	var sawDefaultOL, sawCustomOL bool
	for _, item := range blocks {
		m := item.(map[string]any)
		if m["type"] != "orderedList" {
			continue
		}
		attrs, hasAttrs := m["attrs"].(map[string]any)
		if !hasAttrs {
			t.Fatalf("orderedList missing required attrs: %+v", m)
		}
		if attrs["start"] == float64(1) {
			sawDefaultOL = true
		} else if attrs["start"] == float64(3) {
			sawCustomOL = true
		}
	}
	if !sawDefaultOL || !sawCustomOL {
		t.Fatalf("expected default orderedList start=1 and custom start=3 (default=%v custom=%v)", sawDefaultOL, sawCustomOL)
	}

	// Inspect tables.
	var tables []map[string]any
	for _, item := range blocks {
		m := item.(map[string]any)
		if m["type"] == "table" {
			tables = append(tables, m)
		}
	}
	if len(tables) != 2 {
		t.Fatalf("expected 2 tables, got %d", len(tables))
	}
	// Default table has no explicit border attrs, no colwidth, no #F1F5F9 header fill.
	defaultTbl := tables[0]
	if attrs, ok := defaultTbl["attrs"].(map[string]any); ok && len(attrs) > 0 {
		t.Fatalf("default table unexpectedly materialized attrs: %+v", attrs)
	}
	for _, rowRaw := range defaultTbl["content"].([]any) {
		row := rowRaw.(map[string]any)
		for _, cellRaw := range row["content"].([]any) {
			cell := cellRaw.(map[string]any)
			if attrs, ok := cell["attrs"].(map[string]any); ok {
				if _, hasBG := attrs["backgroundColor"]; hasBG {
					t.Fatalf("default table cell unexpectedly materialized backgroundColor: %+v", cell)
				}
				if _, hasCW := attrs["colwidth"]; hasCW {
					t.Fatalf("default table cell unexpectedly materialized colwidth: %+v", cell)
				}
			}
		}
	}
	// Custom table preserves dashed red border, custom header backgroundColor, and colwidth.
	customTbl := tables[1]
	customAttrs := customTbl["attrs"].(map[string]any)
	if customAttrs["borderStyle"] != "dashed" || customAttrs["borderColor"] != "#DC2626" {
		t.Fatalf("custom table lost border attrs: %+v", customAttrs)
	}
	customFirstCell := customTbl["content"].([]any)[0].(map[string]any)["content"].([]any)[0].(map[string]any)
	customCellAttrs := customFirstCell["attrs"].(map[string]any)
	if customCellAttrs["backgroundColor"] != "#3B82F6" {
		t.Fatalf("custom table header lost backgroundColor: %+v", customCellAttrs)
	}
	if cw, ok := customCellAttrs["colwidth"].([]any); !ok || len(cw) != 1 || cw[0] != float64(120) {
		t.Fatalf("custom table header lost colwidth=120: %+v", customCellAttrs)
	}

	// Inspect images.
	var imgs []map[string]any
	for _, item := range blocks {
		m := item.(map[string]any)
		if m["type"] == "image" {
			imgs = append(imgs, m)
		}
	}
	if len(imgs) != 2 {
		t.Fatalf("expected 2 images, got %d", len(imgs))
	}
	img0 := imgs[0]["attrs"].(map[string]any)
	if img0["align"] != "center" {
		t.Fatalf("adaptive image lost center align: %+v", img0)
	}
	if _, hasW := img0["width"]; hasW {
		t.Fatalf("adaptive image unexpectedly materialized width: %+v", img0)
	}
	if _, hasH := img0["height"]; hasH {
		t.Fatalf("adaptive image unexpectedly materialized height: %+v", img0)
	}
	img1 := imgs[1]["attrs"].(map[string]any)
	if img1["align"] != "right" || img1["width"] != float64(200) {
		t.Fatalf("resized image lost align/width: %+v", img1)
	}
	if _, hasH := img1["height"]; hasH {
		t.Fatalf("proportionally resized image unexpectedly materialized height: %+v", img1)
	}
}

func TestDocxSimulatedWordClientSaveNormalization(t *testing.T) {
	t.Parallel()

	stylesXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:sz w:val="22"/><w:color w:val="1F2937"/></w:rPr></w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:sz w:val="21"/><w:color w:val="1F2937"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="44"/><w:color w:val="111827"/></w:rPr>
  </w:style>
  <w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/></w:style>
  <w:style w:type="table" w:styleId="DocFabricTable"><w:name w:val="DocFabric Table"/><w:basedOn w:val="TableNormal"/></w:style>
</w:styles>`

	documentXML := `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p w:rsidR="00AA11BB">
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r w:rsidR="00AA11BB"><w:t>概</w:t></w:r>
      <w:bookmarkStart w:id="1" w:name="_GoBack"/><w:bookmarkEnd w:id="1"/>
      <w:r w:rsidR="00CC22DD"><w:t>览</w:t></w:r>
    </w:p>
    <w:p w:rsidR="00AA11BB">
      <w:r w:rsidR="00AA11BB"><w:rPr><w:sz w:val="21"/><w:color w:val="1F2937"/></w:rPr><w:t>这是</w:t></w:r>
      <w:r w:rsidR="00BB11CC"><w:rPr><w:sz w:val="21"/><w:color w:val="1F2937"/></w:rPr><w:t>被拆分的</w:t></w:r>
      <w:r w:rsidR="00CC11DD"><w:rPr><w:sz w:val="22"/><w:color w:val="1F2937"/></w:rPr><w:t>段落</w:t></w:r>
      <w:r w:rsidR="00DD11EE"><w:rPr><w:b/><w:sz w:val="21"/><w:color w:val="1F2937"/></w:rPr><w:t>加</w:t></w:r>
      <w:r w:rsidR="00EE11FF"><w:rPr><w:b/><w:sz w:val="21"/><w:color w:val="1F2937"/></w:rPr><w:t>粗</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblStyle w:val="DocFabricTable"/>
        <w:tblW w:w="9028" w:type="dxa"/>
        <w:tblBorders>
          <w:top w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
          <w:left w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
          <w:bottom w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
          <w:right w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
        </w:tblBorders>
      </w:tblPr>
      <w:tblGrid><w:gridCol w:w="4514"/><w:gridCol w:w="4514"/></w:tblGrid>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/></w:tcPr><w:p><w:r><w:t>列1</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/></w:tcPr><w:p><w:r><w:t>列2</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`

	pkg := buildCustomDocx(t, map[string]string{
		"word/document.xml": documentXML,
		"word/styles.xml":   stylesXML,
	})
	parsed, err := docx.Parse(pkg, docx.ParseOptions{FileName: "word-saved.docx"})
	if err != nil {
		t.Fatalf("docx.Parse: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)

	blocks := parsed.Body["content"].([]any)
	if len(blocks) != 3 {
		raw, _ := json.Marshal(blocks)
		t.Fatalf("expected 3 blocks, got %d: %s", len(blocks), raw)
	}

	// Heading coalesced & no bold mark.
	h := blocks[0].(map[string]any)
	hContent := h["content"].([]any)
	if len(hContent) != 1 || hContent[0].(map[string]any)["text"] != "概览" {
		t.Fatalf("expected coalesced heading text '概览', got %+v", hContent)
	}
	if textNodeHasMark(hContent[0].(map[string]any), "bold") {
		t.Fatalf("heading must not inherit bold mark: %+v", hContent)
	}

	// Paragraph coalesced into 2 nodes (plain + bold), zero textStyle marks.
	p := blocks[1].(map[string]any)
	pContent := p["content"].([]any)
	if len(pContent) != 2 {
		raw, _ := json.Marshal(pContent)
		t.Fatalf("expected 2 coalesced text nodes, got %d: %s", len(pContent), raw)
	}
	first := pContent[0].(map[string]any)
	second := pContent[1].(map[string]any)
	if first["text"] != "这是被拆分的段落" || textNodeHasMark(first, "textStyle") || textNodeHasMark(first, "bold") {
		t.Fatalf("unexpected first text node: %+v", first)
	}
	if second["text"] != "加粗" || !textNodeHasMark(second, "bold") || textNodeHasMark(second, "textStyle") {
		t.Fatalf("unexpected second text node: %+v", second)
	}

	// Materialized DocFabricTable defaults stripped.
	tbl := blocks[2].(map[string]any)
	if attrs, ok := tbl["attrs"].(map[string]any); ok && len(attrs) > 0 {
		t.Fatalf("expected default table attrs stripped, got %+v", attrs)
	}
	for _, cellRaw := range tbl["content"].([]any)[0].(map[string]any)["content"].([]any) {
		cell := cellRaw.(map[string]any)
		if attrs, ok := cell["attrs"].(map[string]any); ok && len(attrs) > 0 {
			raw, _ := json.Marshal(cell)
			t.Fatalf("expected materialized default header attrs stripped: %s", strings.TrimSpace(string(raw)))
		}
	}
}
