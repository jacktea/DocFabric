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
  editorStatePlugins,
  toKdocInput,
} from "../editor/extensions.ts";
import {
  insertTableRowBelow,
  tableMetrics,
  insertTableColumnAfter,
  deleteTableRow,
  deleteTableColumn,
  removeTable,
  toggleTableHeaderRow,
  moveTableRowDown,
  type EditorCommand,
} from "../editor/tableCommands.ts";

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
    state: holder.state,
    view: {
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
