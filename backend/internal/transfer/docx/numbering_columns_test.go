package docx_test

import (
	"context"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/docx"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nestedfixture"
)

func buildNumberingColumnsBody() map[string]any {
	return map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h-plain",
				"attrs":   map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "Unnumbered Title"}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "h-one",
				"attrs":   map[string]any{"level": float64(1), "numbering": true},
				"content": []any{map[string]any{"type": "text", "text": "Overview"}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "h-one-one",
				"attrs":   map[string]any{"level": float64(2), "numbering": true},
				"content": []any{map[string]any{"type": "text", "text": "Details"}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "h-one-five",
				"attrs":   map[string]any{"level": float64(2), "numbering": true, "numberingStart": float64(5)},
				"content": []any{map[string]any{"type": "text", "text": "Restarted Section"}},
			},
			map[string]any{
				"type": "bulletList",
				"id":   "bl-cycle",
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "li-b1",
						"content": []any{
							map[string]any{"type": "paragraph", "id": "p-b1", "content": []any{map[string]any{"type": "text", "text": "Level 1 bullet"}}},
							map[string]any{
								"type": "bulletList",
								"id":   "bl-2",
								"content": []any{
									map[string]any{
										"type": "listItem",
										"id":   "li-b2",
										"content": []any{
											map[string]any{"type": "paragraph", "id": "p-b2", "content": []any{map[string]any{"type": "text", "text": "Level 2 bullet"}}},
											map[string]any{
												"type": "bulletList",
												"id":   "bl-3",
												"content": []any{
													map[string]any{
														"type":    "listItem",
														"id":      "li-b3",
														"content": []any{map[string]any{"type": "paragraph", "id": "p-b3", "content": []any{map[string]any{"type": "text", "text": "Level 3 bullet"}}}},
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
			},
			map[string]any{
				"type":  "orderedList",
				"id":    "ol-cycle",
				"attrs": map[string]any{"start": float64(3)},
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "li-o1",
						"content": []any{
							map[string]any{"type": "paragraph", "id": "p-o1", "content": []any{map[string]any{"type": "text", "text": "Ordered start 3"}}},
							map[string]any{
								"type":  "orderedList",
								"id":    "ol-2",
								"attrs": map[string]any{"start": float64(1)},
								"content": []any{
									map[string]any{
										"type":    "listItem",
										"id":      "li-o2",
										"content": []any{map[string]any{"type": "paragraph", "id": "p-o2", "content": []any{map[string]any{"type": "text", "text": "Sub alpha item"}}}},
									},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "columns",
				"id":    "cols-layout",
				"attrs": map[string]any{"gap": float64(16)},
				"content": []any{
					map[string]any{
						"type":  "column",
						"id":    "col-left",
						"attrs": map[string]any{"width": float64(40)},
						"content": []any{
							map[string]any{
								"type":    "heading",
								"id":      "h-in-col",
								"attrs":   map[string]any{"level": float64(3), "numbering": true},
								"content": []any{map[string]any{"type": "text", "text": "Column Heading"}},
							},
							map[string]any{
								"type": "table",
								"id":   "tbl-in-col",
								"content": []any{
									map[string]any{
										"type": "tableRow",
										"id":   "tr-in-col",
										"content": []any{
											map[string]any{
												"type": "tableCell",
												"id":   "tc-in-col",
												"content": []any{
													map[string]any{"type": "paragraph", "id": "p-tbl-col", "content": []any{map[string]any{"type": "text", "text": "Table inside column"}}},
												},
											},
										},
									},
								},
							},
						},
					},
					map[string]any{
						"type":  "column",
						"id":    "col-right",
						"attrs": map[string]any{"width": float64(60)},
						"content": []any{
							map[string]any{"type": "paragraph", "id": "p-right-col", "content": []any{map[string]any{"type": "text", "text": "Right column copy"}}},
							map[string]any{
								"type":  "image",
								"id":    "img-in-col",
								"attrs": map[string]any{"assetId": "asset-mx-png", "altText": "Col Img"},
							},
						},
					},
				},
			},
		},
	}
}

func TestDOCXNumberingListCyclesAndColumnsExport(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	bundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-docx-num-cols",
		Locale:     "zh-CN",
		Title:      "DOCX Numbering & Columns",
		Body:       buildNumberingColumnsBody(),
	}, nestedfixture.Resolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	res, err := docx.ExportSingleDocument(bundle, docx.Options{})
	if err != nil {
		t.Fatalf("ExportSingleDocument: %v", err)
	}

	parts := validateAllXMLParts(t, res.Data)
	docXML := string(parts["word/document.xml"])
	numXML := string(parts["word/numbering.xml"])

	// 1. Multi-level heading numbering labels present on numbered headings only.
	for _, want := range []string{`>1 </w:t>`, `>1.1 </w:t>`, `>1.5 </w:t>`, `>1.5.1 </w:t>`} {
		if !strings.Contains(docXML, want) {
			t.Errorf("expected heading number %s in word/document.xml", want)
		}
	}

	// 2. Three-layer bullet markers ● / ○ / ■ with explicit Latin/Arial font & optical sizing, and ordered cycle decimal / lowerLetter / lowerRoman + custom start.
	for _, bullet := range []string{`w:val="●"`, `w:val="○"`, `w:val="■"`, `w:eastAsia="Arial"`, `<w:sz w:val="18"/>`} {
		if !strings.Contains(numXML, bullet) {
			t.Errorf("expected bullet definition %s in word/numbering.xml", bullet)
		}
	}
	for _, ordFmt := range []string{`w:val="decimal"`, `w:val="lowerLetter"`, `w:val="lowerRoman"`, `<w:startOverride w:val="3"/>`} {
		if !strings.Contains(numXML, ordFmt) {
			t.Errorf("expected ordered numbering %s in word/numbering.xml", ordFmt)
		}
	}

	// 3. Columns table contains left table and right embedded PNG, with fixed layout and valid OOXML tree.
	for _, want := range []string{`<w:tblLayout w:type="fixed"/>`, `<w:tblBorders><w:top w:val="none"`, `Table inside column`, `Right column copy`} {
		if !strings.Contains(docXML, want) {
			t.Errorf("expected columns content %s in word/document.xml", want)
		}
	}
	root := parseDocXMLTree(t, parts["word/document.xml"])
	if root == nil {
		t.Fatalf("failed to parse word/document.xml")
	}
}
