package nativepkg

import (
	"reflect"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/pkg/kdoc"
	"github.com/jacktea/DocFabric/pkg/transfer"
)

func TestInspectReferencesAndInPackageRemap(t *testing.T) {
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   "blk_1",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "See ",
						"marks": []any{
							map[string]any{"type": "bold"},
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_multi",
									"documentId":   "doc_in",
									"blockId":      "blk_target",
								},
							},
						},
					},
					map[string]any{
						"type": "text",
						"text": "details",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_multi",
									"documentId":   "doc_in",
									"blockId":      "blk_target",
								},
							},
						},
					},
					map[string]any{"type": "mention", "attrs": map[string]any{"userId": "usr_1"}},
				},
			},
			map[string]any{
				"type":  "documentRef",
				"id":    "blk_2",
				"attrs": map[string]any{"documentId": "doc_in", "blockId": "blk_excerpt"},
			},
			map[string]any{
				"type":  "image",
				"id":    "blk_3",
				"attrs": map[string]any{"assetId": "ast_1"},
			},
			map[string]any{
				"type":  "drawingBlock",
				"id":    "blk_4",
				"attrs": map[string]any{"drawingId": "drw_1", "version": float64(2)},
			},
			map[string]any{
				"type":  "snippetRef",
				"id":    "blk_5",
				"attrs": map[string]any{"snippetId": "snip_1", "revision": float64(3)},
			},
			map[string]any{
				"type":  "apiRef",
				"id":    "blk_6",
				"attrs": map[string]any{"apiDefinitionId": "api_1", "operationId": "listItems"},
			},
		},
	}

	refs := InspectReferences(body)
	if !reflect.DeepEqual(refs.AssetIDs, []string{"ast_1"}) {
		t.Fatalf("AssetIDs=%v", refs.AssetIDs)
	}
	if !reflect.DeepEqual(refs.DocumentLinkDocIDs, []string{"doc_in"}) {
		t.Fatalf("DocumentLinkDocIDs=%v", refs.DocumentLinkDocIDs)
	}
	if !reflect.DeepEqual(refs.DocumentRefDocIDs, []string{"doc_in"}) {
		t.Fatalf("DocumentRefDocIDs=%v", refs.DocumentRefDocIDs)
	}
	if !reflect.DeepEqual(refs.Drawings, []DrawingRef{{DrawingID: "drw_1", Version: 2}}) {
		t.Fatalf("Drawings=%v", refs.Drawings)
	}
	if !reflect.DeepEqual(refs.Snippets, []SnippetRef{{SnippetID: "snip_1", Revision: 3}}) {
		t.Fatalf("Snippets=%v", refs.Snippets)
	}
	if !reflect.DeepEqual(refs.APIDefinitionIDs, []string{"api_1"}) {
		t.Fatalf("APIDefinitionIDs=%v", refs.APIDefinitionIDs)
	}
	if !reflect.DeepEqual(refs.MentionUserIDs, []string{"usr_1"}) {
		t.Fatalf("MentionUserIDs=%v", refs.MentionUserIDs)
	}

	remapped, res, err := RemapKDocBody(body, RemapOptions{
		DocumentIDMap: map[string]string{"doc_in": "doc_new"},
		AssetIDMap:    map[string]string{"ast_1": "ast_new"},
		DrawingMap:    map[DrawingRef]DrawingRef{{DrawingID: "drw_1", Version: 2}: {DrawingID: "drw_new", Version: 1}},
		SnippetMap:    map[SnippetRef]SnippetRef{{SnippetID: "snip_1", Revision: 3}: {SnippetID: "snip_new", Revision: 1}},
	})
	if err != nil {
		t.Fatalf("RemapKDocBody failed: %v", err)
	}
	if len(res.Warnings) != 0 || res.FlattenedLinks != 0 {
		t.Fatalf("unexpected warnings: %+v", res)
	}

	// Ensure input was not mutated.
	origContent := body["content"].([]any)
	if origContent[2].(map[string]any)["attrs"].(map[string]any)["assetId"] != "ast_1" {
		t.Fatal("input body was mutated in place")
	}

	// Ensure contiguous multi-run documentLink kept occurrenceId and blockId.
	newLinks, linkIssues := kdoc.InspectDocumentLinks(remapped)
	if len(linkIssues) != 0 {
		t.Fatalf("unexpected link issues: %+v", linkIssues)
	}
	if lk, ok := newLinks["occ_multi"]; !ok || lk.DocumentID != "doc_new" || lk.BlockID != "blk_target" {
		t.Fatalf("remapped link mismatch: %+v", newLinks)
	}
}

func TestExternalDanglingLinkFlattenedAndUnresolvedRefsWarned(t *testing.T) {
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   "blk_p1",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "Missing ",
						"marks": []any{
							map[string]any{"type": "bold"},
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_dead",
									"documentId":   "doc_missing",
									"blockId":      "blk_dead",
								},
							},
						},
					},
					map[string]any{
						"type": "text",
						"text": "Link",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_dead",
									"documentId":   "doc_missing",
								},
							},
						},
					},
					map[string]any{"type": "text", "text": " and "},
					map[string]any{
						"type": "text",
						"text": "Readable",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_live",
									"documentId":   "doc_ext_ok",
								},
							},
						},
					},
					map[string]any{"type": "mention", "attrs": map[string]any{"userId": "usr_ghost"}},
				},
			},
			map[string]any{
				"type":  "documentRef",
				"id":    "blk_docref_ext",
				"attrs": map[string]any{"documentId": "doc_missing", "blockId": "blk_x"},
			},
			map[string]any{
				"type":  "apiRef",
				"id":    "blk_apiref_ext",
				"attrs": map[string]any{"apiDefinitionId": "api_ghost", "operationId": "ping"},
			},
		},
	}

	remapped, res, err := RemapKDocBody(body, RemapOptions{
		ReadableExternalDocIDs: map[string]bool{"doc_ext_ok": true},
		KnownAPIDefinitionIDs:  map[string]bool{"api_other": true},
		KnownUserIDs:           map[string]bool{"usr_other": true},
	})
	if err != nil {
		t.Fatalf("RemapKDocBody failed: %v", err)
	}
	if res.FlattenedLinks != 1 {
		t.Fatalf("expected 1 flattened link, got %d", res.FlattenedLinks)
	}

	wantCodes := map[transfer.ImportWarningCode]bool{
		transfer.ImportWarningDanglingDocumentLinkFlattened: true,
		transfer.ImportWarningUnresolvedDocumentRef:         true,
		transfer.ImportWarningUnresolvedApiRef:              true,
		transfer.ImportWarningUnresolvedMention:             true,
	}
	for _, w := range res.Warnings {
		delete(wantCodes, w.Code)
	}
	if len(wantCodes) != 0 {
		t.Fatalf("missing expected warning codes: %+v (got %+v)", wantCodes, res.Warnings)
	}

	p1 := remapped["content"].([]any)[0].(map[string]any)
	inlines := p1["content"].([]any)
	run0 := inlines[0].(map[string]any)
	run1 := inlines[1].(map[string]any)

	// run0 kept bold mark, dropped documentLink.
	marks0 := run0["marks"].([]any)
	if len(marks0) != 1 || marks0[0].(map[string]any)["type"] != "bold" {
		t.Fatalf("expected bold mark preserved on run0, got %+v", marks0)
	}
	// run1 had only documentLink, so marks key was removed.
	if _, hasMarks := run1["marks"]; hasMarks {
		t.Fatalf("expected empty marks key removed on run1, got %+v", run1["marks"])
	}
	// run3 readable external link preserved intact.
	run3 := inlines[3].(map[string]any)
	if run3["marks"].([]any)[0].(map[string]any)["type"] != "documentLink" {
		t.Fatalf("expected readable external link preserved")
	}

	// KDoc validation passes after flattening.
	if verdict, issues := kdoc.NewFormal().Validate(remapped); verdict != kdoc.VerdictValid {
		t.Fatalf("flattened KDoc failed validation: %+v", issues)
	}
}

func TestSnippetInlineExpansionStrictUniqueBlockIDsAndNesting(t *testing.T) {
	snippetKey := SnippetRef{SnippetID: "snip_missing", Revision: 1}
	snippetBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   "snip_blk_1",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "Snippet link",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_in_snip",
									"documentId":   "doc_in_pkg",
									"blockId":      "blk_in_pkg",
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "image",
				"id":    "snip_blk_2",
				"attrs": map[string]any{"assetId": "ast_old"},
			},
			map[string]any{
				"type": "table",
				"id":   "snip_tbl",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "snip_tr",
						"content": []any{
							map[string]any{
								"type": "tableCell",
								"id":   "snip_td",
								"content": []any{
									map[string]any{
										"type":    "paragraph",
										"id":      "snip_td_p",
										"content": []any{map[string]any{"type": "text", "text": "Nested table cell"}},
									},
								},
							},
						},
					},
				},
			},
		},
	}

	emptySnippetKey := SnippetRef{SnippetID: "snip_empty", Revision: 1}
	emptySnippetBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{},
	}

	hostBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "snippetRef",
				"id":    "host_snip_1",
				"attrs": map[string]any{"snippetId": "snip_missing", "revision": float64(1)},
			},
			map[string]any{
				"type":  "snippetRef",
				"id":    "host_snip_2",
				"attrs": map[string]any{"snippetId": "snip_missing", "revision": float64(1)},
			},
			map[string]any{
				"type": "table",
				"id":   "host_tbl",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "host_tr",
						"content": []any{
							map[string]any{
								"type": "tableCell",
								"id":   "host_td",
								"content": []any{
									// Expanding snip_missing inside table introduces table-in-table -> must auto-normalize cleanly!
									map[string]any{
										"type":  "snippetRef",
										"id":    "host_snip_in_tbl",
										"attrs": map[string]any{"snippetId": "snip_missing", "revision": float64(1)},
									},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "callout",
				"id":    "host_callout",
				"attrs": map[string]any{"kind": "info"},
				"content": []any{
					// Expanding empty snippet inside callout must ensure minItems: 1 paragraph.
					map[string]any{
						"type":  "snippetRef",
						"id":    "host_snip_empty",
						"attrs": map[string]any{"snippetId": "snip_empty", "revision": float64(1)},
					},
				},
			},
		},
	}

	// 1. Without ExpandSnippets, snippetRef stays unresolved and unexpanded.
	_, noExpandRes, err := RemapKDocBody(hostBody, RemapOptions{ExpandSnippets: false})
	if err != nil {
		t.Fatalf("RemapKDocBody without expand failed: %v", err)
	}
	if len(noExpandRes.UnresolvedSnippets) != 2 || len(noExpandRes.ExpandedSnippets) != 0 {
		t.Fatalf("unexpected non-expand result: %+v", noExpandRes)
	}

	// 2. With ExpandSnippets=true, all expanded nodes get unique KDoc-valid blockIds
	// and independent occurrenceIds, remapped assets/links, and valid nesting.
	expanded, expRes, err := RemapKDocBody(hostBody, RemapOptions{
		DocumentIDMap:  map[string]string{"doc_in_pkg": "doc_new"},
		AssetIDMap:     map[string]string{"ast_old": "ast_new"},
		ExpandSnippets: true,
		SnippetBodies: map[SnippetRef]map[string]any{
			snippetKey:      snippetBody,
			emptySnippetKey: emptySnippetBody,
		},
	})
	if err != nil {
		t.Fatalf("RemapKDocBody expand failed: %v", err)
	}
	if len(expRes.ExpandedSnippets) != 4 {
		t.Fatalf("expected 4 expanded snippet occurrences, got %d", len(expRes.ExpandedSnippets))
	}

	verdict, issues := kdoc.NewFormal().Validate(expanded)
	if verdict != kdoc.VerdictValid {
		t.Fatalf("expanded KDoc failed formal validation: %+v", issues)
	}

	// Confirm zero snippetRef remain and all assetIds were remapped.
	refs := InspectReferences(expanded)
	if len(refs.Snippets) != 0 {
		t.Fatalf("expected 0 remaining snippetRef after expansion, got %+v", refs.Snippets)
	}
	if !reflect.DeepEqual(refs.AssetIDs, []string{"ast_new"}) {
		t.Fatalf("expected remapped asset ast_new inside expanded snippet, got %v", refs.AssetIDs)
	}
}

func TestSlugDisambiguationAndRegistry(t *testing.T) {
	reg := NewSlugRegistry()
	reg.Seed("root", "guide-2")

	s1, changed1 := reg.Reserve("root", "guide")
	if s1 != "guide" || changed1 {
		t.Fatalf("got (%q, %v), want (guide, false)", s1, changed1)
	}
	s2, changed2 := reg.Reserve("root", "guide")
	if s2 != "guide-3" || !changed2 {
		t.Fatalf("got (%q, %v), want (guide-3, true)", s2, changed2)
	}
	// Different parent scope does not collide.
	sOther, changedOther := reg.Reserve("folder-a", "guide")
	if sOther != "guide" || changedOther {
		t.Fatalf("different scope collided: (%q, %v)", sOther, changedOther)
	}

	// 64-char boundary truncation never exceeds 64 chars or ends with '-'.
	longBase := strings.Repeat("a", 63) + "b"
	taken := map[string]bool{longBase: true}
	resolved, changed := DisambiguateSlug(longBase, taken)
	if !changed || len(resolved) > 64 || strings.HasSuffix(resolved, "-") || !strings.HasSuffix(resolved, "-2") {
		t.Fatalf("unexpected 64-char disambiguation result: %q (len=%d)", resolved, len(resolved))
	}
}

func TestRemapKDocLinksToImportedFileAndBoard(t *testing.T) {
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   "blk_refs",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "手册",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_file_1",
									"documentId":   "doc_file_old",
								},
							},
						},
					},
					map[string]any{"type": "text", "text": " 与 "},
					map[string]any{
						"type": "text",
						"text": "架构图",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_board_1",
									"documentId":   "doc_board_old",
								},
							},
						},
					},
					map[string]any{"type": "text", "text": " 和 "},
					map[string]any{
						"type": "text",
						"text": "缺失外部文件",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_ext_1",
									"documentId":   "doc_file_missing",
								},
							},
						},
					},
				},
			},
		},
	}

	remapped, res, err := RemapKDocBody(body, RemapOptions{
		DocumentIDMap: map[string]string{
			"doc_file_old":  "d_file_new",
			"doc_board_old": "d_board_new",
		},
	})
	if err != nil {
		t.Fatalf("RemapKDocBody failed: %v", err)
	}
	if res.FlattenedLinks != 1 {
		t.Fatalf("FlattenedLinks = %d, want 1", res.FlattenedLinks)
	}
	refs := InspectReferences(remapped)
	want := []string{"d_board_new", "d_file_new"}
	if !reflect.DeepEqual(refs.DocumentLinkDocIDs, want) {
		t.Fatalf("DocumentLinkDocIDs = %v, want %v", refs.DocumentLinkDocIDs, want)
	}
	para := remapped["content"].([]any)[0].(map[string]any)
	inlines := para["content"].([]any)
	fileMark := inlines[0].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)
	if fileMark["occurrenceId"] != "occ_file_1" || fileMark["documentId"] != "d_file_new" {
		t.Fatalf("file link attrs lost: %+v", fileMark)
	}
	boardMark := inlines[2].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)
	if boardMark["occurrenceId"] != "occ_board_1" || boardMark["documentId"] != "d_board_new" {
		t.Fatalf("board link attrs lost: %+v", boardMark)
	}
	if _, hasMarks := inlines[4].(map[string]any)["marks"]; hasMarks {
		t.Fatalf("expected missing external link mark to be flattened")
	}
}
