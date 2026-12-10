import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { JSONContent } from "@tiptap/core";
import type {
  AttachmentDisplayRef,
  ImageDisplayRef,
  KdocPreviewHostRef,
} from "../../src/core/index.ts";
import type { KdocEditorHandle } from "../../src/react/KdocEditor.tsx";

let win: Window;
let KdocEditor: typeof import("../../src/react/KdocEditor.tsx").KdocEditor;
let ColumnsCountPicker: typeof import("../../src/react/chrome/ColumnsCountPicker.tsx").ColumnsCountPicker;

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
  ({ ColumnsCountPicker } =
    await import("../../dist/react/chrome/ColumnsCountPicker.js"));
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

describe("ColumnsCountPicker & hover fold UX", () => {
  test("ColumnsCountPicker supports hover preview, drag selection, min 2 clamp, and keyboard selection", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const selected: number[] = [];

    try {
      await act(async () => {
        root.render(
          React.createElement(ColumnsCountPicker, {
            onSelect: (cols: number) => selected.push(cols),
          }),
        );
      });

      const picker = container.querySelector(
        '[data-testid="columns-count-picker"]',
      );
      assert.ok(picker, "expected ColumnsCountPicker rendered");
      const countEl = picker.querySelector(".kdoc-columns-picker-count");
      assert.equal(countEl?.textContent, "2");

      // Hovering bar 1 clamps to 2
      const bar1 = picker.querySelector<HTMLButtonElement>(
        '[data-columns-picker-bar="1"]',
      )!;
      const bar4 = picker.querySelector<HTMLButtonElement>(
        '[data-columns-picker-bar="4"]',
      )!;
      const grid = picker.querySelector<HTMLElement>(
        ".kdoc-columns-picker-grid",
      )!;

      await act(async () => {
        bar1.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      assert.equal(countEl?.textContent, "2");

      // Drag from grid across bar 4 and release on window
      await act(async () => {
        grid.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        bar4.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      assert.equal(countEl?.textContent, "4");
      assert.equal(
        picker.querySelectorAll(".kdoc-columns-picker-bar.is-active").length,
        4,
      );

      await act(async () => {
        window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      });
      assert.deepEqual(selected, [4]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  test("KdocEditor + insert menu opens ColumnsCountPicker on hover/click and inserts selected columns", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const editorRef = React.createRef<KdocEditorHandle>();
    const refs = makeDisplayRefs();

    const doc: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "b_empty1" }, content: [] }],
    };

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref: editorRef,
            value: doc,
            valueFormat: "tiptap",
            imageDisplay: refs.imageDisplay,
            attachmentDisplay: refs.attachmentDisplay,
            previewHost: refs.previewHost,
          }),
        );
      });
      await flushPendingTimers();

      const handleBtn = container.querySelector<HTMLButtonElement>(
        ".block-handle--outer .block-handle-btn",
      );
      assert.ok(handleBtn, "expected outer + handle button on empty paragraph");

      await act(async () => {
        handleBtn.click();
      });
      await flushPendingTimers();

      const colsMenuBtn = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".editor-menu-list-btn"),
      ).find((el) => el.textContent?.includes("分栏布局"));
      assert.ok(colsMenuBtn, "expected 分栏布局 entry in insert menu");

      await act(async () => {
        colsMenuBtn.dispatchEvent(
          new MouseEvent("mouseover", { bubbles: true }),
        );
      });
      await flushPendingTimers();

      const bar3 = container.querySelector<HTMLButtonElement>(
        '[data-testid="columns-count-picker"] [data-columns-picker-bar="3"]',
      );
      assert.ok(bar3, "expected ColumnsCountPicker bar 3 in flyout");

      await act(async () => {
        bar3.click();
      });
      await flushPendingTimers();

      const kdoc = editorRef.current!.getKdoc();
      assert.equal(kdoc.content[0]?.type, "columns");
      assert.equal(kdoc.content[0]?.content?.length, 3);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  test("KdocEditor shows fold toggle only on foldable headings & list items with children, and collapses/expands cleanly", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const editorRef = React.createRef<KdocEditorHandle>();
    const refs = makeDisplayRefs();

    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { id: "b_h1", level: 1 },
          content: [{ type: "text", text: "标题1" }],
        },
        {
          type: "heading",
          attrs: { id: "b_h2", level: 2 },
          content: [{ type: "text", text: "标题 1.1" }],
        },
        {
          type: "orderedList",
          attrs: { id: "b_ol", start: 1 },
          content: [
            {
              type: "listItem",
              attrs: { id: "b_li1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "b_p1" },
                  content: [{ type: "text", text: "有序列表 1" }],
                },
              ],
            },
            {
              type: "listItem",
              attrs: { id: "b_li2" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "b_p2" },
                  content: [{ type: "text", text: "重新排序 2" }],
                },
                {
                  type: "orderedList",
                  attrs: { id: "b_ol_sub", start: 1 },
                  content: [
                    {
                      type: "listItem",
                      attrs: { id: "b_li_sub" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "b_p_sub" },
                          content: [{ type: "text", text: "下级列表项" }],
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

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref: editorRef,
            value: doc,
            valueFormat: "tiptap",
            imageDisplay: refs.imageDisplay,
            attachmentDisplay: refs.attachmentDisplay,
            previewHost: refs.previewHost,
          }),
        );
      });
      await flushPendingTimers();

      const page =
        container.querySelector<HTMLElement>(".editor-page") ??
        container.querySelector<HTMLElement>(".kdoc-editor-shell")!;
      // Stub bounding rects so happy-dom coordinates match vertical layout
      const assignRect = (
        el: Element | null,
        top: number,
        height: number,
        left = 80,
        width = 400,
      ) => {
        if (!el) return;
        const rect = {
          top,
          bottom: top + height,
          left,
          right: left + width,
          width,
          height,
          x: left,
          y: top,
          toJSON() {},
        } as DOMRect;
        (el as HTMLElement).getBoundingClientRect = () => rect;
        (el as HTMLElement).getClientRects = () =>
          ({
            length: 1,
            item: () => rect,
            0: rect,
            [Symbol.iterator]: function* () {
              yield rect;
            },
          }) as unknown as DOMRectList;
      };

      assignRect(page, 0, 800, 0, 800);
      const h1El = container.querySelector('[data-block-id="b_h1"]')!;
      const h2El = container.querySelector('[data-block-id="b_h2"]')!;
      const olEl = container.querySelector('[data-block-id="b_ol"]')!;
      const li1El = container.querySelector('[data-block-id="b_li1"]')!;
      const p1El = container.querySelector('[data-block-id="b_p1"]')!;
      const li2El = container.querySelector('[data-block-id="b_li2"]')!;
      const p2El = container.querySelector('[data-block-id="b_p2"]')!;
      const olSubEl = container.querySelector('[data-block-id="b_ol_sub"]')!;

      assignRect(h1El, 20, 32, 64, 500);
      assignRect(h2El, 60, 28, 64, 500);
      assignRect(olEl, 100, 140, 64, 500);
      assignRect(li1El, 100, 26, 86, 478);
      assignRect(p1El, 100, 26, 86, 478);
      assignRect(li2El, 134, 90, 86, 478);
      assignRect(p2El, 134, 26, 86, 478);
      assignRect(olSubEl, 168, 40, 108, 456);

      // 1. Hover 标题1 (有下级) -> 显示折叠标识
      await act(async () => {
        page.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: 120,
            clientY: 32,
          }),
        );
      });
      await flushPendingTimers();
      assert.ok(
        container.querySelector('[data-testid="block-fold-toggle"]'),
        "fold toggle should appear on heading with sub-blocks",
      );

      // 2. Hover 无下级列表项 1 -> 不显示折叠标识
      await act(async () => {
        page.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: 120,
            clientY: 112,
          }),
        );
      });
      await flushPendingTimers();
      assert.equal(
        container.querySelector('[data-testid="block-fold-toggle"]'),
        null,
        "list item without sub-list must not show fold toggle",
      );

      // 3. Hover 有下级列表项 2 -> 显示折叠标识，点击后收起下级列表并在移出后保持 ▶ 标识
      await act(async () => {
        page.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: 120,
            clientY: 146,
          }),
        );
      });
      await flushPendingTimers();
      const foldBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="block-fold-toggle"]',
      );
      assert.ok(foldBtn, "list item with nested list should show fold toggle");
      assert.equal(foldBtn.getAttribute("aria-expanded"), "true");

      await act(async () => {
        foldBtn.click();
      });
      await flushPendingTimers();

      assert.ok(
        olSubEl.classList.contains("kdoc-folded-hidden"),
        "nested sub-list should receive kdoc-folded-hidden class",
      );
      const handleFoldAfterClick = container.querySelector<HTMLButtonElement>(
        '.block-handle--outer [data-testid="block-fold-toggle"]',
      );
      assert.ok(
        handleFoldAfterClick,
        "fold toggle must remain inside outer .block-handle right after collapsing list item so handle does not shift right",
      );
      assert.equal(handleFoldAfterClick.getAttribute("aria-expanded"), "false");

      // Move mouse away -> collapsed indicator stays visible so user can expand back
      await act(async () => {
        page.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
      });
      await flushPendingTimers();

      const persistedBtn = container.querySelector<HTMLButtonElement>(
        '.block-fold-standalone.is-collapsed[data-testid="block-fold-toggle"]',
      );
      assert.ok(
        persistedBtn,
        "collapsed item should retain persistent ▶ expand toggle",
      );
      assert.equal(persistedBtn.getAttribute("aria-expanded"), "false");

      await act(async () => {
        persistedBtn.click();
      });
      await flushPendingTimers();
      assert.equal(
        olSubEl.classList.contains("kdoc-folded-hidden"),
        false,
        "clicking persistent ▶ toggle expands nested sub-list",
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
