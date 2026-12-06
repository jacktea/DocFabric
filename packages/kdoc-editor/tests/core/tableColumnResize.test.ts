import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { editorExtensions } from "../../src/core/index.ts";
import {
  buildHandleDecorations,
  computeColumnResizeFrame,
} from "../../src/core/tableColumnResize.ts";
import {
  computeInitialTableColumnWidths,
  computeInsertedColumnWidths,
} from "../../src/core/tableCommands.ts";

// A Word-imported table: KDoc colwidth totals 551px while the width:100%
// table renders at ~819px, so the browser stretches every column by ~1.49x.
const STORED = [53, 140, 60, 62, 87, 149];
const RENDERED = [78.77, 208.09, 89.18, 92.15, 129.31, 221.49];

const sum = (values: number[]): number =>
  values.reduce((total, value) => total + value, 0);
const boundary = (widths: number[], column: number): number =>
  sum(widths.slice(0, column + 1));

test("a dragged boundary tracks the pointer on a browser-stretched table", () => {
  const renderedTotal = Math.round(sum(RENDERED));
  const storedTotal = sum(STORED);
  for (const dx of [-90, -40, 40, 120]) {
    const frame = computeColumnResizeFrame(RENDERED, STORED, 1, dx);
    assert.equal(sum(frame.stored), storedTotal, `stored total stays ${dx}`);
    assert.equal(
      sum(frame.rendered),
      renderedTotal,
      `rendered total stays ${dx}`,
    );
    const moved = boundary(frame.rendered, 1) - boundary(RENDERED, 1);
    assert.ok(
      Math.abs(moved - dx) <= 1.5,
      `boundary must follow the pointer: dx=${dx} moved=${moved}`,
    );
    // The columns left of the dragged boundary must not move.
    assert.ok(
      Math.abs(frame.rendered[0] - Math.round(RENDERED[0])) <= 1,
      `left column stays put for dx=${dx}`,
    );
    assert.ok(
      frame.stored.every((width) => Number.isInteger(width) && width >= 1),
    );
  }
});

test("a zero-distance press keeps the stored widths untouched", () => {
  const frame = computeColumnResizeFrame(RENDERED, STORED, 1, 0);
  assert.deepEqual(frame.stored, STORED);
});

test("dragging the last column grows the columns on its left", () => {
  const frame = computeColumnResizeFrame(RENDERED, STORED, 5, -60);
  assert.equal(sum(frame.stored), sum(STORED));
  assert.ok(
    Math.abs(frame.rendered[5] - (RENDERED[5] - 60)) <= 1.5,
    "last column shrinks by the pointer delta",
  );
  assert.ok(frame.rendered[0] > RENDERED[0], "left columns absorb the change");
});

test("growing a column never squeezes its right neighbours below 70px", () => {
  const frame = computeColumnResizeFrame(RENDERED, STORED, 1, 400);
  assert.equal(sum(frame.stored), sum(STORED));
  for (let column = 2; column < RENDERED.length; column += 1) {
    assert.ok(
      frame.rendered[column] >= 70,
      `column ${column} keeps the 70px drag floor, got ${frame.rendered[column]}`,
    );
  }
});

test("tables without stored colwidth use the rendered scale", () => {
  const rendered = [410.4, 409.6];
  const stored = rendered.map((width) => Math.round(width));
  const frame = computeColumnResizeFrame(rendered, stored, 0, 120);
  assert.deepEqual(frame.stored, frame.rendered);
  assert.deepEqual(frame.stored, [530, 290]);
});

test("wide tables never emit colwidth above the contract maximum", () => {
  const rendered = [410.4, 409.6];
  const stored = [2000, 2000];
  const frame = computeColumnResizeFrame(rendered, stored, 0, -300);
  for (const width of frame.stored) {
    assert.ok(
      width >= 1 && width <= 2000,
      `colwidth ${width} stays in 1..2000`,
    );
  }
});

test("dragging the last column left on an overflowing table shrinks total width toward container fit", () => {
  // Table overflowed to 959px in a 719px inner container (e.g. from wide mode
  // or legacy unscaled insert). Dragging the right edge left reduces total
  // width directly first, then transfers any remaining delta to left columns.
  const overflowed = [480, 239, 240];
  const previewFrame = computeColumnResizeFrame(
    overflowed,
    overflowed,
    2,
    -100,
    {
      maxFitInner: 719,
    },
  );
  assert.deepEqual(previewFrame.rendered, [480, 239, 140]);
  assert.equal(sum(previewFrame.rendered), 859);

  // On commit with normalizeOverflow, stored widths settle cleanly to maxFitInner.
  const commitFrame = computeColumnResizeFrame(
    overflowed,
    overflowed,
    2,
    -100,
    {
      maxFitInner: 719,
      normalizeOverflow: true,
    },
  );
  assert.equal(sum(commitFrame.stored), 719);
  assert.ok(commitFrame.stored.every((w) => w >= 70));

  // Dragging any inner column on an overflowing 3-col table also heals back to maxFitInner on commit.
  const innerCommit = computeColumnResizeFrame(overflowed, overflowed, 0, -40, {
    maxFitInner: 719,
    normalizeOverflow: true,
  });
  assert.equal(sum(innerCommit.stored), 719);
  assert.ok(innerCommit.stored.every((w) => w >= 70));
});

test("overflowing table with too many columns to fit 70px floor stays scrollable instead of crushing columns", () => {
  const manyCols = new Array(12).fill(80); // 960px total, 12 * 70 = 840 > 719
  const commitFrame = computeColumnResizeFrame(manyCols, manyCols, 0, 20, {
    maxFitInner: 719,
    normalizeOverflow: true,
  });
  assert.equal(sum(commitFrame.stored), 960);
});

test("computeInsertedColumnWidths keeps total width invariant and guarantees visible new column", () => {
  const next = computeInsertedColumnWidths([480, 239], 2);
  assert.equal(next.length, 3);
  assert.equal(sum(next), 719);
  assert.ok(next.every((w) => w >= 70));

  // Preserves narrow 70px neighbor by shrinking wider column headroom first.
  const withFloor = computeInsertedColumnWidths([649, 70], 1);
  assert.equal(sum(withFloor), 719);
  assert.equal(withFloor[2], 70);
  assert.ok(withFloor[1] >= 70);

  // Word-imported narrow widths keep their stored scale without inflating <70px columns.
  const word = computeInsertedColumnWidths(STORED, 2);
  assert.equal(word.length, STORED.length + 1);
  assert.equal(sum(word), sum(STORED));
  assert.ok(word[2] >= 70);
  assert.equal(word[0], 53);

  // If existing total already overflowed container, inserting heals to maxTotalWidth.
  const healed = computeInsertedColumnWidths([480, 239, 240], 1, 70, 719);
  assert.equal(healed.length, 4);
  assert.equal(sum(healed), 719);
  assert.ok(healed.every((w) => w >= 70));

  // Narrow table grows by default 100px without squeezing existing columns while room remains.
  const grown = computeInsertedColumnWidths([100, 100], 2, 70, 820);
  assert.deepEqual(grown, [100, 100, 100]);

  // Near-full table grows up to maxTotalWidth and shrinks existing columns only for the remainder.
  const cappedGrow = computeInsertedColumnWidths([390, 390], 2, 70, 820);
  assert.equal(cappedGrow.length, 3);
  assert.equal(sum(cappedGrow), 820);
  assert.equal(cappedGrow[2], 100);
  assert.ok(cappedGrow.every((w) => w >= 70));

  // Too many columns to fit 70px floor grows by 70px instead of crushing columns below 70px.
  const twelveCols = new Array(12).fill(70); // 840px > 820px
  const scrollableGrow = computeInsertedColumnWidths(twelveCols, 12, 70, 820);
  assert.equal(scrollableGrow.length, 13);
  assert.equal(sum(scrollableGrow), 910);
  assert.ok(scrollableGrow.every((w) => w >= 70));
});

test("computeInitialTableColumnWidths defaults to 100px per column and caps at container width when feasible", () => {
  assert.deepEqual(computeInitialTableColumnWidths(2, 820), [100, 100]);
  assert.deepEqual(
    computeInitialTableColumnWidths(4, 820),
    [100, 100, 100, 100],
  );

  const nineCols = computeInitialTableColumnWidths(9, 820);
  assert.equal(nineCols.length, 9);
  assert.equal(sum(nineCols), 820);
  assert.ok(nineCols.every((w) => w >= 70));

  const thirteenCols = computeInitialTableColumnWidths(13, 820);
  assert.equal(thirteenCols.length, 13);
  assert.ok(thirteenCols.every((w) => w === 70));
});

test("dragging the outer right edge of a narrow table resizes table width directly without shifting inner dividers", () => {
  const grown = computeColumnResizeFrame([100, 100], [100, 100], 1, 120, {
    maxFitInner: 820,
  });
  assert.deepEqual(grown.rendered, [100, 220]);
  assert.deepEqual(grown.stored, [100, 220]);

  const capped = computeColumnResizeFrame([100, 100], [100, 100], 1, 900, {
    maxFitInner: 820,
  });
  assert.deepEqual(capped.rendered, [100, 720]);
  assert.deepEqual(capped.stored, [100, 720]);

  const shrunk = computeColumnResizeFrame([100, 220], [100, 220], 1, -50, {
    maxFitInner: 820,
  });
  assert.deepEqual(shrunk.rendered, [100, 170]);
  assert.deepEqual(shrunk.stored, [100, 170]);

  const floored = computeColumnResizeFrame([100, 100], [100, 100], 1, -80, {
    maxFitInner: 820,
  });
  assert.deepEqual(floored.rendered, [100, 70]);
  assert.deepEqual(floored.stored, [100, 70]);
});

test("buildHandleDecorations descends into container blocks so nested tables receive column-resize handles", () => {
  const win = new Window();
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: win.document,
  });
  try {
    const schema = getSchema(editorExtensions);
    const tableJson = {
      type: "table",
      attrs: { id: "nested_tbl_1" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "row_1" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "cell_1_1", colwidth: [120] },
              content: [{ type: "paragraph", attrs: { id: "p_1_1" } }],
            },
            {
              type: "tableCell",
              attrs: { id: "cell_1_2", colwidth: [140] },
              content: [{ type: "paragraph", attrs: { id: "p_1_2" } }],
            },
          ],
        },
      ],
    };
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "details",
          attrs: { id: "details_1", summary: "详情" },
          content: [
            {
              type: "callout",
              attrs: { id: "callout_1", tone: "info" },
              content: [tableJson],
            },
          ],
        },
      ],
    });
    const state = EditorState.create({ schema, doc });
    const decos = buildHandleDecorations(state);
    assert.equal(
      decos.find().length,
      2,
      "2-column nested table inside details->callout must receive 2 column-resize-handle decorations",
    );
  } finally {
    if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc);
    else delete (globalThis as Record<string, unknown>).document;
    win.close();
  }
});
