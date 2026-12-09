import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bigramDiceSimilarity,
  buildKdocDocumentDiff,
  diffKdocBlocks,
  inlineTextDiff,
  kdocBlockText,
  lineDiff,
  tokenizeForDiff,
  type JSONContent,
} from "../dist/core/index.js";

const block = (id: string, text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text }],
});

const heading = (id: string, level: number, text: string): JSONContent => ({
  type: "heading",
  attrs: { id, level },
  content: [{ type: "text", text }],
});

test("diffKdocBlocks, kdocBlockText, lineDiff, inlineTextDiff, and bigramDiceSimilarity", () => {
  const left = [block("a", "alpha"), block("b", "beta"), block("c", "gamma")];
  const right = [
    block("b", "beta"),
    block("a", "alpha updated"),
    block("d", "delta"),
  ];
  const changes = diffKdocBlocks(left, right);
  assert.deepEqual(
    changes.map((c) => [c.id, c.kind]),
    [
      ["a", "changed"],
      ["b", "moved"],
      ["c", "removed"],
      ["d", "added"],
    ],
  );
  assert.equal(kdocBlockText(block("a", "hello")), "hello");
  assert.equal(
    kdocBlockText({
      type: "image",
      attrs: { src: "https://cdn.example.com/a.png" },
    }),
    "［图片］",
  );
  assert.ok(lineDiff("a\nb", "a\nc"));
  assert.ok(tokenizeForDiff("API 接口").includes("API"));
  const spans = inlineTextDiff("旧版本文档内容", "新版本文档核心内容");
  assert.ok(spans && spans.some((s) => s.kind === "added"));
  assert.ok(bigramDiceSimilarity("配置中心概览", "配置中心简介") > 0.45);
});

test("buildKdocDocumentDiff detects external image src changes and maintains outline + similarity pairing", () => {
  const left: JSONContent[] = [
    heading("h1", 1, "Architecture"),
    block("p1", "Unchanged context block 1"),
    block("p2", "Unchanged context block 2"),
    block("p3", "Unchanged context block 3"),
    {
      type: "image",
      attrs: {
        id: "img1",
        src: "https://cdn.example.com/v1.png",
        altText: "Old diagram",
        width: 400,
      },
    },
    block("old-sim", "这是一个在移动和改写后仍然可以配对的长段落内容。"),
  ];
  const right: JSONContent[] = [
    heading("h1", 1, "Architecture"),
    block("p1", "Unchanged context block 1"),
    block("p2", "Unchanged context block 2"),
    block("p3", "Unchanged context block 3"),
    {
      type: "image",
      attrs: {
        id: "img1",
        src: "https://cdn.example.com/v2.png",
        altText: "New diagram",
        width: 640,
      },
    },
    block(
      "new-sim",
      "这是一个在移动与小幅改写后仍然可以成功配对的长段落内容。",
    ),
  ];

  const diff = buildKdocDocumentDiff(left, right);
  assert.ok(diff.stats.collapsedBlocks >= 1);
  assert.ok(diff.stats.similarityMatched >= 1);
  assert.equal(diff.outline.length, 1);
  assert.equal(diff.outline[0]?.hasChanges, true);

  const imgBlock = diff.blocks.find((b) => b.blockId === "img1");
  assert.ok(imgBlock);
  assert.equal(imgBlock.status, "modified");
  assert.equal(imgBlock.detail.kind, "image");
  if (imgBlock.detail.kind === "image") {
    assert.equal(imgBlock.detail.srcChanged, true);
    assert.equal(imgBlock.detail.left?.src, "https://cdn.example.com/v1.png");
    assert.equal(imgBlock.detail.right?.src, "https://cdn.example.com/v2.png");
  }
  assert.ok(imgBlock.badges.some((b) => b.category === "resource"));
});

test("buildKdocDocumentDiff compares heading numbering attrs, nested columns/column changes, and width/gap badges", () => {
  const left: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: "h-1", level: 1, numbering: true, numberingStart: 1 },
      content: [{ type: "text", text: "Overview" }],
    },
    {
      type: "heading",
      attrs: { id: "h-2", level: 2, numbering: true },
      content: [{ type: "text", text: "Details" }],
    },
    {
      type: "columns",
      attrs: { id: "cols-1", gap: 16 },
      content: [
        {
          type: "column",
          attrs: { id: "col-1", width: 50 },
          content: [block("c1-p", "Left old text")],
        },
        {
          type: "column",
          attrs: { id: "col-2", width: 50 },
          content: [block("c2-p", "Right unchanged text")],
        },
      ],
    },
  ];
  const right: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: "h-1", level: 1, numbering: true, numberingStart: 3 },
      content: [{ type: "text", text: "Overview" }],
    },
    {
      type: "heading",
      attrs: { id: "h-2", level: 2 },
      content: [{ type: "text", text: "Details" }],
    },
    {
      type: "columns",
      attrs: { id: "cols-1", gap: 24 },
      content: [
        {
          type: "column",
          attrs: { id: "col-1", width: 35 },
          content: [block("c1-p", "Left new text")],
        },
        {
          type: "column",
          attrs: { id: "col-2", width: 35 },
          content: [block("c2-p", "Right unchanged text")],
        },
        {
          type: "column",
          attrs: { id: "col-3", width: 30 },
          content: [block("c3-p", "Added third column")],
        },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  assert.equal(diff.outline[0]?.text, "3 Overview");

  const h1 = diff.blocks.find((b) => b.blockId === "h-1");
  assert.ok(h1 && h1.detail.kind === "text");
  assert.equal(h1.status, "modified");
  assert.equal(h1.detail.leftHeadingNumber, "1");
  assert.equal(h1.detail.rightHeadingNumber, "3");
  assert.ok(h1.badges.some((b) => b.label.includes("编号起始值：1 → 3")));

  const h2 = diff.blocks.find((b) => b.blockId === "h-2");
  assert.ok(h2 && h2.detail.kind === "text");
  assert.equal(h2.status, "modified");
  assert.equal(h2.detail.leftHeadingNumber, "1.1");
  assert.equal(h2.detail.rightHeadingNumber, undefined);
  assert.ok(h2.badges.some((b) => b.label.includes("标题编号：开启 → 关闭")));

  const cols = diff.blocks.find((b) => b.blockId === "cols-1");
  assert.ok(cols && cols.detail.kind === "columns");
  assert.equal(cols.status, "modified");
  assert.equal(cols.detail.gapChanged, true);
  assert.equal(cols.detail.columns.length, 3);
  assert.equal(cols.detail.columns[0]?.status, "modified");
  assert.equal(cols.detail.columns[0]?.widthChanged, true);
  assert.equal(cols.detail.columns[1]?.status, "modified");
  assert.equal(cols.detail.columns[2]?.status, "added");
  assert.ok(cols.badges.some((b) => b.label.includes("栏间距：16px → 24px")));
});
