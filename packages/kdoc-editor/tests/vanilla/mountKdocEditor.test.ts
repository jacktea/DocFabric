import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";

let win: Window;
let mountKdocEditor: typeof import("../../dist/vanilla/index.js").mountKdocEditor;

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
  ({ mountKdocEditor } = await import("../../dist/vanilla/index.js"));
});

const flushTimers = () => new Promise<void>((r) => setTimeout(r, 40));

after(async () => {
  await flushTimers();
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  await win?.close();
});

describe("@docfabric/kdoc-editor/vanilla (mountKdocEditor)", () => {
  test("mounts on selector or element, supports setHtml/setValue/setVariant/setReadOnly/getValue/destroy without Tailwind", async () => {
    const container = document.createElement("div");
    container.id = "vanilla-stage";
    document.body.appendChild(container);

    const instance = mountKdocEditor("#vanilla-stage", {
      value: "<h2>Vanilla Heading</h2><p>First paragraph</p>",
      valueFormat: "html",
      variant: "classic",
      theme: "light",
    });

    try {
      const shell = container.querySelector<HTMLElement>("[data-kdoc-editor]");
      assert.ok(shell);
      assert.equal(shell.getAttribute("data-variant"), "classic");
      assert.equal(shell.getAttribute("data-kdoc-editor-theme"), "light");

      const val1 = instance.getValue();
      assert.equal(val1.kdoc.content[0]?.type, "heading");
      assert.match(await instance.getHtmlAsync(), /Vanilla Heading/);

      assert.equal(instance.setHtml("<p>Replaced via setHtml</p>"), true);
      assert.match(instance.getHtml(), /Replaced via setHtml/);

      instance.setVariant("block");
      assert.equal(
        container
          .querySelector<HTMLElement>("[data-kdoc-editor]")
          ?.getAttribute("data-variant"),
        "block",
      );

      instance.setReadOnly(true);
      const pmEl = container.querySelector<HTMLElement>(".tiptap");
      assert.equal(pmEl?.getAttribute("contenteditable"), "false");

      instance.setReadOnly(false);
      assert.equal(
        container
          .querySelector<HTMLElement>(".tiptap")
          ?.getAttribute("contenteditable"),
        "true",
      );

      instance.focus();
      assert.equal(typeof instance.canUndo(), "boolean");
      assert.equal(typeof instance.canRedo(), "boolean");
    } finally {
      instance.destroy();
      await flushTimers();
      assert.equal(container.querySelector("[data-kdoc-editor]"), null);
      container.remove();
    }
  });
});
