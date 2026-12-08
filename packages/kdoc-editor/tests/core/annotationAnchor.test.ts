import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getSchema } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import {
  extractAnnotationAnchorFromSelection,
  extractBlockAnnotationAnchor,
  resolveAnnotationAnchors,
  type AnnotationThreadInput,
} from "../../src/core/annotationAnchor.ts";
import { editorExtensions } from "../../src/core/extensions.ts";

const schema = getSchema(editorExtensions);

function makeDoc(content: Record<string, unknown>[]) {
  return schema.nodeFromJSON({
    type: "doc",
    content,
  });
}

describe("annotationAnchor: extraction", () => {
  test("extracts single-block text_range with UTF-16 offsets, emoji surrogate pairs, hardBreak, inlineMath, and mention", () => {
    const doc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [
          { type: "text", text: "🚀前置 " }, // 2 + 3 = 5 UTF-16 units
          { type: "text", text: "核心目标" }, // 4 units (5..9)
          { type: "hardBreak" }, // "\n" (9..10)
          { type: "inlineMath", attrs: { latex: "x^2" } }, // "$x^2$" (10..15)
          { type: "text", text: " 后置" },
          { type: "mention", attrs: { userId: "u_1" } }, // "@"
        ],
      },
    ]);

    // 块内 content start = 1；选中 "核心目标\n$x^2$" -> pmPos 1+5=6 到 1+11=12
    // 注意：hardBreak 与 inlineMath 各占 1 个 ProseMirror 位置。
    const sel = TextSelection.create(doc, 6, 12);
    const res = extractAnnotationAnchorFromSelection(doc, sel);
    assert.equal(res.ok, true);
    assert.ok(res.anchor && res.anchor.kind === "text_range");
    assert.equal(res.anchor.startBlockId, "p-1");
    assert.equal(res.anchor.endBlockId, "p-1");
    assert.equal(res.anchor.exactText, "核心目标\n$x^2$");
    assert.equal(res.anchor.startOffset, 5);
    assert.equal(res.anchor.endOffset, 15);
    assert.equal(res.anchor.prefix, "🚀前置 ");
    assert.equal(res.anchor.suffix, " 后置@");
  });

  test("extracts cross-block text_range across paragraphs and empty intermediate paragraph with 64-char context window", () => {
    const longBefore = "A".repeat(80);
    const longAfter = "Z".repeat(80);
    const doc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-prev" },
        content: [{ type: "text", text: longBefore }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [{ type: "text", text: "开头第一句" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-empty" },
      },
      {
        type: "heading",
        attrs: { id: "h-2", level: 2 },
        content: [{ type: "text", text: "结尾标题内容" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-next" },
        content: [{ type: "text", text: longAfter }],
      },
    ]);

    // p-prev: pos 0..82 (size 82). p-1: pos 82..89 (content 83..88). p-empty: pos 89..91. h-2: pos 91..99 (content 92..98).
    // 选中 p-1 的 "第一句" (offset 2..5 -> pm 85..88) 到 h-2 的 "结尾" (offset 0..2 -> pm 92..94)
    const sel = TextSelection.create(doc, 85, 94);
    const res = extractAnnotationAnchorFromSelection(doc, sel);
    assert.equal(res.ok, true);
    assert.ok(res.anchor && res.anchor.kind === "text_range");
    assert.equal(res.anchor.startBlockId, "p-1");
    assert.equal(res.anchor.endBlockId, "h-2");
    assert.equal(res.anchor.startOffset, 2);
    assert.equal(res.anchor.endOffset, 2);
    assert.equal(res.anchor.exactText, "第一句\n\n结尾");
    assert.equal(res.anchor.prefix.length, 64);
    assert.ok(res.anchor.prefix.endsWith("\n开头"));
    assert.equal(res.anchor.suffix.length, 64);
    assert.ok(res.anchor.suffix.startsWith("标题内容\n"));
  });

  test("enforces 1000-char boundary in reject and truncate modes without splitting surrogate pairs", () => {
    const exact1000 = "中".repeat(1000);
    const doc1000 = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-1000" },
        content: [{ type: "text", text: exact1000 }],
      },
    ]);
    const okRes = extractAnnotationAnchorFromSelection(
      doc1000,
      TextSelection.create(doc1000, 1, 1001),
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.exceededMaxLength, false);

    // 999 'a' + 1 emoji (2 UTF-16 units) = 1001 UTF-16 units
    const overText = `${"a".repeat(999)}🚀tail`;
    const docOver = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-over" },
        content: [{ type: "text", text: overText }],
      },
    ]);
    const rejectRes = extractAnnotationAnchorFromSelection(
      docOver,
      TextSelection.create(docOver, 1, 1 + overText.length),
    );
    assert.equal(rejectRes.ok, false);
    assert.equal(rejectRes.reason, "exceeds_max_length");
    assert.equal(rejectRes.exceededMaxLength, true);
    assert.equal(rejectRes.anchor, null);

    const truncRes = extractAnnotationAnchorFromSelection(
      docOver,
      TextSelection.create(docOver, 1, 1 + overText.length),
      { overflowMode: "truncate" },
    );
    assert.equal(truncRes.ok, true);
    assert.equal(truncRes.truncated, true);
    assert.equal(truncRes.exceededMaxLength, true);
    assert.ok(truncRes.anchor && truncRes.anchor.kind === "text_range");
    // 代理对不能被截断，因此停在 999 个 'a'
    assert.equal(truncRes.anchor.exactText, "a".repeat(999));
    assert.equal(truncRes.anchor.endOffset, 999);
  });

  test("extracts text_range inside codeBlock and tableCell", () => {
    const doc = makeDoc([
      {
        type: "codeBlock",
        attrs: { id: "cb-1", language: "ts" },
        content: [{ type: "text", text: "const value = 42;" }],
      },
      {
        type: "table",
        attrs: { id: "tbl-1" },
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "cell-p-1" },
                    content: [{ type: "text", text: "单元格文本" }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);

    // codeBlock content starts at 1, "value" is 6..11 -> pm 7..12
    const cbRes = extractAnnotationAnchorFromSelection(
      doc,
      TextSelection.create(doc, 7, 12),
    );
    assert.equal(cbRes.ok, true);
    assert.deepEqual(
      cbRes.anchor?.kind === "text_range"
        ? {
            startBlockId: cbRes.anchor.startBlockId,
            exactText: cbRes.anchor.exactText,
            startOffset: cbRes.anchor.startOffset,
            endOffset: cbRes.anchor.endOffset,
          }
        : null,
      {
        startBlockId: "cb-1",
        exactText: "value",
        startOffset: 6,
        endOffset: 11,
      },
    );

    // Find cell-p-1 position dynamically
    let cellContentStart = -1;
    doc.descendants((node, pos) => {
      if (node.attrs?.id === "cell-p-1") {
        cellContentStart = pos + 1;
        return false;
      }
      return true;
    });
    assert.ok(cellContentStart > 0);
    const cellRes = extractAnnotationAnchorFromSelection(
      doc,
      TextSelection.create(doc, cellContentStart, cellContentStart + 3),
    );
    assert.equal(cellRes.ok, true);
    assert.equal(cellRes.anchor?.kind, "text_range");
    if (cellRes.anchor?.kind === "text_range") {
      assert.equal(cellRes.anchor.startBlockId, "cell-p-1");
      assert.equal(cellRes.anchor.exactText, "单元格");
    }
  });

  test("extracts block anchors for all non-text atom & whole-block nodes (including horizontalRule -> divider)", () => {
    const doc = makeDoc([
      {
        type: "image",
        attrs: { id: "img-1", assetId: "as_img", altText: "架构图" },
      },
      {
        type: "attachment",
        attrs: { id: "att-1", assetId: "as_pdf" },
      },
      {
        type: "codeBlock",
        attrs: { id: "cb-2", language: "go" },
        content: [{ type: "text", text: "package main\nfunc main() {}" }],
      },
      {
        type: "mathBlock",
        attrs: { id: "math-1", latex: "E = mc^2" },
      },
      {
        type: "mermaidBlock",
        attrs: { id: "mer-1", code: "graph TD\nA-->B" },
      },
      {
        type: "embed",
        attrs: { id: "emb-1", provider: "figma", resourceId: "fig-99" },
      },
      {
        type: "snippetRef",
        attrs: { id: "snp-1", snippetId: "sn_01", revision: 2 },
      },
      {
        type: "documentRef",
        attrs: { id: "doc-1", documentId: "dc_01", blockId: "b_01" },
      },
      {
        type: "apiRef",
        attrs: {
          id: "api-1",
          apiDefinitionId: "ad_01",
          operationId: "getUsers",
        },
      },
      {
        type: "callout",
        attrs: { id: "cal-1", kind: "warning" },
        content: [
          {
            type: "paragraph",
            attrs: { id: "cal-p-1" },
            content: [{ type: "text", text: "注意事项内容" }],
          },
        ],
      },
      {
        type: "horizontalRule",
        attrs: { id: "div-1" },
      },
      {
        type: "table",
        attrs: { id: "tbl-2" },
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "th-1" },
                    content: [{ type: "text", text: "列一" }],
                  },
                ],
              },
              {
                type: "tableHeader",
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "th-2" },
                    content: [{ type: "text", text: "列二" }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ]);

    const expected: Record<string, { blockType: string; excerpt: string }> = {
      "img-1": { blockType: "image", excerpt: "架构图" },
      "att-1": { blockType: "attachment", excerpt: "附件 as_pdf" },
      "cb-2": { blockType: "codeBlock", excerpt: "package main" },
      "math-1": { blockType: "mathBlock", excerpt: "E = mc^2" },
      "mer-1": { blockType: "mermaidBlock", excerpt: "graph TD" },
      "emb-1": { blockType: "embed", excerpt: "fig-99" },
      "snp-1": { blockType: "snippetRef", excerpt: "引用片段 sn_01" },
      "doc-1": { blockType: "documentRef", excerpt: "文档引用 dc_01" },
      "api-1": { blockType: "apiRef", excerpt: "getUsers" },
      "cal-1": { blockType: "callout", excerpt: "注意事项内容" },
      "div-1": { blockType: "divider", excerpt: "分割线" },
      "tbl-2": { blockType: "table", excerpt: "列一 | 列二" },
    };

    doc.descendants((node, pos) => {
      const id = node.attrs?.id as string | undefined;
      if (!id || !expected[id]) return true;
      const byHelper = extractBlockAnnotationAnchor(doc, pos);
      assert.equal(byHelper.ok, true, id);
      assert.equal(byHelper.anchor?.kind, "block");
      if (byHelper.anchor?.kind === "block") {
        assert.equal(byHelper.anchor.blockId, id);
        assert.equal(byHelper.anchor.blockType, expected[id].blockType);
        assert.equal(byHelper.anchor.excerpt, expected[id].excerpt);
      }

      if (node.isAtom) {
        const nodeSel = NodeSelection.create(doc, pos);
        const bySel = extractAnnotationAnchorFromSelection(doc, nodeSel);
        assert.equal(bySel.ok, true);
        assert.deepEqual(bySel.anchor, byHelper.anchor);
      }
      return true;
    });

    // 通过非文本块范围选区（不含 textblock）也可降级提取原子块锚点
    let imgPos = -1;
    let imgSize = 0;
    doc.descendants((node, pos) => {
      if (node.attrs?.id === "img-1") {
        imgPos = pos;
        imgSize = node.nodeSize;
        return false;
      }
      return true;
    });
    const rangeOverAtom = TextSelection.create(doc, imgPos, imgPos + imgSize);
    const rangeAtomRes = extractAnnotationAnchorFromSelection(
      doc,
      rangeOverAtom,
    );
    assert.equal(rangeAtomRes.ok, true);
    assert.equal(rangeAtomRes.anchor?.kind, "block");
    if (rangeAtomRes.anchor?.kind === "block") {
      assert.equal(rangeAtomRes.anchor.blockId, "img-1");
    }
  });
});

describe("annotationAnchor: 3-tier relocation & document ordering", () => {
  test("survives 5 sequential edits before the anchor via L2 context relocation", () => {
    const initialDoc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [
          {
            type: "text",
            text: "本系统采用纯外置双因子锚定模型以实现零侵入文档批注。",
          },
        ],
      },
    ]);
    // 选中 "纯外置双因子锚定模型" (index 5..15)
    const extracted = extractAnnotationAnchorFromSelection(
      initialDoc,
      TextSelection.create(initialDoc, 6, 16),
    );
    assert.ok(extracted.ok && extracted.anchor);

    const thread: AnnotationThreadInput = {
      threadId: "at_drift_1",
      status: "open",
      anchor: extracted.anchor,
    };

    // 连续 5 次前部编辑（插入、删除、字数大幅变化）
    const edits = [
      "引言：本系统采用纯外置双因子锚定模型以实现零侵入文档批注。",
      "引言（修订版）：本系统采用纯外置双因子锚定模型以实现零侵入文档批注。",
      "摘要：第一部分。本系统采用纯外置双因子锚定模型以实现零侵入文档批注。",
      "摘要：本系统采用纯外置双因子锚定模型以实现零侵入文档批注。",
      "全新开篇段落内容很长很长很长。本系统采用纯外置双因子锚定模型以实现零侵入文档批注。",
    ];

    for (const nextText of edits) {
      const editedDoc = makeDoc([
        {
          type: "paragraph",
          attrs: { id: "p-1" },
          content: [{ type: "text", text: nextText }],
        },
      ]);
      const [resolved] = resolveAnnotationAnchors(editedDoc, [thread]);
      assert.equal(resolved.resolvedState, "anchored");
      assert.equal(resolved.tier, "L2");
      assert.equal(resolved.ranges.length, 1);
      const matchedText = editedDoc.textBetween(
        resolved.ranges[0].from,
        resolved.ranges[0].to,
        "",
      );
      assert.equal(matchedText, "纯外置双因子锚定模型");
    }
  });

  test("disambiguates repeated identical substrings using prefix/suffix context and nearest-offset tie-breaker", () => {
    const doc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-dup" },
        content: [
          {
            type: "text",
            text: "甲段里的 API 接口，乙段里的 API 规范，丙段里的 API 示例。",
          },
        ],
      },
    ]);
    // 定位第二处 "API"（"乙段里的 API 规范"）
    const text = doc.child(0).textContent;
    const secondStart = text.indexOf("API", text.indexOf("API") + 1);
    const extracted = extractAnnotationAnchorFromSelection(
      doc,
      TextSelection.create(doc, 1 + secondStart, 1 + secondStart + 3),
    );
    assert.ok(extracted.ok && extracted.anchor);

    const thread: AnnotationThreadInput = {
      threadId: "at_dup",
      status: "open",
      anchor: extracted.anchor,
    };

    // 前置插入一段文字，导致第二处 "API" 偏移向右漂移
    const shiftedDoc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-dup" },
        content: [
          {
            type: "text",
            text: "额外新增前缀文本。甲段里的 API 接口，乙段里的 API 规范，丙段里的 API 示例。",
          },
        ],
      },
    ]);
    const [resolved] = resolveAnnotationAnchors(shiftedDoc, [thread]);
    assert.equal(resolved.resolvedState, "anchored");
    assert.equal(resolved.tier, "L2");
    const surrounding = shiftedDoc.textBetween(
      Math.max(1, resolved.ranges[0].from - 5),
      Math.min(shiftedDoc.content.size - 1, resolved.ranges[0].to + 3),
      "",
    );
    assert.equal(surrounding, "乙段里的 API 规范");

    // 当上下文完全一致时，使用 |candidateStart - startOffset| 最近距离消歧
    const identicalDoc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-tie" },
        content: [{ type: "text", text: "重复词 重复词 重复词" }],
      },
    ]);
    const tieThread: AnnotationThreadInput = {
      threadId: "at_tie",
      status: "open",
      anchor: {
        kind: "text_range",
        startBlockId: "p-tie",
        endBlockId: "p-tie",
        exactText: "重复词",
        prefix: "",
        suffix: "",
        startOffset: 7, // 离第 3 处（offset 8）最近
        endOffset: 10,
      },
    };
    const [tieResolved] = resolveAnnotationAnchors(identicalDoc, [tieThread]);
    assert.equal(tieResolved.resolvedState, "anchored");
    assert.equal(tieResolved.ranges[0].from, 1 + 8);
    assert.equal(tieResolved.ranges[0].to, 1 + 11);
  });

  test("relocates cross-block annotations on L1, L2 drift, and L2 intermediate-block edit", () => {
    const doc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-a" },
        content: [{ type: "text", text: "第一段结尾词" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-b" },
        content: [{ type: "text", text: "中间段正文" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-c" },
        content: [{ type: "text", text: "第三段开头词后面" }],
      },
    ]);
    // p-a: 1..7 ("第一段结尾词"), p-b: 9..14, p-c: 16..24
    const extracted = extractAnnotationAnchorFromSelection(
      doc,
      TextSelection.create(doc, 4, 22),
    );
    assert.ok(extracted.ok && extracted.anchor);
    const thread: AnnotationThreadInput = {
      threadId: "at_cross",
      status: "open",
      anchor: extracted.anchor,
    };

    // L1 精确命中
    const [l1] = resolveAnnotationAnchors(doc, [thread]);
    assert.equal(l1.tier, "L1");
    assert.equal(l1.ranges.length, 3);

    // L2：p-a 前面插入文本导致 startOffset 飘移
    const driftedDoc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-a" },
        content: [{ type: "text", text: "新增前缀——第一段结尾词" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-b" },
        content: [{ type: "text", text: "中间段正文" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-c" },
        content: [{ type: "text", text: "第三段开头词后面" }],
      },
    ]);
    const [l2a] = resolveAnnotationAnchors(driftedDoc, [thread]);
    assert.equal(l2a.resolvedState, "anchored");
    assert.equal(l2a.tier, "L2");
    assert.equal(
      driftedDoc.textBetween(l2a.ranges[0].from, l2a.ranges[0].to, ""),
      "结尾词",
    );

    // L2：中间段被修改，首尾块核心文本仍在
    const midEditedDoc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-a" },
        content: [{ type: "text", text: "第一段结尾词" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-b" },
        content: [{ type: "text", text: "中间段已改写" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-c" },
        content: [{ type: "text", text: "第三段开头词后面" }],
      },
    ]);
    const [l2b] = resolveAnnotationAnchors(midEditedDoc, [thread]);
    assert.equal(l2b.resolvedState, "anchored");
    assert.equal(l2b.tier, "L2");
    assert.equal(l2b.ranges.length, 3);
  });

  test("degrades to L3 detached when block is deleted or text is rewritten, and sorts anchored threads in document order", () => {
    const doc = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-top" },
        content: [{ type: "text", text: "顶部段落原文" }],
      },
      {
        type: "image",
        attrs: { id: "img-mid", assetId: "as_1", altText: "中段图片" },
      },
      {
        type: "paragraph",
        attrs: { id: "p-bot" },
        content: [{ type: "text", text: "已被彻底改写的句子" }],
      },
    ]);

    const threads: AnnotationThreadInput[] = [
      {
        threadId: "at_missing_block",
        status: "open",
        anchor: {
          kind: "block",
          blockId: "img-deleted",
          blockType: "image",
          excerpt: "被删图片",
        },
      },
      {
        threadId: "at_rewritten",
        status: "open",
        anchor: {
          kind: "text_range",
          startBlockId: "p-bot",
          endBlockId: "p-bot",
          exactText: "完全不存在的旧文本",
          prefix: "",
          suffix: "",
          startOffset: 0,
          endOffset: 9,
        },
      },
      {
        threadId: "at_img",
        status: "open",
        anchor: {
          kind: "block",
          blockId: "img-mid",
          blockType: "image",
          excerpt: "中段图片",
        },
      },
      {
        threadId: "at_top",
        status: "open",
        anchor: {
          kind: "text_range",
          startBlockId: "p-top",
          endBlockId: "p-top",
          exactText: "顶部段落",
          prefix: "",
          suffix: "原文",
          startOffset: 0,
          endOffset: 4,
        },
      },
    ];

    const resolved = resolveAnnotationAnchors(doc, threads);
    assert.deepEqual(
      resolved.map((r) => [r.threadId, r.resolvedState, r.tier]),
      [
        ["at_top", "anchored", "L1"],
        ["at_img", "anchored", "block"],
        ["at_missing_block", "detached", "L3"],
        ["at_rewritten", "detached", "L3"],
      ],
    );
    assert.deepEqual(resolved[2].ranges, []);
    assert.deepEqual(resolved[3].ranges, []);
  });

  test("keeps bracketed modified text anchored in L2 when annotated substring is edited", () => {
    const original = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-edit" },
        content: [{ type: "text", text: "第一段可供划词批注的正文内容" }],
      },
    ]);
    const extracted = extractAnnotationAnchorFromSelection(
      original,
      TextSelection.create(original, 6, 10),
    );
    assert.ok(extracted.ok && extracted.anchor);

    const thread: AnnotationThreadInput = {
      threadId: "at_edited",
      status: "open",
      anchor: extracted.anchor,
    };

    const modified = makeDoc([
      {
        type: "paragraph",
        attrs: { id: "p-edit" },
        content: [{ type: "text", text: "第一段可供修改后的文字的正文内容" }],
      },
    ]);
    const [resolved] = resolveAnnotationAnchors(modified, [thread]);
    assert.equal(resolved.resolvedState, "anchored");
    assert.equal(resolved.tier, "L2");
    assert.equal(
      modified.textBetween(resolved.ranges[0].from, resolved.ranges[0].to, ""),
      "修改后的文字",
    );
  });
});
