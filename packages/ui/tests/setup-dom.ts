import { Window } from "happy-dom";

/**
 * Installs a happy-dom Window into globalThis BEFORE importing Radix UI modules,
 * because `@radix-ui/react-use-layout-effect` checks `Boolean(globalThis?.document)`
 * once at module evaluation time.
 */
const win = new Window({ url: "http://localhost:5173/" });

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
if (!win.HTMLElement.prototype.hasPointerCapture) {
  win.HTMLElement.prototype.hasPointerCapture = () => false;
}
if (!win.HTMLElement.prototype.setPointerCapture) {
  win.HTMLElement.prototype.setPointerCapture = () => {};
}
if (!win.HTMLElement.prototype.releasePointerCapture) {
  win.HTMLElement.prototype.releasePointerCapture = () => {};
}

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLButtonElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "HTMLFormElement",
  "Element",
  "Node",
  "NodeFilter",
  "DocumentFragment",
  "TreeWalker",
  "DOMRect",
  "HTMLAnchorElement",
  "HTMLDivElement",
  "HTMLSpanElement",
  "SVGElement",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "PointerEvent",
  "FocusEvent",
  "InputEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "matchMedia",
  "localStorage",
  "FormData",
] as const;

for (const key of DOM_GLOBALS) {
  const value =
    key === "window" ? win : (win as unknown as Record<string, unknown>)[key];
  if (value !== undefined) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value:
        typeof value === "function" && !/^[A-Z]/.test(key)
          ? value.bind(win)
          : value,
    });
  }
}

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

export { win as testWindow };
