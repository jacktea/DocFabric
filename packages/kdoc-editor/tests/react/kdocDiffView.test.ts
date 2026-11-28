import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { JSONContent } from "@tiptap/core";
import type { KdocPreviewHost } from "../../src/core/services.ts";

let win: Window;
let KdocDiffView: typeof import("../../src/react/chrome/KdocDiffView.tsx").KdocDiffView;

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
  const globals = [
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
    "DocumentFragment",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "FocusEvent",
    "MutationObserver",
    "ResizeObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "getComputedStyle",
  ] as const;
  for (const key of globals) {
    const val =
      key === "window" ? win : (win as unknown as Record<string, unknown>)[key];
    if (val !== undefined) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value:
          typeof val === "function" && !/^[A-Z]/.test(key)
            ? val.bind(win)
            : val,
      });
    }
  }
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;

  ({ KdocDiffView } = await import("../../dist/react/chrome/KdocDiffView.js"));
});

after(() => {
  win.document.body.innerHTML = "";
});

async function mountDiff(
  props: React.ComponentProps<typeof KdocDiffView>,
  width = 1280,
) {
  win.document.body.innerHTML = "";
  Object.defineProperty(win, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  const container = win.document.createElement(
    "div",
  ) as unknown as HTMLDivElement;
  win.document.body.appendChild(container as unknown as Node);
  let root: Root | null = null;
  await act(async () => {
    root = createRoot(container);
    root.render(React.createElement(KdocDiffView, props));
  });
  return {
    container,
    rerender: async (nextProps: React.ComponentProps<typeof KdocDiffView>) => {
      await act(async () => {
        root?.render(React.createElement(KdocDiffView, nextProps));
      });
    },
    cleanup: async () => {
      await act(async () => {
        root?.unmount();
      });
      container.remove();
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

describe("KdocDiffView (happy-dom)", () => {
  test("backward compatibility: empty diff renders emptyCopy and 0 change badge", async () => {
    const blocks: JSONContent[] = [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "相同内容" }],
      },
    ];
    const mounted = await mountDiff({
      left: { label: "本地草稿", blocks },
      right: { label: "服务器草稿", blocks },
      emptyCopy: "完全一致。",
    });
    assert.match(mounted.container.textContent ?? "", /完全一致。/);
    assert.match(mounted.container.textContent ?? "", /0 处变更/);
    await mounted.cleanup();
  });

  test("three-view switching, headerExtraViews, context collapse & local/global expand", async () => {
    const left: JSONContent[] = [
      {
        type: "heading",
        attrs: { id: "h1", level: 1 },
        content: [{ type: "text", text: "第一章" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "未变更 1" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [{ type: "text", text: "未变更 2" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p3" },
        content: [{ type: "text", text: "未变更 3" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p4" },
        content: [{ type: "text", text: "旧段落内容" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p5" },
        content: [{ type: "text", text: "将被删除段落" }],
      },
    ];
    const right: JSONContent[] = [
      {
        type: "heading",
        attrs: { id: "h1", level: 1 },
        content: [{ type: "text", text: "第一章" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "未变更 1" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [{ type: "text", text: "未变更 2" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p3" },
        content: [{ type: "text", text: "未变更 3" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p4" },
        content: [{ type: "text", text: "新段落内容" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p6" },
        content: [{ type: "text", text: "新增段落" }],
      },
    ];

    const mounted = await mountDiff({
      left: { label: "旧版", blocks: left },
      right: { label: "新版", blocks: right },
      headerExtraViews: [
        {
          id: "full",
          label: "只读全文",
          render: () =>
            React.createElement(
              "div",
              { "data-testid": "extra-full" },
              "只读全文视图",
            ),
        },
      ],
    });

    // 默认融合视图 + 折叠 2 个未变更块（p1, p2；p3 是 p4 的 context）
    assert.ok(mounted.container.querySelector("[data-diff-unified-view]"));
    const foldBtn = mounted.container.querySelector<HTMLButtonElement>(
      "[data-diff-expand-context]",
    );
    assert.ok(foldBtn, "expected collapsed context group button");
    assert.doesNotMatch(mounted.container.textContent ?? "", /未变更 1/);

    // 点击局部展开折叠段
    await act(async () => {
      foldBtn.click();
    });
    assert.match(mounted.container.textContent ?? "", /未变更 1/);

    // 切换并排对比，检查缺侧斜线占位
    const splitTab = mounted.container.querySelector<HTMLButtonElement>(
      '[data-diff-view-tab="split"]',
    );
    assert.ok(splitTab);
    await act(async () => {
      splitTab.click();
    });
    assert.ok(mounted.container.querySelector("[data-diff-split-view]"));
    const emptySlots = mounted.container.querySelectorAll(
      '[aria-label="此版本无该块"]',
    );
    assert.equal(emptySlots.length, 2);

    // 切换源码对比
    const sourceTab = mounted.container.querySelector<HTMLButtonElement>(
      '[data-diff-view-tab="source"]',
    );
    assert.ok(sourceTab);
    await act(async () => {
      sourceTab.click();
    });
    assert.ok(mounted.container.querySelector("[data-diff-source-view]"));
    assert.match(mounted.container.textContent ?? "", /新段落内容/);

    // 切换扩展视图「只读全文」
    const extraTab = mounted.container.querySelector<HTMLButtonElement>(
      '[data-diff-view-tab="full"]',
    );
    assert.ok(extraTab);
    await act(async () => {
      extraTab.click();
    });
    assert.ok(mounted.container.querySelector('[data-testid="extra-full"]'));

    await mounted.cleanup();
  });

  test("outline navigation, stepper, safe j/k shortcuts and tabs toggle", async () => {
    const left: JSONContent[] = [
      {
        type: "heading",
        attrs: { id: "h1", level: 1 },
        content: [{ type: "text", text: "概览" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "旧 A" }],
      },
      {
        type: "heading",
        attrs: { id: "h2", level: 2 },
        content: [{ type: "text", text: "细节" }],
      },
      {
        type: "tabs",
        attrs: { id: "tb1" },
        content: [
          {
            type: "tab",
            attrs: { id: "t1", label: "Tab A" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "tp1" },
                content: [{ type: "text", text: "Alpha" }],
              },
            ],
          },
          {
            type: "tab",
            attrs: { id: "t2", label: "Tab B" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "tp2" },
                content: [{ type: "text", text: "Old B" }],
              },
            ],
          },
        ],
      },
    ];
    const right: JSONContent[] = [
      {
        type: "heading",
        attrs: { id: "h1", level: 1 },
        content: [{ type: "text", text: "概览" }],
      },
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "新 A" }],
      },
      {
        type: "heading",
        attrs: { id: "h2", level: 2 },
        content: [{ type: "text", text: "细节" }],
      },
      {
        type: "tabs",
        attrs: { id: "tb1" },
        content: [
          {
            type: "tab",
            attrs: { id: "t1", label: "Tab A" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "tp1" },
                content: [{ type: "text", text: "Alpha" }],
              },
            ],
          },
          {
            type: "tab",
            attrs: { id: "t2", label: "Tab B" },
            content: [
              {
                type: "paragraph",
                attrs: { id: "tp2" },
                content: [{ type: "text", text: "New B" }],
              },
            ],
          },
        ],
      },
    ];

    const mounted = await mountDiff({
      left: { label: "Left", blocks: left },
      right: { label: "Right", blocks: right },
    });

    const counter = () =>
      mounted.container
        .querySelector("[data-diff-step-counter]")
        ?.textContent?.trim();
    assert.equal(counter(), "0 / 2");

    // 点击下一处
    await act(async () => {
      mounted.container
        .querySelector<HTMLButtonElement>('[data-diff-step="next"]')
        ?.click();
    });
    assert.equal(counter(), "1 / 2");

    // 全局 j/k 快捷键
    await act(async () => {
      win.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "j",
          bubbles: true,
        }) as unknown as KeyboardEvent,
      );
    });
    assert.equal(counter(), "2 / 2");

    // 焦点在 input / contenteditable 内时不拦截 j/k
    const input = win.document.createElement("input");
    win.document.body.appendChild(input);
    input.focus();
    await act(async () => {
      input.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "k",
          bubbles: true,
        }) as unknown as KeyboardEvent,
      );
    });
    assert.equal(counter(), "2 / 2");
    input.remove();

    const editable = win.document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    editable.tabIndex = 0;
    win.document.body.appendChild(editable);
    editable.focus();
    await act(async () => {
      editable.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "k",
          bubbles: true,
        }) as unknown as KeyboardEvent,
      );
    });
    assert.equal(counter(), "2 / 2");
    editable.remove();

    // 打开大纲并点击二级章节
    await act(async () => {
      mounted.container
        .querySelector<HTMLButtonElement>("[data-diff-outline-toggle]")
        ?.click();
    });
    const tocBtn = mounted.container.querySelector<HTMLButtonElement>(
      '[data-diff-toc-anchor="blk-h2"]',
    );
    assert.ok(tocBtn);
    await act(async () => {
      tocBtn.click();
    });
    assert.ok(
      mounted.container.querySelector(
        '[data-diff-anchor="blk-h2"].is-diff-focused',
      ),
    );

    // Tabs 页签切换与展开全部变更页签
    const tabBtns = mounted.container.querySelectorAll<HTMLButtonElement>(
      "[data-diff-tab-index]",
    );
    assert.equal(tabBtns.length, 2);
    // 默认选中含变更的 Tab B (index 1)
    assert.equal(tabBtns[1].getAttribute("aria-selected"), "true");
    await act(async () => {
      tabBtns[0].click();
    });
    assert.equal(
      mounted.container
        .querySelectorAll<HTMLButtonElement>("[data-diff-tab-index]")[0]
        .getAttribute("aria-selected"),
      "true",
    );
    await act(async () => {
      mounted.container
        .querySelector<HTMLButtonElement>("[data-diff-tabs-expand-all]")
        ?.click();
    });
    assert.ok(
      mounted.container.querySelector(".kdoc-diff-tabs.is-expanded-all"),
    );

    await mounted.cleanup();
  });

  test("narrow viewport < 768px falls back split view to unified with status notice", async () => {
    const mounted = await mountDiff(
      {
        left: {
          label: "L",
          blocks: [
            {
              type: "paragraph",
              attrs: { id: "p1" },
              content: [{ type: "text", text: "A" }],
            },
          ],
        },
        right: {
          label: "R",
          blocks: [
            {
              type: "paragraph",
              attrs: { id: "p1" },
              content: [{ type: "text", text: "B" }],
            },
          ],
        },
        defaultViewMode: "split",
      },
      390,
    );
    assert.ok(mounted.container.querySelector("[data-diff-narrow-fallback]"));
    assert.ok(mounted.container.querySelector("[data-diff-unified-view]"));
    assert.equal(
      mounted.container.querySelector("[data-diff-split-view]"),
      null,
    );
    await mounted.cleanup();
  });

  test("internal fullscreen opens dialog and Esc exits fullscreen while restoring focus", async () => {
    const mounted = await mountDiff({
      left: {
        label: "L",
        blocks: [
          {
            type: "paragraph",
            attrs: { id: "p1" },
            content: [{ type: "text", text: "A" }],
          },
        ],
      },
      right: {
        label: "R",
        blocks: [
          {
            type: "paragraph",
            attrs: { id: "p1" },
            content: [{ type: "text", text: "B" }],
          },
        ],
      },
    });

    const fsBtn = mounted.container.querySelector<HTMLButtonElement>(
      "[data-diff-fullscreen-toggle]",
    );
    assert.ok(fsBtn);
    await act(async () => {
      fsBtn.click();
    });
    const root = mounted.container.querySelector("[data-kdoc-diff]");
    assert.equal(root?.getAttribute("data-fullscreen"), "true");
    assert.equal(root?.getAttribute("role"), "dialog");

    await act(async () => {
      win.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
        }) as unknown as KeyboardEvent,
      );
      await flush();
    });
    assert.equal(root?.getAttribute("data-fullscreen"), "false");
    assert.equal(win.document.activeElement, fsBtn);
    await mounted.cleanup();
  });

  test("previewHost asynchronously resolves image, attachment, documentRef and snippetRef", async () => {
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const host: KdocPreviewHost = {
      locale: "zh-CN",
      assetService: {
        async getAsset(assetId) {
          return {
            value: {
              name: assetId === "att-1" ? "guide.pdf" : "diagram.png",
              defaultAltText: "架构图",
              currentVersion: 1,
            },
          };
        },
        async getAssetVersion() {
          return { mediaType: "application/pdf", byteSize: 2048 };
        },
        async getAssetVersionContent() {
          return { mediaType: "image/png", content: pngBase64 };
        },
      },
      documentTitles: {
        async getDocumentTitle() {
          return { title: "目标关联文档" };
        },
      },
      snippets: {
        async getSnippetRevision(_id, _locale, rev) {
          return {
            name: "共享免责声明",
            body: {
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "s1" },
                  content: [
                    { type: "text", text: rev === 1 ? "旧声明" : "新声明" },
                  ],
                },
              ],
            },
          };
        },
      },
    };

    const mounted = await mountDiff({
      left: {
        label: "L",
        blocks: [
          { type: "image", attrs: { id: "im1", assetId: "img-1" } },
          { type: "attachment", attrs: { id: "at1", assetId: "att-1" } },
          { type: "documentRef", attrs: { id: "dr1", documentId: "doc-1" } },
          {
            type: "snippetRef",
            attrs: { id: "sr1", snippetId: "sn-1", revision: 1 },
          },
        ],
      },
      right: {
        label: "R",
        blocks: [
          {
            type: "image",
            attrs: { id: "im1", assetId: "img-1", altText: "新描述" },
          },
          { type: "attachment", attrs: { id: "at1", assetId: "att-1" } },
          { type: "documentRef", attrs: { id: "dr1", documentId: "doc-1" } },
          {
            type: "snippetRef",
            attrs: { id: "sr1", snippetId: "sn-1", revision: 2 },
          },
        ],
      },
      previewHost: host,
      collapseUnchanged: false,
    });

    await act(async () => {
      await flush();
    });

    const text = mounted.container.textContent ?? "";
    assert.match(text, /guide\.pdf/);
    assert.match(text, /目标关联文档/);
    assert.match(text, /共享免责声明/);
    assert.ok(mounted.container.querySelector("img.kdoc-image-img"));

    // 点击展开 snippet 正文对比
    const toggleBtn = mounted.container.querySelector<HTMLButtonElement>(
      "[data-diff-toggle-snippet]",
    );
    assert.ok(toggleBtn);
    await act(async () => {
      toggleBtn.click();
    });
    assert.match(mounted.container.textContent ?? "", /旧/);
    assert.match(mounted.container.textContent ?? "", /新/);

    await mounted.cleanup();
  });

  test("controlled fullscreen defers Esc to an open external Sheet and highlights compact split button", async () => {
    let fullscreen = true;
    const onFullscreenChange = (next: boolean) => {
      fullscreen = next;
    };
    const blocks: JSONContent[] = [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "A" }],
      },
    ];
    const rightBlocks: JSONContent[] = [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [{ type: "text", text: "B" }],
      },
    ];

    const mounted = await mountDiff({
      left: { label: "L", blocks },
      right: { label: "R", blocks: rightBlocks },
      fullscreenMode: "controlled",
      isFullscreen: fullscreen,
      onFullscreenChange,
    });

    const root = mounted.container.querySelector("[data-kdoc-diff]");
    assert.equal(root?.getAttribute("data-fullscreen"), "true");
    assert.equal(root?.classList.contains("kdoc-diff-fullscreen"), false);
    assert.equal(root?.classList.contains("kdoc-diff-host-fullscreen"), true);

    // 模拟宿主打开了右侧 Sheet 抽屉
    const sheet = win.document.createElement("div");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("data-slot", "sheet-content");
    sheet.setAttribute("data-state", "open");
    win.document.body.appendChild(sheet);

    await act(async () => {
      win.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
        }) as unknown as KeyboardEvent,
      );
      await flush();
    });
    assert.equal(
      fullscreen,
      true,
      "Esc must let open external Sheet close before exiting zen fullscreen",
    );

    // 关闭外部 Sheet 后再按 Esc 应退出受控全屏
    sheet.remove();
    await act(async () => {
      win.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
        }) as unknown as KeyboardEvent,
      );
      await flush();
    });
    assert.equal(fullscreen, false);

    // 验证 Kdoc V1 schema 的 snippet body 也能被 kdocToTiptap 规范化展开
    await mounted.rerender({
      left: {
        label: "L",
        blocks: [
          {
            type: "snippetRef",
            attrs: { id: "sr2", snippetId: "sn-kdoc", revision: 1 },
          },
        ],
      },
      right: {
        label: "R",
        blocks: [
          {
            type: "snippetRef",
            attrs: { id: "sr2", snippetId: "sn-kdoc", revision: 2 },
          },
        ],
      },
      previewHost: {
        locale: "zh-CN",
        assetService: {
          async getAsset() {
            throw new Error("unused");
          },
          async getAssetVersion() {
            throw new Error("unused");
          },
          async getAssetVersionContent() {
            throw new Error("unused");
          },
        },
        documentTitles: {
          async getDocumentTitle() {
            return null;
          },
        },
        snippets: {
          async getSnippetRevision(_id, _locale, rev) {
            return {
              name: "KDoc V1 片段",
              body: {
                schema: "kdoc",
                version: 1,
                type: "document",
                content: [
                  {
                    type: "paragraph",
                    id: "kp1",
                    content: [
                      {
                        type: "text",
                        text: rev === 1 ? "V1 旧文本" : "V1 新文本",
                      },
                    ],
                  },
                ],
              },
            };
          },
        },
      },
      collapseUnchanged: false,
    });
    await act(async () => {
      await flush();
    });
    const toggleBtn = mounted.container.querySelector<HTMLButtonElement>(
      "[data-diff-toggle-snippet]",
    );
    assert.ok(toggleBtn);
    await act(async () => {
      toggleBtn.click();
    });
    assert.match(mounted.container.textContent ?? "", /V1/);

    await mounted.cleanup();
  });
});
