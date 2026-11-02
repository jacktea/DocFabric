// 表格结构编辑命令集（P2-T024）。能力吸收自 air-editor `extensions/table/`
// 与其 TableMenu，但命令基座是 `@tiptap/pm/tables`（prosemirror-tables
// 1.8.5，经 @tiptap/pm 已在依赖内，零新增包）。
//
// 与 air-editor 的关键差异（为什么不能照抄）：
// - 它 extend @tiptap/extension-table 自带 columnResizing/colspan；KDoc V1
//   封闭 schema 无 colspan/rowspan/colwidth/backgroundColor —— 合并单元格、
//   列宽拖拽、单元格底色属 P2-E08 契约扩展，本命令集显式不提供。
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
import {
  TextSelection,
  type EditorState,
  type Selection,
} from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  TableMap,
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  findTable,
  goToNextCell,
  isInTable,
  selectionCell,
  selectedRect,
  tableEditing,
  toggleHeaderColumn,
  toggleHeaderRow,
  CellSelection,
} from "@tiptap/pm/tables";

export type EditorCommand = (editor: Editor) => boolean;

/** 编辑器需注册的表格编辑插件（cell 选区/键位/fixTables 一揽子）。 */
export const tableEditingPlugin = () => tableEditing();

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

const wrap =
  (
    fn: (
      state: EditorState,
      dispatch?:
        | ((tr: import("@tiptap/pm/state").Transaction) => void)
        | undefined,
    ) => boolean,
  ): EditorCommand =>
  (editor) =>
    fn(editor.state, editor.view.dispatch);

// 行列数下限守护：KDoc 要求 table ≥1 行、每行 ≥1 单元格。prosemirror-tables
// 的 deleteRow/deleteColumn 在最后一行/列上的行为是删除整表——这里改为拒绝
// 执行（返回 false，菜单按钮按 metrics.rows/cols 置灰），删除整表走显式的
// removeTable，避免误触一键丢表。
export const insertTableRowAbove: EditorCommand = wrap(addRowBefore);
export const insertTableRowBelow: EditorCommand = wrap(addRowAfter);
export const insertTableColumnBefore: EditorCommand = wrap(addColumnBefore);
export const insertTableColumnAfter: EditorCommand = wrap(addColumnAfter);

export const deleteTableRow: EditorCommand = (editor) => {
  const metrics = tableMetrics(editor.state);
  if (!metrics || metrics.rows <= 1) return false;
  return deleteRow(editor.state, editor.view.dispatch);
};

export const deleteTableColumn: EditorCommand = (editor) => {
  const metrics = tableMetrics(editor.state);
  if (!metrics || metrics.cols <= 1) return false;
  return deleteColumn(editor.state, editor.view.dispatch);
};

export const removeTable: EditorCommand = wrap(deleteTable);

export const toggleTableHeaderRow: EditorCommand = wrap(toggleHeaderRow);
export const toggleTableHeaderColumn: EditorCommand = wrap(toggleHeaderColumn);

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

/** Tab/Shift-Tab 单元格导航（列表 sink/lift 之后的兜底分支，见 extensions.ts）。 */
export const nextCell = (direction: 1 | -1) => goToNextCell(direction);
