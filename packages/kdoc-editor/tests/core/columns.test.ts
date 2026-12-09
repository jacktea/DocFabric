import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { Editor, type JSONContent } from "@tiptap/core";
import { undo } from "@tiptap/pm/history";
import { Fragment, Slice } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { kdocToTiptap, tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  FAQ_ANSWER_RESTRICTION,
  blockContent,
  canInsertBlockKindAt,
  canInsertNodesAt,
  columnsMetrics,
  computePairDragWidths,
  createColumnsContent,
  createEditorExtensions,
  createTableContent,
  deleteCurrentColumn,
  editorExtensions,
  evaluateClassicInsertGate,
  insertColumnAfter,
  insertColumnBefore,
  isInColumnsContext,
  isKindAllowedByRestriction,
  prepareSnippetCopyNodes,
  readColumnsWidths,
  removeColumnsBlock,
  resetColumnsEqualWidth,
  resolvedColumnPercentages,
  resolveNestingContext,
  sanitizeSliceForPos,
  setColumnsGap,
  setColumnsWidths,
  toKdocInput,
  unwrapColumnsBlock,
} from "../../src/core/index.ts";
import { ColumnsNodeView } from "../../src/core/columnsNodeView.ts";

let win: Window;
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

before(() => {
  win = new Window({ url: "http://localhost:5173/", width: 1200, height: 800 });
  const keys = [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "HTMLDivElement",
    "Element",
    "Node",
    "Text",
    "DocumentFragment",
    "Event",
    "MouseEvent",
    "PointerEvent",
    "KeyboardEvent",
    "DOMParser",
    "MutationObserver",
    "getComputedStyle",
  ];
  for (const key of keys) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: (win as unknown as Record<string, unknown>)[key],
    });
  }
});

after(() => {
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  win.close();
});

const extensions = createEditorExtensions({
  imageSourceMode: "external-allowed",
});

function createTestView(docJson: JSONContent) {
  const mount = document.createElement("div");
  document.body.appendChild(mount);
  const editor = new Editor({
    element: mount,
    extensions,
    content: docJson,
  });
  const view = editor.view;
  const cleanup = () => {
    editor.destroy();
    mount.remove();
  };
  return { editor, view, mount, cleanup };
}

function p(id: string, text = ""): JSONContent {
  return {
    type: "paragraph",
    attrs: { id },
    content: text ? [{ type: "text", text }] : [],
  };
}

describe("P2-T147: columns/column registration, commands, nestingPolicy, and ColumnsNodeView", () => {
  test("schema registration strips null gap/width and passes tiptapToKdoc <-> kdocToTiptap round-trip", () => {
    const rawCols = blockContent("columns");
    assert.equal(rawCols.type, "columns");
    assert.equal(rawCols.content?.length, 2);

    const threeCols = createColumnsContent(3, [20, 50, 30]);
    const docJson: JSONContent = {
      type: "doc",
      content: [rawCols, threeCols],
    };

    const editor = new Editor({
      extensions: editorExtensions,
      content: docJson,
    });
    const kdocInput = toKdocInput(editor.getJSON());
    const eqNode = kdocInput.content?.[0];
    assert.equal(eqNode?.type, "columns");
    assert.equal("gap" in (eqNode?.attrs ?? {}), false);
    assert.equal("width" in (eqNode?.content?.[0]?.attrs ?? {}), false);

    const kdocRes = tiptapToKdoc(kdocInput);
    assert.equal(
      kdocRes.ok,
      true,
      kdocRes.ok ? "" : JSON.stringify(kdocRes.issues),
    );
    if (kdocRes.ok) {
      const round = kdocToTiptap(kdocRes.value);
      assert.equal(round.ok, true);
    }
    editor.destroy();
  });

  test("FAQ_ANSWER_RESTRICTION forbids inserting columns", () => {
    assert.equal(
      isKindAllowedByRestriction("columns", FAQ_ANSWER_RESTRICTION),
      false,
    );
    assert.equal(isKindAllowedByRestriction("columns"), true);
  });

  test("insertColumnBefore/After enforce max 6 columns and reset explicit widths smoothly", () => {
    const { view, cleanup } = createTestView({
      type: "doc",
      content: [
        {
          type: "columns",
          attrs: { id: "b_cols1" },
          content: [
            {
              type: "column",
              attrs: { id: "b_c1", width: 33 },
              content: [p("b_p1", "left")],
            },
            {
              type: "column",
              attrs: { id: "b_c2", width: 67 },
              content: [p("b_p2", "right")],
            },
          ],
        },
      ],
    });

    try {
      // 光标放入第 1 栏
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)),
      );
      assert.equal(isInColumnsContext(view.state), true);
      assert.deepEqual(columnsMetrics(view.state)?.widths, [33, 67]);

      // 右侧加栏 -> 3 栏，且重算为等宽 null
      assert.equal(insertColumnAfter(view), true);
      let metrics = columnsMetrics(view.state)!;
      assert.equal(metrics.columnCount, 3);
      assert.equal(metrics.columnIndex, 1);
      assert.deepEqual(metrics.widths, [null, null, null]);

      // 左侧加栏 -> 4 栏，再加到 6 栏后不可继续增加
      assert.equal(insertColumnBefore(view), true);
      assert.equal(columnsMetrics(view.state)?.columnCount, 4);
      assert.equal(insertColumnAfter(view), true);
      assert.equal(insertColumnAfter(view), true);
      assert.equal(columnsMetrics(view.state)?.columnCount, 6);
      assert.equal(insertColumnAfter(view), false);
      assert.equal(insertColumnBefore(view), false);

      const res = tiptapToKdoc(toKdocInput(view.state.doc.toJSON()));
      assert.equal(res.ok, true);
    } finally {
      cleanup();
    }
  });

  test("deleteCurrentColumn unwraps remaining column at 2 cols with single-step undo and rescales widths at 3 cols", () => {
    const { view, cleanup } = createTestView({
      type: "doc",
      content: [
        {
          type: "columns",
          attrs: { id: "b_cols2" },
          content: [
            {
              type: "column",
              attrs: { id: "b_c1", width: 25 },
              content: [p("b_p1", "keep-me")],
            },
            {
              type: "column",
              attrs: { id: "b_c2", width: 25 },
              content: [p("b_p2", "drop-me")],
            },
            {
              type: "column",
              attrs: { id: "b_c3", width: 50 },
              content: [p("b_p3", "third")],
            },
          ],
        },
      ],
    });

    try {
      // 光标定位第 2 栏（drop-me）
      let pos2 = 0;
      view.state.doc.descendants((node, pos) => {
        if (node.attrs?.id === "b_p2") {
          pos2 = pos + 1;
          return false;
        }
        return true;
      });
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, pos2)),
      );
      assert.equal(deleteCurrentColumn(view), true);
      let metrics = columnsMetrics(view.state)!;
      assert.equal(metrics.columnCount, 2);
      assert.deepEqual(metrics.widths, [33, 67]);

      // 2 栏删当前栏 -> 自动解包保留仅剩栏的内容
      assert.equal(deleteCurrentColumn(view), true);
      assert.equal(isInColumnsContext(view.state), false);
      assert.equal(view.state.doc.firstChild?.type.name, "paragraph");
      assert.equal(view.state.doc.firstChild?.textContent, "keep-me");
      assert.equal(view.state.doc.firstChild?.attrs.id, "b_p1");

      // 单步 Undo 恢复分栏结构与内容
      assert.equal(undo(view.state, view.dispatch), true);
      assert.equal(isInColumnsContext(view.state), true);
      assert.equal(columnsMetrics(view.state)?.columnCount, 2);
    } finally {
      cleanup();
    }
  });

  test("setColumnsWidths, resetColumnsEqualWidth, setColumnsGap, unwrapColumnsBlock, and removeColumnsBlock", () => {
    const { view, cleanup } = createTestView({
      type: "doc",
      content: [
        {
          type: "columns",
          attrs: { id: "b_cols3" },
          content: [
            {
              type: "column",
              attrs: { id: "b_c1" },
              content: [p("b_p1", "one")],
            },
            {
              type: "column",
              attrs: { id: "b_c2" },
              content: [p("b_p2", "two")],
            },
          ],
        },
      ],
    });

    try {
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)),
      );
      assert.equal(setColumnsWidths(view, [5, 95]), false);
      assert.equal(setColumnsWidths(view, [33.5, 66.5]), false);
      assert.equal(setColumnsWidths(view, [33, 67]), true);
      assert.deepEqual(columnsMetrics(view.state)?.widths, [33, 67]);
      assert.equal(setColumnsGap(view, 28), true);
      assert.equal(columnsMetrics(view.state)?.gap, 28);
      assert.equal(resetColumnsEqualWidth(view), true);
      assert.deepEqual(columnsMetrics(view.state)?.widths, [null, null]);

      // unwrap -> 两个普通段落
      assert.equal(unwrapColumnsBlock(view), true);
      assert.equal(view.state.doc.childCount, 2);
      assert.equal(view.state.doc.child(0).textContent, "one");
      assert.equal(view.state.doc.child(1).textContent, "two");

      // Undo unwrap then removeColumnsBlock -> 空段落补回（NON_EMPTY_CONTAINER_PARENTS）
      assert.equal(undo(view.state, view.dispatch), true);
      assert.equal(removeColumnsBlock(view), true);
      assert.equal(view.state.doc.childCount, 1);
      assert.equal(view.state.doc.child(0).type.name, "paragraph");
    } finally {
      cleanup();
    }
  });

  test("nestingPolicy allows table/image/codeBlock inside columns, blocks columns-in-columns, columns-in-table, and depth > 3", () => {
    const docWithColsAndTable: JSONContent = {
      type: "doc",
      content: [
        {
          type: "columns",
          attrs: { id: "b_cols_n" },
          content: [
            {
              type: "column",
              attrs: { id: "b_cn1" },
              content: [
                createTableContent(2, 2),
                {
                  type: "callout",
                  attrs: { id: "b_call1", kind: "info" },
                  content: [
                    {
                      type: "blockquote",
                      attrs: { id: "b_bq1" },
                      content: [p("b_inside_d3", "depth-3")],
                    },
                  ],
                },
              ],
            },
            {
              type: "column",
              attrs: { id: "b_cn2" },
              content: [
                createTableContent(2, 2),
                {
                  type: "image",
                  attrs: { id: "b_img1", assetId: "ast_col_img" },
                },
              ],
            },
          ],
        },
        createTableContent(2, 2),
      ],
    };

    const { view, cleanup } = createTestView(docWithColsAndTable);
    try {
      // 并排两张表格直接通过 KDoc round-trip 校验
      const round = tiptapToKdoc(toKdocInput(view.state.doc.toJSON()));
      assert.equal(
        round.ok,
        true,
        round.ok ? "" : JSON.stringify(round.issues),
      );

      // 在 columns 内第 1 栏定位段落与表格单元格
      let insideD3Pos = 0;
      let colParaPos = 0;
      let outerTableCellPos = 0;
      view.state.doc.descendants((node, pos) => {
        if (node.attrs?.id === "b_inside_d3") insideD3Pos = pos + 1;
        if (node.type.name === "image" && node.attrs?.id === "b_img1") {
          colParaPos = pos;
        }
        if (
          node.type.name === "tableCell" &&
          !resolveNestingContext(view.state.doc, pos + 2).inColumns
        ) {
          outerTableCellPos = pos + 2;
        }
      });

      assert.equal(
        resolveNestingContext(view.state.doc, colParaPos).inColumns,
        true,
      );
      // columns 内部禁止再插 columns，允许插 table
      assert.equal(
        canInsertBlockKindAt(view.state, colParaPos, "columns"),
        false,
      );
      assert.equal(canInsertBlockKindAt(view.state, colParaPos, "table"), true);

      // columns -> callout -> blockquote 深度已达 3，内部不能再插第四层 structural container
      const d3Ctx = resolveNestingContext(view.state.doc, insideD3Pos);
      assert.equal(d3Ctx.structuralDepth, 3);
      assert.equal(
        canInsertBlockKindAt(view.state, insideD3Pos, "details"),
        false,
      );

      // 顶层表格单元格内部禁止插入 columns
      assert.equal(
        canInsertBlockKindAt(view.state, outerTableCellPos, "columns"),
        false,
      );

      // classicToolbar 文案解释
      const denial = evaluateClassicInsertGate(
        EditorState.create({
          doc: view.state.doc,
          selection: TextSelection.create(view.state.doc, colParaPos),
        }),
        "columns",
      );
      assert.equal(denial.enabled, false);
      assert.match(denial.reason ?? "", /分栏/);

      // sanitizeSliceForPos 自动降级粘贴进 columns 内的 nested columns
      const nestedColsNode = view.state.schema.nodeFromJSON(
        createColumnsContent(2),
      );
      const slice = new Slice(Fragment.from(nestedColsNode), 0, 0);
      const sanitized = sanitizeSliceForPos(slice, view.state, colParaPos);
      assert.equal(sanitized.modified, true);
      assert.equal(sanitized.flattenedKinds.includes("columns"), true);

      // canInsertNodesAt 允许在 columns 栏中插入合法 table
      const legalTableNode = view.state.schema.nodeFromJSON(
        createTableContent(2, 2),
      );
      assert.equal(
        canInsertNodesAt(view.state, colParaPos, [legalTableNode]),
        true,
      );

      // snippetCopy 在目标上下文为 inTable 时安全展平 columns
      const colsForSnippet: JSONContent = {
        type: "columns",
        attrs: { id: "b_snip_cols" },
        content: [
          {
            type: "column",
            attrs: { id: "b_sc1" },
            content: [p("b_sp1", "column 1 body")],
          },
          {
            type: "column",
            attrs: { id: "b_sc2" },
            content: [p("b_sp2", "column 2 body")],
          },
        ],
      };
      const snippetKdoc = tiptapToKdoc(
        toKdocInput({
          type: "doc",
          content: [colsForSnippet],
        }),
      );
      assert.equal(snippetKdoc.ok, true);
      if (snippetKdoc.ok) {
        const adapted = prepareSnippetCopyNodes(
          view.state.schema,
          snippetKdoc.value,
          new Set(),
          {
            targetContext: {
              inTable: true,
              inTabs: false,
              inColumns: false,
              structuralDepth: 1,
              ancestors: ["table", "tableRow", "tableCell"],
            },
          },
        );
        assert.equal(adapted.ok, true);
        assert.equal(adapted.degradedKinds.includes("columns"), true);
        assert.equal(
          adapted.nodes.every((n) => n.type.name === "paragraph"),
          true,
        );
      }
    } finally {
      cleanup();
    }
  });

  test("ColumnsNodeView never mutates contentDOM attrs, renders n-1 resizers, and commits drag resize in one tx", () => {
    const widths = computePairDragWidths([50, 50], 0, -17);
    assert.deepEqual(widths, [33, 67]);
    assert.deepEqual(computePairDragWidths([15, 85], 0, -20), [10, 90]);
    assert.deepEqual(
      resolvedColumnPercentages([null, null, null]),
      [34, 33, 33],
    );

    const { view, cleanup } = createTestView({
      type: "doc",
      content: [
        {
          type: "columns",
          attrs: { id: "b_cols_nv", gap: 20 },
          content: [
            {
              type: "column",
              attrs: { id: "b_c1" },
              content: [p("b_p1", "left")],
            },
            {
              type: "column",
              attrs: { id: "b_c2" },
              content: [p("b_p2", "right")],
            },
          ],
        },
      ],
    });

    try {
      const wrap = view.dom.querySelector<HTMLElement>(".kdoc-columns-wrap");
      assert.ok(wrap);
      const grid = wrap.querySelector<HTMLElement>(".kdoc-columns");
      assert.ok(grid);
      assert.equal(
        wrap.style.getPropertyValue("--kdoc-cols-template"),
        "minmax(0, 1fr) minmax(0, 1fr)",
      );
      assert.equal(wrap.style.getPropertyValue("--kdoc-cols-gap"), "20px");
      assert.equal(grid.getAttribute("style"), null);

      const resizersLayer = wrap.querySelector<HTMLElement>(
        ".kdoc-columns-resizers",
      );
      assert.equal(resizersLayer?.contentEditable, "false");
      const resizers = wrap.querySelectorAll<HTMLElement>(
        ".kdoc-columns-resizer",
      );
      assert.equal(resizers.length, 1);

      // 模拟指针拖拽（mock bounding rect width = 520, gap = 20 => trackWidth = 500）
      grid.getBoundingClientRect = () =>
        ({
          width: 520,
          left: 0,
          right: 520,
          top: 0,
          bottom: 100,
          height: 100,
        }) as DOMRect;
      const handle = resizers[0];
      handle.dispatchEvent(
        new win.PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: 250,
        }) as unknown as Event,
      );
      window.dispatchEvent(
        new win.PointerEvent("pointermove", {
          clientX: 200,
        }) as unknown as Event,
      );
      // 实时预览立即生效，但 doc 尚未改写
      assert.equal(
        wrap.style.getPropertyValue("--kdoc-cols-template"),
        "minmax(0, 40fr) minmax(0, 60fr)",
      );
      assert.deepEqual(readColumnsWidths(view.state.doc.firstChild!), [
        null,
        null,
      ]);

      // Esc 取消恢复
      window.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
        }) as unknown as Event,
      );
      assert.equal(
        wrap.style.getPropertyValue("--kdoc-cols-template"),
        "minmax(0, 1fr) minmax(0, 1fr)",
      );

      // 再次拖拽并 pointerup 提交单事务
      handle.dispatchEvent(
        new win.PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: 250,
        }) as unknown as Event,
      );
      window.dispatchEvent(
        new win.PointerEvent("pointermove", {
          clientX: 165,
        }) as unknown as Event,
      );
      window.dispatchEvent(
        new win.PointerEvent("pointerup", { clientX: 165 }) as unknown as Event,
      );
      assert.deepEqual(readColumnsWidths(view.state.doc.firstChild!), [33, 67]);
      assert.equal(
        wrap.style.getPropertyValue("--kdoc-cols-template"),
        "minmax(0, 33fr) minmax(0, 67fr)",
      );

      // 直接验证 ColumnsNodeView.ignoreMutation
      const standaloneNv = new ColumnsNodeView({
        node: view.state.doc.firstChild!,
        view,
        getPos: () => 0,
      });
      assert.equal(
        standaloneNv.ignoreMutation({
          type: "attributes",
          target: standaloneNv.dom,
          attributeName: "style",
        } as unknown as Parameters<ColumnsNodeView["ignoreMutation"]>[0]),
        true,
      );
      assert.equal(
        standaloneNv.ignoreMutation({
          type: "childList",
          target: standaloneNv.contentDOM,
        } as unknown as Parameters<ColumnsNodeView["ignoreMutation"]>[0]),
        false,
      );
      standaloneNv.destroy();
    } finally {
      cleanup();
    }
  });
});
