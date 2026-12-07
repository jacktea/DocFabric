// 图片裁剪的纯几何逻辑：比例换算、固定比例下的角点缩放与居中适配。
//
// 裁剪框使用归一化坐标 [0..1]，但固定比例是**像素**语义（1:1 在画面上是
// 正方形）。显示图片保持原始宽高比，因此归一化宽高比需要除以显示宽高比：
//   (w * frameW) / (h * frameH) = targetRatio
//   => w / h = targetRatio / displayAspect
// 这里的 displayAspect = frameW / frameH（与图片原始宽高比一致）。

export type ImageCropAspect = "free" | "1:1" | "4:3" | "16:9";

export interface ImageCropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ImageCropCorner = "nw" | "ne" | "se" | "sw";

/** 像素宽高比；`free` 不参与换算。 */
export const IMAGE_CROP_ASPECT_RATIOS: Record<
  Exclude<ImageCropAspect, "free">,
  number
> = {
  "1:1": 1,
  "4:3": 4 / 3,
  "16:9": 16 / 9,
};

/** 自由模式与固定比例模式共用的最小归一化边长。 */
export const IMAGE_CROP_MIN_SIZE = 0.1;

/** 固定比例在归一化坐标系下的 w/h；free 返回 null。 */
export function cropNormalizedRatio(
  aspect: ImageCropAspect,
  displayAspect: number,
): number | null {
  if (aspect === "free") return null;
  const ratio = IMAGE_CROP_ASPECT_RATIOS[aspect];
  if (!(displayAspect > 0)) return ratio;
  return ratio / displayAspect;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** 自由模式：四个角可任意独立缩放，保持对角固定。 */
function resizeCropFree(
  start: ImageCropRect,
  corner: ImageCropCorner,
  dx: number,
  dy: number,
): ImageCropRect {
  let nx = start.x;
  let ny = start.y;
  let nw = start.w;
  let nh = start.h;

  if (corner === "se") {
    nw = Math.max(IMAGE_CROP_MIN_SIZE, Math.min(1 - start.x, start.w + dx));
    nh = Math.max(IMAGE_CROP_MIN_SIZE, Math.min(1 - start.y, start.h + dy));
  } else if (corner === "sw") {
    const right = start.x + start.w;
    nx = Math.max(0, Math.min(right - IMAGE_CROP_MIN_SIZE, start.x + dx));
    nw = right - nx;
    nh = Math.max(IMAGE_CROP_MIN_SIZE, Math.min(1 - start.y, start.h + dy));
  } else if (corner === "ne") {
    const bottom = start.y + start.h;
    ny = Math.max(0, Math.min(bottom - IMAGE_CROP_MIN_SIZE, start.y + dy));
    nh = bottom - ny;
    nw = Math.max(IMAGE_CROP_MIN_SIZE, Math.min(1 - start.x, start.w + dx));
  } else {
    const right = start.x + start.w;
    const bottom = start.y + start.h;
    nx = Math.max(0, Math.min(right - IMAGE_CROP_MIN_SIZE, start.x + dx));
    ny = Math.max(0, Math.min(bottom - IMAGE_CROP_MIN_SIZE, start.y + dy));
    nw = right - nx;
    nh = bottom - ny;
  }

  return { x: nx, y: ny, w: nw, h: nh };
}

/**
 * 固定比例：拖拽角点时锁定 w/h = `lockedRatio`，对角保持不动，并按图片
 * 边界夹紧。`lockedRatio` 为 null 时退化为自由缩放。
 */
export function resizeCropCorner(
  start: ImageCropRect,
  corner: ImageCropCorner,
  dx: number,
  dy: number,
  lockedRatio: number | null,
): ImageCropRect {
  if (lockedRatio === null || !(lockedRatio > 0)) {
    return resizeCropFree(start, corner, dx, dy);
  }

  const anchorX =
    corner === "nw" || corner === "sw" ? start.x + start.w : start.x;
  const anchorY =
    corner === "nw" || corner === "ne" ? start.y + start.h : start.y;
  const sx = corner === "ne" || corner === "se" ? 1 : -1;
  const sy = corner === "sw" || corner === "se" ? 1 : -1;

  const proposedW = sx > 0 ? start.w + dx : start.w - dx;
  const proposedH = sy > 0 ? start.h + dy : start.h - dy;
  // 以相对变化更大的轴作为主导，避免某个方向微抖就抢走比例控制。
  const useWidth =
    Math.abs(dx / Math.max(start.w, 1e-6)) >=
    Math.abs(dy / Math.max(start.h, 1e-6));

  const maxW = Math.min(
    sx > 0 ? 1 - anchorX : anchorX,
    (sy > 0 ? 1 - anchorY : anchorY) * lockedRatio,
  );
  if (!(maxW > 0)) return start;

  const minW = Math.min(
    Math.max(IMAGE_CROP_MIN_SIZE, IMAGE_CROP_MIN_SIZE * lockedRatio),
    maxW,
  );
  const width = clamp(
    useWidth ? proposedW : proposedH * lockedRatio,
    minW,
    maxW,
  );
  const height = width / lockedRatio;

  return {
    x: sx > 0 ? anchorX : anchorX - width,
    y: sy > 0 ? anchorY : anchorY - height,
    w: width,
    h: height,
  };
}

/**
 * 切换固定比例时以当前裁剪框中心为锚点，尽量保留当前宽度并修正高度；
 * 超出图片边界时等比缩小。free 原样返回。
 */
export function fitCropToAspect(
  rect: ImageCropRect,
  aspect: ImageCropAspect,
  displayAspect: number,
): ImageCropRect {
  const ratio = cropNormalizedRatio(aspect, displayAspect);
  if (ratio === null) return rect;

  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const limitW = Math.min(1, 2 * Math.min(cx, 1 - cx));
  const limitH = Math.min(1, 2 * Math.min(cy, 1 - cy));
  const maxW = Math.min(limitW, limitH * ratio);
  if (!(maxW > 0)) return rect;

  const minW = Math.min(IMAGE_CROP_MIN_SIZE, maxW);
  const width = clamp(rect.w, minW, maxW);
  const height = width / ratio;
  return {
    x: clamp(cx - width / 2, 0, 1 - width),
    y: clamp(cy - height / 2, 0, 1 - height),
    w: width,
    h: height,
  };
}
