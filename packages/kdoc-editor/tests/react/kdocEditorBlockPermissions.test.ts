import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { JSONContent } from "@tiptap/core";
import {
  createImageDisplayRef,
  type BlockChromeContext,
  type BlockCreatedEvent,
  type BlockPermissionDeniedEvent,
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
    const val =
      key === "window" ? win : (win as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value:
        typeof val === "function" && !/^[A-Z]/.test(key) ? val.bind(win) : val,
    });
  }
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });
  ({ KdocEditor } = await import("../../dist/react/KdocEditor.js"));
});

const flushTimers = () => new Promise<void>((r) => setTimeout(r, 40));

after(async () => {
  await flushTimers();
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  win.close();
});

const SECTION_DOC: JSONContent = {
  type: "doc",
  content: [
    {
      type: "section",
      attrs: { id: "sec-1" },
      content: [
        {
          type: "heading",
          attrs: { id: "sec-1-h", level: 2 },
          content: [{ type: "text", text: "条目一" }],
        },
        {
          type: "paragraph",
          attrs: { id: "sec-1-p" },
          content: [{ type: "text", text: "需求正文一" }],
        },
      ],
    },
    {
      type: "section",
      attrs: { id: "sec-2" },
      content: [
        {
          type: "paragraph",
          attrs: { id: "sec-2-p" },
          content: [{ type: "text", text: "需求正文二" }],
        },
      ],
    },
  ],
};

describe("KdocEditor React block permissions, dual shells and Portal chrome slots", () => {
  test("variant=classic disables write buttons when cursor enters readonly block, keeps annotation button enabled, closes open dropdown on hot tighten and supports clearHistory", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const ref = React.createRef<KdocEditorHandle>();
    const denied: BlockPermissionDeniedEvent[] = [];
    const created: BlockCreatedEvent[][] = [];
    let headerClicks = 0;
    const seenHeaderStates: boolean[] = [];

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref,
            variant: "classic",
            value: SECTION_DOC,
            blockPermissions: {
              blocks: {
                "sec-1": { edit: true, delete: false, move: false },
                "sec-2": "readonly",
              },
            },
            onPermissionDenied: (e) => denied.push(e),
            onBlockCreated: (e) => created.push(e),
            onRequestCreateAnnotation: () => {},
            renderBlockHeader: (ctx: BlockChromeContext) => {
              seenHeaderStates.push(ctx.effectiveReadOnly);
              return React.createElement(
                "button",
                {
                  type: "button",
                  className: "test-portal-header-btn",
                  "data-block-id": ctx.blockId,
                  "data-readonly": String(ctx.effectiveReadOnly),
                  onClick: () => {
                    headerClicks += 1;
                  },
                },
                ctx.effectiveReadOnly ? "只读头部" : "可写头部",
              );
            },
          }),
        );
      });
      await act(async () => {
        await flushTimers();
      });

      assert.equal(typeof ref.current?.setBlockPermissions, "function");
      assert.equal(typeof ref.current?.clearHistory, "function");

      // React Portal 插槽已挂载到 section 头部并随权限反映状态
      const sec1Btn = host.querySelector<HTMLButtonElement>(
        '.kdoc-section-header .test-portal-header-btn[data-block-id="sec-1"]',
      );
      const sec2Btn = host.querySelector<HTMLButtonElement>(
        '.kdoc-section-header .test-portal-header-btn[data-block-id="sec-2"]',
      );
      assert.ok(sec1Btn);
      assert.ok(sec2Btn);
      assert.equal(sec1Btn.getAttribute("data-readonly"), "false");
      assert.equal(sec2Btn.getAttribute("data-readonly"), "true");

      // 点击 Portal 头部按钮正常触发且不干扰编辑器
      await act(async () => {
        sec1Btn.click();
      });
      assert.equal(headerClicks, 1);

      // 经典工具栏在可写块时可用
      const toolbar = host.querySelector<HTMLElement>(
        '[data-testid="classic-toolbar"]',
      );
      assert.ok(toolbar);
      assert.equal(toolbar.getAttribute("data-readonly"), "false");

      // 打开工具栏「块样式」下拉
      const blockStyleTrigger = toolbar.querySelector<HTMLButtonElement>(
        '[data-classic-action="block-style"]',
      );
      assert.ok(
        blockStyleTrigger,
        "expected classic block-style dropdown trigger",
      );
      await act(async () => {
        blockStyleTrigger.click();
      });
      assert.equal(blockStyleTrigger.getAttribute("aria-expanded"), "true");

      // 命令式热收紧 sec-1 为 readonly：工具栏实时置灰、下拉关闭、Portal 刷新、批注入口仍保留
      await act(async () => {
        ref.current?.setBlockPermissions({
          blocks: {
            "sec-1": "readonly",
            "sec-2": "readonly",
          },
        });
        await flushTimers();
      });

      assert.equal(toolbar.getAttribute("data-readonly"), "true");
      assert.equal(blockStyleTrigger.getAttribute("aria-expanded"), "false");
      assert.equal(sec1Btn.getAttribute("data-readonly"), "true");
      const annotateBtn = toolbar.querySelector<HTMLButtonElement>(
        '[data-testid="classic-annotation-btn"]',
      );
      assert.ok(annotateBtn, "expected classic annotation button");
      assert.equal(annotateBtn.disabled, false);

      // clearHistory 返回 boolean 且清空撤销栈
      const cleared = ref.current?.clearHistory();
      assert.equal(cleared, true);
      assert.equal(ref.current?.canUndo(), false);
      assert.ok(seenHeaderStates.includes(true));
      assert.ok(Array.isArray(denied));
      assert.ok(Array.isArray(created));
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  test("variant=block keeps fold toggle available for fully readonly headings in both block-level and document-level readOnly", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const ref = React.createRef<KdocEditorHandle>();

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref,
            variant: "block",
            editable: false,
            value: {
              type: "doc",
              content: [
                {
                  type: "heading",
                  attrs: { id: "h-ro", level: 1 },
                  content: [{ type: "text", text: "只读章节" }],
                },
                {
                  type: "paragraph",
                  attrs: { id: "p-ro" },
                  content: [{ type: "text", text: "章节正文" }],
                },
              ],
            },
          }),
        );
      });
      await act(async () => {
        await flushTimers();
      });

      const assignRect = (
        el: Element,
        top: number,
        height: number,
        left: number,
        width: number,
      ) => {
        const rect = {
          top,
          bottom: top + height,
          left,
          right: left + width,
          width,
          height,
          x: left,
          y: top,
          toJSON: () => ({}),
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

      const headingEl = host.querySelector<HTMLElement>(
        '[data-block-id="h-ro"]',
      );
      const paraEl = host.querySelector<HTMLElement>('[data-block-id="p-ro"]');
      const pageEl =
        host.querySelector<HTMLElement>(".editor-page") ??
        host.querySelector<HTMLElement>(".kdoc-editor-shell");
      assert.ok(headingEl);
      assert.ok(paraEl);
      assert.ok(pageEl);
      assignRect(pageEl, 0, 800, 0, 800);
      assignRect(headingEl, 40, 32, 80, 600);
      assignRect(paraEl, 84, 24, 80, 600);

      await act(async () => {
        pageEl.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: 120,
            clientY: 56,
          }),
        );
      });
      await flushTimers();

      // 整篇只读下仍保留折叠按钮入口，块操作按钮统一渲染为禁用态锁图标，无旁路复制链接按钮
      const foldToggle = host.querySelector<HTMLButtonElement>(
        '[data-testid="block-fold-toggle"]',
      );
      assert.ok(
        foldToggle,
        "expected fold toggle to remain visible when readOnly",
      );
      assert.equal(foldToggle.getAttribute("aria-expanded"), "true");
      const lockBtn = host.querySelector<HTMLButtonElement>(
        'button.block-handle-btn.is-readonly[data-testid="block-readonly-lock"]',
      );
      assert.ok(lockBtn, "expected unified readonly lock handle button");
      assert.equal(lockBtn.disabled, true);
      assert.notEqual(lockBtn.getAttribute("draggable"), "true");
      assert.equal(host.querySelector(".block-handle-copy-link"), null);

      // 点击折叠按钮可正常收起并切换 aria-expanded
      await act(async () => {
        foldToggle.click();
      });
      await flushTimers();
      assert.equal(
        host
          .querySelector<HTMLButtonElement>('[data-testid="block-fold-toggle"]')
          ?.getAttribute("aria-expanded"),
        "false",
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  test("variant=block disables unauthorized BlockHandleMenu items and drag handle for partial block permissions", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            variant: "block",
            editable: true,
            value: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p-partial" },
                  content: [{ type: "text", text: "可改但禁删禁移" }],
                },
                {
                  type: "paragraph",
                  attrs: { id: "p-other" },
                  content: [{ type: "text", text: "普通段落" }],
                },
              ],
            },
            blockPermissions: {
              blocks: {
                "p-partial": {
                  edit: true,
                  delete: false,
                  move: false,
                  insertBefore: false,
                  insertAfter: true,
                },
              },
            },
          }),
        );
      });
      await act(async () => {
        await flushTimers();
      });

      const assignRect = (
        el: Element,
        top: number,
        height: number,
        left: number,
        width: number,
      ) => {
        const rect = {
          top,
          bottom: top + height,
          left,
          right: left + width,
          width,
          height,
          x: left,
          y: top,
          toJSON: () => ({}),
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

      const pageEl =
        host.querySelector<HTMLElement>(".editor-page") ??
        host.querySelector<HTMLElement>(".kdoc-editor-shell");
      const pPartial = host.querySelector<HTMLElement>(
        '[data-block-id="p-partial"]',
      );
      const pOther = host.querySelector<HTMLElement>(
        '[data-block-id="p-other"]',
      );
      assert.ok(pageEl && pPartial && pOther);
      assignRect(pageEl, 0, 800, 0, 800);
      assignRect(pPartial, 40, 24, 80, 600);
      assignRect(pOther, 72, 24, 80, 600);

      await act(async () => {
        pageEl.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: 120,
            clientY: 52,
          }),
        );
      });
      await flushTimers();

      const handleBtn =
        host.querySelector<HTMLButtonElement>(".block-handle-btn");
      assert.ok(handleBtn);
      assert.equal(handleBtn.getAttribute("draggable"), "false");

      await act(async () => {
        handleBtn.click();
      });
      await flushTimers();

      const findMenuItem = (label: string) =>
        Array.from(
          host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
        ).find((btn) => btn.textContent?.includes(label));

      assert.equal(findMenuItem("剪切")?.disabled, true);
      assert.equal(findMenuItem("删除")?.disabled, true);
      assert.equal(findMenuItem("上移")?.disabled, true);
      assert.equal(findMenuItem("下移")?.disabled, true);
      assert.equal(findMenuItem("在上方添加")?.disabled, true);
      assert.equal(findMenuItem("在下方添加")?.disabled, false);
      assert.equal(findMenuItem("创建副本")?.disabled, false);
      assert.equal(findMenuItem("复制块链接")?.disabled, false);
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  test("hot-locking block B closes block B crop modal while cursor remains in editable block A", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const ref = React.createRef<KdocEditorHandle>();
    const samplePngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAAB0UAwH8x8ZVAAAAAElFTkSuQmCC";
    const imageDisplay = createImageDisplayRef(
      {
        async getAsset() {
          return {
            value: {
              name: "b.png",
              defaultAltText: "图片B",
              currentVersion: 1,
            },
          };
        },
        async getAssetVersion() {
          return { mediaType: "image/png", byteSize: 68 };
        },
        async getAssetVersionContent() {
          return { mediaType: "image/png", content: samplePngBase64 };
        },
      } as never,
      { imageSourceMode: "external-allowed" },
    );

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref,
            variant: "classic",
            editable: true,
            imageSourceMode: "external-allowed",
            imageDisplay: imageDisplay as never,
            uploadImage: async () => ({
              assetId: "asset-b-cropped",
              assetVersion: 1,
              mediaType: "image/png",
            }),
            value: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p-a" },
                  content: [{ type: "text", text: "可写块 A" }],
                },
                {
                  type: "image",
                  attrs: {
                    id: "img-b",
                    assetId: "asset-b",
                    altText: "待裁剪图片 B",
                  },
                },
              ],
            },
            blockPermissions: {
              blocks: {
                "p-a": "editable",
                "img-b": "editable",
              },
            },
          }),
        );
      });
      await act(async () => {
        await flushTimers();
        await flushTimers();
      });

      const imgB = host.querySelector<HTMLElement>('[data-block-id="img-b"]');
      const toolbar = host.querySelector<HTMLElement>(
        '[data-testid="classic-toolbar"]',
      );
      assert.ok(imgB && toolbar);
      const innerImg = imgB.querySelector<HTMLImageElement>("img");
      assert.ok(innerImg, "expected resolved <img> inside img-b");

      // 1. 选中图片块 img-b，打开其裁剪弹窗（属于块 B 的写浮层）
      await act(async () => {
        innerImg.click();
        await flushTimers();
      });

      const cropBtn =
        toolbar.querySelector<HTMLButtonElement>('[aria-label="裁剪"]') ??
        host.querySelector<HTMLButtonElement>('[aria-label="裁剪"]');
      assert.ok(cropBtn, "expected crop button when image img-b is selected");
      await act(async () => {
        cropBtn.click();
        await flushTimers();
      });
      assert.ok(
        document
          .querySelector('[role="dialog"]')
          ?.textContent?.includes("裁剪图片"),
        "expected ImageCropModal to be open for img-b",
      );

      // 2. 将光标移回首部可写块 p-a（此时弹窗仍归属 img-b，且光标所在块 A 可写）
      const pA = host.querySelector<HTMLElement>('[data-block-id="p-a"]');
      const editorEl = host.querySelector<HTMLElement>(".tiptap");
      assert.ok(pA && editorEl);
      await act(async () => {
        editorEl.focus();
        const textNode = pA.firstChild;
        assert.ok(textNode);
        const range = document.createRange();
        range.setStart(textNode, 1);
        range.setEnd(textNode, 1);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        editorEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        document.dispatchEvent(new Event("selectionchange"));
        await flushTimers();
      });
      // 用 p-a 与 img-b 不同类型（或直接检查 classic-image-bar 已消失）确认 ProseMirror 选区已离开 img-b
      assert.equal(
        host.querySelector('[data-testid="classic-image-bar"]'),
        null,
        "expected ProseMirror selection to have moved from img-b to p-a",
      );
      assert.equal(toolbar.getAttribute("data-readonly"), "false");
      assert.ok(
        document
          .querySelector('[role="dialog"]')
          ?.textContent?.includes("裁剪图片"),
        "expected ImageCropModal to remain open before hot lock",
      );

      // 3. 仅热锁定 img-b（p-a 保持可写）
      await act(async () => {
        ref.current?.setBlockPermissions({
          blocks: {
            "p-a": "editable",
            "img-b": "readonly",
          },
        });
        await flushTimers();
      });

      // 4. 光标仍在可写块 p-a，工具栏保持可写，但属于 img-b 的裁剪弹窗必须已关闭
      assert.equal(toolbar.getAttribute("data-readonly"), "false");
      assert.equal(
        document.querySelector('[role="dialog"]'),
        null,
        "expected ImageCropModal for img-b to close automatically when img-b is hot-locked",
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  test("does not duplicate readonly lock badge on children inside a fully locked section", async () => {
    const { Editor } = await import("@tiptap/core");
    const { createEditorExtensions } = await import("../../dist/core/index.js");
    const { NestedBlockHandles } =
      await import("../../dist/react/chrome/NestedBlockHandles.js");
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "section",
          attrs: { id: "sec-ro" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "sec-ro-p" },
              content: [{ type: "text", text: "Locked child" }],
            },
          ],
        },
        {
          type: "section",
          attrs: { id: "sec-rw" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "sec-rw-child-ro" },
              content: [{ type: "text", text: "Individually locked child" }],
            },
          ],
        },
      ],
    };

    const editorHost = document.createElement("div");
    const handleHost = document.createElement("div");
    document.body.append(editorHost, handleHost);
    const handleRoot = createRoot(handleHost);
    const editor = new Editor({
      element: editorHost,
      extensions: createEditorExtensions({
        blockPermissions: {
          defaultPermission: "editable",
          blocks: {
            "sec-ro": "readonly",
            "sec-rw": "editable",
            "sec-rw-child-ro": "readonly",
          },
        },
      }),
      content: doc,
    });

    try {
      // 定位两个 section 及其内部段落的位置
      let secRoPos = -1;
      let secRoChildPos = -1;
      let secRwPos = -1;
      let secRwChildPos = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.attrs?.id === "sec-ro") secRoPos = pos;
        if (node.attrs?.id === "sec-ro-p") secRoChildPos = pos;
        if (node.attrs?.id === "sec-rw") secRwPos = pos;
        if (node.attrs?.id === "sec-rw-child-ro") secRwChildPos = pos;
      });
      assert.ok(secRoPos >= 0 && secRoChildPos > secRoPos);
      assert.ok(secRwPos > secRoChildPos && secRwChildPos > secRwPos);

      // 1. 全锁 section：外层显示锁标，内部子块不重复显示锁标
      await act(async () => {
        handleRoot.render(
          React.createElement(NestedBlockHandles, {
            editor,
            outerBlock: {
              pos: secRoPos,
              top: 0,
              height: 60,
              left: 0,
              line: 12,
            },
            outerVisible: true,
            innerBlock: {
              pos: secRoChildPos,
              top: 10,
              height: 24,
              left: 0,
              line: 12,
              containerPos: secRoPos,
              containerTop: 0,
              containerLeft: 0,
              containerWidth: 500,
              containerHeight: 60,
            },
            innerVisible: true,
            activeMenuLayer: null,
            activeMenuMode: null,
            dragEnabled: false,
            onToggleMenu: () => {},
          }),
        );
        await flushTimers();
      });

      assert.equal(
        handleHost.querySelectorAll('[data-testid="block-readonly-lock"]')
          .length,
        1,
        "only the outer locked section should show a readonly lock badge",
      );
      assert.ok(
        handleHost.querySelector(
          '.block-handle--outer [data-testid="block-readonly-lock"]',
        ),
      );
      assert.equal(
        handleHost.querySelector(
          '.block-handle--inner [data-testid="block-readonly-lock"]',
        ),
        null,
      );

      // 2. 可写 section 内单独锁定的子块：仍须正常显示锁标
      await act(async () => {
        handleRoot.render(
          React.createElement(NestedBlockHandles, {
            editor,
            outerBlock: {
              pos: secRwPos,
              top: 0,
              height: 60,
              left: 0,
              line: 12,
            },
            outerVisible: true,
            innerBlock: {
              pos: secRwChildPos,
              top: 10,
              height: 24,
              left: 0,
              line: 12,
              containerPos: secRwPos,
              containerTop: 0,
              containerLeft: 0,
              containerWidth: 500,
              containerHeight: 60,
            },
            innerVisible: true,
            activeMenuLayer: null,
            activeMenuMode: null,
            dragEnabled: false,
            onToggleMenu: () => {},
          }),
        );
        await flushTimers();
      });

      assert.ok(
        handleHost.querySelector(
          '.block-handle--inner [data-testid="block-readonly-lock"]',
        ),
        "individually locked child inside an editable section must still show its lock badge",
      );
    } finally {
      await act(async () => {
        handleRoot.unmount();
      });
      editor.destroy();
      handleHost.remove();
      editorHost.remove();
    }
  });

  test("hides tab contextual toolbar inside readonly section and falls back to clipboard when onCopyBlockLink is omitted", async () => {
    const originalClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    const copiedTexts: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copiedTexts.push(text);
        },
      },
    });

    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "section",
          attrs: { id: "sec-tabs" },
          content: [
            {
              type: "tabs",
              attrs: { id: "tabs-1" },
              content: [
                {
                  type: "tab",
                  attrs: { id: "tab-1", label: "功能说明" },
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "tab-1-p" },
                      content: [{ type: "text", text: "页签正文" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const ref = React.createRef<KdocEditorHandle>();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          React.createElement(KdocEditor, {
            ref,
            value: doc,
            variant: "block",
            blockPermissions: {
              defaultPermission: "editable",
              blocks: { "sec-tabs": "readonly" },
            },
          }),
        );
        await flushTimers();
      });

      const pageEl =
        host.querySelector<HTMLElement>(".editor-page") ??
        host.querySelector<HTMLElement>(".kdoc-editor-shell");
      const secEl = host.querySelector<HTMLElement>(
        '[data-block-id="sec-tabs"]',
      );
      const tabParaEl = host.querySelector<HTMLElement>(
        '[data-block-id="tab-1-p"]',
      );
      assert.ok(
        pageEl && secEl && tabParaEl,
        `expected DOM nodes: page=${Boolean(pageEl)} sec=${Boolean(secEl)} tabPara=${Boolean(tabParaEl)}`,
      );
      const assignRect = (
        el: Element,
        top: number,
        height: number,
        left: number,
        width: number,
      ) => {
        const rect = {
          x: left,
          y: top,
          top,
          left,
          right: left + width,
          bottom: top + height,
          width,
          height,
          toJSON: () => ({}),
        } as DOMRect;
        el.getBoundingClientRect = () => rect;
        el.getClientRects = () =>
          ({
            0: rect,
            length: 1,
            item: () => rect,
            [Symbol.iterator]: function* () {
              yield rect;
            },
          }) as unknown as DOMRectList;
      };
      assignRect(pageEl, 0, 800, 0, 800);
      assignRect(secEl, 40, 200, 80, 600);
      assignRect(tabParaEl, 120, 24, 80, 560);

      // 1. 点击只读 section 的页签文字后不应弹出 tab-toolbar
      await act(async () => {
        const range = document.createRange();
        const textNode = tabParaEl.firstChild ?? tabParaEl;
        range.setStart(textNode, 0);
        range.collapse(true);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        await flushTimers();
      });
      assert.equal(
        host.querySelector('[data-testid="tab-toolbar"]'),
        null,
        "tab contextual toolbar must stay hidden inside a readonly section",
      );

      // 2. 悬停只读 section：无旁路复制链接图标，点击统一的锁态块操作按钮打开菜单并点「复制块链接」兜底写入剪贴板
      await act(async () => {
        pageEl.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: 120,
            clientY: 60,
          }),
        );
        await flushTimers();
      });
      assert.equal(
        host.querySelector('[data-testid="block-readonly-copy-link"]'),
        null,
        "standalone copy-link icon beside the lock handle must not be rendered",
      );
      const lockBtn = host.querySelector<HTMLButtonElement>(
        '.block-handle--outer [data-testid="block-readonly-lock"]',
      );
      assert.ok(lockBtn, "expected unified readonly lock handle button");
      await act(async () => {
        lockBtn.click();
        await flushTimers();
      });
      const copyLinkItem = Array.from(
        host.querySelectorAll<HTMLButtonElement>(".editor-block-menu button"),
      ).find((b) => b.textContent?.includes("复制块链接"));
      assert.ok(copyLinkItem, "expected '复制块链接' item inside block menu");
      await act(async () => {
        copyLinkItem.click();
        await flushTimers();
      });
      assert.equal(copiedTexts.length, 1);
      assert.ok(copiedTexts[0].endsWith("#sec-tabs"));
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, "clipboard", originalClipboard);
      } else {
        delete (navigator as unknown as { clipboard?: unknown }).clipboard;
      }
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});
