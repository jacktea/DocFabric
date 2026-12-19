package transfer_test

import (
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/transfer"
)

func TestInheritBlockIDsPreservesExistingAndAvoidsCollisions(t *testing.T) {
	t.Parallel()

	existing := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "b_imp_1",
				"attrs":   map[string]any{"level": float64(1)},
				"content": []any{map[string]any{"type": "text", "text": "System Overview"}},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "b_orig_p1",
				"content": []any{map[string]any{"type": "text", "text": "系统在接收到 Webhook 事件后，应在 3 秒内返回 200 状态码并记录日志。"}},
			},
			map[string]any{
				"type": "bulletList",
				"id":   "b_orig_list",
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "b_orig_li1",
						"content": []any{
							map[string]any{"type": "paragraph", "id": "b_orig_lip1", "content": []any{map[string]any{"type": "text", "text": "Item Alpha"}}},
						},
					},
				},
			},
			map[string]any{
				"type":  "image",
				"id":    "b_orig_img",
				"attrs": map[string]any{"assetId": "a_same_asset", "align": "center"},
			},
		},
	}

	// Imported doc inserts a brand new block at top with raw id "b_imp_1" (collides
	// with existing heading's inherited id "b_imp_1"), slightly edits paragraph,
	// splits identical text runs in the list item, and re-numbers everything.
	imported := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "b_imp_1",
				"content": []any{map[string]any{"type": "text", "text": "Brand new intro paragraph"}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "b_imp_2",
				"attrs":   map[string]any{"level": float64(1), "align": "left"},
				"content": []any{map[string]any{"type": "text", "text": "System Overview"}},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "b_imp_3",
				"content": []any{map[string]any{"type": "text", "text": "系统接收到 Webhook 事件通知后，必须在 3 秒内响应 200 状态码并记录日志。"}},
			},
			map[string]any{
				"type": "bulletList",
				"id":   "b_imp_4",
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "b_imp_5",
						"content": []any{
							map[string]any{
								"type": "paragraph",
								"id":   "b_imp_6",
								"content": []any{
									map[string]any{"type": "text", "text": "Item "},
									map[string]any{"type": "text", "text": "Alpha"},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "image",
				"id":    "b_imp_7",
				"attrs": map[string]any{"assetId": "a_same_asset", "align": "center"},
			},
		},
	}

	out := transfer.InheritBlockIDs(existing, imported)
	if err := transfer.ValidateKDocBody(out); err != nil {
		t.Fatalf("InheritBlockIDs output failed KDoc validation: %v", err)
	}

	blocks := out["content"].([]any)
	newIntro := blocks[0].(map[string]any)
	if newIntro["id"] == "b_imp_1" {
		t.Fatalf("newly inserted block must not collide with inherited b_imp_1: %+v", newIntro)
	}
	if blocks[1].(map[string]any)["id"] != "b_imp_1" {
		t.Fatalf("heading should inherit b_imp_1, got %v", blocks[1].(map[string]any)["id"])
	}
	if blocks[2].(map[string]any)["id"] != "b_orig_p1" {
		t.Fatalf("slightly edited paragraph should inherit b_orig_p1, got %v", blocks[2].(map[string]any)["id"])
	}
	list := blocks[3].(map[string]any)
	if list["id"] != "b_orig_list" {
		t.Fatalf("bulletList should inherit b_orig_list, got %v", list["id"])
	}
	li := list["content"].([]any)[0].(map[string]any)
	if li["id"] != "b_orig_li1" {
		t.Fatalf("listItem should inherit b_orig_li1, got %v", li["id"])
	}
	lip := li["content"].([]any)[0].(map[string]any)
	if lip["id"] != "b_orig_lip1" {
		t.Fatalf("listItem paragraph should inherit b_orig_lip1, got %v", lip["id"])
	}
	if blocks[4].(map[string]any)["id"] != "b_orig_img" {
		t.Fatalf("image should inherit b_orig_img, got %v", blocks[4].(map[string]any)["id"])
	}
	// Original imported map must remain untouched.
	origHeading := imported["content"].([]any)[1].(map[string]any)
	if origHeading["id"] != "b_imp_2" {
		t.Fatalf("input imported map was mutated: %v", origHeading["id"])
	}
}
