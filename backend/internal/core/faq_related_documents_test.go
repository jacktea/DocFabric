package core

import (
	"testing"
)

// P9-T016: AI-generated FAQ answers attach source Documents as inline
// documentLink marks (ADR-063 D2). getFaqRelatedDocuments must resolve those
// occurrences, not only the legacy documentRef node shape.
func TestFaqDocumentRefsInResolvesInlineDocumentLinks(t *testing.T) {
	body := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   "p1",
				"content": []any{
					map[string]any{"type": "text", "text": "参考文档："},
					map[string]any{
						"type": "text",
						"text": "源文档一",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_ai_1",
									"documentId":   "doc_ai_1",
									"blockId":      "blk_ai_1",
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "documentRef",
				"id":   "ref_legacy",
				"attrs": map[string]any{
					"documentId": "doc_legacy",
				},
			},
		},
	}
	refs := faqDocumentRefsIn(body)
	if len(refs) != 2 {
		t.Fatalf("expected 2 resolved references, got %#v", refs)
	}
	linked := refs[0]
	if linked.referenceID != "occ_ai_1" || linked.documentID != "doc_ai_1" {
		t.Fatalf("inline documentLink mark resolved incorrectly: %#v", linked)
	}
	if linked.targetBlockID == nil || *linked.targetBlockID != "blk_ai_1" {
		t.Fatalf("inline documentLink blockId lost: %#v", linked)
	}
	legacy := refs[1]
	if legacy.referenceID != "ref_legacy" || legacy.documentID != "doc_legacy" {
		t.Fatalf("legacy documentRef node regressed: %#v", legacy)
	}
}

func TestFaqDocumentRefsInIgnoresPlainTextAndIncompleteMarks(t *testing.T) {
	body := map[string]any{
		"type": "document",
		"content": []any{
			map[string]any{
				"type":    "text",
				"text":    "plain",
				"marks":   []any{map[string]any{"type": "documentLink", "attrs": map[string]any{"documentId": "doc_x"}}},
				"content": nil,
			},
			map[string]any{
				"type": "documentRef",
				"id":   "",
				"attrs": map[string]any{
					"documentId": "doc_y",
				},
			},
		},
	}
	if refs := faqDocumentRefsIn(body); len(refs) != 0 {
		t.Fatalf("incomplete references must not resolve: %#v", refs)
	}
}
