package ai

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func assertValidKDoc(t *testing.T, doc map[string]any) {
	t.Helper()
	verdict, issues := kdoc.NewFormal().Validate(doc)
	if verdict != kdoc.VerdictValid {
		raw, _ := json.MarshalIndent(doc, "", "  ")
		t.Fatalf("expected valid KDoc V1, got issues=%+v\ndoc=%s", issues, raw)
	}
}

func TestConvertAuthoringOutputToKDoc_RichMarkdownAllAllowedBlocks(t *testing.T) {
	md := `# Getting Started

Intro with **bold**, *italic*, ~~strike~~, ++underline++, inline ` + "`code`" + `, and [Docs](https://docs.example.com/guide).

---

- First bullet item
- Second bullet item

1. Step one
2. Step two

- [ ] Unchecked item
- [x] Checked item

> Quoted insight

> [!TIP]
> Helpful callout body.

` + "```go\nfmt.Println(\"hello\")\n```" + `

| Column A | Column B |
| --- | --- |
| Val 1 | Val 2 |

:::steps
:::step
Install SDK
:::
:::step
Configure token
:::
:::

:::tabs
:::tab[macOS]
Run brew install
:::
:::tab[Linux]
Run apt install
:::
:::

:::details[Advanced options]
More details inside collapsible section.
:::`

	res, err := ConvertAuthoringOutputToKDoc(md, ConvertOptions{IDPrefix: "doc_gen"})
	if err != nil {
		t.Fatalf("ConvertAuthoringOutputToKDoc failed: %v", err)
	}
	if res.DegradedCount != 0 {
		t.Fatalf("expected 0 degraded elements for valid rich markdown, got %d", res.DegradedCount)
	}
	assertValidKDoc(t, res.Document)

	content := res.Document["content"].([]any)
	seenTypes := map[string]bool{}
	for _, blk := range content {
		m := blk.(map[string]any)
		seenTypes[m["type"].(string)] = true
	}
	for _, want := range []string{
		"heading", "paragraph", "divider", "bulletList", "orderedList",
		"taskList", "blockquote", "callout", "codeBlock", "table", "steps", "tabs", "details",
	} {
		if !seenTypes[want] {
			t.Fatalf("missing expected block type %q in %#v", want, seenTypes)
		}
	}
}

func TestConvertAuthoringOutputToKDoc_SingleSourceBlockIDPreservation(t *testing.T) {
	selected := map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": []any{
			map[string]any{
				"type": "paragraph",
				"id":   "blk_original_1",
				"content": []any{
					map[string]any{"type": "text", "text": "Old paragraph."},
				},
			},
		},
	}
	blockID, blockType, ok := ExtractSingleSourceBlock(selected)
	if !ok || blockID != "blk_original_1" || blockType != "paragraph" {
		t.Fatalf("unexpected ExtractSingleSourceBlock result: (%q, %q, %v)", blockID, blockType, ok)
	}

	// Single compatible paragraph rewrite preserves source block ID.
	res, err := ConvertAuthoringOutputToKDoc("Updated crisp paragraph.", ConvertOptions{
		SingleSourceBlockID:   blockID,
		SingleSourceBlockType: blockType,
	})
	if err != nil {
		t.Fatalf("single rewrite conversion failed: %v", err)
	}
	assertValidKDoc(t, res.Document)
	if !res.PreservedSourceID {
		t.Fatalf("expected PreservedSourceID=true for single compatible rewrite")
	}
	content := res.Document["content"].([]any)
	if gotID := content[0].(map[string]any)["id"]; gotID != "blk_original_1" {
		t.Fatalf("expected preserved ID blk_original_1, got %v", gotID)
	}

	// Multi-block output must allocate fresh unique IDs.
	multi, err := ConvertAuthoringOutputToKDoc("First paragraph.\n\nSecond paragraph.", ConvertOptions{
		SingleSourceBlockID:   blockID,
		SingleSourceBlockType: blockType,
	})
	if err != nil {
		t.Fatalf("multi block conversion failed: %v", err)
	}
	assertValidKDoc(t, multi.Document)
	if multi.PreservedSourceID {
		t.Fatalf("expected PreservedSourceID=false for multi-block output")
	}
	multiContent := multi.Document["content"].([]any)
	if len(multiContent) != 2 || multiContent[0].(map[string]any)["id"] == "blk_original_1" {
		t.Fatalf("expected fresh unique block IDs, got %#v", multiContent)
	}

	// Structurizing single paragraph into table/steps allocates fresh ID.
	tableRes, err := ConvertAuthoringOutputToKDoc("| A | B |\n| --- | --- |\n| 1 | 2 |", ConvertOptions{
		SingleSourceBlockID:   blockID,
		SingleSourceBlockType: blockType,
	})
	if err != nil {
		t.Fatalf("table conversion failed: %v", err)
	}
	assertValidKDoc(t, tableRes.Document)
	if tableRes.PreservedSourceID {
		t.Fatalf("expected PreservedSourceID=false when paragraph converts into compound table")
	}
}

func TestConvertAuthoringOutputToKDoc_BlocksXSSAndForgedEntities(t *testing.T) {
	// 1. Raw HTML/script/iframe/javascript: link in Markdown.
	evilMD := "Safe intro <script>alert(1)</script><b>bold</b> <iframe src='evil'></iframe> " +
		"![forged diagram](https://evil.example/img.png) [click](javascript:alert(1))."
	res, err := ConvertAuthoringOutputToKDoc(evilMD, ConvertOptions{})
	if err != nil {
		t.Fatalf("evil markdown conversion failed: %v", err)
	}
	assertValidKDoc(t, res.Document)
	if res.DegradedCount == 0 {
		t.Fatalf("expected DegradedCount > 0 for malicious markdown")
	}
	rawOut, _ := json.Marshal(res.Document)
	outStr := string(rawOut)
	for _, forbidden := range []string{"<script", "alert(1)", "javascript:", "<iframe", `"type":"image"`, `"type":"link"`} {
		if strings.Contains(outStr, forbidden) {
			t.Fatalf("output must not contain %q, got %s", forbidden, outStr)
		}
	}
	if !strings.Contains(outStr, "Safe intro") || !strings.Contains(outStr, "forged diagram") {
		t.Fatalf("expected safe plain text preservation, got %s", outStr)
	}

	// 2. Structured JSON payload attempting forged snippetRef / documentRef / apiRef / mention / image / duplicate IDs.
	forgedJSON := `{
		"schema": "kdoc",
		"version": 1,
		"type": "document",
		"content": [
			{"type": "html", "id": "dup", "text": "<script>x()</script>Fallback HTML text"},
			{"type": "snippetRef", "id": "dup", "attrs": {"snippetId": "forged-snip-1", "revision": 99}},
			{"type": "documentRef", "id": "d1", "attrs": {"documentId": "forged-doc-1", "blockId": "b1"}},
			{"type": "apiRef", "id": "a1", "attrs": {"apiDefinitionId": "forged-api-1"}},
			{"type": "image", "id": "img1", "attrs": {"assetId": "forged-asset-1", "altText": "diagram caption"}},
			{"type": "paragraph", "id": "dup", "content": [
				{"type": "mention", "attrs": {"userId": "forged-user"}},
				{"type": "text", "text": "Visit", "marks": [{"type": "link", "attrs": {"href": "javascript:void(0)"}}, {"type": "bold"}]},
				{"type": "text", "text": "Legit ref", "marks": [{"type": "documentLink", "attrs": {"occurrenceId": "occ1", "documentId": "doc9"}}]}
			]}
		]
	}`
	jsonRes, err := ConvertAuthoringOutputToKDoc(forgedJSON, ConvertOptions{})
	if err != nil {
		t.Fatalf("forged JSON conversion failed: %v", err)
	}
	assertValidKDoc(t, jsonRes.Document)
	if jsonRes.DegradedCount < 5 {
		t.Fatalf("expected degraded count >= 5 for forged JSON entities, got %d", jsonRes.DegradedCount)
	}
	jsonBytes, _ := json.Marshal(jsonRes.Document)
	jsonText := string(jsonBytes)
	for _, banned := range []string{"snippetRef", "documentRef", "apiRef", "mention", `"type":"image"`, "forged-snip-1", "javascript:", "documentLink", "<script"} {
		if strings.Contains(jsonText, banned) {
			t.Fatalf("forged token %q leaked into converted KDoc: %s", banned, jsonText)
		}
	}
	if !strings.Contains(jsonText, "Fallback HTML text") || !strings.Contains(jsonText, "diagram caption") || !strings.Contains(jsonText, `"type":"bold"`) {
		t.Fatalf("expected degraded safe text and valid bold mark in %s", jsonText)
	}

	// 3. Malformed / unclosed directives and unclosed <script> tags must never hang or leak.
	malformed := "Hello <script>evil_unclosed()\n\n:::\n:::step lone step\n:::unknown\n:::steps\n:::step\nStep A\n"
	malRes, err := ConvertAuthoringOutputToKDoc(malformed, ConvertOptions{})
	if err != nil {
		t.Fatalf("malformed conversion failed: %v", err)
	}
	assertValidKDoc(t, malRes.Document)
	malBytes, _ := json.Marshal(malRes.Document)
	if strings.Contains(string(malBytes), "evil_unclosed") || strings.Contains(string(malBytes), "<script") {
		t.Fatalf("unclosed script leaked into KDoc: %s", malBytes)
	}
}

func TestConvertAuthoringOutputSupportsMathBlockAndInlineMath(t *testing.T) {
	raw := "Formula $e^{i\\pi} + 1 = 0$ and price $5 and $10.\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$"
	res, err := ConvertAuthoringOutputToKDoc(raw, ConvertOptions{IDPrefix: "math_ai"})
	if err != nil {
		t.Fatalf("ConvertAuthoringOutputToKDoc failed: %v", err)
	}
	assertValidKDoc(t, res.Document)
	blocks, _ := res.Document["content"].([]any)
	if len(blocks) != 2 {
		t.Fatalf("expected 2 blocks, got %d: %+v", len(blocks), blocks)
	}
	p0 := blocks[0].(map[string]any)["content"].([]any)
	if p0[1].(map[string]any)["type"] != "inlineMath" {
		t.Fatalf("expected inlineMath at index 1, got %+v", p0)
	}
	m1 := blocks[1].(map[string]any)
	if m1["type"] != "mathBlock" {
		t.Fatalf("expected mathBlock at index 1, got %+v", m1)
	}
}

func TestConvertAuthoringOutputSupportsMermaidBlock(t *testing.T) {
	raw := "Architecture flow:\n\n```mermaid\nflowchart LR\n  Client --> Server\n```"
	res, err := ConvertAuthoringOutputToKDoc(raw, ConvertOptions{IDPrefix: "mmd_ai"})
	if err != nil {
		t.Fatalf("ConvertAuthoringOutputToKDoc failed: %v", err)
	}
	assertValidKDoc(t, res.Document)
	blocks, _ := res.Document["content"].([]any)
	if len(blocks) != 2 {
		t.Fatalf("expected 2 blocks, got %d: %+v", len(blocks), blocks)
	}
	m1 := blocks[1].(map[string]any)
	if m1["type"] != "mermaidBlock" {
		t.Fatalf("expected mermaidBlock at index 1, got %+v", m1)
	}
	attrs, _ := m1["attrs"].(map[string]any)
	if attrs["code"] != "flowchart LR\n  Client --> Server" {
		t.Fatalf("unexpected mermaid code attrs: %+v", attrs)
	}
}

func TestConvertAuthoringOutputToKDoc_StepsSplitsImplicitListsAndPreservesExplicitNestedLists(t *testing.T) {
	// 1. :::steps containing an ordered list without :::step must split into N steps (not 1 step wrapping orderedList).
	implicitMD := `:::steps
1. **明确测试范围与目标**：确认被测功能。
2. **分析需求与设计资料**：梳理业务规则。
   补充说明：包括异常与边界条件。
3. **拆解测试点**：按模块拆分。
:::`
	res, err := ConvertAuthoringOutputToKDoc(implicitMD, ConvertOptions{IDPrefix: "stp_ai"})
	if err != nil {
		t.Fatalf("ConvertAuthoringOutputToKDoc failed: %v", err)
	}
	assertValidKDoc(t, res.Document)
	blocks := res.Document["content"].([]any)
	if len(blocks) != 1 {
		t.Fatalf("expected 1 top-level steps block, got %d: %+v", len(blocks), blocks)
	}
	stepsNode := blocks[0].(map[string]any)
	if stepsNode["type"] != "steps" {
		t.Fatalf("expected steps block, got %v", stepsNode["type"])
	}
	stepItems := stepsNode["content"].([]any)
	if len(stepItems) != 3 {
		t.Fatalf("expected 3 separate step items, got %d: %+v", len(stepItems), stepItems)
	}
	// Step 2 should retain its continuation paragraph instead of creating a 4th step.
	step2Content := stepItems[1].(map[string]any)["content"].([]any)
	if len(step2Content) != 2 {
		t.Fatalf("expected step 2 to contain 2 blocks (title + continuation), got %d: %+v", len(step2Content), step2Content)
	}

	// 2. Explicit :::step blocks with blank lines between them must not spawn empty phantom steps,
	// and an orderedList explicitly inside :::step must remain a nested list inside that step.
	explicitMD := `:::steps

:::step 准备工作
1. 安装依赖
2. 配置密钥
:::

:::step 运行验证
执行测试命令。
:::

:::`
	expRes, err := ConvertAuthoringOutputToKDoc(explicitMD, ConvertOptions{IDPrefix: "stp_exp"})
	if err != nil {
		t.Fatalf("explicit steps conversion failed: %v", err)
	}
	assertValidKDoc(t, expRes.Document)
	expSteps := expRes.Document["content"].([]any)[0].(map[string]any)["content"].([]any)
	if len(expSteps) != 2 {
		t.Fatalf("expected 2 explicit steps, got %d: %+v", len(expSteps), expSteps)
	}
	firstStepBlocks := expSteps[0].(map[string]any)["content"].([]any)
	if len(firstStepBlocks) != 2 || firstStepBlocks[1].(map[string]any)["type"] != "orderedList" {
		t.Fatalf("expected nested orderedList preserved inside explicit :::step, got %+v", firstStepBlocks)
	}

	// 3. :::step[Title] and :::step{title="..."} syntax with bullet lists and nested callouts must stay inside :::steps.
	bracketMD := `## 编写流程

:::steps
:::step[1. 分析需求与拆解功能]
目标是弄清楚“要验证什么”。

- 逐条阅读需求，形成问题清单
- 识别功能的输入与输出

:::callout[tip]
优先确认歧义点
:::

输出物：需求疑问清单。
:::

:::step[2. 提取测试点]
目标是确定“验证的维度”。

- 按功能点展开
:::

:::step{title="3. 设计并编写用例"}
编写正向与反向用例。
:::
:::`
	bracketRes, err := ConvertAuthoringOutputToKDoc(bracketMD, ConvertOptions{IDPrefix: "stp_brk"})
	if err != nil {
		t.Fatalf("bracket steps conversion failed: %v", err)
	}
	assertValidKDoc(t, bracketRes.Document)
	topBlocks := bracketRes.Document["content"].([]any)
	if len(topBlocks) != 2 || topBlocks[1].(map[string]any)["type"] != "steps" {
		t.Fatalf("expected exactly 2 top-level blocks (heading + steps), got %d: %+v", len(topBlocks), topBlocks)
	}
	brkSteps := topBlocks[1].(map[string]any)["content"].([]any)
	if len(brkSteps) != 3 {
		t.Fatalf("expected 3 steps from :::step[...] and :::step{title=...}, got %d: %+v", len(brkSteps), brkSteps)
	}
	s0Blocks := brkSteps[0].(map[string]any)["content"].([]any)
	if len(s0Blocks) != 5 || s0Blocks[0].(map[string]any)["type"] != "heading" || s0Blocks[2].(map[string]any)["type"] != "bulletList" || s0Blocks[3].(map[string]any)["type"] != "callout" {
		t.Fatalf("expected step 1 to keep heading + paragraph + bulletList + callout + paragraph, got %+v", s0Blocks)
	}
}

func TestDrawingBlockDegradedSafelyWithoutLeakingCoordinates(t *testing.T) {
	input := `{"type":"document","content":[{"type":"drawingBlock","id":"b1","attrs":{"drawingId":"drw_forged","version":9,"title":"Forged Canvas","elements":[{"x":120,"y":340,"w":200}]}},{"type":"drawingBlock","id":"b2","attrs":{"drawingId":"drw_empty_title","version":1,"elements":[{"x":55,"y":88}]}}]}`
	res, err := ConvertAuthoringOutputToKDoc(input, ConvertOptions{IDPrefix: "drw_test"})
	if err != nil {
		t.Fatalf("ConvertAuthoringOutputToKDoc: %v", err)
	}
	assertValidKDoc(t, res.Document)
	if res.DegradedCount < 2 {
		t.Fatalf("expected DegradedCount >= 2, got %d", res.DegradedCount)
	}
	raw, _ := json.Marshal(res.Document)
	s := string(raw)
	for _, forbidden := range []string{"drawingBlock", "drw_forged", "drw_empty_title", `"elements"`, `"x":120`, `"y":340`} {
		if strings.Contains(s, forbidden) {
			t.Fatalf("forged drawing metadata %q leaked into degraded KDoc: %s", forbidden, s)
		}
	}
	if !strings.Contains(s, "Forged Canvas") {
		t.Fatalf("expected safe title degraded as plain text, got %s", s)
	}
}
