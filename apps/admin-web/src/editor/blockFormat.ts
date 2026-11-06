// P2-T029 块级排版（align / indent）纯逻辑。
//
// KDoc V1 只存"档位"：align 缺省即 left，indent 缺省即无缩进（1..6 档，
// 0 不是合法持久值）。编辑器用 null 表示缺省，唯一保存边界（toKdocInput）
// 把 null/undefined 剥掉，因此旧文档不会凭空获得新 attrs，左对齐/零缩进
// 也永远不会写进 KDoc。渲染步长属编辑期约定（1 档 = 2em），不进入合同。
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";

export const MAX_INDENT = 6;
export const INDENT_STEP_EM = 2;

export type BlockAlign = "left" | "center" | "right" | "justify";
export const blockAligns: readonly BlockAlign[] = [
  "left",
  "center",
  "right",
  "justify",
];
export const blockAlignLabels: Record<BlockAlign, string> = {
  left: "左对齐",
  center: "居中",
  right: "右对齐",
  justify: "两端对齐",
};

/** 只有段落与标题携带块级排版 attrs；其他块（代码/列表/表格/引用）不适用。 */
const FORMATTABLE = new Set(["paragraph", "heading"]);

export function normalizeIndent(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return 0;
  return Math.min(MAX_INDENT, Math.max(0, value));
}

export function blockAlignOf(value: unknown): BlockAlign {
  return typeof value === "string" &&
    (blockAligns as readonly string[]).includes(value)
    ? (value as BlockAlign)
    : "left";
}

/** KDoc 表示：缺省值不落盘（align=left、indent=0 一律省略）。 */
export const indentAttr = (level: number) => (level > 0 ? level : null);
export const alignAttr = (align: BlockAlign) =>
  align === "left" ? null : align;

/**
 * 选区覆盖的文本区间。`Selection.from/to` 对 prosemirror-tables 的
 * CellSelection 只是 `ranges[0]`（头单元格的内容区间）——整行/整列/全表
 * 选择时必须逐个 range 处理，否则格式只落在最后一个（头）单元格。
 */
export function selectionRanges(
  state: EditorState,
): { from: number; to: number }[] {
  return state.selection.ranges.map((range) => ({
    from: range.$from.pos,
    to: range.$to.pos,
  }));
}

/** 对选区覆盖的每个段落/标题节点应用属性补丁；无变化时返回 null。 */
export function applyBlockFormat(
  state: EditorState,
  update: (node: ProseMirrorNode) => Record<string, unknown> | null,
): Transaction | null {
  const tr = state.tr;
  const seen = new Set<number>();
  let changed = false;
  for (const { from, to } of selectionRanges(state)) {
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (!FORMATTABLE.has(node.type.name)) return true;
      // 多 range 可能命中同一节点（相邻单元格的边界），只应用一次。
      if (seen.has(pos)) return false;
      seen.add(pos);
      const patch = update(node);
      if (patch && Object.keys(patch).length > 0) {
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...patch });
        changed = true;
      }
      return false;
    });
  }
  return changed ? tr : null;
}

/**
 * 选区当前的对齐档位（菜单按钮的选中态）。多块选区全部一致才返回该档位，
 * 混合时返回 null（不显示任何选中态）；没有可格式化块也返回 null。
 */
export function selectionAlign(state: EditorState): BlockAlign | null {
  const seen = new Set<number>();
  let align: BlockAlign | null = null;
  let mixed = false;
  for (const { from, to } of selectionRanges(state)) {
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (!FORMATTABLE.has(node.type.name)) return true;
      if (seen.has(pos)) return false;
      seen.add(pos);
      const current = blockAlignOf(node.attrs.align);
      if (align === null) align = current;
      else if (align !== current) mixed = true;
      return false;
    });
  }
  return mixed ? null : align;
}

/** 缩进 ±1 档，夹在 0..6；触顶/触底返回 null（Tab 于是回落到浏览器默认）。 */
export function changeIndent(
  state: EditorState,
  delta: number,
): Transaction | null {
  return applyBlockFormat(state, (node) => {
    const current = normalizeIndent(node.attrs.indent);
    const next = Math.min(MAX_INDENT, Math.max(0, current + delta));
    return next === current ? null : { indent: indentAttr(next) };
  });
}

export function setAlign(
  state: EditorState,
  align: BlockAlign,
): Transaction | null {
  return applyBlockFormat(state, (node) => {
    const current = blockAlignOf(node.attrs.align);
    return current === align ? null : { align: alignAttr(align) };
  });
}
