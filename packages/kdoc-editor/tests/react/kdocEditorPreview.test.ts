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
});

/**
 * 让 @tiptap/react 的 `scheduleDestroy()`（1ms `setTimeout`）在 happy-dom 全局
 * 仍存在时落地：否则卸载后的销毁定时器会跑在 `after()` 复原全局之后，触发
 * `ReferenceError: document is not defined` 的异步活动（P2-T108 验收读到的
 * 既有 flake，非产品缺陷）。
 */
const flushPendingTimers = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 25));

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
      attrs: { id: "b_preview00001" },
      content: [{ type: "text", text: "草稿正文内容" }],
    },
  ],
};

describe("KdocEditor read-only preview mode", () => {
  test("toggling mode between edit and preview flips contenteditable and data-editor-mode without losing content", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);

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

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            value: sampleDoc,
            editable: true,
            mode: "edit",
            imageDisplay,
            attachmentDisplay,
            previewHost,
          }),
        );
      });

      const editorRoot =
        container.querySelector<HTMLElement>("[data-kdoc-editor]");
      assert.ok(editorRoot);
      assert.equal(editorRoot.getAttribute("data-editor-mode"), "edit");

      const tiptapEl = container.querySelector<HTMLElement>(".tiptap");
      assert.ok(tiptapEl);
      assert.equal(tiptapEl.getAttribute("contenteditable"), "true");

      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            value: sampleDoc,
            editable: true,
            mode: "preview",
            imageDisplay,
            attachmentDisplay,
            previewHost,
          }),
        );
      });

      assert.equal(editorRoot.getAttribute("data-editor-mode"), "preview");
      assert.equal(tiptapEl.getAttribute("contenteditable"), "false");
      assert.equal(tiptapEl.textContent?.includes("草稿正文内容"), true);

      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            value: sampleDoc,
            editable: true,
            mode: "edit",
            imageDisplay,
            attachmentDisplay,
            previewHost,
          }),
        );
      });

      assert.equal(editorRoot.getAttribute("data-editor-mode"), "edit");
      assert.equal(tiptapEl.getAttribute("contenteditable"), "true");
    } finally {
      await act(async () => {
        root.unmount();
      });
      await flushPendingTimers();
      container.remove();
    }
  });

  test("preview mode renders resolved apiRef nodes as endpoint cards via previewHost.apiRefs", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);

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
    const previewHost: KdocPreviewHostRef = {
      current: {
        locale: "zh-CN",
        assetService: null as never,
        documentTitles: { getDocumentTitle: async () => null },
        snippets: {
          getSnippetRevision: async () => null,
          getSnippetName: async () => null,
        },
        apiRefs: {
          resolve(apiDefinitionId, operationId) {
            if (
              apiDefinitionId === "api-airplm-contract" &&
              operationId === "listPets"
            ) {
              return {
                apiDefinitionId,
                operationId,
                method: "get",
                path: "/pets",
                summary: "列出宠物",
              };
            }
            return null;
          },
        },
      },
    };

    const docWithApiRef: JSONContent = {
      type: "doc",
      content: [
        {
          type: "apiRef",
          attrs: {
            id: "b_api00001",
            apiDefinitionId: "api-airplm-contract",
            operationId: "listPets",
          },
        },
      ],
    };

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            value: docWithApiRef,
            editable: false,
            mode: "preview",
            imageDisplay,
            attachmentDisplay,
            previewHost,
          }),
        );
      });
      await flushPendingTimers();

      const card = container.querySelector<HTMLElement>(
        '[data-node="apiRef"].kdoc-ref-card',
      );
      assert.ok(card, "expected resolved apiRef to render .kdoc-ref-card");
      assert.equal(
        card.querySelector(".kdoc-ref-badge")?.textContent?.trim(),
        "GET",
      );
      assert.match(
        card.querySelector(".kdoc-ref-title")?.textContent ?? "",
        /\/pets.*listPets.*列出宠物/,
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
      await flushPendingTimers();
      container.remove();
    }
  });
});
