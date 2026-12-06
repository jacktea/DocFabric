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
  inFirstTableCol?: boolean;
  tableLeft?: number;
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

export interface DualTrackPlacement {
  outer: OuterHandlePlacement | null;
  inner: InnerHandlePlacement | null;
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

/** 获取当前选区所处展开容器内部最深子块的位置（不在展开容器内则返回 null）。 */
export function selectionSubBlockPos(state: EditorState): number | null {
  const { selection, doc } = state;
  if (selection instanceof NodeSelection && selection.node.isBlock) {
    const $pos = doc.resolve(selection.from);
    if (
      $pos.depth > 0 &&
      EXPANDED_INNER_CONTAINERS.has($pos.parent.type.name)
    ) {
      return selection.from;
    }
    return null;
  }

  const { $from } = selection;
  for (let d = $from.depth; d >= 1; d -= 1) {
    const parentType = $from.node(d - 1).type.name;
    if (EXPANDED_INNER_CONTAINERS.has(parentType)) {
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
  if (!EXPANDED_INNER_CONTAINERS.has(containerType)) return null;

  const dom = editor.view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement) || !isElementVisibleInStage(dom, page)) {
    return null;
  }

  const inTableCell =
    containerType === "tableCell" || containerType === "tableHeader";
  let inFirstTableCol: boolean | undefined;
  let tableLeft: number | undefined;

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
    ...(inFirstTableCol !== undefined ? { inFirstTableCol } : {}),
    ...(tableLeft !== undefined ? { tableLeft } : {}),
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
      a.inTableCell === b.inTableCell)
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
        ".kdoc-details-summary, .kdoc-tabs-bar, .kdoc-callout-title",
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
    if (!EXPANDED_INNER_CONTAINERS.has(parentType)) {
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
    const inCorridorX = clientX >= rect.left - 44 && clientX <= rect.right + 12;
    if (!inCorridorX) return true;

    const dy =
      clientY < rect.top
        ? rect.top - clientY
        : clientY > rect.bottom
          ? clientY - rect.bottom
          : 0;
    if (dy > 14) return true;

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
  innerBox: NestedBlockBox | null;
  innerNode: ProseMirrorNode | null;
  activeLayer?: "outer" | "inner" | null;
}): DualTrackPlacement {
  const {
    outerBox,
    outerNode,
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
      const left =
        innerBox.inFirstTableCol && typeof innerBox.tableLeft === "number"
          ? Math.max(20, innerBox.tableLeft - 26)
          : innerBox.left - 4;
      inner = {
        top: innerBox.top + innerBox.line - HANDLE_SIZE / 2,
        left,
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

  if (outer && inner && outerBox && outerNode) {
    const outerRect = (top: number, left: number): Rect => ({
      left: left - outerWidth,
      top,
      right: left,
      bottom: top + HANDLE_SIZE,
    });
    const innerRect: Rect = {
      left: inner.left - innerWidth,
      top: inner.top,
      right: inner.left,
      bottom: inner.top + HANDLE_SIZE,
    };

    const raisedTop = Math.min(
      outerBox.top - HANDLE_SIZE - 6,
      inner.top - HANDLE_SIZE - 4,
    );

    if (rectsOverlapOrClose(outerRect(outer.top, outer.left), innerRect, 4)) {
      if (
        !rectsOverlapOrClose(outerRect(raisedTop, outer.left), innerRect, 4)
      ) {
        outer = { ...outer, top: raisedTop, raised: true };
      } else if (activeLayer !== "outer") {
        outer = { ...outer, hidden: true };
      }
    }
  }

  return { outer, inner };
}
