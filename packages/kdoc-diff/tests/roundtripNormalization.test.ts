import { test } from "node:test";
import assert from "node:assert/strict";
import { buildKdocDocumentDiff, type JSONContent } from "../dist/core/index.js";

test("disjoint ID sets with one edited sentence only report that single modification", () => {
  const left: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: "b_orig_h1", level: 1 },
      content: [{ type: "text", text: "产品架构文档" }],
    },
    {
      type: "paragraph",
      attrs: { id: "b_orig_p1" },
      content: [{ type: "text", text: "这是未修改的导语段落内容。" }],
    },
    {
      type: "paragraph",
      attrs: { id: "b_orig_p2" },
      content: [
        {
          type: "text",
          text: "系统在接收到 Webhook 事件后，应在 3 秒内返回 200 状态码并记录日志。",
        },
      ],
    },
    {
      type: "divider",
      attrs: { id: "b_orig_div1" },
    },
    {
      type: "image",
      attrs: { id: "b_orig_img1", assetId: "a_123", align: "left" },
    },
    {
      type: "orderedList",
      attrs: { id: "b_orig_ol1" },
      content: [
        {
          type: "listItem",
          attrs: { id: "b_orig_li1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "b_orig_lip1" },
              content: [{ type: "text", text: "第一步检查配置" }],
            },
          ],
        },
      ],
    },
    {
      type: "table",
      attrs: { id: "b_orig_tbl1" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "b_orig_tr1" },
          content: [
            {
              type: "tableHeader",
              attrs: { id: "b_orig_th1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "b_orig_thp1" },
                  content: [{ type: "text", text: "字段" }],
                },
              ],
            },
          ],
        },
        {
          type: "tableRow",
          attrs: { id: "b_orig_tr2" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "b_orig_td1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "b_orig_tdp1" },
                  content: [{ type: "text", text: "timeout" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  const right: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: "b_imp_1", level: 1, align: "left", indent: 0 },
      content: [{ type: "text", text: "产品架构文档" }],
    },
    {
      type: "paragraph",
      attrs: { id: "b_imp_2", align: "left" },
      content: [
        { type: "text", text: "这是未修改的" },
        { type: "text", text: "导语段落内容。" },
      ],
    },
    {
      type: "paragraph",
      attrs: { id: "b_imp_3" },
      content: [
        {
          type: "text",
          text: "系统接收到 Webhook 事件通知后，必须在 5 秒内响应 200 状态码并记录日志。",
        },
      ],
    },
    {
      type: "horizontalRule",
      attrs: { id: "b_imp_4" },
    },
    {
      type: "image",
      attrs: { id: "b_imp_5", assetId: "a_123" },
    },
    {
      type: "orderedList",
      attrs: { id: "b_imp_6", start: 1 },
      content: [
        {
          type: "listItem",
          attrs: { id: "b_imp_7" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "b_imp_8" },
              content: [{ type: "text", text: "第一步检查配置" }],
            },
          ],
        },
      ],
    },
    {
      type: "table",
      attrs: { id: "b_imp_9" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "b_imp_10" },
          content: [
            {
              type: "tableHeader",
              attrs: { id: "b_imp_11", colspan: 1, rowspan: 1 },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "b_imp_12" },
                  content: [{ type: "text", text: "字段" }],
                },
              ],
            },
          ],
        },
        {
          type: "tableRow",
          attrs: { id: "b_imp_13" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "b_imp_14", colspan: 1, rowspan: 1 },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "b_imp_15" },
                  content: [{ type: "text", text: "timeout" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, {
    enableSimilarityMatch: true,
    collapseUnchanged: false,
  });

  assert.equal(diff.stats.modified, 1);
  assert.equal(diff.stats.added, 0);
  assert.equal(diff.stats.removed, 0);
  assert.equal(diff.stats.moved, 0);

  for (const blk of diff.blocks) {
    if (blk.blockId === "b_imp_3") {
      assert.equal(blk.status, "modified");
      assert.ok(blk.badges.some((b) => b.label === "重写配对"));
    } else {
      assert.equal(
        blk.status,
        "unchanged",
        `expected ${blk.blockId} (${blk.type}) unchanged, got ${blk.status}`,
      );
      assert.ok(
        !blk.badges.some((b) => b.label === "重写配对"),
        `unchanged block ${blk.blockId} must not carry 重写配对 badge`,
      );
    }
  }
});

test("split adjacent identical-mark text runs and default attrs/hex casing compare unchanged", () => {
  const left: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "p-1" },
      content: [
        { type: "text", text: "示例文本" },
        {
          type: "text",
          text: "重点提示",
          marks: [
            { type: "bold" },
            { type: "highlight", attrs: { color: "#fef08a", opacity: 100 } },
          ],
        },
      ],
    },
    {
      type: "mathBlock",
      attrs: { id: "m-1", latex: "E=mc^2", align: "center" },
    },
    {
      type: "table",
      attrs: { id: "t-1", borderColor: "#cbd5e1", borderOpacity: 100 },
      content: [
        {
          type: "tableRow",
          attrs: { id: "tr-1" },
          content: [
            {
              type: "tableCell",
              attrs: {
                id: "tc-1",
                colspan: 1,
                rowspan: 1,
                backgroundColor: "#eff6ff",
                backgroundOpacity: 100,
              },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "tcp-1" },
                  content: [{ type: "text", text: "cell" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  const right: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "p-1", align: "left", indent: 0 },
      content: [
        { type: "text", text: "示例" },
        { type: "text", text: "文本" },
        {
          type: "text",
          text: "重点",
          marks: [
            { type: "highlight", attrs: { color: "#FEF08A" } },
            { type: "bold" },
          ],
        },
        {
          type: "text",
          text: "提示",
          marks: [
            { type: "bold" },
            { type: "highlight", attrs: { color: "#FEF08A" } },
          ],
        },
      ],
    },
    {
      type: "mathBlock",
      attrs: { id: "m-1", latex: "E=mc^2" },
    },
    {
      type: "table",
      attrs: { id: "t-1", borderColor: "#CBD5E1" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "tr-1" },
          content: [
            {
              type: "tableCell",
              attrs: {
                id: "tc-1",
                backgroundColor: "#EFF6FF",
              },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "tcp-1" },
                  content: [{ type: "text", text: "cell" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  assert.equal(diff.stats.modified, 0);
  assert.equal(diff.stats.added, 0);
  assert.equal(diff.stats.removed, 0);
  const p = diff.blocks[0]!;
  assert.equal(p.status, "unchanged");
  assert.equal(p.detail.kind, "text");
  if (p.detail.kind === "text") {
    assert.equal(p.detail.formatOnlyChanged, false);
  }
  assert.equal(p.badges.length, 0);
});
