// P2-T030 图片显示 attrs（width/height/align + 拖拽缩放）的单元测试：
// 纯逻辑（对齐枚举/缺省语义、尺寸夹紧、宽高比来源、拖拽一步的产出）、
// 唯一保存边界的 null 剥离、Adapter 往返（新 attrs 无损、旧文档不变）
// 与 fail-closed（合同外取值经生成校验器拒绝）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  DEFAULT_SVG_WIDTH_FALLBACK,
  IMAGE_MAX_PX,
  IMAGE_MIN_PX,
  aspectRatioOf,
  clampImageSize,
  defaultSvgWidthForContainer,
  displaySizeOf,
  imageAlignAttr,
  imageAlignLabels,
  imageAlignOf,
  imageAligns,
  isSvgMediaType,
  resizeFromDrag,
  resizeFromCornerDrag,
  resolveDefaultInsertWidth,
} from "@docfabric/kdoc-editor/core";
import { toKdocInput } from "@docfabric/kdoc-editor/core";

test("ImageResize: align enum is the closed left/center/right with left as the default", () => {
  assert.deepEqual([...imageAligns], ["left", "center", "right"]);
  // 缺省/未知/非法值回落 left（justify 不是 image 的合法对齐）。
  assert.equal(imageAlignOf(undefined), "left");
  assert.equal(imageAlignOf(null), "left");
  assert.equal(imageAlignOf("justify"), "left");
  assert.equal(imageAlignOf("middle"), "left");
  assert.equal(imageAlignOf(3), "left");
  assert.equal(imageAlignOf("center"), "center");
  assert.equal(imageAlignOf("right"), "right");
  // 三档都有界面文案；"左对齐"是缺省语义的标签。
  assert.deepEqual(Object.keys(imageAlignLabels).sort(), [
    "center",
    "left",
    "right",
  ]);
});

test("ImageResize: left serializes to null so the save boundary omits it", () => {
  assert.equal(imageAlignAttr("left"), null);
  assert.equal(imageAlignAttr("center"), "center");
  assert.equal(imageAlignAttr("right"), "right");
});

test("ImageResize: drag values clamp into the editor interval as integers", () => {
  assert.equal(clampImageSize(10), IMAGE_MIN_PX);
  assert.equal(clampImageSize(-5), IMAGE_MIN_PX);
  assert.equal(clampImageSize(3000), IMAGE_MAX_PX);
  assert.equal(clampImageSize(480.4), 480);
  assert.equal(clampImageSize(480.6), 481);
  assert.equal(clampImageSize(Number.NaN), IMAGE_MIN_PX);
  assert.equal(clampImageSize(640), 640);
});

test("ImageResize: aspect ratio prefers the attrs pair, then the loaded img, else null", () => {
  assert.equal(aspectRatioOf({ width: 480, height: 320 }, null), 1.5);
  assert.equal(aspectRatioOf({ width: 480, height: 320 }, null), 1.5);
  // 单边 attrs 不构成比例来源。
  assert.equal(aspectRatioOf({ width: 480 }, null), null);
  // 已加载 img 的固有尺寸兜底。
  const natural = { complete: true, naturalWidth: 1200, naturalHeight: 600 };
  assert.equal(aspectRatioOf({}, natural), 2);
  // attrs 成对值优先于固有尺寸。
  assert.equal(aspectRatioOf({ width: 400, height: 200 }, natural), 2);
  // 未加载完成时不猜。
  assert.equal(aspectRatioOf({}, { ...natural, complete: false }), null);
  assert.equal(aspectRatioOf({}, null), null);
  // 非法 attrs 值（0/负/浮点）不作为比例。
  assert.equal(aspectRatioOf({ width: 0, height: 100 }, null), null);
  assert.equal(aspectRatioOf({ width: 480.5, height: 100 }, natural), 2);
});

test("ImageResize: one drag step locks the ratio and clamps both dimensions", () => {
  // 480×320（比例 1.5）向右拖 120 → 600×400。
  assert.deepEqual(resizeFromDrag(480, 120, 1.5), {
    width: 600,
    height: 400,
  });
  // 负位移同样锁比例。
  assert.deepEqual(resizeFromDrag(480, -160, 1.5), { width: 320, height: 213 });
  // 比例未知（单边 attrs、img 未加载）只调宽。
  assert.deepEqual(resizeFromDrag(480, 40, null), { width: 520, height: null });
  // 夹紧同时作用于两维：比例下限触底不再变形。
  const floor = resizeFromDrag(60, -1000, 1.5);
  assert.equal(floor.width, IMAGE_MIN_PX);
  assert.equal(floor.height, IMAGE_MIN_PX);
  const ceiling = resizeFromDrag(1990, 1000, 1);
  assert.equal(ceiling.width, IMAGE_MAX_PX);
  assert.equal(ceiling.height, IMAGE_MAX_PX);
});

test("ImageResize: rendering honors exactly the contract-valid integer sizes", () => {
  assert.deepEqual(displaySizeOf({ width: 480, height: 320 }), {
    width: 480,
    height: 320,
  });
  // 合同/渲染双重拒绝：0、负数、小数、字符串、越界。
  assert.deepEqual(displaySizeOf({ width: 0 }), { width: null, height: null });
  assert.deepEqual(displaySizeOf({ width: -120 }), {
    width: null,
    height: null,
  });
  assert.deepEqual(displaySizeOf({ width: 512.5 }), {
    width: null,
    height: null,
  });
  assert.deepEqual(displaySizeOf({ width: "480px" }), {
    width: null,
    height: null,
  });
  assert.deepEqual(displaySizeOf({ height: 2001 }), {
    width: null,
    height: null,
  });
});

test("ImageResize: save boundary strips null display attrs and keeps real values", () => {
  // 编辑器撤销显示格式后 attrs 里是 null：不落盘，旧文档不凭空获得 attrs。
  const stripped = toKdocInput({
    type: "doc",
    content: [
      {
        type: "image",
        attrs: {
          id: "img1",
          assetId: "ast-a",
          altText: "x",
          width: null,
          height: undefined,
          align: null,
        },
      },
    ],
  }) as { content: { attrs?: Record<string, unknown> }[] };
  assert.deepEqual(stripped.content[0].attrs, {
    id: "img1",
    assetId: "ast-a",
    altText: "x",
  });
  // 合法值原样保留（不做静默修正；非法值由适配器 fail-closed）。
  const kept = toKdocInput({
    type: "doc",
    content: [
      {
        type: "image",
        attrs: { id: "img2", assetId: "ast-a", width: 480, align: "center" },
      },
    ],
  }) as { content: { attrs?: Record<string, unknown> }[] };
  assert.deepEqual(kept.content[0].attrs, {
    id: "img2",
    assetId: "ast-a",
    width: 480,
    align: "center",
  });
});

test("ImageResize: KDoc round trip preserves display attrs byte-equal and keeps legacy images unchanged", () => {
  const kdoc = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "image",
        id: "img-display",
        attrs: {
          assetId: "ast-dashboard",
          altText: "仪表盘",
          width: 480,
          height: 320,
          align: "center",
        },
      },
      {
        type: "image",
        id: "img-single-side",
        attrs: { assetId: "ast-dashboard", width: 640 },
      },
      {
        type: "image",
        id: "img-legacy",
        attrs: { assetId: "ast-dashboard", altText: "旧形态" },
      },
    ],
  };
  const toTiptap = kdocToTiptap(kdoc);
  assert.ok(toTiptap.ok);
  if (!toTiptap.ok) return;
  const back = tiptapToKdoc(toTiptap.value);
  assert.ok(back.ok);
  if (!back.ok) return;
  assert.deepEqual(back.value, kdoc);
});

test("ImageResize: the adapter fails closed on out-of-contract display attrs", () => {
  for (const attrs of [
    { assetId: "ast-a", width: 0 },
    { assetId: "ast-a", width: -120 },
    { assetId: "ast-a", width: 512.5 },
    { assetId: "ast-a", width: "480px" },
    { assetId: "ast-a", height: 2001 },
    { assetId: "ast-a", align: "justify" },
    { assetId: "ast-a", align: "up" },
    { assetId: "ast-a", radius: 8 },
  ]) {
    const result = tiptapToKdoc({
      type: "doc",
      content: [{ type: "image", attrs: { id: "img-bad", ...attrs } }],
    });
    assert.equal(result.ok, false, JSON.stringify(attrs));
  }
});

test("ImageResize: resizeFromCornerDrag supports all 4 corners (nw, ne, sw, se)", () => {
  // se / ne: 右侧拖拽，向右为增大
  assert.deepEqual(resizeFromCornerDrag("se", 480, 120, 1.5), {
    width: 600,
    height: 400,
  });
  assert.deepEqual(resizeFromCornerDrag("ne", 480, 120, 1.5), {
    width: 600,
    height: 400,
  });
  // nw / sw: 左侧拖拽，向左 (deltaX < 0) 为增大
  assert.deepEqual(resizeFromCornerDrag("nw", 480, -120, 1.5), {
    width: 600,
    height: 400,
  });
  assert.deepEqual(resizeFromCornerDrag("sw", 480, -120, 1.5), {
    width: 600,
    height: 400,
  });
});

test("ImageResize: locks both width and height when reaching maxPx and never exceeds ratio", () => {
  const containerMaxWidth = 640;
  const ratio = 1.6; // 640 / 1.6 = 400

  // 向右拖拽达到并超过容器最大宽度 640
  const atMax = resizeFromCornerDrag("se", 500, 140, ratio, containerMaxWidth);
  assert.deepEqual(atMax, { width: 640, height: 400 });

  // 鼠标继续向右拖拽很大距离，宽度和高度均稳稳锁定在最大边界，不继续增大
  const beyondMax = resizeFromCornerDrag(
    "se",
    500,
    1000,
    ratio,
    containerMaxWidth,
  );
  assert.deepEqual(beyondMax, { width: 640, height: 400 });

  // 验证纵横比严格一致：width / height === ratio
  assert.equal(beyondMax.width / (beyondMax.height ?? 1), ratio);
});

test("ImageResize: SVG without width/height defaults to half of editor container width", () => {
  assert.equal(isSvgMediaType("image/svg+xml"), true);
  assert.equal(isSvgMediaType("IMAGE/SVG+XML; charset=utf-8"), true);
  assert.equal(isSvgMediaType("image/png"), false);

  assert.equal(defaultSvgWidthForContainer(820), 410);
  assert.equal(defaultSvgWidthForContainer(672), 336);
  assert.equal(defaultSvgWidthForContainer(60), IMAGE_MIN_PX);
  assert.equal(defaultSvgWidthForContainer(null), DEFAULT_SVG_WIDTH_FALLBACK);
  assert.equal(defaultSvgWidthForContainer(0), DEFAULT_SVG_WIDTH_FALLBACK);

  // 无宽高的 SVG（例如仅有 viewBox 或 width="100%"）：插入/替换时赋予容器宽度一半
  assert.equal(
    resolveDefaultInsertWidth(820, { mediaType: "image/svg+xml" }),
    410,
  );
  assert.equal(
    resolveDefaultInsertWidth(800, {
      mediaType: "image/svg+xml",
      width: 200,
    }),
    400,
  );
  // 已有明确像素宽高的 SVG 与普通栅格图保持自然尺寸，不强制覆盖
  assert.equal(
    resolveDefaultInsertWidth(820, {
      mediaType: "image/svg+xml",
      width: 120,
      height: 80,
    }),
    undefined,
  );
  assert.equal(
    resolveDefaultInsertWidth(820, { mediaType: "image/png" }),
    undefined,
  );
});
