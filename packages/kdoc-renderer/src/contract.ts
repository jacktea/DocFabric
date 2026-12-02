// KDoc V1 display-attribute rules, shared by every rendering surface.
//
// These functions are presentation-only: they never redefine the contract.
// The schema remains the single validation authority; this module mirrors the
// closed value ranges so the editor, revision view, preview and reader all
// paint the same values with the same fallbacks.

import type { KDocAlign, KDocImageAlign } from "./types.ts";

/* ------------------------------------------------------------------ colors */

/** KDoc 合同的颜色形态：6 位 HEX（大小写均可）。 */
export const isContractColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);

/** KDoc 合同的透明度百分比：整数 1..100（省略 = 100）。 */
export const isContractOpacity = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 100;

/** KDoc 合同的字号：整数 10..72 px。 */
export const isContractFontSize = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 10 &&
  value <= 72;

/** 文字背景（KDoc V1 受控默认样式）：唯一的默认黄色高亮。 */
export const highlightColor = "#fef08a";

/** alpha 0..100 → rgba()（受控值，不进入文档）。 */
export function cssRgba(hex: string, alphaPercent: number): string {
  const color = isContractColor(hex) ? hex : "#000000";
  const r = parseInt(color.slice(1, 3), 16);
  const g = parseInt(color.slice(3, 5), 16);
  const b = parseInt(color.slice(5, 7), 16);
  const alpha = Math.max(0, Math.min(100, alphaPercent)) / 100;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 单元格/边框透明度呈现：100 保留 hex，其余转 rgba。 */
export function colorWithOpacity(hex: string, opacity: number): string {
  return opacity === 100 ? hex : cssRgba(hex, opacity);
}

/**
 * highlight mark attrs → 背景 CSS。无 attrs 返回 null（走默认黄色）；
 * 只给 opacity 时用默认高亮色；非法颜色/透明度回退默认。
 */
export function highlightBackgroundStyle(
  attrs: { color?: unknown; opacity?: unknown } | null | undefined,
): string | null {
  if (!attrs) return null;
  const color = isContractColor(attrs.color) ? attrs.color : highlightColor;
  const opacity = isContractOpacity(attrs.opacity) ? attrs.opacity : 100;
  if (!isContractColor(attrs.color) && opacity === 100) return null;
  return `background-color: ${
    opacity === 100 ? color : cssRgba(color, opacity)
  }`;
}

/* ------------------------------------------------------------------ border */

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
    opacity: isContractOpacity(attrs?.borderOpacity)
      ? attrs!.borderOpacity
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
 * - 其余：width/color 缺省补 1px/默认灰；opacity=100 用 hex。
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
  const opacity = isContractOpacity(attrs!.borderOpacity)
    ? attrs!.borderOpacity
    : 100;
  return `border: ${width}px ${attrs!.borderStyle} ${colorWithOpacity(color, opacity)}`;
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

/* ------------------------------------------------------------------- table */

export const CONTRACT_MIN_WIDTH = 1;
export const CONTRACT_MAX_WIDTH = 2000;
/** 新建表格的默认列宽（CSS px）。 */
export const DEFAULT_TABLE_COL_WIDTH = 100;
/**
 * 拖拽手柄的 UX 下限：编辑器单元格 CSS 的 min-width 是 70px（更小无视觉
 * 变化、手柄也难以抓取）；合同仍 1..2000，同 P2-T030 的"拖拽下限是 UX
 * 取舍、不缩窄合同"口径。
 */
export const EDITOR_DRAG_MIN_WIDTH = 70;
export const CONTRACT_MAX_SPAN = 1000;

/** 合同宽度：整数 1..2000。拒绝 0、负数、小数与字符串单位。 */
export const isContractWidth = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= CONTRACT_MIN_WIDTH &&
  value <= CONTRACT_MAX_WIDTH;

/** 合同形态的 colwidth：非空数组且每项都是已解析合同宽度。 */
export const isResolvedColwidth = (value: unknown): value is number[] =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.every((entry) => isContractWidth(entry));

/**
 * prosemirror-tables 的"含未定宽列"形态：数组含 null 项（该列未定宽），
 * 或含 0 填充项（addColSpan 合并新跨列与 fixTables freshColWidth 都用 0
 * 表示未知列宽）。两者都是编辑器侧状态，保存边界按"部分未定宽"剥离整组。
 */
export const isUnsetOrPartialColwidth = (value: unknown): boolean =>
  Array.isArray(value) && value.some((entry) => entry === null || entry === 0);

/** 拖拽产出的列宽：四舍五入并夹紧到编辑器可操作区间（70..2000 整数）。 */
export const clampDragWidth = (value: number): number =>
  Math.min(
    CONTRACT_MAX_WIDTH,
    Math.max(EDITOR_DRAG_MIN_WIDTH, Math.round(value)),
  );

/** 单元格呈现宽度：colwidth 各跨列宽度之和（px）。非合同形态返回 null。 */
export const cellWidthStyle = (colwidth: unknown): string | null =>
  isResolvedColwidth(colwidth)
    ? `width: ${colwidth.reduce((sum, entry) => sum + entry, 0)}px`
    : null;

/** 整表呈现宽度：全部列均已定宽时返回总 px 宽，否则 null（保持自适应 100%）。 */
export const tableWidthStyle = (
  columns: readonly (number | null)[],
): string | null =>
  columns.length > 0 &&
  columns.every((entry): entry is number => isContractWidth(entry))
    ? `width: ${columns.reduce((sum, entry) => sum + entry, 0)}px`
    : null;

/** 单元格底色呈现：6 位 hex 才写 style；null/未设置/非法值一律返回 null。 */
export const cellBackgroundStyle = (
  value: unknown,
  opacity: unknown = null,
): string | null => {
  if (!isContractColor(value)) return null;
  const alpha = isContractOpacity(opacity) ? opacity : 100;
  return `background-color: ${colorWithOpacity(value, alpha)}`;
};

/** 合并跨度：整数 1..1000；>1 才写成 colspan/rowspan 属性。 */
export const tableSpan = (value: unknown): number | null =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= CONTRACT_MAX_SPAN
    ? value
    : null;

/** 合并跨度 > 1 时返回属性值，否则 undefined（1 是 HTML 默认值）。 */
export const spannedAttribute = (value: unknown): number | undefined => {
  const span = tableSpan(value);
  return span !== null && span > 1 ? span : undefined;
};

/* ------------------------------------------------------- block typography */

/** 块级对齐：关闭枚举之外的值不写样式（缺省 = 左对齐）。 */
export function alignStyle(
  value: unknown,
  allowed: readonly string[] = ["left", "center", "right", "justify"],
): string | null {
  return typeof value === "string" && allowed.includes(value)
    ? `text-align: ${value}`
    : null;
}

/** 缩进 1..6 档，每档 2em（与编辑器历史行为一致）。 */
export const INDENT_STEP_EM = 2;

export function indentStyle(value: unknown): string | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 6
    ? `margin-left: ${value * INDENT_STEP_EM}em`
    : null;
}

/** 图片对齐：仅 left/center/right；缺省/非法按 left（不写 text-align）。 */
export function imageAlign(value: unknown): KDocImageAlign {
  return value === "center" || value === "right" ? value : "left";
}

/** 通用块级 align 收窄（heading/paragraph）。 */
export function blockAlign(value: unknown): KDocAlign | null {
  return value === "left" ||
    value === "center" ||
    value === "right" ||
    value === "justify"
    ? value
    : null;
}

/* ------------------------------------------------------------ link policy */

/**
 * 唯一链接白名单：http(s)、mailto、页内 #anchor。返回值直接进入 href
 * （已由调用方转义）；非法值返回 null，渲染为纯文本而不是可点击链接。
 */
export function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/^https?:\/\/[^\s<>"\\]+$/i.test(value)) return value;
  if (/^mailto:[^\s<>"\\]+$/i.test(value)) return value;
  if (/^#[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)) return value;
  return null;
}
