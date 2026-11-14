// 持久化列宽拖拽（P2-T031）。prosemirror-tables 的 columnResizing 被显式
// 排除：其 colwidth 数组允许 null 项（KDoc 合同只接受已解析整数数组）且
// 拖拽路径每帧写事务（undo 碎片）。这里手写 pointer 拖拽，与 P2-T030 图片
// 缩放同一口径：
// - 拖拽期只改 DOM 预览（不进事务），pointercancel/Escape 丢弃并还原；
// - pointerup 一次性把 colwidth 写进所有覆盖目标列的单元格（一个事务 =
//   undo 一步）；
// - 多跨列单元格的其他跨列项保留既有已解析值，缺项用拖拽起点的 DOM 实测
//   宽度取整填充——KDoc colwidth 不允许 null 项，编辑器永远写出已解析数组；
// - 手柄只在真实列边界渲染（PM 同款判定：右邻格不是本格、上方不是 rowspan
//   延续），只在可编辑态可交互（只读态 CSS 隐藏 + pointer 守卫双保险）。
// 列宽数值域与合同一致：拖拽夹紧 70..2000 整数（下限对齐单元格 CSS
// min-width 的视觉下限，合同仍 1..2000，同 P2-T030 的 UX 取舍口径）。
import { Plugin, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { TableMap, findTable } from "@tiptap/pm/tables";
import {
  clampDragWidth,
  isContractWidth,
  isResolvedColwidth,
} from "./tableDisplay.ts";

/** 拖拽起点逐列宽度的兜底值：表格 DOM 宽度 / 列数，四舍五入后夹紧。 */
const fallbackColumnWidth = (tableWidth: number, columns: number): number =>
  clampDragWidth(tableWidth / Math.max(1, columns));

/** 列宽拖拽手柄装饰：每张表的真实列边界一枚（state → DecorationSet 纯函数）。 */
export const buildHandleDecorations = (state: EditorState): DecorationSet => {
  const decorations: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name !== "table") return false;
    const map = TableMap.get(node);
    const start = pos + 1;
    for (let row = 0; row < map.height; row++) {
      for (let col = 0; col < map.width; col++) {
        const index = row * map.width + col;
        // 真实边界：右邻槽属于另一格（或已是最后一列），且上方槽不是
        // rowspan 延续的同格——只有这种格子右缘才是可拖拽的列边界。
        if (col < map.width - 1 && map.map[index] === map.map[index + 1])
          continue;
        if (row > 0 && map.map[index] === map.map[index - map.width]) continue;
        const cellPos = map.map[index];
        const cellNode = node.nodeAt(cellPos);
        if (!cellNode) continue;
        const dom = document.createElement("div");
        dom.className = "column-resize-handle";
        dom.setAttribute("data-column", String(col));
        if (col === map.width - 1) {
          dom.setAttribute("data-last-column", "true");
        }
        decorations.push(
          Decoration.widget(start + cellPos + cellNode.nodeSize - 1, dom),
        );
      }
    }
    return false;
  });
  return decorations.length
    ? DecorationSet.create(state.doc, decorations)
    : DecorationSet.empty;
};

interface CellWrite {
  /** 单元格节点绝对位置（nodeAt 可达）。 */
  pos: number;
  /** 目标列在本格 colwidth 数组中的下标。 */
  entryIndex: number;
  /** 其他跨列项的既有值/实测值（拖拽中不变）。 */
  otherEntries: number[];
}

interface CellDOMSnapshot {
  dom: HTMLElement;
  originalStyle: string;
}

/** prosemirror-view 的 DOMObserver 句柄（类型未公开，仅用 stop/start）。 */
interface DomObserverHandle {
  stop(): void;
  start(): void;
}

/**
 * 拖拽预览期间暂停 ProseMirror 的 DOMObserver。
 *
 * prosemirror-view 把内容区内的任何 attribute mutation（包括本模块为实时预览
 * 写入的 style）当作潜在 DOM 变更：`registerMutation` 会返回受影响范围，
 * `flush` 随后 `updateState(view.state)` 按文档重建表格 DOM，内联宽度被抹掉，
 * 于是"只有上方导轨在变、表格列宽要等松手才变"。拖拽期间用户不可能输入，
 * 暂停观察是安全的；结束（提交 / Escape / pointercancel）时恢复。
 */
const pauseDomObserver = (view: EditorView): DomObserverHandle | null => {
  const observer = (view as unknown as { domObserver?: DomObserverHandle })
    .domObserver;
  if (!observer) return null;
  observer.stop();
  return observer;
};

interface ColumnDrag {
  view: EditorView;
  handle: HTMLElement;
  pointerId: number;
  column: number;
  startX: number;
  startColWidth: number;
  startTableWidth: number;
  tableDom: HTMLTableElement;
  originalTableStyle: string;
  measuredColWidths: number[];
  writes: CellWrite[];
  cellSnapshots: CellDOMSnapshot[];
  domObserver: DomObserverHandle | null;
  priorBodyCursor: string;
  onMove: (event: PointerEvent) => void;
  onUp: (event: PointerEvent) => void;
  onKey: (event: KeyboardEvent) => void;
}

interface ColumnHighlight {
  tableDom: HTMLTableElement;
  column: number;
}

let activeDrag: ColumnDrag | null = null;
let activeHighlight: ColumnHighlight | null = null;

/** 读取调整手柄所属的表格节点与列下标。 */
const readHandleColumn = (
  handle: HTMLElement,
): { tableDom: HTMLTableElement; column: number } | null => {
  const tableDom = handle.closest("table");
  if (!(tableDom instanceof HTMLTableElement)) return null;
  const raw = handle.getAttribute("data-column");
  if (raw === null) return null;
  const column = parseInt(raw, 10);
  if (!Number.isInteger(column) || column < 0) return null;
  return { tableDom, column };
};

/** 筛选直接属于目标表格（排除嵌套表格）且列下标匹配的调整手柄。 */
const getColumnHandles = (
  tableDom: HTMLTableElement,
  column: number,
): HTMLElement[] => {
  const matches: HTMLElement[] = [];
  const nodes = tableDom.querySelectorAll(
    `.column-resize-handle[data-column="${column}"]`,
  );
  for (const node of nodes) {
    if (node instanceof HTMLElement && node.closest("table") === tableDom) {
      matches.push(node);
    }
  }
  return matches;
};

/** 清除当前表格列的整列高亮与拖拽状态属性。 */
export const clearColumnHighlight = (): void => {
  if (!activeHighlight) return;
  for (const handle of getColumnHandles(
    activeHighlight.tableDom,
    activeHighlight.column,
  )) {
    handle.removeAttribute("data-column-active");
    handle.removeAttribute("data-resizing");
  }
  activeHighlight = null;
};

/**
 * 点亮同一列所有单元格右缘的调整手柄（hover 或拖拽中）。
 * 手柄属于 ProseMirror WidgetViewDesc，其 ignoreMutation 会忽略属性变更，
 * 不会触发 DOMObserver 重绘表格。
 */
export const setColumnHighlight = (
  tableDom: HTMLTableElement,
  column: number,
  dragging = false,
): void => {
  if (
    activeHighlight &&
    (activeHighlight.tableDom !== tableDom || activeHighlight.column !== column)
  ) {
    clearColumnHighlight();
  }
  activeHighlight = { tableDom, column };
  for (const handle of getColumnHandles(tableDom, column)) {
    handle.setAttribute("data-column-active", "true");
    if (dragging) {
      handle.setAttribute("data-resizing", "true");
    } else {
      handle.removeAttribute("data-resizing");
    }
  }
};

const removeListeners = (drag: ColumnDrag) => {
  try {
    drag.handle.releasePointerCapture(drag.pointerId);
  } catch {
    // 忽略环境不支持或已释放的异常
  }
  window.removeEventListener("pointermove", drag.onMove);
  window.removeEventListener("pointerup", drag.onUp);
  window.removeEventListener("pointercancel", drag.onUp);
  window.removeEventListener("keydown", drag.onKey);
  if (typeof document !== "undefined" && document.body) {
    document.body.style.cursor = drag.priorBodyCursor;
  }
  clearColumnHighlight();
};

export const getCellDOM = (
  view: EditorView,
  pos: number,
): HTMLElement | null => {
  const nodeDom = view.nodeDOM(pos);
  if (nodeDom instanceof HTMLElement) {
    return nodeDom.tagName === "TD" || nodeDom.tagName === "TH"
      ? nodeDom
      : (nodeDom.closest("td, th") ?? null);
  }
  try {
    const domAt = view.domAtPos(pos + 1);
    const el =
      domAt.node instanceof HTMLElement ? domAt.node : domAt.node.parentElement;
    return el?.closest("td, th") ?? null;
  } catch {
    return null;
  }
};

/**
 * 拖拽期实时预览：直接更新受影响单元格的 DOM 宽度（不进事务）。
 *
 * 不修改 `<table>` 自身的宽度：列的定宽以 style 写在单元格上，`table-layout:
 * fixed` 会把剩余宽度按比例分给其余列——这与 pointerup 提交 colwidth 后的
 * 最终布局一致（拖宽一列 = 其余列变窄，表格总宽不变）。旧实现同时放大 table
 * 宽度，预览与提交后的布局不一致，松手时整张表会跳一下。
 */
const previewWidth = (drag: ColumnDrag, newColWidth: number) => {
  for (const write of drag.writes) {
    const dom = getCellDOM(drag.view, write.pos);
    if (!(dom instanceof HTMLElement)) continue;
    const total =
      write.otherEntries.reduce((sum, entry) => sum + entry, 0) + newColWidth;
    dom.style.width = `${total}px`;
    dom.style.minWidth = `${total}px`;
  }

  // 通知 TableInsertGuide 等外部组件重算导轨位置
  window.dispatchEvent(new CustomEvent("table-column-resizing"));
};

/** 丢弃预览：还原拖拽前 table 与全部单元格的内联样式。 */
const discardPreview = (drag: ColumnDrag) => {
  if (drag.originalTableStyle) {
    drag.tableDom.setAttribute("style", drag.originalTableStyle);
  } else {
    drag.tableDom.removeAttribute("style");
  }
  for (const snap of drag.cellSnapshots) {
    if (snap.originalStyle) {
      snap.dom.setAttribute("style", snap.originalStyle);
    } else {
      snap.dom.removeAttribute("style");
    }
  }
  window.dispatchEvent(new CustomEvent("table-column-resizing"));
};

const endDrag = (drag: ColumnDrag, dispatch: boolean) => {
  removeListeners(drag);
  activeDrag = null;
  if (!dispatch) discardPreview(drag);
  drag.domObserver?.start();
  drag.domObserver = null;
};

/** pointerup：一次性事务写入 colwidth（undo 一步）。 */
const commitDrag = (drag: ColumnDrag, finalWidth: number) => {
  // 先把临时在 DOM 上设置的 style 还原，交由 PM renderHTML 输出规范样式
  discardPreview(drag);

  const tr = drag.view.state.tr;
  let changed = false;
  for (const write of drag.writes) {
    const node = drag.view.state.doc.nodeAt(write.pos);
    if (!node) continue;
    const entries = [...write.otherEntries];
    entries.splice(write.entryIndex, 0, finalWidth);
    tr.setNodeMarkup(write.pos, undefined, {
      ...node.attrs,
      colwidth: entries,
    });
    changed = true;
  }
  if (changed) {
    drag.view.dispatch(tr);
    window.dispatchEvent(new CustomEvent("table-column-resizing"));
  }
  drag.domObserver?.start();
  drag.domObserver = null;
};

/**
 * 手柄 pointerdown（经插件 handleDOMEvents 委托）：解析手柄所在单元格的
 * 表格几何，实测各列宽度，进入拖拽。用 pointer 而非 mouse 事件：Chromium
 * 把兼容 mouse 事件的坐标取整到整数（fractional 布局宽度丢精度），pointer
 * 事件保留小数——startX/endX 必须同源同精度，否则 dx 有半像素偏差。
 */
export const startColumnResizeDrag = (
  view: EditorView,
  handle: HTMLElement,
  event: PointerEvent,
): boolean => {
  if (activeDrag || !view.editable) return false;
  const cellDom = handle.closest("td, th");
  if (!(cellDom instanceof HTMLElement)) return false;
  const tableDom = cellDom.closest("table");
  if (!(tableDom instanceof HTMLTableElement)) return false;

  const inside = view.posAtDOM(cellDom, 0);
  const tableResult = findTable(view.state.doc.resolve(inside));
  if (!tableResult) return false;
  const tableStart = tableResult.start;
  const map = TableMap.get(tableResult.node);

  // 优先直接从 handle 的 data-column 属性读取列下标
  const colAttr = handle.getAttribute("data-column");
  let column = colAttr !== null ? parseInt(colAttr, 10) : -1;
  if (isNaN(column) || column < 0 || column >= map.width) {
    try {
      const rect = map.findCell(inside - tableStart - 1);
      column = rect.right - 1;
    } catch {
      return false;
    }
  }

  const tableRect = tableDom.getBoundingClientRect();
  const startTableWidth = tableRect.width;

  // 拖拽起点逐列宽度实测：使用 getCellDOM 精确实测每一列的 DOM 宽度
  const measured = new Array<number>(map.width).fill(-1);
  const exact = new Array<boolean>(map.width).fill(false);
  const seen = new Set<number>();
  const cellSnapshots: CellDOMSnapshot[] = [];

  for (let row = 0; row < map.height; row++) {
    for (let col = 0; col < map.width; col++) {
      const cellPos = map.map[row * map.width + col];
      if (seen.has(cellPos)) continue;
      seen.add(cellPos);
      const cellRect = map.findCell(cellPos);
      const span = cellRect.right - cellRect.left;
      const dom = getCellDOM(view, tableStart + cellPos);
      if (dom instanceof HTMLElement) {
        cellSnapshots.push({
          dom,
          originalStyle: dom.getAttribute("style") ?? "",
        });
        const width = dom.getBoundingClientRect().width;
        for (let c = cellRect.left; c < cellRect.right; c++) {
          const per = Number.isFinite(width)
            ? clampDragWidth(width / span)
            : fallbackColumnWidth(startTableWidth, map.width);
          if (span === 1) {
            if (!exact[c]) {
              measured[c] = per;
              exact[c] = true;
            }
          } else if (!exact[c]) {
            measured[c] = per;
          }
        }
      }
    }
  }
  for (let c = 0; c < map.width; c++) {
    if (measured[c] < 1) {
      measured[c] = fallbackColumnWidth(startTableWidth, map.width);
    }
  }

  // 记录受影响的目标单元格
  const writes: CellWrite[] = [];
  const affected = new Set<number>();
  for (let row = 0; row < map.height; row++) {
    const cellPos = map.map[row * map.width + column];
    if (affected.has(cellPos)) continue;
    affected.add(cellPos);
    const cellRect = map.findCell(cellPos);
    const span = cellRect.right - cellRect.left;
    const node = view.state.doc.nodeAt(tableStart + cellPos);
    if (!node) continue;
    const existing = node.attrs.colwidth;
    const entries: number[] = [];
    for (let j = 0; j < span; j++) {
      if (cellRect.left + j === column) continue;
      const prior =
        isResolvedColwidth(existing) &&
        existing.length === span &&
        isContractWidth(existing[j])
          ? existing[j]
          : measured[cellRect.left + j];
      entries.push(prior);
    }
    writes.push({
      pos: tableStart + cellPos,
      entryIndex: column - cellRect.left,
      otherEntries: entries,
    });
  }
  if (writes.length === 0) return false;

  try {
    handle.setPointerCapture(event.pointerId);
  } catch {
    // 忽略环境不支持的异常
  }

  const priorBodyCursor =
    typeof document !== "undefined" && document.body
      ? document.body.style.cursor
      : "";

  const drag: ColumnDrag = {
    view,
    handle,
    pointerId: event.pointerId,
    column,
    startX: event.clientX,
    startColWidth: measured[column],
    startTableWidth,
    tableDom,
    originalTableStyle: tableDom.getAttribute("style") ?? "",
    measuredColWidths: measured,
    writes,
    cellSnapshots,
    domObserver: pauseDomObserver(view),
    priorBodyCursor,
    onMove: (moveEvent) => {
      previewWidth(
        drag,
        clampDragWidth(drag.startColWidth + (moveEvent.clientX - drag.startX)),
      );
    },
    onUp: (upEvent) => {
      if (upEvent.type === "pointercancel") {
        endDrag(drag, false);
      } else {
        removeListeners(drag);
        activeDrag = null;
        commitDrag(
          drag,
          clampDragWidth(drag.startColWidth + (upEvent.clientX - drag.startX)),
        );
      }
    },
    onKey: (keyEvent) => {
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        endDrag(drag, false);
      }
    },
  };
  activeDrag = drag;
  if (typeof document !== "undefined" && document.body) {
    document.body.style.cursor = "col-resize";
  }
  setColumnHighlight(tableDom, column, true);
  window.addEventListener("pointermove", drag.onMove);
  window.addEventListener("pointerup", drag.onUp);
  window.addEventListener("pointercancel", drag.onUp);
  window.addEventListener("keydown", drag.onKey);
  previewWidth(drag, drag.startColWidth);
  return true;
};

/** 编辑器需注册的列宽拖拽插件（装饰 + pointer hover/drag 委托）。 */
export const columnResizePlugin = () =>
  new Plugin({
    view: (editorView) => ({
      destroy: () => {
        if (activeDrag?.view === editorView) {
          endDrag(activeDrag, false);
        }
        clearColumnHighlight();
      },
    }),
    props: {
      decorations: buildHandleDecorations,
      handleDOMEvents: {
        pointerover: (view, event) => {
          if (activeDrag || !view.editable) return false;
          const target = event.target;
          if (!(target instanceof Element)) return false;
          const handle = target.closest(".column-resize-handle");
          if (!(handle instanceof HTMLElement)) {
            clearColumnHighlight();
            return false;
          }
          const info = readHandleColumn(handle);
          if (!info) {
            clearColumnHighlight();
            return false;
          }
          setColumnHighlight(info.tableDom, info.column, false);
          return false;
        },
        pointerout: (view, event) => {
          if (activeDrag || !view.editable) return false;
          const related = (event as PointerEvent).relatedTarget;
          if (related instanceof Element) {
            const nextHandle = related.closest(".column-resize-handle");
            if (nextHandle instanceof HTMLElement) {
              const info = readHandleColumn(nextHandle);
              if (
                info &&
                activeHighlight &&
                activeHighlight.tableDom === info.tableDom &&
                activeHighlight.column === info.column
              ) {
                return false;
              }
            }
          }
          clearColumnHighlight();
          return false;
        },
        pointerleave: () => {
          if (!activeDrag) {
            clearColumnHighlight();
          }
          return false;
        },
        pointerdown: (view, event) => {
          const target = event.target;
          if (!(target instanceof Element)) return false;
          const handle = target.closest(".column-resize-handle");
          if (!(handle instanceof HTMLElement)) return false;
          // preventDefault 阻止兼容 mouse 事件序列（tableEditing 的普通
          // 单元格选区分支不再运行）与指针按下引发的焦点迁移。
          event.preventDefault();
          return startColumnResizeDrag(view, handle, event as PointerEvent);
        },
      },
    },
  });
