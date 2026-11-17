import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import {
  activeTocIdByScroll,
  editorExtensions,
  extractDocumentToc,
  extractDocumentTocFromJson,
  tocItemsEqual,
} from "../../src/core/index.ts";

const schema = getSchema(editorExtensions);

test("extractDocumentToc extracts headings in order with relative depth and skips empty headings", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "h-2", level: 2 },
        content: [{ type: "text", text: "Overview" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [{ type: "text", text: "Body copy" }],
      },
      {
        type: "heading",
        attrs: { id: "h-empty", level: 3 },
        content: [{ type: "text", text: "   " }],
      },
      {
        type: "heading",
        attrs: { id: "h-3", level: 3 },
        content: [
          { type: "text", text: "Step " },
          { type: "hardBreak" },
          { type: "text", text: "by ", marks: [{ type: "bold" }] },
          { type: "mention", attrs: { userId: "alice" } },
        ],
      },
      {
        type: "callout",
        attrs: { id: "c-1", kind: "info" },
        content: [
          {
            type: "heading",
            attrs: { id: "h-4", level: 4 },
            content: [{ type: "text", text: "Nested Note" }],
          },
        ],
      },
      {
        type: "codeBlock",
        attrs: { id: "code-1", language: "markdown" },
        content: [{ type: "text", text: "# Not a heading" }],
      },
    ],
  });

  const items = extractDocumentToc(doc);
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map(({ id, blockId, level, text, depth }) => ({
      id,
      blockId,
      level,
      text,
      depth,
    })),
    [
      { id: "h-2", blockId: "h-2", level: 2, text: "Overview", depth: 0 },
      {
        id: "h-3",
        blockId: "h-3",
        level: 3,
        text: "Step by @alice",
        depth: 1,
      },
      { id: "h-4", blockId: "h-4", level: 4, text: "Nested Note", depth: 2 },
    ],
  );
  assert.ok(items.every((item) => typeof item.pos === "number"));
});

test("extractDocumentToc handles H1-H6, missing IDs and duplicate IDs safely", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "dup", level: 1 },
        content: [{ type: "text", text: "First" }],
      },
      {
        type: "heading",
        attrs: { id: "dup", level: 6 },
        content: [{ type: "text", text: "Deep" }],
      },
      {
        type: "heading",
        attrs: { level: 3 },
        content: [{ type: "text", text: "No ID" }],
      },
    ],
  });

  const items = extractDocumentToc(doc);
  assert.equal(items.length, 3);
  assert.equal(items[0].id, "dup");
  assert.equal(items[0].depth, 0);
  assert.equal(items[1].id, "dup#1");
  assert.equal(items[1].level, 6);
  assert.equal(items[1].depth, 5);
  assert.equal(items[2].blockId, null);
  assert.match(items[2].id, /^heading-\d+$/);
  assert.equal(items[2].depth, 2);
});

test("extractDocumentTocFromJson mirrors live ProseMirror extraction without positions", () => {
  const json = {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: "a", level: 2 },
        content: [{ type: "text", text: "Alpha" }],
      },
      {
        type: "details",
        attrs: { id: "d-1", summary: "More" },
        content: [
          {
            type: "heading",
            attrs: { id: "b", level: 3 },
            content: [{ type: "text", text: "Beta" }],
          },
        ],
      },
    ],
  };

  const items = extractDocumentTocFromJson(json);
  assert.deepEqual(items, [
    {
      id: "a",
      blockId: "a",
      pos: null,
      level: 2,
      text: "Alpha",
      depth: 0,
    },
    {
      id: "b",
      blockId: "b",
      pos: null,
      level: 3,
      text: "Beta",
      depth: 1,
    },
  ]);
  assert.equal(tocItemsEqual(items, extractDocumentTocFromJson(json)), true);
  assert.equal(tocItemsEqual(items, items.slice(0, 1)), false);
});

test("activeTocIdByScroll tracks the last heading above the viewport threshold", () => {
  assert.equal(activeTocIdByScroll([], 100), null);

  const entries = [
    { id: "h1", top: 120 },
    { id: "h2", top: 340 },
    { id: "h3", top: 680 },
  ];
  assert.equal(activeTocIdByScroll(entries, 0, 84), "h1");
  assert.equal(activeTocIdByScroll(entries, 100, 84), "h1");
  assert.equal(activeTocIdByScroll(entries, 260, 84), "h2");
  assert.equal(activeTocIdByScroll(entries, 600, 84), "h3");
});
