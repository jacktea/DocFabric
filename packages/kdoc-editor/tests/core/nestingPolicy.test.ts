import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { getSchema, type JSONContent } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { undo } from "@tiptap/pm/history";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  MAX_STRUCTURAL_NESTING_DEPTH as TIPTAP_MAX_DEPTH,
  STRUCTURAL_CONTAINERS as TIPTAP_STRUCTURAL_CONTAINERS,
} from "../../../kdoc-tiptap/src/nesting.mjs";
import {
  FAQ_ANSWER_RESTRICTION,
  MAX_STRUCTURAL_NESTING_DEPTH,
  STRUCTURAL_CONTAINERS,
  allowedConvertTargetsAt,
  blockContent,
  canConvertBlockAt,
  canInsertBlockKindAt,
  computeDualTrackHandlePositions,
  createEditorExtensions,
  createTableContent,
  deleteBlockTransaction,
  dragBlockRange,
  duplicateBlockTransaction,
  editorExtensions,
  editorStatePlugins,
  filterInsertItemsForPos,
  filterSlashItems,
  insertKinds,
  isElementVisibleInStage,
  moveBlockTransaction,
  planBlockConvert,
  planBlockDragMove,
  planBlockInsert,
  planMarkdownPasteTransaction,
  planPasteSliceTransaction,
  planSnippetCopyInsertTransaction,
  planSnippetDetachTransaction,
  removeTable,
  sanitizeTablePasteSlice,
  selectionDeepestBlockPos,
  selectionSubBlockPos,
  slashInsertTarget,
  tableEditingPlugin,
  toKdocInput,
} from "../../src/core/index.ts";

const schema = getSchema(editorExtensions);

function findBlockPosById(state: EditorState, id: string): number {
  let found = -1;
  state.doc.descendants((node, pos) => {
    if (found < 0 && node.attrs?.id === id) {
      found = pos;
      return false;
    }
    return true;
  });
  assert.ok(found >= 0, `expected block with id=${id}`);
  return found;
}

function assertValidKdoc(state: EditorState, label: string) {
  const kdocInput = toKdocInput(state.doc.toJSON() as JSONContent);
  const res = tiptapToKdoc(kdocInput);
  if (!res.ok) {
    assert.fail(
      `${label} produced invalid KDoc: ${res.issues.map((i) => `${i.code}@${i.path}:${i.message}`).join("; ")}`,
    );
  }
  return res.value;
}

test("nestingPolicy constants match P2-T127 kdoc-tiptap rules 100%", () => {
  assert.equal(MAX_STRUCTURAL_NESTING_DEPTH, TIPTAP_MAX_DEPTH);
  assert.deepEqual(
    [...STRUCTURAL_CONTAINERS].sort(),
    [...TIPTAP_STRUCTURAL_CONTAINERS].sort(),
  );
});

test("canInsertBlockKindAt enforces R1 (table), R2 (tabs), R3 (depth 3), list exclusion, and FAQ restriction", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      // 1. table -> tableCell (depth 1)
      {
        type: "table",
        attrs: { id: "t_root" },
        content: [
          {
            type: "tableRow",
            attrs: { id: "tr_1" },
            content: [
              {
                type: "tableCell",
                attrs: { id: "tc_1" },
                content: [{ type: "paragraph", attrs: { id: "p_in_cell" } }],
              },
            ],
          },
        ],
      },
      // 2. tabs -> tab (depth 1)
      {
        type: "tabs",
        attrs: { id: "tabs_root" },
        content: [
          {
            type: "tab",
            attrs: { id: "tab_1", label: "A" },
            content: [{ type: "paragraph", attrs: { id: "p_in_tab" } }],
          },
        ],
      },
      // 3. details(1) -> callout(2) -> blockquote(3) -> bulletList -> listItem -> paragraph (depth 3)
      {
        type: "details",
        attrs: { id: "d_1", summary: "S" },
        content: [
          {
            type: "callout",
            attrs: { id: "c_2", kind: "info" },
            content: [
              {
                type: "blockquote",
                attrs: { id: "q_3" },
                content: [
                  {
                    type: "bulletList",
                    attrs: { id: "bl_list" },
                    content: [
                      {
                        type: "listItem",
                        attrs: { id: "li_1" },
                        content: [
                          { type: "paragraph", attrs: { id: "p_depth3" } },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      // 4. bulletList -> listItem -> bulletList -> listItem -> paragraph (structural depth 0)
      {
        type: "bulletList",
        attrs: { id: "l_outer" },
        content: [
          {
            type: "listItem",
            attrs: { id: "li_outer" },
            content: [
              {
                type: "bulletList",
                attrs: { id: "l_inner" },
                content: [
                  {
                    type: "listItem",
                    attrs: { id: "li_inner" },
                    content: [
                      { type: "paragraph", attrs: { id: "p_in_lists" } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  const state = EditorState.create({ doc, schema });

  const inCellPos = findBlockPosById(state, "p_in_cell");
  assert.equal(canInsertBlockKindAt(state, inCellPos, "table"), false);
  assert.equal(canInsertBlockKindAt(state, inCellPos, "details"), true);
  assert.equal(canInsertBlockKindAt(state, inCellPos, "callout"), true);
  assert.equal(canInsertBlockKindAt(state, inCellPos, "bulletList"), true);
  assert.equal(canInsertBlockKindAt(state, inCellPos, "image"), true);
  assert.equal(canInsertBlockKindAt(state, inCellPos, "tabs"), true);

  // FAQ restriction intersects: snippetRef forbidden inside FAQ even at depth 1
  assert.equal(
    canInsertBlockKindAt(
      state,
      inCellPos,
      "snippetRef",
      FAQ_ANSWER_RESTRICTION,
    ),
    false,
  );
  assert.equal(
    canInsertBlockKindAt(state, inCellPos, "callout", FAQ_ANSWER_RESTRICTION),
    true,
  );

  const inTabPos = findBlockPosById(state, "p_in_tab");
  assert.equal(canInsertBlockKindAt(state, inTabPos, "tabs"), false);
  assert.equal(canInsertBlockKindAt(state, inTabPos, "table"), true);

  const depth3Pos = findBlockPosById(state, "p_depth3");
  for (const structural of [
    "details",
    "tabs",
    "callout",
    "steps",
    "table",
    "blockquote",
  ]) {
    assert.equal(
      canInsertBlockKindAt(state, depth3Pos, structural),
      false,
      `depth 3 must forbid inserting ${structural}`,
    );
  }
  for (const nonStructural of [
    "paragraph",
    "heading-2",
    "bulletList",
    "codeBlock",
    "image",
    "mathBlock",
  ]) {
    assert.equal(
      canInsertBlockKindAt(state, depth3Pos, nonStructural),
      true,
      `depth 3 must allow inserting ${nonStructural}`,
    );
  }

  // Plain lists do not count toward structural depth
  const inListsPos = findBlockPosById(state, "p_in_lists");
  assert.equal(canInsertBlockKindAt(state, inListsPos, "table"), true);
  assert.equal(canInsertBlockKindAt(state, inListsPos, "details"), true);
  assert.equal(canInsertBlockKindAt(state, inListsPos, "tabs"), true);

  // Filter helper consistency (slash + insert menu)
  const filteredDepth3 = filterInsertItemsForPos(insertKinds, state, depth3Pos);
  assert.equal(
    filteredDepth3.some(([k]) => STRUCTURAL_CONTAINERS.has(k)),
    false,
  );
  const slashItems = insertKinds.map(([kind, label]) => ({ kind, label }));
  const filteredSlashTable = filterSlashItems(slashItems, "", {
    state,
    anchorPos: inCellPos,
  });
  assert.equal(
    filteredSlashTable.some((item) => item.kind === "table"),
    false,
  );
});

test("canConvertBlockAt and planBlockConvert forbid creating depth 4 containers while allowing non-structural targets", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "details",
        attrs: { id: "d1", summary: "S" },
        content: [
          {
            type: "callout",
            attrs: { id: "c2", kind: "info" },
            content: [
              {
                type: "table",
                attrs: { id: "t3" },
                content: [
                  {
                    type: "tableRow",
                    attrs: { id: "r3" },
                    content: [
                      {
                        type: "tableCell",
                        attrs: { id: "tc3" },
                        content: [
                          {
                            type: "paragraph",
                            attrs: { id: "p_d3" },
                            content: [{ type: "text", text: "depth 3" }],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  const state = EditorState.create({ doc, schema });
  const pPos = findBlockPosById(state, "p_d3");

  assert.equal(canConvertBlockAt(state, pPos, "blockquote"), false);
  assert.equal(canConvertBlockAt(state, pPos, "callout"), false);
  assert.equal(canConvertBlockAt(state, pPos, "heading-2"), true);
  assert.equal(canConvertBlockAt(state, pPos, "bulletList"), true);

  const allowed = allowedConvertTargetsAt(state, pPos);
  assert.equal(allowed.has("blockquote"), false);
  assert.equal(allowed.has("callout"), false);
  assert.equal(allowed.has("heading-2"), true);

  assert.equal(planBlockConvert(state, pPos, "callout"), null);
  const headingTr = planBlockConvert(state, pPos, "heading-2");
  assert.ok(headingTr);
  const next = state.apply(headingTr);
  assertValidKdoc(next, "depth-3 convert to heading");
});

test("planBlockInsert inserts table and atom blocks inside containers and appends sibling empty paragraph in same parent", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "details",
        attrs: { id: "d1", summary: "详情" },
        content: [{ type: "paragraph", attrs: { id: "d_p1" } }],
      },
    ],
  });
  let state = EditorState.create({
    doc,
    plugins: editorStatePlugins(),
  });
  const emptyPos = findBlockPosById(state, "d_p1");

  // Insert a table inside details
  const tableTr = planBlockInsert(state, emptyPos, createTableContent(2, 2));
  assert.ok(tableTr);
  state = state.apply(tableTr);
  assert.equal(state.doc.childCount, 1);
  assert.equal(state.doc.child(0).child(0).type.name, "table");
  assertValidKdoc(state, "table inserted inside details");

  // Insert an image inside first tableCell: appends empty paragraph inside same tableCell
  const cellParaPos = findBlockPosById(
    state,
    state.doc.child(0).child(0).child(0).child(0).child(0).attrs.id,
  );
  const imgTr = planBlockInsert(
    state,
    cellParaPos,
    { type: "image", attrs: { id: "img_cell", assetId: "ast_1" } },
    () => "p_after_img",
  );
  assert.ok(imgTr);
  state = state.apply(imgTr);
  const cell = state.doc.child(0).child(0).child(0).child(0);
  assert.equal(cell.childCount, 2);
  assert.equal(cell.child(0).type.name, "image");
  assert.equal(cell.child(1).type.name, "paragraph");
  assert.equal(cell.child(1).attrs.id, "p_after_img");
  // Selection lands inside the newly appended paragraph in the same cell
  assert.equal(
    selectionDeepestBlockPos(state),
    findBlockPosById(state, "p_after_img"),
  );
  assertValidKdoc(state, "image inside tableCell with trailing paragraph");

  // Attempting to insert nested table inside tableCell is blocked
  const blocked = planBlockInsert(
    state,
    findBlockPosById(state, "p_after_img"),
    createTableContent(2, 2),
  );
  assert.equal(blocked, null);
});

test("deleteBlockTransaction and removeTable preserve container invariants with single-step undo", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "details",
        attrs: { id: "d1", summary: "折叠" },
        content: [
          {
            type: "table",
            attrs: { id: "t_sole" },
            content: [
              {
                type: "tableRow",
                attrs: { id: "r1" },
                content: [
                  {
                    type: "tableCell",
                    attrs: { id: "c1" },
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "p_cell" },
                        content: [{ type: "text", text: "唯一表格" }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  let state = EditorState.create({
    doc,
    plugins: editorStatePlugins(),
  });
  const cellTextPos = findBlockPosById(state, "p_cell") + 1;
  state = state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, cellTextPos)),
  );

  const fakeEditor = {
    state,
    view: {
      dispatch(tr: import("@tiptap/pm/state").Transaction) {
        state = state.apply(tr);
      },
    },
  } as unknown as import("@tiptap/core").Editor;

  assert.equal(removeTable(fakeEditor), true);
  assert.equal(state.doc.childCount, 1);
  assert.equal(state.doc.child(0).type.name, "details");
  assert.equal(state.doc.child(0).childCount, 1);
  assert.equal(state.doc.child(0).child(0).type.name, "paragraph");
  assertValidKdoc(state, "after removeTable sole table in details");

  // Single-step Cmd/Ctrl+Z undo restores the full table intact
  let undone = false;
  undo(state, (tr) => {
    state = state.apply(tr);
    undone = true;
  });
  assert.equal(undone, true);
  assert.equal(state.doc.child(0).child(0).type.name, "table");
  assert.equal(state.doc.child(0).child(0).attrs.id, "t_sole");
  assertValidKdoc(state, "after single-step undo of removeTable");

  // deleteBlockTransaction on sole paragraph inside tableCell keeps tableCell valid
  const pCellPos = findBlockPosById(state, "p_cell");
  const delTr = deleteBlockTransaction(state, pCellPos, () => "p_reborn");
  assert.ok(delTr);
  const afterDelCell = state.apply(delTr);
  const cellNode = afterDelCell.doc.child(0).child(0).child(0).child(0);
  assert.equal(cellNode.type.name, "tableCell");
  assert.equal(cellNode.childCount, 1);
  assert.equal(cellNode.child(0).type.name, "paragraph");
  assert.equal(cellNode.child(0).attrs.id, "p_reborn");
  assertValidKdoc(afterDelCell, "delete sole block in tableCell");
});

test("arbitrary depth duplicate and moveBlockTransaction operate within parent container", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "callout",
        attrs: { id: "c1", kind: "info" },
        content: [
          {
            type: "paragraph",
            attrs: { id: "p1" },
            content: [{ type: "text", text: "第一段" }],
          },
          {
            type: "paragraph",
            attrs: { id: "p2" },
            content: [{ type: "text", text: "第二段" }],
          },
        ],
      },
    ],
  });
  let state = EditorState.create({ doc, plugins: editorStatePlugins() });
  const p1Pos = findBlockPosById(state, "p1");
  const moveDown = moveBlockTransaction(state, p1Pos, "down");
  assert.ok(moveDown);
  state = state.apply(moveDown);
  assert.equal(state.doc.child(0).child(0).attrs.id, "p2");
  assert.equal(state.doc.child(0).child(1).attrs.id, "p1");

  const dupTr = duplicateBlockTransaction(
    state,
    findBlockPosById(state, "p2"),
    () => "p2_copy",
  );
  assert.ok(dupTr);
  state = state.apply(dupTr);
  assert.equal(state.doc.child(0).childCount, 3);
  assert.equal(state.doc.child(0).child(1).attrs.id, "p2_copy");
  assertValidKdoc(state, "duplicate & move inside callout");
});

test("clipboardPaste, markdownPaste, dragReorder, and snippetCopy flatten disallowed nesting and pass tiptapToKdoc", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "table",
        attrs: { id: "t_host" },
        content: [
          {
            type: "tableRow",
            attrs: { id: "r_host" },
            content: [
              {
                type: "tableCell",
                attrs: { id: "c_host" },
                content: [{ type: "paragraph", attrs: { id: "p_in_cell" } }],
              },
            ],
          },
        ],
      },
      {
        type: "tabs",
        attrs: { id: "tabs_host" },
        content: [
          {
            type: "tab",
            attrs: { id: "tab_host", label: "主标签" },
            content: [{ type: "paragraph", attrs: { id: "p_in_tab" } }],
          },
        ],
      },
      {
        type: "callout",
        attrs: { id: "callout_with_tbl", kind: "warning" },
        content: [createTableContent(1, 1)],
      },
      {
        type: "details",
        attrs: { id: "d_sole", summary: "外层" },
        content: [
          {
            type: "paragraph",
            attrs: { id: "p_sole_d" },
            content: [{ type: "text", text: "唯一子块" }],
          },
        ],
      },
    ],
  });
  const baseState = EditorState.create({ doc, plugins: editorStatePlugins() });

  // 1. HTML / Slice paste: nested table inside tableCell gets flattened
  const cellPos = findBlockPosById(baseState, "p_in_cell");
  const cellState = baseState.apply(
    baseState.tr.setSelection(TextSelection.create(baseState.doc, cellPos + 1)),
  );
  const nestedTableNode = schema.nodeFromJSON({
    type: "table",
    attrs: { id: "t_pasted" },
    content: [
      {
        type: "tableRow",
        attrs: { id: "r_pasted" },
        content: [
          {
            type: "tableCell",
            attrs: { id: "c_pasted" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "p_pasted_txt" },
                content: [{ type: "text", text: "表内粘贴文本" }],
              },
            ],
          },
        ],
      },
    ],
  });
  const pasted = planPasteSliceTransaction(
    cellState,
    new Slice(Fragment.from(nestedTableNode), 0, 0),
  );
  assert.ok(pasted.flattenedKinds.includes("table"));
  const afterHtmlPaste = cellState.apply(pasted.tr);
  assertValidKdoc(afterHtmlPaste, "flattened table paste inside tableCell");
  assert.ok(
    afterHtmlPaste.doc.textContent.includes("表内粘贴文本"),
    "flattened paste must preserve text",
  );

  // 2. Markdown paste: GFM table inside tableCell gets flattened cleanly
  const win = new Window();
  const mdRes = planMarkdownPasteTransaction(
    cellState,
    "| 列1 | 列2 |\n| --- | --- |\n| 值1 | 值2 |",
    (html) => {
      const parsed = new win.DOMParser().parseFromString(html, "text/html");
      return parsed.body as unknown as globalThis.Node;
    },
  );
  assert.ok(mdRes);
  assert.ok(mdRes.flattenedKinds.includes("table"));
  const afterMdPaste = cellState.apply(mdRes.tr);
  assertValidKdoc(
    afterMdPaste,
    "flattened markdown table paste inside tableCell",
  );
  win.close();

  // 3. Drag reorder: forbid dragging a callout containing a table into tableCell, allow moving sole child out of details
  const calloutPos = findBlockPosById(baseState, "callout_with_tbl");
  const calloutRange = dragBlockRange(
    baseState.doc,
    calloutPos,
    calloutPos + 1,
    calloutPos,
  );
  assert.ok(calloutRange);
  const calloutSlice = baseState.doc.slice(calloutRange.from, calloutRange.to);
  assert.equal(
    planBlockDragMove(
      baseState,
      calloutRange.from,
      calloutRange.to,
      calloutSlice,
      cellPos,
    ),
    null,
    "dragging callout containing table into tableCell must be blocked",
  );

  const solePos = findBlockPosById(baseState, "p_sole_d");
  const soleRange = dragBlockRange(
    baseState.doc,
    solePos,
    solePos + 1,
    solePos,
  );
  assert.ok(soleRange);
  const soleSlice = baseState.doc.slice(soleRange.from, soleRange.to);
  const dragOutTr = planBlockDragMove(
    baseState,
    soleRange.from,
    soleRange.to,
    soleSlice,
    0,
  );
  assert.ok(dragOutTr);
  const afterDragOut = baseState.apply(dragOutTr);
  assertValidKdoc(
    afterDragOut,
    "dragging sole child out of details preserves container",
  );

  // 4. Snippet copy & detach inside tableCell / tabs: disallowed nested table/tabs degrade cleanly
  const snippetKdoc = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "table",
        id: "snp_tbl",
        content: [
          {
            type: "tableRow",
            id: "snp_tr",
            content: [
              {
                type: "tableCell",
                id: "snp_tc",
                content: [
                  {
                    type: "paragraph",
                    id: "snp_p",
                    content: [{ type: "text", text: "片段表格内文" }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  const plannedCopy = planSnippetCopyInsertTransaction(
    cellState,
    cellPos,
    snippetKdoc,
  );
  assert.equal(plannedCopy.result.inserted, true);
  assert.ok(plannedCopy.result.degradedKinds.includes("table"));
  assert.ok(plannedCopy.tr);
  assertValidKdoc(
    cellState.apply(plannedCopy.tr),
    "snippet copy flattened in tableCell",
  );

  // Detach snippetRef inside tabs containing nested tabs
  const docWithSnippetRef = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "tabs",
        attrs: { id: "tabs_outer" },
        content: [
          {
            type: "tab",
            attrs: { id: "tab_outer", label: "外标签" },
            content: [
              {
                type: "snippetRef",
                attrs: { id: "ref_in_tab", snippetId: "snp_1", revision: 1 },
              },
            ],
          },
        ],
      },
    ],
  });
  const refState = EditorState.create({
    doc: docWithSnippetRef,
    plugins: editorStatePlugins(),
  });
  const nestedTabsSnippet = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "tabs",
        id: "inner_tabs",
        content: [
          {
            type: "tab",
            id: "inner_tab",
            attrs: { label: "内标签" },
            content: [
              {
                type: "paragraph",
                id: "inner_p",
                content: [{ type: "text", text: "标签正文" }],
              },
            ],
          },
        ],
      },
    ],
  };
  const plannedDetach = planSnippetDetachTransaction(
    refState,
    "ref_in_tab",
    nestedTabsSnippet,
  );
  assert.equal(plannedDetach.result.inserted, true);
  assert.ok(plannedDetach.result.degradedKinds.includes("tabs"));
  assert.ok(plannedDetach.tr);
  assertValidKdoc(
    refState.apply(plannedDetach.tr),
    "snippet detach flattened in tabs",
  );
});

test("dual-track collision avoidance separates outer and inner handles, and visibility guard hides collapsed details/inactive tabs", () => {
  const outerTable = schema.nodeFromJSON(createTableContent(2, 2));
  const innerPara = schema.nodeFromJSON({
    type: "paragraph",
    attrs: { id: "p_inner" },
  });
  const placement = computeDualTrackHandlePositions({
    outerBox: {
      pos: 0,
      id: "t1",
      top: 100,
      left: 64,
      width: 400,
      height: 80,
      line: 14,
    },
    outerNode: outerTable,
    innerBox: {
      pos: 5,
      id: "p_inner",
      top: 108,
      left: 72,
      width: 180,
      height: 24,
      line: 12,
      depth: 4,
      containerType: "tableCell",
      inTableCell: true,
    },
    innerNode: innerPara,
    activeLayer: "inner",
  });
  assert.ok(placement.outer);
  assert.ok(placement.inner);
  assert.equal(placement.outer.hidden, false);
  assert.equal(placement.outer.raised, true);
  // Outer raised handle bottom (top + 24) must stay above inner handle top
  assert.ok(
    placement.outer.top + 24 <= placement.inner.top,
    `expected outer (${placement.outer.top}) above inner (${placement.inner.top})`,
  );

  // Visibility guard checks collapsed details & inactive tab
  const win = new Window();
  const stage = win.document.createElement("div") as unknown as HTMLElement;
  const details = win.document.createElement(
    "details",
  ) as unknown as HTMLDetailsElement;
  const body = win.document.createElement("div") as unknown as HTMLElement;
  body.className = "kdoc-details-body";
  const child = win.document.createElement("p") as unknown as HTMLElement;
  body.appendChild(child as unknown as Node);
  details.appendChild(body as unknown as Node);
  stage.appendChild(details as unknown as Node);
  win.document.body.appendChild(stage as unknown as Node);

  assert.equal(isElementVisibleInStage(child, stage), false);
  details.open = true;
  assert.equal(isElementVisibleInStage(child, stage), true);

  // Tabs inactive check
  const tabs = win.document.createElement("div") as unknown as HTMLElement;
  tabs.className = "kdoc-tabs";
  tabs.setAttribute("data-kdoc-tabs-active", "0");
  const panels = win.document.createElement("div") as unknown as HTMLElement;
  panels.className = "kdoc-tabs-panels";
  const tab0 = win.document.createElement("section") as unknown as HTMLElement;
  tab0.className = "kdoc-tab";
  const tab1 = win.document.createElement("section") as unknown as HTMLElement;
  tab1.className = "kdoc-tab";
  const p0 = win.document.createElement("p") as unknown as HTMLElement;
  const p1 = win.document.createElement("p") as unknown as HTMLElement;
  tab0.appendChild(p0 as unknown as Node);
  tab1.appendChild(p1 as unknown as Node);
  panels.appendChild(tab0 as unknown as Node);
  panels.appendChild(tab1 as unknown as Node);
  tabs.appendChild(panels as unknown as Node);
  stage.appendChild(tabs as unknown as Node);

  assert.equal(isElementVisibleInStage(p0, stage), true);
  assert.equal(isElementVisibleInStage(p1, stage), false);
  tabs.setAttribute("data-kdoc-tabs-active", "1");
  assert.equal(isElementVisibleInStage(p0, stage), false);
  assert.equal(isElementVisibleInStage(p1, stage), true);
  win.close();
});

test("selectionSubBlockPos and slashInsertTarget pinpoint sub-blocks inside containers", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "details",
        attrs: { id: "d1", summary: "S" },
        content: [
          {
            type: "paragraph",
            attrs: { id: "p_sub" },
            content: [{ type: "text", text: "/table" }],
          },
          {
            type: "image",
            attrs: { id: "img_sub", assetId: "a1" },
          },
        ],
      },
    ],
  });
  const pPos = findBlockPosById(EditorState.create({ doc, schema }), "p_sub");
  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, pPos + 7),
  });
  assert.equal(selectionSubBlockPos(state), pPos);
  const slashTarget = slashInsertTarget(state.doc, state.selection.$from);
  assert.equal(slashTarget.anchor.pos, pPos);

  const imgPos = findBlockPosById(state, "img_sub");
  const nodeState = EditorState.create({
    doc,
    selection: NodeSelection.create(doc, imgPos),
  });
  assert.equal(selectionSubBlockPos(nodeState), imgPos);
  assert.equal(selectionDeepestBlockPos(nodeState), imgPos);
});

test("tableEditingPlugin handlePaste sanitizes nested tables inside pasted cells while preserving flat cell grids", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      {
        type: "table",
        attrs: { id: "outer_tbl" },
        content: [
          {
            type: "tableRow",
            attrs: { id: "outer_tr1" },
            content: [
              {
                type: "tableCell",
                attrs: { id: "outer_td1" },
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "outer_p1" },
                    content: [{ type: "text", text: "TARGET_CELL" }],
                  },
                ],
              },
              {
                type: "tableCell",
                attrs: { id: "outer_td2" },
                content: [
                  {
                    type: "paragraph",
                    attrs: { id: "outer_p2" },
                    content: [{ type: "text", text: "NEXT_CELL" }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  const baseState = EditorState.create({ doc, plugins: editorStatePlugins() });
  const cellPos = findBlockPosById(baseState, "outer_p1");
  let curState = baseState.apply(
    baseState.tr.setSelection(TextSelection.create(baseState.doc, cellPos + 1)),
  );

  // Nested table inside pasted tableCell must be flattened while preserving text
  const nestedPasteTable = schema.nodeFromJSON({
    type: "table",
    attrs: { id: "pasted_outer" },
    content: [
      {
        type: "tableRow",
        attrs: { id: "pasted_r" },
        content: [
          {
            type: "tableCell",
            attrs: { id: "pasted_c" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "pasted_p_out" },
                content: [{ type: "text", text: "PASTED_OUTER" }],
              },
              {
                type: "table",
                attrs: { id: "pasted_inner" },
                content: [
                  {
                    type: "tableRow",
                    attrs: { id: "pasted_ir" },
                    content: [
                      {
                        type: "tableCell",
                        attrs: { id: "pasted_ic" },
                        content: [
                          {
                            type: "paragraph",
                            attrs: { id: "pasted_ip" },
                            content: [{ type: "text", text: "PASTED_INNER" }],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  const rawSlice = new Slice(Fragment.from(nestedPasteTable), 0, 0);
  const sanitized = sanitizeTablePasteSlice(rawSlice, curState);
  assert.equal(sanitized.content.child(0).type.name, "table");

  const plugin = tableEditingPlugin();
  const fakeView = {
    editable: true,
    get state() {
      return curState;
    },
    dispatch(tr: import("@tiptap/pm/state").Transaction) {
      curState = curState.apply(tr);
    },
  };
  const handled = plugin.props.handlePaste?.(
    fakeView as never,
    { target: null, clipboardData: null } as unknown as ClipboardEvent,
    rawSlice,
  );
  assert.equal(handled, true);
  assertValidKdoc(
    curState,
    "tableEditingPlugin handlePaste flattened nested table",
  );
  assert.ok(curState.doc.textContent.includes("PASTED_OUTER"));
  assert.ok(curState.doc.textContent.includes("PASTED_INNER"));
});
