// 块拖拽排序（P2-T027）。能力吸收自 air-editor 的 dragHandler.ts +
// drag-handle-plugin.ts，但实现收敛为最小可靠面：
// - 拖拽范围：handle 所在块为锚；当前选区若完整覆盖多个顶层块则整体随行
//   （air-editor 的 NodeRangeSelection 多块语义的简化版——只搬完整块）。
// - 载荷：view.dragging = { slice, move: true } 走 ProseMirror 原生移动
//   （同一事务 delete+insert，块 ID 随节点对象保留，undo 一步还原）。
// - 放行：handleDrop 只放行 view.dragging 存在的内部拖拽；外部文件/元素
//   拖放保持拦截（P2-T025 的安全边界不变）。
// 不吸收：air-editor 的 Yjs 位置映射（Phase 9 前,无协同）、floating-ui
// 定位手柄（DocFabric 手柄是 React 渲染）、elementsFromPoint 命中探测
// （原生 DnD 自带落点语义）。
import type { Editor } from "@tiptap/core";
import type { Slice } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { KdocStructureConstraint } from "@docfabric/kdoc-tiptap/permissions";
import {
  BLOCK_PERMISSION_MOVE_META,
  canMoveBlockAt,
  type BlockPermissionMoveMeta,
} from "./blockPermission.ts";
import { safeNodeAt } from "./blockRail.ts";
import { newBlockId } from "./extensions.ts";
import {
  canInsertNodesAt,
  NON_EMPTY_CONTAINER_PARENTS,
} from "./nestingPolicy.ts";

export interface DragBlockRange {
  from: number;
  to: number;
  /** 参与拖拽的同级块数（UI 提示用）。 */
  blocks: number;
}

/**
 * 计算任意深度容器内的同级拖拽范围。anchorPos 是手柄所在块的起点（或块内偏移）；
 * 仅当当前选区把同一父容器内若干同级块完整包住（selection.from ≤ 块 start 且
 * selection.to ≥ 块 end）且锚块在其中时，扩成多块范围——部分覆盖的块不搬，
 * 避免"看见一半拖走一半"。
 */
export function dragBlockRange(
  doc: EditorState["doc"],
  selectionFrom: number,
  selectionTo: number,
  anchorPos: number,
): DragBlockRange | null {
  const clamped = Math.max(0, Math.min(anchorPos, doc.content.size));
  const $anchor = doc.resolve(clamped);
  let containerDepth = $anchor.depth;
  const atPos = safeNodeAt(doc, clamped);
  if (!atPos || !atPos.isBlock || atPos.isText) {
    while (containerDepth > 0 && $anchor.node(containerDepth).isTextblock) {
      containerDepth -= 1;
    }
  }
  const parent = $anchor.node(containerDepth);
  const parentStart = containerDepth === 0 ? 0 : $anchor.start(containerDepth);

  const blocks: { start: number; end: number }[] = [];
  parent.forEach((node, offset) => {
    const start = parentStart + offset;
    blocks.push({ start, end: start + node.nodeSize });
  });
  const anchor = blocks.find((b) => clamped >= b.start && clamped < b.end);
  if (!anchor) return null;
  const fullyCovered = blocks.filter(
    (b) => selectionFrom <= b.start && selectionTo >= b.end,
  );
  const coveringAnchor =
    fullyCovered.length > 1 &&
    fullyCovered.some((b) => b.start === anchor.start && b.end === anchor.end);
  if (!coveringAnchor) return { from: anchor.start, to: anchor.end, blocks: 1 };
  const from = fullyCovered[0].start;
  const to = fullyCovered[fullyCovered.length - 1].end;
  return { from, to, blocks: fullyCovered.length };
}

/**
 * 规划任意深度内部块拖拽移动事务（纯逻辑，DOM-less 可测）：
 * - 拒绝拖回自身区间；
 * - 经 nestingPolicy 校验落点：禁止将包含 table 的块拖入 table、包含 tabs 的块拖入
 *   tabs，或拖放后导致结构容器深度超过 3；
 * - 若从容器拖出最后一个子块，在源容器原位保留带新 blockId 的空段落，保证 `block+` 不变。
 */
export function planBlockDragMove(
  state: EditorState,
  from: number,
  to: number,
  slice: Slice,
  dropPoint: number,
  paragraphId: () => string = newBlockId,
  structureConstraint?: KdocStructureConstraint,
): Transaction | null {
  if (from < 0 || to <= from || to > state.doc.content.size) return null;
  if (dropPoint >= from && dropPoint <= to) return null;
  if (slice.content.size === 0) return null;
  if (!canMoveBlockAt(state, from)) return null;
  if (
    !canInsertNodesAt(
      state,
      dropPoint,
      slice.content,
      undefined,
      structureConstraint,
      {
        source: "drop",
      },
    )
  ) {
    return null;
  }

  const $from = state.doc.resolve(from);
  const parent = $from.parent;
  const parentStart = $from.depth === 0 ? 0 : $from.start($from.depth);
  const parentEnd =
    $from.depth === 0 ? state.doc.content.size : $from.end($from.depth);
  const removesWholeParentContent =
    from === parentStart &&
    to === parentEnd &&
    NON_EMPTY_CONTAINER_PARENTS.has(parent.type.name);

  const sourceBlockIds: string[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (pos < from || pos + node.nodeSize > to || !node.isBlock) return true;
    const id = typeof node.attrs?.id === "string" ? node.attrs.id : "";
    if (id) sourceBlockIds.push(id);
    return false;
  });
  const sourceParentId =
    $from.depth > 0 && typeof parent.attrs?.id === "string"
      ? parent.attrs.id
      : null;
  const $drop = state.doc.resolve(
    Math.max(0, Math.min(dropPoint, state.doc.content.size)),
  );
  const targetParent = $drop.parent;
  const targetParentId =
    $drop.depth > 0 && typeof targetParent.attrs?.id === "string"
      ? targetParent.attrs.id
      : null;

  const tr = state.tr;
  if (dropPoint > to) {
    tr.replace(dropPoint, dropPoint, slice);
    if (removesWholeParentContent && state.schema.nodes.paragraph) {
      tr.replaceWith(
        from,
        to,
        state.schema.nodes.paragraph.create({ id: paragraphId() }),
      );
    } else {
      tr.delete(from, to);
    }
  } else {
    if (removesWholeParentContent && state.schema.nodes.paragraph) {
      tr.replaceWith(
        from,
        to,
        state.schema.nodes.paragraph.create({ id: paragraphId() }),
      );
    } else {
      tr.delete(from, to);
    }
    const mapped = tr.mapping.map(dropPoint);
    tr.replace(mapped, mapped, slice);
  }
  const moveMeta: BlockPermissionMoveMeta = {
    kind: "move",
    sourceBlockId: sourceBlockIds[0] ?? null,
    sourceBlockIds,
    sourceParentId,
    targetParentId,
    targetIndex: $drop.index(),
  };
  tr.setMeta(BLOCK_PERMISSION_MOVE_META, moveMeta);
  return tr;
}

/**
 * view.dragging 载荷：PM 的 Dragging 形状（slice/move）加上我们的源范围——
 * PM 原生 drop 的 move 分支是 deleteSelection()（面向"拖选区"语义），对自
 * 挂的块 slice 会删错范围；因此 handleDrop 里由我们按源范围自行执行
 * delete+insert（单事务，ID 随节点对象保留）。
 */
export interface BlockDragPayload {
  slice: Slice;
  move: true;
  from: number;
  to: number;
}

/**
 * 构造拖拽载荷并挂到事件上。返回 null 表示范围不可用（调用方不进入拖拽）。
 * setDragImage 仅在受信任事件里合法：合成事件（自动化/测试）会抛
 * InvalidStateError，捕获后不影响载荷挂载。
 */
export function beginBlockDrag(
  editor: Editor,
  range: DragBlockRange,
  event: DragEvent,
): BlockDragPayload | null {
  const slice = editor.state.doc.slice(range.from, range.to);
  const payload: BlockDragPayload = {
    slice,
    move: true,
    from: range.from,
    to: range.to,
  };
  editor.view.dragging = payload;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    // 内容不外泄（不写 text/uri-list 等可被外部消费的数据）。
    event.dataTransfer.setData("application/x-docfabric-blocks", "1");
    try {
      const dom = editor.view.nodeDOM(range.from);
      if (dom instanceof HTMLElement)
        event.dataTransfer.setDragImage(dom, 20, 12);
    } catch {
      // 合成事件（自动化/测试）：setDragImage 非法，载荷已挂载即可。
    }
  }
  return payload;
}

/** 拖拽结束清理（dragEnd/drop 后调用；PM 在成功 drop 后自行清空）。 */
export function endBlockDrag(editor: Editor): void {
  editor.view.dragging = null;
}
