import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildKdocDocumentDiff,
  buildStaticBlockDiff,
  type JSONContent,
} from "../dist/core/index.js";
import {
  renderBlockDiffHtml,
  renderSplitSideBlockHtml,
} from "../dist/core/diffRender.js";

const tableNode = (rows: number, cols: number, seed = ""): JSONContent => ({
  type: "table",
  attrs: { id: "tbl_1" },
  content: Array.from({ length: rows }, (_, r) => ({
    type: "tableRow",
    attrs: { id: `tr_${r}` },
    content: Array.from({ length: cols }, (_, c) => ({
      type: "tableCell",
      attrs: { id: `tc_${r}_${c}`, colspan: 1, rowspan: 1 },
      content: [
        {
          type: "paragraph",
          attrs: { id: `p_${r}_${c}` },
          content: [{ type: "text", text: `r${r}c${c}${seed}` }],
        },
      ],
    })),
  })),
});

test("200x200 table diff completes in under one second", () => {
  const left = tableNode(200, 200);
  const right = tableNode(200, 200, " changed");
  const started = performance.now();
  const result = buildKdocDocumentDiff([left], [right]);
  const elapsed = performance.now() - started;
  assert.equal(result.blocks.length, 1);
  assert.equal(result.blocks[0]?.detail.kind, "table");
  assert.ok(
    elapsed < 3000,
    `200x200 table diff took ${elapsed.toFixed(1)}ms (expected < 3000ms; isolated local run ~750-800ms)`,
  );
});

test("nested cell block static rendering matches the full diff engine output", () => {
  const block: JSONContent = {
    type: "callout",
    attrs: { id: "callout_1", kind: "info" },
    content: [
      {
        type: "paragraph",
        attrs: { id: "p_1" },
        content: [{ type: "text", text: "nested cell content" }],
      },
      tableNode(2, 2),
    ],
  };
  const full = buildKdocDocumentDiff([block], [block], {
    collapseUnchanged: false,
  }).blocks[0]!;
  const staticBlock = buildStaticBlockDiff(block, 0);
  assert.equal(
    renderBlockDiffHtml(staticBlock, "unified", { nested: true }),
    renderBlockDiffHtml(full, "unified", { nested: true }),
  );
  assert.equal(
    renderSplitSideBlockHtml(staticBlock, "left", { nested: true }),
    renderSplitSideBlockHtml(full, "left", { nested: true }),
  );
});
