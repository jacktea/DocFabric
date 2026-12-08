import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { JSONContent } from "@tiptap/core";
import {
  createAttachmentDisplayRef,
  type AnnotationAnchor,
  type AnnotationClickHit,
  type AnnotationCreateRequest,
  type AnnotationThreadInput,
  type AttachmentDisplayRef,
  type ImageDisplayRef,
  type KdocPreviewHostRef,
  type ResolvedAnnotationAnchor,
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
  // happy-dom 默认不计算布局矩形，给 Range/HTMLElement 补最小非零矩形以驱动 ProseMirror 选区与气泡定位。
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
  new Promise<void>((resolve) => setTimeout(resolve, 40));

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
      content: [{ type: "text", text: "第一段可供划词批注的正文内容" }],
    },
    {
      type: "codeBlock",
      attrs: { id: "b_code0001", language: "typescript" },
      content: [{ type: "text", text: "export const ok = true;" }],
    },
    {
      type: "image",
      attrs: { id: "b_img0001", assetId: "as_img1", altText: "系统架构" },
    },
    {
      type: "attachment",
      attrs: { id: "b_att0001", assetId: "as_att1" },
    },
    {
      type: "table",
      attrs: { id: "b_tbl0001" },
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "b_cell0001" },
                  content: [{ type: "text", text: "表格单元格" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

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
  const attachmentDisplay: AttachmentDisplayRef = createAttachmentDisplayRef({
    async getAsset(assetId) {
      return {
        value: {
          assetId,
          name: "spec.pdf",
          currentVersion: 1,
        },
        etag: '"etag-1"',
      };
    },
    async getAssetVersion() {
      return {
        version: 1,
        mediaType: "application/pdf",
        byteSize: 1024,
      };
    },
    async readAssetContent() {
      return new Uint8Array();
    },
  });
  const previewHost: KdocPreviewHostRef = { current: null };
  return { imageDisplay, attachmentDisplay, previewHost };
}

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

describe("KdocEditor annotations integration", () => {
  test("renders annotation highlights, supports editable=false lightweight comment bubble, codeBlock bar, and zero undo/dirty pollution", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const editorRef = React.createRef<KdocEditorHandle>();
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();

    const changeEvents: JSONContent[] = [];
    const createRequests: AnnotationCreateRequest[] = [];
    const clickHits: AnnotationClickHit[][] = [];
    const resolvedCallbacks: Array<readonly ResolvedAnnotationAnchor[]> = [];

    const threads: AnnotationThreadInput[] = [
      {
        threadId: "at_open_para",
        status: "open",
        anchor: {
          kind: "text_range",
          startBlockId: "b_para0001",
          endBlockId: "b_para0001",
          exactText: "划词批注",
          prefix: "第一段可供",
          suffix: "的正文内容",
          startOffset: 5,
          endOffset: 9,
        },
      },
      {
        threadId: "at_open_img",
        status: "open",
        anchor: {
          kind: "block",
          blockId: "b_img0001",
          blockType: "image",
          excerpt: "系统架构",
        },
      },
    ];

    try {
      // 1. 以只读/Viewer 模式（editable=false）挂载
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref: editorRef,
            value: sampleDoc,
            editable: false,
            mode: "edit",
            annotations: threads,
            activeAnnotationThreadId: "at_open_para",
            onChange: (next) => changeEvents.push(next),
            onRequestCreateAnnotation: (req) => createRequests.push(req),
            onSelectAnnotationThreads: (hits) => clickHits.push(hits),
            onAnnotationAnchorsResolved: (resolved) =>
              resolvedCallbacks.push(resolved),
            imageDisplay,
            attachmentDisplay,
            previewHost,
          }),
        );
      });
      await flushPendingTimers();

      const editorRoot =
        container.querySelector<HTMLElement>("[data-kdoc-editor]");
      assert.ok(editorRoot);
      assert.equal(editorRoot.getAttribute("data-can-annotate"), "true");

      // 高亮已渲染，且未触发 onChange 脏标志、撤销栈深度保持 0
      const activeSpan = container.querySelector<HTMLElement>(
        '.kdoc-annotation-range.kdoc-annotation-active[data-annotation-thread-ids="at_open_para"]',
      );
      assert.ok(activeSpan, "active annotation range span should render");
      assert.equal(activeSpan.textContent, "划词批注");
      assert.equal(changeEvents.length, 0);
      assert.equal(editorRef.current?.canUndo(), false);
      assert.ok(resolvedCallbacks.length >= 1);
      assert.deepEqual(
        resolvedCallbacks.at(-1)?.map((r) => [r.threadId, r.resolvedState]),
        [
          ["at_open_para", "anchored"],
          ["at_open_img", "anchored"],
        ],
      );

      // 点击高亮区域回调命中线程
      await act(async () => {
        activeSpan.dispatchEvent(
          new MouseEvent("click", { bubbles: true, clientX: 40, clientY: 20 }),
        );
      });
      assert.equal(clickHits.length, 1);
      assert.equal(clickHits[0][0]?.threadId, "at_open_para");

      // 代码块「添加批注」按钮在只读态同样可触发整块批注
      const codeAnnotateBtn = container.querySelector<HTMLButtonElement>(
        "[data-annotate-code]",
      );
      assert.ok(codeAnnotateBtn);
      await act(async () => {
        codeAnnotateBtn.click();
      });
      assert.equal(createRequests.length, 1);
      assert.equal(createRequests[0].source, "code_block_bar");
      assert.deepEqual(createRequests[0].anchor, {
        kind: "block",
        blockId: "b_code0001",
        blockType: "codeBlock",
        excerpt: "export const ok = true;",
      });

      // 只读态下划词选中第一段「第一段」→ 仅弹出轻量「批注」气泡（无加粗等编辑按钮，且非 is-idle 隐藏态）
      const firstPara = container.querySelector<HTMLElement>(
        '.tiptap p[data-block-id="b_para0001"]',
      );
      assert.ok(firstPara);
      await act(async () => {
        selectTextRangeInElement(firstPara, 0, 3);
      });
      await flushPendingTimers();

      const roBubble = container.querySelector<HTMLElement>(".editor-bubble");
      assert.ok(roBubble, "read-only selection bubble should mount");
      assert.equal(roBubble.getAttribute("data-bubble-context"), "annotation");
      assert.equal(roBubble.classList.contains("is-idle"), false);
      assert.ok(roBubble.querySelector('[aria-label="加粗"]') === null);

      const roAnnotateBtn = roBubble.querySelector<HTMLButtonElement>(
        '[data-testid="bubble-annotation-btn"]',
      );
      assert.ok(roAnnotateBtn);
      await act(async () => {
        roAnnotateBtn.click();
      });
      assert.equal(createRequests.length, 2);
      assert.equal(createRequests[1].source, "selection_bubble");
      assert.equal(createRequests[1].anchor.kind, "text_range");
      if (createRequests[1].anchor.kind === "text_range") {
        assert.equal(createRequests[1].anchor.startBlockId, "b_para0001");
        assert.equal(createRequests[1].anchor.exactText, "第一段");
      }

      // 2. 切换至可编辑态（editable=true），验证文本格式气泡保留「批注」入口且零脏状态
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref: editorRef,
            value: sampleDoc,
            editable: true,
            mode: "edit",
            annotations: threads,
            activeAnnotationThreadId: "at_open_img",
            onChange: (next) => changeEvents.push(next),
            onRequestCreateAnnotation: (req) => createRequests.push(req),
            onSelectAnnotationThreads: (hits) => clickHits.push(hits),
            onAnnotationAnchorsResolved: (resolved) =>
              resolvedCallbacks.push(resolved),
            imageDisplay,
            attachmentDisplay,
            previewHost,
          }),
        );
      });
      await flushPendingTimers();

      await act(async () => {
        const tiptap = container.querySelector<HTMLElement>(".tiptap");
        tiptap?.focus();
        selectTextRangeInElement(firstPara, 0, 3);
      });
      await flushPendingTimers();

      const editBubble = container.querySelector<HTMLElement>(".editor-bubble");
      assert.ok(editBubble);
      assert.equal(editBubble.getAttribute("data-bubble-context"), "text");
      assert.ok(editBubble.querySelector('[aria-label="加粗"]'));
      assert.ok(
        editBubble.querySelector('[data-testid="bubble-annotation-btn"]'),
      );

      // 打开块菜单（block handle），确认存在「添加批注」菜单项且可触发整块批注
      const handleBtn =
        container.querySelector<HTMLButtonElement>(".block-handle-btn");
      assert.ok(handleBtn);
      await act(async () => {
        handleBtn.click();
      });
      const menuAnnotateBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="block-menu-annotate"]',
      );
      assert.ok(menuAnnotateBtn);
      await act(async () => {
        menuAnnotateBtn.click();
      });
      assert.equal(createRequests.length, 3);
      assert.equal(createRequests[2].source, "block_menu");
      assert.equal(createRequests[2].anchor.kind, "block");

      // 全程只做高亮切换、点击与发起批注回调，未修改 KDoc 内容
      assert.equal(changeEvents.length, 0);
      assert.equal(editorRef.current?.canUndo(), false);

      // 3. 验证表格内划词使用普通文本格式气泡（不再弹出单元格级表格工具条），
      // 以及图片/附件工具条「添加批注」入口
      const cellPara = container.querySelector<HTMLElement>(
        '.tiptap td p[data-block-id="b_cell0001"]',
      );
      assert.ok(cellPara);
      await act(async () => {
        const tiptap = container.querySelector<HTMLElement>(".tiptap");
        tiptap?.focus();
        selectTextRangeInElement(cellPara, 0, 3);
      });
      await flushPendingTimers();

      const tableTextBubble = container.querySelector<HTMLElement>(
        '.editor-bubble[data-bubble-context="text"]',
      );
      assert.ok(
        tableTextBubble,
        "table text selection should use the standard text bubble",
      );
      assert.ok(
        tableTextBubble.querySelector('[aria-label="加粗"]'),
        "text bubble keeps inline mark controls inside a table",
      );
      assert.equal(
        tableTextBubble.querySelector('[aria-label="合并或拆分单元格"]'),
        null,
        "table cell toolbar must not render for a text selection",
      );
      const tableSelAnnotateBtn =
        tableTextBubble.querySelector<HTMLButtonElement>(
          '[data-testid="bubble-annotation-btn"]',
        );
      assert.ok(tableSelAnnotateBtn);

      await act(async () => {
        tableSelAnnotateBtn.click();
      });
      assert.equal(createRequests.length, 4);
      assert.equal(createRequests[3].source, "selection_bubble");
      assert.equal(createRequests[3].anchor.kind, "text_range");

      // 切换回 image 块并点击图片节点触发 image 气泡「添加批注」
      const imgEl = container.querySelector<HTMLElement>(
        '.tiptap [data-block-id="b_img0001"]',
      );
      assert.ok(imgEl);
      await act(async () => {
        const range = document.createRange();
        range.selectNode(imgEl);
        const sel = win.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        imgEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        imgEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      });
      await flushPendingTimers();

      // 确认所有操作后仍未污染文档内容或撤销栈
      assert.equal(changeEvents.length, 0);
      assert.equal(editorRef.current?.canUndo(), false);
    } finally {
      await act(async () => {
        root.unmount();
      });
      await flushPendingTimers();
      container.remove();
    }
  });

  test("keeps the selected range highlighted while an annotation draft is open", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const editorRef = React.createRef<KdocEditorHandle>();
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();
    const changeEvents: JSONContent[] = [];

    const textAnchor: AnnotationAnchor = {
      kind: "text_range",
      startBlockId: "b_para0001",
      endBlockId: "b_para0001",
      exactText: "划词批注",
      prefix: "第一段可供",
      suffix: "的正文内容",
      startOffset: 5,
      endOffset: 9,
    };
    const blockAnchor: AnnotationAnchor = {
      kind: "block",
      blockId: "b_img0001",
      blockType: "image",
      excerpt: "系统架构",
    };

    const renderWithDraft = async (draft: AnnotationAnchor | null) => {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref: editorRef,
            value: sampleDoc,
            editable: true,
            mode: "edit",
            annotations: [],
            draftAnnotationAnchor: draft,
            onChange: (next) => changeEvents.push(next),
            imageDisplay,
            attachmentDisplay,
            previewHost,
          }),
        );
      });
      await flushPendingTimers();
    };

    try {
      // 划词批注起草态：正文保留临时高亮，且不暴露为正式线程命中。
      await renderWithDraft(textAnchor);
      const draftSpan = container.querySelector<HTMLElement>(
        '[data-annotation-draft="true"]',
      );
      assert.ok(draftSpan, "draft range highlight should render");
      assert.equal(draftSpan.textContent, "划词批注");
      assert.match(draftSpan.className, /kdoc-annotation-draft/);
      assert.equal(draftSpan.getAttribute("data-annotation-thread-ids"), null);

      // 起草态未发布时可通过 scrollToDraftAnnotation 定位到正文并触发脉冲高亮
      let scrolled = false;
      const origScroll = win.HTMLElement.prototype.scrollIntoView;
      win.HTMLElement.prototype.scrollIntoView = () => {
        scrolled = true;
      };
      try {
        await act(async () => {
          const ok = editorRef.current?.scrollToDraftAnnotation();
          assert.equal(ok, true);
        });
        assert.equal(scrolled, true);
        const pulsedDraft = container.querySelector<HTMLElement>(
          '[data-annotation-draft="true"]',
        );
        assert.ok(pulsedDraft);
        assert.match(pulsedDraft.className, /kdoc-annotation-pulse/);
      } finally {
        win.HTMLElement.prototype.scrollIntoView = origScroll;
      }

      // 整块批注起草态同样保持可见。
      await renderWithDraft(blockAnchor);
      const draftBlock = container.querySelector<HTMLElement>(
        '[data-annotation-draft="true"]',
      );
      assert.ok(draftBlock, "draft block highlight should render");
      assert.match(draftBlock.className, /kdoc-annotation-block/);

      // 取消或提交后清空锚点，临时高亮消失。
      await renderWithDraft(null);
      assert.ok(
        container.querySelector('[data-annotation-draft="true"]') === null,
      );

      // 起草态刷新走 addToHistory:false，不产生脏标记或撤销步骤。
      assert.equal(changeEvents.length, 0);
      assert.equal(editorRef.current?.canUndo(), false);
    } finally {
      await act(async () => {
        root.unmount();
      });
      await flushPendingTimers();
      container.remove();
    }
  });

  test("triggers onAnnotationsTextDeleted only when all annotated text is deleted in editor", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const editorRef = React.createRef<KdocEditorHandle>();
    const { imageDisplay, attachmentDisplay, previewHost } = makeDisplayRefs();

    const deletedBatches: Array<readonly string[]> = [];
    let draftDeletedCount = 0;
    const threads: AnnotationThreadInput[] = [
      {
        threadId: "at_del_1",
        status: "open",
        anchor: {
          kind: "text_range",
          startBlockId: "b_para0001",
          endBlockId: "b_para0001",
          exactText: "划词批注",
          prefix: "第一段可供",
          suffix: "的正文内容",
          startOffset: 5,
          endOffset: 9,
        },
      },
    ];
    const draftAnchor: AnnotationAnchor = {
      kind: "text_range",
      startBlockId: "b_para0001",
      endBlockId: "b_para0001",
      exactText: "第一段",
      prefix: "",
      suffix: "可供划词批注的正文内容",
      startOffset: 0,
      endOffset: 3,
    };

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref: editorRef,
            value: sampleDoc,
            editable: true,
            mode: "edit",
            annotations: threads,
            draftAnnotationAnchor: draftAnchor,
            onAnnotationsTextDeleted: (ids) => deletedBatches.push(ids),
            onDraftAnnotationTextDeleted: () => {
              draftDeletedCount += 1;
            },
            imageDisplay,
            attachmentDisplay,
            previewHost,
          }),
        );
      });
      await flushPendingTimers();

      const tableHost = container.querySelector<
        HTMLElement & {
          pmViewDesc?: {
            spec?: {
              view?: {
                state: {
                  tr: {
                    insertText: (
                      text: string,
                      from: number,
                      to?: number,
                    ) => unknown;
                    delete: (from: number, to: number) => unknown;
                  };
                };
                dispatch: (tr: unknown) => void;
              };
            };
          };
        }
      >(".kdoc-table-scroll");
      const view = tableHost?.pmViewDesc?.spec?.view;
      assert.ok(view, "ProseMirror EditorView should be attached");

      // 修改划词内部文字（部分替换）：高亮保留且绝不触发删除
      await act(async () => {
        view.dispatch(view.state.tr.insertText("新文字", 6, 10));
      });
      await flushPendingTimers();
      assert.equal(deletedBatches.length, 0);
      assert.equal(draftDeletedCount, 0);
      const editedSpan = container.querySelector<HTMLElement>(
        '[data-annotation-thread-ids="at_del_1"]',
      );
      assert.ok(editedSpan, "highlight must remain after text modification");
      assert.equal(editedSpan.textContent, "新文字");

      // 把划词文字全部删除（6..9）：立即触发 onAnnotationsTextDeleted
      await act(async () => {
        view.dispatch(view.state.tr.delete(6, 9));
      });
      await flushPendingTimers();
      assert.deepEqual(deletedBatches, [["at_del_1"]]);
      assert.equal(draftDeletedCount, 0);

      // 删除起草中批注的文字（1..4）：触发 onDraftAnnotationTextDeleted
      await act(async () => {
        view.dispatch(view.state.tr.delete(1, 4));
      });
      await flushPendingTimers();
      assert.equal(draftDeletedCount, 1);
    } finally {
      await act(async () => {
        root.unmount();
      });
      await flushPendingTimers();
      container.remove();
    }
  });
});
