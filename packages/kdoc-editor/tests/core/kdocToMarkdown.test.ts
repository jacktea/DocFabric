import { test } from "node:test";
import assert from "node:assert/strict";
import type { JSONContent } from "@tiptap/core";
import {
  buildKdocSourceDiff,
  kdocNodeToMarkdown,
  kdocToMarkdown,
} from "../../src/core/kdocToMarkdown.ts";

test("kdocToMarkdown deterministically serializes all 19 KDoc block types and inline marks", () => {
  const blocks: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: "b1", level: 1, align: "center" },
      content: [{ type: "text", text: "产品架构文档" }],
    },
    {
      type: "paragraph",
      attrs: { id: "b2", indent: 1 },
      content: [
        { type: "text", text: "支持", marks: [{ type: "bold" }] },
        { type: "text", text: "加粗", marks: [{ type: "bold" }] },
        { type: "text", text: "、" },
        {
          type: "text",
          text: "斜体与删除线",
          marks: [{ type: "strike" }, { type: "italic" }],
        },
        { type: "text", text: "、" },
        { type: "text", text: "下划线", marks: [{ type: "underline" }] },
        { type: "text", text: "、" },
        { type: "text", text: "`code`", marks: [{ type: "code" }] },
        { type: "text", text: "、" },
        {
          type: "text",
          text: "高亮",
          marks: [
            { type: "highlight", attrs: { color: "#fef08a", opacity: 80 } },
          ],
        },
        { type: "text", text: "、" },
        {
          type: "text",
          text: "色号",
          marks: [
            { type: "textStyle", attrs: { color: "#b91c1c", fontSize: 18 } },
          ],
        },
        { type: "text", text: "、" },
        {
          type: "text",
          text: "外链",
          marks: [{ type: "link", attrs: { href: "https://example.com" } }],
        },
        { type: "text", text: "、" },
        {
          type: "text",
          text: "内链",
          marks: [
            {
              type: "documentLink",
              attrs: {
                occurrenceId: "occ-1",
                documentId: "doc-2",
                blockId: "h2",
              },
            },
          ],
        },
        { type: "hardBreak" },
        { type: "mention", attrs: { userId: "alice" } },
      ],
    },
    {
      type: "blockquote",
      attrs: { id: "b3" },
      content: [
        {
          type: "paragraph",
          attrs: { id: "b3-p" },
          content: [{ type: "text", text: "引用正文" }],
        },
      ],
    },
    {
      type: "codeBlock",
      attrs: { id: "b4", language: "markdown" },
      content: [{ type: "text", text: "```ts\nconst x = 1;\n```" }],
    },
    { type: "divider", attrs: { id: "b5" } },
    {
      type: "bulletList",
      attrs: { id: "b6" },
      content: [
        {
          type: "listItem",
          attrs: { id: "b6-1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "b6-1p" },
              content: [{ type: "text", text: "无序项" }],
            },
          ],
        },
      ],
    },
    {
      type: "orderedList",
      attrs: { id: "b7", start: 4 },
      content: [
        {
          type: "listItem",
          attrs: { id: "b7-1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "b7-1p" },
              content: [{ type: "text", text: "有序项" }],
            },
          ],
        },
      ],
    },
    {
      type: "taskList",
      attrs: { id: "b8" },
      content: [
        {
          type: "taskItem",
          attrs: { id: "b8-1", checked: true },
          content: [
            {
              type: "paragraph",
              attrs: { id: "b8-1p" },
              content: [{ type: "text", text: "已完成任务" }],
            },
          ],
        },
        {
          type: "taskItem",
          attrs: { id: "b8-2", checked: false },
          content: [
            {
              type: "paragraph",
              attrs: { id: "b8-2p" },
              content: [{ type: "text", text: "待办任务" }],
            },
          ],
        },
      ],
    },
    {
      type: "image",
      attrs: {
        id: "b9",
        assetId: "img-1",
        altText: "",
        width: 640,
        align: "center",
      },
    },
    {
      type: "attachment",
      attrs: { id: "b10", assetId: "att-1" },
    },
    {
      type: "table",
      attrs: { id: "b11", borderStyle: "solid" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "r1" },
          content: [
            {
              type: "tableHeader",
              attrs: { id: "c1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "c1p" },
                  content: [{ type: "text", text: "名称" }],
                },
              ],
            },
            {
              type: "tableHeader",
              attrs: { id: "c2" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "c2p" },
                  content: [{ type: "text", text: "值 | 备注" }],
                },
              ],
            },
          ],
        },
        {
          type: "tableRow",
          attrs: { id: "r2" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "c3", backgroundColor: "#fef3c7" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "c3p" },
                  content: [{ type: "text", text: "token" }],
                },
              ],
            },
            {
              type: "tableCell",
              attrs: { id: "c4" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "c4p" },
                  content: [{ type: "text", text: "abc" }],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "callout",
      attrs: { id: "b12", kind: "warning" },
      content: [
        {
          type: "paragraph",
          attrs: { id: "b12p" },
          content: [{ type: "text", text: "注意限流" }],
        },
      ],
    },
    {
      type: "steps",
      attrs: { id: "b13" },
      content: [
        {
          type: "step",
          attrs: { id: "b13s1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "b13p1" },
              content: [{ type: "text", text: "申请密钥" }],
            },
          ],
        },
      ],
    },
    {
      type: "tabs",
      attrs: { id: "b14" },
      content: [
        {
          type: "tab",
          attrs: { id: "b14t1", label: "curl" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "b14p1" },
              content: [{ type: "text", text: "curl https://api.example.com" }],
            },
          ],
        },
      ],
    },
    {
      type: "details",
      attrs: { id: "b15", summary: "高级说明" },
      content: [
        {
          type: "paragraph",
          attrs: { id: "b15p" },
          content: [{ type: "text", text: "内部实现" }],
        },
      ],
    },
    {
      type: "snippetRef",
      attrs: { id: "b16", snippetId: "snip-1", revision: 3 },
    },
    {
      type: "documentRef",
      attrs: { id: "b17", documentId: "doc-9", blockId: "sec-2" },
    },
    {
      type: "apiRef",
      attrs: { id: "b18", apiDefinitionId: "api-1", operationId: "createDoc" },
    },
    {
      type: "embed",
      attrs: { id: "b19", provider: "youtube", resourceId: "dQw4w9WgXcQ" },
    },
  ];

  const md = kdocToMarkdown({
    type: "document",
    content: blocks,
  });

  assert.ok(md.includes("# 产品架构文档 <!-- align=center -->"));
  assert.ok(md.includes("**支持加粗**")); // 相邻同 Mark 合并
  assert.ok(md.includes("~~*斜体与删除线*~~"));
  assert.ok(md.includes("~~*斜体与删除线*~~、下划线、"));
  assert.ok(!md.includes("<u>下划线</u>"));
  assert.ok(md.includes("`` `code` ``"));
  assert.ok(md.includes("==高亮=={color=#fef08a,opacity=80}"));
  assert.ok(md.includes("[色号]{color=#b91c1c,fontSize=18px}"));
  assert.ok(md.includes("[外链](https://example.com)"));
  assert.ok(md.includes("[内链](kdoc://doc/doc-2#h2)"));
  assert.ok(md.includes("@alice"));
  assert.ok(md.includes("> 引用正文"));
  assert.ok(md.includes("````markdown\n```ts\nconst x = 1;\n```\n````"));
  assert.ok(md.includes("---"));
  assert.ok(md.includes("- 无序项"));
  assert.ok(md.includes("4. 有序项"));
  assert.ok(md.includes("- [x] 已完成任务"));
  assert.ok(md.includes("- [ ] 待办任务"));
  assert.ok(
    md.includes(
      "![](kdoc://asset/img-1) <!-- alt=empty width=640px align=center -->",
    ),
  );
  assert.ok(md.includes("[附件](kdoc://attachment/att-1)"));
  assert.ok(md.includes("| 名称 | 值 \\| 备注 |"));
  assert.ok(md.includes("> [!WARNING]\n> 注意限流"));
  assert.ok(md.includes("1. 申请密钥"));
  assert.ok(md.includes("#### curl\n\ncurl https://api.example.com"));
  assert.ok(md.includes("> **高级说明**\n>\n> 内部实现"));
  assert.ok(md.includes("::snippet[snip-1]{revision=3}"));
  assert.ok(md.includes("::document[doc-9#sec-2]"));
  assert.ok(md.includes("::api[api-1#createDoc]"));
  assert.ok(
    md.includes("::embed[youtube](dQw4w9WgXcQ) <!-- label=YouTube -->"),
  );
});

test("kdocNodeToMarkdown is deterministic regardless of inline marks array ordering", () => {
  const left: JSONContent = {
    type: "paragraph",
    content: [
      {
        type: "text",
        text: "API",
        marks: [
          { type: "link", attrs: { href: "https://example.com" } },
          { type: "italic" },
          { type: "bold" },
        ],
      },
    ],
  };
  const right: JSONContent = {
    type: "paragraph",
    content: [
      {
        type: "text",
        text: "API",
        marks: [
          { type: "bold" },
          { type: "italic" },
          { type: "link", attrs: { href: "https://example.com" } },
        ],
      },
    ],
  };
  assert.equal(kdocNodeToMarkdown(left), kdocNodeToMarkdown(right));
  assert.equal(kdocNodeToMarkdown(left), "[***API***](https://example.com)");
});

test("buildKdocSourceDiff produces dual line numbers, word highlights, and Git context folding", () => {
  const unchangedBlocks: JSONContent[] = Array.from(
    { length: 12 },
    (_, idx) => ({
      type: "paragraph",
      attrs: { id: `u-${idx}` },
      content: [{ type: "text", text: `第 ${idx + 1} 段保持不变内容` }],
    }),
  );

  const left: JSONContent[] = [
    ...unchangedBlocks,
    {
      type: "paragraph",
      attrs: { id: "target" },
      content: [{ type: "text", text: "默认超时时间为 3000 毫秒。" }],
    },
  ];
  const right: JSONContent[] = [
    ...unchangedBlocks,
    {
      type: "paragraph",
      attrs: { id: "target" },
      content: [{ type: "text", text: "默认超时时间为 5000 毫秒。" }],
    },
  ];

  const sourceDiff = buildKdocSourceDiff(left, right, { contextLines: 3 });
  assert.equal(sourceDiff.truncated, false);
  assert.equal(sourceDiff.stats.removed, 1);
  assert.equal(sourceDiff.stats.added, 1);
  assert.ok(sourceDiff.stats.collapsed > 0);
  assert.ok(
    sourceDiff.segments.some(
      (s) => s.kind === "collapsed" && s.header.startsWith("@@ "),
    ),
  );

  const rem = sourceDiff.lines.find((l) => l.kind === "removed");
  const add = sourceDiff.lines.find((l) => l.kind === "added");
  assert.ok(rem?.oldLineNumber && rem.newLineNumber === null);
  assert.ok(add?.newLineNumber && add.oldLineNumber === null);
  assert.ok(
    rem?.inlineSpans?.some((s) => s.kind === "removed" && s.text === "3000"),
  );
  assert.ok(
    add?.inlineSpans?.some((s) => s.kind === "added" && s.text === "5000"),
  );

  const unfolded = buildKdocSourceDiff(left, right, {
    collapseUnchanged: false,
  });
  assert.equal(unfolded.stats.collapsed, 0);
  assert.ok(unfolded.segments.every((s) => s.kind === "line"));
});

test("kdocNodeToMarkdown keeps reader-aligned callout syntax across locales", () => {
  const callout: JSONContent = {
    type: "callout",
    attrs: { id: "c-en", kind: "warning" },
    content: [
      {
        type: "paragraph",
        attrs: { id: "c-en-p" },
        content: [{ type: "text", text: "Check rate limits" }],
      },
    ],
  };

  const expected = "> [!WARNING]\n> Check rate limits";
  assert.equal(kdocNodeToMarkdown(callout, { locale: "en-US" }), expected);
  assert.equal(kdocNodeToMarkdown(callout, { locale: "de-DE" }), expected);
  assert.equal(kdocNodeToMarkdown(callout), expected);
});

test("kdocNodeToMarkdown localizes the details fallback summary", () => {
  const details: JSONContent = {
    type: "details",
    attrs: { id: "d-1" },
    content: [
      {
        type: "paragraph",
        attrs: { id: "d-1-p" },
        content: [{ type: "text", text: "Body" }],
      },
    ],
  };

  assert.equal(
    kdocNodeToMarkdown(details, { locale: "en-US" }),
    "> **Details**\n>\n> Body",
  );
  assert.equal(
    kdocNodeToMarkdown(details, { locale: "zh-CN" }),
    "> **详情**\n>\n> Body",
  );
  assert.equal(kdocNodeToMarkdown(details), "> **详情**\n>\n> Body");
});
