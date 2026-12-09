package markdown_test

import (
	"context"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/jacktea/DocFabric/backend/internal/kdoc"
	"github.com/jacktea/DocFabric/backend/internal/transfer"
	"github.com/jacktea/DocFabric/backend/internal/transfer/markdown"
	"github.com/jacktea/DocFabric/backend/internal/transfer/nestedfixture"
)

func TestMarkdownRoundTripNumberingOrderedStartAndColumns(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	originalBody := map[string]any{
		"schema":  "kdoc",
		"version": float64(1),
		"type":    "document",
		"content": []any{
			map[string]any{
				"type":    "heading",
				"id":      "h-md-1",
				"attrs":   map[string]any{"level": float64(1), "numbering": true},
				"content": []any{map[string]any{"type": "text", "text": "Introduction"}},
			},
			map[string]any{
				"type":    "heading",
				"id":      "h-md-2",
				"attrs":   map[string]any{"level": float64(2), "numbering": true, "numberingStart": float64(5)},
				"content": []any{map[string]any{"type": "text", "text": "Configuration"}},
			},
			map[string]any{
				"type":  "orderedList",
				"id":    "ol-md-1",
				"attrs": map[string]any{"start": float64(3)},
				"content": []any{
					map[string]any{
						"type": "listItem",
						"id":   "li-md-1",
						"content": []any{
							map[string]any{"type": "paragraph", "id": "p-md-1", "content": []any{map[string]any{"type": "text", "text": "Starts at three"}}},
							map[string]any{
								"type": "bulletList",
								"id":   "bl-md-sub",
								"content": []any{
									map[string]any{"type": "listItem", "id": "li-md-sub", "content": []any{map[string]any{"type": "paragraph", "id": "p-md-sub", "content": []any{map[string]any{"type": "text", "text": "Nested bullet"}}}}},
								},
							},
						},
					},
				},
			},
			map[string]any{
				"type":  "columns",
				"id":    "cols-md-1",
				"attrs": map[string]any{"gap": float64(20)},
				"content": []any{
					map[string]any{
						"type":  "column",
						"id":    "col-md-1",
						"attrs": map[string]any{"width": float64(35)},
						"content": []any{
							map[string]any{"type": "paragraph", "id": "p-cm1", "content": []any{map[string]any{"type": "text", "text": "Left cell text"}}},
							map[string]any{
								"type":    "codeBlock",
								"id":      "cb-cm1",
								"attrs":   map[string]any{"language": "ts"},
								"content": []any{map[string]any{"type": "text", "text": "const cols = 2;"}},
							},
						},
					},
					map[string]any{
						"type":  "column",
						"id":    "col-md-2",
						"attrs": map[string]any{"width": float64(65)},
						"content": []any{
							map[string]any{
								"type": "table",
								"id":   "tbl-cm2",
								"content": []any{
									map[string]any{
										"type": "tableRow",
										"id":   "tr-cm2",
										"content": []any{
											map[string]any{"type": "tableHeader", "id": "th-cm2", "content": []any{map[string]any{"type": "paragraph", "id": "ph-cm2", "content": []any{map[string]any{"type": "text", "text": "Metric"}}}}},
										},
									},
									map[string]any{
										"type": "tableRow",
										"id":   "tr-cm2b",
										"content": []any{
											map[string]any{"type": "tableCell", "id": "tc-cm2", "content": []any{map[string]any{"type": "paragraph", "id": "pc-cm2", "content": []any{map[string]any{"type": "text", "text": "99%"}}}}},
										},
									},
								},
							},
						},
					},
				},
			},
		},
	}

	bundle, err := transfer.BuildSingleDocumentBundle(ctx, &transfer.DocumentContent{
		DocumentID: "doc-md-roundtrip",
		Locale:     "zh-CN",
		Title:      "Introduction",
		Body:       originalBody,
	}, nestedfixture.Resolver())
	if err != nil {
		t.Fatalf("BuildSingleDocumentBundle: %v", err)
	}

	exported := markdown.RenderDocument(bundle, bundle.OrderedDocs[0], markdown.Options{})
	for _, needle := range []string{
		`<!-- docfabric:heading {"numbering":true} -->`,
		`# 1 Introduction`,
		`<!-- docfabric:heading {"numbering":true,"numberingStart":5} -->`,
		`## 1.5 Configuration`,
		`3. Starts at three`,
		`:::columns{gap=20}`,
		`:::column{width=35}`,
		`:::column{width=65}`,
	} {
		if !strings.Contains(exported, needle) {
			t.Errorf("exported Markdown missing %q\n%s", needle, exported)
		}
	}

	parsed, err := markdown.Parse([]byte(exported), markdown.ParseOptions{EntryPath: "roundtrip.md"})
	if err != nil {
		t.Fatalf("markdown.Parse: %v", err)
	}
	if verdict, _ := kdoc.NewFormal().Validate(parsed.Body); verdict != kdoc.VerdictValid {
		t.Fatalf("parsed KDoc body failed Formal schema validation")
	}
	for _, w := range parsed.Warnings {
		if w.Code == coreapi.ImportWarningHTMLStripped {
			t.Errorf("expected zero html_stripped warnings on docfabric:heading metadata, got %+v", w)
		}
	}

	content := parsed.Body["content"].([]any)
	if len(content) != 4 {
		t.Fatalf("expected 4 top-level blocks after round-trip, got %d", len(content))
	}

	h1 := content[0].(map[string]any)
	h1Attrs := h1["attrs"].(map[string]any)
	if h1Attrs["numbering"] != true {
		t.Errorf("expected h1 numbering=true preserved, got %+v", h1Attrs)
	}
	h1Inlines := h1["content"].([]any)
	if h1Inlines[0].(map[string]any)["text"] != "Introduction" {
		t.Errorf("expected stripped clean heading text 'Introduction', got %+v", h1Inlines)
	}

	h2 := content[1].(map[string]any)
	h2Attrs := h2["attrs"].(map[string]any)
	if h2Attrs["numbering"] != true || h2Attrs["numberingStart"] != float64(5) {
		t.Errorf("expected h2 numberingStart=5 preserved, got %+v", h2Attrs)
	}

	ol := content[2].(map[string]any)
	if ol["attrs"].(map[string]any)["start"] != float64(3) {
		t.Errorf("expected orderedList start=3 preserved, got %+v", ol["attrs"])
	}

	cols := content[3].(map[string]any)
	if cols["type"] != "columns" || cols["attrs"].(map[string]any)["gap"] != float64(20) {
		t.Fatalf("expected columns{gap=20} preserved, got %+v", cols)
	}
	colItems := cols["content"].([]any)
	if len(colItems) != 2 {
		t.Fatalf("expected 2 columns preserved, got %d", len(colItems))
	}
	col0 := colItems[0].(map[string]any)
	if col0["attrs"].(map[string]any)["width"] != float64(35) {
		t.Errorf("expected col0 width=35, got %+v", col0["attrs"])
	}
	col0Blocks := col0["content"].([]any)
	if len(col0Blocks) != 2 || col0Blocks[1].(map[string]any)["type"] != "codeBlock" {
		t.Errorf("expected paragraph + fenced codeBlock inside column 0, got %+v", col0Blocks)
	}
	col1Blocks := colItems[1].(map[string]any)["content"].([]any)
	if len(col1Blocks) != 1 || col1Blocks[0].(map[string]any)["type"] != "table" {
		t.Errorf("expected table inside column 1, got %+v", col1Blocks)
	}
}

func TestMarkdownParseNormalizesNestedColumnsAndColumnCountBounds(t *testing.T) {
	t.Parallel()
	mdInput := `
:::columns{gap=16}
:::column{width=50}
Outer A

:::columns
:::column
Inner 1
:::
:::column
Inner 2
:::
:::
:::
:::column{width=50}
Outer B
:::
:::

:::columns
:::column
Only one column
:::
:::
`
	parsed, err := markdown.Parse([]byte(mdInput), markdown.ParseOptions{EntryPath: "illegal-cols.md"})
	if err != nil {
		t.Fatalf("markdown.Parse: %v", err)
	}
	if verdict, _ := kdoc.NewFormal().Validate(parsed.Body); verdict != kdoc.VerdictValid {
		t.Fatalf("expected normalized columns Markdown import to pass Formal validation")
	}
	hasFlattenWarn := false
	for _, w := range parsed.Warnings {
		if w.Code == coreapi.ImportWarningStyleIgnored {
			hasFlattenWarn = true
		}
	}
	if !hasFlattenWarn {
		t.Errorf("expected ImportWarningStyleIgnored when flattening nested columns")
	}
	blocks := parsed.Body["content"].([]any)
	if len(blocks) != 2 {
		t.Fatalf("expected 2 top-level blocks (outer columns + unwrapped single column paragraph), got %d", len(blocks))
	}
	if blocks[0].(map[string]any)["type"] != "columns" || blocks[1].(map[string]any)["type"] != "paragraph" {
		t.Errorf("unexpected normalized top-level blocks: %+v", blocks)
	}
}
