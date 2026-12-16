import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { createInlineBase64ResourceAdapter } from "@docfabric/kdoc-renderer";
import type { mountKdocDiff as mountKdocDiffType } from "../dist/vanilla/index.js";
import type { JSONContent } from "../dist/core/index.js";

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

  test("patches single dirty blocks, context groups, focus, and outline without replacing sibling DOM nodes or rendered Mermaid SVGs", async () => {
    const target = win.document.createElement(
      "div",
    ) as unknown as HTMLDivElement;
    win.document.body.appendChild(target as unknown as Node);

    const tabsBlock = (id: string, textA: string): JSONContent => ({
      type: "tabs",
      attrs: { id },
      content: [
        {
          type: "tab",
          attrs: { id: `${id}_ta`, label: "Alpha" },
          content: [
            {
              type: "paragraph",
              attrs: { id: `${id}_pa` },
              content: [{ type: "text", text: textA }],
            },
          ],
        },
        {
          type: "tab",
          attrs: { id: `${id}_tb`, label: "Beta" },
          content: [
            {
              type: "paragraph",
              attrs: { id: `${id}_pb` },
              content: [{ type: "text", text: "Beta body" }],
            },
          ],
        },
      ],
    });

    const longTable = (id: string, row0Suffix: string): JSONContent => ({
      type: "table",
      attrs: { id },
      content: Array.from({ length: 12 }, (_, r) => ({
        type: "tableRow",
        attrs: { id: `${id}_r${r}` },
        content: [
          {
            type: "tableCell",
            attrs: { id: `${id}_c${r}` },
            content: [
              {
                type: "paragraph",
                attrs: { id: `${id}_p${r}` },
                content: [
                  {
                    type: "text",
                    text: `Row ${r}${r === 0 ? row0Suffix : ""}`,
                  },
                ],
              },
            ],
          },
        ],
      })),
    });

    let assetCalls = 0;
    const handle = mountKdocDiff(target, {
      left: {
        label: "v1",
        blocks: [
          {
            type: "heading",
            attrs: { id: "h_1", level: 1 },
            content: [{ type: "text", text: "Chapter 1" }],
          },
          {
            type: "paragraph",
            attrs: { id: "u_1" },
            content: [{ type: "text", text: "Unchanged 1" }],
          },
          {
            type: "paragraph",
            attrs: { id: "u_2" },
            content: [{ type: "text", text: "Unchanged 2" }],
          },
          {
            type: "paragraph",
            attrs: { id: "u_3" },
            content: [{ type: "text", text: "Unchanged 3" }],
          },
          tabsBlock("tabs_blk", "Alpha old"),
          longTable("tbl_blk", " old"),
          {
            type: "image",
            attrs: { id: "img_blk", assetId: "asset-1" },
          },
        ],
      },
      right: {
        label: "v2",
        blocks: [
          {
            type: "heading",
            attrs: { id: "h_1", level: 1 },
            content: [{ type: "text", text: "Chapter 1" }],
          },
          {
            type: "paragraph",
            attrs: { id: "u_1" },
            content: [{ type: "text", text: "Unchanged 1" }],
          },
          {
            type: "paragraph",
            attrs: { id: "u_2" },
            content: [{ type: "text", text: "Unchanged 2" }],
          },
          {
            type: "paragraph",
            attrs: { id: "u_3" },
            content: [{ type: "text", text: "Unchanged 3" }],
          },
          tabsBlock("tabs_blk", "Alpha new"),
          longTable("tbl_blk", " new"),
          {
            type: "image",
            attrs: { id: "img_blk", assetId: "asset-1", altText: "New alt" },
          },
        ],
      },
      resolveAssets: async () => {
        assetCalls += 1;
        return {
          images: {
            "asset-1": { src: TINY_PNG, alt: "Resolved", status: "ready" },
          },
        };
      },
    });

    await flush();
    assert.equal(assetCalls, 1);

    const headingSlot = target.querySelector<HTMLElement>(
      '[data-diff-anchor="blk-h_1"]',
    );
    const tblSlot = target.querySelector<HTMLElement>(
      '[data-diff-anchor="blk-tbl_blk"]',
    );
    const imgSlot = target.querySelector<HTMLElement>(
      '[data-diff-anchor="blk-img_blk"]',
    );
    assert.ok(headingSlot && tblSlot && imgSlot);

    // Attach a fake rendered Mermaid SVG sentinel inside an unrelated block
    const mermaidSentinel = win.document.createElement("span");
    mermaidSentinel.setAttribute("data-mermaid-sentinel", "1");
    headingSlot.appendChild(mermaidSentinel as unknown as Node);

    // 1. Clicking a tab only patches blk-tabs_blk, preserving headingSlot/tblSlot/mermaidSentinel
    const betaBtn = target.querySelector<HTMLButtonElement>(
      '[data-diff-tabs-block="blk-tabs_blk"][data-diff-tab-index="1"]',
    );
    assert.ok(betaBtn);
    betaBtn.click();
    assert.match(target.textContent ?? "", /Beta body/);
    assert.equal(
      target.querySelector('[data-diff-anchor="blk-h_1"]'),
      headingSlot,
    );
    assert.equal(
      target.querySelector('[data-diff-anchor="blk-tbl_blk"]'),
      tblSlot,
    );
    assert.equal(mermaidSentinel.isConnected, true);

    // 2. Expanding table rows only replaces blk-tbl_blk innerHTML, preserving headingSlot
    const tblFoldBtn = tblSlot.querySelector<HTMLButtonElement>(
      "[data-diff-expand-table-rows]",
    );
    assert.ok(tblFoldBtn, "long table must render a fold button");
    tblFoldBtn.click();
    assert.equal(
      target.querySelector('[data-diff-anchor="blk-h_1"]'),
      headingSlot,
    );
    assert.equal(
      target.querySelector('[data-diff-anchor="blk-tbl_blk"]'),
      tblSlot,
    );
    assert.equal(mermaidSentinel.isConnected, true);

    // 3. Expanding a context group replaces only the fold placeholder
    const ctxFoldBtn = target.querySelector<HTMLButtonElement>(
      "[data-diff-expand-context]",
    );
    assert.ok(ctxFoldBtn);
    ctxFoldBtn.click();
    assert.equal(
      target.querySelector('[data-diff-anchor="blk-h_1"]'),
      headingSlot,
    );
    assert.equal(mermaidSentinel.isConnected, true);

    // 4. Stepping keeps focus on toolbar/controls and leaves DOM identity intact
    const stepNextBtn = target.querySelector<HTMLButtonElement>(
      '[data-diff-step="next"]',
    );
    assert.ok(stepNextBtn);
    stepNextBtn.focus();
    stepNextBtn.click();
    assert.equal(target.querySelector('[data-diff-step="next"]'), stepNextBtn);
    assert.equal(mermaidSentinel.isConnected, true);

    // 5. Updating resolveAssets with identical left/right blocks re-resolves assets
    handle.update({
      resolveAssets: async () => {
        assetCalls += 1;
        return {
          images: {
            "asset-1": { src: TINY_PNG, alt: "Updated", status: "ready" },
          },
        };
      },
    });
    await flush();
    assert.equal(assetCalls, 2);
    assert.equal(mermaidSentinel.isConnected, true);

    // 6. Narrow viewport outline: clicking already-focused anchor closes popover
    const origWidth = win.innerWidth;
    Object.defineProperty(win, "innerWidth", {
      configurable: true,
      writable: true,
      value: 600,
    });
    win.dispatchEvent(new win.Event("resize") as unknown as Event);
    target
      .querySelector<HTMLButtonElement>("[data-diff-outline-toggle]")
      ?.click();
    assert.ok(target.querySelector(".kdoc-diff-toc-popover"));
    target
      .querySelector<HTMLButtonElement>('[data-diff-toc-anchor="blk-h_1"]')
      ?.click();
    assert.equal(target.querySelector(".kdoc-diff-toc-popover"), null);
    target
      .querySelector<HTMLButtonElement>("[data-diff-outline-toggle]")
      ?.click();
    assert.ok(target.querySelector(".kdoc-diff-toc-popover"));
    target
      .querySelector<HTMLButtonElement>('[data-diff-toc-anchor="blk-h_1"]')
      ?.click();
    assert.equal(target.querySelector(".kdoc-diff-toc-popover"), null);

    Object.defineProperty(win, "innerWidth", {
      configurable: true,
      writable: true,
      value: origWidth,
    });

    handle.destroy();
    target.remove();
  });
});
