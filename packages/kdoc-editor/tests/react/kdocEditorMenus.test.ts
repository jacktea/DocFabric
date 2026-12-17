import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getSchema, type Editor } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import {
  createEditorExtensions,
  editorStatePlugins,
  type AttachmentDisplayRef,
  type ImageDisplayRef,
  type KdocPreviewHostRef,
} from "../../src/core/index.ts";

let win: Window;
let KdocEditor: typeof import("../../src/react/KdocEditor.tsx").KdocEditor;
let TablePopToolbar: typeof import("../../src/react/chrome/TablePopToolbar.tsx").TablePopToolbar;
let EditorPrimitives: typeof import("../../src/react/chrome/EditorPrimitives.tsx");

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
    "Element",
    "Node",
    "Text",
    "DocumentFragment",
    "Event",
    "MouseEvent",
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
  ({ TablePopToolbar } =
    await import("../../dist/react/chrome/TablePopToolbar.js"));
  EditorPrimitives =
    await import("../../dist/react/chrome/EditorPrimitives.js");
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

function mount(element: React.ReactElement): {
  container: HTMLElement;
  rerender: (nextElement: React.ReactElement) => void;
  unmount: () => void;
} {
  const container = document.createElement("div");
  document.body.appendChild(container);
  let root: Root;
  act(() => {
    root = createRoot(container);
    root.render(element);
  });
  return {
    container,
    rerender: (nextElement: React.ReactElement) => {
      act(() => {
        root.render(nextElement);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("KdocEditor menu UX regressions", () => {
  test("TablePopToolbar text-type dropdown renders compact left-aligned menu instead of wide w-36 centered box", () => {
    const schema = getSchema(createEditorExtensions());
    const state = EditorState.create({
      doc: schema.nodeFromJSON({
        type: "doc",
        content: [
          {
            type: "table",
            attrs: { id: "t1" },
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
                        attrs: { id: "p1" },
                        content: [{ type: "text", text: "单元格" }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
      plugins: editorStatePlugins(),
    });
    const positioned = state.apply(
      state.tr.setSelection(TextSelection.create(state.doc, 4, 6)),
    );
    const fakeEditor = {
      state: positioned,
      schema,
      isActive: () => false,
      getAttributes: () => ({}),
      view: { state: positioned, dispatch: () => {} },
    } as unknown as Editor;

    const mounted = mount(
      React.createElement(TablePopToolbar, { editor: fakeEditor }),
    );
    try {
      const trigger = mounted.container.querySelector<HTMLButtonElement>(
        'button[aria-label="文本类型"]',
      );
      assert.ok(trigger, "expected text-type trigger button");
      act(() => {
        trigger.click();
      });
      const paragraphBtn = Array.from(
        mounted.container.querySelectorAll<HTMLButtonElement>("button"),
      ).find((btn) => btn.textContent?.trim() === "正文");
      assert.ok(paragraphBtn, "expected paragraph item in text-type dropdown");
      const dropdown = paragraphBtn.parentElement;
      assert.ok(dropdown);
      assert.ok(dropdown.classList.contains("kdoc-table-pop-menu"));
      assert.ok(paragraphBtn.classList.contains("kdoc-table-pop-item"));
      const stylesCss = fs.readFileSync(
        new URL("../../src/core/styles.css", import.meta.url),
        "utf8",
      );
      assert.match(
        stylesCss,
        /\.kdoc-table-pop-menu\s*\{[^}]*min-width:\s*92px;/s,
      );
      assert.match(
        stylesCss,
        /\.kdoc-ui-btn\.kdoc-table-pop-item\s*\{[^}]*justify-content:\s*flex-start;/s,
      );
    } finally {
      mounted.unmount();
    }
  });

  test("slash menu scrolls active option into view on ArrowDown / ArrowUp", async () => {
    const doc = {
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p1" } }],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const mounted = mount(
      React.createElement(
        "div",
        { className: "editor-page" },
        React.createElement(KdocEditor, {
          value: doc,
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      ),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const tiptap = mounted.container.querySelector<HTMLElement>(".tiptap");
      assert.ok(tiptap, "tiptap mounted");
      const p = tiptap.querySelector("p");
      assert.ok(p, "initial paragraph mounted");

      await act(async () => {
        tiptap.focus();
        const range = document.createRange();
        range.setStart(p, 0);
        range.setEnd(p, 0);
        const sel = win.getSelection();
        assert.ok(sel);
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        const ev = new win.KeyboardEvent("keydown", {
          key: "/",
          bubbles: true,
          cancelable: true,
        }) as unknown as Event;
        tiptap.dispatchEvent(ev);
        p.textContent = "/";
        const textNode = p.firstChild;
        assert.ok(textNode);
        const afterRange = document.createRange();
        afterRange.setStart(textNode, 1);
        afterRange.setEnd(textNode, 1);
        sel.removeAllRanges();
        sel.addRange(afterRange);
        document.dispatchEvent(new Event("selectionchange"));
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const menu = mounted.container.querySelector<HTMLElement>(
        '[data-testid="slash-menu"]',
      );
      assert.ok(menu, "slash menu opened");

      Object.defineProperty(menu, "clientHeight", {
        configurable: true,
        value: 120,
      });
      menu.scrollTop = 0;
      const options = Array.from(
        menu.querySelectorAll<HTMLElement>('[role="option"]'),
      );
      assert.ok(options.length > 10, "expected many slash items");
      options.forEach((opt, i) => {
        Object.defineProperty(opt, "offsetTop", {
          configurable: true,
          value: 5 + i * 36,
        });
        Object.defineProperty(opt, "offsetHeight", {
          configurable: true,
          value: 36,
        });
      });

      for (let step = 0; step < 5; step += 1) {
        act(() => {
          const ev = new win.KeyboardEvent("keydown", {
            key: "ArrowDown",
            bubbles: true,
            cancelable: true,
          }) as unknown as Event;
          tiptap.dispatchEvent(ev);
        });
      }

      assert.equal(options[5]?.getAttribute("aria-selected"), "true");
      assert.ok(
        menu.scrollTop > 0,
        `expected slash menu to scroll down, got scrollTop=${menu.scrollTop}`,
      );
      assert.ok(
        menu.scrollTop >= 5 + 5 * 36 + 36 + 5 - 120,
        `expected item 5 inside scroll window, got scrollTop=${menu.scrollTop}`,
      );

      for (let step = 0; step < 5; step += 1) {
        act(() => {
          const ev = new win.KeyboardEvent("keydown", {
            key: "ArrowUp",
            bubbles: true,
            cancelable: true,
          }) as unknown as Event;
          tiptap.dispatchEvent(ev);
        });
      }
      assert.equal(options[0]?.getAttribute("aria-selected"), "true");
      assert.equal(menu.scrollTop, 0);
    } finally {
      mounted.unmount();
    }
  });

  test("slash menu flips above caret when near bottom of .editor-canvas viewport", async () => {
    const doc = {
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p1" } }],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const mounted = mount(
      React.createElement(
        "div",
        { className: "editor-canvas" },
        React.createElement(
          "div",
          { className: "editor-page" },
          React.createElement(KdocEditor, {
            value: doc,
            editable: true,
            mode: "edit",
            imageDisplay,
            attachmentDisplay,
            previewHost,
          }),
        ),
      ),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const canvas =
        mounted.container.querySelector<HTMLElement>(".editor-canvas")!;
      const page =
        mounted.container.querySelector<HTMLElement>(".editor-page")!;
      const tiptap = mounted.container.querySelector<HTMLElement>(".tiptap")!;
      const p = tiptap.querySelector("p")!;

      canvas.getBoundingClientRect = () =>
        ({
          top: 50,
          bottom: 550,
          left: 0,
          right: 1000,
          width: 1000,
          height: 500,
          x: 0,
          y: 50,
          toJSON() {},
        }) as DOMRect;
      page.getBoundingClientRect = () =>
        ({
          top: 50,
          bottom: 850,
          left: 100,
          right: 900,
          width: 800,
          height: 800,
          x: 100,
          y: 50,
          toJSON() {},
        }) as DOMRect;

      // Place caret near bottom of the canvas (viewport y: 490..510 => page y: 440..460)
      const view = tiptap as unknown as {
        parentNode?: unknown;
      };
      void view;
      // Mock Range.getClientRects / caret coords via DOM selection and coordsAtPos fallback:
      // Override win.Range.prototype.getClientRects so ProseMirror coordsAtPos reports y=490..510
      const origGetClientRects = win.Range.prototype.getClientRects;
      win.Range.prototype.getClientRects = (() => [
        {
          top: 490,
          bottom: 510,
          left: 140,
          right: 148,
          width: 8,
          height: 20,
          x: 140,
          y: 490,
          toJSON() {},
        },
      ]) as unknown as typeof win.Range.prototype.getClientRects;

      const origOffsetWidth = Object.getOwnPropertyDescriptor(
        win.HTMLElement.prototype,
        "offsetWidth",
      );
      const origOffsetHeight = Object.getOwnPropertyDescriptor(
        win.HTMLElement.prototype,
        "offsetHeight",
      );
      Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", {
        configurable: true,
        get() {
          return (this as HTMLElement).dataset?.testid === "slash-menu"
            ? 200
            : 0;
        },
      });
      Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", {
        configurable: true,
        get() {
          return (this as HTMLElement).dataset?.testid === "slash-menu"
            ? 300
            : 0;
        },
      });

      try {
        await act(async () => {
          tiptap.focus();
          const range = document.createRange();
          range.setStart(p, 0);
          range.setEnd(p, 0);
          const sel = win.getSelection()!;
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
          tiptap.dispatchEvent(
            new win.KeyboardEvent("keydown", {
              key: "/",
              bubbles: true,
              cancelable: true,
            }) as unknown as Event,
          );
          p.textContent = "/";
          const afterRange = document.createRange();
          afterRange.setStart(p.firstChild!, 1);
          afterRange.setEnd(p.firstChild!, 1);
          sel.removeAllRanges();
          sel.addRange(afterRange);
          document.dispatchEvent(new Event("selectionchange"));
        });
        await act(async () => {
          await flushPendingTimers();
        });

        const menu = mounted.container.querySelector<HTMLElement>(
          '[data-testid="slash-menu"]',
        );
        assert.ok(menu, "slash menu mounted");
        const top = Number.parseFloat(menu.style.top || "0");
        // Page top for caret is 490 - 50 - 6 = 434 (flipTop). Flipped height 300 => top = 134 (well inside [8, 492])
        assert.ok(
          top < 434 && top >= 8,
          `expected slash menu flipped above caret inside canvas, got top=${top}`,
        );
        assert.ok(
          top + 300 <= 492,
          `expected slash menu bottom inside visible canvas (<= 492), got ${top + 300}`,
        );
      } finally {
        win.Range.prototype.getClientRects = origGetClientRects;
        if (origOffsetWidth) {
          Object.defineProperty(
            win.HTMLElement.prototype,
            "offsetWidth",
            origOffsetWidth,
          );
        }
        if (origOffsetHeight) {
          Object.defineProperty(
            win.HTMLElement.prototype,
            "offsetHeight",
            origOffsetHeight,
          );
        }
      }
    } finally {
      mounted.unmount();
    }
  });

  test("clicking callout title area selects the callout block and opens block toolbar", async () => {
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const mounted = mount(
      React.createElement(KdocEditor, {
        value: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              attrs: { id: "p_before" },
              content: [{ type: "text", text: "前一段正文" }],
            },
            {
              type: "callout",
              attrs: { id: "c_title_select", kind: "info" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "c_p1" },
                  content: [{ type: "text", text: "说明" }],
                },
              ],
            },
          ],
        },
        editable: true,
        mode: "edit",
        imageDisplay,
        attachmentDisplay,
        previewHost,
      }),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });
      assert.ok(mounted.container.querySelector(".block-toolbar") === null);

      const titleEl = mounted.container.querySelector<HTMLElement>(
        ".kdoc-callout-title",
      );
      assert.ok(titleEl, "expected .kdoc-callout-title element");
      assert.equal(titleEl.getAttribute("contenteditable"), "false");

      await act(async () => {
        titleEl.dispatchEvent(
          new MouseEvent("mousedown", {
            bubbles: true,
            cancelable: true,
            button: 0,
          }),
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const toolbar = mounted.container.querySelector(".block-toolbar");
      assert.ok(
        toolbar,
        "clicking callout title must select callout and show block toolbar",
      );
      assert.ok(
        toolbar.textContent?.includes("提示类型"),
        "callout block toolbar must show kind selector",
      );
    } finally {
      mounted.unmount();
    }
  });

  test("callout block title and toolbar options follow document locale and update live", async () => {
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const docValue = {
      type: "doc",
      content: [
        {
          type: "callout",
          attrs: { id: "c_i18n", kind: "warning" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "c_i18n_p" },
              content: [{ type: "text", text: "Check configuration" }],
            },
          ],
        },
      ],
    };
    const renderEditor = (locale?: string) =>
      React.createElement(KdocEditor, {
        value: docValue,
        editable: true,
        mode: "edit",
        locale,
        imageDisplay,
        attachmentDisplay,
        previewHost,
      });

    const mounted = mount(renderEditor("en-US"));
    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const titleEl = mounted.container.querySelector<HTMLElement>(
        ".kdoc-callout-title",
      );
      assert.ok(titleEl);
      assert.equal(titleEl.textContent, "Warning");

      await act(async () => {
        titleEl.dispatchEvent(
          new MouseEvent("mousedown", {
            bubbles: true,
            cancelable: true,
            button: 0,
          }),
        );
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const toolbar = mounted.container.querySelector(".block-toolbar");
      assert.ok(toolbar, "expected callout toolbar");
      assert.ok(
        toolbar.textContent?.includes("Warning"),
        "callout kind selector must reflect English locale",
      );

      await act(async () => {
        mounted.rerender(renderEditor("fr-FR"));
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        mounted.container.querySelector(".kdoc-callout-title")?.textContent,
        "Avertissement",
      );
      assert.ok(
        mounted.container
          .querySelector(".block-toolbar")
          ?.textContent?.includes("Avertissement"),
      );

      await act(async () => {
        mounted.rerender(renderEditor("zh-CN"));
      });
      await act(async () => {
        await flushPendingTimers();
      });
      assert.equal(
        mounted.container.querySelector(".kdoc-callout-title")?.textContent,
        "警告",
      );
    } finally {
      mounted.unmount();
    }
  });

  test("EditorPrimitives Select resolves item labels (including cloned/wrapped items) and prevents mousedown blur on options", async () => {
    const { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } =
      EditorPrimitives;
    let selected = "default";
    // Simulate HMR / wrapper copy of SelectItem carrying displayName
    function ClonedSelectItem(props: React.ComponentProps<typeof SelectItem>) {
      return React.createElement(SelectItem, props);
    }
    ClonedSelectItem.displayName = "KdocEditorSelectItem";

    const mounted = mount(
      React.createElement(
        Select,
        {
          value: selected,
          onValueChange: (v: string) => {
            selected = v;
          },
        },
        React.createElement(
          SelectTrigger,
          { size: "sm", className: "editor-bubble-select" },
          React.createElement(SelectValue),
        ),
        React.createElement(
          SelectContent,
          null,
          React.createElement(
            ClonedSelectItem,
            { value: "default" },
            "默认字号",
          ),
          React.createElement(SelectItem, { value: "16" }, "16"),
        ),
      ),
    );
    try {
      const trigger = mounted.container.querySelector<HTMLButtonElement>(
        ".editor-bubble-select",
      );
      assert.ok(trigger, "select trigger rendered");
      assert.match(
        trigger.textContent ?? "",
        /默认字号/,
        "SelectValue must resolve label instead of raw value 'default'",
      );

      await act(async () => {
        trigger.click();
      });

      const listbox = document.body.querySelector(".kdoc-ui-select-content");
      assert.ok(listbox, "SelectContent portaled with .kdoc-ui-select-content");
      const options = listbox.querySelectorAll<HTMLElement>("[role='option']");
      assert.equal(options.length, 2);

      const mousedownEv = new win.MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
      });
      options[1].dispatchEvent(mousedownEv);
      assert.equal(
        mousedownEv.defaultPrevented,
        true,
        "option mousedown must call preventDefault to keep bubble focus",
      );

      // ArrowDown / ArrowUp navigates enabled options in SelectContent
      options[0].focus();
      await act(async () => {
        options[0].dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "ArrowDown",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      assert.equal(document.activeElement, options[1]);
      await act(async () => {
        options[1].dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "ArrowUp",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      assert.equal(document.activeElement, options[0]);

      await act(async () => {
        options[1].click();
      });
      assert.equal(selected, "16");
    } finally {
      mounted.unmount();
    }
  });

  test("bubble font-size trigger prevents mousedown focus theft and renders in-bubble listbox", async () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p1" },
          content: [{ type: "text", text: "选中这段测试文字" }],
        },
      ],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const mounted = mount(
      React.createElement(
        "div",
        { className: "editor-page" },
        React.createElement(KdocEditor, {
          value: doc,
          editable: true,
          mode: "edit",
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      ),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });

      const tiptap = mounted.container.querySelector<HTMLElement>(".tiptap");
      const p = tiptap?.querySelector("p");
      const textNode = p?.firstChild;
      assert.ok(tiptap && textNode);

      await act(async () => {
        tiptap.focus();
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, 4);
        const sel = win.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        await flushPendingTimers();
      });

      const trigger = mounted.container.querySelector<HTMLButtonElement>(
        ".editor-bubble .editor-bubble-select",
      );
      assert.ok(trigger, "bubble font-size trigger rendered");

      const triggerMousedown = new win.MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
      });
      trigger.dispatchEvent(triggerMousedown);
      assert.equal(
        triggerMousedown.defaultPrevented,
        true,
        "bubble font-size trigger mousedown must preventDefault to avoid stealing editor focus",
      );

      await act(async () => {
        trigger.click();
      });

      // 字号下拉与文字类型下拉同构：面板渲染在气泡内（role=listbox），不再走 portal。
      const bubble = trigger.closest(".editor-bubble");
      const listbox = bubble?.querySelector<HTMLElement>('[role="listbox"]');
      assert.ok(listbox, "font-size dropdown renders inside the bubble");
      assert.equal(
        listbox.querySelectorAll("[role='option']").length,
        8,
        "默认字号 + 7 档字号",
      );
      assert.ok(
        trigger.getAttribute("aria-expanded") === "true",
        "trigger reflects expanded state",
      );

      const option20 = [
        ...listbox.querySelectorAll<HTMLElement>("[role='option']"),
      ].find((el) => el.textContent === "20");
      assert.ok(option20, "option 20 rendered");

      await act(async () => {
        option20!.click();
      });

      assert.equal(
        trigger.getAttribute("aria-expanded"),
        "false",
        "menu closes after picking a size",
      );
      assert.ok(
        !trigger.closest(".editor-bubble")?.querySelector('[role="listbox"]'),
        "listbox unmounted after pick",
      );
      assert.match(
        trigger.textContent ?? "",
        /20/,
        "trigger label reflects applied font size",
      );

      // Re-open and pick 默认字号 while text also has a color mark: must restore default size and keep color.
      const colorBtn = mounted.container.querySelector<HTMLButtonElement>(
        '.editor-bubble button[aria-label="文字颜色与背景高亮"]',
      );
      assert.ok(colorBtn, "color trigger rendered");
      await act(async () => {
        colorBtn.click();
      });
      const redSwatch = document.body.querySelector<HTMLButtonElement>(
        '[data-testid="color-preset-card"] button[title*="红"], [data-testid="color-preset-card"] button[aria-label*="红"]',
      );
      assert.ok(redSwatch, "red text color swatch rendered");
      await act(async () => {
        redSwatch.click();
      });
      await act(async () => {
        trigger.click();
      });
      const listbox2 = bubble?.querySelector<HTMLElement>('[role="listbox"]');
      const optionDefault = [
        ...(listbox2?.querySelectorAll<HTMLElement>("[role='option']") ?? []),
      ].find((el) => el.textContent === "默认字号");
      assert.ok(optionDefault, "默认字号 option rendered");
      await act(async () => {
        optionDefault!.click();
      });
      assert.match(
        trigger.textContent ?? "",
        /默认字号/,
        "trigger label returns to 默认字号 even when text color is set",
      );
      const styledSpan = tiptap.querySelector<HTMLElement>(".kdoc-text-style");
      assert.ok(styledSpan, "colored text retains kdoc-text-style span");
      assert.ok(styledSpan.style.color, "text color is preserved");
      assert.equal(
        styledSpan.style.fontSize,
        "",
        "inline font-size is cleared after clicking 默认字号",
      );
    } finally {
      mounted.unmount();
    }
  });

  test("bubble stays centered on the selection when it ends at a soft-wrapped line end", async () => {
    // 模拟 40 字/行、每字 10px、行高 24px 的软换行段落。选区 [30, 40)
    // 恰好包含第一行最后一个字符，终点坐标默认会落到第二行行首。
    const text =
      "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p1" },
          content: [{ type: "text", text }],
        },
      ],
    };
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const mounted = mount(
      React.createElement(
        "div",
        { className: "editor-canvas" },
        React.createElement(
          "div",
          { className: "editor-page" },
          React.createElement(KdocEditor, {
            value: doc,
            editable: true,
            mode: "edit",
            imageDisplay,
            attachmentDisplay,
            previewHost,
          }),
        ),
      ),
    );
    const originalGetClientRects = win.Range.prototype.getClientRects;
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(
      win.HTMLElement.prototype,
      "offsetWidth",
    );
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(
      win.HTMLElement.prototype,
      "offsetHeight",
    );
    const makeRect = (
      left: number,
      right: number,
      top: number,
      bottom: number,
    ) =>
      ({
        x: left,
        y: top,
        top,
        left,
        bottom,
        right,
        width: right - left,
        height: bottom - top,
        toJSON() {
          return this;
        },
      }) as DOMRect;
    const rectAtChar = (offset: number) => {
      const line = Math.floor(offset / 40);
      const column = offset % 40;
      const left = 100 + column * 10;
      return makeRect(left, left + 10, 100 + line * 24, 124 + line * 24);
    };
    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const canvas =
        mounted.container.querySelector<HTMLElement>(".editor-canvas");
      const page = mounted.container.querySelector<HTMLElement>(".editor-page");
      const tiptap = mounted.container.querySelector<HTMLElement>(".tiptap");
      const paragraph = tiptap?.querySelector("p");
      const textNode = paragraph?.firstChild;
      assert.ok(canvas && page && tiptap && paragraph && textNode);

      canvas.getBoundingClientRect = () => makeRect(100, 900, 0, 800);
      page.getBoundingClientRect = () => makeRect(100, 900, 0, 800);
      // 整段块的矩形：旧逻辑回退为“整段居中”时会得到 500（相对页面 400）。
      paragraph.getBoundingClientRect = () => makeRect(100, 900, 90, 170);

      win.Range.prototype.getClientRects = function () {
        const node = this.startContainer;
        if (node.nodeType === 3) {
          const startOffset = this.startOffset;
          const endOffset = this.endOffset;
          const rects: DOMRect[] = [];
          if (startOffset === endOffset) {
            rects.push(rectAtChar(startOffset));
          } else {
            for (let i = startOffset; i < endOffset; i++) {
              rects.push(rectAtChar(i));
            }
          }
          return Object.assign(rects, {
            item: (index: number) => rects[index] ?? null,
          }) as unknown as DOMRectList;
        }
        return originalGetClientRects.call(this);
      };
      Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", {
        configurable: true,
        get() {
          return (this as HTMLElement).classList?.contains("editor-bubble")
            ? 200
            : 0;
        },
      });
      Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", {
        configurable: true,
        get() {
          return (this as HTMLElement).classList?.contains("editor-bubble")
            ? 36
            : 0;
        },
      });

      await act(async () => {
        tiptap.focus();
        const range = document.createRange();
        // 第一行 [0,40)，选区止于第一行最后一字之后（文档位置 = 文本偏移 40）。
        range.setStart(textNode, 30);
        range.setEnd(textNode, 40);
        const selection = win.getSelection();
        assert.ok(selection);
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      });
      await act(async () => {
        await flushPendingTimers();
      });

      const bubble =
        mounted.container.querySelector<HTMLElement>(".editor-bubble");
      assert.ok(bubble);
      assert.equal(bubble.getAttribute("data-bubble-context"), "text");
      // 选区中点 = (字符 30 左边缘 400 + 字符 39 右边缘 500) / 2 = 450，
      // 减去页面左边缘 100 => 350。若终点误取下一行行首，会回退为整段居中 400。
      assert.equal(bubble.style.left, "350px");
    } finally {
      win.Range.prototype.getClientRects = originalGetClientRects;
      if (originalOffsetWidth) {
        Object.defineProperty(
          win.HTMLElement.prototype,
          "offsetWidth",
          originalOffsetWidth,
        );
      }
      if (originalOffsetHeight) {
        Object.defineProperty(
          win.HTMLElement.prototype,
          "offsetHeight",
          originalOffsetHeight,
        );
      }
      mounted.unmount();
    }
  });

  test("when onRequestAsset is provided, image-upload merges into picker while standalone upload-only keeps image-upload", async () => {
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const doc = {
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p-merge" } }],
    };

    // 1. Both onRequestAsset and onUploadImage provided -> toolbar image opens picker directly, slash menu has no duplicate image-upload
    const requests: unknown[] = [];
    const mergedMount = mount(
      React.createElement(KdocEditor, {
        value: doc,
        variant: "classic",
        preset: "classic-full",
        imageDisplay,
        attachmentDisplay,
        previewHost,
        onUploadImage: async () => ({ assetId: "ast-1" }),
        onRequestAsset: (req) => requests.push(req),
      }),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const imgBtn = mergedMount.container.querySelector<HTMLButtonElement>(
        '[data-classic-action="image"]',
      );
      assert.ok(imgBtn);
      assert.equal(imgBtn.getAttribute("aria-haspopup"), null);
      await act(async () => {
        imgBtn.click();
      });
      assert.equal(requests.length, 1);
      assert.deepEqual(requests[0], {
        kind: "image",
        mode: "insert",
        blockId: "p-merge",
      });

      const componentsBtn =
        mergedMount.container.querySelector<HTMLButtonElement>(
          '[data-testid="classic-insert-components-trigger"]',
        );
      assert.ok(componentsBtn);
      await act(async () => {
        componentsBtn.click();
      });
      const attachBtn = mergedMount.container.querySelector<HTMLButtonElement>(
        '[data-classic-insert-kind="attachment"]',
      );
      assert.ok(attachBtn);
      await act(async () => {
        attachBtn.click();
      });
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[1], {
        kind: "attachment",
        mode: "insert",
        blockId: "p-merge",
      });
    } finally {
      mergedMount.unmount();
    }

    // 2. Only onUploadImage provided (no onRequestAsset) -> standalone upload remains enabled
    const standaloneMount = mount(
      React.createElement(KdocEditor, {
        value: doc,
        variant: "block",
        imageDisplay,
        attachmentDisplay,
        previewHost,
        onUploadImage: async () => ({ assetId: "ast-2" }),
      }),
    );
    try {
      await act(async () => {
        await flushPendingTimers();
      });
      const tiptap = standaloneMount.container.querySelector(".tiptap");
      assert.ok(tiptap);
      assert.ok(
        standaloneMount.container.querySelector(".editor-hidden-file-input"),
      );
    } finally {
      standaloneMount.unmount();
    }
  });
});
