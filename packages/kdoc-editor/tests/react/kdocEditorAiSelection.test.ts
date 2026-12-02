import { after, before, test } from "node:test";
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
let KdocEditor: typeof import("../../dist/react/KdocEditor.js").KdocEditor;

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
  const rect = {
    x: 120,
    y: 120,
    top: 120,
    left: 120,
    bottom: 144,
    right: 240,
    width: 120,
    height: 24,
    toJSON() {
      return this;
    },
  } as DOMRect;
  win.HTMLElement.prototype.getBoundingClientRect = () => rect;
  win.Range.prototype.getBoundingClientRect = () => rect;
  win.Range.prototype.getClientRects = () =>
    Object.assign([rect], {
      item: (i: number) => (i === 0 ? rect : null),
    }) as unknown as DOMRectList;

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
    "HTMLDivElement",
    "HTMLSpanElement",
    "SVGElement",
    "Element",
    "Node",
    "NodeFilter",
    "Text",
    "Range",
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
  new Promise<void>((resolve) => setTimeout(resolve, 50));

after(async () => {
  await flushPendingTimers();
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  win.close();
});

const sampleDoc: JSONContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      attrs: { id: "b_para0001" },
      content: [{ type: "text", text: "第一段可供 AI 改写的正文内容" }],
    },
    {
      type: "paragraph",
      attrs: { id: "b_para0002" },
      content: [{ type: "text", text: "第二段保持不动" }],
    },
  ],
};

function selectTextRangeInElement(
  el: Node,
  startOffset: number,
  endOffset: number,
) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const textNode = walker.nextNode();
  assert.ok(textNode, "expected text node for selection");
  const range = document.createRange();
  range.setStart(textNode, startOffset);
  range.setEnd(textNode, endOffset);
  const domSel = win.getSelection();
  assert.ok(domSel);
  domSel.removeAllRanges();
  domSel.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
}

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

test("P9-T006 follow-up: closing the AI panel collapses the captured range so Enter keeps the paragraph", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  const editorRef = React.createRef<KdocEditorHandle>();
  const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();

  try {
    await act(async () => {
      root.render(
        React.createElement(KdocEditor, {
          ref: editorRef,
          value: sampleDoc,
          editable: true,
          mode: "edit",
          aiAssistant: {
            enabled: true,
            stream: async () => {},
          },
          imageDisplay,
          attachmentDisplay,
          previewHost,
        }),
      );
    });
    await flushPendingTimers();

    const tiptap = container.querySelector<HTMLElement>(".tiptap");
    assert.ok(tiptap);
    const paragraph = tiptap.querySelector('[data-block-id="b_para0001"]');
    assert.ok(paragraph);
    await act(async () => {
      tiptap.focus();
      selectTextRangeInElement(
        paragraph,
        0,
        "第一段可供 AI 改写的正文内容".length,
      );
    });
    await flushPendingTimers();

    const aiButton = container.querySelector<HTMLElement>(
      '[data-testid="bubble-ai-btn"]',
    );
    assert.ok(aiButton, "AI bubble action must appear for a text selection");
    await act(async () => {
      aiButton.dispatchEvent(
        new MouseEvent("click", { bubbles: true, clientX: 40, clientY: 20 }),
      );
    });
    await flushPendingTimers();

    const panel = container.querySelector<HTMLElement>(
      '[data-testid="kdoc-ai-panel"]',
    );
    assert.ok(panel, "AI panel must open");
    const cancel = container.querySelector<HTMLElement>(
      '[data-testid="kdoc-ai-cancel"]',
    );
    assert.ok(cancel);
    await act(async () => {
      cancel.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flushPendingTimers();
    assert.equal(
      container.querySelector('[data-testid="kdoc-ai-panel"]'),
      null,
      "AI panel must close",
    );

    await act(async () => {
      tiptap.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    await flushPendingTimers();

    const after = editorRef.current?.getJSON();
    assert.ok(after);
    const texts = (after.content ?? []).map((node) =>
      (node.content ?? [])
        .map((child) => (child.type === "text" ? (child.text ?? "") : ""))
        .join(""),
    );
    assert.ok(
      texts.includes("第一段可供 AI 改写的正文内容"),
      "Enter after closing AI must not replace/delete the selected paragraph",
    );
    assert.ok(texts.includes("第二段保持不动"));
  } finally {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  }
});
