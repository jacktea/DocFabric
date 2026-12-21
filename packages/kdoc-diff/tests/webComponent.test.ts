import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import type {
  KdocDiffElement as KdocDiffElementType,
  defineKdocDiffElement as defineKdocDiffElementType,
} from "../dist/web-component/index.js";

let win: Window;
let defineKdocDiffElement: typeof defineKdocDiffElementType;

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
    "customElements",
    "CustomEvent",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "Element",
    "Node",
    "ShadowRoot",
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

  ({ defineKdocDiffElement } = await import("../dist/web-component/index.js"));
  defineKdocDiffElement();
});

after(() => {
  win.document.body.innerHTML = "";
});

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 25));

describe("@docfabric/kdoc-diff/web-component <kdoc-diff> (happy-dom)", () => {
  test("mounts in open Shadow DOM with injected styles, handles HTML inputs, CustomEvents, outline, tabs & fullscreen", async () => {
    const el = win.document.createElement(
      "kdoc-diff",
    ) as unknown as KdocDiffElementType;
    el.setAttribute("locale", "zh");
    el.setAttribute("theme", "dark");

    const modeEvents: string[] = [];
    const fsEvents: boolean[] = [];
    const warningEvents: number[] = [];

    (el as unknown as HTMLElement).addEventListener(
      "kdoc-diff-mode-change",
      (ev: Event) => {
        modeEvents.push(
          (ev as CustomEvent<{ viewMode: string }>).detail.viewMode,
        );
      },
    );
    (el as unknown as HTMLElement).addEventListener(
      "kdoc-diff-fullscreen-change",
      (ev: Event) => {
        fsEvents.push(
          (ev as CustomEvent<{ isFullscreen: boolean }>).detail.isFullscreen,
        );
      },
    );
    (el as unknown as HTMLElement).addEventListener(
      "kdoc-diff-import-warnings",
      (ev: Event) => {
        warningEvents.push(
          (ev as CustomEvent<{ warnings: unknown[] }>).detail.warnings.length,
        );
      },
    );

    el.left = {
      label: "旧版 HTML",
      format: "html",
      content: `<h2>第一章</h2><p>旧文本</p><script>evil()</script><img src="https://cdn.example.com/a.png" alt="A">`,
    };
    el.right = {
      label: "新版 HTML",
      format: "html",
      content: `<h2>第一章</h2><p>新文本</p><img src="https://cdn.example.com/b.png" alt="B">`,
    };

    win.document.body.appendChild(el as unknown as Node);
    await flush();

    const shadow = (el as unknown as HTMLElement).shadowRoot;
    assert.ok(shadow, "expected open ShadowRoot");

    const styleTag = shadow.querySelector("style[data-kdoc-diff-styles]");
    assert.ok(styleTag);
    assert.match(styleTag.textContent ?? "", /\.kdoc-diff-toolbar/);
    assert.match(styleTag.textContent ?? "", /\.kdoc-body/);

    const diffRoot = shadow.querySelector("[data-kdoc-diff]");
    assert.ok(diffRoot);
    assert.equal(diffRoot.getAttribute("data-kdoc-diff-theme"), "dark");
    assert.equal(shadow.querySelectorAll("img.kdoc-image-img").length, 2);
    assert.ok(warningEvents.length >= 1);

    // Switch view via button inside Shadow DOM -> emits kdoc-diff-mode-change
    shadow
      .querySelector<HTMLButtonElement>('[data-diff-view-tab="split"]')
      ?.click();
    assert.ok(shadow.querySelector("[data-diff-split-view]"));
    assert.deepEqual(modeEvents, ["split"]);

    // Outline toggle inside Shadow DOM
    shadow
      .querySelector<HTMLButtonElement>("[data-diff-outline-toggle]")
      ?.click();
    assert.ok(shadow.querySelector("[data-diff-outline-panel]"));

    // Fullscreen toggle inside Shadow DOM -> emits kdoc-diff-fullscreen-change
    shadow
      .querySelector<HTMLButtonElement>("[data-diff-fullscreen-toggle]")
      ?.click();
    assert.equal(diffRoot.getAttribute("data-fullscreen"), "true");
    assert.deepEqual(fsEvents, [true]);

    // Stats check
    const stats = el.getStats();
    assert.ok(stats.modified >= 1);

    (el as unknown as HTMLElement).remove();
  });

  test("exposes allowed-image-schemes as an observed HTML attribute", async () => {
    const el = win.document.createElement(
      "kdoc-diff",
    ) as unknown as KdocDiffElementType;
    assert.ok(
      (
        el.constructor as typeof KdocDiffElementType
      ).observedAttributes.includes("allowed-image-schemes"),
    );
    el.setAttribute("allow-loopback-http", "true");
    el.setAttribute("allowed-image-schemes", "mygo, app-asset");
    assert.equal(el.allowLoopbackHttp, true);
    assert.deepEqual(el.allowedImageSchemes, ["mygo", "app-asset"]);
    el.removeAttribute("allowed-image-schemes");
    assert.equal(el.allowedImageSchemes, undefined);
  });

  test("injects embedded KaTeX @font-face rules and shadow KaTeX layout CSS", async () => {
    const el = win.document.createElement(
      "kdoc-diff",
    ) as unknown as KdocDiffElementType;
    win.document.body.appendChild(el);
    await flush();

    try {
      const fontStyles = win.document.querySelectorAll(
        "style[data-kdoc-katex-fonts]",
      );
      assert.equal(
        fontStyles.length,
        1,
        "font faces must be injected once per document",
      );
      assert.match(
        fontStyles[0].textContent ?? "",
        /src:url\(data:font\/woff2;base64,/,
      );

      const shadowStyle = el.shadowRoot?.querySelector(
        "style[data-kdoc-diff-styles]",
      );
      assert.ok(
        shadowStyle?.textContent?.includes(".katex .katex-mathml{"),
        "shadow stylesheet must hide the KaTeX MathML copy",
      );
    } finally {
      (el as unknown as HTMLElement).remove();
      await flush();
    }
  });
});
