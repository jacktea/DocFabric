package kdoc

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestExtractIndexCoversAll23BlockTypesAndNestedMetadata(t *testing.T) {
	doc := Document{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			Block{
				"type":  "heading",
				"id":    "h1",
				"attrs": map[string]any{"level": float64(1)},
				"content": []any{
					map[string]any{"type": "text", "text": "Intro "},
					map[string]any{
						"type": "text",
						"text": "Linked",
						"marks": []any{
							map[string]any{
								"type":  "documentLink",
								"attrs": map[string]any{"occurrenceId": "occ_1", "documentId": "doc_target", "blockId": "blk_9"},
							},
						},
					},
					map[string]any{
						"type": "text",
						"text": " Guide",
						"marks": []any{
							map[string]any{"type": "bold"},
							map[string]any{
								"type":  "documentLink",
								"attrs": map[string]any{"occurrenceId": "occ_1", "documentId": "doc_target", "blockId": "blk_9"},
							},
						},
					},
				},
			},
			Block{
				"type": "paragraph",
				"id":   "p1",
				"content": []any{
					map[string]any{"type": "text", "text": "Line 1"},
					map[string]any{"type": "hardBreak"},
					map[string]any{"type": "text", "text": "Line 2 "},
					map[string]any{"type": "mention", "attrs": map[string]any{"userId": "u_42"}},
					map[string]any{"type": "inlineMath", "attrs": map[string]any{"latex": "x+1"}},
				},
			},
			Block{
				"type": "blockquote",
				"id":   "bq1",
				"content": []any{
					Block{"type": "paragraph", "id": "bq_p1", "content": []any{map[string]any{"type": "text", "text": "Quoted"}}},
				},
			},
			Block{
				"type":  "codeBlock",
				"id":    "code1",
				"attrs": map[string]any{"language": "go"},
				"content": []any{
					map[string]any{"type": "text", "text": "fmt.Println(1)"},
					map[string]any{"type": "text", "text": "fmt.Println(2)"},
				},
			},
			Block{"type": "divider", "id": "div1"},
			Block{
				"type": "bulletList",
				"id":   "bl1",
				"content": []any{
					Block{"type": "listItem", "id": "li1", "content": []any{
						Block{"type": "paragraph", "id": "li_p1", "content": []any{map[string]any{"type": "text", "text": "Bullet"}}},
					}},
				},
			},
			Block{
				"type":  "orderedList",
				"id":    "ol1",
				"attrs": map[string]any{"start": float64(1)},
				"content": []any{
					Block{"type": "listItem", "id": "li2", "content": []any{
						Block{"type": "paragraph", "id": "li_p2", "content": []any{map[string]any{"type": "text", "text": "Ordered"}}},
					}},
				},
			},
			Block{
				"type": "taskList",
				"id":   "tl1",
				"content": []any{
					Block{"type": "taskItem", "id": "ti1", "attrs": map[string]any{"checked": false}, "content": []any{
						Block{"type": "paragraph", "id": "ti_p1", "content": []any{map[string]any{"type": "text", "text": "Task"}}},
					}},
				},
			},
			Block{"type": "image", "id": "img1", "attrs": map[string]any{"assetId": "ast_img", "altText": "Diagram"}},
			Block{"type": "attachment", "id": "att1", "attrs": map[string]any{"assetId": "ast_att"}},
			Block{
				"type": "table",
				"id":   "tbl1",
				"content": []any{
					Block{"type": "tableRow", "id": "tr1", "content": []any{
						Block{"type": "tableHeader", "id": "th1", "content": []any{
							Block{"type": "paragraph", "id": "th_p1", "content": []any{map[string]any{"type": "text", "text": "Header"}}},
						}},
						Block{"type": "tableCell", "id": "tc1", "content": []any{
							Block{"type": "image", "id": "img_dup", "attrs": map[string]any{"assetId": "ast_img", "altText": ""}},
							Block{"type": "paragraph", "id": "tc_p1", "content": []any{
								map[string]any{"type": "text", "text": "Cell", "marks": []any{
									map[string]any{"type": "documentLink", "attrs": map[string]any{"occurrenceId": "occ_2", "documentId": "doc_nested"}},
								}},
							}},
						}},
					}},
				},
			},
			Block{
				"type":  "callout",
				"id":    "call1",
				"attrs": map[string]any{"kind": "info"},
				"content": []any{
					Block{"type": "attachment", "id": "att_nested", "attrs": map[string]any{"assetId": "ast_att_2"}},
					Block{"type": "paragraph", "id": "call_p1", "content": []any{map[string]any{"type": "text", "text": "Notice"}}},
				},
			},
			Block{
				"type": "steps",
				"id":   "steps1",
				"content": []any{
					Block{"type": "step", "id": "step1", "content": []any{
						Block{"type": "paragraph", "id": "step_p1", "content": []any{map[string]any{"type": "text", "text": "Step one"}}},
					}},
				},
			},
			Block{
				"type": "tabs",
				"id":   "tabs1",
				"content": []any{
					Block{"type": "tab", "id": "tab1", "attrs": map[string]any{"label": "Linux"}, "content": []any{
						Block{"type": "paragraph", "id": "tab_p1", "content": []any{map[string]any{"type": "text", "text": "apt install"}}},
					}},
				},
			},
			Block{
				"type":  "details",
				"id":    "det1",
				"attrs": map[string]any{"summary": "FAQ"},
				"content": []any{
					Block{"type": "paragraph", "id": "det_p1", "content": []any{map[string]any{"type": "text", "text": "Answer"}}},
				},
			},
			Block{"type": "snippetRef", "id": "sn1", "attrs": map[string]any{"snippetId": "snip_1", "revision": float64(1)}},
			Block{"type": "documentRef", "id": "dr1", "attrs": map[string]any{"documentId": "doc_ref", "blockId": "blk_ref"}},
			Block{"type": "apiRef", "id": "api1", "attrs": map[string]any{"apiDefinitionId": "api_1", "operationId": "getItem"}},
			Block{"type": "embed", "id": "emb1", "attrs": map[string]any{"provider": "youtube", "resourceId": "dQw4w9WgXcQ"}},
			Block{"type": "mathBlock", "id": "math1", "attrs": map[string]any{"latex": "E=mc^2"}},
			Block{"type": "mermaidBlock", "id": "mmd1", "attrs": map[string]any{"code": "graph TD\nA-->B"}},
			Block{"type": "drawingBlock", "id": "drw1", "attrs": map[string]any{"drawingId": "drw_a", "version": float64(2), "title": "Topology"}},
			Block{
				"type": "columns",
				"id":   "cols1",
				"content": []any{
					Block{"type": "column", "id": "col1", "content": []any{
						Block{"type": "paragraph", "id": "col_p1", "content": []any{map[string]any{"type": "text", "text": "Left"}}},
					}},
					Block{"type": "column", "id": "col2", "content": []any{
						Block{"type": "drawingBlock", "id": "drw_dup", "attrs": map[string]any{"drawingId": "drw_a", "version": float64(2), "title": ""}},
						Block{"type": "paragraph", "id": "col_p2", "content": []any{map[string]any{"type": "text", "text": "Right"}}},
					}},
				},
			},
		},
	}

	if verdict, issues := NewFormal().Validate(doc); verdict != VerdictValid {
		t.Fatalf("fixture document must be valid KDoc V1: %v", issues)
	}

	idx := ExtractIndexWithOptions(doc, ExtractOptions{
		DrawingTexts: map[string]string{"drw_a:2": "Gateway Queue"},
	})

	wantHeadings := []HeadingItem{{BlockID: "h1", Level: 1, Text: "Intro Linked Guide"}}
	if !reflect.DeepEqual(idx.Headings, wantHeadings) {
		t.Fatalf("Headings = %+v, want %+v", idx.Headings, wantHeadings)
	}

	wantLinks := []DocumentLinkRef{
		{OccurrenceID: "occ_1", SourceBlockID: "h1", DocumentID: "doc_target", BlockID: "blk_9"},
		{OccurrenceID: "occ_2", SourceBlockID: "tc_p1", DocumentID: "doc_nested", BlockID: ""},
	}
	if !reflect.DeepEqual(idx.DocLinks, wantLinks) {
		t.Fatalf("DocLinks = %+v, want %+v", idx.DocLinks, wantLinks)
	}

	wantAssets := []string{"ast_img", "ast_att", "ast_att_2"}
	if !reflect.DeepEqual(idx.AssetIDs, wantAssets) {
		t.Fatalf("AssetIDs = %+v, want %+v", idx.AssetIDs, wantAssets)
	}

	wantDrawings := []DrawingRef{{DrawingID: "drw_a", Version: 2}}
	if !reflect.DeepEqual(idx.DrawingRefs, wantDrawings) {
		t.Fatalf("DrawingRefs = %+v, want %+v", idx.DrawingRefs, wantDrawings)
	}

	topByBlock := map[string]string{}
	textByBlock := map[string]string{}
	for _, b := range idx.Blocks {
		topByBlock[b.BlockID] = b.TopLevelBlockID
		textByBlock[b.BlockID] = b.Text
	}
	wantTops := map[string]string{
		"h1":      "h1",
		"bq_p1":   "bq1",
		"li_p1":   "bl1",
		"li_p2":   "ol1",
		"ti_p1":   "tl1",
		"th_p1":   "tbl1",
		"tc_p1":   "tbl1",
		"call_p1": "call1",
		"step_p1": "steps1",
		"tab1":    "tabs1",
		"tab_p1":  "tabs1",
		"det1":    "det1",
		"det_p1":  "det1",
		"col_p1":  "cols1",
		"col_p2":  "cols1",
		"drw1":    "drw1",
		"drw_dup": "cols1",
	}
	for id, wantTop := range wantTops {
		if got := topByBlock[id]; got != wantTop {
			t.Errorf("block %q TopLevelBlockID = %q, want %q", id, got, wantTop)
		}
	}
	if textByBlock["drw1"] != "Topology\nGateway Queue" {
		t.Errorf("drw1 text = %q, want Topology\\nGateway Queue", textByBlock["drw1"])
	}
	if textByBlock["code1"] != "fmt.Println(1)\nfmt.Println(2)" {
		t.Errorf("code1 text = %q", textByBlock["code1"])
	}
	if textByBlock["p1"] != "Line 1\nLine 2 x+1" {
		t.Errorf("p1 text = %q", textByBlock["p1"])
	}
}

func TestExtractIndexEmptyNilAndNumericVariants(t *testing.T) {
	empty := ExtractIndex(nil)
	if empty.PlainText != "" || len(empty.Blocks) != 0 || empty.Blocks == nil || empty.Headings == nil || empty.DocLinks == nil || empty.AssetIDs == nil || empty.DrawingRefs == nil {
		t.Fatalf("expected empty non-nil slices for nil doc, got %+v", empty)
	}
	doc := Document{
		"schema": "kdoc", "version": 1, "type": "document",
		"content": []any{
			Block{"type": "heading", "id": "h_int", "attrs": map[string]any{"level": 3}, "content": []any{map[string]any{"type": "text", "text": "Int"}}},
			Block{"type": "heading", "id": "h_num", "attrs": map[string]any{"level": json.Number("4")}, "content": []any{map[string]any{"type": "text", "text": "Num"}}},
			Block{"type": "drawingBlock", "id": "d_int64", "attrs": map[string]any{"drawingId": "drw_i", "version": int64(5)}},
			Block{"type": "drawingBlock", "id": "d_num", "attrs": map[string]any{"drawingId": "drw_n", "version": json.Number("7")}},
		},
	}
	idx := ExtractIndex(doc)
	if len(idx.Headings) != 2 || idx.Headings[0].Level != 3 || idx.Headings[1].Level != 4 {
		t.Fatalf("unexpected headings: %+v", idx.Headings)
	}
	wantDrawings := []DrawingRef{{DrawingID: "drw_i", Version: 5}, {DrawingID: "drw_n", Version: 7}}
	if !reflect.DeepEqual(idx.DrawingRefs, wantDrawings) {
		t.Fatalf("unexpected drawings: %+v", idx.DrawingRefs)
	}
}

func TestExtractIndexSectionAndDocumentInclude(t *testing.T) {
	doc := Document{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			Block{
				"type": "section",
				"id":   "sec_1",
				"content": []any{
					Block{
						"type":    "heading",
						"id":      "sec_h1",
						"attrs":   map[string]any{"level": float64(2)},
						"content": []any{map[string]any{"type": "text", "text": "Requirement Title"}},
					},
					Block{
						"type":    "paragraph",
						"id":      "sec_p1",
						"content": []any{map[string]any{"type": "text", "text": "Requirement body"}},
					},
					Block{
						"type":  "callout",
						"id":    "sec_call",
						"attrs": map[string]any{"kind": "info"},
						"content": []any{
							Block{
								"type":    "paragraph",
								"id":      "sec_call_p",
								"content": []any{map[string]any{"type": "text", "text": "Nested note"}},
							},
						},
					},
					Block{
						"type":  "documentInclude",
						"id":    "sec_inc",
						"attrs": map[string]any{"documentId": "doc_mod_1", "revision": float64(3), "headingOffset": float64(1)},
					},
				},
			},
			Block{
				"type":  "documentInclude",
				"id":    "top_inc",
				"attrs": map[string]any{"documentId": "doc_mod_2"},
			},
		},
	}

	if verdict, issues := NewFormal().Validate(doc); verdict != VerdictValid {
		t.Fatalf("fixture document must be valid KDoc V1: %v", issues)
	}

	idx := ExtractIndex(doc)
	wantHeadings := []HeadingItem{{BlockID: "sec_h1", Level: 2, Text: "Requirement Title"}}
	if !reflect.DeepEqual(idx.Headings, wantHeadings) {
		t.Fatalf("Headings = %+v, want %+v", idx.Headings, wantHeadings)
	}
	if len(idx.DocLinks) != 0 || len(idx.AssetIDs) != 0 || len(idx.DrawingRefs) != 0 {
		t.Fatalf("documentInclude must not emit links/assets/drawings: %+v", idx)
	}
	if idx.PlainText != "Requirement Title\nRequirement body\nNested note" {
		t.Fatalf("PlainText = %q", idx.PlainText)
	}
	topByBlock := map[string]string{}
	for _, b := range idx.Blocks {
		topByBlock[b.BlockID] = b.TopLevelBlockID
	}
	for id, want := range map[string]string{
		"sec_h1":     "sec_1",
		"sec_p1":     "sec_1",
		"sec_call_p": "sec_1",
	} {
		if got := topByBlock[id]; got != want {
			t.Errorf("block %q TopLevelBlockID = %q, want %q", id, got, want)
		}
	}
	if _, exists := topByBlock["sec_inc"]; exists {
		t.Errorf("documentInclude inside section must be ignored as a leaf")
	}
	if _, exists := topByBlock["top_inc"]; exists {
		t.Errorf("top-level documentInclude must be ignored as a leaf")
	}
}
