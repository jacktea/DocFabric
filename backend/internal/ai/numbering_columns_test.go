package ai

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func TestConvertAuthoringOutputToKDoc_PreservesHeadingNumberingAndColumns(t *testing.T) {
	t.Run("structured json preserves numbering numberingStart and columns", func(t *testing.T) {
		rawDoc := map[string]any{
			"schema":  "kdoc",
			"version": float64(1),
			"type":    "document",
			"content": []any{
				map[string]any{
					"type": "heading",
					"id":   "h_num",
					"attrs": map[string]any{
						"level":          float64(2),
						"align":          "left",
						"numbering":      true,
						"numberingStart": float64(4),
					},
					"content": []any{map[string]any{"type": "text", "text": "Cluster Layout"}},
				},
				map[string]any{
					"type":  "columns",
					"id":    "cols_ai",
					"attrs": map[string]any{"gap": float64(24)},
					"content": []any{
						map[string]any{
							"type":  "column",
							"id":    "col_l",
							"attrs": map[string]any{"width": float64(40)},
							"content": []any{
								map[string]any{"type": "paragraph", "id": "p_l", "content": []any{map[string]any{"type": "text", "text": "Left summary"}}},
							},
						},
						map[string]any{
							"type":  "column",
							"id":    "col_r",
							"attrs": map[string]any{"width": float64(60)},
							"content": []any{
								map[string]any{"type": "paragraph", "id": "p_r", "content": []any{map[string]any{"type": "text", "text": "Right summary"}}},
							},
						},
					},
				},
			},
		}
		rawBytes, err := json.Marshal(rawDoc)
		if err != nil {
			t.Fatal(err)
		}

		res, err := ConvertAuthoringOutputToKDoc(string(rawBytes), ConvertOptions{})
		if err != nil {
			t.Fatalf("ConvertAuthoringOutputToKDoc: %v", err)
		}
		assertValidKDoc(t, res.Document)

		content := res.Document["content"].([]any)
		if len(content) != 2 {
			t.Fatalf("expected 2 blocks, got %d", len(content))
		}
		hAttrs := content[0].(map[string]any)["attrs"].(map[string]any)
		if hAttrs["numbering"] != true || hAttrs["numberingStart"] != float64(4) {
			t.Errorf("expected heading numbering attrs preserved, got %+v", hAttrs)
		}
		cols := content[1].(map[string]any)
		if cols["type"] != "columns" || cols["attrs"].(map[string]any)["gap"] != float64(24) {
			t.Errorf("expected columns gap=24 preserved, got %+v", cols)
		}
	})

	t.Run("markdown columns directive with code fence and single-block ID preservation", func(t *testing.T) {
		md := `:::columns{gap=16}
:::column{width=35}
### API Notes
` + "```go\nreturn nil\n```" + `
:::
:::column{width=65}
Detailed description here.
:::
:::`
		res, err := ConvertAuthoringOutputToKDoc(md, ConvertOptions{
			SingleSourceBlockID:   "blk_cols_src",
			SingleSourceBlockType: "columns",
		})
		if err != nil {
			t.Fatalf("ConvertAuthoringOutputToKDoc: %v", err)
		}
		assertValidKDoc(t, res.Document)
		if !res.PreservedSourceID {
			t.Errorf("expected SingleSourceBlockID preserved for columns rewrite")
		}
		cols := res.Document["content"].([]any)[0].(map[string]any)
		if cols["id"] != "blk_cols_src" {
			t.Errorf("expected blk_cols_src id preserved, got %v", cols["id"])
		}
		if cols["attrs"].(map[string]any)["gap"] != float64(16) {
			t.Errorf("expected gap=16, got %+v", cols["attrs"])
		}
		colItems := cols["content"].([]any)
		if len(colItems) != 2 {
			t.Fatalf("expected 2 columns, got %d", len(colItems))
		}
		if colItems[0].(map[string]any)["attrs"].(map[string]any)["width"] != float64(35) {
			t.Errorf("expected width=35 on col 0, got %+v", colItems[0])
		}
	})
}

func TestTranslatePlanAndStreamPreserveColumnsAndNumberingAttrs(t *testing.T) {
	body := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "heading",
				"id":   "h_tr_1",
				"attrs": map[string]any{
					"level":          float64(1),
					"numbering":      true,
					"numberingStart": float64(3),
				},
				"content": []any{map[string]any{"type": "text", "text": "章节一"}},
			},
			map[string]any{
				"type":  "columns",
				"id":    "cols_tr",
				"attrs": map[string]any{"gap": float64(20)},
				"content": []any{
					map[string]any{
						"type":  "column",
						"id":    "col_tr_1",
						"attrs": map[string]any{"width": float64(40)},
						"content": []any{
							map[string]any{"type": "paragraph", "id": "p_tr_1", "content": []any{map[string]any{"type": "text", "text": "左栏说明"}}},
						},
					},
					map[string]any{
						"type":  "column",
						"id":    "col_tr_2",
						"attrs": map[string]any{"width": float64(60)},
						"content": []any{
							map[string]any{"type": "paragraph", "id": "p_tr_2", "content": []any{map[string]any{"type": "text", "text": "右栏要点"}}},
						},
					},
				},
			},
		},
	}

	plan, err := ExtractKDocTranslationPlan(body)
	if err != nil {
		t.Fatalf("ExtractKDocTranslationPlan: %v", err)
	}
	units := plan.Units()
	if len(units) != 3 {
		t.Fatalf("expected 3 translation units (heading + 2 column paragraphs), got %d: %+v", len(units), units)
	}

	translations := map[string]string{
		units[0].ID: "Chapter One",
		units[1].ID: "Left Column Note",
		units[2].ID: "Right Column Key Point",
	}

	// Verify streaming emitter formats :::columns{gap=20} / :::column{width=...} cleanly.
	emitter := plan.NewStreamEmitter()
	streamed := emitter.FinishBatch(units, translations) + emitter.FlushRemaining()
	for _, want := range []string{
		":::columns{gap=20}",
		":::column{width=40}",
		"Left Column Note",
		":::column{width=60}",
		"Right Column Key Point",
	} {
		if !strings.Contains(streamed, want) {
			t.Errorf("stream output missing %q:\n%s", want, streamed)
		}
	}

	// Verify Apply preserves numbering/numberingStart/gap/width and produces valid KDoc V1.
	_, translatedDoc, err := plan.Apply("Title", translations)
	if err != nil {
		t.Fatalf("plan.Apply: %v", err)
	}
	if verdict, _ := kdoc.NewFormal().Validate(translatedDoc); verdict != kdoc.VerdictValid {
		t.Fatalf("translated KDoc failed Formal schema validation")
	}
	blocks := translatedDoc["content"].([]any)
	hAttrs := blocks[0].(map[string]any)["attrs"].(map[string]any)
	if hAttrs["numbering"] != true || hAttrs["numberingStart"] != float64(3) {
		t.Errorf("translation Apply dropped heading numbering attrs: %+v", hAttrs)
	}
	cols := blocks[1].(map[string]any)
	if cols["attrs"].(map[string]any)["gap"] != float64(20) {
		t.Errorf("translation Apply dropped columns gap: %+v", cols["attrs"])
	}
	col0 := cols["content"].([]any)[0].(map[string]any)
	if col0["attrs"].(map[string]any)["width"] != float64(40) {
		t.Errorf("translation Apply dropped column width: %+v", col0["attrs"])
	}
	p0Text := col0["content"].([]any)[0].(map[string]any)["content"].([]any)[0].(map[string]any)["text"]
	if p0Text != "Left Column Note" {
		t.Errorf("expected translated column text 'Left Column Note', got %v", p0Text)
	}
}
