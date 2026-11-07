// P2-T031 表格显示契约扩展的单元测试：tableDisplay 纯逻辑（合同边界、保存
// 边界剥离）、mergeCells/splitCell/单元格底色的真实 state 事务链、合并态
// KDoc 往返。无 DOM：schema 经 getSchema 构建，命令经 (state, dispatch) 直连
// 调用（与 table-commands.test.ts 同一 harness 口径）。列宽拖拽的 DOM 交互
// 由浏览器走查覆盖（headless 才有真实几何），这里覆盖其数值域纯函数。
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  createEditorExtensions,
  editorStatePlugins,
  toKdocInput,
} from "@docfabric/kdoc-editor/core";
import {
  mergeTableCells,
  splitTableCells,
  setCellBackground,
  currentCellBackground,
  currentCellBackgroundOpacity,
  currentCellBorder,
  setCellBorder,
  currentTableBorder,
  setTableBorder,
  canMergeTableCells,
  canSplitTableCells,
  type EditorCommand,
} from "@docfabric/kdoc-editor/core";
import { UNSET_BORDER } from "@docfabric/kdoc-editor/core";
import {
  EDITOR_DRAG_MIN_WIDTH,
  cellBackgroundStyle,
  cellWidthStyle,
  clampDragWidth,
  isContractWidth,
  isResolvedColwidth,
  isUnsetOrPartialColwidth,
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

const cell = (id: string, text = "", attrs: Record<string, unknown> = {}) => ({
  type: "tableCell",
  attrs: { id, ...attrs },
  content: [paragraph(`${id}-p`, text)],
});

const header = (id: string, attrs: Record<string, unknown> = {}) => ({
  type: "tableHeader",
  attrs: { id, ...attrs },
  content: [paragraph(`${id}-p`)],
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
  ],
});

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

/** 把光标扩展为覆盖 (rowA,colA)..(rowB,colB) 的 CellSelection（map 坐标）。 */
const selectCells = (
  holder: { state: EditorState },
  rowA: number,
  colA: number,
  rowB: number,
  colB: number,
) => {
  const table = (holder.state.doc.toJSON() as unknown as AnyNode).content?.[1];
  assert.ok(table, "table not found");
  const rowNodes = table.content ?? [];
  const posOf = (r: number, c: number) => {
    // doc 内定位：第 r 行第 c 格的段落锚点；CellSelection 锚点是"格节点
    // 起始 token 的位置"（prosemirror-tables cellAround 口径）= 段落位 - 1。
    const cells = rowNodes[r]?.content ?? [];
    const target = `${String(cells[c]?.attrs?.id)}-p`;
    let pos = -1;
    holder.state.doc.descendants((node, p) => {
      if (node.type.name === "paragraph" && node.attrs.id === target) pos = p;
    });
    assert.ok(pos > 0, `cell paragraph not found r${r}c${c}`);
    return pos - 1;
  };
  holder.state = holder.state.apply(
    holder.state.tr.setSelection(
      CellSelection.create(
        holder.state.doc,
        posOf(rowA, colA),
        posOf(rowB, colB),
      ),
    ),
  );
};

const tableOf = (state: EditorState): AnyNode => {
  const json = state.doc.toJSON() as unknown as AnyNode;
  const table = json.content?.find((n) => n.type === "table");
  assert.ok(table, "table missing");
  return table;
};

const mapOf = (state: EditorState) => {
  let tableNode: import("@tiptap/pm/model").Node | null = null;
  let tablePos = -1;
  state.doc.descendants((node, pos) => {
    if (node.type.name === "table") {
      tableNode = node;
      tablePos = pos;
    }
  });
  assert.ok(tableNode, "table node missing");
  return { tableNode, tablePos, map: TableMap.get(tableNode) };
};

/** 按 TableMap 行列坐标选择（合并态表格里行内 content 下标 ≠ map 列号）。 */
const selectCellsByMap = (
  holder: { state: EditorState },
  rowA: number,
  colA: number,
  rowB: number,
  colB: number,
) => {
  const { tableNode, tablePos, map } = mapOf(holder.state);
  const posOf = (row: number, col: number) =>
    tablePos + 1 + map.positionAt(row, col, tableNode);
  holder.state = holder.state.apply(
    holder.state.tr.setSelection(
      new CellSelection(
        holder.state.doc.resolve(posOf(rowA, colA)),
        holder.state.doc.resolve(posOf(rowB, colB)),
      ),
    ),
  );
};

const cellsOf = (table: AnyNode): AnyNode[] => {
  const result: AnyNode[] = [];
  for (const tr of table.content ?? [])
    for (const cellNode of tr.content ?? []) result.push(cellNode);
  return result;
};

const assertKdocRoundtrip = (state: EditorState) => {
  const kdoc = tiptapToKdoc(toKdocInput(state.doc.toJSON() as never) as never);
  assert.equal(kdoc.ok, true, JSON.stringify(kdoc.ok ? [] : kdoc.issues));
  const back = kdocToTiptap(kdoc.value as never);
  assert.equal(back.ok, true);
};

// ---------- tableDisplay 纯逻辑（合同数值域） ----------

test("合同宽度判定：整数 1..2000，拒绝 0/负数/小数/字符串/null", () => {
  assert.equal(isContractWidth(1), true);
  assert.equal(isContractWidth(2000), true);
  assert.equal(isContractWidth(480), true);
  assert.equal(isContractWidth(0), false);
  assert.equal(isContractWidth(-120), false);
  assert.equal(isContractWidth(120.5), false);
  assert.equal(isContractWidth("120px"), false);
  assert.equal(isContractWidth(null), false);
});

test("colwidth 合同形态：非空已解析数组；PM 部分定宽（含 null）可识别", () => {
  assert.equal(isResolvedColwidth([480]), true);
  assert.equal(isResolvedColwidth([480, 320]), true);
  assert.equal(isResolvedColwidth([]), false);
  assert.equal(isResolvedColwidth([480, null]), false);
  assert.equal(isResolvedColwidth([480, 320.5]), false);
  assert.equal(isResolvedColwidth("120px"), false);
  assert.equal(isResolvedColwidth(null), false);
  assert.equal(isUnsetOrPartialColwidth([120, null]), true);
  assert.equal(isUnsetOrPartialColwidth([null, null]), true);
  // PM 的 0 填充（addColSpan/fixTables 未知列宽）同属"部分未定宽"。
  assert.equal(isUnsetOrPartialColwidth([452, 0]), true);
  assert.equal(isUnsetOrPartialColwidth([0, 0]), true);
  // 已解析数组（无 null 项）不属于"含未定宽"形态——保存边界原样保留。
  assert.equal(isUnsetOrPartialColwidth([120]), false);
  assert.equal(isUnsetOrPartialColwidth([480, 320]), false);
  // 含其他非法元素（越界整数/字符串）同样不剥离，原样交给适配器 fail-closed。
  assert.equal(isUnsetOrPartialColwidth([5000]), false);
  assert.equal(isUnsetOrPartialColwidth(["120"]), false);
  assert.equal(isUnsetOrPartialColwidth(null), false);
});

test("拖拽夹紧：四舍五入、下限 70（CSS min-width 同口径）、上限 2000", () => {
  assert.equal(clampDragWidth(120.4), 120);
  assert.equal(clampDragWidth(120.6), 121);
  assert.equal(clampDragWidth(10), 70);
  assert.equal(clampDragWidth(EDITOR_DRAG_MIN_WIDTH), 70);
  assert.equal(clampDragWidth(9999), 2000);
});

test("单元格呈现 style：底色 6 位 hex、透明度 rgba、宽度为跨列之和；非法值返回 null", () => {
  assert.equal(cellBackgroundStyle("#dbeafe"), "background-color: #dbeafe");
  assert.equal(
    cellBackgroundStyle("#dbeafe", 100),
    "background-color: #dbeafe",
  );
  assert.equal(
    cellBackgroundStyle("#dbeafe", 70),
    "background-color: rgba(219, 234, 254, 0.7)",
  );
  // 非法透明度回退 100（不写 alpha），非法颜色仍返回 null。
  assert.equal(cellBackgroundStyle("#dbeafe", 0), "background-color: #dbeafe");
  assert.equal(cellBackgroundStyle("#fff", 50), null);
  assert.equal(cellBackgroundStyle(null, 50), null);
  assert.equal(cellBackgroundStyle("rgb(1,2,3)"), null);
  assert.equal(cellWidthStyle([480, 320]), "width: 800px");
  assert.equal(cellWidthStyle([120]), "width: 120px");
  assert.equal(cellWidthStyle([480, null]), null);
  assert.equal(cellWidthStyle(null), null);
});

// ---------- 保存边界（唯一保存边界的剥离定案） ----------

test("保存边界：缺省 span/未定宽/无底色剥离，旧表格（无 attrs 键）逐字节不变", () => {
  const legacy = tableDoc([
    row("tr-1", [cell("c-11", "甲"), cell("c-12", "乙")]),
    row("tr-2", [cell("c-21", "丙"), cell("c-22", "丁")]),
  ]);
  const input = JSON.parse(JSON.stringify(legacy)) as JSONContentish;
  const output = toKdocInput(structuredClone(input));
  assert.deepEqual(output, input);
});

type JSONContentish = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: JSONContentish[];
  text?: string;
};

test("保存边界：显式缺省值剥离后不落盘（含 backgroundColor null）", () => {
  const doc = tableDoc([
    row("tr-1", [
      cell("c-11", "甲", {
        colspan: 1,
        rowspan: 1,
        colwidth: null,
        backgroundColor: null,
      }),
      cell("c-12", "乙"),
    ]),
  ]);
  const output = toKdocInput(structuredClone(doc) as JSONContentish);
  const table = output.content?.find((n) => n.type === "table");
  const c11 = table?.content?.[0].content?.[0];
  assert.deepEqual(c11?.attrs, { id: "c-11" });
});

test("保存边界：真实合并/列宽/底色进入 KDoc；PM 部分定宽按未定宽剥离", () => {
  const doc = tableDoc([
    row("tr-1", [
      cell("c-11", "甲", {
        colspan: 2,
        backgroundColor: "#dbeafe",
        colwidth: [480, 320],
      }),
    ]),
    row("tr-2", [
      cell("c-21", "丙", { rowspan: 2, colwidth: [120, null] }),
      cell("c-22", "丁"),
    ]),
  ]);
  const output = toKdocInput(structuredClone(doc) as JSONContentish);
  const table = output.content?.find((n) => n.type === "table");
  assert.deepEqual(table?.content?.[0].content?.[0]?.attrs, {
    id: "c-11",
    colspan: 2,
    backgroundColor: "#dbeafe",
    colwidth: [480, 320],
  });
  // [120, null] 是 PM 未定宽形态 → 整组剥离；rowspan: 2 是真实合并语义，保留。
  assert.deepEqual(table?.content?.[1].content?.[0]?.attrs, {
    id: "c-21",
    rowspan: 2,
  });
});

test("保存边界：含非法元素的 colwidth 不剥离（适配器 fail-closed 防线不破）", () => {
  const doc = tableDoc([
    row("tr-1", [cell("c-11", "甲", { colwidth: [5000] })]),
  ]);
  const output = toKdocInput(structuredClone(doc) as JSONContentish);
  const c11 = output.content?.find((n) => n.type === "table")?.content?.[0]
    .content?.[0];
  assert.deepEqual(c11?.attrs, { id: "c-11", colwidth: [5000] });
  const adapted = tiptapToKdoc(output as never);
  assert.equal(adapted.ok, false, "越界 colwidth 必须被适配器拒绝");
});

test("保存边界：P2-T033 底色透明度/边框/表格外框——缺省与 100% 剥离，真实值保留", () => {
  const doc = tableDoc([
    row("tr-1", [
      cell("c-11", "甲", {
        backgroundColor: "#dbeafe",
        backgroundOpacity: 60,
        borderStyle: "solid",
        borderWidth: 2,
        borderColor: "#2563eb",
        borderOpacity: 100,
      }),
      cell("c-12", "乙", {
        backgroundColor: "#dbeafe",
        backgroundOpacity: 100,
        borderStyle: null,
        borderWidth: null,
        borderColor: null,
        borderOpacity: null,
      }),
      cell("c-13", "丙", { borderStyle: "none" }),
    ]),
  ]);
  // 表格外框：真实值保留。
  const borderedTable = structuredClone(doc) as JSONContentish;
  const tableNode = borderedTable.content?.find((n) => n.type === "table");
  assert.ok(tableNode);
  tableNode.attrs = {
    id: "tbl-1",
    borderStyle: "dashed",
    borderWidth: 3,
    borderColor: "#94a3b8",
    borderOpacity: 80,
  };
  const output = toKdocInput(borderedTable);
  const table = output.content?.find((n) => n.type === "table");
  assert.deepEqual(table?.attrs, {
    id: "tbl-1",
    borderStyle: "dashed",
    borderWidth: 3,
    borderColor: "#94a3b8",
    borderOpacity: 80,
  });
  const cells = table?.content?.[0].content ?? [];
  assert.deepEqual(cells[0]?.attrs, {
    id: "c-11",
    backgroundColor: "#dbeafe",
    backgroundOpacity: 60,
    borderStyle: "solid",
    borderWidth: 2,
    borderColor: "#2563eb",
  });
  // 100% 是缺省语义；null 边框四件套全部剥离。
  assert.deepEqual(cells[1]?.attrs, {
    id: "c-12",
    backgroundColor: "#dbeafe",
  });
  // 显式 none 与未设置可区分。
  assert.deepEqual(cells[2]?.attrs, { id: "c-13", borderStyle: "none" });
  const adapted = tiptapToKdoc(output as never);
  assert.equal(adapted.ok, true);
});

test("保存边界：旧表格没有 attrs 键时保存后仍无 table.attrs", () => {
  const legacy = tableDoc([row("tr-1", [cell("c-11", "甲")])]);
  const output = toKdocInput(structuredClone(legacy) as JSONContentish);
  const table = output.content?.find((n) => n.type === "table");
  assert.deepEqual(table?.attrs, { id: "tbl-1" });
});

// ---------- merge/split/底色（真实 appendTransaction 链） ----------

const plainTable = () =>
  tableDoc([
    row("tr-1", [cell("c-11", "甲"), cell("c-12", "乙")]),
    row("tr-2", [cell("c-21", "丙"), cell("c-22", "丁")]),
  ]);

/** 3×2 表（两行三列）：列 2 在合并矩形之外，验证行覆盖限制的合法合并。 */
const wideTable = () =>
  tableDoc([
    row("tr-1", [cell("c-11", "甲"), cell("c-12", "乙"), cell("c-13", "丙")]),
    row("tr-2", [cell("c-21", "丁"), cell("c-22", "戊"), cell("c-23", "己")]),
  ]);

test("合并限制：整行跨度（多行选区横跨整表宽度）被拒绝且零副作用", () => {
  const holder = holderFor(plainTable());
  selectCells(holder, 0, 0, 1, 1);
  // 2 列表全宽矩形：合并后首行下方各行无格可放（KDoc 每行 ≥1 格），拒绝。
  assert.equal(canMergeTableCells(holder.state), false);
  const before = holder.state.doc.toJSON();
  assert.equal(run(holder, mergeTableCells), false);
  assert.deepEqual(holder.state.doc.toJSON(), before);
  // 单行选区不受该限制：2 列表横向合并合法。
  selectCells(holder, 0, 0, 0, 1);
  assert.equal(canMergeTableCells(holder.state), true);
  assert.ok(run(holder, mergeTableCells));
  const cells = cellsOf(tableOf(holder.state));
  assert.equal(cells.length, 3, "横向合并后 1+2 格");
  assert.equal(cells[0].attrs?.colspan, 2);
  assertKdocRoundtrip(holder.state);
});

test("mergeCells：3 列表 (0,0)-(1,1) 合并为 colspan=2+rowspan=2，每行保持 ≥1 格", () => {
  const holder = holderFor(wideTable());
  assert.equal(canMergeTableCells(holder.state), false, "光标态不可合并");
  selectCells(holder, 0, 0, 1, 1);
  assert.equal(canMergeTableCells(holder.state), true);
  assert.ok(run(holder, mergeTableCells));
  const table = tableOf(holder.state);
  assert.equal(table.content?.length, 2);
  assert.equal(cellsOf(table).length, 3, "合并后 2+1 格");
  const merged = table.content?.[0].content?.[0];
  assert.equal(merged?.attrs?.colspan, 2);
  assert.equal(merged?.attrs?.rowspan, 2);
  assert.equal(merged?.content?.[0].content?.[0]?.text, "甲");
  assert.equal(
    table.content?.[0].content?.[1]?.attrs?.id,
    "c-13",
    "行外格保留",
  );
  assert.equal(
    table.content?.[1].content?.[0]?.attrs?.id,
    "c-23",
    "下行格保留",
  );
  assertKdocRoundtrip(holder.state);
});

test("合并态 KDoc 往返：colspan/rowspan 保留，splitCell 还原 2×3", () => {
  const holder = holderFor(wideTable());
  selectCells(holder, 0, 0, 1, 1);
  assert.ok(run(holder, mergeTableCells));
  const merged = tableOf(holder.state).content?.[0].content?.[0];
  assert.equal(merged?.attrs?.rowspan, 2);
  // 光标在合并格内 → canSplit true；拆分还原 2×3（prosemirror-tables 把
  // 合并内容留在首格，其余格为空格并自动补块 ID）。
  assert.equal(canSplitTableCells(holder.state), true);
  assert.ok(run(holder, splitTableCells));
  const cells = cellsOf(tableOf(holder.state));
  assert.equal(cells.length, 6, "拆分还原 6 格");
  for (const cellNode of cells) {
    assert.equal(cellNode.attrs?.colspan ?? 1, 1);
    assert.equal(cellNode.attrs?.rowspan ?? 1, 1);
  }
  assertKdocRoundtrip(holder.state);
});

test("合并态单元格自身：判定为可拆分而非可合并，按钮不会再空转", () => {
  // 回归 2026-11-04：合并后选区收拢成"单格 CellSelection"，旧实现把跨 2 列
  // 的矩形当多格选区 → canMerge 恒真，合并/拆分按钮永远走 mergeCells 而
  // mergeCells 对同一单元格返回 false，表现为"合并后无法拆分"。
  const holder = holderFor(wideTable());
  selectCells(holder, 0, 0, 0, 1);
  assert.ok(run(holder, mergeTableCells));
  assert.equal(canMergeTableCells(holder.state), false, "单格选区不可合并");
  assert.equal(canSplitTableCells(holder.state), true, "合并格可拆分");
  assert.ok(run(holder, splitTableCells));
  assert.equal(cellsOf(tableOf(holder.state)).length, 6);
  assertKdocRoundtrip(holder.state);
});

test("拆分入口：光标/节点选区落在合并格上同样可拆分", () => {
  const holder = holderFor(wideTable());
  selectCells(holder, 0, 0, 1, 0);
  assert.ok(run(holder, mergeTableCells));

  // 1) 光标（TextSelection）落在合并格内容里
  let pos = -1;
  holder.state.doc.descendants((node, p) => {
    if (node.type.name === "paragraph" && node.attrs.id === "c-11-p") pos = p;
  });
  assert.ok(pos > 0);
  holder.state = holder.state.apply(
    holder.state.tr.setSelection(
      TextSelection.near(holder.state.doc.resolve(pos + 1)),
    ),
  );
  assert.equal(canSplitTableCells(holder.state), true);
  assert.ok(run(holder, splitTableCells));

  // 2) 重新合并后，节点选区命中合并格
  selectCellsByMap(holder, 0, 0, 1, 0);
  assert.ok(run(holder, mergeTableCells));
  const mergedPos = (() => {
    let found = -1;
    holder.state.doc.descendants((node, p) => {
      if (
        found < 0 &&
        node.type.spec.tableRole === "cell" &&
        node.attrs.rowspan === 2
      )
        found = p;
    });
    return found;
  })();
  assert.ok(mergedPos > 0);
  holder.state = holder.state.apply(
    holder.state.tr.setSelection(
      NodeSelection.create(holder.state.doc, mergedPos),
    ),
  );
  assert.equal(canSplitTableCells(holder.state), true);
  assert.ok(run(holder, splitTableCells));
  for (const cellNode of cellsOf(tableOf(holder.state))) {
    assert.equal(cellNode.attrs?.colspan ?? 1, 1);
    assert.equal(cellNode.attrs?.rowspan ?? 1, 1);
  }
  assertKdocRoundtrip(holder.state);
});

test("合并吸附：选区部分覆盖相邻合并格时扩张到整格后合并成功", () => {
  // 回归 2026-11-04：A=row0 cols0-1、B=row1 cols1-2 均已合并；选中 A 与
  // (1,0) 时矩形右缘切过 B，prosemirror-tables 直接拒绝。修复为把矩形扩张
  // 到完整覆盖 B（B 整体已被 CellSelection 高亮），再合并。
  const holder = holderFor(
    tableDoc([
      row("tr-1", [
        cell("c-11", "甲"),
        cell("c-12", "乙"),
        cell("c-13", "丙"),
        cell("c-14", "丁"),
      ]),
      row("tr-2", [
        cell("c-21", "戊"),
        cell("c-22", "己"),
        cell("c-23", "庚"),
        cell("c-24", "辛"),
      ]),
      row("tr-3", [
        cell("c-31", "壬"),
        cell("c-32", "癸"),
        cell("c-33", "子"),
        cell("c-34", "丑"),
      ]),
    ]),
  );
  selectCells(holder, 0, 0, 0, 1);
  assert.ok(run(holder, mergeTableCells));
  selectCells(holder, 1, 1, 1, 2);
  assert.ok(run(holder, mergeTableCells));

  selectCellsByMap(holder, 0, 0, 1, 0);
  assert.equal(canMergeTableCells(holder.state), true);
  assert.ok(run(holder, mergeTableCells));

  const table = tableOf(holder.state);
  const merged = table.content?.[0].content?.[0];
  assert.equal(merged?.attrs?.colspan, 3, "矩形扩张到 B 的右缘");
  assert.equal(merged?.attrs?.rowspan, 2);
  assert.equal(table.content?.[1].content?.length, 1, "行内仅剩 col3");
  assert.equal(table.content?.[2].content?.length, 4, "行外整行原样");
  assertKdocRoundtrip(holder.state);
});

test("合并边界：只贴右边界（left>0）的多行选符合法，不再被误拒", () => {
  // 旧判定 `rect.right < map.width` 把 left>0 的右贴边选区一并拒绝；实际
  // 只有"覆盖整表宽度"的多行合并才会让被跨行无格可放。
  const holder = holderFor(
    tableDoc([
      row("tr-1", [
        cell("c-11", "甲"),
        cell("c-12", "乙"),
        cell("c-13", "丙"),
        cell("c-14", "丁"),
      ]),
      row("tr-2", [
        cell("c-21", "戊"),
        cell("c-22", "己"),
        cell("c-23", "庚"),
        cell("c-24", "辛"),
      ]),
    ]),
  );
  selectCells(holder, 0, 2, 1, 3);
  assert.equal(canMergeTableCells(holder.state), true);
  assert.ok(run(holder, mergeTableCells));
  const table = tableOf(holder.state);
  const mergedRow2 = (table.content?.[0].content ?? []).find(
    (n) => n.attrs?.colspan === 2,
  );
  assert.equal(mergedRow2?.attrs?.rowspan, 2);
  assert.equal(
    table.content?.[0].content?.[0]?.attrs?.id,
    "c-11",
    "行外格保留",
  );
  assertKdocRoundtrip(holder.state);
});

test("单元格底色：CellSelection 覆盖矩形全部格一次写入并可清除", () => {
  const holder = holderFor(plainTable());
  selectCells(holder, 0, 0, 1, 1);
  assert.ok(run(holder, setCellBackground("#dbeafe")));
  let cells = cellsOf(tableOf(holder.state));
  assert.deepEqual(
    cells.map((c) => c.attrs?.backgroundColor),
    ["#dbeafe", "#dbeafe", "#dbeafe", "#dbeafe"],
  );
  assert.equal(currentCellBackground(holder.state), "#dbeafe");
  assertKdocRoundtrip(holder.state);
  // 清除：置 null → 保存边界剥离 → KDoc 无底色。
  assert.ok(run(holder, setCellBackground(null)));
  cells = cellsOf(tableOf(holder.state));
  assert.ok(cells.every((c) => !c.attrs?.backgroundColor));
  assert.equal(currentCellBackground(holder.state), "");
});

test("单元格底色：同一值重复设置零副作用（无事务）", () => {
  const holder = holderFor(plainTable());
  assert.ok(run(holder, setCellBackground("#dbeafe")));
  const before = holder.state.doc.toJSON();
  assert.equal(run(holder, setCellBackground("#dbeafe")), false);
  assert.deepEqual(holder.state.doc.toJSON(), before);
});

test("单元格底色透明度：颜色+透明度一次事务写入；100% 不落盘", () => {
  const holder = holderFor(plainTable());
  selectCells(holder, 0, 0, 1, 1);
  assert.ok(run(holder, setCellBackground("#dbeafe", 60)));
  let cells = cellsOf(tableOf(holder.state));
  assert.ok(
    cells.every(
      (c) =>
        c.attrs?.backgroundColor === "#dbeafe" &&
        c.attrs?.backgroundOpacity === 60,
    ),
  );
  assert.equal(currentCellBackgroundOpacity(holder.state), 60);
  assert.ok(
    JSON.stringify(toKdocInput(holder.state.doc.toJSON())).includes(
      '"backgroundOpacity":60',
    ),
  );
  // 100% 是缺省语义：不写 attrs。
  assert.ok(run(holder, setCellBackground("#dbeafe", 100)));
  cells = cellsOf(tableOf(holder.state));
  assert.ok(cells.every((c) => !c.attrs?.backgroundOpacity));
  assert.equal(
    run(holder, setCellBackground("#dbeafe", 100)),
    false,
    "100% 与未设置等价，重复设置零事务",
  );
  // 清除颜色时透明度一起清除。
  assert.ok(run(holder, setCellBackground(null)));
  cells = cellsOf(tableOf(holder.state));
  assert.ok(cells.every((c) => !c.attrs?.backgroundOpacity));
  assert.equal(currentCellBackgroundOpacity(holder.state), 100);
});

test("单元格边框：选区逐格写入四件套、恢复默认清零", () => {
  const holder = holderFor(plainTable());
  selectCells(holder, 0, 0, 1, 1);
  assert.ok(
    run(
      holder,
      setCellBorder({
        style: "dashed",
        width: 3,
        color: "#2563eb",
        opacity: 55,
      }),
    ),
  );
  let cells = cellsOf(tableOf(holder.state));
  for (const cellNode of cells) {
    assert.equal(cellNode.attrs?.borderStyle, "dashed");
    assert.equal(cellNode.attrs?.borderWidth, 3);
    assert.equal(cellNode.attrs?.borderColor, "#2563eb");
    assert.equal(cellNode.attrs?.borderOpacity, 55);
  }
  assert.deepEqual(currentCellBorder(holder.state), {
    style: "dashed",
    width: 3,
    color: "#2563eb",
    opacity: 55,
  });
  assertKdocRoundtrip(holder.state);
  // 显式 none：只保留 style，与未设置区分。
  assert.ok(run(holder, setCellBorder({ ...UNSET_BORDER, style: "none" })));
  cells = cellsOf(tableOf(holder.state));
  assert.ok(cells.every((c) => c.attrs?.borderStyle === "none"));
  assert.ok(cells.every((c) => c.attrs?.borderWidth == null));
  // 恢复默认：四件套清零。
  assert.ok(run(holder, setCellBorder(UNSET_BORDER)));
  cells = cellsOf(tableOf(holder.state));
  assert.ok(cells.every((c) => c.attrs?.borderStyle == null));
  assert.deepEqual(currentCellBorder(holder.state), UNSET_BORDER);
});

test("表格外框：写 table 节点 attrs、恢复默认删除；与单元格边框独立", () => {
  const holder = holderFor(plainTable());
  selectCells(holder, 0, 0, 0, 0);
  assert.ok(
    run(
      holder,
      setTableBorder({
        style: "solid",
        width: 2,
        color: "#94a3b8",
        opacity: 80,
      }),
    ),
  );
  assert.equal(tableOf(holder.state).attrs?.borderStyle, "solid");
  assert.equal(tableOf(holder.state).attrs?.borderWidth, 2);
  assert.deepEqual(currentTableBorder(holder.state), {
    style: "solid",
    width: 2,
    color: "#94a3b8",
    opacity: 80,
  });
  // 单元格边框不受表格外框影响。
  assert.equal(currentCellBorder(holder.state).style, null);
  assertKdocRoundtrip(holder.state);
  assert.ok(run(holder, setTableBorder(UNSET_BORDER)));
  assert.equal(tableOf(holder.state).attrs?.borderStyle, null);
  assert.deepEqual(currentTableBorder(holder.state), UNSET_BORDER);
});

test("合并态 + 底色 + 列宽保存→适配器→KDoc 往返逐值一致", () => {
  const doc = tableDoc([
    row("tr-1", [
      header("th-11", { colspan: 2, backgroundColor: "#fef3c7" }),
      header("th-12", {}),
    ]),
    row("tr-2", [
      cell("c-21", "丙", { rowspan: 2, colwidth: [480] }),
      cell("c-22", "丁", { colwidth: [320] }),
    ]),
    row("tr-3", [cell("c-31", "戊"), cell("c-32", "己")]),
  ]);
  const holder = holderFor(doc, "th-11-p");
  assertKdocRoundtrip(holder.state);
  const kdoc = tiptapToKdoc(toKdocInput(holder.state.doc.toJSON() as never));
  assert.equal(kdoc.ok, true);
  const body = JSON.stringify(kdoc.value);
  assert.ok(body.includes('"colspan":2'), "colspan 持久");
  assert.ok(body.includes('"rowspan":2'), "rowspan 持久");
  assert.ok(body.includes('"colwidth":[480]'), "列宽持久");
  assert.ok(body.includes('"backgroundColor":"#fef3c7"'), "底色持久");
  // 表头格（无新 attrs）保持无 attrs 键（适配器 attrsRequired=false）。
  assert.ok(!body.includes('"backgroundColor":"#fef3c7","rowspan"'));
});

// ---------- 合并产生的 PM 0 填充形态：保存边界剥离（与 fixTables 共存） ----------

test("保存边界：PM 合并填充 [452, 0] 与部分定宽 [120, null] 都按未定宽剥离", () => {
  // prosemirror-tables addColSpan 给合并新跨列填 0（fixTables freshColWidth
  // 同语义）；编辑器事务链会保留该形态，唯一保存边界把它解释为"部分列
  // 未定宽"，整组剥离——colspan 保留、无效 colwidth 不落盘。
  const doc = tableDoc([
    row("tr-1", [cell("c-11", "甲", { colspan: 2, colwidth: [452, 0] })]),
    row("tr-2", [
      cell("c-21", "丁", { colwidth: [120] }),
      cell("c-22", "戊", { colwidth: [120, null] }),
    ]),
  ]);
  const output = toKdocInput(structuredClone(doc) as JSONContentish);
  const table = output.content?.find((n) => n.type === "table");
  assert.deepEqual(table?.content?.[0].content?.[0]?.attrs, {
    id: "c-11",
    colspan: 2,
  });
  assert.deepEqual(table?.content?.[1].content?.[0]?.attrs, {
    id: "c-21",
    colwidth: [120],
  });
  assert.deepEqual(table?.content?.[1].content?.[1]?.attrs, { id: "c-22" });
  // 与运行时保存同链路：剥离后经适配器合法。
  const kdoc = tiptapToKdoc(output as never);
  assert.equal(kdoc.ok, true, JSON.stringify(kdoc.ok ? [] : kdoc.issues));
  assert.ok(JSON.stringify(kdoc.value).includes('"colspan":2'));
});
