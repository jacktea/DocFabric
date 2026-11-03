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

/** 对选区覆盖的每个段落/标题节点应用属性补丁；无变化时返回 null。 */
export function applyBlockFormat(
  state: EditorState,
  update: (node: ProseMirrorNode) => Record<string, unknown> | null,
): Transaction | null {
  const { from, to } = state.selection;
  const tr = state.tr;
  let changed = false;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!FORMATTABLE.has(node.type.name)) return true;
    const patch = update(node);
    if (patch && Object.keys(patch).length > 0) {
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...patch });
      changed = true;
    }
    return false;
  });
  return changed ? tr : null;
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
