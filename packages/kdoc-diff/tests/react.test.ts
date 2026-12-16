import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  createExternalUrlResourceAdapter,
  type KdocHtmlImportWarning,
} from "@docfabric/kdoc-renderer";
import type { KdocDiffView as KdocDiffViewType } from "../dist/index.js";

let win: Window;
let KdocDiffView: typeof KdocDiffViewType;

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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

  ({ KdocDiffView } = await import("../dist/index.js"));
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

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 25));

describe("@docfabric/kdoc-diff React KdocDiffView (happy-dom)", () => {
  test("supports HTML & KDoc dual inputs, onImportWarnings, external URL / Base64 images, and en locale", async () => {
    const warningsList: Array<{
      side: "left" | "right";
      warnings: readonly KdocHtmlImportWarning[];
    }> = [];

    const mounted = await mountDiff({
      left: {
        label: "HTML Draft",
        format: "html",
        content: `<h1>Overview</h1><p>Before edit</p><script>alert(1)</script><img src="https://cdn.example.com/old.png" alt="Old diagram">`,
      },
      right: {
        label: "KDoc Revised",
        format: "kdoc",
        content: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "heading",
              id: "b_1",
              attrs: { level: 1 },
              content: [{ type: "text", text: "Overview" }],
            },
            {
              type: "paragraph",
              id: "b_2",
              content: [{ type: "text", text: "After edit" }],
            },
            {
              type: "image",
              id: "b_3",
              attrs: { src: TINY_PNG, altText: "New diagram" },
            },
          ],
        },
      },
      resourceAdapter: createExternalUrlResourceAdapter({ allowDataUrl: true }),
      locale: "en",
      theme: "dark",
      onImportWarnings: (side, warnings) =>
        warningsList.push({ side, warnings }),
    });

    await act(async () => {
      await flush();
    });

    const root = mounted.container.querySelector("[data-kdoc-diff]");
    assert.equal(root?.getAttribute("data-kdoc-diff-theme"), "dark");
    assert.match(mounted.container.textContent ?? "", /Unified/);
    assert.match(mounted.container.textContent ?? "", /Split/);
    assert.match(mounted.container.textContent ?? "", /Source/);

    assert.equal(warningsList.length, 1);
    assert.equal(warningsList[0]?.side, "left");
    assert.ok(
      warningsList[0]?.warnings.some(
        (w) => w.code === "unsafe_element_stripped",
      ),
    );

    const imgs = mounted.container.querySelectorAll("img.kdoc-image-img");
    assert.equal(imgs.length, 2);

    // Three views, outline, j/k stepper, and fullscreen
    await act(async () => {
      mounted.container
        .querySelector<HTMLButtonElement>('[data-diff-view-tab="split"]')
        ?.click();
    });
    assert.ok(mounted.container.querySelector("[data-diff-split-view]"));

    await act(async () => {
      mounted.container
        .querySelector<HTMLButtonElement>('[data-diff-view-tab="source"]')
        ?.click();
    });
    assert.ok(mounted.container.querySelector("[data-diff-source-view]"));
    assert.match(mounted.container.textContent ?? "", /After edit/);

    await act(async () => {
      mounted.container
        .querySelector<HTMLButtonElement>('[data-diff-view-tab="unified"]')
        ?.click();
    });

    const fsBtn = mounted.container.querySelector<HTMLButtonElement>(
      "[data-diff-fullscreen-toggle]",
    );
    await act(async () => {
      fsBtn?.click();
    });
    assert.equal(root?.getAttribute("data-fullscreen"), "true");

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

    await mounted.cleanup();
  });
});

// P8 独立评审回归：行级 memo（T019）只比较顶层块的 anchorId，容器（callout、列表项、
// 分栏、表格单元格…）里嵌套的选项卡/引用片段切换后整块不重渲染，点击没有反应。
describe("@docfabric/kdoc-diff nested expansion state inside a container", () => {
  const paragraph = (id: string, text: string) => ({
    type: "paragraph",
    attrs: { id },
    content: [{ type: "text", text }],
  });
  const nestedDocument = (intro: string) => ({
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "callout",
        attrs: { id: "nest-callout", kind: "info" },
        content: [
          paragraph("nest-intro", intro),
          {
            type: "tabs",
            attrs: { id: "nest-tabs" },
            content: [
              {
                type: "tab",
                attrs: { id: "nest-tab-a", label: "Alpha" },
                content: [paragraph("nest-alpha", "alpha body")],
              },
              {
                type: "tab",
                attrs: { id: "nest-tab-b", label: "Beta" },
                content: [paragraph("nest-beta", "beta body")],
              },
            ],
          },
          {
            type: "snippetRef",
            attrs: { id: "nest-snippet", snippetId: "snp-1", revision: 3 },
          },
        ],
      },
    ],
  });
  const visiblePanels = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('[role="tabpanel"]')].filter(
      (panel) => !panel.hasAttribute("hidden"),
    );

  for (const viewMode of ["unified", "split"] as const) {
    test(`${viewMode}: selecting a nested tab and expanding a nested snippet re-renders the container block`, async () => {
      const mounted = await mountDiff({
        left: {
          label: "Left",
          format: "kdoc",
          content: nestedDocument("intro v1"),
        },
        right: {
          label: "Right",
          format: "kdoc",
          content: nestedDocument("intro v2"),
        },
        defaultViewMode: viewMode,
        collapseUnchanged: false,
        resolveAssets: async () => ({
          snippets: {
            "snp-1:3": {
              name: "Nested snippet",
              leftBlocks: [paragraph("snip-l", "snippet left body")],
              rightBlocks: [paragraph("snip-r", "snippet right body")],
            },
          },
        }),
      });
      try {
        await act(async () => {
          await flush();
        });
        const tabButtons = [
          ...mounted.container.querySelectorAll<HTMLButtonElement>(
            "[data-diff-tab-index]",
          ),
        ];
        assert.ok(tabButtons.length >= 2, "nested tabs must render");
        for (const button of tabButtons) {
          assert.equal(
            button.getAttribute("aria-selected"),
            button.getAttribute("data-diff-tab-index") === "0"
              ? "true"
              : "false",
          );
        }
        assert.match(
          visiblePanels(mounted.container)
            .map((p) => p.textContent)
            .join(" "),
          /alpha body/,
        );

        await act(async () => {
          tabButtons[1].click();
          await flush();
        });
        // 重新渲染会替换插槽的 innerHTML，必须重新查询而不是沿用旧节点。
        for (const button of mounted.container.querySelectorAll(
          "[data-diff-tab-index]",
        )) {
          assert.equal(
            button.getAttribute("aria-selected"),
            button.getAttribute("data-diff-tab-index") === "1"
              ? "true"
              : "false",
            "nested tab selection must be reflected in every rendered side",
          );
        }
        const panels = visiblePanels(mounted.container)
          .map((panel) => panel.textContent ?? "")
          .join(" ");
        assert.match(panels, /beta body/);
        assert.doesNotMatch(panels, /alpha body/);

        const snippetToggle =
          mounted.container.querySelector<HTMLButtonElement>(
            "[data-diff-toggle-snippet]",
          );
        assert.ok(
          snippetToggle,
          "resolved nested snippet must render a toggle",
        );
        assert.equal(snippetToggle.getAttribute("aria-expanded"), "false");
        assert.doesNotMatch(
          mounted.container.querySelector(".kdoc-diff-snippet-body")
            ?.textContent ?? "",
          /snippet left body/,
        );
        await act(async () => {
          snippetToggle.click();
          await flush();
        });
        for (const toggle of mounted.container.querySelectorAll(
          "[data-diff-toggle-snippet]",
        )) {
          assert.equal(toggle.getAttribute("aria-expanded"), "true");
        }
        assert.match(
          mounted.container.querySelector(".kdoc-diff-snippet-body")
            ?.textContent ?? "",
          // unified 视图里片段正文以行内 diff 呈现，删除与新增文本相邻。
          /snippet left(?:right)? body/,
          "expanding a nested snippet must render its body",
        );
      } finally {
        await mounted.cleanup();
      }
    });
  }

  test("deduplicates onImportWarnings across parent re-renders with new closures and respects ShadowRoot activeElement for j/k", async () => {
    const warningsSeen: number[] = [];
    const leftHtmlInput = {
      label: "Before",
      format: "html" as const,
      content: `<p>Old text</p><script>bad()</script>`,
    };
    const rightBlocksInput = {
      label: "After",
      blocks: [paragraph("p_1", "New text")],
    };

    const mounted = await mountDiff({
      left: leftHtmlInput,
      right: rightBlocksInput,
      onImportWarnings: (_side, warnings) => warningsSeen.push(warnings.length),
    });

    await act(async () => {
      await flush();
    });
    assert.equal(warningsSeen.length, 1);

    // Re-render with same inputs but a brand-new inline callback closure
    await mounted.rerender({
      left: leftHtmlInput,
      right: rightBlocksInput,
      theme: "dark",
      onImportWarnings: (_side, warnings) => warningsSeen.push(warnings.length),
    });
    await act(async () => {
      await flush();
    });
    assert.equal(
      warningsSeen.length,
      1,
      "inline onImportWarnings closure change must not re-fire warnings",
    );
    await mounted.cleanup();

    // Verify j/k ignores keypress when focus is inside a ShadowRoot input wrapping or sibling inside shadow root
    const host = win.document.createElement("div") as unknown as HTMLElement;
    win.document.body.appendChild(host as unknown as Node);
    const shadow = host.attachShadow({ mode: "open" });
    const shadowInput = win.document.createElement(
      "input",
    ) as unknown as HTMLInputElement;
    const shadowMount = win.document.createElement(
      "div",
    ) as unknown as HTMLDivElement;
    shadow.appendChild(shadowInput as unknown as Node);
    shadow.appendChild(shadowMount as unknown as Node);

    let shadowRootReact: Root | null = null;
    await act(async () => {
      shadowRootReact = createRoot(shadowMount);
      shadowRootReact.render(
        React.createElement(KdocDiffView, {
          left: leftHtmlInput,
          right: rightBlocksInput,
        }),
      );
      await flush();
    });

    shadowInput.focus();
    const beforeCounter =
      shadowMount.querySelector("[data-diff-step-counter]")?.textContent ?? "";
    await act(async () => {
      const ev = new win.KeyboardEvent("keydown", {
        key: "j",
        bubbles: true,
        composed: true,
      });
      shadowInput.dispatchEvent(ev as unknown as Event);
      await flush();
    });
    const afterCounter =
      shadowMount.querySelector("[data-diff-step-counter]")?.textContent ?? "";
    assert.equal(afterCounter, beforeCounter);

    await act(async () => {
      shadowRootReact?.unmount();
    });
    host.remove();
  });
});
