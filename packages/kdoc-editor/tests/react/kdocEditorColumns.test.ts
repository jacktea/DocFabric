import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { JSONContent } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import { TextSelection } from "@tiptap/pm/state";
import { renderKdocHtml } from "@docfabric/kdoc-renderer";
import {
  FAQ_ANSWER_RESTRICTION,
  createColumnsContent,
  createTableContent,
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

function viewOfColumns(container: Element): EditorView {
  const wrap = container.querySelector(".kdoc-columns-wrap");
  assert.ok(wrap, "expected .kdoc-columns-wrap in DOM");
  const desc = (
    wrap as unknown as {
      pmViewDesc?: { spec?: { view?: EditorView } };
    }
  ).pmViewDesc;
  const view = desc?.spec?.view;
  assert.ok(view, "expected ColumnsNodeView to expose EditorView");
  return view;
}

describe("P2-T147: KdocEditor React block + classic shells & ColumnPopToolbar", () => {
  test("block mode mounts ColumnPopToolbar, supports adding columns, presets 1:2 / 2:1 / equal, and 2-column unwrap on delete", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const editorRef = React.createRef<KdocEditorHandle>();
    const refs = makeDisplayRefs();

    const doc: JSONContent = {
      type: "doc",
      content: [createColumnsContent(2)],
    };

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref: editorRef,
            value: doc,
            valueFormat: "tiptap",
            variant: "default",
            imageDisplay: refs.imageDisplay,
            attachmentDisplay: refs.attachmentDisplay,
            previewHost: refs.previewHost,
          }),
        );
      });
      await flushPendingTimers();

      const view = viewOfColumns(container);

      // 聚焦到第一栏内部 -> ColumnPopToolbar 浮现
      await act(async () => {
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.near(view.state.doc.resolve(3), 1),
          ),
        );
      });
      await flushPendingTimers();

      const pop = container.querySelector<HTMLElement>(
        '[data-testid="column-pop-toolbar"]',
      );
      assert.ok(pop, "ColumnPopToolbar should mount when caret enters column");

      const findBtn = (label: string) =>
        Array.from(pop.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => b.textContent?.trim() === label,
        );

      // 1:2 -> 33 / 67
      await act(async () => {
        findBtn("1:2")?.click();
      });
      await flushPendingTimers();
      assert.equal(
        editorRef.current?.getJSON()?.content?.[0]?.content?.[0]?.attrs?.width,
        33,
      );
      assert.equal(
        editorRef.current?.getJSON()?.content?.[0]?.content?.[1]?.attrs?.width,
        67,
      );

      // 2:1 -> 67 / 33
      await act(async () => {
        findBtn("2:1")?.click();
      });
      await flushPendingTimers();
      assert.equal(
        editorRef.current?.getJSON()?.content?.[0]?.content?.[0]?.attrs?.width,
        67,
      );

      // 等宽 -> 剥离 width
      await act(async () => {
        findBtn("等宽")?.click();
      });
      await flushPendingTimers();
      assert.equal(
        editorRef.current?.getJSON()?.content?.[0]?.content?.[0]?.attrs?.width,
        undefined,
      );

      // 右侧加栏 -> 3 栏，且 1:2 / 2:1 按钮自动禁用
      await act(async () => {
        findBtn("右侧加栏")?.click();
      });
      await flushPendingTimers();
      assert.equal(
        editorRef.current?.getJSON()?.content?.[0]?.content?.length,
        3,
      );
      assert.equal(findBtn("1:2")?.disabled, true);

      // 连续两次删除当前栏 -> 到 2 栏再删 1 栏自动解包提升
      await act(async () => {
        findBtn("删除当前栏")?.click();
      });
      await flushPendingTimers();
      assert.equal(
        editorRef.current?.getJSON()?.content?.[0]?.content?.length,
        2,
      );

      await act(async () => {
        findBtn("删除当前栏")?.click();
      });
      await flushPendingTimers();
      assert.equal(
        editorRef.current?.getJSON()?.content?.[0]?.type,
        "paragraph",
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  test("classic-full exposes columns insert entry, mounts ColumnPopToolbar inside columns, and renders side-by-side tables", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const editorRef = React.createRef<KdocEditorHandle>();
    const refs = makeDisplayRefs();

    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "columns",
          attrs: { id: "b_cols_classic" },
          content: [
            {
              type: "column",
              attrs: { id: "b_cc1" },
              content: [createTableContent(2, 2)],
            },
            {
              type: "column",
              attrs: { id: "b_cc2" },
              content: [createTableContent(2, 2)],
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
            preset: "classic-full",
            imageDisplay: refs.imageDisplay,
            attachmentDisplay: refs.attachmentDisplay,
            previewHost: refs.previewHost,
          }),
        );
      });
      await flushPendingTimers();

      const view = viewOfColumns(container);

      // 光标位于第 1 栏并排表格内部时，ColumnPopToolbar 也正常出现在上下文槽位
      await act(async () => {
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.near(view.state.doc.resolve(8), 1),
          ),
        );
      });
      await flushPendingTimers();

      assert.ok(
        container.querySelector('[data-testid="column-pop-toolbar"]'),
        "ColumnPopToolbar should render inside classic-full contextual slot",
      );

      // 往返保存 + 共享渲染器校验
      const kdoc = editorRef.current!.getKdoc();
      assert.equal(kdoc.content[0]?.type, "columns");
      const html = renderKdocHtml(kdoc.content);
      assert.match(html, /class="kdoc-columns"/);
      assert.equal((html.match(/class="kdoc-table"/g) ?? []).length, 2);

      // FAQ 模式下不得出现 columns
      const faqContainer = document.createElement("div");
      document.body.appendChild(faqContainer);
      const faqRoot: Root = createRoot(faqContainer);
      const faqRef = React.createRef<KdocEditorHandle>();
      await act(async () => {
        faqRoot.render(
          React.createElement(KdocEditor, {
            ref: faqRef,
            value: {
              type: "doc",
              content: [{ type: "paragraph", attrs: { id: "b_fq1" } }],
            },
            valueFormat: "tiptap",
            preset: "classic-full",
            restriction: FAQ_ANSWER_RESTRICTION,
            imageDisplay: refs.imageDisplay,
            attachmentDisplay: refs.attachmentDisplay,
            previewHost: refs.previewHost,
          }),
        );
      });
      await flushPendingTimers();
      assert.equal(faqContainer.textContent?.includes("分栏布局"), false);
      await act(async () => {
        faqRoot.unmount();
      });
      faqContainer.remove();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
