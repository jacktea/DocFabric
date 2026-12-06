package docx_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"io"
	"strconv"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/docx"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nestedfixture"
)

type xmlElem struct {
	Local    string
	Attrs    map[string]string
	Children []*xmlElem
}

func parseDocXMLTree(t *testing.T, data []byte) *xmlElem {
	t.Helper()
	dec := xml.NewDecoder(bytes.NewReader(data))
	var stack []*xmlElem
	var root *xmlElem
	for {
		tok, err := dec.Token()
		if err != nil {
			if err == io.EOF {
				break
			}
			t.Fatalf("xml decode error: %v", err)
		}
		switch el := tok.(type) {
		case xml.StartElement:
			node := &xmlElem{
				Local: el.Name.Local,
				Attrs: make(map[string]string, len(el.Attr)),
			}
			for _, a := range el.Attr {
				node.Attrs[a.Name.Local] = a.Value
			}
			if len(stack) > 0 {
				parent := stack[len(stack)-1]
				parent.Children = append(parent.Children, node)
			} else {
				root = node
			}
			stack = append(stack, node)
		case xml.EndElement:
			if len(stack) > 0 {
				stack = stack[:len(stack)-1]
			}
		}
	}
	return root
}

func (n *xmlElem) child(local string) *xmlElem {
	for _, ch := range n.Children {
		if ch.Local == local {
			return ch
		}
	}
	return nil
}

func (n *xmlElem) findAll(local string) []*xmlElem {
	var out []*xmlElem
	var walk func(*xmlElem)
	walk = func(cur *xmlElem) {
		if cur == nil {
			return
		}
		if cur.Local == local {
			out = append(out, cur)
		}
		for _, ch := range cur.Children {
			walk(ch)
		}
	}
	walk(n)
	return out
}

func TestDocxNestedMatrixOOXMLInvariantsAndWidthBounds(t *testing.T) {
	t.Parallel()

	bundle, err := transfer.BuildSingleDocumentBundle(context.Background(), &transfer.DocumentContent{
		DocumentID: "doc-mx-docx",
		Locale:     "zh-CN",
		Title:      "Nested Matrix DOCX",
		Body:       nestedfixture.MatrixDocumentBody(),
	}, nestedfixture.Resolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	res, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}
	parts := validateAllXMLParts(t, res.Data)
	root := parseDocXMLTree(t, parts["word/document.xml"])

	allTC := root.findAll("tc")
	if len(allTC) == 0 {
		t.Fatalf("expected <w:tc> elements in exported DOCX")
	}

	checkedNestedWidths := 0
	checkedNestedExtents := 0

	for idx, tc := range allTC {
		// Invariant 1: Every <w:tc> MUST end with <w:p> (never <w:tbl> or empty).
		if len(tc.Children) == 0 {
			t.Fatalf("tc[%d] is empty; OOXML requires at least one <w:p>", idx)
		}
		last := tc.Children[len(tc.Children)-1]
		if last.Local != "p" {
			t.Fatalf("tc[%d] ends with <%s> instead of <w:p> (OOXML violation)", idx, last.Local)
		}

		// Parse tcW width in twips.
		tcWidthTwips := 0
		if tcPr := tc.child("tcPr"); tcPr != nil {
			if tcW := tcPr.child("tcW"); tcW != nil {
				if w, err := strconv.Atoi(tcW.Attrs["w"]); err == nil {
					tcWidthTwips = w
				}
			}
		}
		if tcWidthTwips <= 0 {
			continue
		}

		// Invariant 2: Any nested <w:tbl> (callout / codeBlock / nested table) inside <w:tc>
		// must have tblW + tblInd <= tcWidthTwips.
		for _, ch := range tc.Children {
			if ch.Local == "tbl" {
				if tblPr := ch.child("tblPr"); tblPr != nil {
					nestedW := 0
					nestedInd := 0
					if tw := tblPr.child("tblW"); tw != nil {
						nestedW, _ = strconv.Atoi(tw.Attrs["w"])
					}
					if ti := tblPr.child("tblInd"); ti != nil {
						nestedInd, _ = strconv.Atoi(ti.Attrs["w"])
					}
					checkedNestedWidths++
					if nestedW > tcWidthTwips {
						t.Fatalf("tc[%d] nested tblW (%d) exceeds tcWidth (%d)", idx, nestedW, tcWidthTwips)
					}
					if nestedW+nestedInd > tcWidthTwips {
						t.Fatalf("tc[%d] nested tblW+tblInd (%d+%d) exceeds tcWidth (%d)", idx, nestedW, nestedInd, tcWidthTwips)
					}
				}
			}
		}

		// Invariant 3: Any <wp:extent> (image / drawingBlock) inside <w:tc>
		// must have cx <= tcWidthTwips * 635 EMU.
		maxEMU := int64(tcWidthTwips) * 635
		for _, ext := range tc.findAll("extent") {
			cx, err := strconv.ParseInt(ext.Attrs["cx"], 10, 64)
			if err != nil {
				continue
			}
			checkedNestedExtents++
			if cx > maxEMU {
				t.Fatalf("tc[%d] embedded drawing cx (%d EMU) exceeds tcWidth (%d EMU / %d twips)", idx, cx, maxEMU, tcWidthTwips)
			}
		}
	}

	if checkedNestedWidths == 0 {
		t.Fatalf("expected nested <w:tbl> inside <w:tc> to verify widths")
	}
	if checkedNestedExtents == 0 {
		t.Fatalf("expected embedded <wp:extent> inside <w:tc> to verify widths")
	}

	// Verify round-trip Parse of the exported nested matrix DOCX passes kdoc.Validate.
	parsed, err := docx.Parse(res.Data, docx.ParseOptions{FileName: "nested-matrix.docx"})
	if err != nil {
		t.Fatalf("docx.Parse(nested-matrix): %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)
}

func TestDocxParseFlattensExternalNestedTablesPreservingTextAndImages(t *testing.T) {
	t.Parallel()

	pngBytes := makeTestPNG(64, 48)
	docXML := `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    <w:tbl>
      <w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>
      <w:tr>
        <w:tc>
          <w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>
          <w:p><w:r><w:t>Outer Cell Intro</w:t></w:r></w:p>
          <w:tbl>
            <w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>
            <w:tr>
              <w:tc>
                <w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>
                <w:p><w:r><w:t>Inner Table Text</w:t></w:r></w:p>
              </w:tc>
              <w:tc>
                <w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>
                <w:p>
                  <w:r>
                    <w:drawing>
                      <wp:inline>
                        <wp:extent cx="609600" cy="457200"/>
                        <wp:docPr id="1" name="InnerImg" descr="Inner Table Photo"/>
                        <a:graphic>
                          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                            <pic:pic>
                              <pic:nvPicPr><pic:cNvPr id="1" name="InnerImg"/><pic:cNvPicPr/></pic:nvPicPr>
                              <pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill>
                              <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="609600" cy="457200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
                            </pic:pic>
                          </a:graphicData>
                        </a:graphic>
                      </wp:inline>
                    </w:drawing>
                  </w:r>
                </w:p>
              </w:tc>
            </w:tr>
          </w:tbl>
          <w:p/>
        </w:tc>
        <w:tc>
          <w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>
          <w:p><w:r><w:t>Sibling Outer Cell</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr/>
  </w:body>
</w:document>`

	relsXML := `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/inner.png"/>
</Relationships>`

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, data := range map[string][]byte{
		"[Content_Types].xml":          []byte(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>`),
		"_rels/.rels":                  []byte(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
		"word/document.xml":            []byte(docXML),
		"word/_rels/document.xml.rels": []byte(relsXML),
		"word/media/inner.png":         pngBytes,
	} {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}

	parsed, err := docx.Parse(buf.Bytes(), docx.ParseOptions{FileName: "nested-external.docx"})
	if err != nil {
		t.Fatalf("docx.Parse failed on external nested table: %v", err)
	}
	assertDocxValidKDoc(t, parsed.Body)

	if !hasDocxWarning(parsed.Warnings, coreapi.ImportWarningTableMergedCellsFlattened) {
		t.Fatalf("expected table_merged_cells_flattened warning, got %+v", parsed.Warnings)
	}

	raw, _ := json.Marshal(parsed.Body)
	s := string(raw)
	for _, want := range []string{"Outer Cell Intro", "Inner Table Text", "Sibling Outer Cell", "Inner Table Photo"} {
		if !strings.Contains(s, want) {
			t.Fatalf("flattened KDoc lost %q:\n%s", want, s)
		}
	}
	if len(parsed.Images) != 1 {
		t.Fatalf("expected 1 preserved image from flattened nested table, got %d", len(parsed.Images))
	}
}
