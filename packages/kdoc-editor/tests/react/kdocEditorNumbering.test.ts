import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { JSONContent } from "@tiptap/core";

let win: Window;
let KdocEditor: typeof import("../../src/react/KdocEditor.tsx").KdocEditor;
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

before(async () => {
  win = new Window({ url: "http://localhost:5173/", width: 1440, height: 900 });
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
  const origGetBoundingClientRect =
    win.HTMLElement.prototype.getBoundingClientRect;
  win.HTMLElement.prototype.getBoundingClientRect = function (
    this: HTMLElement,
  ) {
    const rect = origGetBoundingClientRect.call(this);
    if (rect.width > 0 || rect.height > 0) return rect;
    if (
      this.classList.contains("editor-canvas") ||
      this.classList.contains("editor-stage") ||
      this.classList.contains("editor-root") ||
      this.classList.contains("kdoc-editor-shell")
    ) {
      return {
        top: 40,
        left: 0,
        right: 1200,
        bottom: 840,
        width: 1200,
        height: 800,
        x: 0,
        y: 40,
        toJSON: () => ({}),
      } as DOMRect;
    }
    if (this.classList.contains("editor-page")) {
      return {
        top: 60,
        left: 160,
        right: 920,
        bottom: 820,
        width: 760,
        height: 760,
        x: 160,
        y: 60,
        toJSON: () => ({}),
      } as DOMRect;
    }
    return {
      top: 100,
      left: 100,
      right: 140,
      bottom: 124,
      width: 40,
      height: 24,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect;
  };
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
  savedGlobals.set("CSS", Object.getOwnPropertyDescriptor(globalThis, "CSS"));
  Object.defineProperty(globalThis, "CSS", {
    configurable: true,
    writable: true,
    value: (win as unknown as { CSS?: { escape?: (s: string) => string } }).CSS
      ?.escape
      ? (win as unknown as { CSS: unknown }).CSS
      : { escape: (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "\\$&") },
  });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });
  ({ KdocEditor } = await import("../../dist/react/KdocEditor.js"));
});

const flushTimers = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 40));

after(async () => {
  await flushTimers();
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  win.close();
});

function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  let root: Root;
  act(() => {
    root = createRoot(container);
    root.render(element);
  });
  return {
    container,
    rerender(next: React.ReactElement) {
      act(() => {
        root.render(next);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("KdocEditor interactive list & heading numbering (block + classic + preview)", () => {
  test("orderedList markers render 3-layer cycle and popover splits, customizes start, continues previous list, and restores Esc focus", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "orderedList",
          attrs: { id: "ol-root", start: 1 },
          content: [
            {
              type: "listItem",
              attrs: { id: "li-1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p-1" },
                  content: [{ type: "text", text: "Item 1" }],
                },
                {
                  type: "orderedList",
                  attrs: { id: "ol-l2", start: 1 },
                  content: [
                    {
                      type: "listItem",
                      attrs: { id: "li-2a" },
                      content: [
                        {
                          type: "paragraph",
                          attrs: { id: "p-2a" },
                          content: [{ type: "text", text: "Sub A" }],
                        },
                        {
                          type: "orderedList",
                          attrs: { id: "ol-l3", start: 1 },
                          content: [
                            {
                              type: "listItem",
                              attrs: { id: "li-3i" },
                              content: [
                                {
                                  type: "paragraph",
                                  attrs: { id: "p-3i" },
                                  content: [{ type: "text", text: "Sub I" }],
                                },
                                {
                                  type: "orderedList",
                                  attrs: { id: "ol-l4", start: 1 },
                                  content: [
                                    {
                                      type: "listItem",
                                      attrs: { id: "li-4" },
                                      content: [
                                        {
                                          type: "paragraph",
                                          attrs: { id: "p-4" },
                                          content: [
                                            { type: "text", text: "Sub 1" },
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
                    },
                  ],
                },
              ],
            },
            {
              type: "listItem",
              attrs: { id: "li-2" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p-2" },
                  content: [{ type: "text", text: "Item 2" }],
                },
              ],
            },
            {
              type: "listItem",
              attrs: { id: "li-3" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p-3" },
                  content: [{ type: "text", text: "Item 3" }],
                },
              ],
            },
            {
              type: "listItem",
              attrs: { id: "li-4-top" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p-4-top" },
                  content: [{ type: "text", text: "Item 4" }],
                },
              ],
            },
          ],
        },
      ],
    };

    const ref =
      React.createRef<
        import("../../src/react/KdocEditor.tsx").KdocEditorHandle
      >();
    const mounted = mount(
      React.createElement(KdocEditor, {
        ref,
        value: doc,
        valueFormat: "tiptap",
        variant: "block",
      }),
    );

    try {
      await flushTimers();
      const readMarkers = () =>
        Array.from(
          mounted.container.querySelectorAll<HTMLButtonElement>(
            ".kdoc-ol-marker-btn",
          ),
        ).map((btn) => btn.textContent);

      assert.deepEqual(readMarkers(), [
        "1.",
        "a.",
        "i.",
        "1.",
        "2.",
        "3.",
        "4.",
      ]);
      // Markers are non-content and never pollute pure KDoc text
      const kdocText =
        ref.current?.getKdoc().content[0]?.content?.[0]?.content?.[0]
          ?.content?.[0]?.text;
      assert.equal(kdocText, "Item 1");

      // Click marker "3." (index 5) -> open popover -> Esc restores focus
      const marker3 = mounted.container.querySelectorAll<HTMLButtonElement>(
        ".kdoc-ol-marker-btn",
      )[5];
      assert.equal(marker3.getAttribute("contenteditable"), "false");
      act(() => {
        marker3.click();
      });
      const popover = document.querySelector<HTMLElement>(
        ".kdoc-numbering-popover",
      );
      assert.ok(popover, "popover must open");
      assert.equal(
        popover.querySelector('[data-numbering-action="continue"]'),
        null,
      );

      // Test Esc dismisses and restores focus to trigger
      act(() => {
        popover.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      assert.equal(document.querySelector(".kdoc-numbering-popover"), null);
      assert.equal(document.activeElement, marker3);

      // Re-open marker "3." and click "开始新列表"
      act(() => {
        marker3.click();
      });
      const restartBtn = document.querySelector<HTMLButtonElement>(
        '[data-numbering-action="restart"]',
      );
      assert.ok(restartBtn);
      act(() => {
        restartBtn.click();
      });
      assert.deepEqual(readMarkers(), [
        "1.",
        "a.",
        "i.",
        "1.",
        "2.",
        "1.",
        "2.",
      ]);

      // Click the new "1." (index 5) -> "继续上一列表" is now available, and custom number works
      const splitFirstMarker =
        mounted.container.querySelectorAll<HTMLButtonElement>(
          ".kdoc-ol-marker-btn",
        )[5];
      act(() => {
        splitFirstMarker.click();
      });
      const input = document.querySelector<HTMLInputElement>(
        "[data-numbering-input]",
      );
      const submit = document.querySelector<HTMLButtonElement>(
        "[data-numbering-submit]",
      );
      assert.ok(input && submit);
      act(() => {
        input.value = "8";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        submit.click();
      });
      assert.deepEqual(readMarkers(), [
        "1.",
        "a.",
        "i.",
        "1.",
        "2.",
        "8.",
        "9.",
      ]);

      // Re-open index 5 ("8.") and click "继续上一列表"
      const splitMarkerAgain =
        mounted.container.querySelectorAll<HTMLButtonElement>(
          ".kdoc-ol-marker-btn",
        )[5];
      act(() => {
        splitMarkerAgain.click();
      });
      const continueBtn = document.querySelector<HTMLButtonElement>(
        '[data-numbering-action="continue"]',
      );
      assert.ok(continueBtn);
      act(() => {
        continueBtn.click();
      });
      assert.deepEqual(readMarkers(), [
        "1.",
        "a.",
        "i.",
        "1.",
        "2.",
        "3.",
        "4.",
      ]);
    } finally {
      mounted.unmount();
    }
  });

  test("heading numbering buttons & TOC sync across classic edit and preview modes", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { id: "h-1", level: 1, numbering: true },
          content: [{ type: "text", text: "Chapter One" }],
        },
        {
          type: "heading",
          attrs: { id: "h-2", level: 2, numbering: true },
          content: [{ type: "text", text: "Section A" }],
        },
        {
          type: "heading",
          attrs: { id: "h-3", level: 3, numbering: true },
          content: [{ type: "text", text: "Detail" }],
        },
      ],
    };

    const ref =
      React.createRef<
        import("../../src/react/KdocEditor.tsx").KdocEditorHandle
      >();
    const mounted = mount(
      React.createElement(KdocEditor, {
        ref,
        value: doc,
        valueFormat: "tiptap",
        variant: "classic",
        chrome: { toc: true },
      }),
    );

    try {
      await flushTimers();
      const readHeadingButtons = () =>
        Array.from(
          mounted.container.querySelectorAll<HTMLButtonElement>(
            ".kdoc-heading-number-btn",
          ),
        ).map((b) => b.textContent);

      assert.deepEqual(readHeadingButtons(), ["1", "1.1", "1.1.1"]);

      // Open DocumentToc and check synced numbers
      const tocToggle = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="editor-toc-toggle"]',
      );
      assert.ok(tocToggle);
      act(() => {
        tocToggle.click();
      });
      const readTocNumbers = () =>
        Array.from(
          mounted.container.querySelectorAll<HTMLElement>(".editor-toc-number"),
        ).map((el) => el.textContent);
      assert.deepEqual(readTocNumbers(), ["1", "1.1", "1.1.1"]);

      // Click second heading number ("1.1") -> set custom number 5 -> updates heading & TOC to 1.5 and 1.5.1
      const h2Btn = mounted.container.querySelectorAll<HTMLButtonElement>(
        ".kdoc-heading-number-btn",
      )[1];
      act(() => {
        h2Btn.click();
      });
      const input = document.querySelector<HTMLInputElement>(
        "[data-numbering-input]",
      );
      const submit = document.querySelector<HTMLButtonElement>(
        "[data-numbering-submit]",
      );
      assert.ok(input && submit);
      act(() => {
        input.value = "5";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      assert.equal(
        document.querySelector("[data-numbering-preview]")?.textContent,
        "1.5",
      );
      act(() => {
        submit.click();
      });
      assert.deepEqual(readHeadingButtons(), ["1", "1.5", "1.5.1"]);
      assert.deepEqual(readTocNumbers(), ["1", "1.5", "1.5.1"]);

      // Open h2Btn again -> "恢复自动续编" appears -> click -> returns to 1.1
      const h2BtnAfter = mounted.container.querySelectorAll<HTMLButtonElement>(
        ".kdoc-heading-number-btn",
      )[1];
      act(() => {
        h2BtnAfter.click();
      });
      const autoBtn = document.querySelector<HTMLButtonElement>(
        '[data-numbering-action="auto"]',
      );
      assert.ok(autoBtn);
      act(() => {
        autoBtn.click();
      });
      assert.deepEqual(readHeadingButtons(), ["1", "1.1", "1.1.1"]);

      // Switch to preview mode: heading numbers stay visible (disabled), popover cannot open
      mounted.rerender(
        React.createElement(KdocEditor, {
          ref,
          value: doc,
          valueFormat: "tiptap",
          variant: "classic",
          mode: "preview",
          chrome: { toc: true },
        }),
      );
      await flushTimers();
      assert.deepEqual(readHeadingButtons(), ["1", "1.1", "1.1.1"]);
      const previewBtn = mounted.container.querySelector<HTMLButtonElement>(
        ".kdoc-heading-number-btn",
      );
      assert.ok(previewBtn);
      act(() => {
        previewBtn.click();
      });
      assert.equal(document.querySelector(".kdoc-numbering-popover"), null);
    } finally {
      mounted.unmount();
    }
  });
});
