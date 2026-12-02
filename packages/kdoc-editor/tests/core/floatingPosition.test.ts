import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  computeFloatingMenuPlacement,
  computeScrollIntoViewTop,
} from "../../src/core/index.ts";

describe("computeFloatingMenuPlacement", () => {
  test("opens below anchor when there is enough space below", () => {
    const res = computeFloatingMenuPlacement(
      { top: 120, left: 40, flipTop: 96 },
      { width: 220, height: 300 },
      { top: 0, bottom: 720, left: 0, right: 900 },
      { strategy: "avoid-anchor" },
    );
    assert.deepEqual(res, {
      top: 120,
      left: 40,
      placement: "below",
    });
  });

  test("flips above anchor when space below is insufficient and space above fits", () => {
    const res = computeFloatingMenuPlacement(
      { top: 680, left: 40, flipTop: 650 },
      { width: 220, height: 300 },
      { top: 0, bottom: 720, left: 0, right: 900 },
      { strategy: "avoid-anchor" },
    );
    assert.deepEqual(res, {
      top: 350,
      left: 40,
      placement: "above",
    });
  });

  test("slash menu (avoid-anchor) shrinks maxHeight on larger side when neither side fits full height", () => {
    // Viewport [0, 500], caret at y=280..300 => flipTop=274 (spaceAbove=266), top=306 (spaceBelow=186)
    const res = computeFloatingMenuPlacement(
      { top: 306, left: 100, flipTop: 274 },
      { width: 200, height: 300 },
      { top: 0, bottom: 500, left: 0, right: 800 },
      { strategy: "avoid-anchor", padding: 8 },
    );
    assert.equal(res.placement, "above");
    assert.equal(res.maxHeight, 266);
    assert.equal(res.top, 8);
    assert.equal(res.top + (res.maxHeight ?? 0), 274);
  });

  test("plus/block menu (prefer-full) shifts inside viewport to show full menu without scroll when viewport fits", () => {
    // Viewport [100, 760] (avail=644), anchor near middle so neither single side fits 460px
    const res = computeFloatingMenuPlacement(
      { top: 450, left: 40, flipTop: 414 },
      { width: 252, height: 460 },
      { top: 100, bottom: 760, left: 0, right: 900 },
      { strategy: "prefer-full", padding: 8 },
    );
    assert.equal(res.placement, "clamped");
    assert.equal(res.maxHeight, undefined);
    assert.ok(res.top >= 108);
    assert.ok(res.top + 460 <= 752);
  });

  test("plus/block menu caps maxHeight when viewport is shorter than menu", () => {
    const res = computeFloatingMenuPlacement(
      { top: 200, left: 40, flipTop: 164 },
      { width: 252, height: 460 },
      { top: 0, bottom: 320, left: 0, right: 900 },
      { strategy: "prefer-full", padding: 8 },
    );
    assert.equal(res.placement, "clamped");
    assert.equal(res.top, 8);
    assert.equal(res.maxHeight, 304);
  });

  test("clamps left inside both right and left viewport edges", () => {
    const overflowRight = computeFloatingMenuPlacement(
      { top: 100, left: 800, flipTop: 76 },
      { width: 252, height: 200 },
      { top: 0, bottom: 800, left: 0, right: 900 },
      { padding: 8 },
    );
    assert.equal(overflowRight.left, 900 - 8 - 252);

    const overflowLeft = computeFloatingMenuPlacement(
      { top: 100, left: -20, flipTop: 76 },
      { width: 252, height: 200 },
      { top: 0, bottom: 800, left: 12, right: 900 },
      { padding: 8 },
    );
    assert.equal(overflowLeft.left, 20);
  });

  test("falls back to raw anchor when viewport or size is unlaid-out", () => {
    const res = computeFloatingMenuPlacement(
      { top: 120, left: 40, flipTop: 96 },
      { width: 0, height: 0 },
      { top: 0, bottom: 0, left: 0, right: 0 },
    );
    assert.deepEqual(res, { top: 120, left: 40, placement: "below" });
  });
});

describe("computeScrollIntoViewTop", () => {
  test("returns null when active item is already inside visible window", () => {
    assert.equal(
      computeScrollIntoViewTop({
        itemTop: 41,
        itemHeight: 36,
        scrollTop: 0,
        clientHeight: 300,
        padding: 5,
      }),
      null,
    );
  });

  test("scrolls down when moving below visible window", () => {
    assert.equal(
      computeScrollIntoViewTop({
        itemTop: 293,
        itemHeight: 36,
        scrollTop: 0,
        clientHeight: 300,
        padding: 5,
      }),
      34,
    );
  });

  test("scrolls back to top when wrapping around to first item", () => {
    assert.equal(
      computeScrollIntoViewTop({
        itemTop: 5,
        itemHeight: 36,
        scrollTop: 540,
        clientHeight: 300,
        padding: 5,
      }),
      0,
    );
  });

  test("scrolls to bottom when wrapping up from first item to last item", () => {
    assert.equal(
      computeScrollIntoViewTop({
        itemTop: 760,
        itemHeight: 36,
        scrollTop: 0,
        clientHeight: 300,
        padding: 5,
      }),
      501,
    );
  });
});
