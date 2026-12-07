import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cropNormalizedRatio,
  fitCropToAspect,
  resizeCropCorner,
  type ImageCropRect,
} from "../../src/core/imageCrop.ts";

const near = (actual: number, expected: number, epsilon = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} ≈ ${expected}`,
  );

const pixelRatio = (rect: ImageCropRect, displayAspect: number) =>
  (rect.w * displayAspect) / rect.h;

test("cropNormalizedRatio converts pixel ratios by the displayed image aspect", () => {
  assert.equal(cropNormalizedRatio("free", 4 / 3), null);
  near(cropNormalizedRatio("1:1", 4 / 3), 0.75);
  near(cropNormalizedRatio("4:3", 4 / 3), 1);
  near(cropNormalizedRatio("16:9", 4 / 3), 16 / 9 / (4 / 3));
  // 布局未就绪时按方形回退到像素比例本身。
  near(cropNormalizedRatio("16:9", 0), 16 / 9);
});

test("fitCropToAspect keeps the center and produces the requested pixel ratio", () => {
  const start: ImageCropRect = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
  const displayAspect = 4 / 3;

  const square = fitCropToAspect(start, "1:1", displayAspect);
  near(square.w, 0.75);
  near(square.h, 1);
  near(square.x + square.w / 2, 0.5);
  near(square.y + square.h / 2, 0.5);
  near(pixelRatio(square, displayAspect), 1);

  const wide = fitCropToAspect(start, "16:9", displayAspect);
  near(wide.w, 0.8);
  near(wide.h, 0.6);
  near(wide.x, 0.1);
  near(wide.y, 0.2);
  near(pixelRatio(wide, displayAspect), 16 / 9);

  const free = fitCropToAspect(start, "free", displayAspect);
  assert.deepEqual(free, start);
});

test("fitCropToAspect shrinks to the image bounds around the current center", () => {
  const rect = fitCropToAspect({ x: 0.55, y: 0.55, w: 0.4, h: 0.4 }, "1:1", 1);
  near(rect.w, 0.4);
  near(rect.h, 0.4);
  near(rect.x, 0.55);
  near(rect.y, 0.55);
});

test("resizeCropCorner keeps free mode's independent width/height", () => {
  const next = resizeCropCorner(
    { x: 0, y: 0, w: 0.5, h: 0.5 },
    "se",
    0.2,
    -0.1,
    null,
  );
  near(next.w, 0.7);
  near(next.h, 0.4);
  near(next.x, 0);
  near(next.y, 0);
});

test("resizeCropCorner locks the pixel ratio while keeping the opposite corner fixed", () => {
  const displayAspect = 4 / 3;
  const lockedRatio = cropNormalizedRatio("1:1", displayAspect);
  assert.ok(lockedRatio !== null);

  const next = resizeCropCorner(
    { x: 0.1, y: 0.1, w: 0.4, h: 0.4 },
    "se",
    0.1,
    0,
    lockedRatio,
  );
  near(next.x, 0.1);
  near(next.y, 0.1);
  near(next.w, 0.5);
  near(next.h, 0.5 / lockedRatio);
  near(pixelRatio(next, displayAspect), 1);

  const ne = resizeCropCorner(
    { x: 0.2, y: 0.2, w: 0.4, h: 0.6 },
    "ne",
    0.1,
    0,
    lockedRatio,
  );
  near(ne.x, 0.2);
  near(ne.y + ne.h, 0.8);
  near(ne.w, 0.5);
  near(ne.h, 0.5 / lockedRatio);
  near(pixelRatio(ne, displayAspect), 1);
});

test("resizeCropCorner clamps the locked crop to the image bounds", () => {
  const next = resizeCropCorner(
    { x: 0.5, y: 0.5, w: 0.4, h: 0.4 },
    "se",
    1,
    1,
    1,
  );
  near(next.x, 0.5);
  near(next.y, 0.5);
  near(next.w, 0.5);
  near(next.h, 0.5);

  const min = resizeCropCorner(
    { x: 0.2, y: 0.2, w: 0.6, h: 0.6 },
    "nw",
    1,
    1,
    1,
  );
  near(min.w, 0.1);
  near(min.h, 0.1);
  near(min.x + min.w, 0.8);
  near(min.y + min.h, 0.8);
});
