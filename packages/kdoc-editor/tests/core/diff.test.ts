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
} from "../../src/core/diff.ts";
import type { JSONContent } from "@tiptap/core";

const block = (id: string, text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text }],
});

const heading = (
  id: string,
  level: number,
  text: string,
  extraAttrs: Record<string, unknown> = {},
): JSONContent => ({
  type: "heading",
  attrs: { id, level, ...extraAttrs },
  content: [{ type: "text", text }],
});

/* ------------------------------------------------------------------ 既有回归 */

test("diff aligns blocks by stable id", () => {
  const left = [block("a", "alpha"), block("b", "beta")];
  const right = [block("b", "beta"), block("a", "alpha")];
  const changes = diffKdocBlocks(left, right);
  assert.equal(changes.length, 2);
  assert.ok(changes.every((change) => change.kind === "moved"));
});

test("diff reports added, removed and changed blocks", () => {
  const left = [block("a", "one"), block("b", "two"), block("c", "three")];
  const right = [
    block("a", "one"),
    block("b", "two changed"),
    block("d", "four"),
  ];
  const changes = diffKdocBlocks(left, right);
  const kinds = changes.map((change) => [change.id, change.kind]);
  assert.deepEqual(kinds, [
    ["b", "changed"],
    ["c", "removed"],
    ["d", "added"],
  ]);
});

test("block text extracts readable content", () => {
  assert.equal(kdocBlockText(block("a", "hello")), "hello");
  assert.equal(
    kdocBlockText({ type: "image", attrs: { assetId: "asset-1" } }),
    "［图片］",
  );
});

test("line diff marks both sides", () => {
  const diff = lineDiff("a\nb\nc", "a\nB\nc");
  assert.ok(diff);
  const kinds = diff.map((line) => line.kind);
  assert.deepEqual(kinds, ["same", "server", "local", "same"]);
});

test("inlineTextDiff highlights word/character changes cleanly across Chinese and English text", () => {
  const before = "领域是业务问题的边界，需要先划清范围再建模。";
  const after = "领域是业务问题的核心边界，应先划清范围再开展建模。";
  const spans = inlineTextDiff(before, after);
  assert.ok(spans);
  assert.equal(
    spans
      .filter((s) => s.kind !== "added")
      .map((s) => s.text)
      .join(""),
    before,
  );
  assert.equal(
    spans
      .filter((s) => s.kind !== "removed")
      .map((s) => s.text)
      .join(""),
    after,
  );
  assert.ok(spans.some((s) => s.kind === "added" && s.text.includes("核心")));
  assert.ok(spans.some((s) => s.kind === "removed" && s.text === "需要"));
  assert.ok(spans.some((s) => s.kind === "added" && s.text === "应"));
  assert.ok(tokenizeForDiff("API 接口").includes("API"));
});

/* ----------------------------------------------------------- 两阶段与保序合并 */

test("bigramDiceSimilarity handles mixed Chinese/English and two-stage similarity pairing", () => {
  const sim = bigramDiceSimilarity(
    "系统在接收到 Webhook 事件后，应在 3 秒内返回 200 状态码。",
    "系统接收到 Webhook 事件通知后，必须在 3 秒内响应 200 状态码。",
  );
  assert.ok(sim >= 0.45 && sim < 1, `unexpected similarity ${sim}`);

  const left = [
    heading("h1", 1, "接口规范"),
    block(
      "old-p1",
      "系统在接收到 Webhook 事件后，应在 3 秒内返回 200 状态码并记录日志。",
    ),
    block("p2", "末尾保留段落"),
  ];
  const right = [
    heading("h1", 1, "接口规范"),
    block(
      "ai-new-p1",
      "系统接收到 Webhook 事件通知后，必须在 3 秒内响应 200 状态码并持久化审计日志。",
    ),
    block("p2", "末尾保留段落"),
  ];

  const diff = buildKdocDocumentDiff(left, right);
  assert.equal(diff.stats.similarityMatched, 1);
  assert.equal(diff.stats.added, 0);
  assert.equal(diff.stats.removed, 0);
  assert.equal(diff.stats.modified, 1);

  const paired = diff.blocks[1];
  assert.equal(paired.status, "modified");
  assert.equal(paired.matchedBy, "similarity");
  assert.ok(paired.badges.some((b) => b.label === "重写配对"));
  assert.equal(paired.detail.kind, "text");
  if (paired.detail.kind === "text") {
    assert.ok(paired.detail.spans.some((s) => s.kind === "added"));
    assert.ok(paired.detail.spans.some((s) => s.kind === "removed"));
  }

  // 关闭相似度配对时应退回为左删 + 右增
  const disabled = buildKdocDocumentDiff(left, right, {
    enableSimilarityMatch: false,
  });
  assert.equal(disabled.stats.similarityMatched, 0);
  assert.equal(disabled.stats.removed, 1);
  assert.equal(disabled.stats.added, 1);
});

test("similarity matching pairs compatible text blocks (paragraph <-> heading) and skips unrelated ones", () => {
  const left = [
    block("p-old", "快速入门指南与环境检查步骤"),
    block("p-unrelated", "完全无关的一段旧说明文字，将被直接移除。"),
  ];
  const right = [
    heading("h-new", 2, "快速入门指南与本地环境检查步骤"),
    block("p-fresh", "Here is a completely different English onboarding note."),
  ];
  const diff = buildKdocDocumentDiff(left, right);
  const first = diff.blocks[0];
  assert.equal(first.status, "modified");
  assert.equal(first.matchedBy, "similarity");
  assert.ok(first.badges.some((b) => b.label.includes("paragraph → heading")));
  assert.equal(diff.stats.removed, 1);
  assert.equal(diff.stats.added, 1);
});

test("order-preserving LCS merge keeps removed blocks in-place and marks moved blocks", () => {
  const left = [
    heading("h1", 1, "第一章"),
    block("p1", "保留段落一"),
    block("p-del", "第一章中被删除的段落"),
    heading("h2", 1, "第二章"),
    block("p2", "需要前移的段落"),
    block("p3", "结尾段落"),
  ];
  const right = [
    heading("h1", 1, "第一章"),
    block("p2", "需要前移的段落"),
    block("p1", "保留段落一"),
    heading("h2", 1, "第二章"),
    block("p3", "结尾段落"),
  ];
  const diff = buildKdocDocumentDiff(left, right);
  const order = diff.blocks.map((b) => [b.blockId, b.status]);
  assert.deepEqual(order, [
    ["h1", "unchanged"],
    ["p2", "moved"],
    ["p1", "unchanged"],
    ["p-del", "removed"],
    ["h2", "unchanged"],
    ["p3", "unchanged"],
  ]);
  const moved = diff.blocks[1];
  assert.ok(moved.badges.some((b) => b.label === "顺序已移动"));
  assert.equal(moved.movedFromIndex, 4);
  assert.equal(moved.movedToIndex, 1);
});

/* ----------------------------------------------------- 默认折叠与 H1~H3 锚点 */

test("default collapse protects ancestor H1-H3 headings, folds >=2 runs, and keeps isolated single blocks visible", () => {
  const left = [
    heading("h1", 1, "总览"),
    block("u1", "未变更段落 1"),
    block("u2", "未变更段落 2"),
    block("u3", "未变更段落 3"),
    heading("h2", 2, "子章节"),
    block("u4", "未变更段落 4"),
    block("u5", "未变更段落 5"),
    block("u6", "变更前紧邻上下文"),
    block("c1", "这里发生了实质修改"),
    block("u7", "单个夹在两处可见上下文之间的未变更块"),
    block("c2", "第二处实质修改"),
    block("u8", "尾部上下文"),
    block("u9", "尾部未变更 1"),
    block("u10", "尾部未变更 2"),
  ];
  const right = left.map((node) =>
    node.attrs?.id === "c1"
      ? block("c1", "这里发生了实质修改（新版）")
      : node.attrs?.id === "c2"
        ? block("c2", "第二处实质修改（新版）")
        : node,
  );

  const diff = buildKdocDocumentDiff(left, right);

  // H1 和 H2 必须因包含下级变更块而被强制豁免折叠
  const h1 = diff.blocks.find((b) => b.blockId === "h1");
  const h2 = diff.blocks.find((b) => b.blockId === "h2");
  assert.equal(h1?.visibilityReason, "ancestor_heading");
  assert.equal(h1?.collapsedByDefault, false);
  assert.equal(h2?.visibilityReason, "ancestor_heading");
  assert.equal(h2?.collapsedByDefault, false);

  // u1..u3 (3 blocks) 与 u4..u5 (2 blocks) 与 u9..u10 (2 blocks) 折叠
  const collapsedGroups = diff.segments.filter((s) => s.kind === "collapsed");
  assert.equal(collapsedGroups.length, 3);
  assert.deepEqual(
    collapsedGroups.map((g) => g.count),
    [3, 2, 2],
  );

  // u7 夹在 c1 与 c2 之间且仅有 1 块，直接保留可见不折叠
  const u7 = diff.blocks.find((b) => b.blockId === "u7");
  assert.equal(u7?.collapsedByDefault, false);

  // 大纲 H1~H3 精确统计各章节变更数
  assert.equal(diff.outline.length, 2);
  assert.equal(diff.outline[0].text, "总览");
  assert.equal(diff.outline[0].changeCount, 2);
  assert.equal(diff.outline[1].text, "子章节");
  assert.equal(diff.outline[1].changeCount, 2);

  // 关闭折叠则全部展开
  const expanded = buildKdocDocumentDiff(left, right, {
    collapseUnchanged: false,
  });
  assert.equal(expanded.stats.collapsedBlocks, 0);
  assert.ok(expanded.segments.every((s) => s.kind === "block"));
});

/* ------------------------------------------------ 纯格式/Marks 语义胶囊（禁 JSON） */

test("format-only, link, textStyle, highlight, and typography changes emit readable semantic badges without raw JSON", () => {
  const left: JSONContent[] = [
    heading("h1", 2, "章节标题", { align: "left" }),
    {
      type: "paragraph",
      attrs: { id: "p1", indent: 1 },
      content: [
        { type: "text", text: "点击查看", marks: [{ type: "italic" }] },
        {
          type: "text",
          text: "帮助文档",
          marks: [
            { type: "link", attrs: { href: "https://docs.example.com/old" } },
            { type: "textStyle", attrs: { color: "#111111", fontSize: 14 } },
          ],
        },
        {
          type: "text",
          text: "内部链接",
          marks: [
            {
              type: "documentLink",
              attrs: { occurrenceId: "occ-1", documentId: "doc-1" },
            },
          ],
        },
        { type: "mention", attrs: { userId: "alice" } },
      ],
    },
  ];
  const right: JSONContent[] = [
    heading("h1", 3, "章节标题", { align: "center" }),
    {
      type: "paragraph",
      attrs: { id: "p1", indent: 2 },
      content: [
        { type: "text", text: "点击查看", marks: [{ type: "bold" }] },
        {
          type: "text",
          text: "帮助文档",
          marks: [
            { type: "link", attrs: { href: "https://docs.example.com/new" } },
            { type: "textStyle", attrs: { color: "#b91c1c", fontSize: 18 } },
            {
              type: "highlight",
              attrs: { color: "#fef08a", opacity: 80 },
            },
          ],
        },
        {
          type: "text",
          text: "内部链接",
          marks: [
            {
              type: "documentLink",
              attrs: {
                occurrenceId: "occ-1",
                documentId: "doc-2",
                blockId: "blk-9",
              },
            },
          ],
        },
        { type: "mention", attrs: { userId: "alice" } },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right);
  const hDiff = diff.blocks[0];
  assert.equal(hDiff.status, "modified");
  assert.ok(hDiff.badges.some((b) => b.label === "标题级别：H2 → H3"));
  assert.ok(hDiff.badges.some((b) => b.label === "对齐：左对齐 → 居中"));

  const pDiff = diff.blocks[1];
  assert.equal(pDiff.status, "modified");
  assert.equal(pDiff.detail.kind, "text");
  if (pDiff.detail.kind === "text") {
    assert.equal(pDiff.detail.textChanged, false);
    assert.equal(pDiff.detail.formatOnlyChanged, true);
  }
  const labels = pDiff.badges.map((b) => b.label);
  assert.ok(labels.some((l) => l === "缩进：1 档 → 2 档"));
  assert.ok(labels.some((l) => l.includes("+加粗") && l.includes("-斜体")));
  assert.ok(
    labels.some((l) =>
      l.includes(
        "链接：https://docs.example.com/old → https://docs.example.com/new",
      ),
    ),
  );
  assert.ok(labels.some((l) => l.includes("文档链接：doc-1 → doc-2#blk-9")));
  assert.ok(labels.some((l) => l.includes("文字颜色：#111111 → #b91c1c")));
  assert.ok(labels.some((l) => l.includes("字号：14px → 18px")));
  assert.ok(labels.some((l) => l.includes("高亮：无 → #fef08a (80%)")));

  // 绝不输出原始 JSON 片段
  for (const label of labels) {
    assert.ok(!label.includes('{"type"'), `unexpected JSON in badge: ${label}`);
  }
});

/* ----------------------------------------------------- Table 二维对齐与兜底 */

const makeCell = (
  text: string,
  header = false,
  attrs: Record<string, unknown> = {},
): JSONContent => ({
  type: header ? "tableHeader" : "tableCell",
  attrs,
  content: [
    {
      type: "paragraph",
      content: text ? [{ type: "text", text }] : [],
    },
  ],
});

const makeRow = (id: string, cells: JSONContent[]): JSONContent => ({
  type: "tableRow",
  attrs: { id },
  content: cells,
});

test("table diff supports row insert/remove/modify, column add/remove, cell spans, attrs, and long-table collapse", () => {
  const leftTable: JSONContent = {
    type: "table",
    attrs: { id: "t1", borderStyle: "solid", borderWidth: 1 },
    content: [
      makeRow("r0", [
        makeCell("字段", true),
        makeCell("类型", true),
        makeCell("废弃列", true),
        makeCell("说明", true),
      ]),
      makeRow("r1", [
        makeCell("id"),
        makeCell("string"),
        makeCell("legacy"),
        makeCell("主键 ID"),
      ]),
      makeRow("r2", [
        makeCell("status"),
        makeCell("enum"),
        makeCell("legacy"),
        makeCell("当前状态为草稿"),
      ]),
      makeRow("r-del", [
        makeCell("obsolete"),
        makeCell("boolean"),
        makeCell("legacy"),
        makeCell("即将移除"),
      ]),
      makeRow("r3", [
        makeCell("createdAt"),
        makeCell("datetime"),
        makeCell("legacy"),
        makeCell("创建时间"),
      ]),
    ],
  };

  const rightTable: JSONContent = {
    type: "table",
    attrs: {
      id: "t1",
      borderStyle: "dashed",
      borderWidth: 2,
      borderColor: "#2563eb",
    },
    content: [
      makeRow("r0", [
        makeCell("字段", true),
        makeCell("类型", true),
        makeCell("必填", true),
        makeCell("说明", true),
      ]),
      makeRow("r1", [
        makeCell("id"),
        makeCell("string"),
        makeCell("是"),
        makeCell("主键 ID"),
      ]),
      makeRow("r-ins", [
        makeCell("title"),
        makeCell("string"),
        makeCell("是"),
        makeCell("文档标题"),
      ]),
      makeRow("r2", [
        makeCell("status"),
        makeCell("enum"),
        makeCell("否"),
        makeCell("当前状态为已发布", false, { backgroundColor: "#dcfce7" }),
      ]),
      makeRow("r3", [
        makeCell("createdAt"),
        makeCell("datetime"),
        makeCell("是"),
        makeCell("创建时间"),
      ]),
    ],
  };

  const diff = buildKdocDocumentDiff([leftTable], [rightTable]);
  const blockDiff = diff.blocks[0];
  assert.equal(blockDiff.status, "modified");
  assert.equal(blockDiff.detail.kind, "table");
  if (blockDiff.detail.kind !== "table") return;

  assert.equal(blockDiff.detail.layoutRebuilt, false);
  assert.ok(
    blockDiff.badges.some((b) =>
      b.label.includes("表格外框：1px 实线 → 2px 虚线 #2563eb"),
    ),
  );
  // Header column alignment keeps 字段/类型/说明 while replacing 废弃列 -> 必填 (same column count 4 -> 4)
  assert.equal(blockDiff.detail.columns.length, 4);
  assert.equal(
    blockDiff.detail.rows.some((r) => r.status === "added"),
    true,
  );
  assert.equal(
    blockDiff.detail.rows.some((r) => r.status === "removed"),
    true,
  );
  const modRow = blockDiff.detail.rows.find(
    (r) => r.status === "modified" && r.cells[0]?.left?.plainText === "status",
  );
  assert.ok(modRow);
  const descCell = modRow.cells[3];
  assert.equal(descCell.status, "modified");
  assert.ok(
    descCell.spans?.some(
      (s) => s.kind === "removed" && s.text.includes("草稿"),
    ),
  );
  assert.ok(
    descCell.spans?.some(
      (s) => s.kind === "added" && s.text.includes("已发布"),
    ),
  );
  assert.ok(descCell.badges.some((b) => b.label === "底色：无 → #dcfce7"));
});

test("table detects added/removed column and collapses >6 unchanged body rows", () => {
  const makeWideRows = (count: number, includeThirdCol: boolean) => {
    const rows: JSONContent[] = [
      makeRow(
        "hdr",
        includeThirdCol
          ? [makeCell("A", true), makeCell("B", true), makeCell("C", true)]
          : [makeCell("A", true), makeCell("C", true)],
      ),
    ];
    for (let i = 1; i <= count; i += 1) {
      rows.push(
        makeRow(
          `row-${i}`,
          includeThirdCol
            ? [makeCell(`a${i}`), makeCell(`b${i}`), makeCell(`c${i}`)]
            : [makeCell(`a${i}`), makeCell(`c${i}`)],
        ),
      );
    }
    return rows;
  };

  // Same 2 columns with 10 unchanged rows + 1 modified row at end -> collapses middle unchanged rows
  const leftRows = makeWideRows(10, false);
  const rightRows = makeWideRows(10, false);
  rightRows[10] = makeRow("row-10", [makeCell("a10"), makeCell("c10-updated")]);

  const longDiff = buildKdocDocumentDiff(
    [{ type: "table", attrs: { id: "t-long" }, content: leftRows }],
    [{ type: "table", attrs: { id: "t-long" }, content: rightRows }],
  );
  const tLong = longDiff.blocks[0].detail;
  assert.equal(tLong.kind, "table");
  if (tLong.kind === "table") {
    assert.ok(tLong.rowSegments.some((s) => s.kind === "collapsed_rows"));
  }

  // Column insertion detection
  const colDiff = buildKdocDocumentDiff(
    [
      {
        type: "table",
        attrs: { id: "t-col" },
        content: makeWideRows(2, false),
      },
    ],
    [{ type: "table", attrs: { id: "t-col" }, content: makeWideRows(2, true) }],
  );
  const tCol = colDiff.blocks[0].detail;
  assert.equal(tCol.kind, "table");
  if (tCol.kind === "table") {
    assert.equal(tCol.stats.colsAdded, 1);
    assert.equal(tCol.columns[1].status, "added");
    assert.equal(tCol.columns[1].rightHeader, "B");
  }
});

test("table triggers layoutRebuilt fallback when colspan/rowspan merge structure changes", () => {
  const leftTable: JSONContent = {
    type: "table",
    attrs: { id: "t-merge" },
    content: [
      makeRow("r0", [makeCell("Col 1", true), makeCell("Col 2", true)]),
      makeRow("r1", [makeCell("v1"), makeCell("v2")]),
    ],
  };
  const rightTable: JSONContent = {
    type: "table",
    attrs: { id: "t-merge" },
    content: [
      makeRow("r0", [makeCell("Merged Header", true, { colspan: 2 })]),
      makeRow("r1", [makeCell("v1"), makeCell("v2")]),
    ],
  };

  const diff = buildKdocDocumentDiff([leftTable], [rightTable]);
  const detail = diff.blocks[0].detail;
  assert.equal(detail.kind, "table");
  if (detail.kind === "table") {
    assert.equal(detail.layoutRebuilt, true);
    assert.equal(detail.rebuiltReason, "merge_span_changed");
    assert.equal(detail.leftNormalizedRows.length, 2);
    assert.equal(detail.rightNormalizedRows.length, 2);
    assert.ok(detail.badges.some((b) => b.label === "表格结构已重构"));
  }
});

/* ------------------------------------------- CodeBlock / 列表 / 容器 / Tabs / 资源 */

test("codeBlock emits Git line numbers, language badge, word highlights, and folds long unchanged code", () => {
  const unchangedLines = Array.from(
    { length: 10 },
    (_, i) => `const line${i + 1} = ${i + 1};`,
  );
  const leftCode = [
    ...unchangedLines,
    "const status = 'draft';",
    "return status;",
  ].join("\n");
  const rightCode = [
    ...unchangedLines,
    "const status = 'published';",
    "return status;",
  ].join("\n");

  const diff = buildKdocDocumentDiff(
    [
      {
        type: "codeBlock",
        attrs: { id: "cb1", language: "js" },
        content: [{ type: "text", text: leftCode }],
      },
    ],
    [
      {
        type: "codeBlock",
        attrs: { id: "cb1", language: "ts" },
        content: [{ type: "text", text: rightCode }],
      },
    ],
  );
  const blk = diff.blocks[0];
  assert.equal(blk.status, "modified");
  assert.ok(blk.badges.some((b) => b.label === "语言：js → ts"));
  assert.equal(blk.detail.kind, "codeBlock");
  if (blk.detail.kind !== "codeBlock") return;

  assert.equal(blk.detail.languageChanged, true);
  assert.equal(blk.detail.stats.removed, 1);
  assert.equal(blk.detail.stats.added, 1);
  assert.ok(blk.detail.segments.some((s) => s.kind === "collapsed_lines"));

  const remLine = blk.detail.lines.find((l) => l.kind === "removed");
  const addLine = blk.detail.lines.find((l) => l.kind === "added");
  assert.equal(remLine?.oldLineNumber, 11);
  assert.equal(addLine?.newLineNumber, 11);
  assert.ok(
    remLine?.inlineSpans?.some(
      (s) => s.kind === "removed" && s.text === "draft",
    ),
  );
  assert.ok(
    addLine?.inlineSpans?.some(
      (s) => s.kind === "added" && s.text === "published",
    ),
  );
});

test("lists, orderedList start, taskList checked, steps, callout, blockquote, details, and tabs recursive diffs", () => {
  const left: JSONContent[] = [
    {
      type: "orderedList",
      attrs: { id: "ol1", start: 1 },
      content: [
        {
          type: "listItem",
          attrs: { id: "li1" },
          content: [
            block("li1-p", "第一步"),
            {
              type: "bulletList",
              attrs: { id: "bl-nested" },
              content: [
                {
                  type: "listItem",
                  attrs: { id: "n1" },
                  content: [block("n1-p", "嵌套子项")],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "taskList",
      attrs: { id: "tl1" },
      content: [
        {
          type: "taskItem",
          attrs: { id: "ti1", checked: false },
          content: [block("ti1-p", "完成单测")],
        },
      ],
    },
    {
      type: "callout",
      attrs: { id: "co1", kind: "info" },
      content: [block("co1-p", "注意兼容性")],
    },
    {
      type: "details",
      attrs: { id: "det1", summary: "高级配置" },
      content: [block("det1-p", "旧配置说明")],
    },
    {
      type: "details",
      attrs: { id: "det-unchanged", summary: "未变更折叠块" },
      content: [block("det2-p", "原封不动")],
    },
    {
      type: "tabs",
      attrs: { id: "tabs1" },
      content: [
        {
          type: "tab",
          attrs: { id: "tab1", label: "Node.js" },
          content: [block("t1-p", "npm install")],
        },
        {
          type: "tab",
          attrs: { id: "tab2", label: "Go" },
          content: [block("t2-p", "go get old")],
        },
      ],
    },
    {
      type: "steps",
      attrs: { id: "st1" },
      content: [
        {
          type: "step",
          attrs: { id: "s1" },
          content: [block("s1-p", "初始化")],
        },
      ],
    },
  ];

  const right: JSONContent[] = [
    {
      type: "orderedList",
      attrs: { id: "ol1", start: 4 },
      content: [
        {
          type: "listItem",
          attrs: { id: "li1" },
          content: [
            block("li1-p", "第一步"),
            {
              type: "bulletList",
              attrs: { id: "bl-nested" },
              content: [
                {
                  type: "listItem",
                  attrs: { id: "n1" },
                  content: [block("n1-p", "嵌套子项已更新")],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "taskList",
      attrs: { id: "tl1" },
      content: [
        {
          type: "taskItem",
          attrs: { id: "ti1", checked: true },
          content: [block("ti1-p", "完成单测")],
        },
      ],
    },
    {
      type: "callout",
      attrs: { id: "co1", kind: "warning" },
      content: [block("co1-p", "注意强兼容性")],
    },
    {
      type: "details",
      attrs: { id: "det1", summary: "高级生产配置" },
      content: [block("det1-p", "新配置说明")],
    },
    {
      type: "details",
      attrs: { id: "det-unchanged", summary: "未变更折叠块" },
      content: [block("det2-p", "原封不动")],
    },
    {
      type: "tabs",
      attrs: { id: "tabs1" },
      content: [
        {
          type: "tab",
          attrs: { id: "tab1", label: "Node.js" },
          content: [block("t1-p", "npm install")],
        },
        {
          type: "tab",
          attrs: { id: "tab2", label: "Go" },
          content: [block("t2-p", "go get new")],
        },
        {
          type: "tab",
          attrs: { id: "tab3", label: "Python" },
          content: [block("t3-p", "pip install")],
        },
      ],
    },
    {
      type: "steps",
      attrs: { id: "st1" },
      content: [
        {
          type: "step",
          attrs: { id: "s1" },
          content: [block("s1-p", "初始化完成")],
        },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const ol = diff.blocks[0];
  assert.ok(ol.badges.some((b) => b.label === "起始编号：1 → 4"));
  if (ol.detail.kind === "list") {
    assert.equal(ol.detail.items[0].status, "modified");
  }

  const tl = diff.blocks[1];
  assert.equal(tl.detail.kind, "list");
  if (tl.detail.kind === "list") {
    const ti = tl.detail.items[0];
    assert.equal(ti.checkedChanged, true);
    assert.ok(ti.badges.some((b) => b.label.includes("☐ 未完成 → ☑ 已完成")));
  }

  const co = diff.blocks[2];
  assert.ok(co.badges.some((b) => b.label === "类型：说明 → 警告"));

  const detChanged = diff.blocks[3];
  assert.equal(detChanged.detail.kind, "container");
  if (detChanged.detail.kind === "container") {
    assert.equal(detChanged.detail.defaultOpen, true);
    assert.ok(
      detChanged.detail.summarySpans?.some(
        (s) => s.kind === "added" && s.text === "生产",
      ),
    );
  }

  const detUnchanged = diff.blocks[4];
  assert.equal(detUnchanged.status, "unchanged");
  if (detUnchanged.detail.kind === "container") {
    assert.equal(detUnchanged.detail.defaultOpen, false);
  }

  const tabs = diff.blocks[5];
  assert.equal(tabs.detail.kind, "tabs");
  if (tabs.detail.kind === "tabs") {
    assert.equal(tabs.detail.defaultSelectedIndex, 1);
    assert.deepEqual(tabs.detail.changedTabIndices, [1, 2]);
    assert.equal(tabs.detail.tabs[0].marker, null);
    assert.equal(tabs.detail.tabs[1].marker, "•");
    assert.equal(tabs.detail.tabs[2].marker, "+");
  }

  const steps = diff.blocks[6];
  assert.equal(steps.status, "modified");
  assert.equal(steps.detail.kind, "list");
});

test("image, attachment, snippetRef, documentRef, apiRef, embed, and divider produce semantic resource diffs", () => {
  const left: JSONContent[] = [
    {
      type: "image",
      attrs: {
        id: "img-same-asset",
        assetId: "asset-1",
        width: 400,
        align: "left",
      },
    },
    {
      type: "image",
      attrs: { id: "img-replaced", assetId: "asset-old", altText: "旧图" },
    },
    { type: "attachment", attrs: { id: "att1", assetId: "file-1" } },
    {
      type: "snippetRef",
      attrs: { id: "snip1", snippetId: "s-auth", revision: 2 },
    },
    {
      type: "documentRef",
      attrs: { id: "docref1", documentId: "doc-a", blockId: "b1" },
    },
    {
      type: "apiRef",
      attrs: { id: "api1", apiDefinitionId: "api-v1", operationId: "getUser" },
    },
    {
      type: "embed",
      attrs: { id: "emb1", provider: "youtube", resourceId: "dQw4w9WgXcQ" },
    },
    { type: "divider", attrs: { id: "div1" } },
  ];

  const right: JSONContent[] = [
    {
      type: "image",
      attrs: {
        id: "img-same-asset",
        assetId: "asset-1",
        altText: "",
        width: 640,
        align: "center",
      },
    },
    {
      type: "image",
      attrs: { id: "img-replaced", assetId: "asset-new", altText: "新图" },
    },
    { type: "attachment", attrs: { id: "att1", assetId: "file-2" } },
    {
      type: "snippetRef",
      attrs: { id: "snip1", snippetId: "s-auth", revision: 3 },
    },
    {
      type: "documentRef",
      attrs: { id: "docref1", documentId: "doc-a", blockId: "b2" },
    },
    {
      type: "apiRef",
      attrs: {
        id: "api1",
        apiDefinitionId: "api-v1",
        operationId: "listUsers",
      },
    },
    {
      type: "embed",
      attrs: { id: "emb1", provider: "vimeo", resourceId: "12345678" },
    },
    { type: "divider", attrs: { id: "div2" } },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });

  const imgSame = diff.blocks[0];
  assert.equal(imgSame.detail.kind, "image");
  if (imgSame.detail.kind === "image") {
    assert.equal(imgSame.detail.assetIdChanged, false);
    assert.equal(imgSame.detail.left?.altTextMode, "default");
    assert.equal(imgSame.detail.right?.altTextMode, "empty_override");
  }
  assert.ok(imgSame.badges.some((b) => b.label.includes("（显式空 AltText）")));
  assert.ok(imgSame.badges.some((b) => b.label.includes("640 × auto")));
  assert.ok(imgSame.badges.some((b) => b.label.includes("左对齐 → 居中")));

  const imgReplaced = diff.blocks[1];
  if (imgReplaced.detail.kind === "image") {
    assert.equal(imgReplaced.detail.assetIdChanged, true);
  }
  assert.ok(
    imgReplaced.badges.some(
      (b) => b.label === "图片资源：asset-old → asset-new",
    ),
  );

  assert.ok(
    diff.blocks[2].badges.some((b) => b.label === "附件资源：file-1 → file-2"),
  );
  assert.ok(diff.blocks[3].badges.some((b) => b.label === "修订：#2 → #3"));
  assert.ok(diff.blocks[4].badges.some((b) => b.label === "锚点：b1 → b2"));
  assert.ok(
    diff.blocks[5].badges.some((b) => b.label === "操作：getUser → listUsers"),
  );
  assert.ok(
    diff.blocks[6].badges.some((b) => b.label === "嵌入来源：YouTube → Vimeo"),
  );

  // divider div1 removed, div2 added
  assert.equal(diff.blocks[7].type, "divider");
  assert.equal(diff.blocks[7].status, "removed");
  assert.equal(diff.blocks[8].type, "divider");
  assert.equal(diff.blocks[8].status, "added");
});
