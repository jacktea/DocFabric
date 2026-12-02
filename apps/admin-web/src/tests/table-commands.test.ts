// P2-T024 表格结构编辑命令集的单元测试：基于 @tiptap/pm/tables 的行列增删、
// 表头切换、行移动、Tab 单元格导航，以及 KDoc 合法性守护（table ≥1 行、每行
// ≥1 单元格、单元格块 ID 唯一且新增自动补齐）。无 DOM 环境：schema 经
// getSchema 构建，命令经 (state, dispatch) 直连调用（与 tableCommands 的
// wrap 包装一致），事务经 applyTransaction 走真实 appendTransaction（块 ID
// 补齐、history、tableEditing 插件与运行时同链路）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { goToNextCell } from "@tiptap/pm/tables";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createEditorExtensions,
  createTableContent,
  editorStatePlugins,
  toKdocInput,
} from "@docfabric/kdoc-editor/core";
import {
  insertTableRowBelow,
  tableMetrics,
  insertTableColumnBefore,
  insertTableColumnAfter,
  deleteTableRow,
  deleteTableColumn,
  removeTable,
  toggleTableHeaderRow,
  toggleTableHeaderColumn,
  moveTableRowDown,
  insertTableColumnAtIndex,
  insertTableRowAtIndex,
  selectTableRow,
  selectTableColumn,
  selectAllTable,
  tableSelectionKind,
  distributeTableColumnsEvenly,
  moveTableRow,
  moveTableColumn,
  resolvedTableColumnWidths,
  type EditorCommand,
} from "@docfabric/kdoc-editor/core";

type AnyNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: AnyNode[];
  text?: string;
};

const schema = getSchema(createEditorExtensions());

const paragraph = (id: string, text = ""): AnyNode => ({
  type: "paragraph",
  attrs: { id },
  ...(text ? { content: [{ type: "text", text }] } : { content: [] }),
});

const cell = (id: string, text: string, header = false): AnyNode => ({
  type: header ? "tableHeader" : "tableCell",
  attrs: { id },
  content: [paragraph(`${id}-p`, text)],
});

const row = (id: string, cells: AnyNode[]): AnyNode => ({
  type: "tableRow",
  attrs: { id },
  content: cells,
});

const tableDoc = (rows: AnyNode[], extra: AnyNode[] = []): AnyNode => ({
  type: "doc",
  content: [
    paragraph("p-before", "表格前"),
    { type: "table", attrs: { id: "tbl-1" }, content: rows },
    ...extra,
  ],
});

/** Mutable state holder; dispatches run through applyTransaction so the
 * real appendTransaction chain (block-id filler, history, tableEditing
 * fixTables) runs exactly like a live view. anchorId 指定光标落入的段落
 * （默认第一个单元格 c-11-p）。 */
const holderFor = (json: unknown, anchorId = "c-11-p") => {
  const holder = {
    state: EditorState.create({
      doc: schema.nodeFromJSON(json),
      plugins: editorStatePlugins(),
    }),
  };
  let pos = -1;
  holder.state.doc.descendants((node, p) => {
    if (node.type.name === "paragraph" && node.attrs.id === anchorId) pos = p;
  });
  assert.ok(pos > 0, "anchor paragraph not found: " + anchorId);
  holder.state = holder.state.apply(
    holder.state.tr.setSelection(
      TextSelection.near(holder.state.doc.resolve(pos + 1)),
    ),
  );
  return holder;
};

const editorOf = (holder: { state: EditorState }): Editor =>
  ({
    get state() {
      return holder.state;
    },
    view: {
      get state() {
        return holder.state;
      },
      dispatch: (tr: import("@tiptap/pm/state").Transaction) => {
        holder.state = holder.state.applyTransaction(tr).state;
      },
    },
  }) as unknown as Editor;

const run = (holder: { state: EditorState }, command: EditorCommand) =>
  command(editorOf(holder));

/** doc 内全部块 ID：唯一性 + 无空值（appendTransaction 补齐后的不变量）。 */
const blockIds = (state: EditorState) => {
  const ids: unknown[] = [];
  state.doc.descendants((node) => {
    if (node.isBlock) ids.push(node.attrs.id);
  });
  return ids;
};

const assertKdocRoundtrip = (state: EditorState, expectTable = true) => {
  // 与运行时保存同边界：display-only 单元格属性先剥离，再交适配器校验。
  const kdoc = tiptapToKdoc(toKdocInput(state.doc.toJSON() as never) as never);
  assert.equal(kdoc.ok, true, JSON.stringify(kdoc.ok ? [] : kdoc.issues));
  const back = kdocToTiptap(kdoc.value as never);
  assert.equal(back.ok, true);
  const document = back.value as { content?: AnyNode[] };
  const table = document.content?.find((n) => n.type === "table");
  assert.equal(!!table, expectTable, "table presence mismatch");
};

const defaultTable = () =>
  tableDoc([
    row("tr-1", [cell("c-11", "甲"), cell("c-12", "乙")]),
    row("tr-2", [cell("c-21", "丙"), cell("c-22", "丁")]),
  ]);

test("插入行：新行单元格自动获得唯一块 ID 且 KDoc 往返合法", () => {
  const holder = holderFor(defaultTable());
  assert.ok(run(holder, insertTableRowBelow));
  const table = holder.state.doc.toJSON() as unknown as AnyNode;
  const rows = (table.content?.[1].content ?? []) as AnyNode[];
  assert.equal(rows.length, 3);
  const ids = blockIds(holder.state);
  assert.equal(
    new Set(ids.map(String)).size,
    ids.length,
    "duplicate block ids",
  );
  assert.ok(ids.every((id) => typeof id === "string" && id.length > 0));
  assertKdocRoundtrip(holder.state);
});

test("插入列：新单元格补 ID，既有单元格 ID 不变", () => {
  const holder = holderFor(defaultTable());
  const before = blockIds(holder.state).map(String);
  assert.ok(run(holder, insertTableColumnAfter));
  const after = blockIds(holder.state).map(String);
  for (const id of before) assert.ok(after.includes(id), `lost id ${id}`);
  // +2 新单元格 + createAndFill 自动补的两个空段落
  assert.equal(after.length, before.length + 4);
  assertKdocRoundtrip(holder.state);
});

test("删除行：删除光标所在行，其余行 ID 原样保留", () => {
  const holder = holderFor(defaultTable());
  assert.ok(run(holder, deleteTableRow));
  const json = holder.state.doc.toJSON() as unknown as AnyNode;
  const rows = (json.content?.[1].content ?? []) as AnyNode[];
  assert.equal(rows.length, 1);
  // 光标锚在首行 c-11：被删的是 tr-1，剩 tr-2（内容与 ID 一起保留）。
  assert.equal(rows[0].attrs?.id, "tr-2");
  assertKdocRoundtrip(holder.state);
});

test("删除最后一行被拒绝（KDoc table ≥1 行守护），表格原样", () => {
  const holder = holderFor(
    tableDoc([row("tr-1", [cell("c-11", "甲"), cell("c-12", "乙")])]),
  );
  assert.equal(run(holder, deleteTableRow), false);
  const json = holder.state.doc.toJSON() as unknown as AnyNode;
  const rows = (json.content?.[1].content ?? []) as AnyNode[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].attrs?.id, "tr-1");
});

test("删除最后一列被拒绝（每行 ≥1 单元格守护），删除列成功于多列表格", () => {
  const holder = holderFor(tableDoc([row("tr-1", [cell("c-11", "甲")])]));
  assert.equal(run(holder, deleteTableColumn), false);
  const holder2 = holderFor(defaultTable());
  assert.ok(run(holder2, deleteTableColumn));
  const json = holder2.state.doc.toJSON() as unknown as AnyNode;
  const firstRow = ((json.content?.[1].content ?? []) as AnyNode[])[0];
  assert.equal(firstRow.content?.length, 1);
});

test("切换表头行：tableCell ↔ tableHeader 且块 ID 逐格保留", () => {
  const holder = holderFor(defaultTable());
  assert.ok(run(holder, toggleTableHeaderRow));
  let json = holder.state.doc.toJSON() as unknown as AnyNode;
  let rows = (json.content?.[1].content ?? []) as AnyNode[];
  assert.deepEqual(
    rows[0].content?.map((c) => c.type),
    ["tableHeader", "tableHeader"],
  );
  assert.deepEqual(
    rows[1].content?.map((c) => c.type),
    ["tableCell", "tableCell"],
  );
  assert.deepEqual(
    rows[0].content?.map((c) => c.attrs?.id),
    ["c-11", "c-12"],
  );
  assert.ok(tableMetrics(holder.state)?.headerRow);
  // 切回后首行回到 tableCell，ID 不变（KDoc 合法性随之恢复为普通表）。
  assert.ok(run(holder, toggleTableHeaderRow));
  json = holder.state.doc.toJSON() as unknown as AnyNode;
  rows = (json.content?.[1].content ?? []) as AnyNode[];
  assert.deepEqual(
    rows[0].content?.map((c) => c.type),
    ["tableCell", "tableCell"],
  );
  assertKdocRoundtrip(holder.state);
});

test("标题行/列开关固定作用于第一行/第一列，与当前选区无关", () => {
  // 回归 2026-11-05：prosemirror-tables 导出的 toggleHeaderRow/Column 使用
  // deprecated 逻辑（按 selectedRect 切换）。从表格菜单全选表格后点击，会
  // 把整张表都变成表头单元格；现在固定只切换首行/首列。
  const holder = holderFor(defaultTable(), "c-21-p"); // 光标在第二行
  const rowsOf = () =>
    ((holder.state.doc.toJSON() as unknown as AnyNode).content?.[1].content ??
      []) as AnyNode[];

  // 标题行：只动第一行，光标所在第二行不受影响。
  assert.ok(run(holder, toggleTableHeaderRow));
  let rows = rowsOf();
  assert.deepEqual(
    rows[0].content?.map((c) => c.type),
    ["tableHeader", "tableHeader"],
  );
  assert.deepEqual(
    rows[1].content?.map((c) => c.type),
    ["tableCell", "tableCell"],
    "选区所在第二行不受影响",
  );
  assert.equal(tableMetrics(holder.state)?.headerRow, true);
  assert.ok(run(holder, toggleTableHeaderRow));

  // 标题列：只动第一列，第二列保持普通单元格。
  assert.ok(run(holder, toggleTableHeaderColumn));
  rows = rowsOf();
  assert.deepEqual(
    rows.map((r) => r.content?.[0]?.type),
    ["tableHeader", "tableHeader"],
  );
  assert.deepEqual(
    rows.map((r) => r.content?.[1]?.type),
    ["tableCell", "tableCell"],
  );
  assert.equal(tableMetrics(holder.state)?.headerCol, true);
  assert.ok(run(holder, toggleTableHeaderColumn));

  // 同时开启：角落单元格归两个方向共有，保持 header 且不重复切换。
  assert.ok(run(holder, toggleTableHeaderRow));
  assert.ok(run(holder, toggleTableHeaderColumn));
  rows = rowsOf();
  assert.deepEqual(
    rows[0].content?.map((c) => c.type),
    ["tableHeader", "tableHeader"],
  );
  assert.deepEqual(
    rows[1].content?.map((c) => c.type),
    ["tableHeader", "tableCell"],
  );
  // 只关标题行：角落保持 header（仍属于标题列）。
  assert.ok(run(holder, toggleTableHeaderRow));
  rows = rowsOf();
  assert.deepEqual(
    rows[0].content?.map((c) => c.type),
    ["tableHeader", "tableCell"],
  );
  assert.equal(tableMetrics(holder.state)?.headerRow, false);
  assert.equal(tableMetrics(holder.state)?.headerCol, true);
  assertKdocRoundtrip(holder.state);
});

test("表头行在 KDoc 往返中保留（header 单元格混排合法）", () => {
  const holder = holderFor(
    tableDoc([
      row("tr-1", [cell("h-11", "名", true), cell("h-12", "值", true)]),
      row("tr-2", [cell("c-21", "甲"), cell("c-22", "乙")]),
    ]),
    "h-11-p",
  );
  assertKdocRoundtrip(holder.state);
});

test("下移行：行序交换且两行块 ID 原样保留", () => {
  const holder = holderFor(defaultTable());
  assert.ok(run(holder, moveTableRowDown));
  const json = holder.state.doc.toJSON() as unknown as AnyNode;
  const rows = (json.content?.[1].content ?? []) as AnyNode[];
  assert.deepEqual(
    rows.map((r) => r.attrs?.id),
    ["tr-2", "tr-1"],
  );
  assert.deepEqual(
    rows[1].content?.map((c) => c.attrs?.id),
    ["c-11", "c-12"],
  );
});

test("末行末列 Tab 导航自动追加新行并移动选区", () => {
  const holder = holderFor(defaultTable());
  // 定位到最后一个单元格文本（c-22）。
  let pos = -1;
  holder.state.doc.descendants((node, p) => {
    if (node.type.name === "paragraph" && node.attrs.id === "c-22-p")
      pos = p + node.content.size;
  });
  assert.ok(pos > 0);
  holder.state = holder.state.apply(
    holder.state.tr.setSelection(
      TextSelection.near(holder.state.doc.resolve(pos)),
    ),
  );
  // 与 extensions.ts 的 Tab 快捷键链同构：nextCell(1) 失败（末格）时
  // insertTableRowBelow 追加行后再跳入新行首格。
  const editor = editorOf(holder);
  const tab = () =>
    goToNextCell(1)(holder.state, editor.view.dispatch) ||
    (insertTableRowBelow(editor) &&
      goToNextCell(1)(holder.state, editor.view.dispatch));
  assert.ok(tab());
  const json = holder.state.doc.toJSON() as unknown as AnyNode;
  const rows = (json.content?.[1].content ?? []) as AnyNode[];
  assert.equal(rows.length, 3, "Tab at last cell must append a row");
  assertKdocRoundtrip(holder.state);
});

test("删除整表：表格移除且前后段落保留", () => {
  const holder = holderFor(defaultTable());
  assert.ok(run(holder, removeTable));
  const json = holder.state.doc.toJSON() as unknown as AnyNode;
  assert.deepEqual(
    json.content?.map((n) => n.type),
    ["paragraph"],
  );
  assertKdocRoundtrip(holder.state, false);
});

test("tableMetrics 反映行/列数与光标位置", () => {
  const holder = holderFor(defaultTable());
  const metrics = tableMetrics(holder.state);
  assert.equal(metrics?.rows, 2);
  assert.equal(metrics?.cols, 2);
  assert.equal(metrics?.headerRow, false);
  assert.equal(metrics?.headerCol, false);
  assert.equal(
    tableMetrics(
      EditorState.create({ doc: schema.nodeFromJSON(tableDoc([])) }),
    ),
    null,
  );
});

test("createTableContent 产出指定行列数的合法表格且默认每列 100px 并通过 KDoc 校验", () => {
  const table4x3 = createTableContent(3, 4);
  assert.equal(table4x3.type, "table");
  assert.equal(table4x3.content?.length, 3); // 3 行
  assert.equal(table4x3.content?.[0].content?.length, 4); // 4 列
  for (const rowNode of table4x3.content ?? []) {
    for (const cellNode of rowNode.content ?? []) {
      assert.deepEqual(cellNode.attrs?.colwidth, [100]);
    }
  }
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [table4x3],
  });
  assert.deepEqual(
    resolvedTableColumnWidths(doc.child(0)),
    [100, 100, 100, 100],
  );
  const kdocRes = tiptapToKdoc(toKdocInput(doc.toJSON()));
  assert.ok(kdocRes.ok, "4x3 table must be legal KDoc");
});

test("insertTableColumnAtIndex / insertTableRowAtIndex 在指定位置插入并生成合法块 ID", () => {
  const holder = holderFor(defaultTable());
  let tablePos = -1;
  holder.state.doc.descendants((node, pos) => {
    if (node.type.name === "table" && tablePos === -1) {
      tablePos = pos;
    }
  });
  assert.ok(tablePos >= 0);

  // 在第 0 列后插入一列 -> 从 2 列变为 3 列
  const colRes = insertTableColumnAtIndex(editorOf(holder), tablePos, 0);
  assert.equal(colRes, true);
  let metrics = tableMetrics(holder.state);
  assert.equal(metrics?.cols, 3);
  assert.equal(metrics?.rows, 2);

  // 在第 1 行后插入一行 -> 从 2 行变为 3 行
  const rowRes = insertTableRowAtIndex(editorOf(holder), tablePos, 1);
  assert.equal(rowRes, true);
  metrics = tableMetrics(holder.state);
  assert.equal(metrics?.cols, 3);
  assert.equal(metrics?.rows, 3);

  // 验证块 ID 唯一且不变量满足
  const ids = blockIds(holder.state);
  assert.equal(new Set(ids).size, ids.length);
  assertKdocRoundtrip(holder.state);
});

test("insertTableColumnAtIndex / insertTableRowAtIndex 传 -1 在首列/首行之前插入", () => {
  // 表格左缘/上缘的插入圆点（参考设计）用 -1 表达"插到第 0 列/行之前"。
  const holder = holderFor(defaultTable());
  let tablePos = -1;
  holder.state.doc.descendants((node, pos) => {
    if (node.type.name === "table" && tablePos === -1) tablePos = pos;
  });
  assert.ok(tablePos >= 0);

  assert.ok(insertTableColumnAtIndex(editorOf(holder), tablePos, -1));
  const table = (holder.state.doc.toJSON() as AnyNode).content?.[1];
  const rows = (table?.content ?? []) as AnyNode[];
  assert.equal(rows[0].content?.length, 3, "首列之前插入后为 3 列");
  assert.equal(rows[0].content?.[1]?.attrs?.id, "c-11", "原首列后移一列");

  assert.ok(insertTableRowAtIndex(editorOf(holder), tablePos, -1));
  const table2 = (holder.state.doc.toJSON() as AnyNode).content?.[1];
  const rows2 = (table2?.content ?? []) as AnyNode[];
  assert.equal(rows2.length, 3, "首行之前插入后为 3 行");
  assert.equal(rows2[1].attrs?.id, "tr-1", "原首行后移一行");
  assertKdocRoundtrip(holder.state);
});

test("selectTableRow / selectTableColumn / selectAllTable 精确选中并被 tableSelectionKind 识别", () => {
  const holder = holderFor(defaultTable());
  let tablePos = -1;
  holder.state.doc.descendants((node, pos) => {
    if (node.type.name === "table" && tablePos === -1) {
      tablePos = pos;
    }
  });
  assert.ok(tablePos >= 0);

  const editor = editorOf(holder);

  // 1. 选中第 0 行
  const selRowRes = selectTableRow(editor, tablePos, 0);
  assert.equal(selRowRes, true);
  const rowKind = tableSelectionKind(holder.state);
  assert.deepEqual(rowKind, { type: "row", rowIndex: 0 });

  // 2. 选中第 1 列
  const selColRes = selectTableColumn(editor, tablePos, 1);
  assert.equal(selColRes, true);
  const colKind = tableSelectionKind(holder.state);
  assert.deepEqual(colKind, { type: "col", colIndex: 1 });

  // 3. 全选表格
  const selAllRes = selectAllTable(editor, tablePos);
  assert.equal(selAllRes, true);
  const allKind = tableSelectionKind(holder.state);
  assert.deepEqual(allKind, { type: "all" });

  // 4. 均分列宽
  const distRes = distributeTableColumnsEvenly(editor, tablePos);
  assert.equal(distRes, true);
  assertKdocRoundtrip(holder.state);
});

test("moveTableRow / moveTableColumn 拖拽换位保留所有块 ID 与 KDoc 合法性", () => {
  const holder = holderFor(defaultTable());
  let tablePos = -1;
  holder.state.doc.descendants((node, pos) => {
    if (node.type.name === "table" && tablePos === -1) {
      tablePos = pos;
    }
  });
  assert.ok(tablePos >= 0);

  const editor = editorOf(holder);

  // 1. 行换位 (0 -> 1)
  const moveRowRes = moveTableRow(editor, tablePos, 0, 1);
  assert.equal(moveRowRes, true);
  assertKdocRoundtrip(holder.state);

  // 2. 列换位 (0 -> 1)
  const moveColRes = moveTableColumn(editor, tablePos, 0, 1);
  assert.equal(moveColRes, true);
  assertKdocRoundtrip(holder.state);
});

test("含合并单元格的表格拒绝列拖拽换位（行内下标≠map 列号，避免错位）", () => {
  // 回归 2026-11-04：moveTableColumn 按行内 content 下标搬格，合并格会让
  // 各行 content 数与 map 列数不一致，部分行换位、部分不动 → 列内容错位。
  const holder = holderFor(
    tableDoc([
      row("tr-1", [
        {
          type: "tableCell",
          attrs: { id: "c-11", colspan: 2 },
          content: [paragraph("c-11-p", "甲")],
        },
        cell("c-13", "丙"),
      ]),
      row("tr-2", [cell("c-21", "丁"), cell("c-22", "戊"), cell("c-23", "己")]),
    ]),
  );
  let tablePos = -1;
  holder.state.doc.descendants((node, pos) => {
    if (node.type.name === "table" && tablePos === -1) tablePos = pos;
  });
  assert.ok(tablePos >= 0);
  const before = holder.state.doc.toJSON();
  assert.equal(moveTableColumn(editorOf(holder), tablePos, 2, 1), false);
  assert.deepEqual(holder.state.doc.toJSON(), before, "拒绝时零副作用");
});

test("已定宽表格插入列：新列立即获得正整数宽度且总宽不变（不挤出 0px 隐藏列或溢出滚动条）", () => {
  const sizedCell = (
    id: string,
    text: string,
    colwidth: number[],
    colspan = 1,
  ): AnyNode => ({
    type: "tableCell",
    attrs: { id, colwidth, ...(colspan > 1 ? { colspan } : {}) },
    content: [paragraph(`${id}-p`, text)],
  });

  // 1. 普通定宽表：480 + 239 = 719px，光标在首列右侧插列
  const holder = holderFor(
    tableDoc([
      row("tr-1", [
        sizedCell("c-11", "甲", [480]),
        sizedCell("c-12", "乙", [239]),
      ]),
      row("tr-2", [
        sizedCell("c-21", "丙", [480]),
        sizedCell("c-22", "丁", [239]),
      ]),
    ]),
  );
  assert.ok(run(holder, insertTableColumnAfter));
  let table = (holder.state.doc.toJSON() as AnyNode).content?.[1];
  let rows = (table?.content ?? []) as AnyNode[];
  for (const r of rows) {
    assert.equal(r.content?.length, 3);
    const widths = r.content?.map((c) => {
      const cw = c.attrs?.colwidth as number[] | undefined;
      assert.ok(
        Array.isArray(cw) && cw.length === 1 && cw[0] >= 70,
        `resolved width >= 70, got ${JSON.stringify(cw)}`,
      );
      return cw[0];
    });
    assert.equal(
      widths?.reduce((s, w) => s + w, 0),
      719,
      "列宽总和保持 719px 不膨胀",
    );
  }
  assertKdocRoundtrip(holder.state);

  // 2. 通过 insertTableColumnBefore / insertTableColumnAtIndex(-1) 插入首列前同样重算并保持总和
  let tablePos = -1;
  holder.state.doc.descendants((node, pos) => {
    if (node.type.name === "table" && tablePos === -1) tablePos = pos;
  });
  assert.ok(insertTableColumnAtIndex(editorOf(holder), tablePos, -1));
  table = (holder.state.doc.toJSON() as AnyNode).content?.[1];
  rows = (table?.content ?? []) as AnyNode[];
  for (const r of rows) {
    assert.equal(r.content?.length, 4);
    const widths = r.content?.map((c) => (c.attrs?.colwidth as number[])[0]);
    assert.ok(widths?.every((w) => Number.isInteger(w) && w >= 70));
    assert.equal(
      widths?.reduce((s, w) => s + w, 0),
      719,
    );
  }
  assertKdocRoundtrip(holder.state);

  // 3. 含横向合并单元格时在合并区间内部插入列：合并单元格 colwidth 同步补齐为正整数数组（无 0 填充项）
  const mergedHolder = holderFor(
    tableDoc([
      row("tr-1", [sizedCell("c-11", "跨两列", [480, 239], 2)]),
      row("tr-2", [
        sizedCell("c-21", "丙", [480]),
        sizedCell("c-22", "丁", [239]),
      ]),
    ]),
    "c-21-p",
  );
  assert.ok(run(mergedHolder, insertTableColumnAfter));
  const mergedTable = (mergedHolder.state.doc.toJSON() as AnyNode).content?.[1];
  const mergedRow0 = (mergedTable?.content?.[0].content ?? []) as AnyNode[];
  assert.equal(mergedRow0.length, 1);
  assert.equal(mergedRow0[0].attrs?.colspan, 3);
  const mergedCw = mergedRow0[0].attrs?.colwidth as number[];
  assert.equal(mergedCw.length, 3);
  assert.ok(mergedCw.every((w) => Number.isInteger(w) && w >= 70));
  assert.equal(
    mergedCw.reduce((s, w) => s + w, 0),
    719,
  );
  assertKdocRoundtrip(mergedHolder.state);
  // 也在首列之前插入一次，覆盖 insertTableColumnBefore 路径
  assert.ok(run(mergedHolder, insertTableColumnBefore));
  assertKdocRoundtrip(mergedHolder.state);
});

test("未定宽表格插入列仍保持 colwidth 为空（维持等宽自适应形态）", () => {
  const holder = holderFor(defaultTable());
  assert.ok(run(holder, insertTableColumnAfter));
  const table = (holder.state.doc.toJSON() as AnyNode).content?.[1];
  const rows = (table?.content ?? []) as AnyNode[];
  for (const r of rows) {
    for (const c of r.content ?? []) {
      assert.equal(c.attrs?.colwidth ?? null, null);
    }
  }
  assertKdocRoundtrip(holder.state);
});

test("distributeTableColumnsEvenly 对定宽表格保持总宽不变并均分回写 colwidth", () => {
  const sized = tableDoc([
    row("tr-1", [
      {
        type: "tableCell",
        attrs: { id: "c-11", colwidth: [140] },
        content: [paragraph("c-11-p", "甲")],
      },
      {
        type: "tableCell",
        attrs: { id: "c-12", colwidth: [60] },
        content: [paragraph("c-12-p", "乙")],
      },
    ]),
    row("tr-2", [
      {
        type: "tableCell",
        attrs: { id: "c-21", colwidth: [140] },
        content: [paragraph("c-21-p", "丙")],
      },
      {
        type: "tableCell",
        attrs: { id: "c-22", colwidth: [60] },
        content: [paragraph("c-22-p", "丁")],
      },
    ]),
  ]);
  const holder = holderFor(sized);
  let tablePos = -1;
  holder.state.doc.descendants((node, pos) => {
    if (node.type.name === "table" && tablePos === -1) tablePos = pos;
  });
  assert.ok(tablePos >= 0);
  assert.ok(distributeTableColumnsEvenly(editorOf(holder), tablePos));
  const table = (holder.state.doc.toJSON() as AnyNode).content?.[1];
  for (const r of (table?.content ?? []) as AnyNode[]) {
    for (const c of r.content ?? []) {
      assert.deepEqual(c.attrs?.colwidth, [100]);
    }
  }
  assertKdocRoundtrip(holder.state);
});
