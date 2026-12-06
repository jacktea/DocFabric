import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { JSONContent } from "@tiptap/core";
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

      // Close menu, add text & select range in td p so TablePopToolbar appears
      await act(async () => {
        const tiptap = container.querySelector<HTMLElement>(".tiptap")!;
        tiptap.focus();
        tdEl.textContent = "表内内容";
        const textNode = tdEl.firstChild!;
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, 4);
        const sel = win.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        document.dispatchEvent(
          new win.PointerEvent("pointerdown", {
            bubbles: true,
          }) as unknown as Event,
        );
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
        selectTextIn(tdParaAfterUndo);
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
});
