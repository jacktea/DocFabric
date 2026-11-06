// 单元格/表格边框纯逻辑（P2-T033）。KDoc V1 合同（schema.json）：
// - borderStyle: none | solid | dashed | dotted
// - borderWidth: 整数 CSS px 1..8
// - borderColor: 6 位十六进制
// - borderOpacity: 整数百分比 1..100（省略 = 100）
// 一组 attrs 统一作用于四条边；缺省/未设置表示继承渲染端默认边框，
// 显式 borderStyle:"none" 表示明确不画边框。本模块无 DOM/ProseMirror 依赖，
// 编辑器、保存边界、预览与走查共用同一组判定。

import { cssRgba, isContractColor } from "./color.ts";

export const BORDER_STYLES = ["none", "solid", "dashed", "dotted"] as const;
export type BorderStyle = (typeof BORDER_STYLES)[number];

export const CONTRACT_MIN_BORDER_WIDTH = 1;
export const CONTRACT_MAX_BORDER_WIDTH = 8;
/** UI 四档（合同允许 1..8；四档是产品取舍，不缩窄合同）。 */
export const BORDER_WIDTH_OPTIONS = [1, 2, 3, 4] as const;

/** 缺省边框颜色：与编辑器既有单元格 CSS 的 1px 实线保持一致。 */
export const DEFAULT_BORDER_COLOR = "#d8dbe7";
export const DEFAULT_BORDER_WIDTH = 1;

export const isContractBorderStyle = (value: unknown): value is BorderStyle =>
  typeof value === "string" &&
  (BORDER_STYLES as readonly string[]).includes(value);

export const isContractBorderWidth = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= CONTRACT_MIN_BORDER_WIDTH &&
  value <= CONTRACT_MAX_BORDER_WIDTH;

export interface BorderAttrs {
  borderStyle?: BorderStyle | null;
  borderWidth?: number | null;
  borderColor?: string | null;
  borderOpacity?: number | null;
}

export interface BorderState {
  /** null = 继承默认（不写 attrs）。 */
  style: BorderStyle | null;
  width: number;
  color: string;
  opacity: number;
}

export const UNSET_BORDER: BorderState = {
  style: null,
  width: DEFAULT_BORDER_WIDTH,
  color: DEFAULT_BORDER_COLOR,
  opacity: 100,
};

/** 从 KDoc/编辑器 attrs 读取边框状态（防御性：非法值回退默认）。 */
export function readBorder(attrs: BorderAttrs | null | undefined): BorderState {
  const style = isContractBorderStyle(attrs?.borderStyle)
    ? attrs.borderStyle
    : null;
  return {
    style,
    width: isContractBorderWidth(attrs?.borderWidth)
      ? attrs.borderWidth
      : DEFAULT_BORDER_WIDTH,
    color: isContractColor(attrs?.borderColor)
      ? (attrs!.borderColor as string)
      : DEFAULT_BORDER_COLOR,
    opacity:
      typeof attrs?.borderOpacity === "number" &&
      Number.isInteger(attrs.borderOpacity) &&
      attrs.borderOpacity >= 1 &&
      attrs.borderOpacity <= 100
        ? attrs.borderOpacity
        : 100,
  };
}

/** 边框是否完全未设置（null/undefined 四件套）。 */
export const isUnsetBorder = (attrs: BorderAttrs): boolean =>
  (attrs.borderStyle === null || attrs.borderStyle === undefined) &&
  (attrs.borderWidth === null || attrs.borderWidth === undefined) &&
  (attrs.borderColor === null || attrs.borderColor === undefined) &&
  (attrs.borderOpacity === null || attrs.borderOpacity === undefined);

/**
 * 合同 attrs → CSS border 声明。
 * - 无 style：返回 null（不覆盖渲染端默认边框）。
 * - style:none：显式 `border: none`。
 * - 其余：width/color 缺省补 1px/默认灰；opacity=100 用 hex（与旧视觉逐字节
 *   一致），<100 用 rgba。
 */
export function borderCss(
  attrs: BorderAttrs | null | undefined,
): string | null {
  if (!isContractBorderStyle(attrs?.borderStyle)) return null;
  if (attrs!.borderStyle === "none") return "border: none";
  const width = isContractBorderWidth(attrs!.borderWidth)
    ? attrs!.borderWidth
    : DEFAULT_BORDER_WIDTH;
  const color = isContractColor(attrs!.borderColor)
    ? (attrs!.borderColor as string)
    : DEFAULT_BORDER_COLOR;
  const opacity =
    typeof attrs!.borderOpacity === "number" &&
    Number.isInteger(attrs!.borderOpacity) &&
    attrs!.borderOpacity >= 1 &&
    attrs!.borderOpacity <= 100
      ? attrs!.borderOpacity
      : 100;
  const paint = opacity === 100 ? color : cssRgba(color, opacity);
  return `border: ${width}px ${attrs!.borderStyle} ${paint}`;
}

/** UI 选择 → 可落盘 attrs（none 只保留 style，未设置返回 null）。 */
export function borderAttrsOf(state: BorderState): BorderAttrs | null {
  if (state.style === null) return null;
  if (state.style === "none") return { borderStyle: "none" };
  return {
    borderStyle: state.style,
    borderWidth: isContractBorderWidth(state.width)
      ? state.width
      : DEFAULT_BORDER_WIDTH,
    borderColor: isContractColor(state.color)
      ? state.color
      : DEFAULT_BORDER_COLOR,
    ...(state.opacity < 100 ? { borderOpacity: state.opacity } : {}),
  };
}
