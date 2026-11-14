// P2-T030 图片显示 attrs（width/height/align）的纯逻辑层，node:test 可测。
//
// KDoc V1 合同（P2-T030 additive）：image attrs 可选携带 `width`/`height`
// （整数 CSS px，1..2000，单边合法——另一维按图片固有宽高比自适应）与
// `align`（left/center/right，缺省 = left 即当前行为）。三者只影响呈现，
// 不参与素材解析（ADR-017：assetId 仍是唯一字节引用）。
//
// 编辑器侧口径（比合同更保守的只有拖拽下限）：
// - 拖拽缩放产出 [IMAGE_MIN_PX, IMAGE_MAX_PX] 的整数像素并锁定宽高比；
// - 与 T029 段落对齐同款："左对齐"用 null 表示缺省，唯一保存边界
//   （toKdocInput）剥掉 null/undefined，编辑器永不写出 align:"left"；
// - 渲染值完全取自 attrs（缺省保持自适应/最大宽度行为），NodeView 只消费
//   本模块的纯函数，不自行决定视觉语义。

/** 合同上限（schema.json image.attrs.width/height.maximum）。 */
export const IMAGE_MAX_PX = 2000;
/** 拖拽下限：合同允许 1..2000，但拖拽手柄在 <40px 时无法再抓取，取 40。 */
export const IMAGE_MIN_PX = 40;
/** 无 width/height 的 SVG 在未测到编辑器列宽时的默认宽度（正文列 820px 的一半）。 */
export const DEFAULT_SVG_WIDTH_FALLBACK = 410;

export interface ImageAssetSizeHint {
  mediaType?: string;
  width?: number | null;
  height?: number | null;
}

export function isSvgMediaType(mediaType?: string | null): boolean {
  return mediaType?.toLowerCase().split(";")[0]?.trim() === "image/svg+xml";
}

/** 计算无尺寸 SVG 在当前编辑器容器下的默认宽度（容器内容宽度的一半）。 */
export function defaultSvgWidthForContainer(
  containerWidth: number | null | undefined,
): number {
  if (
    typeof containerWidth !== "number" ||
    !Number.isFinite(containerWidth) ||
    containerWidth <= 0
  ) {
    return DEFAULT_SVG_WIDTH_FALLBACK;
  }
  const maxPx = Math.max(
    IMAGE_MIN_PX,
    Math.min(IMAGE_MAX_PX, Math.floor(containerWidth)),
  );
  return clampImageSize(Math.round(containerWidth / 2), maxPx);
}

/**
 * 仅当插入或替换为 SVG 且缺少显式像素宽高时，返回默认宽度（编辑区宽度的一半），
 * 避免只有 viewBox 或无 width/height 的 SVG 在 inline-block 容器中收缩成一个点。
 */
export function resolveDefaultInsertWidth(
  containerWidth: number | null | undefined,
  hint?: ImageAssetSizeHint,
): number | undefined {
  if (!isSvgMediaType(hint?.mediaType)) return undefined;
  const hasWidth =
    typeof hint?.width === "number" &&
    Number.isFinite(hint.width) &&
    hint.width > 0;
  const hasHeight =
    typeof hint?.height === "number" &&
    Number.isFinite(hint.height) &&
    hint.height > 0;
  if (hasWidth && hasHeight) return undefined;
  return defaultSvgWidthForContainer(containerWidth);
}

export type ImageAlign = "left" | "center" | "right";
export const imageAligns: readonly ImageAlign[] = ["left", "center", "right"];
export const imageAlignLabels: Record<ImageAlign, string> = {
  left: "左对齐",
  center: "居中",
  right: "右对齐",
};

/** 缺省/非法值一律回落 left（与合同"缺省即左置"一致）。 */
export function imageAlignOf(value: unknown): ImageAlign {
  return typeof value === "string" &&
    (imageAligns as readonly string[]).includes(value)
    ? (value as ImageAlign)
    : "left";
}

/** KDoc 表示：left 是缺省语义，编辑器不落盘（null 由保存边界剥掉）。 */
export const imageAlignAttr = (align: ImageAlign): string | null =>
  align === "left" ? null : align;

/** 任意拖拽/输入值夹到编辑器允许区间并取整（合同仍由 schema fail-closed 兜底）。 */
export function clampImageSize(
  value: number,
  maxPx: number = IMAGE_MAX_PX,
): number {
  if (!Number.isFinite(value)) return IMAGE_MIN_PX;
  const effectiveMax = Math.max(IMAGE_MIN_PX, Math.min(IMAGE_MAX_PX, maxPx));
  return Math.min(effectiveMax, Math.max(IMAGE_MIN_PX, Math.round(value)));
}

/**
 * 宽高比来源优先级：attrs 成对值 → 已加载 <img> 的固有尺寸 → null（未知）。
 * 单边 attrs 或未加载完成时按固有比例需运行期 <img>；都没有则本次拖拽只调宽。
 */
export function aspectRatioOf(
  attrs: { width?: unknown; height?: unknown },
  img: Pick<
    HTMLImageElement,
    "complete" | "naturalWidth" | "naturalHeight"
  > | null,
): number | null {
  // attrs 成对值须经同一套合同口径校验（整数 1..2000）才算比例来源。
  const size = displaySizeOf(attrs);
  if (size.width !== null && size.height !== null)
    return size.width / size.height;
  if (
    img &&
    img.complete &&
    Number.isFinite(img.naturalWidth) &&
    img.naturalWidth > 0 &&
    Number.isFinite(img.naturalHeight) &&
    img.naturalHeight > 0
  )
    return img.naturalWidth / img.naturalHeight;
  return null;
}

/**
 * 角点拖拽一步：宽度跟随水平位移，锁宽高比时高度按比例取整。
 * 返回值已经过 clamp；ratio 未知时 height 为 null（只写 width）。
 */
export function resizeFromDrag(
  startWidth: number,
  deltaX: number,
  ratio: number | null,
  maxPx: number = IMAGE_MAX_PX,
): { width: number; height: number | null } {
  const width = clampImageSize(startWidth + deltaX, maxPx);
  if (ratio === null || !Number.isFinite(ratio) || ratio <= 0)
    return { width, height: null };
  return { width, height: clampImageSize(width / ratio) };
}

export type ResizeCorner = "nw" | "ne" | "se" | "sw";

/**
 * 四个顶点分别拖拽（nw: 左上, ne: 右上, se: 右下, sw: 左下）：
 * 右侧控制点（ne, se）向右拖动增大，左侧控制点（nw, sw）向左拖动增大。
 */
export function resizeFromCornerDrag(
  corner: ResizeCorner,
  startWidth: number,
  deltaX: number,
  ratio: number | null,
  maxPx: number = IMAGE_MAX_PX,
): { width: number; height: number | null } {
  const effectiveDeltaX = corner === "ne" || corner === "se" ? deltaX : -deltaX;
  return resizeFromDrag(startWidth, effectiveDeltaX, ratio, maxPx);
}

/** 渲染口径：attrs 里合法的整数尺寸才参与呈现，其余交给缺省自适应。 */
export function displaySizeOf(attrs: { width?: unknown; height?: unknown }): {
  width: number | null;
  height: number | null;
} {
  const size = (value: unknown): number | null =>
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= IMAGE_MAX_PX
      ? value
      : null;
  return { width: size(attrs.width), height: size(attrs.height) };
}
