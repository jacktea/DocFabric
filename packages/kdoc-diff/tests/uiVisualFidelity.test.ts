import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildKdocDocumentDiff,
  renderBlockDiffHtml,
  type JSONContent,
} from "../dist/core/index.js";

test("pure inline color/fontSize/highlight/link changes highlight exact range and render color swatches", () => {
  const left: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "p-color" },
      content: [
        { type: "text", text: "普通文本 " },
        {
          type: "text",
          text: "重点词",
          marks: [
            { type: "textStyle", attrs: { color: "#111111", fontSize: 14 } },
          ],
        },
        { type: "text", text: " 结尾" },
      ],
    },
  ];
  const right: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "p-color" },
      content: [
        { type: "text", text: "普通文本 " },
        {
          type: "text",
          text: "重点词",
          marks: [
            { type: "textStyle", attrs: { color: "#dc2626", fontSize: 18 } },
            { type: "highlight", attrs: { color: "#fef08a", opacity: 80 } },
            { type: "link", attrs: { href: "https://example.com/guide" } },
          ],
        },
        { type: "text", text: " 结尾" },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const block = diff.blocks[0]!;
  assert.equal(block.status, "modified");
  assert.equal(block.detail.kind, "text");
  if (block.detail.kind === "text") {
    assert.equal(block.detail.formatOnlyChanged, true);
    assert.ok(block.detail.richOps?.some((op) => op.kind === "format_changed"));
  }

  const unifiedHtml = renderBlockDiffHtml(block, "unified");
  assert.match(unifiedHtml, /kdoc-diff-fmt-changed-right/);
  assert.match(unifiedHtml, /style="color: #dc2626; font-size: 18px"/);
  assert.match(unifiedHtml, /rgba\(254, 240, 138, 0\.8\)/);
  assert.match(unifiedHtml, /href="https:\/\/example\.com\/guide"/);
  assert.match(
    unifiedHtml,
    /data-diff-format-change="[^"]*文字颜色：#111111 → #dc2626/,
  );
  assert.match(
    unifiedHtml,
    /<span class="kdoc-diff-color-swatch" style="background-color: #dc2626" aria-hidden="true"><\/span>#dc2626/,
  );
  // Stripping tags keeps exact readable badge text.
  const plain = unifiedHtml.replace(/<[^>]+>/g, "");
  assert.match(plain, /文字颜色：#111111 → #dc2626/);

  const leftHtml = renderBlockDiffHtml(block, "left");
  assert.match(leftHtml, /kdoc-diff-fmt-changed-left/);
  assert.match(leftHtml, /style="color: #111111; font-size: 14px"/);
  const rightHtml = renderBlockDiffHtml(block, "right");
  assert.match(rightHtml, /kdoc-diff-fmt-changed-right/);
  assert.match(rightHtml, /style="color: #dc2626; font-size: 18px"/);
});

test("mixed text + style edit preserves marks, atoms (math/mention/hardBreak), and partial-word recolor without fake del/ins", () => {
  const left: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "p-mixed" },
      content: [
        { type: "text", text: "hello " },
        {
          type: "text",
          text: "旧词",
          marks: [{ type: "textStyle", attrs: { color: "#1d4ed8" } }],
        },
        { type: "text", text: " " },
        { type: "mention", attrs: { userId: "alice" } },
        { type: "text", text: " " },
        { type: "inlineMath", attrs: { latex: "x^2" } },
        { type: "hardBreak" },
        { type: "text", text: "next" },
      ],
    },
  ];
  const right: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "p-mixed" },
      content: [
        {
          type: "text",
          text: "hel",
          marks: [{ type: "textStyle", attrs: { color: "#dc2626" } }],
        },
        { type: "text", text: "lo " },
        {
          type: "text",
          text: "新词",
          marks: [{ type: "textStyle", attrs: { color: "#059669" } }],
        },
        { type: "text", text: " " },
        { type: "mention", attrs: { userId: "alice" } },
        { type: "text", text: " " },
        { type: "inlineMath", attrs: { latex: "x^2" } },
        { type: "hardBreak" },
        { type: "hardBreak" },
        { type: "text", text: "next" },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const unifiedHtml = renderBlockDiffHtml(diff.blocks[0]!, "unified");

  // Partial-word recolor ("hello" -> "hel"[red] + "lo") must be format_changed, not del/ins.
  assert.doesNotMatch(unifiedHtml, /<del[^>]*>hello<\/del>/);
  assert.match(
    unifiedHtml,
    /<span class="kdoc-diff-fmt-changed kdoc-diff-fmt-changed-right"[^>]*><span class="kdoc-text-style" style="color: #dc2626">hel<\/span><\/span>lo/,
  );
  // Replaced colored text keeps both old and new colors inside <del>/<ins> and flags unchanged "词" as format_changed.
  assert.match(
    unifiedHtml,
    /<del class="kdoc-diff-del" data-diff-marker="-"><span class="kdoc-text-style" style="color: #1d4ed8">旧<\/span><\/del>/,
  );
  assert.match(
    unifiedHtml,
    /<ins class="kdoc-diff-ins" data-diff-marker="\+"><span class="kdoc-text-style" style="color: #059669">新<\/span><\/ins>/,
  );
  assert.match(
    unifiedHtml,
    /<span class="kdoc-diff-fmt-changed kdoc-diff-fmt-changed-right"[^>]*><span class="kdoc-text-style" style="color: #059669">词<\/span><\/span>/,
  );
  // Mention, inlineMath, and hardBreak diff marker remain visible.
  assert.match(unifiedHtml, /kdoc-mention[^>]*>@alice/);
  assert.match(unifiedHtml, /kdoc-math-inline/);
  assert.match(unifiedHtml, /kdoc-diff-br-mark/);
});

test("same-color range adjustment emits range badge for textStyle color and highlights only changed slice", () => {
  const left: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "p-range" },
      content: [
        {
          type: "text",
          text: "第一段",
          marks: [{ type: "textStyle", attrs: { color: "#dc2626" } }],
        },
        { type: "text", text: " 和 第二段" },
      ],
    },
  ];
  const right: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "p-range" },
      content: [
        {
          type: "text",
          text: "第一段",
          marks: [{ type: "textStyle", attrs: { color: "#dc2626" } }],
        },
        { type: "text", text: " 和 " },
        {
          type: "text",
          text: "第二段",
          marks: [{ type: "textStyle", attrs: { color: "#dc2626" } }],
        },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const block = diff.blocks[0]!;
  assert.equal(block.status, "modified");
  assert.ok(
    block.badges.some((b) => b.label === "样式范围已调整（文字颜色）"),
    `expected range badge, got: ${JSON.stringify(block.badges)}`,
  );

  const unifiedHtml = renderBlockDiffHtml(block, "unified");
  assert.match(
    unifiedHtml,
    /<span class="kdoc-diff-fmt-changed kdoc-diff-fmt-changed-right"[^>]*><span class="kdoc-text-style" style="color: #dc2626">第二段<\/span><\/span>/,
  );
  // First segment stayed identically colored, not marked format_changed.
  assert.match(
    unifiedHtml,
    /<span class="kdoc-text-style" style="color: #dc2626">第一段<\/span> 和 <span class="kdoc-diff-fmt-changed/,
  );
});

test("single-paragraph and multi-paragraph table cells preserve color diffs, align badges, and cell type changes", () => {
  const left: JSONContent[] = [
    {
      type: "table",
      attrs: { id: "t-rich" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "r0" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "c0" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "cp0", align: "left" },
                  content: [{ type: "text", text: "金额" }],
                },
              ],
            },
            {
              type: "tableCell",
              attrs: { id: "c1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "cp1a" },
                  content: [{ type: "text", text: "第一行" }],
                },
                {
                  type: "paragraph",
                  attrs: { id: "cp1b" },
                  content: [{ type: "text", text: "第二行" }],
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
      type: "table",
      attrs: { id: "t-rich" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "r0" },
          content: [
            {
              type: "tableHeader",
              attrs: { id: "c0" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "cp0", align: "center" },
                  content: [
                    {
                      type: "text",
                      text: "金额",
                      marks: [
                        { type: "textStyle", attrs: { color: "#dc2626" } },
                      ],
                    },
                  ],
                },
              ],
            },
            {
              type: "tableCell",
              attrs: { id: "c1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "cp1a" },
                  content: [{ type: "text", text: "第一行" }],
                },
                {
                  type: "paragraph",
                  attrs: { id: "cp1b" },
                  content: [
                    {
                      type: "text",
                      text: "第二行",
                      marks: [
                        { type: "textStyle", attrs: { color: "#2563eb" } },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const unifiedHtml = renderBlockDiffHtml(diff.blocks[0]!, "unified");
  // Single-paragraph cell shows text color, format highlight, center align, cell type badge, and color swatch badge.
  assert.match(unifiedHtml, /style="color: #dc2626"/);
  assert.match(unifiedHtml, /kdoc-diff-fmt-changed-right/);
  assert.match(unifiedHtml, /kdoc-diff-cell-p" style="text-align: center"/);
  assert.match(unifiedHtml, /单元格类型：普通 → 表头/);
  assert.match(unifiedHtml, /对齐：左对齐 → 居中/);
  assert.match(
    unifiedHtml,
    /kdoc-diff-color-swatch" style="background-color: #dc2626"/,
  );
  // Multi-paragraph cell surfaces nested badges bar for the second paragraph.
  assert.match(unifiedHtml, /kdoc-diff-nested-badges/);
  assert.match(
    unifiedHtml,
    /kdoc-diff-color-swatch" style="background-color: #2563eb"/,
  );
});

test("nested containers surface compact badges and tabs split view shows inline title diffs", () => {
  const left: JSONContent[] = [
    {
      type: "bulletList",
      attrs: { id: "ul1" },
      content: [
        {
          type: "listItem",
          attrs: { id: "li1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "lip1" },
              content: [{ type: "text", text: "列表说明" }],
            },
          ],
        },
      ],
    },
    {
      type: "callout",
      attrs: { id: "co1", kind: "info" },
      content: [
        {
          type: "paragraph",
          attrs: { id: "cop1" },
          content: [{ type: "text", text: "提示正文" }],
        },
      ],
    },
    {
      type: "tabs",
      attrs: { id: "tabs1" },
      content: [
        {
          type: "tab",
          attrs: { id: "tab1", label: "旧版安装" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "tp1" },
              content: [{ type: "text", text: "内容" }],
            },
          ],
        },
      ],
    },
  ];
  const right: JSONContent[] = [
    {
      type: "bulletList",
      attrs: { id: "ul1" },
      content: [
        {
          type: "listItem",
          attrs: { id: "li1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "lip1" },
              content: [
                {
                  type: "text",
                  text: "列表说明",
                  marks: [{ type: "textStyle", attrs: { color: "#16a34a" } }],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "callout",
      attrs: { id: "co1", kind: "info" },
      content: [
        {
          type: "paragraph",
          attrs: { id: "cop1" },
          content: [
            {
              type: "text",
              text: "提示正文",
              marks: [{ type: "textStyle", attrs: { color: "#ea580c" } }],
            },
          ],
        },
      ],
    },
    {
      type: "tabs",
      attrs: { id: "tabs1" },
      content: [
        {
          type: "tab",
          attrs: { id: "tab1", label: "新版安装" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "tp1" },
              content: [{ type: "text", text: "内容" }],
            },
          ],
        },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const listHtml = renderBlockDiffHtml(diff.blocks[0]!, "unified");
  assert.match(listHtml, /kdoc-diff-nested-badges/);
  assert.match(
    listHtml,
    /kdoc-diff-color-swatch" style="background-color: #16a34a"/,
  );
  assert.doesNotMatch(
    listHtml,
    /<div class="kdoc-diff-block kdoc-diff-status-modified kdoc-diff-block-nested"[^>]*><div class="kdoc-diff-block-meta">/,
  );

  const calloutHtml = renderBlockDiffHtml(diff.blocks[1]!, "unified");
  assert.match(calloutHtml, /kdoc-diff-nested-badges/);
  assert.match(
    calloutHtml,
    /kdoc-diff-color-swatch" style="background-color: #ea580c"/,
  );

  const tabsLeftHtml = renderBlockDiffHtml(diff.blocks[2]!, "left");
  const tabsRightHtml = renderBlockDiffHtml(diff.blocks[2]!, "right");
  assert.match(tabsLeftHtml, /<del class="kdoc-diff-del"[^>]*>旧<\/del>版安装/);
  assert.match(
    tabsRightHtml,
    /<ins class="kdoc-diff-ins"[^>]*>新<\/ins>版安装/,
  );
});

test("mathBlock and resource cards show old-vs-new pairs in unified view and math source diff in split view", () => {
  const left: JSONContent[] = [
    {
      type: "mathBlock",
      attrs: { id: "m1", latex: "E = mc^2", align: "center" },
    },
    {
      type: "attachment",
      attrs: { id: "at1", assetId: "asset-old" },
    },
    {
      type: "documentRef",
      attrs: { id: "dr1", documentId: "doc-old", blockId: "b1" },
    },
    {
      type: "apiRef",
      attrs: { id: "ar1", apiDefinitionId: "api-old", operationId: "getUser" },
    },
    {
      type: "embed",
      attrs: { id: "em1", provider: "youtube", resourceId: "old-vid" },
    },
  ];
  const right: JSONContent[] = [
    {
      type: "mathBlock",
      attrs: { id: "m1", latex: "E = mc^3", align: "center" },
    },
    {
      type: "attachment",
      attrs: { id: "at1", assetId: "asset-new" },
    },
    {
      type: "documentRef",
      attrs: { id: "dr1", documentId: "doc-new", blockId: "b2" },
    },
    {
      type: "apiRef",
      attrs: {
        id: "ar1",
        apiDefinitionId: "api-new",
        operationId: "listUsers",
      },
    },
    {
      type: "embed",
      attrs: { id: "em1", provider: "figma", resourceId: "new-board" },
    },
  ];

  const options = {
    resolvedAssets: {
      attachments: {
        "asset-old": { name: "旧手册.pdf" },
        "asset-new": { name: "新手册.pdf" },
      },
      documents: {
        "doc-old": { title: "旧指南" },
        "doc-new": { title: "新指南" },
      },
    },
  };

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });

  const mathUnified = renderBlockDiffHtml(diff.blocks[0]!, "unified", options);
  assert.match(mathUnified, /kdoc-diff-math-pair/);
  assert.match(mathUnified, /- 原公式/);
  assert.match(mathUnified, /\+ 新公式/);
  assert.match(mathUnified, /kdoc-diff-math-source/);
  assert.match(mathUnified, /<del class="kdoc-diff-del"[^>]*>2<\/del>/);
  assert.match(mathUnified, /<ins class="kdoc-diff-ins"[^>]*>3<\/ins>/);

  const mathLeft = renderBlockDiffHtml(diff.blocks[0]!, "left", options);
  assert.doesNotMatch(mathLeft, /kdoc-diff-math-pair/);
  assert.match(mathLeft, /kdoc-diff-math-source/);
  assert.match(mathLeft, /<del class="kdoc-diff-del"[^>]*>2<\/del>/);

  const attUnified = renderBlockDiffHtml(diff.blocks[1]!, "unified", options);
  assert.match(attUnified, /kdoc-diff-resource-pair/);
  assert.match(attUnified, /旧手册\.pdf/);
  assert.match(attUnified, /新手册\.pdf/);

  const docUnified = renderBlockDiffHtml(diff.blocks[2]!, "unified", options);
  assert.match(docUnified, /kdoc-diff-resource-pair/);
  assert.match(docUnified, /旧指南/);
  assert.match(docUnified, /新指南/);

  const apiUnified = renderBlockDiffHtml(diff.blocks[3]!, "unified", options);
  assert.match(apiUnified, /kdoc-diff-resource-pair/);
  assert.match(apiUnified, /api-old · getUser/);
  assert.match(apiUnified, /api-new · listUsers/);

  const embedUnified = renderBlockDiffHtml(diff.blocks[4]!, "unified", options);
  assert.match(embedUnified, /kdoc-diff-resource-pair/);
  assert.match(embedUnified, /old-vid/);
  assert.match(embedUnified, /new-board/);
});

test("rich inline diff, formatSummary attribute, and math source diff safely escape XSS payloads", () => {
  const xss = `"><script>alert(1)</script>`;
  const left: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "px" },
      content: [
        {
          type: "text",
          text: xss,
          marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
        },
      ],
    },
    {
      type: "mathBlock",
      attrs: { id: "mx", latex: `a + ${xss}` },
    },
  ];
  const right: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "px" },
      content: [
        {
          type: "text",
          text: xss,
          marks: [
            { type: "link", attrs: { href: `https://example.com/?q=${xss}` } },
          ],
        },
      ],
    },
    {
      type: "mathBlock",
      attrs: { id: "mx", latex: `b + ${xss}` },
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const html = diff.blocks
    .map((b) => renderBlockDiffHtml(b, "unified"))
    .join("\n");
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.match(html, /&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});
