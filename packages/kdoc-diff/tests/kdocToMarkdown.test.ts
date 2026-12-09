import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildKdocSourceDiff,
  kdocNodeToMarkdown,
  kdocToMarkdown,
  type JSONContent,
} from "../dist/core/index.js";

test("kdocToMarkdown serializes horizontalRule/divider and external image src deterministically", () => {
  const blocks: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: "h1", level: 1 },
      content: [{ type: "text", text: "Guide" }],
    },
    { type: "horizontalRule", attrs: { id: "hr1" } },
    {
      type: "image",
      attrs: {
        id: "img1",
        src: "https://cdn.example.com/pic.png",
        altText: "Diagram",
        width: 480,
      },
    },
  ];

  const md = kdocToMarkdown({ type: "doc", content: blocks });
  assert.match(md, /^# Guide/m);
  assert.match(md, /^---$/m);
  assert.match(
    md,
    /!\[Diagram\]\(https:\/\/cdn\.example\.com\/pic\.png\) <!-- width=480px -->/,
  );

  assert.equal(
    kdocNodeToMarkdown({
      type: "image",
      attrs: { assetId: "asset-9", altText: "Asset" },
    }),
    "![Asset](kdoc://asset/asset-9)",
  );
});

test("buildKdocSourceDiff computes line numbers, inline spans, and collapsed hunks", () => {
  const left: JSONContent[] = Array.from({ length: 12 }, (_, idx) => ({
    type: "paragraph",
    attrs: { id: `p${idx}` },
    content: [
      { type: "text", text: idx === 11 ? "Old ending" : `Line ${idx}` },
    ],
  }));
  const right: JSONContent[] = Array.from({ length: 12 }, (_, idx) => ({
    type: "paragraph",
    attrs: { id: `p${idx}` },
    content: [
      { type: "text", text: idx === 11 ? "New ending" : `Line ${idx}` },
    ],
  }));

  const diff = buildKdocSourceDiff(left, right);
  assert.equal(diff.stats.added, 1);
  assert.equal(diff.stats.removed, 1);
  assert.ok(diff.stats.collapsed > 0);
  assert.ok(diff.segments.some((s) => s.kind === "collapsed"));
});

test("kdocToMarkdown serializes columns/column and heading numbering attrs deterministically", () => {
  const blocks: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: "h1", level: 1, numbering: true, numberingStart: 4 },
      content: [{ type: "text", text: "Numbered Title" }],
    },
    {
      type: "columns",
      attrs: { id: "cols-1", gap: 20 },
      content: [
        {
          type: "column",
          attrs: { id: "col-1", width: 40 },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p-1" },
              content: [{ type: "text", text: "Left column" }],
            },
          ],
        },
        {
          type: "column",
          attrs: { id: "col-2", width: 60 },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p-2" },
              content: [{ type: "text", text: "Right column" }],
            },
          ],
        },
      ],
    },
  ];

  const md = kdocToMarkdown({ type: "doc", content: blocks });
  assert.equal(
    md,
    [
      "# Numbered Title <!-- numbering=true,start=4 -->",
      "",
      ":::columns{gap=20}",
      ":::column{width=40}",
      "Left column",
      ":::",
      "",
      ":::column{width=60}",
      "Right column",
      ":::",
      ":::",
    ].join("\n"),
  );
});
