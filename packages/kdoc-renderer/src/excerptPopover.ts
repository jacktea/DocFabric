// ADR-055 §4 shared excerpt interaction layer.
//
// The renderer emits plain marker + popover markup; this module is the single
// first-party behaviour for every non-React surface (the published reader and
// the static export). Click, keyboard focus and tap are the only openers;
// hover stays a visual affordance so a pointer crossing the marker can never
// trap the layer open or close it while the user travels to its actions.
// Escape and an outside click close the layer and focus returns to the marker
// without scrolling the page.
//
// Nothing here interprets content: it toggles `hidden`/`aria-expanded` on the
// markup the shared renderer produced and keeps the floating layer inside the
// viewport.

import {
  isInsideKdocPopover,
  positionKdocPopover,
  repositionOpenKdocPopovers,
  resetKdocPopoverPosition,
} from "./popoverPosition.ts";

type OpenReason = "focus" | "click";

const openedBy = new WeakMap<HTMLElement, OpenReason>();
const MARKER = ".kdoc-ref-marker";
const POPOVER = ".kdoc-ref-popover";
const WRAPPER = ".kdoc-ref-wrapper";
const CLOSE = "[data-kdoc-ref-close]";

const elementOf = (target: EventTarget | null): Element | null =>
  target && typeof (target as Element).closest === "function"
    ? (target as Element)
    : null;

const wrapperOf = (target: EventTarget | null): HTMLElement | null =>
  elementOf(target)?.closest<HTMLElement>(WRAPPER) ?? null;

const triggerOf = (wrapper: Element): HTMLButtonElement | null =>
  wrapper.querySelector<HTMLButtonElement>(MARKER);

const popoverOf = (wrapper: Element): HTMLElement | null =>
  wrapper.querySelector<HTMLElement>(POPOVER);

function setOpen(wrapper: Element, open: boolean): void {
  const popover = popoverOf(wrapper);
  const trigger = triggerOf(wrapper);
  if (!popover || !trigger) return;
  popover.hidden = !open;
  trigger.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) positionKdocPopover(popover, trigger);
  else resetKdocPopoverPosition(popover);
}

/**
 * Attach the excerpt popover behaviour to one rendered container.
 * Returns the cleanup function (listeners are never left behind).
 */
export function attachExcerptPopovers(container: HTMLElement): () => void {
  const owner = container.ownerDocument;
  const view = owner.defaultView;
  if (!view) return () => {};

  const within = (wrapper: HTMLElement | null): wrapper is HTMLElement =>
    wrapper !== null && container.contains(wrapper);

  const closeAll = (except?: HTMLElement): void => {
    for (const wrapper of container.querySelectorAll<HTMLElement>(WRAPPER)) {
      if (wrapper === except) continue;
      if (!popoverOf(wrapper)?.hidden) setOpen(wrapper, false);
      openedBy.delete(wrapper);
    }
  };

  const open = (wrapper: HTMLElement, reason: OpenReason): void => {
    closeAll(wrapper);
    setOpen(wrapper, true);
    openedBy.set(wrapper, reason);
  };

  let restoringFocus = false;

  const close = (wrapper: HTMLElement, restoreFocus: boolean): void => {
    setOpen(wrapper, false);
    openedBy.delete(wrapper);
    if (!restoreFocus) return;
    const trigger = triggerOf(wrapper);
    if (!trigger) return;
    // Restoring focus must not reopen the layer through focusin, and must not
    // scroll the page back to the marker (the visible jump users report).
    restoringFocus = true;
    trigger.focus({ preventScroll: true });
    restoringFocus = false;
  };

  const isOpen = (wrapper: Element): boolean =>
    popoverOf(wrapper)?.hidden === false;

  let pointerActive = false;
  let pointerReset: number | undefined;

  const clearPointer = (): void => {
    pointerActive = false;
    if (pointerReset !== undefined) {
      view.clearTimeout(pointerReset);
      pointerReset = undefined;
    }
  };

  const onPointerDown = (): void => {
    pointerActive = true;
    if (pointerReset !== undefined) view.clearTimeout(pointerReset);
    // A pointer press focuses the marker before the click lands. Browsers do
    // not fire focusin in the same task as the click for touch: a tap focuses
    // after touchend and only then synthesizes the click, so the suppression
    // window has to span the whole gesture rather than one macrotask. The
    // click handler owns the toggle and clears the flag; the timer is only a
    // fallback for a canceled gesture.
    pointerReset = view.setTimeout(() => {
      pointerActive = false;
      pointerReset = undefined;
    }, 1500);
  };

  const onClick = (event: Event): void => {
    const pointerOwned = pointerActive;
    clearPointer();
    const closeButton = elementOf(event.target)?.closest(CLOSE);
    if (closeButton) {
      const wrapper = wrapperOf(closeButton);
      if (!within(wrapper)) return;
      event.preventDefault();
      close(wrapper, true);
      return;
    }
    const marker = elementOf(event.target)?.closest(MARKER);
    if (marker) {
      const wrapper = wrapperOf(marker);
      if (!within(wrapper)) return;
      const reason = openedBy.get(wrapper);
      if (!isOpen(wrapper)) {
        open(wrapper, "click");
      } else if (reason === "focus" && pointerOwned) {
        // A pointer user whose tap opened the layer through a late focusin
        // wants the click to keep the layer open.
        openedBy.set(wrapper, "click");
      } else {
        close(wrapper, false);
      }
      return;
    }
    // Clicks inside an open layer (e.g. "open original") keep it open.
    if (within(wrapperOf(event.target))) return;
    closeAll();
  };

  const onFocusIn = (event: Event): void => {
    if (pointerActive || restoringFocus) return;
    const wrapper = wrapperOf(event.target);
    if (!within(wrapper)) return;
    if (!isOpen(wrapper)) open(wrapper, "focus");
  };

  const onFocusOut = (event: FocusEvent): void => {
    const wrapper = wrapperOf(event.target);
    if (!within(wrapper)) return;
    const next = event.relatedTarget as Node | null;
    if (next && wrapper.contains(next)) return;
    close(wrapper, false);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    const openPopover = container.querySelector<HTMLElement>(
      `${WRAPPER} ${POPOVER}:not([hidden])`,
    );
    const wrapper = openPopover?.closest<HTMLElement>(WRAPPER) ?? null;
    if (!within(wrapper)) return;
    event.preventDefault();
    event.stopPropagation();
    close(wrapper, true);
  };

  // A fixed layer must stay anchored to its marker while the page or an inner
  // scroller moves; closing on every scroll would swallow the very actions the
  // layer exists for. Scrolling inside the layer itself is reading, not
  // navigation. A marker that leaves the viewport closes its layer.
  let frame: number | undefined;
  const reposition = (): void => {
    frame = undefined;
    repositionOpenKdocPopovers(container);
  };
  const onScroll = (event: Event): void => {
    if (isInsideKdocPopover(event.target)) return;
    if (frame !== undefined) return;
    if (typeof view.requestAnimationFrame === "function") {
      frame = view.requestAnimationFrame(reposition);
    } else {
      reposition();
    }
  };
  const onResize = (): void => repositionOpenKdocPopovers(container);

  owner.addEventListener("pointerdown", onPointerDown, true);
  owner.addEventListener("click", onClick);
  owner.addEventListener("focusin", onFocusIn);
  owner.addEventListener("focusout", onFocusOut);
  owner.addEventListener("keydown", onKeyDown);
  view.addEventListener("scroll", onScroll, true);
  view.addEventListener("resize", onResize);

  return () => {
    owner.removeEventListener("pointerdown", onPointerDown, true);
    owner.removeEventListener("click", onClick);
    owner.removeEventListener("focusin", onFocusIn);
    owner.removeEventListener("focusout", onFocusOut);
    owner.removeEventListener("keydown", onKeyDown);
    view.removeEventListener("scroll", onScroll, true);
    view.removeEventListener("resize", onResize);
    if (pointerReset !== undefined) view.clearTimeout(pointerReset);
    if (frame !== undefined && typeof view.cancelAnimationFrame === "function")
      view.cancelAnimationFrame(frame);
  };
}
