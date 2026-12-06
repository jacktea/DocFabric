// 插入锚点纯逻辑（P2-T032 / P2-E07 自审 F5）。`+` 块菜单沿用顶层块锚点
// （selectionBlockPos）；斜杠插入改用"斜杠段落所在最近容器"——即选区所在
// 的最深文本块自身，这样列表项/单元格/callout 内的 `/` 插入落在原段落位置
// （同一父容器内替换），而不是越过容器挂到顶层块之后。
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";
import { NodeSelection, type EditorState } from "@tiptap/pm/state";

export interface BlockAnchor {
  /** 锚块起点（替换/插到其前或后都以它为基准）。 */
  pos: number;
  /** 锚块类型名（paragraph / heading / image …；depth 0 为 doc）。 */
  type: string;
}

export type BlockInsertPlacement = "replace" | "before" | "after";

function normalizePlacement(
  placement: boolean | BlockInsertPlacement,
): BlockInsertPlacement {
  if (placement === true) return "after";
  if (placement === false) return "replace";
  return placement;
}

/** 选区所在的最深块（文本块或原子块）自身，而非其顶层祖先。 */
export function selectionInsertAnchor($from: ResolvedPos): BlockAnchor {
  if ($from.depth === 0) return { pos: $from.pos, type: "doc" };
  return {
    pos: $from.before($from.depth),
    type: $from.node($from.depth).type.name,
  };
}

/**
 * 选区激活的精确块锚点（兼容 NodeSelection 与 TextSelection）：
 * - NodeSelection 选中块级原子节点或嵌套块时返回 `selection.from` 自身；
 * - 否则返回选区所在的最深块。
 */
export function activeBlockAnchor(state: EditorState): BlockAnchor {
  const sel = state.selection;
  if (sel instanceof NodeSelection && sel.node.isBlock) {
    return {
      pos: sel.from,
      type: sel.node.type.name,
    };
  }
  return selectionInsertAnchor(sel.$from);
}

/**
 * 插入范围：
 * - `"replace"`（默认 / `false`）：空段落原位替换（保持父容器不变），其余情况插到锚块之后；
 * - `"after"`（`true`）：即使是空段落也插到锚块之后（例如“在下方添加”）；
 * - `"before"`：插到锚块之前（例如“在上方添加”）。
 * 返回 `{from, to}`，调用方直接交给 `replaceWith` / `insertContentAt`。
 */
export function insertRangeAt(
  doc: ProseMirrorNode,
  pos: number,
  placement: boolean | BlockInsertPlacement = false,
): { from: number; to: number } {
  const mode = normalizePlacement(placement);
  if (mode === "before") {
    const clamped = Math.max(0, Math.min(pos, doc.content.size));
    return { from: clamped, to: clamped };
  }
  const node = doc.nodeAt(pos);
  if (!node) return { from: pos, to: pos };
  const replace =
    mode === "replace" &&
    node.type.name === "paragraph" &&
    node.content.size === 0;
  const after = pos + node.nodeSize;
  return replace ? { from: pos, to: after } : { from: after, to: after };
}

export interface SlashInsertTarget {
  anchor: BlockAnchor;
  /** 斜杠段落的内容区间（含 "/" 与查询串）；空段落为 null。 */
  textRange: { from: number; to: number } | null;
}

/**
 * 斜杠插入目标：锚点取斜杠段落自身，同时给出需要清空的斜杠文本区间。
 * 清空斜杠文本后段落变空，insertRangeAt 会原位替换——斜杠文本不会残留。
 */
export function slashInsertTarget(
  doc: ProseMirrorNode,
  $from: ResolvedPos,
): SlashInsertTarget {
  const anchor = selectionInsertAnchor($from);
  const node = doc.nodeAt(anchor.pos);
  const textRange =
    node?.type.name === "paragraph" && node.content.size > 0
      ? { from: anchor.pos + 1, to: anchor.pos + node.nodeSize - 1 }
      : null;
  return { anchor, textRange };
}
