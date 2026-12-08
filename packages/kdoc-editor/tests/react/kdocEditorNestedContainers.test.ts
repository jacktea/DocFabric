import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { JSONContent } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import { CellSelection } from "@tiptap/pm/tables";
import { TextSelection } from "@tiptap/pm/state";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import {
  FAQ_ANSWER_RESTRICTION,
  insertKinds,
  type AttachmentDisplayRef,
  type ImageDisplayRef,
  type KdocPreviewHostRef,
} from "../../src/core/index.ts";
import type { KdocEditorHandle } from "../../src/react/KdocEditor.tsx";

let win: Window;
let KdocEditor: typeof import("../../src/react/KdocEditor.tsx").KdocEditor;

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

before(async () => {
  win = new Window({ url: "http://localhost:5173/", width: 1280, height: 900 });
  if (typeof win.ResizeObserver === "undefined") {
    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    (win as unknown as { ResizeObserver: unknown }).ResizeObserver =
      MockResizeObserver;
  }
  if (!win.HTMLElement.prototype.scrollIntoView) {
    win.HTMLElement.prototype.scrollIntoView = () => {};
  }
  const keys = [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLFormElement",
    "HTMLTableElement",
    "Element",
    "Node",
    "Text",
    "DocumentFragment",
    "Event",
    "MouseEvent",
    "PointerEvent",
    "KeyboardEvent",
    "CustomEvent",
    "DOMParser",
    "MutationObserver",
    "ResizeObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ];
  for (const key of keys) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: (win as unknown as Record<string, unknown>)[key],
    });
  }
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });
  ({ KdocEditor } = await import("../../dist/react/KdocEditor.js"));
});

const flushPendingTimers = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 40));

after(async () => {
  await flushPendingTimers();
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  win.close();
});

function makeDisplayRefs() {
  const imageDisplay: ImageDisplayRef = {
    current: {
      assetService: null,
      record: {
        pin() {},
        pinnedVersion: () => undefined,
        unpin() {},
      },
    },
  };
  const attachmentDisplay: AttachmentDisplayRef = {
    current: { assetService: null },
  };
  const previewHost: KdocPreviewHostRef = { current: null };
  return { imageDisplay, attachmentDisplay, previewHost };
}

function selectTextIn(el: Element) {
  const range = document.createRange();
  const target = el.firstChild ?? el;
  range.setStart(target, 0);
  range.setEnd(target, 0);
  const sel = win.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

function editorViewOfTable(tableEl: Element): EditorView {
  const host = tableEl.closest(".kdoc-table-scroll") ?? tableEl;
  const desc = (
    host as unknown as {
      pmViewDesc?: { spec?: { view?: EditorView } };
    }
  ).pmViewDesc;
  const view = desc?.spec?.view;
  assert.ok(view, "expected TableNodeView to expose the editor view");
  return view;
}

/**
 * 表格结构工具条只在 CellSelection 下出现；测试通过 TableNodeView 实例上
 * 保留的 EditorView 直接把选区切到首个单元格，模拟真实整格选择。
 */
function selectFirstCellOfTable(tableEl: Element) {
  const view = editorViewOfTable(tableEl);
  let cellPos: number | null = null;
  view.state.doc.descendants((node, pos) => {
    if (
      cellPos === null &&
      (node.type.name === "tableCell" || node.type.name === "tableHeader")
    ) {
      cellPos = pos;
      return false;
    }
    return true;
  });
  assert.ok(cellPos !== null, "expected a table cell");
  view.dispatch(
    view.state.tr.setSelection(CellSelection.create(view.state.doc, cellPos)),
  );
}

/** 在表格内段落起点显式落文本光标，避免 CellSelection 与 DOM 选区同步的时序抖动。 */
function placeCaretAtParagraphStart(paragraph: Element) {
  const tableEl = paragraph.closest("table");
  assert.ok(tableEl, "expected paragraph inside a table");
  const view = editorViewOfTable(tableEl);
  const target = paragraph.firstChild ?? paragraph;
  const pos = view.posAtDOM(target, 0);
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)),
  );
}

function assertKdocValid(editorRef: React.RefObject<KdocEditorHandle | null>) {
  const json = editorRef.current?.getJSON();
  assert.ok(json, "expected editor JSON");
  const res = tiptapToKdoc(json);
  if (!res.ok) {
    assert.fail(
      `Invalid KDoc: ${res.issues.map((i) => `${i.code}@${i.path}`).join("; ")}`,
    );
  }
  return res.value;
}

describe("KdocEditor nested container authoring & dual-track handles", () => {
  test("expanded details renders inner + handle, shows insert-anchor highlight decoration, inserts table in container, and deletes sole table with 1-step undo", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "details",
          attrs: { id: "d_wrap", summary: "高级设置" },
          content: [{ type: "paragraph", attrs: { id: "d_empty_p" } }],
        },
        {
          type: "paragraph",
          attrs: { id: "p_tail" },
        },
      ],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();
    const container = document.createElement("div");
    container.className = "editor-page";
    document.body.appendChild(container);
    let root: Root;
    act(() => {
      root = createRoot(container);
      root.render(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
    });
    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const detailsEl = container.querySelector<HTMLDetailsElement>(
        'details[data-block-id="d_wrap"]',
      );
      assert.ok(detailsEl, "expected details element");
      await act(async () => {
        const summary = detailsEl.querySelector("summary")!;
        summary.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(detailsEl.open, true, "details should be expanded");

      const innerP = detailsEl.querySelector('p[data-block-id="d_empty_p"]');
      assert.ok(innerP, "expected inner empty paragraph");
      await act(async () => {
        container.querySelector<HTMLElement>(".tiptap")!.focus();
        selectTextIn(innerP);
      });
      await act(async () => {
        await flushPendingTimers();
      });

      // Dual-track: outer block handle + inner + handle coexist
      const outerHandle = container.querySelector<HTMLButtonElement>(
        ".block-handle--outer .block-handle-btn",
      );
      const innerHandle = container.querySelector<HTMLButtonElement>(
        '[data-testid="nested-block-handle"] .block-handle-btn',
      );
      assert.ok(outerHandle, "expected outer handle for details");
      assert.ok(
        innerHandle,
        "expected inner + handle for paragraph inside details",
      );
      assert.equal(innerHandle.dataset.handleMode, "empty");

      // Click inner + to open insert menu and verify anchor highlight decoration
      await act(async () => {
        innerHandle.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });

      assert.ok(
        container.querySelector(".kdoc-insert-anchor-active"),
        "expected view-layer anchor highlight while insert menu is open",
      );
      const menu = container.querySelector(".editor-block-menu");
      assert.ok(menu, "expected BlockHandleMenu open");

      // Insert a callout inside details (or click callout in basic grid)
      const calloutBtn = menu.querySelector<HTMLButtonElement>(
        'button[aria-label="提示 Callout"]',
      );
      assert.ok(calloutBtn, "expected callout option inside details menu");
      await act(async () => {
        calloutBtn.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });

      // Highlight decoration cleared after menu closed
      assert.equal(container.querySelector(".kdoc-insert-anchor-active"), null);
      const savedAfterCallout = assertKdocValid(editorRef);
      assert.equal(savedAfterCallout.content.length, 2);
      assert.equal(savedAfterCallout.content[0].type, "details");
      assert.equal(
        savedAfterCallout.content[0].content?.[0].type,
        "callout",
        "callout must be inserted inside details, not top level",
      );

      // Now verify inserting a table inside details via inner slash menu
      const calloutP = detailsEl.querySelector(".kdoc-callout p")!;
      await act(async () => {
        selectTextIn(calloutP);
        // Undo back to clean empty paragraph inside details and insert table via inner menu/API
        editorRef.current?.undo();
      });
      await act(async () => {
        await flushPendingTimers();
      });

      // Open inner + menu -> click table -> pick 2x2 grid
      const innerPlusAfterUndo = container.querySelector<HTMLButtonElement>(
        '[data-testid="nested-block-handle"] .block-handle-btn',
      );
      assert.ok(innerPlusAfterUndo);
      await act(async () => {
        innerPlusAfterUndo.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const tableMenuBtn = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".editor-menu-list-btn"),
      ).find((b) => b.textContent?.includes("表格"));
      assert.ok(tableMenuBtn, "expected table item inside details");
      await act(async () => {
        tableMenuBtn.dispatchEvent(
          new MouseEvent("mouseenter", { bubbles: true }),
        );
        tableMenuBtn.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const gridCell = container.querySelector<HTMLButtonElement>(
        ".editor-submenu-table button",
      );
      assert.ok(gridCell, "expected TableGridPicker cell inside submenu");
      await act(async () => {
        gridCell.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const kdocWithTable = assertKdocValid(editorRef);
      assert.equal(kdocWithTable.content.length, 2);
      assert.equal(kdocWithTable.content[0].content?.[0].type, "table");

      // Focus inside the nested table cell: inner + handle hides "表格", and TablePopToolbar deletes sole table with 1-step undo
      const tdEl = detailsEl.querySelector("td p");
      assert.ok(tdEl);
      await act(async () => {
        container.querySelector<HTMLElement>(".tiptap")!.focus();
        selectTextIn(tdEl);
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const cellInnerPlus = container.querySelector<HTMLButtonElement>(
        '[data-testid="nested-block-handle"] .block-handle-btn',
      );
      assert.ok(cellInnerPlus, "expected inner + handle inside tableCell");
      await act(async () => {
        cellInnerPlus.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const tableOptionInCell = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".editor-menu-list-btn"),
      ).find((b) => b.textContent?.trim() === "表格");
      assert.equal(
        tableOptionInCell,
        undefined,
        "table option must be filtered out inside tableCell",
      );

      // Close menu, select the nested table's first cell so TablePopToolbar appears
      await act(async () => {
        document.dispatchEvent(
          new win.PointerEvent("pointerdown", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      await act(async () => {
        const tiptap = container.querySelector<HTMLElement>(".tiptap")!;
        tiptap.focus();
        const tableEl = detailsEl.querySelector("table");
        assert.ok(tableEl, "expected nested table");
        selectFirstCellOfTable(tableEl);
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const tableMoreBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="表格更多设置"]',
      );
      assert.ok(
        tableMoreBtn,
        "expected 表格更多设置 button inside TablePopToolbar",
      );
      await act(async () => {
        tableMoreBtn.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const tableMenuLabels = Array.from(
        container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).map((button) => button.textContent?.trim() ?? "");
      for (const label of ["切换表头行", "切换表头列", "均分列宽"]) {
        assert.ok(
          tableMenuLabels.some((text) => text.includes(label)),
          `expected ${label} menuitem after hiding classic table bar`,
        );
      }
      const deleteTableBtn = Array.from(
        container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((b) => b.textContent?.includes("删除整个表格"));
      assert.ok(deleteTableBtn, "expected 删除整个表格 menuitem");
      await act(async () => {
        deleteTableBtn.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const afterDelete = assertKdocValid(editorRef);
      assert.equal(afterDelete.content[0].type, "details");
      assert.equal(afterDelete.content[0].content?.[0].type, "paragraph");

      await act(async () => {
        editorRef.current?.undo();
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const afterUndo = assertKdocValid(editorRef);
      assert.equal(afterUndo.content[0].content?.[0].type, "table");

      // Also verify `/` slash menu inside tableCell filters out 表格
      const tdParaAfterUndo = detailsEl.querySelector("td p")!;
      await act(async () => {
        const tiptap = container.querySelector<HTMLElement>(".tiptap")!;
        tiptap.focus();
        placeCaretAtParagraphStart(tdParaAfterUndo);
        tiptap.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "/",
            bubbles: true,
            cancelable: true,
          }) as unknown as Event,
        );
        tdParaAfterUndo.textContent = "/";
        const afterRange = document.createRange();
        afterRange.setStart(tdParaAfterUndo.firstChild!, 1);
        afterRange.setEnd(tdParaAfterUndo.firstChild!, 1);
        const sel = win.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(afterRange);
        document.dispatchEvent(new Event("selectionchange"));
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const slashMenu = container.querySelector('[data-testid="slash-menu"]');
      assert.ok(slashMenu, "expected slash menu opened inside tableCell");
      assert.equal(
        Array.from(slashMenu.querySelectorAll('[role="option"]')).some(
          (opt) => opt.textContent?.trim() === "表格",
        ),
        false,
        "slash menu inside tableCell must filter out 表格",
      );
    } finally {
      await act(async () => {
        root!.unmount();
      });
      container.remove();
    }
  });

  test("tabs hides nested tabs item; depth 3 hides structural containers & convert targets; insertImage lands in container", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "tabs",
          attrs: { id: "tabs_1" },
          content: [
            {
              type: "tab",
              attrs: { id: "tab_1", label: "标签 1" },
              content: [{ type: "paragraph", attrs: { id: "p_tab1" } }],
            },
          ],
        },
        {
          type: "steps",
          attrs: { id: "s_deep" },
          content: [
            {
              type: "step",
              attrs: { id: "step_1" },
              content: [
                {
                  type: "callout",
                  attrs: { id: "c_deep", kind: "info" },
                  content: [
                    {
                      type: "blockquote",
                      attrs: { id: "q_deep" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p_deep3" },
                          content: [{ type: "text", text: "第三层文本" }],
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
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();
    const container = document.createElement("div");
    container.className = "editor-page";
    document.body.appendChild(container);
    let root: Root;
    act(() => {
      root = createRoot(container);
      root.render(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          editable: true,
          mode: "edit",
          restriction: FAQ_ANSWER_RESTRICTION,
          insertKinds: insertKinds.filter(([k]) => k !== "snippetRef"),
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
    });
    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const tabP = container.querySelector('p[data-block-id="p_tab1"]')!;
      await act(async () => {
        container.querySelector<HTMLElement>(".tiptap")!.focus();
        selectTextIn(tabP);
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const tabInnerPlus = container.querySelector<HTMLButtonElement>(
        '[data-testid="nested-block-handle"] .block-handle-btn',
      )!;
      assert.ok(tabInnerPlus);
      await act(async () => {
        tabInnerPlus.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const tabsMenuItem = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".editor-menu-list-btn"),
      ).find((b) => b.textContent?.includes("标签页"));
      assert.equal(
        tabsMenuItem,
        undefined,
        "tabs must be filtered inside tabs",
      );

      // Close tabs insert menu, focus depth-3 paragraph inside steps(1) -> callout(2) -> blockquote(3)
      await act(async () => {
        document.dispatchEvent(
          new win.PointerEvent("pointerdown", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const deepP = container.querySelector('p[data-block-id="p_deep3"]')!;
      assert.ok(deepP, "expected depth-3 paragraph");
      await act(async () => {
        container.querySelector<HTMLElement>(".tiptap")!.focus();
        selectTextIn(deepP);
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const deepInnerHandle = container.querySelector<HTMLButtonElement>(
        '[data-testid="nested-block-handle"] .block-handle-btn',
      )!;
      assert.ok(deepInnerHandle);
      assert.equal(deepInnerHandle.dataset.handleMode, "block");
      await act(async () => {
        deepInnerHandle.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });

      // In depth-3 block menu: convert grid hides blockquote & callout, shows insert-above
      assert.equal(
        container.querySelector('.editor-menu-grid button[aria-label="引用"]'),
        null,
        "depth 3 convert grid must hide blockquote",
      );
      assert.equal(
        container.querySelector(
          '.editor-menu-grid button[aria-label="提示 Callout"]',
        ),
        null,
        "depth 3 convert grid must hide callout",
      );
      assert.ok(
        Array.from(container.querySelectorAll("button")).some((b) =>
          b.textContent?.includes("在上方添加"),
        ),
        "block menu must expose insert-above submenu",
      );

      // Host resource callback insertImage lands inside the depth-3 blockquote container (never jumps to top-level doc)
      await act(async () => {
        editorRef.current?.insertImage("ast_inside_q", "深层插图");
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const finalDoc = assertKdocValid(editorRef);
      assert.equal(
        finalDoc.content.filter((b) => b.type !== "paragraph").length,
        2,
        "must not leak image to top-level",
      );
      const deepQuote =
        finalDoc.content[1].content?.[0].content?.[0].content?.[0];
      assert.equal(deepQuote?.type, "blockquote");
      assert.equal(
        deepQuote?.content?.some((n) => n.type === "image"),
        true,
        "image must land inside depth-3 blockquote",
      );
    } finally {
      await act(async () => {
        root!.unmount();
      });
      container.remove();
    }
  });

  test("collapsed details renders zero table guides/popToolbar on hover and restores on expand; nested table add row/col buttons work", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "details",
          attrs: { id: "d_tbl", summary: "折叠表格" },
          content: [
            {
              type: "table",
              attrs: { id: "tbl_in_details" },
              content: [
                {
                  type: "tableRow",
                  attrs: { id: "tr_1" },
                  content: [
                    {
                      type: "tableCell",
                      attrs: { id: "td_1_1" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p_1_1" },
                          content: [{ type: "text", text: "单元格A" }],
                        },
                      ],
                    },
                    {
                      type: "tableCell",
                      attrs: { id: "td_1_2" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p_1_2" },
                          content: [{ type: "text", text: "单元格B" }],
                        },
                      ],
                    },
                  ],
                },
                {
                  type: "tableRow",
                  attrs: { id: "tr_2" },
                  content: [
                    {
                      type: "tableCell",
                      attrs: { id: "td_2_1" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p_2_1" },
                          content: [{ type: "text", text: "单元格C" }],
                        },
                      ],
                    },
                    {
                      type: "tableCell",
                      attrs: { id: "td_2_2" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p_2_2" },
                          content: [{ type: "text", text: "单元格D" }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "p_after_d" },
          content: [{ type: "text", text: "尾部段落" }],
        },
      ],
    };

    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();
    const container = document.createElement("div");
    container.className = "editor-page";
    document.body.appendChild(container);
    let root: Root;
    act(() => {
      root = createRoot(container);
      root.render(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
    });

    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const detailsEl = container.querySelector<HTMLDetailsElement>(
        'details[data-block-id="d_tbl"]',
      )!;
      const summaryEl = detailsEl.querySelector("summary")!;
      assert.equal(detailsEl.open, false);

      // Collapsed at initial mount: hover summary & details -> zero guides/toolbar
      await act(async () => {
        summaryEl.dispatchEvent(
          new win.MouseEvent("mousemove", {
            bubbles: true,
          }) as unknown as Event,
        );
        detailsEl.dispatchEvent(
          new win.MouseEvent("mousemove", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        container.querySelectorAll(".table-insert-guide-container").length,
        0,
      );
      assert.equal(container.querySelectorAll(".table-pop-toolbar").length, 0);

      // Expand details -> select text in cell & hover table -> guide & TablePopToolbar appear
      await act(async () => {
        summaryEl.dispatchEvent(
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(detailsEl.open, true);

      const tableEl = detailsEl.querySelector("table")!;
      await act(async () => {
        container.querySelector<HTMLElement>(".tiptap")!.focus();
        selectFirstCellOfTable(tableEl);
        tableEl.dispatchEvent(
          new win.MouseEvent("mousemove", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        container.querySelectorAll(".table-insert-guide-container").length,
        1,
        "expanded nested table must show TableInsertGuide",
      );
      assert.equal(
        container.querySelectorAll(".table-pop-toolbar").length,
        1,
        "expanded nested table selection must show TablePopToolbar",
      );

      // Test add column & add row + buttons on nested table
      const colDot = container.querySelector<HTMLElement>(
        ".table-insert-guide-container .kdoc-table-guide-insert-anchor",
      )!;
      assert.ok(colDot, "expected guide dot container");
      // Trigger hover on first col boundary (top: -24px) & click + button
      const colBoundaries = Array.from(
        container.querySelectorAll<HTMLElement>(
          ".table-insert-guide-container > .kdoc-table-guide-insert-anchor",
        ),
      );
      const firstColDot = colBoundaries.find((el) => el.style.top === "-24px");
      const firstRowDot = colBoundaries.find((el) => el.style.left === "-24px");
      assert.ok(firstColDot && firstRowDot, "expected col and row dot anchors");

      await act(async () => {
        firstColDot.dispatchEvent(
          new win.MouseEvent("mouseover", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const addColBtn = firstColDot.querySelector<HTMLButtonElement>(
        'button[title="在此处插入列"]',
      );
      assert.ok(addColBtn, "expected add-col + button on hover");
      await act(async () => {
        addColBtn.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });

      await act(async () => {
        firstRowDot.dispatchEvent(
          new win.MouseEvent("mouseover", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      const addRowBtn = firstRowDot.querySelector<HTMLButtonElement>(
        'button[title="在此处插入行"]',
      );
      assert.ok(addRowBtn, "expected add-row + button on hover");
      await act(async () => {
        addRowBtn.click();
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const grownKdoc = assertKdocValid(editorRef);
      const grownTable = grownKdoc.content[0].content?.[0];
      assert.equal(grownTable?.type, "table");
      assert.equal(
        grownTable?.content?.length,
        3,
        "table should now have 3 rows",
      );
      assert.equal(
        grownTable?.content?.[0].content?.length,
        3,
        "table should now have 3 columns",
      );

      // Collapse details while selection was inside table -> selection moves out, guides & toolbar vanish immediately!
      await act(async () => {
        summaryEl.dispatchEvent(
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(detailsEl.open, false);
      assert.equal(
        container.querySelectorAll(".table-insert-guide-container").length,
        0,
        "collapsing details must immediately clear TableInsertGuide",
      );
      assert.equal(
        container.querySelectorAll(".table-pop-toolbar").length,
        0,
        "collapsing details must immediately clear TablePopToolbar",
      );

      // Hover over summary and hidden table body after collapse -> still zero!
      await act(async () => {
        summaryEl.dispatchEvent(
          new win.MouseEvent("mousemove", {
            bubbles: true,
          }) as unknown as Event,
        );
        tableEl.dispatchEvent(
          new win.MouseEvent("mousemove", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        container.querySelectorAll(".table-insert-guide-container").length,
        0,
      );
      assert.equal(container.querySelectorAll(".table-pop-toolbar").length, 0);

      // Re-expand -> guides work again
      await act(async () => {
        summaryEl.dispatchEvent(
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(detailsEl.open, true);
      await act(async () => {
        tableEl.dispatchEvent(
          new win.MouseEvent("mousemove", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        container.querySelectorAll(".table-insert-guide-container").length,
        1,
        "re-expanding details restores TableInsertGuide",
      );
    } finally {
      await act(async () => {
        root!.unmount();
      });
      container.remove();
    }
  });

  test("switching tabs immediately clears previous tab table guides and TablePopToolbar", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "tabs",
          attrs: { id: "tabs_tbl" },
          content: [
            {
              type: "tab",
              attrs: { id: "tab_a", label: "页签1" },
              content: [
                {
                  type: "table",
                  attrs: { id: "tbl_tab1" },
                  content: [
                    {
                      type: "tableRow",
                      attrs: { id: "ttr_1" },
                      content: [
                        {
                          type: "tableCell",
                          attrs: { id: "ttd_1" },
                          content: [
                            {
                              type: "paragraph",
                              attrs: { id: "tp_1" },
                              content: [{ type: "text", text: "页签1表" }],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            {
              type: "tab",
              attrs: { id: "tab_b", label: "页签2" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "tp_2" },
                  content: [{ type: "text", text: "页签2正文" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();
    const container = document.createElement("div");
    container.className = "editor-page";
    document.body.appendChild(container);
    let root: Root;
    act(() => {
      root = createRoot(container);
      root.render(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
    });

    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const tabButtons = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".kdoc-tab-btn"),
      );
      assert.equal(tabButtons.length, 2);

      const tbl1 = container.querySelector<HTMLTableElement>(
        'table[data-block-id="tbl_tab1"]',
      )!;
      await act(async () => {
        container.querySelector<HTMLElement>(".tiptap")!.focus();
        selectFirstCellOfTable(tbl1);
        tbl1.dispatchEvent(
          new win.MouseEvent("mousemove", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });

      assert.equal(
        container.querySelectorAll(".table-insert-guide-container").length,
        1,
      );
      assert.equal(container.querySelectorAll(".table-pop-toolbar").length, 1);

      // Switch to Tab 2 -> old table guides and toolbar vanish immediately
      await act(async () => {
        tabButtons[1].click();
      });
      await act(async () => {
        await flushPendingTimers();
      });

      assert.equal(
        container.querySelectorAll(".table-insert-guide-container").length,
        0,
        "switching tab must clear TableInsertGuide",
      );
      assert.equal(
        container.querySelectorAll(".table-pop-toolbar").length,
        0,
        "switching tab must clear TablePopToolbar",
      );

      // Hovering hidden table in Tab 1 produces nothing
      await act(async () => {
        tbl1.dispatchEvent(
          new win.MouseEvent("mousemove", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        container.querySelectorAll(".table-insert-guide-container").length,
        0,
      );

      // Switch back to Tab 1 -> hover restores table guide
      await act(async () => {
        tabButtons[0].click();
      });
      await act(async () => {
        await flushPendingTimers();
      });
      await act(async () => {
        tbl1.dispatchEvent(
          new win.MouseEvent("mousemove", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        container.querySelectorAll(".table-insert-guide-container").length,
        1,
      );
    } finally {
      await act(async () => {
        root!.unmount();
      });
      container.remove();
    }
  });

  test("basic text block handle hides while typing and reappears on mouse hover or mouse focus", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p_type_1" },
          content: [{ type: "text", text: "初始段落" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p_type_2" },
          content: [{ type: "text", text: "第二段落" }],
        },
      ],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();
    const container = document.createElement("div");
    container.className = "editor-page";
    document.body.appendChild(container);
    let root: Root;
    act(() => {
      root = createRoot(container);
      root.render(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
    });
    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const tiptap = container.querySelector<HTMLElement>(".tiptap")!;
      const p1 = container.querySelector('p[data-block-id="p_type_1"]')!;
      await act(async () => {
        tiptap.focus();
        selectTextIn(p1);
      });
      await act(async () => {
        await flushPendingTimers();
      });

      assert.equal(
        container.querySelectorAll(".block-handle--outer.is-visible").length,
        1,
        "handle should be visible on focused basic text block",
      );

      // Typing keydown suppresses basic text block handle
      await act(async () => {
        tiptap.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "a",
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });

      assert.equal(
        container.querySelectorAll(".block-handle--outer.is-visible").length,
        0,
        "handle must hide while user is typing in basic text block",
      );

      // Mouse click re-focus restores handle visibility
      await act(async () => {
        p1.dispatchEvent(
          new win.MouseEvent("mousedown", {
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });

      assert.equal(
        container.querySelectorAll(".block-handle--outer.is-visible").length,
        1,
        "handle must reappear on mouse focus",
      );
    } finally {
      await act(async () => {
        root!.unmount();
      });
      container.remove();
    }
  });

  test("container block handles stay visible while typing inside, and nested table shows outer + table + cell handles together", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "callout",
          attrs: { id: "callout_keep", tone: "info" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "callout_p" },
              content: [{ type: "text", text: "提示正文" }],
            },
          ],
        },
        {
          type: "details",
          attrs: { id: "details_nest", summary: "详情折叠" },
          content: [
            {
              type: "table",
              attrs: { id: "nest_tbl" },
              content: [
                {
                  type: "tableRow",
                  attrs: { id: "nest_row_1" },
                  content: [
                    {
                      type: "tableCell",
                      attrs: { id: "nest_cell_1", colwidth: [120] },
                      content: [
                        { type: "paragraph", attrs: { id: "nest_cell_p1" } },
                      ],
                    },
                    {
                      type: "tableCell",
                      attrs: { id: "nest_cell_2", colwidth: [120] },
                      content: [
                        { type: "paragraph", attrs: { id: "nest_cell_p2" } },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const editorRef = React.createRef<KdocEditorHandle>();
    const container = document.createElement("div");
    container.className = "editor-page";
    document.body.appendChild(container);
    let root: Root;
    act(() => {
      root = createRoot(container);
      root.render(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: doc,
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
    });
    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const tiptap = container.querySelector<HTMLElement>(".tiptap")!;
      const calloutP = container.querySelector('p[data-block-id="callout_p"]')!;
      await act(async () => {
        tiptap.focus();
        selectTextIn(calloutP);
      });
      await act(async () => {
        await flushPendingTimers();
      });

      assert.equal(
        container.querySelectorAll(".block-handle--outer.is-visible").length,
        1,
        "outer callout handle visible before typing",
      );
      assert.equal(
        container.querySelectorAll(".block-handle--inner.is-visible").length,
        1,
        "inner paragraph handle visible before typing",
      );

      // Typing inside callout keeps callout container handle visible while suppressing basic inner paragraph handle
      await act(async () => {
        tiptap.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "x",
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });

      assert.equal(
        container.querySelectorAll(".block-handle--outer.is-visible").length,
        1,
        "container callout handle must stay visible while typing inside it",
      );
      assert.equal(
        container.querySelectorAll(".block-handle--inner.is-visible").length,
        0,
        "basic text paragraph inside callout hides handle while typing",
      );

      // Expand details before focusing inside details -> nested table -> cell
      const detailsEl = container.querySelector<HTMLDetailsElement>(
        'details[data-block-id="details_nest"]',
      )!;
      await act(async () => {
        detailsEl.querySelector("summary")!.dispatchEvent(
          new win.MouseEvent("click", {
            bubbles: true,
            cancelable: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(detailsEl.open, true, "details_nest should expand");

      const cellP1 = container.querySelector(
        'p[data-block-id="nest_cell_p1"]',
      )!;
      await act(async () => {
        cellP1.dispatchEvent(
          new win.MouseEvent("mousedown", {
            bubbles: true,
          }) as unknown as Event,
        );
        selectTextIn(cellP1);
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const outerHandle = container.querySelector(
        ".block-handle--outer.is-visible",
      );
      const midHandle = container.querySelector<HTMLElement>(
        '[data-testid="container-block-handle"].is-visible',
      );
      const innerHandle = container.querySelector(
        '[data-testid="nested-block-handle"].is-visible',
      );
      assert.ok(outerHandle, "details outer handle must stay visible");
      assert.ok(midHandle, "nested table mid handle must be visible");
      assert.ok(innerHandle, "nested cell inner handle must be visible");

      // Typing inside nested table cell keeps BOTH outer container (details) and mid container (table) handles visible
      await act(async () => {
        tiptap.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "y",
            bubbles: true,
          }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });

      assert.equal(
        container.querySelectorAll(".block-handle--outer.is-visible").length,
        1,
        "details outer handle remains visible when typing in nested table",
      );
      assert.equal(
        container.querySelectorAll(
          '[data-testid="container-block-handle"].is-visible',
        ).length,
        1,
        "nested table container handle remains visible when typing in nested table",
      );

      // Clicking nested table mid handle opens its block menu
      const midBtn = midHandle.querySelector("button")!;
      await act(async () => {
        midBtn.dispatchEvent(
          new win.MouseEvent("click", { bubbles: true }) as unknown as Event,
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.ok(
        container.querySelector(".editor-block-menu"),
        "clicking nested table container handle opens block menu",
      );
    } finally {
      await act(async () => {
        root!.unmount();
      });
      container.remove();
    }
  });
});
