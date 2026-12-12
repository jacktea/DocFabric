import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MARK_ORDER,
  applyNaturalDegradationMark,
  calloutAlertTag,
  codeFenceFor,
  escapeTableCellPipes,
  indentContinuationLines,
  markOrder,
  prefixLines,
  wrapInlineCode,
} from "../src/primitives.ts";
import {
  serializeCalloutMarkdown,
  serializeDetailsMarkdown,
  serializeStepsMarkdown,
  serializeTabsMarkdown,
} from "../src/containers.ts";

test("callout kinds map to the four GFM alert tags", () => {
  assert.equal(calloutAlertTag("info"), "NOTE");
  assert.equal(calloutAlertTag("tip"), "TIP");
  assert.equal(calloutAlertTag("warning"), "WARNING");
  assert.equal(calloutAlertTag("danger"), "CAUTION");
  assert.equal(calloutAlertTag("unknown"), "NOTE");
  assert.equal(calloutAlertTag(undefined), "NOTE");
});

test("callout serializes as a GFM alert quote without a localized label", () => {
  assert.equal(
    serializeCalloutMarkdown({
      kind: "warning",
      body: "注意限流",
      firstBlockIsParagraph: true,
    }),
    "> [!WARNING]\n> 注意限流",
  );
  assert.equal(
    serializeCalloutMarkdown({
      kind: "info",
      body: "列表：\n- a\n- b",
      firstBlockIsParagraph: false,
    }),
    "> [!NOTE]\n>\n> 列表：\n> - a\n> - b",
  );
  assert.equal(
    serializeCalloutMarkdown({
      kind: "tip",
      body: "",
      firstBlockIsParagraph: true,
    }),
    "> [!TIP]",
  );
});

test("details expand statically with a quoted summary and body", () => {
  assert.equal(
    serializeDetailsMarkdown({
      summary: "高级说明",
      fallbackSummary: "详情",
      body: "内部实现",
    }),
    "> **高级说明**\n>\n> 内部实现",
  );
  assert.equal(
    serializeDetailsMarkdown({
      summary: "  ",
      fallbackSummary: "Details",
      body: "",
    }),
    "> **Details**",
  );
});

test("tabs expand into deterministic level-4 sections", () => {
  assert.equal(
    serializeTabsMarkdown({
      tabs: [
        { label: "curl", body: "curl https://api.example.com" },
        { label: " Go ", body: "go get docfabric" },
        { label: "", body: "no label" },
      ],
    }),
    [
      "#### curl",
      "",
      "curl https://api.example.com",
      "",
      "#### Go",
      "",
      "go get docfabric",
      "",
      "#### Tab",
      "",
      "no label",
    ].join("\n"),
  );
  assert.equal(
    serializeTabsMarkdown({ tabs: [{ label: "Only", body: "" }] }),
    "#### Only",
  );
});

test("steps expand into a plain numbered list separated by blank lines", () => {
  assert.equal(
    serializeStepsMarkdown({ steps: ["申请密钥", "调用接口"] }),
    "1. 申请密钥\n\n2. 调用接口",
  );
  assert.equal(
    serializeStepsMarkdown({
      steps: ["first line\n- nested", ""],
    }),
    "1. first line\n   - nested\n\n2. ",
  );
  assert.equal(serializeStepsMarkdown({ steps: [] }), "");
});

test("metadata suffixes are appended as a separate line for source diffs", () => {
  assert.equal(
    serializeCalloutMarkdown({
      kind: "warning",
      body: "body",
      firstBlockIsParagraph: true,
      suffix: "<!-- id=c1 -->",
    }),
    "> [!WARNING]\n> body\n<!-- id=c1 -->",
  );
  assert.equal(
    serializeDetailsMarkdown({
      summary: "s",
      fallbackSummary: "详情",
      body: "b",
      suffix: "<!-- id=d1 -->",
    }),
    "> **s**\n>\n> b\n<!-- id=d1 -->",
  );
  assert.equal(
    serializeTabsMarkdown({
      tabs: [{ label: "t", body: "b" }],
      suffix: "<!-- id=t1 -->",
    }),
    "#### t\n\nb\n<!-- id=t1 -->",
  );
  assert.equal(
    serializeStepsMarkdown({ steps: ["a", "b"], suffix: "<!-- id=s1 -->" }),
    "1. a\n\n2. b\n<!-- id=s1 -->",
  );
});

test("shared primitives pin escaping, fences and mark order", () => {
  assert.equal(escapeTableCellPipes("值 | 备注"), "值 \\| 备注");
  assert.equal(escapeTableCellPipes("已转义 \\| 保持"), "已转义 \\| 保持");
  assert.equal(wrapInlineCode("a`b"), "`` a`b ``");
  assert.equal(wrapInlineCode("plain"), "`plain`");
  assert.equal(codeFenceFor("```ts\nx\n```"), "````");
  assert.equal(prefixLines("a\n\nb", "> "), "> a\n>\n> b");
  assert.equal(indentContinuationLines("a\nb", "1. ", "   "), "1. a\n   b");
  assert.equal(applyNaturalDegradationMark("text"), "text");
  assert.equal(markOrder("bold"), MARK_ORDER.bold);
  assert.equal(markOrder("unknown"), 99);
  assert.equal(MARK_ORDER.underline, 6);
  assert.equal(MARK_ORDER.highlight, 5);
});
