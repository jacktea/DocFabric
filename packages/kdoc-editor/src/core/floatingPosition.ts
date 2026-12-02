// 编辑器浮层（`+` 块菜单与 `/` 斜杠插入面板）视口自适应定位纯逻辑。
// 目标：尽可能保证弹层整体落在可视区域内，无需滚动外层画布即可直接点击操作。

export interface FloatingAnchor {
  top: number;
  left: number;
  flipTop: number;
}

export interface FloatingBoxSize {
  width: number;
  height: number;
}

export interface FloatingViewportBounds {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface FloatingMenuPlacementOptions {
  /** 弹层与可视区域边缘的最小留白（px），默认 8。 */
  padding?: number;
  /**
   * 垂直定位策略：
   * - `avoid-anchor`：优先避开锚点行（如 `/` 斜杠菜单避免遮挡正在输入的文本行）；
   *   仅当上下两侧空间都不足最小可读高度时才回退为视口内夹紧。
   * - `prefer-full`：优先完整展示整个弹层（如 `+` 菜单），在上下单侧放不下时
   *   于整个可视区高度内平移，仅当可视区本身矮于弹层时才收缩 maxHeight。
   */
  strategy?: "avoid-anchor" | "prefer-full";
  /** `avoid-anchor` 模式下单侧可接受的最小高度（px），默认 140。 */
  minSideHeight?: number;
}

export interface FloatingMenuPlacement {
  top: number;
  left: number;
  maxHeight?: number;
  placement: "below" | "above" | "clamped";
}

/**
 * 计算浮层在页面坐标系（`.editor-page`）下的最终 `top` / `left` 与可选 `maxHeight`。
 * 当环境未布局（`viewport` 可用高度过小或弹层尺寸为 0）时原样回退锚点位置。
 */
export function computeFloatingMenuPlacement(
  anchor: FloatingAnchor,
  size: FloatingBoxSize,
  viewport: FloatingViewportBounds,
  options: FloatingMenuPlacementOptions = {},
): FloatingMenuPlacement {
  const padding = options.padding ?? 8;
  const strategy = options.strategy ?? "prefer-full";
  const minSideHeight = options.minSideHeight ?? 140;

  const minTop = viewport.top + padding;
  const maxBottom = viewport.bottom - padding;
  const availHeight = maxBottom - minTop;
  const minLeft = viewport.left + padding;
  const maxRight = viewport.right - padding;

  if (availHeight < 40 || size.height <= 0 || size.width <= 0) {
    return {
      top: anchor.top,
      left: anchor.left,
      placement: "below",
    };
  }

  const maxLeft = Math.max(minLeft, maxRight - size.width);
  const left = Math.round(Math.min(Math.max(anchor.left, minLeft), maxLeft));

  const spaceBelow = maxBottom - anchor.top;
  const spaceAbove = anchor.flipTop - minTop;

  if (size.height <= spaceBelow && anchor.top >= minTop) {
    return {
      top: Math.round(anchor.top),
      left,
      placement: "below",
    };
  }

  if (size.height <= spaceAbove && anchor.flipTop <= maxBottom) {
    return {
      top: Math.round(anchor.flipTop - size.height),
      left,
      placement: "above",
    };
  }

  if (
    strategy === "avoid-anchor" &&
    Math.max(spaceBelow, spaceAbove) >= Math.min(minSideHeight, availHeight)
  ) {
    if (spaceAbove > spaceBelow) {
      const clampedBottom = Math.min(anchor.flipTop, maxBottom);
      const availAbove = Math.max(0, clampedBottom - minTop);
      const cappedHeight = Math.max(
        80,
        Math.floor(Math.min(size.height, availAbove)),
      );
      const top = Math.max(minTop, clampedBottom - cappedHeight);
      return {
        top: Math.round(top),
        left,
        ...(cappedHeight < size.height ? { maxHeight: cappedHeight } : {}),
        placement: "above",
      };
    }
    const clampedTop = Math.max(minTop, anchor.top);
    const availBelow = Math.max(0, maxBottom - clampedTop);
    const cappedHeight = Math.max(
      80,
      Math.floor(Math.min(size.height, availBelow)),
    );
    return {
      top: Math.round(clampedTop),
      left,
      ...(cappedHeight < size.height ? { maxHeight: cappedHeight } : {}),
      placement: "below",
    };
  }

  if (size.height <= availHeight) {
    const preferred =
      spaceAbove > spaceBelow ? anchor.flipTop - size.height : anchor.top;
    const maxTop = Math.max(minTop, maxBottom - size.height);
    const top = Math.min(Math.max(preferred, minTop), maxTop);
    return {
      top: Math.round(top),
      left,
      placement: "clamped",
    };
  }

  const cappedHeight = Math.max(80, Math.floor(availHeight));
  return {
    top: Math.round(minTop),
    left,
    maxHeight: cappedHeight,
    placement: "clamped",
  };
}
