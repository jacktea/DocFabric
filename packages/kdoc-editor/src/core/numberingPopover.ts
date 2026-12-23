import {
  positionKdocPopover,
  resetKdocPopoverPosition,
} from "@docfabric/kdoc-renderer";
import type { EditorView } from "@tiptap/pm/view";
import {
  getActiveElementInRoot,
  isEventInsideNode,
  resolvePortalContainer,
} from "./domRoot.ts";

export interface NumberingPopoverAction {
  id: string;
  label: string;
  hint?: string;
  danger?: boolean;
  onSelect: () => void;
}

export interface NumberingPopoverOptions {
  view: EditorView;
  marker: HTMLElement;
  ariaLabel: string;
  initialNumber: number;
  maxNumber: number;
  previewNumber: (value: number) => string;
  actions: readonly NumberingPopoverAction[];
  onSubmitNumber: (value: number) => boolean;
}

export interface MountedNumberingPopover {
  element: HTMLElement;
  close: (restoreFocus: boolean) => void;
}

let activePopover: MountedNumberingPopover | null = null;

export function closeActiveNumberingPopover(restoreFocus = false): void {
  activePopover?.close(restoreFocus);
}

function resolveTheme(view: EditorView): string | null {
  const themed = view.dom.closest<HTMLElement>("[data-kdoc-editor-theme]");
  if (themed) return themed.getAttribute("data-kdoc-editor-theme");
  const root = view.dom.getRootNode();
  if (
    root &&
    "host" in root &&
    (root as ShadowRoot).host instanceof HTMLElement
  ) {
    return (root as ShadowRoot).host.getAttribute("theme");
  }
  return null;
}

/**
 * Mount a shared portal popover anchored to an ordered-list marker or heading
 * number button. Handles viewport clamping, outside-click dismissal, scroll
 * tracking, and Esc focus restoration identically across Block and Classic shells.
 */
export function openNumberingPopover(
  options: NumberingPopoverOptions,
): MountedNumberingPopover | null {
  const { view, marker } = options;
  if (!view.editable) return null;

  if (activePopover) {
    const sameTrigger =
      activePopover.element.dataset.triggerId ===
        marker.dataset.numberingTriggerId &&
      Boolean(marker.dataset.numberingTriggerId);
    activePopover.close(false);
    if (sameTrigger) return null;
  }

  const host = resolvePortalContainer(view.dom);
  if (!host) return null;

  const doc = marker.ownerDocument;
  const triggerId =
    marker.dataset.numberingTriggerId ||
    `np_${Math.random().toString(36).slice(2, 10)}`;
  marker.dataset.numberingTriggerId = triggerId;

  const popover = doc.createElement("div");
  popover.className = "kdoc-numbering-popover";
  popover.dataset.triggerId = triggerId;
  popover.setAttribute("data-kdoc-editor-portal", "");
  const theme = resolveTheme(view);
  if (theme) {
    popover.setAttribute("data-kdoc-editor-theme", theme);
  }
  if (view.dom.closest("[data-kdoc-editor-isolate-theme]")) {
    popover.setAttribute("data-kdoc-editor-isolate-theme", "");
  }
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", options.ariaLabel);

  let closed = false;
  const reposition = () => {
    if (closed) return;
    if (!marker.isConnected) {
      close(false);
      return;
    }
    const rect = marker.getBoundingClientRect();
    const vh =
      doc.defaultView?.innerHeight || doc.documentElement?.clientHeight || 0;
    if (vh > 0 && (rect.bottom < 0 || rect.top > vh)) {
      close(false);
      return;
    }
    positionKdocPopover(popover, marker, { minWidth: 224, maxWidth: 268 });
  };

  const onDocPointerDown = (event: PointerEvent) => {
    if (isEventInsideNode(event, popover) || isEventInsideNode(event, marker)) {
      return;
    }
    close(false);
  };

  const close = (restoreFocus: boolean) => {
    if (closed) return;
    closed = true;
    if (activePopover?.element === popover) {
      activePopover = null;
    }
    doc.removeEventListener("pointerdown", onDocPointerDown, true);
    doc.defaultView?.removeEventListener("resize", reposition);
    doc.removeEventListener("scroll", reposition, true);
    resetKdocPopoverPosition(popover);
    popover.remove();
    marker.setAttribute("aria-expanded", "false");
    if (restoreFocus) {
      if (marker.isConnected) {
        marker.focus();
      } else if (!view.isDestroyed) {
        view.focus();
      }
    }
  };

  const actionGroup = doc.createElement("div");
  actionGroup.className = "kdoc-numbering-actions";
  for (const action of options.actions) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = `kdoc-ui-btn kdoc-ui-btn--ghost kdoc-ui-btn--size-xs kdoc-numbering-action${
      action.danger ? " is-danger" : ""
    }`;
    btn.setAttribute("data-numbering-action", action.id);
    const labelSpan = doc.createElement("span");
    labelSpan.className = "kdoc-numbering-action-label";
    labelSpan.textContent = action.label;
    btn.append(labelSpan);
    if (action.hint) {
      const hintSpan = doc.createElement("span");
      hintSpan.className = "kdoc-numbering-action-hint";
      hintSpan.textContent = action.hint;
      btn.append(hintSpan);
    }
    btn.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      close(false);
      action.onSelect();
      if (!view.isDestroyed) {
        view.focus();
      }
    });
    actionGroup.append(btn);
  }
  popover.append(actionGroup);

  const divider = doc.createElement("div");
  divider.className = "kdoc-numbering-divider";
  divider.setAttribute("role", "separator");
  popover.append(divider);

  const form = doc.createElement("form");
  form.className = "kdoc-numbering-form";

  const formHeader = doc.createElement("div");
  formHeader.className = "kdoc-numbering-form-header";

  const inputId = `kdoc-num-input-${triggerId}`;
  const label = doc.createElement("label");
  label.className = "kdoc-ui-label";
  label.setAttribute("for", inputId);
  label.textContent = "修改编号值";

  const preview = doc.createElement("span");
  preview.className = "kdoc-numbering-preview";
  preview.setAttribute("data-numbering-preview", "");
  preview.textContent = options.previewNumber(options.initialNumber);
  formHeader.append(label, preview);

  const row = doc.createElement("div");
  row.className = "kdoc-numbering-input-row";

  const input = doc.createElement("input");
  input.id = inputId;
  input.type = "number";
  input.min = "1";
  input.max = String(options.maxNumber);
  input.step = "1";
  input.inputMode = "numeric";
  input.className = "kdoc-ui-input kdoc-numbering-input";
  input.value = String(options.initialNumber);
  input.setAttribute("data-numbering-input", "");

  const submitBtn = doc.createElement("button");
  submitBtn.type = "submit";
  submitBtn.className =
    "kdoc-ui-btn kdoc-ui-btn--primary kdoc-ui-btn--size-xs kdoc-numbering-submit";
  submitBtn.setAttribute("data-numbering-submit", "");
  submitBtn.textContent = "确认";

  row.append(input, submitBtn);

  const errorLine = doc.createElement("p");
  errorLine.className = "kdoc-numbering-error";
  errorLine.setAttribute("role", "alert");
  errorLine.hidden = true;

  const parseValue = (): number | null => {
    const raw = input.value.trim();
    if (!/^\d+$/.test(raw)) return null;
    const num = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(num) || num < 1 || num > options.maxNumber) {
      return null;
    }
    return num;
  };

  input.addEventListener("input", () => {
    const parsed = parseValue();
    if (parsed !== null) {
      preview.textContent = options.previewNumber(parsed);
      errorLine.hidden = true;
      errorLine.textContent = "";
      input.removeAttribute("aria-invalid");
    } else {
      preview.textContent = "—";
    }
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const parsed = parseValue();
    if (parsed === null) {
      errorLine.hidden = false;
      errorLine.textContent = "请输入大于等于 1 的整数";
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    close(false);
    options.onSubmitNumber(parsed);
    if (!view.isDestroyed) {
      view.focus();
    }
  });

  popover.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  });

  form.append(formHeader, row, errorLine);
  popover.append(form);
  host.append(popover);

  marker.setAttribute("aria-expanded", "true");
  const activeEl = getActiveElementInRoot(marker);
  if (activeEl && activeEl !== marker && view.dom.contains(activeEl)) {
    // Keep focus inside popover input below.
  }

  reposition();

  doc.addEventListener("pointerdown", onDocPointerDown, true);
  doc.defaultView?.addEventListener("resize", reposition);
  doc.addEventListener("scroll", reposition, true);

  input.focus();
  input.select();

  const mounted: MountedNumberingPopover = { element: popover, close };
  activePopover = mounted;
  return mounted;
}
