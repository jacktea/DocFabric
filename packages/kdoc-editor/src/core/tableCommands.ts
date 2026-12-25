// 表格结构编辑命令集（P2-T024）。能力吸收自 air-editor `extensions/table/`
// 与其 TableMenu，但命令基座是 `@tiptap/pm/tables`（prosemirror-tables
// 1.8.5，经 @tiptap/pm 已在依赖内，零新增包）。
//
// 与 air-editor 的关键差异（为什么不能照抄）：
// - 它 extend @tiptap/extension-table 自带 columnResizing/colspan；本仓库的
//   列宽拖拽是手写 pointer 版（P2-T031，tableColumnResize.ts）——PM 原版的
//   colwidth 数组允许 null 项且每帧写事务，与 KDoc 合同和 undo 语义不合。
// - prosemirror-tables 通过 `node.type.spec.tableRole` 识别节点（table/row/
//   cell/header 四个角色），extensions.ts 的手写节点必须补这个 spec 字段，
//   否则所有命令静默失灵。
// - KDoc 约束：table ≥1 行、每行 ≥1 单元格、每个单元格必须有 id（编辑期由
//   draftHistoryAndIds 的 appendTransaction 自动补齐，含新插入行列的单元格）
//   且单元格 content ≥1 块（createAndFill 自动补空段落）。
//
// 命令形态：`(editor) => boolean` 的直连函数而非 Tiptap Command —— 调用方
// 只有 DocumentEditor 的工具栏/气泡菜单，不需要 CommandProps 中转。
import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import {
  NodeSelection,
  TextSelection,
  type EditorState,
  type Selection,
} from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  TableMap,
  addColumn,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  findTable,
  goToNextCell,
  isInTable,
  mergeCells,
  selectionCell,
  selectedRect,
  splitCell,
  tableEditing,
  toggleHeader,
  CellSelection,
} from "@tiptap/pm/tables";

import { deleteBlockTransaction } from "./blockMenu.ts";
import { borderAttrsOf, readBorder, type BorderState } from "./border.ts";
import { canDeleteBlockAt, canEditBlockAt } from "./blockPermission.ts";
import { newBlockId } from "./extensions.ts";
import { sanitizeTablePasteSlice } from "./nestingPolicy.ts";
import {
  collectTableColumnWidths,
  measureTableFit,
  roundPreservingSum,
} from "./tableColumnResize.ts";
import {
  CONTRACT_MAX_WIDTH,
  DEFAULT_TABLE_COL_WIDTH,
  EDITOR_DRAG_MIN_WIDTH,
} from "./tableDisplay.ts";

export type EditorCommand = (editor: Editor) => boolean;

/**
 * 编辑器需注册的表格编辑插件（cell 选区/键位/fixTables 一揽子）。
 * 包装 `handlePaste`：在交由 `prosemirror-tables` 插入单元格之前，先通过
 * `sanitizeTablePasteSlice` 展平单元格内的嵌套表格/标签页与超深容器，避免
 * 外部 HTML 表格粘贴绕过 `extensions.ts` 的 `pasteHtmlIntoView` 防线。
 */
export const tableEditingPlugin = () => {
  const base = tableEditing();
  const origHandlePaste = base.props.handlePaste;
  if (!origHandlePaste) return base;
  base.props.handlePaste = (view, event, slice) => {
    const editableTarget = (event?.target as HTMLElement | null)?.closest?.(
      "input, textarea, [contenteditable='true']",
    );
    if (editableTarget && editableTarget !== view.dom) return false;
    if (
      !view.editable ||
      !isInTable(view.state) ||
      !canEditBlockAt(view.state, view.state.selection.from)
    )
      return false;
    const files = event?.clipboardData?.files;
    if (files && files.length > 0) return false;
    const html = event?.clipboardData?.getData?.("text/html") ?? "";
    if (
      event?.clipboardData?.getData?.(
        "application/x-docfabric-document-link",
      ) ||
      html.includes("data-docfabric-clipboard=")
    ) {
      return false;
    }
    const sanitized = sanitizeTablePasteSlice(slice, view.state, newBlockId);
    return origHandlePaste.call(base, view, event, sanitized);
  };
  return base;
};

export const isCellSelection = (selection: Selection): boolean =>
  selection instanceof CellSelection;

export const isInTableContext = (state: EditorState): boolean =>
  isInTable(state) || isCellSelection(state.selection);

/** 光标/选区所在表格的度量，供菜单按钮的可用态与表头态判定使用。 */
export interface TableMetrics {
  rows: number;
  cols: number;
  row: number;
  col: number;
  /** 首行是否全部为表头单元格（KDoc 无独立 headerRow 节点，按单元格类型判定）。 */
  headerRow: boolean;
  /** 首列是否全部为表头单元格。 */
  headerCol: boolean;
}

export const tableMetrics = (state: EditorState): TableMetrics | null => {
  if (!isInTableContext(state)) return null;
  const rect = selectedRect(state);
  const table = rect.table;
  if (table.childCount === 0) return null;
  const firstRow = table.child(0);
  const headerRow = (() => {
    if (firstRow.childCount === 0) return false;
    for (let i = 0; i < firstRow.childCount; i++)
      if (firstRow.child(i).type.name !== "tableHeader") return false;
    return true;
  })();
  const headerCol = (() => {
    for (let r = 0; r < table.childCount; r++) {
      const rowNode = table.child(r);
      if (
        rowNode.childCount === 0 ||
        rowNode.child(0).type.name !== "tableHeader"
      )
        return false;
    }
    return true;
  })();
  return {
    rows: rect.map.height,
    cols: rect.map.width,
    row: rect.top,
    col: rect.left,
    headerRow,
    headerCol,
  };
};

const isCurrentTableEditable = (state: EditorState): boolean => {
  const tbl = tableOf(state);
  if (!tbl) return canEditBlockAt(state, state.selection.from);
  return (
    canEditBlockAt(state, tbl.pos) &&
    canEditBlockAt(state, state.selection.from)
  );
};

const wrap =
  (
    fn: (
      state: EditorState,
      dispatch?:
        ((tr: import("@tiptap/pm/state").Transaction) => void) | undefined,
    ) => boolean,
  ): EditorCommand =>
  (editor) =>
    isCurrentTableEditable(editor.state) &&
    fn(editor.state, editor.view.dispatch);

/**
 * 从表格节点提取逐列已解析宽度；若全表均未设置定宽则返回 null（保持无
 * colwidth 的等宽自适应形态）。
 */
export const extractTableColumnWidths = (
  tableNode: ProseMirrorNode,
): number[] | null => {
  const widths = collectTableColumnWidths(tableNode);
  const known = widths.filter((width) => width >= 1);
  if (known.length === 0) return null;
  const fallback = Math.min(
    CONTRACT_MAX_WIDTH,
    Math.max(
      1,
      Math.round(known.reduce((sum, width) => sum + width, 0) / known.length),
    ),
  );
  return widths.map((width) => (width >= 1 ? width : fallback));
};

/** 将逐列宽度的正整数数组写入事务中指定 table 的每个单元格 colwidth。 */
const applyTableColumnWidths = (
  tr: import("@tiptap/pm/state").Transaction,
  tablePos: number,
  widths: readonly number[],
): void => {
  const tableNode = tr.doc.nodeAt(tablePos);
  if (!tableNode || tableNode.type.name !== "table") return;
  const map = TableMap.get(tableNode);
  const seen = new Set<number>();
  for (let row = 0; row < map.height; row++) {
    for (let col = 0; col < map.width; col++) {
      const cellOffset = map.map[row * map.width + col];
      if (seen.has(cellOffset)) continue;
      seen.add(cellOffset);
      const cellNode = tableNode.nodeAt(cellOffset);
      if (!cellNode) continue;
      const cellRect = map.findCell(cellOffset);
      const entries = widths.slice(cellRect.left, cellRect.right);
      const existing = cellNode.attrs.colwidth;
      if (
        Array.isArray(existing) &&
        existing.length === entries.length &&
        entries.every((value, index) => existing[index] === value)
      ) {
        continue;
      }
      tr.setNodeMarkup(tablePos + 1 + cellOffset, undefined, {
        ...cellNode.attrs,
        colwidth: entries,
      });
    }
  }
};

/**
 * 计算新建表格的初始列宽数组：每列默认 100px，不撑满页面；
 * 若总宽超出当前容器可用宽度，在可容纳全列 >=70px 时封顶并均分到容器内宽，
 * 否则保持每列 >=70px 交由滚动容器横向滚动。
 */
export const computeInitialTableColumnWidths = (
  cols: number,
  maxTotalWidth?: number,
  defaultColWidth = DEFAULT_TABLE_COL_WIDTH,
): number[] => {
  const count = Math.max(1, Math.floor(cols));
  const base = Math.min(
    CONTRACT_MAX_WIDTH,
    Math.max(EDITOR_DRAG_MIN_WIDTH, Math.round(defaultColWidth)),
  );
  if (maxTotalWidth === undefined || !Number.isFinite(maxTotalWidth)) {
    return new Array<number>(count).fill(base);
  }
  const available = Math.max(count, Math.floor(maxTotalWidth));
  if (count * base <= available) {
    return new Array<number>(count).fill(base);
  }
  if (available >= count * EDITOR_DRAG_MIN_WIDTH) {
    return roundPreservingSum(
      new Array<number>(count).fill(base),
      available,
      EDITOR_DRAG_MIN_WIDTH,
    ).map((width) => Math.min(CONTRACT_MAX_WIDTH, Math.max(1, width)));
  }
  return new Array<number>(count).fill(EDITOR_DRAG_MIN_WIDTH);
};

/**
 * 为已定宽表格在 insertIndex 处插入新列时重算全部列宽：
 * - 若有 maxTotalWidth 且当前表格未满页（oldTotal < maxTotalWidth），优先按
 *   默认列宽向外扩展总宽，触及 maxTotalWidth 后再从既有列按可收缩余量匀出；
 * - 若无 maxTotalWidth 或已满/溢出：保持总宽不变（溢出时若可容纳全列 >=70px
 *   则收敛到 maxTotalWidth）；当列数过多无法在 maxTotalWidth 内保持 >=70px 时，
 *   按 70px 增量扩展以保持可读性并可横向滚动。
 */
export const computeInsertedColumnWidths = (
  oldWidths: number[],
  insertIndex: number,
  minDragWidth = EDITOR_DRAG_MIN_WIDTH,
  maxTotalWidth?: number,
  defaultColWidth = DEFAULT_TABLE_COL_WIDTH,
): number[] => {
  const oldCols = oldWidths.length;
  const newCols = oldCols + 1;
  const clampedInsert = Math.min(Math.max(0, insertIndex), oldCols);
  const oldTotal = Math.max(
    oldCols,
    Math.round(oldWidths.reduce((sum, width) => sum + width, 0)),
  );
  const desiredNew = Math.min(
    CONTRACT_MAX_WIDTH,
    Math.max(minDragWidth, Math.round(defaultColWidth)),
  );

  if (maxTotalWidth !== undefined && oldTotal < maxTotalWidth) {
    if (oldTotal + desiredNew <= maxTotalWidth) {
      const result = oldWidths.map((width) =>
        Math.min(CONTRACT_MAX_WIDTH, Math.max(1, Math.round(width))),
      );
      result.splice(clampedInsert, 0, desiredNew);
      return result;
    }
    if (maxTotalWidth < newCols * minDragWidth) {
      const result = oldWidths.map((width) =>
        Math.min(CONTRACT_MAX_WIDTH, Math.max(1, Math.round(width))),
      );
      result.splice(clampedInsert, 0, minDragWidth);
      return result;
    }
  }

  let cappedTotal = oldTotal;
  if (maxTotalWidth !== undefined) {
    if (oldTotal < maxTotalWidth) {
      cappedTotal = maxTotalWidth;
    } else if (
      oldTotal > maxTotalWidth &&
      maxTotalWidth >= newCols * minDragWidth
    ) {
      cappedTotal = maxTotalWidth;
    } else if (maxTotalWidth < newCols * minDragWidth) {
      const result = oldWidths.map((width) =>
        Math.min(CONTRACT_MAX_WIDTH, Math.max(1, Math.round(width))),
      );
      result.splice(clampedInsert, 0, minDragWidth);
      return result;
    }
  }

  const targetTotal = Math.max(
    newCols,
    Math.min(CONTRACT_MAX_WIDTH * newCols, Math.round(cappedTotal)),
  );
  const idealNew = Math.round(targetTotal / newCols);
  let newColWidth: number;
  let shrunkOld: number[];
  if (targetTotal >= newCols * minDragWidth) {
    const upperBound =
      maxTotalWidth !== undefined && oldTotal < maxTotalWidth
        ? Math.min(desiredNew, idealNew)
        : idealNew;
    newColWidth = Math.min(
      CONTRACT_MAX_WIDTH,
      Math.max(minDragWidth, Math.min(upperBound, targetTotal - oldCols)),
    );
    const maxAllowedNew = Math.max(
      minDragWidth,
      targetTotal -
        oldWidths.reduce(
          (sum, width) => sum + Math.min(minDragWidth, width),
          0,
        ),
    );
    newColWidth = Math.min(newColWidth, maxAllowedNew);
    const remaining = Math.max(oldCols, targetTotal - newColWidth);
    const shrink = oldTotal - remaining;
    if (shrink > 0) {
      const headroom = oldWidths.map((width) =>
        Math.max(0, width - minDragWidth),
      );
      const totalHeadroom = headroom.reduce((sum, value) => sum + value, 0);
      const floats =
        totalHeadroom >= shrink && totalHeadroom > 0
          ? oldWidths.map(
              (width, index) =>
                width - (shrink * headroom[index]) / totalHeadroom,
            )
          : oldWidths;
      shrunkOld = roundPreservingSum(floats, remaining, 1);
    } else {
      shrunkOld = roundPreservingSum(oldWidths, remaining, 1);
    }
  } else {
    newColWidth = Math.min(
      CONTRACT_MAX_WIDTH,
      Math.max(1, Math.min(idealNew, targetTotal - oldCols)),
    );
    const remaining = Math.max(oldCols, targetTotal - newColWidth);
    shrunkOld = roundPreservingSum(oldWidths, remaining, 1);
  }
  const result = shrunkOld.map((width) =>
    Math.min(CONTRACT_MAX_WIDTH, Math.max(1, width)),
  );
  result.splice(
    clampedInsert,
    0,
    Math.min(CONTRACT_MAX_WIDTH, Math.max(1, newColWidth)),
  );
  return result;
};

const readTableMaxFitInner = (
  editor: Editor,
  tablePos: number,
  columns: number,
): number | undefined => {
  const view = editor.view as
    { nodeDOM?: (pos: number) => globalThis.Node | null } | undefined;
  if (!view?.nodeDOM || typeof HTMLElement === "undefined") return undefined;
  const dom = view.nodeDOM(tablePos);
  const tableDom =
    dom instanceof HTMLTableElement
      ? dom
      : dom instanceof HTMLElement
        ? dom.querySelector("table")
        : null;
  if (!(tableDom instanceof HTMLTableElement)) return undefined;
  const firstRow = tableDom.rows[0];
  const measured: number[] = [];
  if (firstRow) {
    for (const cell of Array.from(firstRow.cells)) {
      const span = Math.max(1, cell.colSpan || 1);
      const per = cell.getBoundingClientRect().width / span;
      for (let s = 0; s < span; s++) measured.push(per);
    }
  }
  if (measured.length === 0) {
    for (let c = 0; c < columns; c++) measured.push(0);
  }
  return measureTableFit(tableDom, tableDom.getBoundingClientRect(), measured)
    .maxFitInner;
};

const insertColumnAtSelection =
  (side: "before" | "after"): EditorCommand =>
  (editor) => {
    const { state, view } = editor;
    if (!isInTable(state) || !isCurrentTableEditable(state)) return false;
    const rect = selectedRect(state);
    const insertCol = side === "before" ? rect.left : rect.right;
    const oldWidths = extractTableColumnWidths(rect.table);
    const tr = addColumn(state.tr, rect, insertCol);
    if (oldWidths !== null) {
      const tablePos = rect.tableStart - 1;
      const maxFitInner = readTableMaxFitInner(
        editor,
        tablePos,
        rect.map.width + 1,
      );
      const newWidths = computeInsertedColumnWidths(
        oldWidths,
        insertCol,
        EDITOR_DRAG_MIN_WIDTH,
        maxFitInner,
      );
      applyTableColumnWidths(tr, tablePos, newWidths);
    }
    view.dispatch(tr);
    return true;
  };

// 行列数下限守护：KDoc 要求 table ≥1 行、每行 ≥1 单元格。prosemirror-tables
// 的 deleteRow/deleteColumn 在最后一行/列上的行为是删除整表——这里改为拒绝
// 执行（返回 false，菜单按钮按 metrics.rows/cols 置灰），删除整表走显式的
// removeTable，避免误触一键丢表。
export const insertTableRowAbove: EditorCommand = wrap(addRowBefore);
export const insertTableRowBelow: EditorCommand = wrap(addRowAfter);
export const insertTableColumnBefore: EditorCommand =
  insertColumnAtSelection("before");
export const insertTableColumnAfter: EditorCommand =
  insertColumnAtSelection("after");

export const deleteTableRow: EditorCommand = (editor) => {
  if (!isCurrentTableEditable(editor.state)) return false;
  const metrics = tableMetrics(editor.state);
  if (!metrics || metrics.rows <= 1) return false;
  return deleteRow(editor.state, editor.view.dispatch);
};

export const deleteTableColumn: EditorCommand = (editor) => {
  if (!isCurrentTableEditable(editor.state)) return false;
  const metrics = tableMetrics(editor.state);
  if (!metrics || metrics.cols <= 1) return false;
  return deleteColumn(editor.state, editor.view.dispatch);
};

/**
 * 安全删除整张表格（P2-T128 单事务保底）：
 * 若表格是所在容器（doc / details / tab / callout / step / blockquote 等）内
 * 唯一子块，则在同一事务内原地替换为带新 blockId 的空段落并落焦，
 * 确保外层容器不被误删且 `Cmd/Ctrl+Z` 一步完整还原整张表格。
 */
export const removeTable: EditorCommand = (editor) => {
  const { state, view } = editor;
  let tablePos: number | null = null;
  if (
    state.selection instanceof NodeSelection &&
    state.selection.node.type.name === "table"
  ) {
    tablePos = state.selection.from;
  } else {
    const table = tableOf(state);
    if (table) tablePos = table.pos;
  }
  if (tablePos === null) return false;
  if (!canDeleteBlockAt(state, tablePos)) return false;
  const tr = deleteBlockTransaction(state, tablePos);
  if (!tr) return false;
  view.dispatch(closeHistory(tr).scrollIntoView());
  return true;
};

/**
 * 标题行/标题列开关：始终作用于**第一行/第一列**，与当前选区无关。
 *
 * 不能用 prosemirror-tables 导出的 toggleHeaderRow/toggleHeaderColumn——它们
 * 固定启用 `useDeprecatedLogic`，按 selectedRect 把选区覆盖的所有行/列来回
 * 切换；从表格左上角菜单打开时选区是全表，点一下会把整张表变成表头单元格。
 * 这里用非 deprecated 的 `toggleHeader("row"/"column")`：只切换首行/首列，
 * 并自动跳过与另一方向表头重叠的角落单元格。
 */
export const toggleTableHeaderRow: EditorCommand = (editor) =>
  toggleHeader("row")(editor.state, editor.view.dispatch);
export const toggleTableHeaderColumn: EditorCommand = (editor) =>
  toggleHeader("column")(editor.state, editor.view.dispatch);

/**
 * 合并/拆分单元格（P2-T031）。prosemirror-tables 1.8.5 的 computeMap 依赖的
 * colspan/rowspan 自 P2-E07 起就在编辑器 schema 上，此刻它们已是 KDoc 合法
 * attrs（保存边界只剥缺省值），mergeCells/splitCell 因此得以启用。命令返回
 * false 即不可合并/无需拆分（按钮按 can* 判定置灰）。
 *
 * 合并限制（执行时定案）：多行选区不得横跨整表宽度——KDoc 要求每行 ≥1
 * 单元格，整行跨度会让被跨行"无格可放"（prosemirror-tables 生态靠空行表达
 * 这种跨度，mergeCells 的空行补格会与 TableMap 重叠出阶梯结构）；单行选区
 * 的纯横向合并不受限制，纵向合并只要每行在选区外还有格即可。
 *
 * 选区吸附（2026-11-04 修复）：CellSelection 的几何矩形按锚点/头单元格的
 * 完整跨度计算，矩形内既可能包含"只被框住一部分"的合并单元格（从矩形
 * 左/上边界外侧伸进来，或向右/下伸出边界）。prosemirror-tables 的
 * mergeCells 遇到这种部分覆盖直接返回 false（cellsOverlapRectangle），
 * 表现为"合并单元格与相邻格一起选中却无法合并"。这里在合并前把矩形扩张
 * 到完整覆盖这些单元格（四个方向、迭代到不动点），再交给 mergeCells——
 * 与 Word/Google Docs"选区吸附到整格"的语义一致；扩张后仍受上面的整行
 * 宽度限制约束。
 */
const cellRectAt = (
  map: TableMap,
  row: number,
  col: number,
): { left: number; top: number; right: number; bottom: number } =>
  map.findCell(map.map[row * map.width + col]);

/** 选区矩形内是否真正覆盖 ≥2 个不同单元格（合并态单元格只算一个）。 */
const distinctCellCount = (
  map: TableMap,
  rect: { left: number; top: number; right: number; bottom: number },
): number => {
  const seen = new Set<number>();
  for (let row = rect.top; row < rect.bottom; row++)
    for (let col = rect.left; col < rect.right; col++)
      seen.add(map.map[row * map.width + col]);
  return seen.size;
};

/** 把矩形扩张到完整覆盖所有与它相交的单元格；只增不减，迭代到不动点。 */
const expandRectToWholeCells = (
  map: TableMap,
  rect: { left: number; top: number; right: number; bottom: number },
): { left: number; top: number; right: number; bottom: number } => {
  const next = { ...rect };
  for (let changed = true; changed;) {
    changed = false;
    for (let row = next.top; row < next.bottom; row++)
      for (let col = next.left; col < next.right; col++) {
        const cell = cellRectAt(map, row, col);
        if (cell.left < next.left) {
          next.left = cell.left;
          changed = true;
        }
        if (cell.top < next.top) {
          next.top = cell.top;
          changed = true;
        }
        if (cell.right > next.right) {
          next.right = cell.right;
          changed = true;
        }
        if (cell.bottom > next.bottom) {
          next.bottom = cell.bottom;
          changed = true;
        }
      }
  }
  return next;
};

interface MergeTarget {
  /** 吸附到整格后的选区（合并命令在本地状态上应用它）。 */
  selection: CellSelection;
}

/**
 * 解析一次可执行的合并：要求当前是覆盖 ≥2 个不同单元格的 CellSelection，
 * 矩形先吸附到整格，再检查 KDoc 行不变量。返回 null 即按钮应置灰。
 */
const mergeTargetFor = (state: EditorState): MergeTarget | null => {
  const sel = state.selection;
  if (!(sel instanceof CellSelection)) return null;
  // 同一单元格（含合并态单元格自身）的 CellSelection 不是可合并选区：否则
  // 合并态单元格因跨多列被误判成"多格选区"，按钮会一直停在合并态而无动作。
  if (sel.$anchorCell.pos === sel.$headCell.pos) return null;
  const base = selectedRect(state);
  const map = base.map;
  if (distinctCellCount(map, base) < 2) return null;
  const rect = expandRectToWholeCells(map, {
    left: base.left,
    top: base.top,
    right: base.right,
    bottom: base.bottom,
  });
  const rows = rect.bottom - rect.top;
  const cols = rect.right - rect.left;
  if (cols <= 1 && rows <= 1) return null;
  // KDoc：每行 ≥1 单元格。多行合并若覆盖整表宽度，被跨过的行会没有任何
  // 单元格（空 <tr> 不是合法 KDoc）；只贴右边界（left > 0）仍是合法的。
  if (rows > 1 && rect.left === 0 && rect.right === map.width) return null;
  const table = base.table;
  const tableStart = base.tableStart;
  try {
    const $tl = state.doc.resolve(
      tableStart + map.positionAt(rect.top, rect.left, table),
    );
    const $br = state.doc.resolve(
      tableStart + map.positionAt(rect.bottom - 1, rect.right - 1, table),
    );
    return {
      selection: new CellSelection($tl, $br),
    };
  } catch {
    return null;
  }
};

export const mergeTableCells: EditorCommand = (editor) => {
  const { state, view } = editor;
  const target = mergeTargetFor(state);
  if (!target) return false;
  // 在本地状态上吸附选区（不先派发：命令只产生一个文档事务，undo 一步；
  // 也不依赖 editor.state 在 dispatch 后的同步语义）。文档未变，事务位置
  // 对 view 当前状态同样有效。
  const helper = state.apply(state.tr.setSelection(target.selection));
  return mergeCells(helper, (tr) => view.dispatch(tr));
};

/** NodeSelection 命中单元格时返回其节点（合并态可拆分的第二种入口）。 */
const nodeSelectionCell = (
  state: EditorState,
): { pos: number; node: ProseMirrorNode } | null => {
  const sel = state.selection;
  if (!(sel instanceof NodeSelection)) return null;
  const role = sel.node.type.spec.tableRole;
  return role === "cell" || role === "header_cell"
    ? { pos: sel.from, node: sel.node }
    : null;
};

const isMergedCellNode = (node: ProseMirrorNode | null | undefined): boolean =>
  !!node &&
  ((typeof node.attrs.colspan === "number" && node.attrs.colspan > 1) ||
    (typeof node.attrs.rowspan === "number" && node.attrs.rowspan > 1));

export const splitTableCells: EditorCommand = (editor) => {
  const { state, view } = editor;
  const nodeCell = nodeSelectionCell(state);
  // splitCell 只识别光标所在格 / 单格 CellSelection；节点选区先转成该格的
  // CellSelection（本地状态，文档未变）再走同一命令。
  const helper = nodeCell
    ? state.apply(
        state.tr.setSelection(CellSelection.create(state.doc, nodeCell.pos)),
      )
    : state;
  return splitCell(helper, (tr) => view.dispatch(tr));
};

/**
 * 当前选区是否可合并：CellSelection 覆盖 ≥2 个不同单元格，且吸附到整格后
 * 仍满足 KDoc 行不变量。直接复用 mergeTargetFor，按钮态与实际执行永不脱节
 * （旧实现的"矩形跨度 >1"会把单个合并态单元格误判成可合并）。
 */
export const canMergeTableCells = (state: EditorState): boolean =>
  mergeTargetFor(state) !== null;

/**
 * 当前选区是否可拆分：以 prosemirror-tables 的 splitCell 判定为准——光标
 * 落在合并态单元格内、或单格 CellSelection 命中合并态单元格；多格选区不再
 * 误报可拆分（旧实现在矩形跨度 >1 时一律返回 true，按钮点了没有动作）。
 */
export const canSplitTableCells = (state: EditorState): boolean => {
  const nodeCell = nodeSelectionCell(state);
  if (nodeCell) return isMergedCellNode(nodeCell.node);
  if (!isInTableContext(state)) return false;
  return splitCell(state);
};

/**
 * 选区覆盖的单元格节点位置（去重、文档序）。CellSelection 覆盖整行/整列/
 * 全表时返回所有选中格；普通光标返回所在格。供"逐格应用"的文字类命令
 * （块类型转换等）使用：CellSelection 的 from/to 只等于 ranges[0]（头格），
 * 不能拿它当整段选区。
 */
export const selectedCellPositions = (state: EditorState): number[] => {
  if (!isInTableContext(state)) return [];
  const table = findTable(selectionCell(state));
  if (!table) return [];
  const map = TableMap.get(table.node);
  const rect = selectedRect(state);
  const seen = new Set<number>();
  const positions: number[] = [];
  for (let row = rect.top; row < rect.bottom; row++) {
    for (let col = rect.left; col < rect.right; col++) {
      const start = table.start + map.positionAt(row, col, table.node);
      if (seen.has(start)) continue;
      seen.add(start);
      positions.push(start);
    }
  }
  return positions;
};

/**
 * 单元格背景色（P2-T031）：CellSelection 覆盖矩形内的所有格去重后一次事务
 * 写入（undo 一步）；null 清除底色。backgroundColor 是 KDoc 合法 attrs，
 * null/未设置由保存边界剥离。
 */
export const setCellBackground =
  (color: string | null, opacity: number | null = null): EditorCommand =>
  (editor) => {
    const { state, view } = editor;
    if (!isInTableContext(state)) return false;
    const cell = selectionCell(state);
    const table = findTable(cell);
    if (!table) return false;
    const map = TableMap.get(table.node);
    const rect = selectedRect(state);
    const tr = state.tr;
    const seen = new Set<number>();
    let changed = false;
    // P2-T033：颜色与透明度同一次事务写入；清除颜色时透明度一起清空，
    // 100% 是缺省语义（省略），不落盘。
    const nextOpacity =
      color !== null && opacity !== null && opacity < 100 ? opacity : null;
    for (let row = rect.top; row < rect.bottom; row++) {
      for (let col = rect.left; col < rect.right; col++) {
        const start = table.start + map.positionAt(row, col, table.node);
        if (seen.has(start)) continue;
        seen.add(start);
        const node = tr.doc.nodeAt(start);
        if (!node) continue;
        if (
          node.attrs.backgroundColor === color &&
          (node.attrs.backgroundOpacity ?? null) === nextOpacity
        )
          continue;
        tr.setNodeMarkup(start, undefined, {
          ...node.attrs,
          backgroundColor: color,
          backgroundOpacity: nextOpacity,
        });
        changed = true;
      }
    }
    if (!changed) return false;
    view.dispatch(tr.scrollIntoView());
    return true;
  };

/**
 * 当前选区锚点单元格的背景色（select 的受控值）；无底色/不在表格内返回空串。
 */
export const currentCellBackground = (state: EditorState): string => {
  if (!isInTableContext(state)) return "";
  const table = findTable(selectionCell(state));
  if (!table) return "";
  const map = TableMap.get(table.node);
  const rect = selectedRect(state);
  const node = state.doc.nodeAt(
    table.start + map.positionAt(rect.top, rect.left, table.node),
  );
  return typeof node?.attrs.backgroundColor === "string"
    ? node.attrs.backgroundColor
    : "";
};

/** 当前选区锚点单元格的底色透明度（缺省 100）。 */
export const currentCellBackgroundOpacity = (state: EditorState): number => {
  if (!isInTableContext(state)) return 100;
  const table = findTable(selectionCell(state));
  if (!table) return 100;
  const map = TableMap.get(table.node);
  const rect = selectedRect(state);
  const node = state.doc.nodeAt(
    table.start + map.positionAt(rect.top, rect.left, table.node),
  );
  const value = node?.attrs.backgroundOpacity;
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 100
    ? value
    : 100;
};

/** 当前选区锚点单元格的边框状态（未设置 = 继承默认）。 */
export const currentCellBorder = (state: EditorState): BorderState => {
  if (!isInTableContext(state)) return readBorder(null);
  const table = findTable(selectionCell(state));
  if (!table) return readBorder(null);
  const map = TableMap.get(table.node);
  const rect = selectedRect(state);
  const node = state.doc.nodeAt(
    table.start + map.positionAt(rect.top, rect.left, table.node),
  );
  return readBorder(node?.attrs);
};

/**
 * 单元格边框（P2-T033）：CellSelection 覆盖矩形内的所有格去重后一次事务
 * 写入；未设置（style null）清除四件套。边框作用于四条边，显式 none 保留
 * 为 `{borderStyle:"none"}`。
 */
export const setCellBorder =
  (border: BorderState): EditorCommand =>
  (editor) => {
    const { state, view } = editor;
    if (!isInTableContext(state)) return false;
    const cell = selectionCell(state);
    const table = findTable(cell);
    if (!table) return false;
    const map = TableMap.get(table.node);
    const rect = selectedRect(state);
    const attrs = borderAttrsOf(border);
    const patch = {
      borderStyle: attrs?.borderStyle ?? null,
      borderWidth: attrs?.borderWidth ?? null,
      borderColor: attrs?.borderColor ?? null,
      borderOpacity: attrs?.borderOpacity ?? null,
    };
    const tr = state.tr;
    const seen = new Set<number>();
    let changed = false;
    for (let row = rect.top; row < rect.bottom; row++) {
      for (let col = rect.left; col < rect.right; col++) {
        const start = table.start + map.positionAt(row, col, table.node);
        if (seen.has(start)) continue;
        seen.add(start);
        const node = tr.doc.nodeAt(start);
        if (!node) continue;
        if (
          (node.attrs.borderStyle ?? null) === patch.borderStyle &&
          (node.attrs.borderWidth ?? null) === patch.borderWidth &&
          (node.attrs.borderColor ?? null) === patch.borderColor &&
          (node.attrs.borderOpacity ?? null) === patch.borderOpacity
        )
          continue;
        tr.setNodeMarkup(start, undefined, { ...node.attrs, ...patch });
        changed = true;
      }
    }
    if (!changed) return false;
    view.dispatch(tr.scrollIntoView());
    return true;
  };

const tableOf = (state: EditorState) => {
  if (!isInTableContext(state)) return null;
  return (
    findTable(selectionCell(state)) ?? findTable(state.selection.$from) ?? null
  );
};

/** 当前表格整体外框状态（未设置 = 继承默认）。 */
export const currentTableBorder = (state: EditorState): BorderState => {
  const table = tableOf(state);
  return table ? readBorder(table.node.attrs) : readBorder(null);
};

/** 表格整体外框（P2-T033）：一次事务写 table 节点 attrs。 */
export const setTableBorder =
  (border: BorderState): EditorCommand =>
  (editor) => {
    const { state, view } = editor;
    const table = tableOf(state);
    if (!table) return false;
    const attrs = borderAttrsOf(border);
    const patch = {
      borderStyle: attrs?.borderStyle ?? null,
      borderWidth: attrs?.borderWidth ?? null,
      borderColor: attrs?.borderColor ?? null,
      borderOpacity: attrs?.borderOpacity ?? null,
    };
    if (
      (table.node.attrs.borderStyle ?? null) === patch.borderStyle &&
      (table.node.attrs.borderWidth ?? null) === patch.borderWidth &&
      (table.node.attrs.borderColor ?? null) === patch.borderColor &&
      (table.node.attrs.borderOpacity ?? null) === patch.borderOpacity
    )
      return false;
    view.dispatch(
      state.tr
        .setNodeMarkup(table.pos, undefined, {
          ...table.node.attrs,
          ...patch,
        })
        .scrollIntoView(),
    );
    return true;
  };

/**
 * 上移/下移当前行。不使用 prosemirror-tables 1.8.5 的 moveTableRow：其
 * convertArrayOfRowsToTableNode 以旧 TableMap 几何重建行，行 attrs（含块
 * id）留在原位而只搬内容——对 KDoc"块 ID 跟随内容"是不变量破坏。这里直接
 * 交换同一对 row 节点对象，id/cell 全部原样随行移动；同一事务内把选区放回
 * 移动后行的同列单元格。列移动不提供（air-editor 亦无此交互）。
 */
const moveRowTo =
  (offset: -1 | 1): EditorCommand =>
  (editor) => {
    const metrics = tableMetrics(editor.state);
    if (!metrics) return false;
    const target = metrics.row + offset;
    if (target < 0 || target >= metrics.rows) return false;
    const { state, view } = editor;
    const tableResult = findTable(selectionCell(state));
    if (!tableResult) return false;
    const rows: ProseMirrorNode[] = [];
    tableResult.node.forEach((rowNode) => rows.push(rowNode));
    const moved = rows[metrics.row];
    rows[metrics.row] = rows[target];
    rows[target] = moved;
    const newTable = tableResult.node.type.create(tableResult.node.attrs, rows);
    const tr = state.tr;
    const tableStart = tableResult.start - 1;
    tr.replaceWith(
      tableStart,
      tableStart + tableResult.node.nodeSize,
      newTable,
    );
    // 选区跟随移动的行：同列、同一相对段落位置（TextSelection.near 兜底）。
    const map = TableMap.get(newTable);
    const cellPos = map.positionAt(target, metrics.col, newTable);
    const $cell = tr.doc.resolve(tableResult.start + cellPos);
    tr.setSelection(TextSelection.near($cell));
    tr.scrollIntoView();
    view.dispatch(tr);
    return true;
  };

export const moveTableRowUp: EditorCommand = moveRowTo(-1);
export const moveTableRowDown: EditorCommand = moveRowTo(1);

/**
 * 将指定行的位置移动到目标索引（行拖拽排序）。
 */
export const moveTableRow = (
  editor: Editor,
  tablePos: number,
  fromIndex: number,
  toIndex: number,
): boolean => {
  if (fromIndex === toIndex) return false;
  const { state, view } = editor;
  const tableNode = state.doc.nodeAt(tablePos);
  if (!tableNode || tableNode.type.name !== "table") return false;
  if (!canEditBlockAt(state, tablePos)) return false;
  const rowCount = tableNode.childCount;
  if (
    fromIndex < 0 ||
    fromIndex >= rowCount ||
    toIndex < 0 ||
    toIndex >= rowCount
  )
    return false;

  const rows: ProseMirrorNode[] = [];
  tableNode.forEach((rowNode) => rows.push(rowNode));
  const [movedRow] = rows.splice(fromIndex, 1);
  rows.splice(toIndex, 0, movedRow);

  const newTable = tableNode.type.create(tableNode.attrs, rows);
  const tr = state.tr.replaceWith(
    tablePos,
    tablePos + tableNode.nodeSize,
    newTable,
  );
  view.dispatch(tr);
  return true;
};

/**
 * 将指定列的位置移动到目标索引（列拖拽排序）。
 *
 * 仅适用于无合并单元格的表格：实现按"行内单元格下标 == 列号"搬运单元格，
 * 合并单元格（colspan/rowspan）下这个假设不成立（各行 content 数量与 map
 * 列数不一致），部分行会被换位、部分行不动，列内容错位。含合并格时直接
 * 拒绝（导轨侧同步禁用拖拽，见 TableInsertGuide.canReorderColumns）。
 */
export const moveTableColumn = (
  editor: Editor,
  tablePos: number,
  fromIndex: number,
  toIndex: number,
): boolean => {
  if (fromIndex === toIndex) return false;
  const { state, view } = editor;
  const tableNode = state.doc.nodeAt(tablePos);
  if (!tableNode || tableNode.type.name !== "table") return false;
  if (!canEditBlockAt(state, tablePos)) return false;
  let merged = false;
  tableNode.descendants((node) => {
    if (
      (node.type.name === "tableCell" || node.type.name === "tableHeader") &&
      ((typeof node.attrs.colspan === "number" && node.attrs.colspan > 1) ||
        (typeof node.attrs.rowspan === "number" && node.attrs.rowspan > 1))
    )
      merged = true;
  });
  if (merged) return false;
  const map = TableMap.get(tableNode);
  if (
    fromIndex < 0 ||
    fromIndex >= map.width ||
    toIndex < 0 ||
    toIndex >= map.width
  )
    return false;

  const newRows: ProseMirrorNode[] = [];
  tableNode.forEach((rowNode) => {
    const cells: ProseMirrorNode[] = [];
    rowNode.forEach((cellNode) => cells.push(cellNode));
    if (fromIndex < cells.length && toIndex < cells.length) {
      const [movedCell] = cells.splice(fromIndex, 1);
      cells.splice(toIndex, 0, movedCell);
    }
    newRows.push(rowNode.type.create(rowNode.attrs, cells));
  });

  const newTable = tableNode.type.create(tableNode.attrs, newRows);
  const tr = state.tr.replaceWith(
    tablePos,
    tablePos + tableNode.nodeSize,
    newTable,
  );
  view.dispatch(tr);
  return true;
};

/**
 * 在指定 table 节点的指定列索引之后插入一列（辅助点点击使用）。colIndex
 * 传 -1 表示"在第 0 列之前插入"（表格左缘的插入点）。
 */
export const insertTableColumnAtIndex = (
  editor: Editor,
  tablePos: number,
  colIndex: number,
): boolean => {
  const { state, view } = editor;
  const tableNode = state.doc.nodeAt(tablePos);
  if (!tableNode || tableNode.type.name !== "table") return false;
  if (!canEditBlockAt(state, tablePos)) return false;
  const map = TableMap.get(tableNode);
  const safeCol = Math.max(0, Math.min(colIndex, map.width - 1));
  const cellOffset = map.positionAt(0, safeCol, tableNode);
  const cellPos = tablePos + 1 + cellOffset;
  try {
    const tr = state.tr.setSelection(CellSelection.create(state.doc, cellPos));
    view.dispatch(tr);
    return colIndex < 0
      ? insertTableColumnBefore(editor)
      : insertTableColumnAfter(editor);
  } catch {
    return false;
  }
};

/**
 * 在指定 table 节点的指定行索引之后插入一行（辅助点点击使用）。rowIndex
 * 传 -1 表示"在第 0 行之前插入"（表格上缘的插入点）。
 */
export const insertTableRowAtIndex = (
  editor: Editor,
  tablePos: number,
  rowIndex: number,
): boolean => {
  const { state, view } = editor;
  const tableNode = state.doc.nodeAt(tablePos);
  if (!tableNode || tableNode.type.name !== "table") return false;
  if (!canEditBlockAt(state, tablePos)) return false;
  const map = TableMap.get(tableNode);
  const safeRow = Math.max(0, Math.min(rowIndex, map.height - 1));
  const cellOffset = map.positionAt(safeRow, 0, tableNode);
  const cellPos = tablePos + 1 + cellOffset;
  try {
    const tr = state.tr.setSelection(CellSelection.create(state.doc, cellPos));
    view.dispatch(tr);
    return rowIndex < 0
      ? addRowBefore(editor.state, view.dispatch)
      : addRowAfter(editor.state, view.dispatch);
  } catch {
    return false;
  }
};

/** Tab/Shift-Tab 单元格导航（列表 sink/lift 之后的兜底分支，见 extensions.ts）。 */
export const nextCell = (direction: 1 | -1) => goToNextCell(direction);

export interface TableSelectionKind {
  type: "row" | "col" | "all" | "cells";
  rowIndex?: number;
  colIndex?: number;
}

/** 判定当前选区形态（整行选择、整列选择、全选或多单元格选区）。 */
export const tableSelectionKind = (
  state: EditorState,
): TableSelectionKind | null => {
  if (!isCellSelection(state.selection)) return null;
  const rect = selectedRect(state);
  const isFullWidth = rect.left === 0 && rect.right === rect.map.width;
  const isFullHeight = rect.top === 0 && rect.bottom === rect.map.height;
  if (isFullWidth && isFullHeight) return { type: "all" };
  if (isFullWidth && rect.bottom - rect.top === 1)
    return { type: "row", rowIndex: rect.top };
  if (isFullHeight && rect.right - rect.left === 1)
    return { type: "col", colIndex: rect.left };
  return { type: "cells" };
};

/** 选中表格指定行（整行单元格进入 CellSelection）。 */
export const selectTableRow = (
  editor: Editor,
  tablePos: number,
  rowIndex: number,
): boolean => {
  const { state, view } = editor;
  const tableNode = state.doc.nodeAt(tablePos);
  if (!tableNode || tableNode.type.name !== "table") return false;
  const map = TableMap.get(tableNode);
  if (rowIndex < 0 || rowIndex >= map.height) return false;
  const fromOffset = map.positionAt(rowIndex, 0, tableNode);
  const toOffset = map.positionAt(rowIndex, map.width - 1, tableNode);
  const fromPos = tablePos + 1 + fromOffset;
  const toPos = tablePos + 1 + toOffset;
  try {
    const $anchor = state.doc.resolve(fromPos);
    const $head = state.doc.resolve(toPos);
    const sel = new CellSelection($anchor, $head);
    view.dispatch(state.tr.setSelection(sel));
    return true;
  } catch {
    return false;
  }
};

/** 选中表格指定列（整列单元格进入 CellSelection）。 */
export const selectTableColumn = (
  editor: Editor,
  tablePos: number,
  colIndex: number,
): boolean => {
  const { state, view } = editor;
  const tableNode = state.doc.nodeAt(tablePos);
  if (!tableNode || tableNode.type.name !== "table") return false;
  const map = TableMap.get(tableNode);
  if (colIndex < 0 || colIndex >= map.width) return false;
  const fromOffset = map.positionAt(0, colIndex, tableNode);
  const toOffset = map.positionAt(map.height - 1, colIndex, tableNode);
  const fromPos = tablePos + 1 + fromOffset;
  const toPos = tablePos + 1 + toOffset;
  try {
    const $anchor = state.doc.resolve(fromPos);
    const $head = state.doc.resolve(toPos);
    const sel = new CellSelection($anchor, $head);
    view.dispatch(state.tr.setSelection(sel));
    return true;
  } catch {
    return false;
  }
};

/** 全选表格（全部单元格进入 CellSelection）。 */
export const selectAllTable = (editor: Editor, tablePos: number): boolean => {
  const { state, view } = editor;
  const tableNode = state.doc.nodeAt(tablePos);
  if (!tableNode || tableNode.type.name !== "table") return false;
  const map = TableMap.get(tableNode);
  const fromOffset = map.positionAt(0, 0, tableNode);
  const toOffset = map.positionAt(map.height - 1, map.width - 1, tableNode);
  const fromPos = tablePos + 1 + fromOffset;
  const toPos = tablePos + 1 + toOffset;
  try {
    const $anchor = state.doc.resolve(fromPos);
    const $head = state.doc.resolve(toPos);
    const sel = new CellSelection($anchor, $head);
    view.dispatch(state.tr.setSelection(sel));
    return true;
  } catch {
    return false;
  }
};

/**
 * 均分列宽：
 * - 已定宽表格保持当前总宽不变，按列数均分回写整数 colwidth（避免窄表点击后突然弹满整页）；
 * - 无 colwidth 的旧表格保持等宽自适应（清理残留的局部 colwidth）。
 */
export const distributeTableColumnsEvenly = (
  editor: Editor,
  tablePos: number,
): boolean => {
  const { state, view } = editor;
  const tableNode = state.doc.nodeAt(tablePos);
  if (!tableNode || tableNode.type.name !== "table") return false;
  if (!canEditBlockAt(state, tablePos)) return false;
  let tr = state.tr;
  const oldWidths = extractTableColumnWidths(tableNode);
  if (oldWidths !== null) {
    const total = Math.max(
      oldWidths.length,
      oldWidths.reduce((sum, width) => sum + width, 0),
    );
    const evenWidths = roundPreservingSum(
      new Array<number>(oldWidths.length).fill(1),
      total,
      1,
    ).map((width) => Math.min(CONTRACT_MAX_WIDTH, Math.max(1, width)));
    applyTableColumnWidths(tr, tablePos, evenWidths);
  } else {
    tableNode.descendants((node, pos) => {
      if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
        if (node.attrs.colwidth) {
          tr = tr.setNodeMarkup(tablePos + 1 + pos, undefined, {
            ...node.attrs,
            colwidth: null,
          });
        }
      }
    });
  }
  if (tr.docChanged) {
    view.dispatch(tr);
  }
  return true;
};
