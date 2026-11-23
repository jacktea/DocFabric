package core

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func TestRemapKDocForDuplicate(t *testing.T) {
	sourceDocID := "d_src_001"
	newDocID := "d_dup_002"
	otherDocID := "d_other_999"

	origBody := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":  "heading",
				"id":    "h_intro",
				"attrs": map[string]any{"level": 1},
				"content": []any{
					map[string]any{"type": "text", "text": "Introduction"},
				},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "p_links",
				"content": []any{
					map[string]any{
						"type": "text",
						"text": "Jump to ",
					},
					map[string]any{
						"type": "text",
						"text": "intro",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "#h_intro"}},
						},
					},
					map[string]any{
						"type": "text",
						"text": " or external ",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "https://example.com/docs"}},
						},
					},
					map[string]any{
						"type": "text",
						"text": " or missing ",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "#does_not_exist"}},
						},
					},
					map[string]any{
						"type": "text",
						"text": "split ",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_split_1",
									"documentId":   sourceDocID,
									"blockId":      "call_p1",
								},
							},
						},
					},
					map[string]any{
						"type": "text",
						"text": "self-link",
						"marks": []any{
							map[string]any{"type": "bold"},
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_split_1",
									"documentId":   sourceDocID,
									"blockId":      "call_p1",
								},
							},
						},
					},
					map[string]any{
						"type": "text",
						"text": " cross-doc",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_ext_2",
									"documentId":   otherDocID,
									"blockId":      "b_ext_target",
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "callout",
				"id":    "call_box",
				"attrs": map[string]any{"kind": "tip"},
				"content": []any{
					map[string]any{
						"type": "paragraph",
						"id":   "call_p1",
						"content": []any{
							map[string]any{"type": "text", "text": "Nested callout paragraph"},
						},
					},
				},
			},
			map[string]any{
				"type": "blockquote",
				"id":   "bq_1",
				"content": []any{
					map[string]any{
						"type": "bulletList",
						"id":   "bl_1",
						"content": []any{
							map[string]any{
								"type": "listItem",
								"id":   "li_1",
								"content": []any{
									map[string]any{
										"type": "paragraph",
										"id":   "li_p1",
										"content": []any{
											map[string]any{"type": "text", "text": "Item"},
										},
									},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "taskList",
				"id":   "tl_1",
				"content": []any{
					map[string]any{
						"type":  "taskItem",
						"id":    "ti_1",
						"attrs": map[string]any{"checked": true},
						"content": []any{
							map[string]any{
								"type": "paragraph",
								"id":   "ti_p1",
								"content": []any{
									map[string]any{"type": "text", "text": "Done"},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "table",
				"id":   "tbl_1",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "tr_1",
						"content": []any{
							map[string]any{
								"type": "tableHeader",
								"id":   "th_1",
								"content": []any{
									map[string]any{"type": "paragraph", "id": "th_p1", "content": []any{map[string]any{"type": "text", "text": "H"}}},
								},
							},
							map[string]any{
								"type": "tableCell",
								"id":   "td_1",
								"content": []any{
									map[string]any{"type": "paragraph", "id": "td_p1", "content": []any{map[string]any{"type": "text", "text": "D"}}},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "steps",
				"id":   "steps_1",
				"content": []any{
					map[string]any{
						"type": "step",
						"id":   "step_1",
						"content": []any{
							map[string]any{"type": "paragraph", "id": "step_p1", "content": []any{map[string]any{"type": "text", "text": "Step 1"}}},
						},
					},
				},
			},
			map[string]any{
				"type": "tabs",
				"id":   "tabs_1",
				"content": []any{
					map[string]any{
						"type":  "tab",
						"id":    "tab_1",
						"attrs": map[string]any{"label": "Tab 1"},
						"content": []any{
							map[string]any{"type": "paragraph", "id": "tab_p1", "content": []any{map[string]any{"type": "text", "text": "Tab body"}}},
						},
					},
				},
			},
			map[string]any{
				"type":  "details",
				"id":    "det_1",
				"attrs": map[string]any{"summary": "More"},
				"content": []any{
					map[string]any{
						"type": "paragraph",
						"id":   "det_p1",
						"content": []any{
							map[string]any{
								"type": "text",
								"text": "Back to step",
								"marks": []any{
									map[string]any{"type": "link", "attrs": map[string]any{"href": "#step_1"}},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type": "documentRef",
				"id":   "dref_self",
				"attrs": map[string]any{
					"documentId": sourceDocID,
					"blockId":    "step_1",
				},
			},
			map[string]any{
				"type": "documentRef",
				"id":   "dref_ext",
				"attrs": map[string]any{
					"documentId": otherDocID,
					"blockId":    "b_ext_target",
				},
			},
		},
	}

	origSnapshot, _ := json.Marshal(origBody)

	// Intentionally inject collisions with existing source IDs and previously
	// issued IDs to prove deterministic deduplication.
	blockCandidates := []string{
		"h_intro",  // collides with source block
		"b_new_01", // valid 1 (h_intro)
		"b_new_01", // collides with just-allocated ID
		"call_p1",  // collides with source block
		"b_new_02", // valid 2 (p_links)
	}
	blockIdx := 0
	seq := 2
	nextBlock := func() string {
		if blockIdx < len(blockCandidates) {
			c := blockCandidates[blockIdx]
			blockIdx++
			return c
		}
		seq++
		return "b_seq_" + string(rune('a'+seq%26)) + "_" + newEntityID("b")
	}

	occCandidates := []string{
		"occ_split_1", // collides with source occurrence
		"occ_ext_2",   // collides with source occurrence
		"occ_fresh_1", // valid 1 (occ_split_1)
		"occ_fresh_1", // collides with just-allocated occurrence
		"occ_fresh_2", // valid 2 (occ_ext_2)
	}
	occIdx := 0
	nextOcc := func() string {
		if occIdx < len(occCandidates) {
			c := occCandidates[occIdx]
			occIdx++
			return c
		}
		return newEntityID("occ")
	}

	remapped, blockMap, err := remapKDocForDuplicate(origBody, sourceDocID, newDocID, nextBlock, nextOcc)
	if err != nil {
		t.Fatalf("remap failed: %v", err)
	}

	// Ensure original body was never mutated.
	afterSnapshot, _ := json.Marshal(origBody)
	if string(origSnapshot) != string(afterSnapshot) {
		t.Fatal("remap mutated original body in place")
	}

	// Validate remapped body with formal KDoc validator.
	if verdict, issues := documentValidator.Validate(remapped); verdict != kdoc.VerdictValid {
		t.Fatalf("remapped KDoc failed formal validation: %v", issues)
	}

	// Every block ID must be remapped and disjoint from source IDs.
	if len(blockMap) != 27 {
		t.Fatalf("expected 27 remapped blocks, got %d (%v)", len(blockMap), blockMap)
	}
	oldSet := map[string]bool{}
	newSet := map[string]bool{}
	for oldID, newID := range blockMap {
		if oldID == newID {
			t.Fatalf("block %s was not remapped", oldID)
		}
		if newSet[newID] {
			t.Fatalf("duplicate new block ID %s", newID)
		}
		oldSet[oldID] = true
		newSet[newID] = true
	}
	for newID := range newSet {
		if oldSet[newID] {
			t.Fatalf("new block ID %s collides with source block IDs", newID)
		}
	}

	// Verify #blockId anchor rewriting, external link preservation, and self vs cross-doc documentLink/documentRef.
	content := remapped["content"].([]any)
	pLinks := content[1].(map[string]any)["content"].([]any)
	introHref := pLinks[1].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)["href"].(string)
	if introHref != "#"+blockMap["h_intro"] {
		t.Fatalf("expected rewritten intro anchor #%s, got %s", blockMap["h_intro"], introHref)
	}
	extHref := pLinks[2].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)["href"].(string)
	if extHref != "https://example.com/docs" {
		t.Fatalf("external link mutated to %s", extHref)
	}
	missingHref := pLinks[3].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)["href"].(string)
	if missingHref != "#does_not_exist" {
		t.Fatalf("unmatched anchor mutated to %s", missingHref)
	}

	splitMark1 := pLinks[4].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)
	splitMark2 := pLinks[5].(map[string]any)["marks"].([]any)[1].(map[string]any)["attrs"].(map[string]any)
	if splitMark1["occurrenceId"] != "occ_fresh_1" || splitMark2["occurrenceId"] != "occ_fresh_1" {
		t.Fatalf("expected contiguous split documentLink to share occ_fresh_1, got %v / %v", splitMark1["occurrenceId"], splitMark2["occurrenceId"])
	}
	if splitMark1["documentId"] != newDocID || splitMark1["blockId"] != blockMap["call_p1"] {
		t.Fatalf("expected self documentLink retargeted to (%s, %s), got (%v, %v)", newDocID, blockMap["call_p1"], splitMark1["documentId"], splitMark1["blockId"])
	}

	crossMark := pLinks[6].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)
	if crossMark["occurrenceId"] != "occ_fresh_2" {
		t.Fatalf("expected cross documentLink occurrenceId occ_fresh_2, got %v", crossMark["occurrenceId"])
	}
	if crossMark["documentId"] != otherDocID || crossMark["blockId"] != "b_ext_target" {
		t.Fatalf("cross documentLink target modified unexpectedly: %v", crossMark)
	}

	nestedHref := content[8].(map[string]any)["content"].([]any)[0].(map[string]any)["content"].([]any)[0].(map[string]any)["marks"].([]any)[0].(map[string]any)["attrs"].(map[string]any)["href"].(string)
	if nestedHref != "#"+blockMap["step_1"] {
		t.Fatalf("expected nested anchor #%s, got %s", blockMap["step_1"], nestedHref)
	}

	selfRef := content[9].(map[string]any)["attrs"].(map[string]any)
	if selfRef["documentId"] != newDocID || selfRef["blockId"] != blockMap["step_1"] {
		t.Fatalf("expected self documentRef retargeted to (%s, %s), got %v", newDocID, blockMap["step_1"], selfRef)
	}
	extRef := content[10].(map[string]any)["attrs"].(map[string]any)
	if !reflect.DeepEqual(extRef, map[string]any{"documentId": otherDocID, "blockId": "b_ext_target"}) {
		t.Fatalf("cross-doc documentRef altered: %v", extRef)
	}
}

func TestDuplicateAndVariantInputParsers(t *testing.T) {
	for _, bad := range []string{`null`, `""`, `"   "`, `123`, `true`, `"bad\u0000text"`} {
		if _, rej := parseRequiredText(json.RawMessage(bad), "/title"); rej == nil {
			t.Fatalf("expected invalid text for %s", bad)
		}
	}
	if got, rej := parseRequiredText(json.RawMessage(`"  Translated Title "`), "/title"); rej != nil || got != "  Translated Title " {
		t.Fatalf("unexpected text parse result %q / %v", got, rej)
	}

	for _, bad := range []string{`null`, `"true"`, `1`, `{}`} {
		if _, rej := parseStrictBool(json.RawMessage(bad), "/copyGovernanceOwner"); rej == nil {
			t.Fatalf("expected invalid bool for %s", bad)
		}
	}
	if got, rej := parseStrictBool(json.RawMessage(`true`), "/copyGovernanceOwner"); rej != nil || !got {
		t.Fatalf("expected true, got %v / %v", got, rej)
	}

	for _, bad := range []string{`null`, `""`, `"en_US"`, `"123"`, `true`} {
		if _, rej := parseRequiredLocale(json.RawMessage(bad), "/locale"); rej == nil {
			t.Fatalf("expected invalid locale for %s", bad)
		}
	}
	if got, rej := parseRequiredLocale(json.RawMessage(`"zh-CN"`), "/locale"); rej != nil || got != "zh-CN" {
		t.Fatalf("expected zh-CN, got %q / %v", got, rej)
	}
}
