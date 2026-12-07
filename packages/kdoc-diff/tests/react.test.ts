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
