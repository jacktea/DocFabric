// 表格单元格显示 attrs 纯逻辑（P2-T031）。KDoc V1 合同（schema.json 的
// tableCell/tableHeader）：
// - colspan/rowspan：整数 1..1000（合并跨度）。
// - colwidth：非空数组，每项为整数 CSS px 1..2000——"每跨列一个已解析宽度"，
//   无 null 项。prosemirror-tables 的 null 项表示"该列未定宽"，是编辑器侧
//   状态，永不落盘（保存边界按未定宽剥离）。
// - backgroundColor：6 位十六进制颜色（与 textStyle.color 同 pattern）；
// - backgroundOpacity：整数百分比 1..100（P2-T033，省略 = 100）；
// - 单元格边框四件套（P2-T033，见 editor/border.ts）。
// 全部只影响呈现。本模块无 DOM、无 ProseMirror 依赖：renderHTML（编辑器）、
// PreviewReader（发布预览）、保存边界（extensions.ts toKdocInput）与列宽
// 拖拽（tableColumnResize.ts）共用同一组判定，单测走真实合同边界。

import { colorWithOpacity, isContractColor } from "./color.ts";

export const CONTRACT_MIN_WIDTH = 1;
export const CONTRACT_MAX_WIDTH = 2000;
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
 * 表示未知列宽）。两者都是编辑器侧状态，保存边界按"部分未定宽"剥离整组
 * （不落盘）——已解析数组（无 null/0 项）不属于该形态，原样保留；含其他
 * 非法元素（字符串/越界整数）的数组同样不剥离，交适配器 fail-closed，
 * 不做静默修正。
 */
export const isUnsetOrPartialColwidth = (value: unknown): boolean =>
  Array.isArray(value) && value.some((entry) => entry === null || entry === 0);

/** 拖拽产出的列宽：四舍五入并夹紧到编辑器可操作区间（40..2000 整数）。 */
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

/** 单元格底色呈现：6 位 hex 才写 style；null/未设置/非法值一律返回 null。 */
export const cellBackgroundStyle = (
  value: unknown,
  opacity: unknown = null,
): string | null => {
  if (!isContractColor(value)) return null;
  const alpha =
    typeof opacity === "number" &&
    Number.isInteger(opacity) &&
    opacity >= 1 &&
    opacity <= 100
      ? opacity
      : 100;
  return `background-color: ${colorWithOpacity(value, alpha)}`;
};
