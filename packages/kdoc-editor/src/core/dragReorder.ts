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
import type { EditorState } from "@tiptap/pm/state";
import type { Slice } from "@tiptap/pm/model";

export interface DragBlockRange {
  from: number;
  to: number;
  /** 参与拖拽的顶层块数（UI 提示用）。 */
  blocks: number;
}

/**
 * 计算拖拽范围。anchorPos 是手柄所在块的起点；仅当当前选区把若干顶层块
 * 完整包住（selection.from ≤ 块 start 且 selection.to ≥ 块 end）且锚块在其中
 * 时，扩成多块范围——部分覆盖的块不搬，避免"看见一半拖走一半"。
 */
export function dragBlockRange(
  doc: EditorState["doc"],
  selectionFrom: number,
  selectionTo: number,
  anchorPos: number,
): DragBlockRange | null {
  const blocks: { start: number; end: number }[] = [];
  doc.forEach((node, offset) => {
    blocks.push({ start: offset, end: offset + node.nodeSize });
  });
  const anchor = blocks.find((b) => anchorPos >= b.start && anchorPos < b.end);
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
