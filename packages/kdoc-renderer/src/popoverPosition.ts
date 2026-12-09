// ADR-055 excerpt layer placement.
//
// The popover belongs to the marker visually but must never be clipped by the
// page viewport or grow the document's scroll height: a CSS `absolute` layer
// below an inline marker lands off-screen near the bottom of the window and
// makes the page taller. Every first-party surface (published reader, admin
// preview, editor node view) therefore switches the layer to `fixed`
// positioning and clamps it into the viewport, flipping above the marker when
// the space below cannot hold a usable layer.
//
// Pure geometry over the live marker rect: no content interpretation.

const MARGIN = 8;
const GAP = 6;
const MAX_WIDTH = 560;
const MAX_HEIGHT = 420;
const MIN_WIDTH = 220;
/** Below this the layer is considered unusable and flips above instead. */
const PREFERRED_MIN_HEIGHT = 200;

export interface PositionKdocPopoverOptions {
  minWidth?: number;
  maxWidth?: number;
}

/**
 * Place an open popover next to its marker inside the current viewport.
 * The caller is responsible for making the element visible first (`hidden`
 * must be false), because its own size participates in the clamp.
 */
export function positionKdocPopover(
  popover: HTMLElement,
  marker: HTMLElement,
  options: PositionKdocPopoverOptions = {},
): void {
  const view = popover.ownerDocument.defaultView;
  if (!view || popover.hidden) return;
  const rect = marker.getBoundingClientRect();
  const viewportWidth =
    view.innerWidth || popover.ownerDocument.documentElement?.clientWidth || 0;
  const viewportHeight =
    view.innerHeight ||
    popover.ownerDocument.documentElement?.clientHeight ||
    0;
  if (viewportWidth <= 0 || viewportHeight <= 0) return;

  const minWidth = options.minWidth ?? MIN_WIDTH;
  const maxWidth = options.maxWidth ?? MAX_WIDTH;
  const width = Math.max(
    Math.min(minWidth, viewportWidth - MARGIN * 2),
    Math.min(maxWidth, viewportWidth - MARGIN * 2),
  );
  const left = Math.min(
    Math.max(MARGIN, rect.left),
    Math.max(MARGIN, viewportWidth - width - MARGIN),
  );
  const below = viewportHeight - rect.bottom - GAP - MARGIN;
  const above = rect.top - GAP - MARGIN;
  const placeBelow = below >= PREFERRED_MIN_HEIGHT || below >= above;
  const available = placeBelow ? below : above;
  // Even a very short viewport must not force the layer outside the viewport:
  // `available` already accounts for the margins and the marker gap, so it is
  // the hard upper bound. Inner scrolling keeps a shorter layer usable.
  const maxHeight = Math.min(MAX_HEIGHT, Math.max(0, available));

  popover.style.position = "fixed";
  popover.style.left = `${Math.round(left)}px`;
  popover.style.width = `${Math.round(width)}px`;
  popover.style.maxHeight = `${Math.round(maxHeight)}px`;
  if (placeBelow) {
    popover.style.top = `${Math.round(rect.bottom + GAP)}px`;
    popover.style.bottom = "auto";
  } else {
    // `top` must be an explicit `auto`: the shared stylesheet declares a
    // class-level `top: calc(100% + gap)` for the inline flow, and clearing
    // the inline value would let that declaration win over `bottom`, pushing
    // the flipped layer below the viewport.
    popover.style.top = "auto";
    popover.style.bottom = `${Math.round(viewportHeight - rect.top + GAP)}px`;
  }
}

/** Drop the placement styles so a closed layer has no stale coordinates. */
export function resetKdocPopoverPosition(popover: HTMLElement): void {
  popover.style.position = "";
  popover.style.left = "";
  popover.style.top = "";
  popover.style.bottom = "";
  popover.style.width = "";
  popover.style.maxHeight = "";
}

/** True when a pointer target belongs to a popover layer (never close on the
 * layer's own scrollbar / inner scrolling). */
export function isInsideKdocPopover(target: EventTarget | null): boolean {
  const element =
    target && typeof (target as Element).closest === "function"
      ? (target as Element)
      : null;
  return Boolean(element?.closest(".kdoc-ref-popover"));
}

/**
 * Keep every open layer anchored after a page/container scroll or a viewport
 * resize. A layer whose marker has left the viewport is closed (focus and
 * aria stay in sync); everything else is re-measured instead of being closed,
 * so scrolling the page never swallows the excerpt actions.
 */
export function repositionOpenKdocPopovers(container: ParentNode): void {
  const document =
    (container as Node).nodeType === 9
      ? (container as Document)
      : container.ownerDocument;
  const view = document?.defaultView;
  if (!document || !view) return;
  const viewportHeight =
    view.innerHeight || document.documentElement?.clientHeight || 0;
  for (const wrapper of document.querySelectorAll<HTMLElement>(
    ".kdoc-ref-wrapper",
  )) {
    if (!container.contains(wrapper)) continue;
    const popover = wrapper.querySelector<HTMLElement>(".kdoc-ref-popover");
    const marker = wrapper.querySelector<HTMLElement>(".kdoc-ref-marker");
    if (!popover || !marker || popover.hidden) continue;
    const rect = marker.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > viewportHeight) {
      popover.hidden = true;
      marker.setAttribute("aria-expanded", "false");
      resetKdocPopoverPosition(popover);
      continue;
    }
    positionKdocPopover(popover, marker);
  }
}
