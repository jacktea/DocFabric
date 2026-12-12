import { test } from "node:test";
import assert from "node:assert/strict";
import { kdocToMarkdown, type JSONContent } from "../dist/core/index.js";
import { renderKdocToMarkdown } from "../../kdoc-renderer/src/markdown.ts";

const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});

const paragraph = (value: string): JSONContent => ({
  type: "paragraph",
  attrs: { id: "p-1" },
  content: [text(value)],
});

/**
 * P8-T024 收口锚点：读者端（kdoc-renderer）与编辑器源码 Diff（kdoc-diff）
 * 对 callout/details/tabs/steps/underline 必须逐字节一致。读者端输出是
 * 受保护的对外 Markdown 语义，源码 Diff 跟随它，而不是反过来。
 */
const sharedDocument: JSONContent[] = [
  {
    type: "callout",
    attrs: { id: "c-1", kind: "warning" },
    content: [paragraph("注意限流")],
  },
  {
    type: "details",
    attrs: { id: "d-1", summary: "高级说明" },
    content: [paragraph("内部实现")],
  },
  {
    type: "tabs",
    attrs: { id: "t-1" },
    content: [
      {
        type: "tab",
        attrs: { id: "t-1a", label: "curl" },
        content: [paragraph("curl https://api.example.com")],
      },
      {
        type: "tab",
        attrs: { id: "t-1b", label: "Go" },
        content: [paragraph("go get docfabric")],
      },
    ],
  },
  {
    type: "steps",
    attrs: { id: "s-1" },
    content: [
      {
        type: "step",
        attrs: { id: "s-1a" },
        content: [paragraph("申请密钥")],
      },
      {
        type: "step",
        attrs: { id: "s-1b" },
        content: [paragraph("调用接口")],
      },
    ],
  },
  {
    type: "paragraph",
    attrs: { id: "u-1" },
    content: [text("下划线文本", [{ type: "underline" }])],
  },
];

const expected = [
  "> [!WARNING]",
  "> 注意限流",
  "",
  "> **高级说明**",
  ">",
  "> 内部实现",
  "",
  "#### curl",
  "",
  "curl https://api.example.com",
  "",
  "#### Go",
  "",
  "go get docfabric",
  "",
  "1. 申请密钥",
  "",
  "2. 调用接口",
  "",
  "下划线文本",
].join("\n");

test("kdoc-renderer and kdoc-diff serialize the five aligned constructs byte-identically", () => {
  const readerMarkdown = renderKdocToMarkdown(sharedDocument, {
    locale: "zh-CN",
  });
  const sourceMarkdown = kdocToMarkdown(sharedDocument, { locale: "zh-CN" });
  assert.equal(readerMarkdown, sourceMarkdown);
  assert.equal(readerMarkdown, expected);
});

test("kdoc-diff source metadata never leaks into the aligned reader syntax", () => {
  const readerMarkdown = renderKdocToMarkdown(sharedDocument, {
    locale: "zh-CN",
  });
  const sourceMarkdown = kdocToMarkdown(sharedDocument, {
    locale: "zh-CN",
    includeBlockIds: true,
  });
  // Same body; only the opt-in source metadata comments differ.
  const strippedSource = sourceMarkdown.replace(/\n? ?<!--[\s\S]*?-->/g, "");
  assert.equal(strippedSource, readerMarkdown);
  assert.ok(!readerMarkdown.includes("<!--"));
  assert.ok(sourceMarkdown.includes("id=c-1"));
});
