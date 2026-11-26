package ai

import (
	"context"
	"encoding/json"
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
