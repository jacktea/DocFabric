// 2026-11-05 用户报告的表格问题回归测试：
// 1) CellSelection（整行/整列/全表）下"文字类型"要作用于每个选中单元格，
//    而不是只解析到一个表格节点或最后一格；
// 2) 从左上角菜单切完标题行/列后（selectAllTable 留下的全表 CellSelection）
//    文字类型操作仍然可用。
// 无 DOM：schema 经 getSchema 构建，命令接收最小 Editor 形状
// （state/schema/view.dispatch），与 table-commands.test.ts 同一口径。
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createEditorExtensions,
  editorStatePlugins,
  toKdocInput,
} from "@docfabric/kdoc-editor/core";
import {
  selectAllTable,
  selectTableRow,
  selectedCellPositions,
  toggleTableHeaderRow,
} from "@docfabric/kdoc-editor/core";
import {
  convertibleBlocksInSelection,
  convertSelectedBlocks,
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
const tableDoc = (rows: AnyNode[]): AnyNode => ({
  type: "doc",
  content: [
    paragraph("p-before", "表格前"),
    { type: "table", attrs: { id: "tbl-1" }, content: rows },
    paragraph("p-after", "表格后"),
  ],
});
const defaultTable = () =>
  tableDoc([
    row("tr-1", [cell("c-11", "甲"), cell("c-12", "乙")]),
    row("tr-2", [cell("c-21", "丙"), cell("c-22", "丁")]),
  ]);

const holderFor = (json: unknown) => ({
  state: EditorState.create({
    doc: schema.nodeFromJSON(json),
    plugins: editorStatePlugins(),
  }),
});

const editorOf = (holder: { state: EditorState }): Editor =>
  ({
    schema,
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

const tableOf = (state: EditorState) => {
  let tablePos = -1;
  state.doc.descendants((node, pos) => {
    if (node.type.name === "table") tablePos = pos;
  });
  assert.ok(tablePos >= 0, "table not found");
  return { tablePos, table: state.doc.nodeAt(tablePos)! };
};
const cellPosAt = (state: EditorState, rowIndex: number, colIndex: number) => {
  const { tablePos, table } = tableOf(state);
  return (
    tablePos + 1 + TableMap.get(table).positionAt(rowIndex, colIndex, table)
  );
};

const cursorIn = (state: EditorState, pos: number) =>
  state.apply(
    state.tr.setSelection(TextSelection.near(state.doc.resolve(pos + 2), 1)),
  );

const blocksById = (state: EditorState) => {
  const out: Record<string, AnyNode> = {};
  state.doc.descendants((node) => {
    const id = node.attrs?.id;
    if (typeof id === "string") out[id] = node.toJSON() as AnyNode;
  });
  return out;
};

const assertKdocRoundtrip = (state: EditorState) => {
  const kdoc = tiptapToKdoc(toKdocInput(state.doc.toJSON() as never) as never);
  assert.equal(kdoc.ok, true, JSON.stringify(kdoc.ok ? [] : kdoc.issues));
  assert.equal(kdocToTiptap(kdoc.value as never).ok, true);
};

test("普通光标：只改所在单元格的块类型（标题 1），块 ID 稳定", () => {
  const holder = holderFor(defaultTable());
  const cursor = cursorIn(holder.state, cellPosAt(holder.state, 0, 0));
  holder.state = cursor;
  assert.equal(convertSelectedBlocks(editorOf(holder), "heading-1"), true);
  const blocks = blocksById(holder.state);
  assert.equal(blocks["c-11-p"].type, "heading");
  assert.equal(blocks["c-11-p"].attrs?.level, 1);
  assert.equal(blocks["c-12-p"].type, "paragraph");
  assert.equal(blocks["c-21-p"].type, "paragraph");
  assertKdocRoundtrip(holder.state);
});

test("整行 CellSelection：每格的块类型都转换（旧实现只解析到 table 节点）", () => {
  const holder = holderFor(defaultTable());
  const state = holder.state;
  assert.ok(selectTableRow(editorOf(holder), tableOf(state).tablePos, 0));
  const blocks = convertibleBlocksInSelection(holder.state);
  assert.equal(blocks.length, 2, "both selected cells contribute a block");
  assert.equal(convertSelectedBlocks(editorOf(holder), "heading-2"), true);
  const after = blocksById(holder.state);
  assert.equal(after["c-11-p"].type, "heading");
  assert.equal(after["c-11-p"].attrs?.level, 2);
  assert.equal(after["c-12-p"].type, "heading");
  assert.equal(after["c-12-p"].attrs?.level, 2);
  // 未选中的第二行不动。
  assert.equal(after["c-21-p"].type, "paragraph");
  assert.equal(after["c-22-p"].type, "paragraph");
  assertKdocRoundtrip(holder.state);
});

test("全表 CellSelection：可转换块覆盖所有单元格并被去重", () => {
  const holder = holderFor(defaultTable());
  const state = holder.state;
  assert.ok(selectAllTable(editorOf(holder), tableOf(state).tablePos));
  // 4 个单元格去重后正好 4 个块。
  assert.deepEqual(selectedCellPositions(holder.state).length, 4);
  assert.equal(convertibleBlocksInSelection(holder.state).length, 4);
  assert.equal(convertSelectedBlocks(editorOf(holder), "bulletList"), true);
  const after = blocksById(holder.state);
  for (const id of ["c-11-p", "c-12-p", "c-21-p", "c-22-p"]) {
    // 块 ID 稳定性规则：原块 ID 交给第一个替换节点（这里是列表本身），
    // 列表内的新段落由 appendTransaction 补新 ID。
    assert.equal(after[id].type, "bulletList", `${id} becomes a list`);
  }
  let lists = 0;
  holder.state.doc.descendants((node) => {
    if (node.type.name === "bulletList") lists += 1;
  });
  assert.equal(lists, 4);
  assertKdocRoundtrip(holder.state);
});

test("切标题行后的全表选区：文字类型仍可切换（问题 4 回归）", () => {
  const holder = holderFor(defaultTable());
  const state = holder.state;
  const { tablePos } = tableOf(state);
  // 左上角菜单的真实流程：selectAllTable → 切标题行 → 菜单关闭后选区仍在。
  assert.ok(selectAllTable(editorOf(holder), tablePos));
  assert.ok(toggleTableHeaderRow(editorOf(holder)));
  const headerRow = tableOf(holder.state).table.child(0);
  assert.equal(headerRow.child(0).type.name, "tableHeader");
  // 全表选区下把每格内容改成"正文"（从标题 3 → 正文同样走转换）。
  assert.equal(convertSelectedBlocks(editorOf(holder), "heading-3"), true);
  const blocks = blocksById(holder.state);
  assert.equal(blocks["c-11-p"].type, "heading");
  assert.equal(blocks["c-12-p"].type, "heading");
  assert.equal(blocks["c-21-p"].type, "heading");
  assert.equal(convertSelectedBlocks(editorOf(holder), "paragraph"), true);
  const after = blocksById(holder.state);
  assert.equal(after["c-11-p"].type, "paragraph");
  assert.equal(after["c-21-p"].type, "paragraph");
  assert.equal(after["c-11-p"].attrs?.level, undefined);
  assertKdocRoundtrip(holder.state);
});

test("单元格内的顶层列表：光标在列表项内也转换整格顶层块（与块手柄口径一致）", () => {
  const holder = holderFor(
    tableDoc([
      row("tr-1", [
        {
          type: "tableCell",
          attrs: { id: "c-11" },
          content: [
            paragraph("c-11-p", "格前"),
            {
              type: "bulletList",
              attrs: { id: "lst-1" },
              content: [
                {
                  type: "listItem",
                  attrs: { id: "li-1" },
                  content: [paragraph("li-1-p", "项")],
                },
              ],
            },
          ],
        },
        cell("c-12", "乙"),
      ]),
    ]),
  );
  const state = holder.state;
  // 光标落在列表项段落里。
  const listItemPos = cellPosAt(state, 0, 0) + 1;
  let target = -1;
  state.doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.attrs.id === "li-1-p")
      target = pos;
  });
  assert.ok(target > listItemPos);
  holder.state = state.apply(
    state.tr.setSelection(TextSelection.near(state.doc.resolve(target + 1), 1)),
  );
  const blocks = convertibleBlocksInSelection(holder.state);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].node.type.name, "bulletList");
  assert.equal(convertSelectedBlocks(editorOf(holder), "paragraph"), true);
  const after = blocksById(holder.state);
  // 列表摊平为一个段落，原列表 ID 交给这个段落（块 ID 稳定性规则）；
  // 项内段落的 ID 不保留——转换的目标块是列表，不是它的子段落。
  assert.equal(after["lst-1"].type, "paragraph");
  assert.equal(after["li-1-p"], undefined);
  assert.equal(after["c-12-p"].type, "paragraph");
});

test("已是目标类型时不产生事务", () => {
  const holder = holderFor(defaultTable());
  holder.state = cursorIn(holder.state, cellPosAt(holder.state, 0, 0));
  assert.equal(convertSelectedBlocks(editorOf(holder), "paragraph"), false);
});
