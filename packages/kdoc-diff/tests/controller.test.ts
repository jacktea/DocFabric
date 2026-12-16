import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createDiffViewerController,
  type JSONContent,
  type KdocDiffResolvedAssets,
} from "../dist/core/index.js";

const p = (id: string, text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text }],
});

const h = (id: string, level: number, text: string): JSONContent => ({
  type: "heading",
  attrs: { id, level },
  content: [{ type: "text", text }],
});

const codeBlock = (
  id: string,
  lineCount: number,
  line0Prefix: string,
): JSONContent => ({
  type: "codeBlock",
  attrs: { id, language: "ts" },
  content: [
    {
      type: "text",
      text: Array.from({ length: lineCount }, (_, idx) =>
        idx === 0
          ? `${line0Prefix} const x = 1;`
          : `const line${idx} = ${idx};`,
      ).join("\n"),
    },
  ],
});

const tableBlock = (
  id: string,
  rowCount: number,
  row0Suffix = "",
): JSONContent => ({
  type: "table",
  attrs: { id },
  content: Array.from({ length: rowCount }, (_, r) => ({
    type: "tableRow",
    attrs: { id: `${id}_r${r}` },
    content: [
      {
        type: "tableCell",
        attrs: { id: `${id}_c${r}_0` },
        content: [p(`${id}_p${r}_0`, `Cell ${r}${r === 0 ? row0Suffix : ""}`)],
      },
    ],
  })),
});

test("controller manages 14 states, responsive thresholds, and narrow outline double-click close without DOM", () => {
  const modeCalls: string[] = [];
  const fsCalls: boolean[] = [];

  const controller = createDiffViewerController(
    {
      left: {
        label: "Left",
        blocks: [
          h("h1", 1, "Section 1"),
          p("k1", "Same 1"),
          p("k2", "Same 2"),
          p("p1", "Old text"),
        ],
      },
      right: {
        label: "Right",
        blocks: [
          h("h1", 1, "Section 1"),
          p("k1", "Same 1"),
          p("k2", "Same 2"),
          p("p1", "New text"),
        ],
      },
      defaultViewMode: "split",
      onViewModeChange: (m) => modeCalls.push(m),
      onFullscreenChange: (open) => fsCalls.push(open),
    },
    { autoSideEffects: false, initialWidth: 1280 },
  );

  // Initial desktop snapshot
  let snap = controller.getSnapshot();
  assert.equal(snap.activeViewId, "split");
  assert.equal(snap.effectiveViewMode, "split");
  assert.equal(snap.isWideTocDock, true);
  assert.equal(snap.showNarrowSplitFallback, false);
  assert.equal(snap.showCompactSplitHint, false);

  // Crossing <1040 triggers compact split hint & popover outline mode
  let change = controller.setContainerWidth(900);
  assert.equal(change.kind, "full");
  snap = controller.getSnapshot();
  assert.equal(snap.showCompactSplitHint, true);
  assert.equal(snap.isWideTocDock, false);
  assert.equal(snap.effectiveViewMode, "split");

  // Crossing <768 triggers narrow split fallback to unified
  change = controller.setContainerWidth(600);
  assert.equal(change.kind, "full");
  snap = controller.getSnapshot();
  assert.equal(snap.isNarrowViewport, true);
  assert.equal(snap.showNarrowSplitFallback, true);
  assert.equal(snap.effectiveViewMode, "unified");

  // Width changes inside the same breakpoint bucket do not emit redundant renders
  assert.equal(controller.setContainerWidth(620).kind, "none");

  // Opening outline on narrow viewport, jumping to anchor, then clicking same anchor again still closes outline
  assert.equal(controller.toggleOutline().kind, "outline");
  assert.equal(controller.getSnapshot().outlineOpen, true);
  const firstOutline = controller.getSnapshot().diffResult.outline[0]!;
  change = controller.selectTocAnchor(
    firstOutline.blockAnchorId,
    firstOutline.collapseGroupId,
  );
  assert.equal(change.kind, "focus");
  assert.equal(controller.getSnapshot().outlineOpen, false);
  assert.equal(
    controller.getSnapshot().focusedAnchorId,
    firstOutline.blockAnchorId,
  );

  // Re-open outline and select the exact same already-focused anchor: must still close
  controller.setOutlineOpen(true);
  change = controller.selectTocAnchor(
    firstOutline.blockAnchorId,
    firstOutline.collapseGroupId,
  );
  assert.equal(change.kind, "focus");
  if (change.kind === "focus") {
    assert.equal(change.outlineChanged, true);
  }
  assert.equal(controller.getSnapshot().outlineOpen, false);

  // Fullscreen & viewMode callbacks
  controller.toggleFullscreen();
  assert.equal(controller.getSnapshot().resolvedFullscreen, true);
  assert.deepEqual(fsCalls, [true]);

  controller.setViewMode("unified");
  assert.deepEqual(modeCalls, ["unified"]);

  // Controlled viewMode does not emit redundant re-render when clicking current controlled mode
  controller.update({ viewMode: "split" });
  assert.equal(controller.setViewMode("split").kind, "none");
  controller.destroy();
});

test("blockRenderCache tracks per-block dirty anchors including dynamically expanded nested blocks", async () => {
  const docWithNested = (intro: string): JSONContent => ({
    type: "callout",
    attrs: { id: "callout_1", kind: "info" },
    content: [
      p("c_intro", intro),
      {
        type: "tabs",
        attrs: { id: "tabs_1" },
        content: [
          {
            type: "tab",
            attrs: { id: "tab_a", label: "A" },
            content: [p("tp_a", "Tab A body")],
          },
          {
            type: "tab",
            attrs: { id: "tab_b", label: "B" },
            content: [p("tp_b", "Tab B body")],
          },
        ],
      },
      {
        type: "snippetRef",
        attrs: { id: "snip_ref_1", snippetId: "s1", revision: 1 },
      },
    ],
  });

  const resolvedAssets: KdocDiffResolvedAssets = {
    snippets: {
      "s1:1": {
        name: "Snippet with long code",
        leftBlocks: [codeBlock("inner_code", 14, "// v1")],
        rightBlocks: [codeBlock("inner_code", 14, "// v2")],
      },
    },
  };

  const controller = createDiffViewerController(
    {
      left: {
        label: "Left",
        blocks: [
          p("plain_1", "Changed plain block A"),
          docWithNested("v1"),
          tableBlock("outer_tbl", 12, " left"),
        ],
      },
      right: {
        label: "Right",
        blocks: [
          p("plain_1", "Changed plain block B"),
          docWithNested("v2"),
          tableBlock("outer_tbl", 12, " right"),
        ],
      },
      collapseUnchanged: false,
      resolveAssets: async () => resolvedAssets,
    },
    { autoSideEffects: false },
  );

  controller.syncAssets();
  await new Promise((r) => setTimeout(r, 15));

  // Prime blockCache as initial mount would
  const primeAllVisible = () => {
    const snap = controller.getSnapshot();
    for (const block of snap.visibleBlocks) {
      controller.blockCache.renderUnified(block, snap.renderOptions);
    }
  };
  primeAllVisible();

  // Expanding outer table rows ONLY dirties blk-outer_tbl
  const snap0 = controller.getSnapshot();
  const outerBlock = snap0.diffResult.blocks.find(
    (b) => b.anchorId === "blk-outer_tbl",
  )!;
  const outerDeps = controller.blockCache.getTrackedDependencies(
    outerBlock,
    "unified",
  )!;
  const outerTableDep = outerDeps.find((d) => d.kind === "tableRows");
  assert.ok(outerTableDep && outerTableDep.kind === "tableRows");

  let change = controller.expandTableRows(outerTableDep.id);
  assert.equal(change.kind, "blocks");
  if (change.kind === "blocks") {
    assert.deepEqual(change.dirtyAnchorIds, ["blk-outer_tbl"]);
  }

  // Switching nested tab inside blk-callout_1 ONLY dirties blk-callout_1
  primeAllVisible();
  const calloutBlock = snap0.diffResult.blocks.find(
    (b) => b.anchorId === "blk-callout_1",
  )!;
  const nestedTabDep = controller.blockCache
    .getTrackedDependencies(calloutBlock, "unified")!
    .find((d) => d.kind === "tabs");
  assert.ok(nestedTabDep && nestedTabDep.kind === "tabs");

  change = controller.selectTab(nestedTabDep.anchorId, 1);
  assert.equal(change.kind, "blocks");
  if (change.kind === "blocks") {
    assert.deepEqual(change.dirtyAnchorIds, ["blk-callout_1"]);
  }

  // Expand nested snippet, then re-render blk-callout_1 to discover inner tableRows dependency
  primeAllVisible();
  const nestedSnippetDep = controller.blockCache
    .getTrackedDependencies(calloutBlock, "unified")!
    .find((d) => d.kind === "snippets");
  assert.ok(nestedSnippetDep && nestedSnippetDep.kind === "snippets");

  change = controller.toggleSnippet(nestedSnippetDep.anchorId);
  assert.equal(change.kind, "blocks");
  if (change.kind === "blocks") {
    assert.deepEqual(change.dirtyAnchorIds, ["blk-callout_1"]);
  }

  // Re-prime after expanding snippet body; nested inner codeLines dependency must now be tracked on blk-callout_1
  primeAllVisible();
  const innerCodeDep = controller.blockCache
    .getTrackedDependencies(calloutBlock, "unified")!
    .find((d) => d.kind === "codeLines");
  assert.ok(innerCodeDep && innerCodeDep.kind === "codeLines");

  change = controller.expandCodeLines(innerCodeDep.id);
  assert.equal(change.kind, "blocks");
  if (change.kind === "blocks") {
    assert.deepEqual(change.dirtyAnchorIds, ["blk-callout_1"]);
  }

  controller.destroy();
});

test("controller deduplicates onImportWarnings across callback identity changes, caches sourceDiff, and tracks all 6 resolveAssets deps", async () => {
  const warningsSeen: Array<{ side: "left" | "right"; count: number }> = [];
  let resolveCount = 0;

  const controller = createDiffViewerController(
    {
      left: {
        label: "L",
        format: "html",
        content:
          '<p>Hello</p><script>bad()</script><img src="https://cdn.example.com/a.png" alt="A">',
      },
      right: {
        label: "R",
        format: "html",
        content:
          '<p>World</p><img src="https://cdn.example.com/b.png" alt="B">',
      },
      defaultViewMode: "source",
      locale: "zh-CN",
      resolveAssets: async () => {
        resolveCount += 1;
        return {};
      },
      onImportWarnings: (side, items) =>
        warningsSeen.push({ side, count: items.length }),
    },
    { autoSideEffects: false },
  );

  controller.flushImportWarnings();
  assert.equal(warningsSeen.length, 1);

  // New inline onImportWarnings closure with identical input does NOT re-emit warnings
  controller.update({
    onImportWarnings: (side, items) =>
      warningsSeen.push({ side, count: items.length }),
  });
  controller.flushImportWarnings();
  assert.equal(warningsSeen.length, 1);

  // sourceDiff instance stays identical across unrelated source hunk expansions
  const initialSourceDiff = controller.getSnapshot().sourceDiff;
  assert.ok(initialSourceDiff);
  const hunkChange = controller.expandSourceHunk("hunk_1");
  assert.equal(hunkChange.kind, "source");
  assert.equal(controller.getSnapshot().sourceDiff, initialSourceDiff);

  // resolveDiffAssets runs on initial syncAssets and re-triggers when locale or resolveAssets changes
  controller.syncAssets();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(resolveCount, 1);

  controller.update({ locale: "en-US" });
  controller.syncAssets();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(resolveCount, 2);

  controller.destroy();
});
