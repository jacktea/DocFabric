import { useEffect, useRef, type RefObject } from "react";

export interface FocusableProbe {
  tag: string;
  disabled?: boolean;
  hidden?: boolean;
  type?: string | null;
  tabIndex?: number | null;
}

export function isFocusableElement(el: FocusableProbe): boolean {
  if (el.disabled || el.hidden || el.type === "hidden") return false;
  const tag = el.tag.toLowerCase();
  if (["a", "button", "input", "select", "textarea"].includes(tag)) {
    return true;
  }
  return el.tabIndex !== undefined && el.tabIndex !== null && el.tabIndex >= 0;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = container.querySelectorAll<HTMLElement>(
    "a[href], button, input, select, textarea, [tabindex]",
  );
  return Array.from(candidates).filter((el) =>
    isFocusableElement({
      tag: el.tagName,
      disabled:
        el instanceof HTMLButtonElement ||
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement
          ? el.disabled
          : false,
      hidden:
        el.getAttribute("aria-hidden") === "true" ||
        el.getAttribute("type") === "hidden" ||
        !(
          el.offsetWidth > 0 ||
          el.offsetHeight > 0 ||
          el.getClientRects().length > 0
        ),
      tabIndex: el.tabIndex,
    }),
  );
}

export interface DialogAccessibilityOptions {
  onClose: () => void;
  active?: boolean;
  moveFocusOnOpen?: boolean;
}

export function useDialogAccessibility({
  onClose,
  active = true,
  moveFocusOnOpen = true,
}: DialogAccessibilityOptions): RefObject<HTMLDivElement | null> {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const restoreRef = useRef<HTMLElement | null>(null);
  const capturedRef = useRef(false);
  if (typeof document !== "undefined") {
    if (active && !capturedRef.current) {
      restoreRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      capturedRef.current = true;
    } else if (!active) {
      capturedRef.current = false;
    }
  }

  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (moveFocusOnOpen && container) {
      if (!container.contains(document.activeElement)) {
        getFocusableElements(container)[0]?.focus();
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      const host = containerRef.current;
      if (event.key !== "Tab" || !host) return;
      const focusables = getFocusableElements(host);
      if (!focusables.length) return;
      const activeEl = document.activeElement;
      if (!(activeEl instanceof Node) || !host.contains(activeEl)) {
        event.preventDefault();
        focusables[0].focus();
        return;
      }
      if (event.shiftKey && activeEl === focusables[0]) {
        event.preventDefault();
        focusables[focusables.length - 1].focus();
      } else if (
        !event.shiftKey &&
        activeEl === focusables[focusables.length - 1]
      ) {
        event.preventDefault();
        focusables[0].focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      const target = restoreRef.current;
      if (target && target.isConnected !== false) {
        target.focus({ preventScroll: true });
      }
    };
  }, [active, moveFocusOnOpen]);
  return containerRef;
}
