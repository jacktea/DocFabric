import { test } from "node:test";
import assert from "node:assert/strict";
import type { JSONContent } from "@tiptap/core";
import { buildKdocDocumentDiff } from "../../src/core/diff.ts";
import { buildKdocSourceDiff } from "../../src/core/kdocToMarkdown.ts";
import {
  collectKdocDiffAssetRefs,
  renderBlockDiffHtml,
  renderSourceDiffHtml,
  renderSplitSideBlockHtml,
  safeImageSrc,
} from "../../src/core/diffRender.ts";

test("diffRender escapes XSS payloads in text, attributes, table cells, code, tabs, details and resources", () => {
  const xss = `<script>alert("xss")</script><img src=x onerror=alert(1)>`;
  const left: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: "h1", level: 2 },
      content: [{ type: "text", text: `旧标题 ${xss}` }],
    },
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        {
          type: "text",
          text: "恶意链接",
          marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
        },
      ],
    },
    {
      type: "details",
      attrs: { id: "d1", summary: `折叠 ${xss}` },
      content: [
        {
          type: "paragraph",
          attrs: { id: "dp1" },
          content: [{ type: "text", text: "旧内容" }],
        },
      ],
    },
  ];
  const right: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: "h1", level: 2 },
      content: [{ type: "text", text: `新标题 ${xss}` }],
    },
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        {
          type: "text",
          text: "安全链接",
          marks: [
            { type: "link", attrs: { href: 'https://example.com/?a="1"' } },
          ],
        },
      ],
    },
    {
      type: "details",
      attrs: { id: "d1", summary: `折叠更新 ${xss}` },
      content: [
        {
          type: "paragraph",
          attrs: { id: "dp1" },
          content: [{ type: "text", text: `新内容 ${xss}` }],
        },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const html = diff.blocks
    .map((block) => renderBlockDiffHtml(block, "unified"))
    .join("\n");

  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<img\b[^>]*onerror=/i);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /<del class="kdoc-diff-del"/);
  assert.match(html, /<ins class="kdoc-diff-ins"/);
  assert.match(html, /<details class="kdoc-details kdoc-diff-container" open/);
});

test("safeImageSrc accepts safe protocols and rejects dangerous schemes", () => {
  assert.equal(
    safeImageSrc("blob:http://localhost/123"),
    "blob:http://localhost/123",
  );
  assert.equal(
    safeImageSrc("https://cdn.example.com/a.png"),
    "https://cdn.example.com/a.png",
  );
  assert.equal(safeImageSrc("/assets/a.png"), "/assets/a.png");
  assert.equal(
    safeImageSrc("data:image/png;base64,AAAA"),
    "data:image/png;base64,AAAA",
  );
  assert.equal(safeImageSrc("javascript:alert(1)"), null);
  assert.equal(safeImageSrc("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(safeImageSrc("data:image/svg+xml;base64,AAAA"), null);
  assert.equal(safeImageSrc("//evil.example.com/a.png"), null);
});

test("diffRender renders regular 2D table diff with row fold expansion and rebuilt table layout", () => {
  const makeRow = (id: string, name: string, val: string): JSONContent => ({
    type: "tableRow",
    content: [
      {
        type: "tableCell",
        content: [
          {
            type: "paragraph",
            attrs: { id: `${id}-1` },
            content: [{ type: "text", text: name }],
          },
        ],
      },
      {
        type: "tableCell",
        content: [
          {
            type: "paragraph",
            attrs: { id: `${id}-2` },
            content: [{ type: "text", text: val }],
          },
        ],
      },
    ],
  });
  const headerRow: JSONContent = {
    type: "tableRow",
    content: [
      {
        type: "tableHeader",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "名称" }] },
        ],
      },
      {
        type: "tableHeader",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "值" }] },
        ],
      },
    ],
  };

  const sameRows = Array.from({ length: 8 }, (_, idx) =>
    makeRow(`r${idx}`, `Row ${idx}`, `V${idx}`),
  );
  const leftTable: JSONContent = {
    type: "table",
    attrs: { id: "t1" },
    content: [headerRow, ...sameRows, makeRow("r-last", "Target", "Old")],
  };
  const rightTable: JSONContent = {
    type: "table",
    attrs: { id: "t1" },
    content: [headerRow, ...sameRows, makeRow("r-last", "Target", "New")],
  };

  const diff = buildKdocDocumentDiff([leftTable], [rightTable]);
  const collapsedHtml = renderBlockDiffHtml(diff.blocks[0], "unified");
  assert.match(
    collapsedHtml,
    /data-diff-expand-table-rows="table-rows-fold-1"/,
  );
  assert.match(collapsedHtml, /展开中间/);
  assert.match(collapsedHtml, /<del class="kdoc-diff-del"[^>]*>Old<\/del>/);
  assert.match(collapsedHtml, /<ins class="kdoc-diff-ins"[^>]*>New<\/ins>/);

  const expandedHtml = renderBlockDiffHtml(diff.blocks[0], "unified", {
    expandedTableRowGroups: new Set(["table-rows-fold-1"]),
  });
  assert.doesNotMatch(expandedHtml, /data-diff-expand-table-rows/);
  assert.match(expandedHtml, /Row 4/);

  // Rebuilt merge table
  const rebuiltLeft: JSONContent = {
    type: "table",
    attrs: { id: "t2" },
    content: [headerRow, makeRow("x1", "A", "1")],
  };
  const rebuiltRight: JSONContent = {
    type: "table",
    attrs: { id: "t2" },
    content: [
      {
        type: "tableRow",
        content: [
          {
            type: "tableHeader",
            attrs: { colspan: 2 },
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "合并表头" }],
              },
            ],
          },
        ],
      },
      makeRow("x1", "A", "1"),
    ],
  };
  const rebuiltDiff = buildKdocDocumentDiff([rebuiltLeft], [rebuiltRight]);
  const rebuiltHtml = renderBlockDiffHtml(rebuiltDiff.blocks[0], "unified");
  assert.match(rebuiltHtml, /表格结构已重构/);
  assert.match(rebuiltHtml, /旧版表格/);
  assert.match(rebuiltHtml, /新版表格/);
});

test("diffRender renders codeBlock Git diff with fold lines and syntax highlight", () => {
  const unchangedLines = Array.from(
    { length: 10 },
    (_, i) => `const x${i} = ${i};`,
  ).join("\n");
  const leftCode: JSONContent = {
    type: "codeBlock",
    attrs: { id: "c1", language: "js" },
    content: [
      { type: "text", text: `${unchangedLines}\nconst target = "old";` },
    ],
  };
  const rightCode: JSONContent = {
    type: "codeBlock",
    attrs: { id: "c1", language: "ts" },
    content: [
      { type: "text", text: `${unchangedLines}\nconst target = "new";` },
    ],
  };

  const diff = buildKdocDocumentDiff([leftCode], [rightCode]);
  const html = renderBlockDiffHtml(diff.blocks[0], "unified");
  assert.match(html, /js → ts/);
  assert.match(html, /data-diff-expand-code-lines="code-fold-1"/);
  assert.match(html, /kdoc-diff-code-line-removed/);
  assert.match(html, /kdoc-diff-code-line-added/);

  const expanded = renderBlockDiffHtml(diff.blocks[0], "unified", {
    expandedCodeLineGroups: new Set(["code-fold-1"]),
  });
  assert.doesNotMatch(expanded, /data-diff-expand-code-lines/);
  assert.match(expanded, /x0/);
});

test("diffRender renders format-only capsules, taskList/orderedList, callout, tabs, images and resources", () => {
  const left: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "fmt" },
      content: [{ type: "text", text: "重要说明" }],
    },
    {
      type: "taskList",
      attrs: { id: "tl" },
      content: [
        {
          type: "taskItem",
          attrs: { id: "ti1", checked: false },
          content: [
            {
              type: "paragraph",
              attrs: { id: "tip1" },
              content: [{ type: "text", text: "待办" }],
            },
          ],
        },
      ],
    },
    {
      type: "tabs",
      attrs: { id: "tb" },
      content: [
        {
          type: "tab",
          attrs: { id: "tab1", label: "安装" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "tp1" },
              content: [{ type: "text", text: "unchanged" }],
            },
          ],
        },
        {
          type: "tab",
          attrs: { id: "tab2", label: "配置" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "tp2" },
              content: [{ type: "text", text: "old cfg" }],
            },
          ],
        },
      ],
    },
    {
      type: "image",
      attrs: { id: "img1", assetId: "a1", altText: "旧图" },
    },
    {
      type: "snippetRef",
      attrs: { id: "sr1", snippetId: "snip-1", revision: 1 },
    },
  ];
  const right: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "fmt" },
      content: [{ type: "text", text: "重要说明", marks: [{ type: "bold" }] }],
    },
    {
      type: "taskList",
      attrs: { id: "tl" },
      content: [
        {
          type: "taskItem",
          attrs: { id: "ti1", checked: true },
          content: [
            {
              type: "paragraph",
              attrs: { id: "tip1" },
              content: [{ type: "text", text: "待办" }],
            },
          ],
        },
      ],
    },
    {
      type: "tabs",
      attrs: { id: "tb" },
      content: [
        {
          type: "tab",
          attrs: { id: "tab1", label: "安装" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "tp1" },
              content: [{ type: "text", text: "unchanged" }],
            },
          ],
        },
        {
          type: "tab",
          attrs: { id: "tab2", label: "配置" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "tp2" },
              content: [{ type: "text", text: "new cfg" }],
            },
          ],
        },
      ],
    },
    {
      type: "image",
      attrs: { id: "img1", assetId: "a2", altText: "" },
    },
    {
      type: "snippetRef",
      attrs: { id: "sr1", snippetId: "snip-1", revision: 2 },
    },
  ];

  const refs = collectKdocDiffAssetRefs(left, right);
  assert.deepEqual(refs.imageAssetIds.sort(), ["a1", "a2"]);
  assert.equal(refs.snippets.length, 2);

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const options = {
    resolvedAssets: {
      images: {
        a1: { src: "blob:http://localhost/old", alt: "旧默认" },
        a2: { src: "blob:http://localhost/new", alt: "新默认" },
      },
      snippets: {
        "snip-1:1": {
          name: "公共说明",
          rightBlocks: [
            {
              type: "paragraph",
              attrs: { id: "s1" },
              content: [{ type: "text", text: "旧片段" }],
            },
          ],
        },
        "snip-1:2": {
          name: "公共说明",
          rightBlocks: [
            {
              type: "paragraph",
              attrs: { id: "s1" },
              content: [{ type: "text", text: "新片段" }],
            },
          ],
        },
      },
      snippetDiffs: {
        "snip-1:1->snip-1:2": buildKdocDocumentDiff(
          [
            {
              type: "paragraph",
              attrs: { id: "s1" },
              content: [{ type: "text", text: "旧片段" }],
            },
          ],
          [
            {
              type: "paragraph",
              attrs: { id: "s1" },
              content: [{ type: "text", text: "新片段" }],
            },
          ],
          { collapseUnchanged: false },
        ).blocks,
      },
    },
    expandedSnippets: new Set(["blk-sr1"]),
  };

  const fmtHtml = renderBlockDiffHtml(diff.blocks[0], "unified", options);
  assert.match(fmtHtml, /<strong>重要说明<\/strong>/);
  assert.match(fmtHtml, /\+加粗/);
  assert.doesNotMatch(fmtHtml, /"marks":/);

  const taskHtml = renderBlockDiffHtml(diff.blocks[1], "unified", options);
  assert.match(taskHtml, /☐ 未完成 → ☑ 已完成/);

  const tabsHtml = renderBlockDiffHtml(diff.blocks[2], "unified", options);
  assert.match(tabsHtml, /kdoc-diff-tab-marker/);
  assert.match(tabsHtml, /展开全部变更页签/);

  const tabsExpandedHtml = renderBlockDiffHtml(diff.blocks[2], "unified", {
    ...options,
    expandedAllTabs: new Set(["blk-tb"]),
  });
  assert.match(tabsExpandedHtml, /is-expanded-all/);
  assert.match(tabsExpandedHtml, /收起为单页签/);

  const imgHtml = renderBlockDiffHtml(diff.blocks[3], "unified", options);
  assert.match(imgHtml, /- 原图/);
  assert.match(imgHtml, /\+ 新图/);
  assert.match(imgHtml, /显式空 AltText/);

  const snipHtml = renderBlockDiffHtml(diff.blocks[4], "unified", options);
  assert.match(snipHtml, /公共说明/);
  assert.match(snipHtml, /旧/);
  assert.match(snipHtml, /新/);
});

test("renderSplitSideBlockHtml returns null on missing side and renderSourceDiffHtml expands hunks", () => {
  const diff = buildKdocDocumentDiff(
    [
      {
        type: "paragraph",
        attrs: { id: "rem" },
        content: [{ type: "text", text: "已删除" }],
      },
    ],
    [
      {
        type: "paragraph",
        attrs: { id: "add" },
        content: [{ type: "text", text: "已新增" }],
      },
    ],
  );
  assert.equal(renderSplitSideBlockHtml(diff.blocks[0], "right"), null);
  assert.ok(
    renderSplitSideBlockHtml(diff.blocks[0], "left")?.includes("已删除"),
  );
  assert.equal(renderSplitSideBlockHtml(diff.blocks[1], "left"), null);
  assert.ok(
    renderSplitSideBlockHtml(diff.blocks[1], "right")?.includes("已新增"),
  );

  const manyLeft: JSONContent[] = Array.from({ length: 12 }, (_, i) => ({
    type: "paragraph",
    attrs: { id: `p-${i}` },
    content: [{ type: "text", text: `Line ${i}` }],
  }));
  const manyRight = [
    ...manyLeft.slice(0, 11),
    {
      type: "paragraph",
      attrs: { id: "p-11" },
      content: [{ type: "text", text: "Line 11 updated" }],
    },
  ];
  const srcDiff = buildKdocSourceDiff(manyLeft, manyRight);
  const srcHtml = renderSourceDiffHtml(srcDiff);
  assert.match(srcHtml, /data-diff-expand-source-hunk="source-fold-1"/);
  const expandedSrc = renderSourceDiffHtml(srcDiff, new Set(["source-fold-1"]));
  assert.doesNotMatch(expandedSrc, /data-diff-expand-source-hunk/);
  assert.match(expandedSrc, /Line 0/);
});

test("diff HTML keeps axe structure: tablist owns only tabs and scroll regions are focusable", () => {
  const left: JSONContent[] = [
    {
      type: "tabs",
      attrs: { id: "tabs-a11y" },
      content: [
        {
          type: "tab",
          attrs: { id: "tab-a", label: "Node" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "a1" },
              content: [{ type: "text", text: "npm" }],
            },
          ],
        },
        {
          type: "tab",
          attrs: { id: "tab-b", label: "Go" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "b1" },
              content: [{ type: "text", text: "go get" }],
            },
          ],
        },
      ],
    },
    {
      type: "table",
      attrs: { id: "tbl-a11y" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "row-1" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "cell-1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "cell-p" },
                  content: [{ type: "text", text: "旧" }],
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
      type: "tabs",
      attrs: { id: "tabs-a11y" },
      content: [
        {
          type: "tab",
          attrs: { id: "tab-a", label: "Node" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "a1" },
              content: [{ type: "text", text: "npm ci" }],
            },
          ],
        },
        {
          type: "tab",
          attrs: { id: "tab-b", label: "Go" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "b1" },
              content: [{ type: "text", text: "go install" }],
            },
          ],
        },
      ],
    },
    {
      type: "table",
      attrs: { id: "tbl-a11y" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "row-1" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "cell-1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "cell-p" },
                  content: [{ type: "text", text: "新" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const html = diff.blocks
    .map((block) => renderBlockDiffHtml(block, "unified"))
    .join("\n");

  // axe aria-required-children: role=tablist 只能包含 role=tab。
  assert.match(
    html,
    /<div class="kdoc-diff-tabs-list" role="tablist"[^>]*>(?:(?!<\/div>)[\s\S])*?role="tab"/,
  );
  assert.ok(
    !/class="kdoc-tabs-bar kdoc-diff-tabs-bar" role="tablist"/.test(html),
    "the tabs bar wrapper must not claim role=tablist (it holds the expand-all button)",
  );
  assert.match(
    html,
    /data-diff-tabs-expand-all="[^"]+"/,
    "expand-all stays available next to the tablist",
  );

  // axe scrollable-region-focusable: 横向滚动容器必须可聚焦。
  assert.match(
    html,
    /<div class="kdoc-table-scroll" tabindex="0">/,
    "diff table scroll wrapper is keyboard focusable",
  );
});

test("renderBlockDiffHtml localizes callout titles when locale option is provided", () => {
  const left: JSONContent[] = [
    {
      type: "callout",
      attrs: { id: "co-i18n", kind: "info" },
      content: [
        {
          type: "paragraph",
          attrs: { id: "co-p" },
          content: [{ type: "text", text: "Details" }],
        },
      ],
    },
  ];
  const right: JSONContent[] = [
    {
      type: "callout",
      attrs: { id: "co-i18n", kind: "danger" },
      content: [
        {
          type: "paragraph",
          attrs: { id: "co-p" },
          content: [{ type: "text", text: "Details" }],
        },
      ],
    },
  ];
  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  const enHtml = renderBlockDiffHtml(diff.blocks[0], "unified", {
    locale: "en-US",
  });
  assert.match(
    enHtml,
    /<div class="kdoc-callout-title">Note → Important<\/div>/,
  );

  const zhHtml = renderBlockDiffHtml(diff.blocks[0], "unified");
  assert.match(zhHtml, /<div class="kdoc-callout-title">说明 → 重要<\/div>/);
});

test("diffRender preserves lists, headings, merged colspan/rowspan cells inside table diffs and renders horizontalRule as divider", () => {
  const addedTable: JSONContent = {
    type: "table",
    attrs: { id: "tbl-lists" },
    content: [
      {
        type: "tableRow",
        attrs: { id: "r0" },
        content: [
          {
            type: "tableHeader",
            attrs: { id: "h1", colspan: 2, rowspan: 1 },
            content: [
              {
                type: "heading",
                attrs: { id: "h1-p", level: 2 },
                content: [{ type: "text", text: "标题 1标题 2" }],
              },
            ],
          },
          {
            type: "tableHeader",
            attrs: { id: "h2", colspan: 1, rowspan: 1 },
            content: [
              {
                type: "heading",
                attrs: { id: "h2-p", level: 2 },
                content: [{ type: "text", text: "标题 3" }],
              },
            ],
          },
        ],
      },
      {
        type: "tableRow",
        attrs: { id: "r1" },
        content: [
          {
            type: "tableCell",
            attrs: { id: "c1" },
            content: [
              {
                type: "heading",
                attrs: { id: "c1-h", level: 2 },
                content: [{ type: "text", text: "标题 2" }],
              },
              {
                type: "orderedList",
                attrs: { id: "c1-ol", start: 1 },
                content: [
                  {
                    type: "listItem",
                    attrs: { id: "ol-1" },
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "ol-p1" },
                        content: [{ type: "text", text: "有序列表 1" }],
                      },
                    ],
                  },
                  {
                    type: "listItem",
                    attrs: { id: "ol-2" },
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "ol-p2" },
                        content: [{ type: "text", text: "有序列表 2" }],
                      },
                    ],
                  },
                ],
              },
              {
                type: "bulletList",
                attrs: { id: "c1-ul" },
                content: [
                  {
                    type: "listItem",
                    attrs: { id: "ul-1" },
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "ul-p1" },
                        content: [{ type: "text", text: "无序列表" }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
          {
            type: "tableCell",
            attrs: { id: "c2" },
            content: [{ type: "paragraph", attrs: { id: "c2-p" } }],
          },
          {
            type: "tableCell",
            attrs: { id: "c3" },
            content: [{ type: "paragraph", attrs: { id: "c3-p" } }],
          },
        ],
      },
    ],
  };

  const addedDiff = buildKdocDocumentDiff([], [addedTable], {
    collapseUnchanged: false,
  });
  const addedHtml = renderBlockDiffHtml(addedDiff.blocks[0], "unified");
  assert.doesNotMatch(
    addedHtml,
    /kdoc-diff-unknown-block/,
    "nested lists in table cells must not degrade to unknown type chips",
  );
  assert.match(addedHtml, /<ol class="kdoc-list kdoc-list-ordered"[^>]*>/);
  assert.match(addedHtml, /有序列表 1/);
  assert.match(addedHtml, /有序列表 2/);
  assert.match(addedHtml, /<ul class="kdoc-list">/);
  assert.match(addedHtml, /无序列表/);
  assert.match(addedHtml, /<h2 class="kdoc-heading kdoc-h2"[^>]*>标题 2<\/h2>/);
  assert.match(
    addedHtml,
    /<th[^>]*colspan="2"[^>]*>[\s\S]*标题 1标题 2/,
    "merged header colspan=2 must be preserved on added table",
  );
  // Header row should contain gutter th + 2 th headers (no phantom 4th column)
  const firstRowMatch = addedHtml.match(
    /<tr class="kdoc-tr kdoc-diff-row[^>]*>([\s\S]*?)<\/tr>/,
  );
  assert.ok(firstRowMatch);
  assert.equal((firstRowMatch[1].match(/<t[hd]\b/g) ?? []).length, 3);

  // Modified table cell with structured list diff preserves nested list changes
  const modifiedRightTable: JSONContent = {
    type: "table",
    attrs: { id: "tbl-lists" },
    content: [
      addedTable.content![0],
      {
        type: "tableRow",
        attrs: { id: "r1" },
        content: [
          {
            type: "tableCell",
            attrs: { id: "c1" },
            content: [
              addedTable.content![1].content![0].content![0],
              {
                type: "orderedList",
                attrs: { id: "c1-ol", start: 1 },
                content: [
                  addedTable.content![1].content![0].content![1].content![0],
                  {
                    type: "listItem",
                    attrs: { id: "ol-3" },
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "ol-p3" },
                        content: [{ type: "text", text: "新增列表项 3" }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
          addedTable.content![1].content![1],
          addedTable.content![1].content![2],
        ],
      },
    ],
  };
  const modifiedDiff = buildKdocDocumentDiff(
    [addedTable],
    [modifiedRightTable],
    {
      collapseUnchanged: false,
    },
  );
  const modifiedHtml = renderBlockDiffHtml(modifiedDiff.blocks[0], "unified");
  assert.match(modifiedHtml, /<ol class="kdoc-list kdoc-list-ordered"/);
  assert.match(modifiedHtml, /新增列表项 3/);
  assert.match(modifiedHtml, /kdoc-diff-list-item-added/);
  assert.match(modifiedHtml, /kdoc-diff-list-item-removed/);

  // Tiptap horizontalRule renders as divider <hr> instead of unknown pill
  const hrDiff = buildKdocDocumentDiff(
    [],
    [{ type: "horizontalRule", attrs: { id: "hr-1" } }],
    { collapseUnchanged: false },
  );
  const hrHtml = renderBlockDiffHtml(hrDiff.blocks[0], "unified");
  assert.doesNotMatch(hrHtml, /kdoc-diff-unknown-block/);
  assert.match(hrHtml, /<hr class="kdoc-divider" \/>/);
  assert.match(hrHtml, /分隔线/);
});
