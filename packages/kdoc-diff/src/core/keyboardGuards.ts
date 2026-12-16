export const EXTERNAL_ESCAPE_OVERLAY_SELECTOR =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], dialog[open], [data-state="open"][data-slot="sheet-content"], [data-state="open"][data-slot="select-content"], [data-state="open"][data-slot="popover-content"], [data-state="open"][data-slot="dropdown-menu-content"]';

export const EXTERNAL_STEP_DIALOG_SELECTOR =
  '[role="dialog"], [role="alertdialog"]';

interface EditableElementLike {
  tagName?: unknown;
  isContentEditable?: unknown;
  closest?: (selector: string) => unknown;
}

/**
 * Cross-realm and Shadow-DOM-safe check determining whether keyboard events on
 * `target` should stay inside an editable control rather than triggering diff
 * navigation shortcuts.
 */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as EditableElementLike;
  if (typeof el.tagName !== "string") return false;
  const tag = el.tagName.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (el.isContentEditable === true) return true;
  return Boolean(
    typeof el.closest === "function" && el.closest("[contenteditable='true']"),
  );
}

export function getShadowActiveElement(
  rootEl: Element | null | undefined,
): Element | null {
  if (!rootEl || typeof rootEl.getRootNode !== "function") return null;
  const rootNode = rootEl.getRootNode();
  if (rootNode && typeof rootNode === "object" && "activeElement" in rootNode) {
    return ((rootNode as { activeElement?: Element | null }).activeElement ??
      null) as Element | null;
  }
  return null;
}

export function shouldYieldEscapeToExternalOverlay(
  rootEl: Element | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!doc || typeof doc.querySelectorAll !== "function") return false;
  const openOverlays = Array.from(
    doc.querySelectorAll(EXTERNAL_ESCAPE_OVERLAY_SELECTOR),
  );
  return openOverlays.some(
    (el) =>
      el !== rootEl &&
      (!rootEl || (!el.contains(rootEl) && !rootEl.contains(el))),
  );
}

export function shouldIgnoreStepShortcut(
  event: KeyboardEvent,
  rootEl: Element | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (event.defaultPrevented) return true;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return true;
  }
  if (event.key !== "j" && event.key !== "k") return true;
  const composedTarget =
    typeof event.composedPath === "function"
      ? event.composedPath()[0]
      : event.target;
  const shadowActive = getShadowActiveElement(rootEl);
  if (
    isEditableTarget(composedTarget) ||
    isEditableTarget(event.target) ||
    isEditableTarget(doc?.activeElement ?? null) ||
    isEditableTarget(shadowActive)
  ) {
    return true;
  }
  if (rootEl && doc && typeof doc.querySelectorAll === "function") {
    const openDialogs = Array.from(
      doc.querySelectorAll(EXTERNAL_STEP_DIALOG_SELECTOR),
    );
    if (
      openDialogs.some(
        (dlg) =>
          dlg !== rootEl && !dlg.contains(rootEl) && !rootEl.contains(dlg),
      )
    ) {
      return true;
    }
  }
  return false;
}
