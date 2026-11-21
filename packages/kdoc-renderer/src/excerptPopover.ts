// ADR-055 §4 shared excerpt interaction layer.
//
// The renderer emits plain marker + popover markup; this module is the single
// first-party behaviour for every non-React surface (the published reader and
// the static export). Hover is only an enhancement for fine pointers; keyboard
// focus, click and tap are first-class entry points. Escape and an outside
// click close the layer and focus returns to the marker.
//
// Nothing here interprets content: it only toggles `hidden`/`aria-expanded` on
// the markup the shared renderer produced.

type OpenReason = "hover" | "focus" | "click";

const openedBy = new WeakMap<HTMLElement, OpenReason>();
const hovered = new WeakSet<HTMLElement>();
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
}

/** Coarse pointers get no hover enhancement: a tap must be the only opener. */
function coarsePointer(): boolean {
  const query = (globalThis as { matchMedia?: typeof matchMedia }).matchMedia;
  if (typeof query !== "function") return false;
  try {
    return query("(pointer: coarse)").matches;
  } catch {
    return false;
  }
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
      hovered.delete(wrapper);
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
    // Restoring focus must not immediately reopen the layer through focusin.
    restoringFocus = true;
    trigger.focus();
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
      } else if (reason === "hover" || (reason === "focus" && pointerOwned)) {
        // A pointer user who hovers, or whose tap opened the layer through a
        // late focusin, wants the click to keep the layer open.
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

  const onPointerOver = (event: Event): void => {
    if (coarsePointer()) return;
    const wrapper = wrapperOf(event.target);
    if (!within(wrapper)) return;
    hovered.add(wrapper);
    if (!isOpen(wrapper)) open(wrapper, "hover");
  };

  const onPointerOut = (event: Event): void => {
    if (coarsePointer()) return;
    const wrapper = wrapperOf(event.target);
    if (!within(wrapper)) return;
    const next = (event as MouseEvent).relatedTarget as Node | null;
    if (next && wrapper.contains(next)) return;
    hovered.delete(wrapper);
    if (wrapper.contains(owner.activeElement)) return;
    close(wrapper, false);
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
    if (hovered.has(wrapper)) return;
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

  owner.addEventListener("pointerdown", onPointerDown, true);
  owner.addEventListener("click", onClick);
  owner.addEventListener("mouseover", onPointerOver);
  owner.addEventListener("mouseout", onPointerOut);
  owner.addEventListener("focusin", onFocusIn);
  owner.addEventListener("focusout", onFocusOut);
  owner.addEventListener("keydown", onKeyDown);

  return () => {
    owner.removeEventListener("pointerdown", onPointerDown, true);
    owner.removeEventListener("click", onClick);
    owner.removeEventListener("mouseover", onPointerOver);
    owner.removeEventListener("mouseout", onPointerOut);
    owner.removeEventListener("focusin", onFocusIn);
    owner.removeEventListener("focusout", onFocusOut);
    owner.removeEventListener("keydown", onKeyDown);
    if (pointerReset !== undefined) view.clearTimeout(pointerReset);
  };
}
