import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import type {
  KdocEditorElement as KdocEditorElementType,
  defineKdocEditorElement as defineKdocEditorElementType,
} from "../../dist/web-component/index.js";

let win: Window;
let defineKdocEditorElement: typeof defineKdocEditorElementType;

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
    "customElements",
    "CustomEvent",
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
    "ShadowRoot",
    "DocumentFragment",
    "Event",
    "MouseEvent",
    "PointerEvent",
    "KeyboardEvent",
    "FocusEvent",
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
  ({ defineKdocEditorElement } =
    await import("../../dist/web-component/index.js"));
  defineKdocEditorElement();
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

describe("@docfabric/kdoc-editor/web-component (<kdoc-editor>)", () => {
  test("mounts open Shadow DOM, injects shadow CSS, emits ready/warnings/change events, and isolates dialog portals inside ShadowRoot", async () => {
    const el = document.createElement("kdoc-editor") as KdocEditorElementType;
    el.setAttribute("variant", "classic");
    el.setAttribute("theme", "dark");
    el.setAttribute("value-format", "html");
    el.setAttribute("value", "<p>Shadow Hello</p><script>bad()</script>");
    el.setAttribute("style", "--kdoc-editor-accent: #e11d48;");

    let readyCount = 0;
    const changeEvents: unknown[] = [];
    const warningEvents: unknown[] = [];
    el.addEventListener("kdoc-ready", () => {
      readyCount += 1;
    });
    el.addEventListener("kdoc-change", (event: Event) => {
      changeEvents.push((event as CustomEvent).detail);
    });
    el.addEventListener("kdoc-import-warnings", (event: Event) => {
      warningEvents.push((event as CustomEvent).detail);
    });

    document.body.appendChild(el);
    await flushTimers();

    try {
      assert.ok(el.shadowRoot, "open ShadowRoot must exist");
      const styleEl = el.shadowRoot.querySelector(
        "style[data-kdoc-editor-shadow-style]",
      );
      assert.ok(styleEl?.textContent?.includes(".kdoc-ui-btn"));
      assert.doesNotMatch(styleEl?.textContent ?? "", /^@import\s+/m);

      assert.ok(readyCount >= 1, "kdoc-ready CustomEvent should fire");
      assert.ok(
        warningEvents.length >= 1,
        "kdoc-import-warnings should fire when <script> is stripped",
      );

      const innerShell =
        el.shadowRoot.querySelector<HTMLElement>("[data-kdoc-editor]");
      assert.equal(innerShell?.getAttribute("data-kdoc-editor-theme"), "dark");
      assert.equal(innerShell?.getAttribute("data-variant"), "classic");
      assert.match(el.getHtml(), /Shadow Hello/);

      // Open external image URL dialog inside Shadow DOM -> portal must land in ShadowRoot, NOT document.body
      const bodyChildrenBefore = document.body.children.length;
      const imgBtn = el.shadowRoot.querySelector<HTMLButtonElement>(
        'button[data-classic-action="image"]',
      );
      assert.ok(imgBtn && !imgBtn.disabled);
      imgBtn.focus();
      imgBtn.click();
      await flushTimers();

      const portalLayer = el.shadowRoot.querySelector(
        "[data-kdoc-editor-portals]",
      );
      const dialogOverlay = portalLayer?.querySelector<HTMLElement>(
        ".kdoc-ui-dialog-overlay",
      );
      assert.equal(dialogOverlay?.getAttribute("data-kdoc-editor-portal"), "");
      assert.equal(
        dialogOverlay?.getAttribute("data-kdoc-editor-theme"),
        "dark",
      );
      assert.ok(
        portalLayer?.querySelector('[role="dialog"]'),
        "dialog portal must render inside ShadowRoot",
      );
      assert.equal(
        document.body.children.length,
        bodyChildrenBefore,
        "Shadow DOM dialog must not leak portals to document.body",
      );

      document.dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      await flushTimers();
      assert.equal(
        el.shadowRoot.activeElement === imgBtn,
        true,
        "Escape inside Shadow DOM dialog must restore focus to the internal trigger button",
      );

      el.insertExternalImage("https://cdn.example.com/wc.png", "WC Image");
      await flushTimers();
      assert.ok(
        changeEvents.length >= 1,
        "kdoc-change CustomEvent should fire",
      );
      assert.match(el.getHtml(), /https:\/\/cdn\.example\.com\/wc\.png/);

      // Attribute readonly toggles editable state
      el.setAttribute("readonly", "");
      assert.equal(
        el.shadowRoot
          .querySelector<HTMLElement>(".tiptap")
          ?.getAttribute("contenteditable"),
        "false",
      );
    } finally {
      el.remove();
      await flushTimers();
    }
  });

  test("exposes allow-loopback-http and allowed-image-schemes attributes", () => {
    const el = document.createElement("kdoc-editor") as KdocEditorElementType;
    el.setAttribute("allow-loopback-http", "true");
    el.setAttribute("allowed-image-schemes", "mygo,app-asset");
    assert.equal(el.allowLoopbackHttp, true);
    assert.deepEqual(el.allowedImageSchemes, ["mygo", "app-asset"]);
    el.removeAttribute("allowed-image-schemes");
    assert.equal(el.allowedImageSchemes, undefined);
  });

  test("injects embedded KaTeX @font-face rules into the host document once", async () => {
    const first = document.createElement(
      "kdoc-editor",
    ) as KdocEditorElementType;
    const second = document.createElement(
      "kdoc-editor",
    ) as KdocEditorElementType;
    document.body.append(first, second);
    await flushTimers();

    try {
      const fontStyles = document.querySelectorAll(
        "style[data-kdoc-katex-fonts]",
      );
      assert.equal(
        fontStyles.length,
        1,
        "font faces must be injected once per document",
      );
      const css = fontStyles[0].textContent ?? "";
      assert.equal((css.match(/@font-face/g) ?? []).length >= 20, true);
      assert.match(css, /src:url\(data:font\/woff2;base64,/);

      const shadowStyle = first.shadowRoot?.querySelector(
        "style[data-kdoc-editor-shadow-style]",
      );
      assert.ok(
        shadowStyle?.textContent?.includes(".katex .katex-mathml{"),
        "shadow stylesheet must hide the KaTeX MathML copy",
      );
      assert.doesNotMatch(shadowStyle?.textContent ?? "", /@font-face/);
    } finally {
      first.remove();
      second.remove();
      await flushTimers();
    }
  });
});
