// 容器内子块轨测量、可见性守卫与内外双轨防碰撞几何纯逻辑（P2-T128）。
// 独立于 React Chrome，供 NestedBlockHandles 与无 DOM 单元测试直接验证。

import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, type EditorState } from "@tiptap/pm/state";
import {
  HANDLE_SIZE,
  measureBlock,
  safeNodeAt,
  sameBlock,
  type BlockBox,
} from "./blockRail.ts";
import { isEmptyParagraphBlock } from "./blockMenu.ts";
import { isDomNodeVisibleInEditor } from "./domVisibility.ts";
import { EXPANDED_INNER_CONTAINERS } from "./nestingPolicy.ts";

export interface NestedBlockBox extends BlockBox {
  depth: number;
  containerType: string;
  inTableCell: boolean;
  inSecondaryColumn?: boolean;
  inFirstTableCol?: boolean;
  tableLeft?: number;
  cellLeft?: number;
}

export interface OuterHandlePlacement {
  top: number;
  left: number;
  hidden: boolean;
  raised: boolean;
}

export interface InnerHandlePlacement {
  top: number;
  left: number;
  compact: boolean;
  raised?: boolean;
}

export interface MidHandlePlacement extends InnerHandlePlacement {
  pos: number;
}

export interface DualTrackPlacement {
  outer: OuterHandlePlacement | null;
  mid: MidHandlePlacement[];
  inner: InnerHandlePlacement | null;
}

/** 内部操作时句柄需保持常驻显示的容器块类型集合。 */
export const CONTAINER_HANDLE_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "columns",
  "details",
  "tabs",
  "callout",
  "steps",
  "table",
  "blockquote",
  "bulletList",
  "orderedList",
  "taskList",
]);

/** 判断节点类型是否为容器类块（在其内部操作时，容器块手柄保持常驻显示）。 */
export function isContainerHandleBlockType(
  typeName: string | null | undefined,
): boolean {
  return !!typeName && CONTAINER_HANDLE_BLOCK_TYPES.has(typeName);
}

/**
 * 收集当前选区所处的所有嵌套容器块位置（按从外到内 `depth >= 2` 顺序），
 * 排除已作为外层/内层主轨道显示的块位置，用于嵌套表格等中间容器的手柄显示。
 */
export function selectionAncestorContainerPositions(
  state: EditorState,
  excludePositions?: ReadonlySet<number>,
): number[] {
  const { $from } = state.selection;
  const positions: number[] = [];
  for (let d = 2; d <= $from.depth; d += 1) {
    const node = $from.node(d);
    if (!CONTAINER_HANDLE_BLOCK_TYPES.has(node.type.name)) continue;
    const pos = $from.before(d);
    if (excludePositions?.has(pos)) continue;
    if (!positions.includes(pos)) positions.push(pos);
  }
  return positions;
}

/** 测量嵌套容器块的几何信息（复用 `measureBlock` 并检查当前是否在舞台内可见）。 */
export function measureContainerBlock(
  editor: Editor,
  page: HTMLElement,
  pos: number,
): NestedBlockBox | null {
  if (pos < 0 || pos >= editor.state.doc.content.size) return null;
  const node = safeNodeAt(editor.state.doc, pos);
  if (!node || !CONTAINER_HANDLE_BLOCK_TYPES.has(node.type.name)) return null;
  let $pos;
  try {
    $pos = editor.state.doc.resolve(pos);
  } catch {
    return null;
  }
  if ($pos.depth < 1) return null;
  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement) || !isElementVisibleInStage(dom, page)) {
    return null;
  }
  const box = measureBlock(editor, page, pos);
  if (!box) return null;
  return {
    ...box,
    depth: $pos.depth + 1,
    containerType: $pos.parent.type.name,
    inTableCell:
      $pos.parent.type.name === "tableCell" ||
      $pos.parent.type.name === "tableHeader",
  };
}

/** 比较两份嵌套容器列表是否几何一致。 */
export function sameNestedBlockList(
  a: readonly NestedBlockBox[],
  b: readonly NestedBlockBox[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!sameNestedBlock(a[i]!, b[i]!)) return false;
  }
  return true;
}

/**
 * 判断编辑器内 DOM 元素当前是否真实展开且可见（收口复用 `isDomNodeVisibleInEditor`）。
 */
export function isElementVisibleInStage(
  el: HTMLElement | null | undefined,
  stage: HTMLElement | null | undefined,
): boolean {
  return isDomNodeVisibleInEditor(el, stage);
}

function isExpandedContainerForNode(
  parentType: string,
  nodeType: string,
): boolean {
  return (
    EXPANDED_INNER_CONTAINERS.has(parentType) ||
    ((parentType === "listItem" || parentType === "taskItem") &&
      nodeType === "table")
  );
}

/** 获取当前选区所处展开容器内部最深子块的位置（不在展开容器内则返回 null）。 */
export function selectionSubBlockPos(state: EditorState): number | null {
  const { selection, doc } = state;
  if (selection instanceof NodeSelection && selection.node.isBlock) {
    const $pos = doc.resolve(selection.from);
    if (
      $pos.depth > 0 &&
      isExpandedContainerForNode(
        $pos.parent.type.name,
        selection.node.type.name,
      )
    ) {
      return selection.from;
    }
    return null;
  }

  const { $from } = selection;
  for (let d = $from.depth; d >= 1; d -= 1) {
    const parentType = $from.node(d - 1).type.name;
    const nodeType = $from.node(d).type.name;
    if (isExpandedContainerForNode(parentType, nodeType)) {
      return $from.before(d);
    }
  }
  return null;
}

/** 测量位于展开容器内部指定 `pos` 的子块盒模型（不可见时返回 null）。 */
export function measureNestedSubBlock(
  editor: Editor,
  page: HTMLElement,
  pos: number,
): NestedBlockBox | null {
  const node = safeNodeAt(editor.state.doc, pos);
  if (!node) return null;
  const $pos = editor.state.doc.resolve(pos);
  if ($pos.depth === 0) return null;
  const containerType = $pos.parent.type.name;
  if (!isExpandedContainerForNode(containerType, node.type.name)) return null;

  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement) || !isElementVisibleInStage(dom, page)) {
    return null;
  }

  const inTableCell =
    containerType === "tableCell" || containerType === "tableHeader";
  const inSecondaryColumn =
    containerType === "column" &&
    $pos.depth >= 2 &&
    $pos.index($pos.depth - 2) > 0;
  let inFirstTableCol: boolean | undefined;
  let tableLeft: number | undefined;
  let cellLeft: number | undefined;

  if (inTableCell) {
    const pageRect = page.getBoundingClientRect();
    const cellDom = dom.closest("td, th");
    const tableDom = dom.closest("table");
    const scrollWrapper = tableDom?.closest(
      ".kdoc-table-scroll, .tableWrapper",
    );
    const scrollRect = scrollWrapper?.getBoundingClientRect();
    if (tableDom) {
      const tableRect = tableDom.getBoundingClientRect();
      const visibleLeft =
        scrollRect && scrollRect.width > 0
          ? Math.max(tableRect.left, scrollRect.left)
          : tableRect.left;
      if (scrollRect && scrollRect.width > 0 && pageRect.width > 0) {
        const domRect = dom.getBoundingClientRect();
        if (
          domRect.right <= scrollRect.left + 2 ||
          domRect.left >= scrollRect.right - 2
        ) {
          return null;
        }
      }
      if (pageRect.width > 0 || tableRect.width > 0) {
        tableLeft = visibleLeft - pageRect.left;
      }
      if (cellDom && tableRect.width > 0) {
        const cellRect = cellDom.getBoundingClientRect();
        inFirstTableCol = cellRect.left <= visibleLeft + 4;
        if (pageRect.width > 0 || cellRect.width > 0) {
          cellLeft = cellRect.left - pageRect.left;
        }
      } else if ($pos.depth >= 2) {
        inFirstTableCol = $pos.index($pos.depth - 2) === 0;
      }
    }
  }

  const base = measureBlock(editor, page, pos);
  if (!base) return null;
  return {
    ...base,
    depth: $pos.depth,
    containerType,
    inTableCell,
    ...(inSecondaryColumn ? { inSecondaryColumn: true } : {}),
    ...(inFirstTableCol !== undefined ? { inFirstTableCol } : {}),
    ...(tableLeft !== undefined ? { tableLeft } : {}),
    ...(cellLeft !== undefined ? { cellLeft } : {}),
  };
}

export function sameNestedBlock(
  a: NestedBlockBox | null,
  b: NestedBlockBox | null,
): boolean {
  return (
    a === b ||
    (!!a &&
      !!b &&
      sameBlock(a, b) &&
      a.depth === b.depth &&
      a.containerType === b.containerType &&
      a.inTableCell === b.inTableCell &&
      a.inSecondaryColumn === b.inSecondaryColumn &&
      a.inFirstTableCol === b.inFirstTableCol &&
      a.tableLeft === b.tableLeft &&
      a.cellLeft === b.cellLeft)
  );
}

/**
 * 按鼠标坐标定位展开容器内最深可见子块。
 * 优先级：最深容器嵌套层级（depth 最大）→ 垂直距离最近 → 包围盒面积最小；
 * 同时对子块左缘左侧留出 44px 水平走廊，避免指针滑向左缘手柄时丢失命中。
 */
export function nestedSubBlockPosAtPoint(
  editor: Editor,
  page: HTMLElement,
  clientX: number,
  clientY: number,
  target?: EventTarget | null,
): number | null {
  if (!editor.view.dom.isConnected || !page.isConnected) return null;
  if (target instanceof HTMLElement) {
    if (
      target.closest(
        ".kdoc-details-summary, .kdoc-tabs-bar, .kdoc-callout-title, .kdoc-columns-resizer",
      )
    ) {
      return null;
    }
  }

  let best: { pos: number; depth: number; dy: number; area: number } | null =
    null;

  editor.state.doc.descendants((_node, pos) => {
    const $pos = editor.state.doc.resolve(pos);
    if ($pos.depth === 0) return true;
    const parentType = $pos.parent.type.name;
    if (!isExpandedContainerForNode(parentType, _node.type.name)) {
      // 检查是否整个分支不可见（例如未激活 tab 或折叠 details），提前剪枝
      if (
        $pos.node($pos.depth).type.name === "details" ||
        $pos.node($pos.depth).type.name === "tab"
      ) {
        const containerDom = editor.view.nodeDOM(pos);
        if (
          containerDom instanceof HTMLElement &&
          !isElementVisibleInStage(containerDom, page)
        ) {
          return false;
        }
      }
      return true;
    }

    const dom = editor.view.nodeDOM(pos);
    if (!(dom instanceof HTMLElement) || !isElementVisibleInStage(dom, page)) {
      return false;
    }

    const rect = dom.getBoundingClientRect();
    let leftBoundary = rect.left - 44;
    let rightBoundary = rect.right + 12;
    let topBoundary = rect.top - 14;
    let bottomBoundary = rect.bottom + 14;

    if (parentType === "column") {
      const colDom = dom.closest(".kdoc-column");
      if (colDom) {
        const colRect = colDom.getBoundingClientRect();
        const colIndex = $pos.depth >= 2 ? $pos.index($pos.depth - 2) : 0;
        leftBoundary =
          colIndex > 0
            ? Math.max(rect.left - 14, colRect.left - 6)
            : leftBoundary;
        rightBoundary = colRect.width > 0 ? colRect.right + 6 : rightBoundary;
      }
    }

    if (parentType === "tableCell" || parentType === "tableHeader") {
      const cellDom = dom.closest("td, th");
      const tableDom = dom.closest("table");
      if (cellDom && tableDom) {
        const tableRect = tableDom.getBoundingClientRect();
        const scrollWrapper = tableDom.closest(
          ".kdoc-table-scroll, .tableWrapper",
        );
        const scrollRect = scrollWrapper?.getBoundingClientRect();
        const visibleLeft =
          scrollRect && scrollRect.width > 0
            ? Math.max(tableRect.left, scrollRect.left)
            : tableRect.left;
        const cellRect = cellDom.getBoundingClientRect();
        // 非首列（第 2 列及之后）单元格不悬浮表内手柄，避免跨列边界遮挡单元格点击与列宽调整；
        // 跳过其子块候选后，嵌套表格仍可由外层 table 节点在表左上角提供 `[表格+6点]` 手柄。
        if (cellRect.left > visibleLeft + 4) {
          return true;
        }
        // 首列单元格手柄位于表格左外侧 `tableLeft - 26`（宽度 24~40px，左缘可达 `visibleLeft - 66`）；
        // 必须将左侧走廊延展至 `visibleLeft - 72` 并以单元格垂直边界为界，防止指针移向手柄时
        // 半途掉出走廊并跳变到外层表格手柄。
        leftBoundary = Math.min(leftBoundary, visibleLeft - 72);
        topBoundary = cellRect.top;
        bottomBoundary = cellRect.bottom;
      }
    }

    const inCorridorX = clientX >= leftBoundary && clientX <= rightBoundary;
    if (!inCorridorX) return true;
    if (clientY < topBoundary || clientY > bottomBoundary) return true;

    const dy =
      clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0;

    const area = Math.max(1, rect.width * rect.height);
    if (
      !best ||
      $pos.depth > best.depth ||
      ($pos.depth === best.depth && dy < best.dy) ||
      ($pos.depth === best.depth && dy === best.dy && area < best.area)
    ) {
      best = { pos, depth: $pos.depth, dy, area };
    }
    return true;
  });

  return best ? (best as { pos: number }).pos : null;
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function rectsOverlapOrClose(a: Rect, b: Rect, gap = 4): boolean {
  return !(
    a.right + gap <= b.left ||
    b.right + gap <= a.left ||
    a.bottom + gap <= b.top ||
    b.bottom + gap <= a.top
  );
}

function estimateHandleWidth(node: ProseMirrorNode | null): number {
  return isEmptyParagraphBlock(node) ? HANDLE_SIZE : 40;
}

/**
 * 纯几何计算：外层容器手柄与内层子块手柄的坐标及防碰撞避让。
 * - `.block-handle` CSS 使用 `transform: translateX(-100%)`，`left` 表示手柄右缘坐标；
 * - 当外层为表格且内部单元格子块手柄激活时，外层表格手柄自动上提至导轨上方；
 * - 若外层手柄与内层手柄包围盒依然发生交集或间距不足，外层自动让位或上提，
 *   但外层菜单正处于打开状态（`activeLayer === "outer"`）时保留外层不隐藏。
 */
export function computeDualTrackHandlePositions(params: {
  outerBox: BlockBox | null;
  outerNode: ProseMirrorNode | null;
  midBoxes?: readonly {
    box: NestedBlockBox;
    node: ProseMirrorNode | null;
  }[];
  innerBox: NestedBlockBox | null;
  innerNode: ProseMirrorNode | null;
  activeLayer?: "outer" | "mid" | "inner" | null;
}): DualTrackPlacement {
  const {
    outerBox,
    outerNode,
    midBoxes = [],
    innerBox,
    innerNode,
    activeLayer = null,
  } = params;

  const outerWidth = estimateHandleWidth(outerNode);
  const innerWidth = estimateHandleWidth(innerNode);

  let outer: OuterHandlePlacement | null = null;
  if (outerBox && outerNode) {
    const isTable = outerNode.type.name === "table";
    if (isTable) {
      // 表格外置 [表格+6点] 手柄锚定在行列导轨左上角外侧（不占据第 1 行正文左侧），
      // 与 -24px 行/列加号圆点保持安全间距。
      const innerTopBound = innerBox
        ? innerBox.top + innerBox.line - HANDLE_SIZE / 2 - HANDLE_SIZE - 4
        : Number.POSITIVE_INFINITY;
      outer = {
        top: Math.min(outerBox.top - HANDLE_SIZE - 10, innerTopBound),
        left: outerBox.left - 10,
        hidden: false,
        raised: true,
      };
    } else {
      outer = {
        top: outerBox.top + outerBox.line - HANDLE_SIZE / 2,
        left: outerBox.left - 8,
        hidden: false,
        raised: false,
      };
    }
  }

  let inner: InnerHandlePlacement | null = null;
  if (innerBox && innerNode) {
    if (innerNode.type.name === "table") {
      // 嵌套表格的外置 [表格+6点] 手柄同样锚定在行列导轨左上角外侧。
      inner = {
        top: innerBox.top - HANDLE_SIZE - 10,
        left: innerBox.left - 10,
        compact: true,
        raised: true,
      };
    } else if (innerBox.inTableCell) {
      // 第 1 列（含水平滚动后贴左缘的首个可见列）锚定在表格左侧 `tableLeft - 26`，避让行插入圆点；
      // 其余列锚定在左侧相邻单元格内（`cellLeft - 8`），与列分隔线及 `column-resize-handle`
      // （`[cellLeft - 4, cellLeft + 4]`）保持至少 4px 净空，绝不覆盖列宽拖拽热区。
      const left =
        innerBox.inFirstTableCol && typeof innerBox.tableLeft === "number"
          ? Math.max(innerWidth, innerBox.tableLeft - 26)
          : innerBox.inFirstTableCol === false &&
              typeof innerBox.cellLeft === "number"
            ? Math.max(innerWidth, innerBox.cellLeft - 8)
            : innerBox.left - 4;
      inner = {
        top: innerBox.top + innerBox.line - HANDLE_SIZE / 2,
        left,
        compact: true,
      };
    } else if (innerBox.inSecondaryColumn) {
      inner = {
        top: innerBox.top + innerBox.line - HANDLE_SIZE / 2,
        left: innerBox.left - 2,
        compact: true,
      };
    } else {
      inner = {
        top: innerBox.top + innerBox.line - HANDLE_SIZE / 2,
        left: innerBox.left - 6,
        compact: false,
      };
    }
  }

  const placedRects: Rect[] = [];
  if (inner) {
    placedRects.push({
      left: inner.left - innerWidth,
      top: inner.top,
      right: inner.left,
      bottom: inner.top + HANDLE_SIZE,
    });
  }

  // 自内向外排布中间层容器手柄（例如嵌套表格的 [田 ::] 与中间 callout/details 容器），
  // 若与更内层句柄包围盒重叠则向上提位，确保各级容器手柄同时可见且不遮挡。
  const midReversed: MidHandlePlacement[] = [];
  for (let i = midBoxes.length - 1; i >= 0; i -= 1) {
    const item = midBoxes[i]!;
    if (!item.node) continue;
    const width = estimateHandleWidth(item.node);
    const isTable = item.node.type.name === "table";
    let placement: MidHandlePlacement = isTable
      ? {
          pos: item.box.pos,
          top: item.box.top - HANDLE_SIZE - 10,
          left: item.box.left - 10,
          compact: true,
          raised: true,
        }
      : {
          pos: item.box.pos,
          top: item.box.top + item.box.line - HANDLE_SIZE / 2,
          left: item.box.left - 6,
          compact: true,
        };
    const makeRect = (top: number): Rect => ({
      left: placement.left - width,
      top,
      right: placement.left,
      bottom: top + HANDLE_SIZE,
    });
    const blocking = placedRects.filter((rect) =>
      rectsOverlapOrClose(makeRect(placement.top), rect, 4),
    );
    if (blocking.length > 0) {
      const raisedTop = Math.min(
        ...blocking.map((rect) => rect.top - HANDLE_SIZE - 4),
      );
      placement = { ...placement, top: raisedTop, raised: true };
    }
    placedRects.push(makeRect(placement.top));
    midReversed.push(placement);
  }
  const mid = midReversed.reverse();

  if (outer && outerBox && outerNode && placedRects.length > 0) {
    const outerRect = (top: number, left: number): Rect => ({
      left: left - outerWidth,
      top,
      right: left,
      bottom: top + HANDLE_SIZE,
    });
    const blocking = placedRects.filter((rect) =>
      rectsOverlapOrClose(outerRect(outer!.top, outer!.left), rect, 4),
    );
    if (blocking.length > 0) {
      const raisedTop = Math.min(
        outerBox.top - HANDLE_SIZE - 6,
        ...blocking.map((rect) => rect.top - HANDLE_SIZE - 4),
      );
      const stillBlocked = placedRects.some((rect) =>
        rectsOverlapOrClose(outerRect(raisedTop, outer!.left), rect, 4),
      );
      if (
        !stillBlocked ||
        activeLayer === "outer" ||
        isContainerHandleBlockType(outerNode.type.name)
      ) {
        const finalTop = stillBlocked
          ? Math.min(...placedRects.map((rect) => rect.top)) - HANDLE_SIZE - 4
          : raisedTop;
        outer = { ...outer, top: finalTop, raised: true };
      } else {
        outer = { ...outer, hidden: true };
      }
    }
  }

  return { outer, mid, inner };
}
