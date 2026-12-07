import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { createInlineBase64ResourceAdapter } from "@docfabric/kdoc-renderer";
import type { mountKdocDiff as mountKdocDiffType } from "../dist/vanilla/index.js";

let win: Window;
let mountKdocDiff: typeof mountKdocDiffType;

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

  ({ mountKdocDiff } = await import("../dist/vanilla/index.js"));
});

after(() => {
  win.document.body.innerHTML = "";
});

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 25));

describe("@docfabric/kdoc-diff/vanilla mountKdocDiff (happy-dom)", () => {
  test("mounts imperatively, supports update, setViewMode, setFullscreen, getStats, j/k, outline, and destroy", async () => {
    const target = win.document.createElement(
      "div",
    ) as unknown as HTMLDivElement;
    win.document.body.appendChild(target as unknown as Node);

    const modeEvents: string[] = [];
    const fsEvents: boolean[] = [];
    const warningEvents: number[] = [];

    const handle = mountKdocDiff(target, {
      left: {
        label: "HTML v1",
        format: "html",
        content: `<h1>Intro</h1><p>Keep 1</p><p>Keep 2</p><p>Keep 3</p><p>Old line</p><script>bad()</script>`,
      },
      right: {
        label: "Tiptap v2",
        format: "tiptap",
        content: {
          type: "doc",
          content: [
            {
              type: "heading",
              attrs: { id: "b_1", level: 1 },
              content: [{ type: "text", text: "Intro" }],
            },
            {
              type: "paragraph",
              attrs: { id: "b_2" },
              content: [{ type: "text", text: "Keep 1" }],
            },
            {
              type: "paragraph",
              attrs: { id: "b_3" },
              content: [{ type: "text", text: "Keep 2" }],
            },
            {
              type: "paragraph",
              attrs: { id: "b_4" },
              content: [{ type: "text", text: "Keep 3" }],
            },
            {
              type: "paragraph",
              attrs: { id: "b_5" },
              content: [{ type: "text", text: "New line" }],
            },
            {
              type: "image",
              attrs: { id: "b_6", src: TINY_PNG, altText: "Inline" },
            },
          ],
        },
      },
      resourceAdapter: createInlineBase64ResourceAdapter(),
      locale: "en",
      theme: "light",
      onViewModeChange: (m) => modeEvents.push(m),
      onFullscreenChange: (fs) => fsEvents.push(fs),
      onImportWarnings: (_side, warnings) =>
        warningEvents.push(warnings.length),
    });

    await flush();

    const stats = handle.getStats();
    assert.ok(stats.modified + stats.added >= 2);
    assert.equal(warningEvents.length, 1);
    assert.ok(target.querySelector("img.kdoc-image-img"));

    // Expand collapsed context
    const foldBtn = target.querySelector<HTMLButtonElement>(
      "[data-diff-expand-context]",
    );
    assert.ok(foldBtn);
    foldBtn.click();
    assert.match(target.textContent ?? "", /Keep 1/);

    // Switch view modes programmatically
    handle.setViewMode("split");
    assert.ok(target.querySelector("[data-diff-split-view]"));
    assert.deepEqual(modeEvents, ["split"]);

    handle.setViewMode("source");
    assert.ok(target.querySelector("[data-diff-source-view]"));
    assert.match(target.textContent ?? "", /New line/);

    handle.setViewMode("unified");

    // Step changes via j/k
    win.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "j",
        bubbles: true,
      }) as unknown as KeyboardEvent,
    );
    assert.match(
      target.querySelector("[data-diff-step-counter]")?.textContent ?? "",
      /^1 \/ \d+/,
    );

    // Outline toggle and jump
    target
      .querySelector<HTMLButtonElement>("[data-diff-outline-toggle]")
      ?.click();
    assert.ok(target.querySelector("[data-diff-outline-panel]"));
    target.querySelector<HTMLButtonElement>("[data-diff-toc-anchor]")?.click();
    assert.ok(target.querySelector(".is-diff-focused"));

    // Fullscreen toggle and Esc exit
    handle.setFullscreen(true);
    assert.equal(
      target.querySelector("[data-kdoc-diff]")?.getAttribute("data-fullscreen"),
      "true",
    );
    win.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
      }) as unknown as KeyboardEvent,
    );
    await flush();
    assert.equal(
      target.querySelector("[data-kdoc-diff]")?.getAttribute("data-fullscreen"),
      "false",
    );
    assert.deepEqual(fsEvents, [true, false]);

    // Update inputs
    handle.update({
      left: {
        label: "Same",
        blocks: [
          {
            type: "paragraph",
            attrs: { id: "p1" },
            content: [{ type: "text", text: "Identical" }],
          },
        ],
      },
      right: {
        label: "Same",
        blocks: [
          {
            type: "paragraph",
            attrs: { id: "p1" },
            content: [{ type: "text", text: "Identical" }],
          },
        ],
      },
    });
    assert.match(target.textContent ?? "", /0 changes/);

    handle.destroy();
    assert.equal(target.querySelector("[data-kdoc-diff]"), null);
    target.remove();
  });
});
