package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func full19BlockMatrixFixture() map[string]any {
	return map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			// 1. heading (with marks + mention + hardBreak)
			map[string]any{
				"type": "heading",
				"id":   "blk_heading",
				"attrs": map[string]any{
					"level":  float64(1),
					"align":  "center",
					"indent": float64(1),
				},
				"content": []any{
					map[string]any{"type": "text", "text": "System Overview"},
					map[string]any{"type": "hardBreak"},
					map[string]any{"type": "mention", "attrs": map[string]any{"userId": "usr_owner"}},
				},
			},
			// 2. paragraph (all 9 marks: bold, italic, underline, strike, code, highlight, link, documentLink, textStyle)
			map[string]any{
				"type": "paragraph",
				"id":   "blk_para",
				"attrs": map[string]any{
					"align":  "justify",
					"indent": float64(2),
				},
				"content": []any{
					map[string]any{
						"type":  "text",
						"text":  "Read ",
						"marks": []any{map[string]any{"type": "bold"}, map[string]any{"type": "italic"}},
					},
					map[string]any{
						"type": "text",
						"text": "API Reference",
						"marks": []any{
							map[string]any{
								"type": "documentLink",
								"attrs": map[string]any{
									"occurrenceId": "occ_ref_1",
									"documentId":   "doc_target_9",
									"blockId":      "blk_target_2",
								},
							},
							map[string]any{"type": "underline"},
						},
					},
					map[string]any{
						"type": "text",
						"text": " or visit ",
						"marks": []any{
							map[string]any{"type": "strike"},
							map[string]any{"type": "highlight", "attrs": map[string]any{"color": "#FEF08A", "opacity": float64(80)}},
						},
					},
					map[string]any{
						"type": "text",
						"text": "Portal",
						"marks": []any{
							map[string]any{"type": "link", "attrs": map[string]any{"href": "https://docs.example.test/portal#blk_heading"}},
							map[string]any{"type": "textStyle", "attrs": map[string]any{"color": "#1D4ED8", "fontSize": float64(16)}},
						},
					},
					map[string]any{
						"type":  "text",
						"text":  "DOCFABRIC_API_KEY",
						"marks": []any{map[string]any{"type": "code"}},
					},
				},
			},
			// 3. blockquote
			map[string]any{
				"type": "blockquote",
				"id":   "blk_quote",
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      "blk_quote_p",
						"content": []any{map[string]any{"type": "text", "text": "Quoted guidance."}},
					},
				},
			},
			// 4. codeBlock (strictly protected byte-for-byte)
			map[string]any{
				"type":  "codeBlock",
				"id":    "blk_code",
				"attrs": map[string]any{"language": "go"},
				"content": []any{
					map[string]any{"type": "text", "text": "package main\nfunc main() { println(\"Hello World\") }\n"},
				},
			},
			// 5. divider
			map[string]any{
				"type": "divider",
				"id":   "blk_div",
			},
			// 6. bulletList
			map[string]any{
				"type": "bulletList",
				"id":   "blk_blist",
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "blk_blist_i1",
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_blist_p1",
								"content": []any{map[string]any{"type": "text", "text": "Bullet item one"}},
							},
						},
					},
				},
			},
			// 7. orderedList
			map[string]any{
				"type":  "orderedList",
				"id":    "blk_olist",
				"attrs": map[string]any{"start": float64(3)},
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "blk_olist_i1",
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_olist_p1",
								"content": []any{map[string]any{"type": "text", "text": "Ordered step three"}},
							},
						},
					},
				},
			},
			// 8. taskList
			map[string]any{
				"type": "taskList",
				"id":   "blk_tlist",
				"content": []any{
					map[string]any{
						"type":  "taskItem",
						"id":    "blk_tlist_i1",
						"attrs": map[string]any{"checked": true},
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_tlist_p1",
								"content": []any{map[string]any{"type": "text", "text": "Completed checklist item"}},
							},
						},
					},
				},
			},
			// 9a. image with explicit non-empty altText (translate altText, protect assetId/width/height/align)
			map[string]any{
				"type": "image",
				"id":   "blk_img_override",
				"attrs": map[string]any{
					"assetId": "ast_logo_1",
					"altText": "Architecture diagram",
					"width":   float64(640),
					"height":  float64(360),
					"align":   "center",
				},
			},
			// 9b. image with omitted altText (keep omitted)
			map[string]any{
				"type": "image",
				"id":   "blk_img_default",
				"attrs": map[string]any{
					"assetId": "ast_logo_2",
					"width":   float64(320),
				},
			},
			// 9c. image with empty string altText override (keep "")
			map[string]any{
				"type": "image",
				"id":   "blk_img_empty",
				"attrs": map[string]any{
					"assetId": "ast_logo_3",
					"altText": "",
					"align":   "right",
				},
			},
			// 10. attachment
			map[string]any{
				"type":  "attachment",
				"id":    "blk_attach",
				"attrs": map[string]any{"assetId": "ast_spec_pdf"},
			},
			// 11. table (with tableHeader, tableCell, colspan, rowspan, colwidth, backgroundColor/Opacity, border*)
			map[string]any{
				"type": "table",
				"id":   "blk_table",
				"attrs": map[string]any{
					"borderStyle":   "solid",
					"borderWidth":   float64(2),
					"borderColor":   "#CBD5E1",
					"borderOpacity": float64(90),
				},
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "blk_tr_1",
						"content": []any{
							map[string]any{
								"type": "tableHeader",
								"id":   "blk_th_1",
								"attrs": map[string]any{
									"colspan":           float64(2),
									"colwidth":          []any{float64(180), float64(220)},
									"backgroundColor":   "#F1F5F9",
									"backgroundOpacity": float64(100),
									"borderStyle":       "dashed",
									"borderWidth":       float64(1),
									"borderColor":       "#94A3B8",
									"borderOpacity":     float64(75),
								},
								"content": []any{
									map[string]any{
										"type":    "paragraph",
										"id":      "blk_th_p1",
										"content": []any{map[string]any{"type": "text", "text": "Merged Header"}},
									},
								},
							},
						},
					},
					map[string]any{
						"type": "tableRow",
						"id":   "blk_tr_2",
						"content": []any{
							map[string]any{
								"type": "tableCell",
								"id":   "blk_td_1",
								"attrs": map[string]any{
									"rowspan":         float64(2),
									"backgroundColor": "#FFFFFF",
								},
								"content": []any{
									map[string]any{
										"type":    "paragraph",
										"id":      "blk_td_p1",
										"content": []any{map[string]any{"type": "text", "text": "Cell Alpha"}},
									},
								},
							},
							map[string]any{
								"type": "tableCell",
								"id":   "blk_td_2",
								"content": []any{
									map[string]any{
										"type":    "paragraph",
										"id":      "blk_td_p2",
										"content": []any{map[string]any{"type": "text", "text": "Cell Beta"}},
									},
								},
							},
						},
					},
				},
			},
			// 12. callout
			map[string]any{
				"type":  "callout",
				"id":    "blk_callout",
				"attrs": map[string]any{"kind": "warning"},
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      "blk_callout_p",
						"content": []any{map[string]any{"type": "text", "text": "Rotate credentials regularly."}},
					},
				},
			},
			// 13. steps
			map[string]any{
				"type": "steps",
				"id":   "blk_steps",
				"content": []any{
					map[string]any{
						"type": "step",
						"id":   "blk_step_1",
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_step_1_p",
								"content": []any{map[string]any{"type": "text", "text": "Install the CLI."}},
							},
						},
					},
				},
			},
			// 14. tabs
			map[string]any{
				"type": "tabs",
				"id":   "blk_tabs",
				"content": []any{
					map[string]any{
						"type":  "tab",
						"id":    "blk_tab_1",
						"attrs": map[string]any{"label": "macOS Setup"},
						"content": []any{
							map[string]any{
								"type":    "paragraph",
								"id":      "blk_tab_1_p",
								"content": []any{map[string]any{"type": "text", "text": "Run brew install."}},
							},
						},
					},
				},
			},
			// 15. details
			map[string]any{
				"type":  "details",
				"id":    "blk_details",
				"attrs": map[string]any{"summary": "Advanced Options"},
				"content": []any{
					map[string]any{
						"type":    "paragraph",
						"id":      "blk_details_p",
						"content": []any{map[string]any{"type": "text", "text": "Configure timeout flags."}},
					},
				},
			},
			// 16. snippetRef
			map[string]any{
				"type":  "snippetRef",
				"id":    "blk_snip",
				"attrs": map[string]any{"snippetId": "sn_auth_1", "revision": float64(4)},
			},
			// 17. documentRef
			map[string]any{
				"type":  "documentRef",
				"id":    "blk_docref",
				"attrs": map[string]any{"documentId": "doc_other_5", "blockId": "blk_sec_2"},
			},
			// 18. apiRef
			map[string]any{
				"type":  "apiRef",
				"id":    "blk_apiref",
				"attrs": map[string]any{"apiDefinitionId": "api_orders", "operationId": "createOrder"},
			},
			// 19. embed
			map[string]any{
				"type":  "embed",
				"id":    "blk_embed",
				"attrs": map[string]any{"provider": "youtube", "resourceId": "dQw4w9WgXcQ"},
			},
			// 20. mathBlock (protected) + paragraph with inlineMath
			map[string]any{
				"type":  "mathBlock",
				"id":    "b_math",
				"attrs": map[string]any{"latex": "\\int_0^1 x^2\\,dx", "align": "center"},
			},
			map[string]any{
				"type": "paragraph",
				"id":   "b_inline_math_p",
				"content": []any{
					map[string]any{"type": "text", "text": "Euler identity "},
					map[string]any{"type": "inlineMath", "attrs": map[string]any{"latex": "e^{i\\pi}+1=0"}},
				},
			},
			// 21. mermaidBlock (protected)
			map[string]any{
				"type":  "mermaidBlock",
				"id":    "b_mermaid",
				"attrs": map[string]any{"code": "flowchart LR\n  Draft --> Published", "align": "left"},
			},
		},
	}
}

func TestExtractAndApplyKDoc19BlockMatrixFidelity(t *testing.T) {
	source := full19BlockMatrixFixture()
	verdict, issues := kdoc.NewFormal().Validate(source)
	if verdict != kdoc.VerdictValid {
		t.Fatalf("fixture itself invalid: %v", issues)
	}

	plan, err := ExtractKDocTranslationPlan(source)
	if err != nil {
		t.Fatalf("ExtractKDocTranslationPlan failed: %v", err)
	}

	units := plan.Units()
	if len(units) == 0 {
		t.Fatalf("expected non-zero translation units")
	}

	// Ensure codeBlock text and empty/missing image altTexts were NEVER extracted.
	for _, u := range units {
		if u.BlockID == "blk_code" || strings.Contains(u.Text, "package main") {
			t.Fatalf("codeBlock leaked into translation units: %+v", u)
		}
		if u.BlockID == "blk_img_default" || u.BlockID == "blk_img_empty" {
			t.Fatalf("omitted/empty image altText must not be extracted: %+v", u)
		}
	}

	// Verify explicit non-empty image.altText, tab.label, and details.summary ARE extracted.
	var sawImgAlt, sawTabLabel, sawDetailsSummary bool
	for _, u := range units {
		switch u.Kind {
		case UnitImageAltText:
			if u.BlockID == "blk_img_override" && u.Text == "Architecture diagram" {
				sawImgAlt = true
			}
		case UnitTabLabel:
			if u.BlockID == "blk_tab_1" && u.Text == "macOS Setup" {
				sawTabLabel = true
			}
		case UnitDetailsSummary:
			if u.BlockID == "blk_details" && u.Text == "Advanced Options" {
				sawDetailsSummary = true
			}
		}
	}
	if !sawImgAlt || !sawTabLabel || !sawDetailsSummary {
		t.Fatalf("missing expected attr units: img=%v tab=%v details=%v", sawImgAlt, sawTabLabel, sawDetailsSummary)
	}

	// Translate every unit deterministically (and test fallback when one unit translates empty).
	translations := map[string]string{
		"__title__": "系统概览",
	}
	for _, u := range units {
		if u.NodeType == "paragraph" && len(u.MarkTypes) == 1 && u.MarkTypes[0] == "code" {
			// Simulate LLM keeping code-marked span verbatim or translating.
			translations[u.ID] = u.Text
			continue
		}
		translations[u.ID] = "[ZH] " + u.Text
	}

	translatedTitle, translatedBody, err := plan.Apply("System Overview", translations)
	if err != nil {
		t.Fatalf("plan.Apply failed: %v", err)
	}
	if translatedTitle != "系统概览" {
		t.Fatalf("translatedTitle = %q, want 系统概览", translatedTitle)
	}

	verdict, issues = kdoc.NewFormal().Validate(translatedBody)
	if verdict != kdoc.VerdictValid {
		t.Fatalf("translated KDoc failed formal validation: %v", issues)
	}

	// Verify original source map was NOT mutated.
	origHeading := source["content"].([]any)[0].(map[string]any)["content"].([]any)[0].(map[string]any)["text"]
	if origHeading != "System Overview" {
		t.Fatalf("source KDoc mutated in place: %v", origHeading)
	}

	// Walk translated blocks and assert byte-for-byte preservation of protected fields.
	srcBlocks := source["content"].([]any)
	dstBlocks := translatedBody["content"].([]any)
	if len(dstBlocks) != len(srcBlocks) {
		t.Fatalf("block count changed: got %d want %d", len(dstBlocks), len(srcBlocks))
	}

	// Check protected blocks strictly equal source byte-for-byte.
	protectedIndices := map[int]string{
		3:  "codeBlock",
		4:  "divider",
		9:  "image(omitted alt)",
		10: "image(empty alt)",
		11: "attachment",
		17: "snippetRef",
		18: "documentRef",
		19: "apiRef",
		20: "embed",
		21: "mathBlock",
		23: "mermaidBlock",
	}
	for idx, label := range protectedIndices {
		srcRaw, _ := json.Marshal(srcBlocks[idx])
		dstRaw, _ := json.Marshal(dstBlocks[idx])
		if string(srcRaw) != string(dstRaw) {
			t.Fatalf("%s at index %d changed:\ngot:  %s\nwant: %s", label, idx, dstRaw, srcRaw)
		}
	}

	// Check block IDs across every top-level block stayed identical.
	for i := range srcBlocks {
		srcID := srcBlocks[i].(map[string]any)["id"]
		dstID := dstBlocks[i].(map[string]any)["id"]
		if srcID != dstID {
			t.Fatalf("block[%d] id changed: got %v want %v", i, dstID, srcID)
		}
	}

	// Check heading attrs, mention, hardBreak, and translated text.
	dstHeading := dstBlocks[0].(map[string]any)
	if !reflect.DeepEqual(dstHeading["attrs"], srcBlocks[0].(map[string]any)["attrs"]) {
		t.Fatalf("heading attrs changed: %+v", dstHeading["attrs"])
	}
	dstHeadingContent := dstHeading["content"].([]any)
	if dstHeadingContent[0].(map[string]any)["text"] != "[ZH] System Overview" {
		t.Fatalf("heading text not translated: %+v", dstHeadingContent[0])
	}
	if !reflect.DeepEqual(dstHeadingContent[2], srcBlocks[0].(map[string]any)["content"].([]any)[2]) {
		t.Fatalf("mention changed: %+v", dstHeadingContent[2])
	}

	// Check paragraph marks: link href, documentLink attrs, highlight, textStyle preserved verbatim.
	dstPara := dstBlocks[1].(map[string]any)
	srcPara := srcBlocks[1].(map[string]any)
	if !reflect.DeepEqual(dstPara["attrs"], srcPara["attrs"]) {
		t.Fatalf("paragraph attrs changed: %+v", dstPara["attrs"])
	}
	dstParaInlines := dstPara["content"].([]any)
	srcParaInlines := srcPara["content"].([]any)
	for i := range srcParaInlines {
		if !reflect.DeepEqual(dstParaInlines[i].(map[string]any)["marks"], srcParaInlines[i].(map[string]any)["marks"]) {
			t.Fatalf("paragraph inline[%d] marks changed:\ngot:  %+v\nwant: %+v", i, dstParaInlines[i].(map[string]any)["marks"], srcParaInlines[i].(map[string]any)["marks"])
		}
	}
	if dstParaInlines[1].(map[string]any)["text"] != "[ZH] API Reference" {
		t.Fatalf("documentLink text not translated: %+v", dstParaInlines[1])
	}
	if dstParaInlines[3].(map[string]any)["text"] != "[ZH] Portal" {
		t.Fatalf("link text not translated: %+v", dstParaInlines[3])
	}

	// Check image with explicit altText: altText translated, assetId/width/height/align preserved.
	dstImg := dstBlocks[8].(map[string]any)["attrs"].(map[string]any)
	if dstImg["altText"] != "[ZH] Architecture diagram" ||
		dstImg["assetId"] != "ast_logo_1" ||
		dstImg["width"] != float64(640) ||
		dstImg["height"] != float64(360) ||
		dstImg["align"] != "center" {
		t.Fatalf("explicit altText image corrupted: %+v", dstImg)
	}

	// Check table attrs, cell attrs (colspan, rowspan, colwidth, background, border), and translated cell text.
	dstTable := dstBlocks[12].(map[string]any)
	if !reflect.DeepEqual(dstTable["attrs"], srcBlocks[12].(map[string]any)["attrs"]) {
		t.Fatalf("table attrs changed: %+v", dstTable["attrs"])
	}
	dstTH := dstTable["content"].([]any)[0].(map[string]any)["content"].([]any)[0].(map[string]any)
	srcTH := srcBlocks[12].(map[string]any)["content"].([]any)[0].(map[string]any)["content"].([]any)[0].(map[string]any)
	if !reflect.DeepEqual(dstTH["attrs"], srcTH["attrs"]) {
		t.Fatalf("tableHeader attrs changed: %+v", dstTH["attrs"])
	}
	if dstTH["content"].([]any)[0].(map[string]any)["content"].([]any)[0].(map[string]any)["text"] != "[ZH] Merged Header" {
		t.Fatalf("tableHeader text not translated: %+v", dstTH)
	}

	// Check callout kind, tab label, and details summary.
	dstCallout := dstBlocks[13].(map[string]any)
	if !reflect.DeepEqual(dstCallout["attrs"], srcBlocks[13].(map[string]any)["attrs"]) {
		t.Fatalf("callout attrs changed: %+v", dstCallout["attrs"])
	}
	dstTab := dstBlocks[15].(map[string]any)["content"].([]any)[0].(map[string]any)
	if dstTab["attrs"].(map[string]any)["label"] != "[ZH] macOS Setup" {
		t.Fatalf("tab label not translated: %+v", dstTab["attrs"])
	}
	dstDetails := dstBlocks[16].(map[string]any)
	if dstDetails["attrs"].(map[string]any)["summary"] != "[ZH] Advanced Options" {
		t.Fatalf("details summary not translated: %+v", dstDetails["attrs"])
	}

	// Check inlineMath preserved byte-identically while adjacent text translated.
	dstMathPara := dstBlocks[22].(map[string]any)["content"].([]any)
	if dstMathPara[0].(map[string]any)["text"] != "[ZH] Euler identity " {
		t.Fatalf("paragraph text before inlineMath not translated: %+v", dstMathPara[0])
	}
	if !reflect.DeepEqual(dstMathPara[1], srcBlocks[22].(map[string]any)["content"].([]any)[1]) {
		t.Fatalf("inlineMath mutated: %+v", dstMathPara[1])
	}
}

func TestTranslationPlanPreservesMinLengthOnEmptyTranslationFallback(t *testing.T) {
	doc := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "p_1",
				"content": []any{map[string]any{"type": "text", "text": "Keep me"}},
			},
			map[string]any{
				"type":  "details",
				"id":    "d_1",
				"attrs": map[string]any{"summary": "Summary"},
				"content": []any{
					map[string]any{"type": "paragraph", "id": "p_2", "content": []any{map[string]any{"type": "text", "text": "Body"}}},
				},
			},
		},
	}
	plan, err := ExtractKDocTranslationPlan(doc)
	if err != nil {
		t.Fatal(err)
	}
	// Simulate LLM returning empty/whitespace strings for units.
	translations := map[string]string{"__title__": "   "}
	for _, u := range plan.Units() {
		translations[u.ID] = "   "
	}
	title, body, err := plan.Apply("Fallback Title", translations)
	if err != nil {
		t.Fatalf("Apply failed on empty fallback: %v", err)
	}
	if title != "Fallback Title" {
		t.Fatalf("title = %q, want Fallback Title", title)
	}
	if verdict, issues := kdoc.NewFormal().Validate(body); verdict != kdoc.VerdictValid {
		t.Fatalf("expected valid KDoc on empty fallback, got %v", issues)
	}
}

func TestTranslateBatchWithChatMockServer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		var req struct {
			Messages []ChatMessage `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Fatal(err)
		}
		var userInput struct {
			SourceLocale string            `json:"sourceLocale"`
			TargetLocale string            `json:"targetLocale"`
			Items        []TranslationUnit `json:"items"`
		}
		if err := json.Unmarshal([]byte(req.Messages[1].Content), &userInput); err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		for _, item := range userInput.Items {
			out[item.ID] = "[" + userInput.TargetLocale + "] " + item.Text
		}
		raw, _ := json.Marshal(map[string]any{"translations": out})
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"model": "mock-translate-model",
			"choices": []map[string]any{
				{
					"message":       map[string]string{"content": string(raw)},
					"finish_reason": "stop",
				},
			},
			"usage": map[string]int{
				"prompt_tokens":     15,
				"completion_tokens": 12,
				"total_tokens":      27,
			},
		})
	}))
	defer srv.Close()

	client := NewClient(EnvConfig{
		AllowLoopback:  true,
		RequestTimeout: 5 * time.Second,
		ProbeTimeout:   time.Second,
	})
	ep := ResolvedEndpoint{
		Capability: CapabilityChat,
		Source:     SourceOrganization,
		BaseURL:    srv.URL + "/v1",
		Model:      "mock-translate-model",
	}
	plan, err := ExtractKDocTranslationPlan(full19BlockMatrixFixture())
	if err != nil {
		t.Fatal(err)
	}
	batches := plan.BuildBatches("Doc Title", 5)
	if len(batches) < 2 {
		t.Fatalf("expected multiple batches for 19-block matrix, got %d", len(batches))
	}
	allTranslations := map[string]string{}
	for _, b := range batches {
		res, err := TranslateBatchWithChat(context.Background(), client, ep, "en", "fr", b)
		if err != nil {
			t.Fatalf("batch %d failed: %v", b.Index, err)
		}
		for k, v := range res.Translations {
			allTranslations[k] = v
		}
	}
	title, translated, err := plan.Apply("Doc Title", allTranslations)
	if err != nil {
		t.Fatalf("Apply failed: %v", err)
	}
	if title != "[fr] Doc Title" {
		t.Fatalf("title = %q", title)
	}
	if verdict, issues := kdoc.NewFormal().Validate(translated); verdict != kdoc.VerdictValid {
		t.Fatalf("translated invalid: %v", issues)
	}
}

func TestStreamingTranslationExtractorAndStreamChat(t *testing.T) {
	allowed := map[string]struct{}{"__title__": {}, "u0": {}, "u1": {}}
	got := map[string]string{}
	ext := newStreamingTranslationExtractor(allowed, func(unitID, delta string) error {
		got[unitID] += delta
		return nil
	})
	payload := `{"translations":{"__title__":"User Guide","u0":"Line 1\nLine \"2\"","u1":"Unicode \u4e2d\u6587 \ud83d\ude00"}}`
	// Feed in tiny chunks splitting escape sequences and surrogate pairs.
	for i := 0; i < len(payload); i += 3 {
		end := i + 3
		if end > len(payload) {
			end = len(payload)
		}
		if err := ext.Feed(payload[i:end]); err != nil {
			t.Fatalf("Feed error: %v", err)
		}
	}
	if got["__title__"] != "User Guide" {
		t.Fatalf("title = %q", got["__title__"])
	}
	if got["u0"] != "Line 1\nLine \"2\"" {
		t.Fatalf("u0 = %q", got["u0"])
	}
	if got["u1"] != "Unicode 中文 😀" {
		t.Fatalf("u1 = %q", got["u1"])
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		chunks := []string{
			`{"translations":{"__title__":"Hello`,
			` World","u0":"Translated`,
			` body"}}`,
		}
		for _, c := range chunks {
			data, _ := json.Marshal(map[string]any{
				"model": "mock-stream",
				"choices": []map[string]any{
					{"delta": map[string]string{"content": c}},
				},
			})
			_, _ = w.Write([]byte("data: " + string(data) + "\n\n"))
			if flusher != nil {
				flusher.Flush()
			}
		}
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
		if flusher != nil {
			flusher.Flush()
		}
	}))
	defer srv.Close()

	client := NewClient(EnvConfig{
		AllowLoopback:  true,
		RequestTimeout: 5 * time.Second,
		ProbeTimeout:   time.Second,
	})
	ep := ResolvedEndpoint{
		Capability: CapabilityChat,
		Source:     SourceOrganization,
		BaseURL:    srv.URL + "/v1",
		Model:      "mock-stream",
	}
	streamed := map[string]string{}
	res, err := TranslateBatchStreamWithChat(context.Background(), client, ep, "zh-CN", "en-US", TranslationBatch{
		Index: 0,
		Items: []TranslationUnit{
			{ID: "__title__", Kind: UnitTitle, NodeType: "document", Text: "你好世界"},
			{ID: "u0", Kind: UnitInlineText, NodeType: "paragraph", Text: "正文"},
		},
	}, func(unitID, delta string) error {
		streamed[unitID] += delta
		return nil
	})
	if err != nil {
		t.Fatalf("TranslateBatchStreamWithChat failed: %v", err)
	}
	if res.Translations["__title__"] != "Hello World" || streamed["__title__"] != "Hello World" {
		t.Fatalf("title mismatch: res=%q streamed=%q", res.Translations["__title__"], streamed["__title__"])
	}
	if res.Translations["u0"] != "Translated body" || streamed["u0"] != "Translated body" {
		t.Fatalf("u0 mismatch: res=%q streamed=%q", res.Translations["u0"], streamed["u0"])
	}
}

func TestStreamEmitterCoversAll19KDocBlocksAndMarks(t *testing.T) {
	fixture := full19BlockMatrixFixture()
	plan, err := ExtractKDocTranslationPlan(fixture)
	if err != nil {
		t.Fatalf("ExtractKDocTranslationPlan failed: %v", err)
	}
	emitter := plan.NewStreamEmitter()
	segs := emitter.Segments()

	// Verify unit IDs in stream segments match plan.Units() 1:1 in exact order.
	var segUnitIDs []string
	for _, seg := range segs {
		if seg.Kind == StreamSegUnit {
			segUnitIDs = append(segUnitIDs, seg.UnitID)
		}
	}
	units := plan.Units()
	if len(segUnitIDs) != len(units) {
		t.Fatalf("unit count mismatch: stream=%d plan=%d", len(segUnitIDs), len(units))
	}
	for i, u := range units {
		if segUnitIDs[i] != u.ID {
			t.Fatalf("unit[%d] id mismatch: stream=%q plan=%q", i, segUnitIDs[i], u.ID)
		}
	}

	// Simulate batched SSE streaming across DefaultTranslateBatchSize boundaries.
	batches := plan.BuildBatches("System Overview", DefaultTranslateBatchSize)
	var rendered strings.Builder
	for _, batch := range batches {
		batchTranslations := make(map[string]string, len(batch.Items))
		for _, item := range batch.Items {
			translated := "[ZH] " + item.Text
			batchTranslations[item.ID] = translated
			if item.ID == "__title__" {
				continue
			}
			// Stream in two chunks to verify active-unit continuation.
			mid := len(translated) / 2
			if mid > 0 {
				rendered.WriteString(emitter.EmitUnitDelta(item.ID, translated[:mid]))
			}
			rendered.WriteString(emitter.EmitUnitDelta(item.ID, translated[mid:]))
		}
		rendered.WriteString(emitter.FinishBatch(batch.Items, batchTranslations))
	}
	rendered.WriteString(emitter.FlushRemaining())
	md := rendered.String()

	requiredSnippets := []string{
		"# [ZH] System Overview",
		"**_[ZH] Read _**",
		"`[ZH] DOCFABRIC_API_KEY`",
		"[[ZH) Portal](https://docs.example.test/portal#blk_heading)",
		"> [ZH] Quoted guidance.",
		"```go\npackage main\nfunc main() { println(\"Hello World\") }\n```",
		"\n---\n",
		"- [ZH] Bullet item one",
		"3. [ZH] Ordered step three",
		"- [x] [ZH] Completed checklist item",
		"> [图片] [ZH] Architecture diagram",
		"> [图片] 保留原图片引用",
		"> [附件] 保留原附件引用",
		"| [ZH] Merged Header |  |",
		"| --- | --- |",
		"| [ZH] Cell Alpha | [ZH] Cell Beta |",
		":::callout[warning]",
		":::steps",
		":::step",
		":::tabs",
		":::tab[(ZH) macOS Setup]",
		":::details[(ZH) Advanced Options]",
		"> [引用片段] 保留原片段引用",
		"> [文档引用] 保留原文档引用",
		"> [API 引用] 保留原 API 引用",
		"> [外部嵌入 · YouTube] 保留原嵌入内容",
	}
	for _, snippet := range requiredSnippets {
		if !strings.Contains(md, snippet) {
			t.Fatalf("streamed markdown missing %q\nfull markdown:\n%s", snippet, md)
		}
	}
}

func TestStreamEmitterTableEscapingCodeFenceAndBatchFlushEdgeCases(t *testing.T) {
	doc := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "table",
				"id":   "tbl_1",
				"content": []any{
					map[string]any{
						"type": "tableRow",
						"id":   "r1",
						"content": []any{
							map[string]any{"type": "tableHeader", "id": "h1", "content": []any{map[string]any{"type": "paragraph", "id": "hp1", "content": []any{map[string]any{"type": "text", "text": "Key"}}}}},
							map[string]any{"type": "tableHeader", "id": "h2", "content": []any{map[string]any{"type": "paragraph", "id": "hp2", "content": []any{}}}},
						},
					},
					map[string]any{
						"type": "tableRow",
						"id":   "r2",
						"content": []any{
							map[string]any{"type": "tableCell", "id": "c1", "content": []any{map[string]any{"type": "paragraph", "id": "cp1", "content": []any{map[string]any{"type": "text", "text": "a|b\nc"}}}}},
							map[string]any{"type": "tableCell", "id": "c2", "content": []any{map[string]any{"type": "paragraph", "id": "cp2", "content": []any{map[string]any{"type": "text", "text": "ok"}}}}},
						},
					},
				},
			},
			map[string]any{
				"type":  "codeBlock",
				"id":    "cb_nested_ticks",
				"attrs": map[string]any{"language": "markdown"},
				"content": []any{
					map[string]any{"type": "text", "text": "```ts\nconst x = 1;\n```"},
				},
			},
			map[string]any{
				"type":    "paragraph",
				"id":      "p_after",
				"content": []any{map[string]any{"type": "text", "text": "After code"}},
			},
		},
	}

	plan, err := ExtractKDocTranslationPlan(doc)
	if err != nil {
		t.Fatal(err)
	}
	emitter := plan.NewStreamEmitter()
	units := plan.Units()

	// Batch 0: only u0 ("Key"), followed by empty tableHeader cell, separator, and Row 1.
	b0 := []TranslationUnit{units[0]}
	var out0 strings.Builder
	out0.WriteString(emitter.EmitUnitDelta("u0", "键"))
	out0.WriteString(emitter.FinishBatch(b0, map[string]string{"u0": "键"}))
	// Immediately after Batch 0, Row 0 + empty cell + separator MUST be closed so table renders!
	if !strings.Contains(out0.String(), "| 键 |  |\n| --- | --- |") {
		t.Fatalf("expected immediate table header + separator flush after batch 0, got: %q", out0.String())
	}

	// Batch 1: u1 ("a|b\nc"), u2 ("ok"), skipping u2 live delta to test FinishBatch fallback/fill.
	b1 := []TranslationUnit{units[1], units[2]}
	var out1 strings.Builder
	out1.WriteString(emitter.EmitUnitDelta("u1", "甲|乙\n丙"))
	out1.WriteString(emitter.FinishBatch(b1, map[string]string{"u1": "甲|乙\n丙", "u2": ""}))
	if !strings.Contains(out1.String(), "\n| 甲\\|乙 丙 | ok |") {
		t.Fatalf("expected escaped pipe/newline + fallback cell fill, got: %q", out1.String())
	}
	// Standalone 4-backtick codeBlock between b1 and b2 flushes right at FinishBatch,
	// while p_after's prefix waits for b2.
	if !strings.Contains(out1.String(), "````markdown\n```ts\nconst x = 1;\n```\n````") {
		t.Fatalf("expected 4-backtick codeBlock flush between batches, got: %q", out1.String())
	}

	var out2 strings.Builder
	out2.WriteString(emitter.EmitUnitDelta("u3", "代码之后"))
	out2.WriteString(emitter.FinishBatch([]TranslationUnit{units[3]}, map[string]string{"u3": "代码之后"}))
	out2.WriteString(emitter.FlushRemaining())
	if !strings.Contains(out2.String(), "\n\n代码之后") {
		t.Fatalf("expected final paragraph after codeBlock, got: %q", out2.String())
	}

	// Verify out-of-order JSON key emission (for example "u10" sorted before "u7".."u9")
	// buffers out-of-order units and emits every unit in exact document order.
	oooDoc := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": func() []any {
			blocks := make([]any, 0, 12)
			for i := 0; i < 12; i++ {
				blocks = append(blocks, map[string]any{
					"type":    "paragraph",
					"id":      fmt.Sprintf("p_%d", i),
					"content": []any{map[string]any{"type": "text", "text": fmt.Sprintf("Line %d", i)}},
				})
			}
			return blocks
		}(),
	}
	oooPlan, err := ExtractKDocTranslationPlan(oooDoc)
	if err != nil {
		t.Fatal(err)
	}
	oooEmitter := oooPlan.NewStreamEmitter()
	oooUnits := oooPlan.Units()
	var oooOut strings.Builder
	// First emit u0..u6 in order.
	for i := 0; i < 7; i++ {
		id := oooUnits[i].ID
		oooOut.WriteString(oooEmitter.EmitUnitDelta(id, "T-"+id))
		oooOut.WriteString(oooEmitter.FinishBatch([]TranslationUnit{oooUnits[i]}, map[string]string{id: "T-" + id}))
	}
	// Next batch [u7, u8, u9, u10] arrives sorted lexicographically: u10, u7, u8, u9!
	oooOut.WriteString(oooEmitter.EmitUnitDelta("u10", "T-u10"))
	oooOut.WriteString(oooEmitter.EmitUnitDelta("u7", "T-u7"))
	oooOut.WriteString(oooEmitter.EmitUnitDelta("u8", "T-u8"))
	oooOut.WriteString(oooEmitter.EmitUnitDelta("u9", "T-u9"))
	oooOut.WriteString(oooEmitter.FinishBatch(oooUnits[7:11], map[string]string{
		"u7":  "T-u7",
		"u8":  "T-u8",
		"u9":  "T-u9",
		"u10": "T-u10",
	}))
	oooOut.WriteString(oooEmitter.EmitUnitDelta("u11", "T-u11"))
	oooOut.WriteString(oooEmitter.FinishBatch(oooUnits[11:], map[string]string{"u11": "T-u11"}))
	oooOut.WriteString(oooEmitter.FlushRemaining())
	wantOrder := "T-u7\n\nT-u8\n\nT-u9\n\nT-u10\n\nT-u11"
	if !strings.Contains(oooOut.String(), wantOrder) {
		t.Fatalf("expected out-of-order units to flush in document order %q, got:\n%s", wantOrder, oooOut.String())
	}
}

func TestExtractAndApplyKDocDrawingBlockProtected(t *testing.T) {
	drawingAttrs := map[string]any{
		"drawingId": "drw_protected_1",
		"version":   float64(7),
		"title":     "Service Architecture Canvas",
	}
	source := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "paragraph",
				"id":      "p_intro",
				"content": []any{map[string]any{"type": "text", "text": "System overview."}},
			},
			map[string]any{
				"type":  "drawingBlock",
				"id":    "blk_drawing",
				"attrs": drawingAttrs,
			},
		},
	}

	plan, err := ExtractKDocTranslationPlan(source)
	if err != nil {
		t.Fatalf("ExtractKDocTranslationPlan: %v", err)
	}
	for _, u := range plan.Units() {
		if u.BlockID == "blk_drawing" || strings.Contains(u.Text, "drw_protected_1") || strings.Contains(u.Text, "Service Architecture Canvas") {
			t.Fatalf("drawingBlock leaked into translation units: %+v", u)
		}
	}

	translations := map[string]string{"__title__": "系统架构"}
	for _, u := range plan.Units() {
		translations[u.ID] = "系统概览。"
	}
	_, translatedBody, err := plan.Apply("System Architecture", translations)
	if err != nil {
		t.Fatalf("plan.Apply: %v", err)
	}

	srcRaw, _ := json.Marshal(source["content"].([]any)[1])
	dstRaw, _ := json.Marshal(translatedBody["content"].([]any)[1])
	if string(srcRaw) != string(dstRaw) {
		t.Fatalf("drawingBlock was modified during translation:\ngot:  %s\nwant: %s", dstRaw, srcRaw)
	}

	// Streaming Markdown preview must expose only safe title placeholder and never raw IDs/coordinates.
	emitter := plan.NewStreamEmitter()
	var streamOut strings.Builder
	for _, u := range plan.Units() {
		streamOut.WriteString(emitter.EmitUnitDelta(u.ID, translations[u.ID]))
	}
	streamOut.WriteString(emitter.FinishBatch(plan.Units(), translations))
	streamOut.WriteString(emitter.FlushRemaining())
	rendered := streamOut.String()
	if !strings.Contains(rendered, "[画板]") || !strings.Contains(rendered, "Service Architecture Canvas") {
		t.Fatalf("stream rendering missing safe drawing placeholder: %q", rendered)
	}
	if strings.Contains(rendered, "drw_protected_1") {
		t.Fatalf("stream rendering leaked drawingId: %q", rendered)
	}
}

func TestBuildBatchesGroupsByBudgetNotPerSpan(t *testing.T) {
	plan := &TranslationPlan{}
	for i := 0; i < 30; i++ {
		plan.targets = append(plan.targets, unitTarget{
			unit: TranslationUnit{
				ID:      fmt.Sprintf("u%d", i),
				BlockID: fmt.Sprintf("b%d", i/5), // five short spans per block
				Kind:    UnitInlineText,
				Text:    strings.Repeat("word ", 20),
			},
		})
	}
	batches := plan.BuildBatches("Title", DefaultTranslateBatchSize)
	if len(batches) > 4 {
		t.Fatalf("budget batching produced %d batches, want <=4", len(batches))
	}
	total := 0
	for _, batch := range batches {
		total += len(batch.Items)
		runes := 0
		for _, item := range batch.Items {
			runes += len([]rune(item.Text))
		}
		if runes > DefaultTranslateBatchRunes {
			t.Fatalf("batch %d carries %d runes over budget", batch.Index, runes)
		}
	}
	if total != 31 {
		t.Fatalf("batches carry %d units, want 31", total)
	}
}

func TestMissingUnitsReportsUntranslatedIDs(t *testing.T) {
	plan := &TranslationPlan{}
	plan.targets = []unitTarget{
		{unit: TranslationUnit{ID: "a", Text: "one"}},
		{unit: TranslationUnit{ID: "b", Text: "two"}},
	}
	missing := plan.MissingUnits(map[string]string{"a": "eins"})
	if len(missing) != 1 || missing[0] != "b" {
		t.Fatalf("missing = %v", missing)
	}
}
