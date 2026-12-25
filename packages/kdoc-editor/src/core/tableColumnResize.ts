// 持久化列宽拖拽（P2-T031）。prosemirror-tables 的 columnResizing 被显式
// 排除：其 colwidth 数组允许 null 项（KDoc 合同只接受已解析整数数组）且
// 拖拽路径每帧写事务（undo 碎片）。这里手写 pointer 拖拽，与 P2-T030 图片
// 缩放同一口径：
// - 拖拽期只改 DOM 预览（不进事务），pointercancel/Escape 丢弃并还原；
// - pointerup 一次性把全表 colwidth 写进一个事务（undo 一步）。
//
// 拖拽几何（2026-11-30 修正）：编辑器表格是 width:100% + table-layout:fixed，
// KDoc colwidth 是绝对 px，两者总尺度通常不一致——Word 导入表的 colwidth
// 合计往往远小于版面宽度，浏览器会按比例把列拉伸。旧实现把"实测渲染宽度 +
// 指针位移"直接写回单元格，浏览器再二次缩放，蓝线因此严重落后于指针，且按下
// 瞬间列宽就跳一下。现在预览与提交都在"存储尺度"上工作：按拖拽起点的实测
// 渲染宽度换算出目标列的存储宽度，保持 colwidth 合计不变，把差额分给被拖
// 边界同一侧的相邻列（右侧优先，最后一列用左侧），屏幕上的边界精确跟随
// 指针，松手后按同一组 colwidth 重绘也不跳动。
// - 多跨列单元格的 colwidth 每项对应一列，预览写跨列合计、提交写整段数组；
// - 收缩按可收缩余量比例、扩展按当前宽度比例分配，单列保持 70px 的 UX
//   下限（合同仍 1..2000）；
// - 手柄只在真实列边界渲染（PM 同款判定：右邻格不是本格、上方不是 rowspan
//   延续），只在可编辑态可交互（只读态 CSS 隐藏 + pointer 守卫双保险）。
import { Plugin, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TableMap, findTable } from "@tiptap/pm/tables";
import { canEditBlockAt, isBlockEditableInView } from "./blockPermission.ts";
import {
  CONTRACT_MAX_WIDTH,
  EDITOR_DRAG_MIN_WIDTH,
  clampDragWidth,
  isContractWidth,
  isResolvedColwidth,
} from "./tableDisplay.ts";

/** 从表格节点收集每列显式 colwidth（未设置列为 -1，优先取单跨列单元格）。 */
export const collectTableColumnWidths = (
  tableNode: ProseMirrorNode,
): number[] => {
  const map = TableMap.get(tableNode);
  const widths = new Array<number>(map.width).fill(-1);
  const seen = new Set<number>();
  for (let row = 0; row < map.height; row++) {
    for (let col = 0; col < map.width; col++) {
      const cellOffset = map.map[row * map.width + col];
      if (seen.has(cellOffset)) continue;
      seen.add(cellOffset);
      const cellNode = tableNode.nodeAt(cellOffset);
      const colwidth = cellNode?.attrs.colwidth;
      if (!Array.isArray(colwidth)) continue;
      const cellRect = map.findCell(cellOffset);
      const span = cellRect.right - cellRect.left;
      if (colwidth.length !== span) continue;
      for (let j = 0; j < span; j++) {
        const entry = colwidth[j];
        const target = cellRect.left + j;
        if (isContractWidth(entry) && (span === 1 || widths[target] < 0)) {
          widths[target] = entry;
        }
      }
    }
  }
  return widths;
};

/**
 * 仅当表格所有列都具备合法整数 colwidth 时返回逐列宽度数组，否则返回 null。
 * 用于决定是否对 `<table>` 显式写入总宽（未定宽或部分定宽的旧表保持自适应）。
 */
export const resolvedTableColumnWidths = (
  tableNode: ProseMirrorNode,
): number[] | null => {
  const widths = collectTableColumnWidths(tableNode);
  return widths.length > 0 && widths.every((width) => width >= 1)
    ? widths
    : null;
};

/** 拖拽起点逐列宽度的兜底值：表格 DOM 宽度 / 列数，四舍五入后夹紧。 */
const fallbackColumnWidth = (tableWidth: number, columns: number): number =>
  clampDragWidth(tableWidth / Math.max(1, columns));

/** 列宽拖拽手柄装饰：每张表的真实列边界一枚（state → DecorationSet 纯函数）。 */
export const buildHandleDecorations = (state: EditorState): DecorationSet => {
  const decorations: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name !== "table") return true;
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
  /** 拖拽起点缓存的单元格 DOM（预览每帧直接写，避免重复 nodeDOM 查找）。 */
  dom: HTMLElement;
  /** 单元格覆盖的首列下标。 */
  columnStart: number;
  /** 跨列数（colwidth 数组长度）。 */
  span: number;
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
  startTableWidth: number;
  maxFitInner?: number;
  normalizeOverflow: boolean;
  tableDom: HTMLTableElement;
  originalTableStyle: string;
  hadSizedAttr: boolean;
  /** 拖拽起点逐列实测渲染宽度（px，保留小数）。 */
  renderedWidths: number[];
  /** 拖拽起点逐列存储 colwidth（px 整数；缺失列回填实测宽度）。 */
  storedWidths: number[];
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
 * 按比例取整但保持总和不变（最大余数法）。
 *
 * 逐列独立四舍五入会让总和漂移，浏览器再把漂移摊回各列，蓝线就永远对不上
 * 指针。`minValue` 保证每列至少 1px（KDoc colwidth 合同下限），必要时从
 * 最宽列扣回。
 */
export const roundPreservingSum = (
  values: number[],
  total: number,
  minValue = 1,
): number[] => {
  if (values.length === 0) return [];
  const sourceTotal = values.reduce((sum, value) => sum + value, 0);
  const scaled =
    sourceTotal > 0
      ? values.map((value) => (value * total) / sourceTotal)
      : values.map(() => total / values.length);
  const out = scaled.map((value) => Math.floor(value));
  let rest = total - out.reduce((sum, value) => sum + value, 0);
  const order = scaled
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac);
  for (let i = 0; rest > 0; i += 1, rest -= 1) {
    out[order[i % order.length].index] += 1;
  }
  for (let i = 0; rest < 0; i += 1, rest += 1) {
    out[order[order.length - 1 - (i % order.length)].index] -= 1;
  }
  let deficit = 0;
  out.forEach((value, index) => {
    if (value < minValue) {
      deficit += minValue - value;
      out[index] = minValue;
    }
  });
  while (deficit > 0) {
    let widest = -1;
    out.forEach((value, index) => {
      if (widest < 0 || value > out[widest]) widest = index;
    });
    if (widest < 0 || out[widest] <= minValue) break;
    out[widest] -= 1;
    deficit -= 1;
  }
  return out;
};

export interface ColumnResizeFrame {
  /** 提交到 KDoc 的逐列 colwidth（px 整数，合计与拖拽前一致或按溢出边界收窄）。 */
  stored: number[];
  /** 预览应呈现的逐列渲染宽度（px 整数）。 */
  rendered: number[];
}

export interface ColumnResizeOptions {
  /** 表格滚动容器内在不触发横向滚动的最大列宽总和（px）。 */
  maxFitInner?: number;
  /** 是否在提交阶段把溢出总宽归一化到 maxFitInner（各列仍可保持 >= 70px 时）。 */
  normalizeOverflow?: boolean;
}

export interface TableFitMetrics {
  containerWidth: number;
  borderOverhead: number;
  maxFitInner: number;
  isOverflowing: boolean;
}

/** 测量表格所在滚动容器的可用内宽与当前是否处于横向溢出状态。 */
export const measureTableFit = (
  tableDom: HTMLTableElement,
  tableRect: DOMRect,
  measured: number[],
): TableFitMetrics => {
  const scrollWrapper = tableDom.closest(".kdoc-table-scroll, .tableWrapper");
  const hasScrollBox =
    typeof HTMLElement !== "undefined" &&
    scrollWrapper instanceof HTMLElement &&
    scrollWrapper.clientWidth > 0;
  const containerWidth = hasScrollBox
    ? scrollWrapper.clientWidth
    : tableRect.width;
  const measuredSum = measured.reduce((sum, width) => sum + width, 0);
  const borderOverhead = Math.max(0, tableRect.width - measuredSum);
  const maxFitInner = Math.max(
    Math.max(1, measured.length),
    Math.floor(containerWidth - borderOverhead),
  );
  const isOverflowing =
    hasScrollBox && scrollWrapper.scrollWidth > scrollWrapper.clientWidth;
  return { containerWidth, borderOverhead, maxFitInner, isOverflowing };
};

/**
 * 把指针位移换算成一组新的列宽。
 *
 * `startRendered` 是浏览器按 width:100% 拉伸后的实测列宽，`storedWidths` 是
 * KDoc colwidth 的存储值。浏览器按 `stored / Σstored × Σrendered` 渲染，所以
 * 位移先在渲染尺度上分配，再按同一比例换算回存储尺度：直接把渲染宽度写进
 * colwidth 会让蓝线落后于指针（表格被拉伸得越多落后越多），并在按下瞬间
 * 跳变。
 *
 * 被拖边界一侧的列负责补偿：目标列变宽时，右侧列按可收缩余量比例变窄；
 * 变窄时右侧列按当前宽度比例变宽；目标列是最后一列时改用左侧列。
 * 若表格当前处于横向溢出且拖住最右列左移，优先收窄表总宽直至贴合容器，
 * 随后再按常规规则把剩余位移分摊给左侧列。
 */
export const computeColumnResizeFrame = (
  startRendered: number[],
  storedWidths: number[],
  targetColumn: number,
  dx: number,
  options?: ColumnResizeOptions,
): ColumnResizeFrame => {
  const columns = startRendered.length;
  const rendered = [...startRendered];
  const initialRenderedTotal = Math.round(
    rendered.reduce((sum, width) => sum + width, 0),
  );
  const initialStoredTotal = Math.max(
    columns,
    Math.round(storedWidths.reduce((sum, width) => sum + width, 0)),
  );
  const target = Math.min(Math.max(0, targetColumn), columns - 1);
  if (dx === 0) {
    // 按下/松手不位移时保持原 colwidth 原样，避免仅点击手柄就改写文档。
    return {
      stored: storedWidths.map((width) =>
        Math.min(CONTRACT_MAX_WIDTH, Math.max(1, Math.round(width))),
      ),
      rendered: roundPreservingSum(rendered, initialRenderedTotal),
    };
  }

  let effectiveRenderedTotal = initialRenderedTotal;
  let effectiveStoredTotal = initialStoredTotal;
  let effectiveDx = dx;
  const maxFitInner = options?.maxFitInner;

  if (target === columns - 1 && maxFitInner !== undefined) {
    // 最后一列右缘即表格外框右缘：
    // - 向右拉可直接把窄表拉宽至 maxFitInner（不挤占左侧列）；
    // - 向左拉可直接把表格收窄（至最后一列 70px 下限，不把分界线反推给左侧列）。
    if (dx > 0) {
      const room = Math.max(0, maxFitInner - initialRenderedTotal);
      const colRoom = Math.max(0, CONTRACT_MAX_WIDTH - rendered[target]);
      const tableGrow = Math.min(dx, room, colRoom);
      if (tableGrow > 0) {
        rendered[target] += tableGrow;
        effectiveRenderedTotal = Math.max(
          columns,
          Math.round(initialRenderedTotal + tableGrow),
        );
        effectiveStoredTotal = Math.max(
          columns,
          Math.round(
            (initialStoredTotal * effectiveRenderedTotal) /
              Math.max(1, initialRenderedTotal),
          ),
        );
      }
    } else if (dx < 0) {
      const lastShrinkRoom = Math.max(
        0,
        rendered[target] - EDITOR_DRAG_MIN_WIDTH,
      );
      const tableShrink = Math.min(-dx, lastShrinkRoom);
      if (tableShrink > 0) {
        rendered[target] -= tableShrink;
        effectiveRenderedTotal = Math.max(
          columns,
          Math.round(initialRenderedTotal - tableShrink),
        );
        effectiveStoredTotal = Math.max(
          columns,
          Math.round(
            (initialStoredTotal * effectiveRenderedTotal) /
              Math.max(1, initialRenderedTotal),
          ),
        );
      }
    }
    effectiveDx = 0;
  }

  const side: number[] = [];
  if (target < columns - 1) {
    for (let index = target + 1; index < columns; index += 1) side.push(index);
  } else {
    for (let index = 0; index < target; index += 1) side.push(index);
  }

  let targetWidth = clampDragWidth(rendered[target] + effectiveDx);
  if (targetWidth > rendered[target] && side.length > 0) {
    // 变宽不能把同侧列挤到 70px 以下。
    const capacity = side.reduce(
      (sum, index) =>
        sum + Math.max(0, rendered[index] - EDITOR_DRAG_MIN_WIDTH),
      0,
    );
    targetWidth = Math.min(
      targetWidth,
      Math.round(rendered[target]) + Math.floor(capacity),
    );
  }

  const delta = targetWidth - rendered[target];
  if (delta > 0) {
    const headroom = side.map((index) =>
      Math.max(0, rendered[index] - EDITOR_DRAG_MIN_WIDTH),
    );
    const capacity = headroom.reduce((sum, value) => sum + value, 0);
    side.forEach((index, order) => {
      rendered[index] -=
        capacity > 0 ? (delta * headroom[order]) / capacity : 0;
    });
  } else if (delta < 0) {
    const sideTotal = side.reduce((sum, index) => sum + rendered[index], 0);
    side.forEach((index) => {
      rendered[index] +=
        sideTotal > 0 ? (-delta * rendered[index]) / sideTotal : 0;
    });
  }
  rendered[target] = targetWidth;

  const renderedInts = roundPreservingSum(rendered, effectiveRenderedTotal);
  const targetStoredTotal =
    options?.normalizeOverflow &&
    maxFitInner !== undefined &&
    effectiveStoredTotal > maxFitInner &&
    maxFitInner >= columns * EDITOR_DRAG_MIN_WIDTH
      ? maxFitInner
      : effectiveStoredTotal;
  const didNormalizeOverflow = targetStoredTotal !== effectiveStoredTotal;
  const minFloor =
    didNormalizeOverflow &&
    renderedInts.every((width) => width >= EDITOR_DRAG_MIN_WIDTH)
      ? EDITOR_DRAG_MIN_WIDTH
      : 1;
  // 宽表（colwidth 接近 2000）继续放大邻列时可能超出合同上限；按上限夹紧，
  // 宁可让存储尺度略缩也不写出非法 colwidth。
  const stored = roundPreservingSum(
    renderedInts,
    targetStoredTotal,
    minFloor,
  ).map((width) => Math.min(CONTRACT_MAX_WIDTH, Math.max(1, width)));
  return { stored, rendered: renderedInts };
};

/**
 * 拖拽期实时预览：同步表格总宽与受影响单元格的 DOM 宽度（不进事务）。
 */
const previewWidth = (drag: ColumnDrag, frame: ColumnResizeFrame) => {
  const tableTotal = frame.stored.reduce((sum, width) => sum + width, 0);
  if (tableTotal > 0) {
    drag.tableDom.setAttribute("data-table-sized", "true");
    drag.tableDom.style.width = `${tableTotal}px`;
  }
  for (const write of drag.writes) {
    let total = 0;
    for (let offset = 0; offset < write.span; offset += 1) {
      total += frame.stored[write.columnStart + offset] ?? 0;
    }
    write.dom.style.width = `${total}px`;
  }

  // 通知 TableInsertGuide 等外部组件重算导轨位置
  window.dispatchEvent(new CustomEvent("table-column-resizing"));
};

/** 丢弃预览：还原拖拽前 table 与全部单元格的内联样式。 */
const discardPreview = (drag: ColumnDrag) => {
  if (drag.hadSizedAttr) {
    drag.tableDom.setAttribute("data-table-sized", "true");
  } else {
    drag.tableDom.removeAttribute("data-table-sized");
  }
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

/** pointerup：一次性事务写入全表 colwidth（undo 一步）。 */
const commitDrag = (drag: ColumnDrag, dx: number) => {
  // 先把临时在 DOM 上设置的 style 还原，交由 PM renderHTML 输出规范样式
  discardPreview(drag);

  const frame = computeColumnResizeFrame(
    drag.renderedWidths,
    drag.storedWidths,
    drag.column,
    dx,
    {
      maxFitInner: drag.maxFitInner,
      normalizeOverflow: drag.normalizeOverflow,
    },
  );
  const tr = drag.view.state.tr;
  let changed = false;
  for (const write of drag.writes) {
    const node = drag.view.state.doc.nodeAt(write.pos);
    if (!node) continue;
    const entries = frame.stored.slice(
      write.columnStart,
      write.columnStart + write.span,
    );
    const existing = node.attrs.colwidth;
    if (
      Array.isArray(existing) &&
      existing.length === entries.length &&
      entries.every((value, index) => existing[index] === value)
    ) {
      continue;
    }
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
  if (!canEditBlockAt(view.state, tableResult.start - 1)) return false;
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

  // 拖拽起点逐列宽度实测：单跨列格给出精确渲染宽度，跨列格按跨度均分；
  // 同时收集每列已存储的 colwidth，作为预览/提交的尺度基准（Word 导入表的
  // colwidth 合计通常远小于渲染宽度，浏览器会按比例拉伸）。
  const measured = new Array<number>(map.width).fill(-1);
  const exact = new Array<boolean>(map.width).fill(false);
  const stored = new Array<number>(map.width).fill(-1);
  const writes: CellWrite[] = [];
  const seen = new Set<number>();
  const cellSnapshots: CellDOMSnapshot[] = [];

  for (let row = 0; row < map.height; row++) {
    for (let col = 0; col < map.width; col++) {
      const cellPos = map.map[row * map.width + col];
      if (seen.has(cellPos)) continue;
      seen.add(cellPos);
      const cellRect = map.findCell(cellPos);
      const span = cellRect.right - cellRect.left;
      const node = view.state.doc.nodeAt(tableStart + cellPos);
      const existing = node?.attrs.colwidth;
      if (isResolvedColwidth(existing) && existing.length === span) {
        for (let j = 0; j < span; j++) {
          const target = cellRect.left + j;
          if (stored[target] < 0 && isContractWidth(existing[j])) {
            stored[target] = existing[j];
          }
        }
      }
      const dom = getCellDOM(view, tableStart + cellPos);
      if (dom instanceof HTMLElement) {
        cellSnapshots.push({
          dom,
          originalStyle: dom.getAttribute("style") ?? "",
        });
        writes.push({
          pos: tableStart + cellPos,
          dom,
          columnStart: cellRect.left,
          span,
        });
        const width = dom.getBoundingClientRect().width;
        const per =
          Number.isFinite(width) && span > 0
            ? width / span
            : fallbackColumnWidth(startTableWidth, map.width);
        for (let c = cellRect.left; c < cellRect.right; c++) {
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
    if (!(measured[c] >= 1)) {
      measured[c] = fallbackColumnWidth(startTableWidth, map.width);
    }
  }
  const fit = measureTableFit(tableDom, tableRect, measured);
  const hadStored = stored.map((width) => width >= 1);
  const hasAnyStored = hadStored.some(Boolean);
  const measuredTotal = Math.round(
    measured.reduce((sum, width) => sum + width, 0),
  );
  if (!hasAnyStored) {
    // 没有存储 colwidth 的列以渲染尺度取整（但不超过容器内可用宽度，避免
    // border-collapse 1px 外框或小数进位把表格撑出横向滚动条）。
    const targetTotal = Math.max(
      map.width,
      Math.min(measuredTotal, fit.maxFitInner),
    );
    const renderedInts = roundPreservingSum(measured, targetTotal);
    for (let c = 0; c < map.width; c++) {
      stored[c] = renderedInts[c];
    }
  } else if (hadStored.some((present) => !present)) {
    // 部分列有 colwidth、部分缺失（如外部粘贴/历史残缺文档）：把缺列按比例补齐，
    // 若合计超过容器内宽且能容纳全列，整体收敛到 maxFitInner。
    const renderedInts = roundPreservingSum(measured, measuredTotal);
    for (let c = 0; c < map.width; c++) {
      if (stored[c] < 1) {
        stored[c] = renderedInts[c];
      }
    }
  }
  const storedSum = stored.reduce((sum, width) => sum + width, 0);
  const normalizeOverflow =
    fit.isOverflowing ||
    (fit.containerWidth > 0 && storedSum > fit.maxFitInner);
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
    startTableWidth,
    maxFitInner: fit.maxFitInner,
    normalizeOverflow,
    tableDom,
    originalTableStyle: tableDom.getAttribute("style") ?? "",
    hadSizedAttr: tableDom.hasAttribute("data-table-sized"),
    renderedWidths: measured,
    storedWidths: stored,
    writes,
    cellSnapshots,
    domObserver: pauseDomObserver(view),
    priorBodyCursor,
    onMove: (moveEvent) => {
      previewWidth(
        drag,
        computeColumnResizeFrame(
          drag.renderedWidths,
          drag.storedWidths,
          drag.column,
          moveEvent.clientX - drag.startX,
          { maxFitInner: drag.maxFitInner },
        ),
      );
    },
    onUp: (upEvent) => {
      const dx = upEvent.clientX - drag.startX;
      if (upEvent.type === "pointercancel" || dx === 0) {
        endDrag(drag, false);
      } else {
        removeListeners(drag);
        activeDrag = null;
        commitDrag(drag, dx);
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
  previewWidth(
    drag,
    computeColumnResizeFrame(
      drag.renderedWidths,
      drag.storedWidths,
      drag.column,
      0,
    ),
  );
  return true;
};

const asTableElement = (dom: unknown): HTMLTableElement | null => {
  if (typeof HTMLElement === "undefined" || !(dom instanceof HTMLElement)) {
    return null;
  }
  const el = dom.tagName === "TABLE" ? dom : dom.querySelector("table");
  return el instanceof HTMLElement && el.tagName === "TABLE"
    ? (el as HTMLTableElement)
    : null;
};

/**
 * 将文档中各 table 的显式总宽同步到 DOM：ProseMirror 更新子单元格属性时
 * 不会重绘外层 `<table>`，因此在 doc 变更后同步 `style.width` 与
 * `data-table-sized`（在暂停 DOMObserver 下执行，避免反触发重绘）。
 */
const syncTableElementWidths = (view: EditorView): void => {
  if (typeof HTMLElement === "undefined") return;
  const updates: Array<{ tableDom: HTMLTableElement; width: number | null }> =
    [];
  view.state.doc.descendants((node, pos) => {
    if (node.type.name !== "table") return true;
    const tableDom = asTableElement(view.nodeDOM(pos));
    if (tableDom) {
      const widths = resolvedTableColumnWidths(node);
      const total = widths ? widths.reduce((sum, w) => sum + w, 0) : null;
      const expectedWidth = total !== null ? `${total}px` : "";
      const expectedSized = total !== null;
      if (
        tableDom.style.width !== expectedWidth ||
        tableDom.hasAttribute("data-table-sized") !== expectedSized
      ) {
        updates.push({ tableDom, width: total });
      }
    }
    return false;
  });
  if (updates.length === 0) return;
  const observer = pauseDomObserver(view);
  try {
    for (const { tableDom, width } of updates) {
      if (width !== null) {
        tableDom.setAttribute("data-table-sized", "true");
        tableDom.style.width = `${width}px`;
      } else {
        tableDom.removeAttribute("data-table-sized");
        tableDom.style.width = "";
      }
    }
  } finally {
    observer?.start();
  }
};

/** 编辑器需注册的列宽拖拽插件（装饰 + pointer hover/drag 委托 + 表宽同步）。 */
export const columnResizePlugin = () =>
  new Plugin({
    view: (editorView) => {
      syncTableElementWidths(editorView);
      return {
        update: (view, prevState) => {
          if (!activeDrag && view.state.doc !== prevState.doc) {
            syncTableElementWidths(view);
          }
        },
        destroy: () => {
          if (activeDrag?.view === editorView) {
            endDrag(activeDrag, false);
          }
          clearColumnHighlight();
        },
      };
    },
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
          if (
            !isBlockEditableInView(view, () => {
              const inside = view.posAtDOM(info.tableDom, 0);
              const t = findTable(view.state.doc.resolve(inside));
              return t ? t.start - 1 : undefined;
            })
          ) {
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
