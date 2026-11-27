import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getSchema } from "@tiptap/core";
import {
  TOC_OUTER_GUTTER_MIN_WIDTH,
  activeTocIdByScroll,
  computeTocFloatingLayout,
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

test("computeTocFloatingLayout detects outer right gutter >= 244px vs overlay mode < 244px", () => {
  assert.equal(TOC_OUTER_GUTTER_MIN_WIDTH, 244);

  // Zero-sized stage returns null
  assert.equal(
    computeTocFloatingLayout({
      stageRect: { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 },
      clientWidth: 0,
      isCanvas: true,
      pageRect: { right: 924, width: 924 },
      viewportWidth: 1440,
      viewportHeight: 900,
    }),
    null,
  );

  // Wide canvas with >= 244px right gutter -> non-overlay (data-toc-overlay="false")
  const docked = computeTocFloatingLayout({
    stageRect: {
      top: 100,
      left: 200,
      right: 1640,
      bottom: 860,
      width: 1440,
      height: 760,
    },
    clientWidth: 1440,
    isCanvas: true,
    pageRect: { right: 1380, width: 924 },
    viewportWidth: 1640,
    viewportHeight: 900,
  });
  assert.ok(docked);
  assert.equal(docked.rightGutter, 260);
  assert.equal(docked.overlay, false);

  // Exact boundary: 244px -> non-overlay
  const boundary = computeTocFloatingLayout({
    stageRect: {
      top: 100,
      left: 200,
      right: 1444,
      bottom: 860,
      width: 1244,
      height: 760,
    },
    clientWidth: 1244,
    isCanvas: true,
    pageRect: { right: 1200, width: 924 },
    viewportWidth: 1444,
    viewportHeight: 900,
  });
  assert.ok(boundary);
  assert.equal(boundary.rightGutter, 244);
  assert.equal(boundary.overlay, false);

  // Narrower gutter (243px or 1440px viewport with left tree open) -> overlay mode (data-toc-overlay="true")
  const narrow = computeTocFloatingLayout({
    stageRect: {
      top: 100,
      left: 312,
      right: 1440,
      bottom: 860,
      width: 1128,
      height: 760,
    },
    clientWidth: 1128,
    isCanvas: true,
    pageRect: { right: 1338, width: 924 },
    viewportWidth: 1440,
    viewportHeight: 900,
  });
  assert.ok(narrow);
  assert.equal(narrow.rightGutter, 102);
  assert.equal(narrow.overlay, true);

  // Missing pageRect falls back safely to overlay mode (rightGutter = 0)
  const noPage = computeTocFloatingLayout({
    stageRect: {
      top: 80,
      left: 0,
      right: 1000,
      bottom: 800,
      width: 1000,
      height: 720,
    },
    clientWidth: 1000,
    isCanvas: false,
    pageRect: null,
    viewportWidth: 1200,
    viewportHeight: 800,
  });
  assert.ok(noPage);
  assert.equal(noPage.rightGutter, 0);
  assert.equal(noPage.overlay, true);
});

test("DocumentToc wires data-toc-overlay, outside-click & navigation auto-collapse in overlay mode, Esc focus restore, and overlay CSS", () => {
  const tocSrc = readFileSync(
    new URL("../../src/react/chrome/DocumentToc.tsx", import.meta.url),
    "utf8",
  );
  assert.match(tocSrc, /computeTocFloatingLayout/);
  assert.match(tocSrc, /resolvePageElement/);
  assert.match(
    tocSrc,
    /data-toc-overlay=\{layout\.overlay \? "true" : "false"\}/,
  );
  assert.match(tocSrc, /if \(collapsed \|\| !layout\?\.overlay\) return;/);
  assert.match(tocSrc, /addEventListener\("pointerdown"/);
  assert.match(
    tocSrc,
    /if \(layout\?\.overlay\) \{\s*updateCollapsed\(true\);\s*\}/,
  );
  assert.match(
    tocSrc,
    /if \(e\.key === "Escape"\)[\s\S]*?updateCollapsed\(true\)[\s\S]*?toggleRef\.current\?\.focus\(\)/,
  );

  const cssSrc = readFileSync(
    new URL("../../src/core/styles.css", import.meta.url),
    "utf8",
  );
  assert.match(cssSrc, /\.editor-toc\[data-toc-overlay="true"\]/);
});
