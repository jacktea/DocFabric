// P3-T041 reader interactions (ADR-058 §D6.2, spec §4.3).
//
// First-party progressive enhancement wired by ReaderLayout: the fold controls
// of the document tree, the TOC scrollspy, `#` heading anchors, the image
// lightbox and the Cmd/Ctrl+K quick-search palette. DOM only, no Node
// built-ins: the page is complete and readable before any of this runs.
import {
  readerMessages,
  uiLocaleOf,
  type ReaderMessages,
} from "./readerI18n.ts";
import {
  NAV_WIDTH_MAX,
  NAV_WIDTH_MIN,
  navPanelStorageKey,
  navWidthStorageKey,
} from "./navTree.ts";
import { buildSearchUrl } from "./search.ts";
import {
  QUICK_SEARCH_DEBOUNCE_MS,
  QUICK_SEARCH_MAX_QUERY,
  gatewayFailure,
  groupQuickItems,
  itemsFromSearchResponse,
  matchRanges,
  moveQuickSelection,
  orderQuickItems,
  parseQuickSearchIndex,
  quickSearchGatewayUrl,
  quickSearchHref,
  searchQuickIndex,
  searchResponseMode,
  suggestQuickItems,
  type QuickSearchConfig,
  type QuickSearchFailure,
  type QuickSearchItem,
} from "./quickSearch.ts";
import {
  cookieVisitorValue,
  ensureVisitorSession,
  submitFeedback,
  visitorCookie,
} from "./readerAnalytics.ts";
import {
  READER_QA_MAX_QUERY_CHARS,
  buildAskHistory,
  citationHref,
  citationKindLabel,
  clearQaSession,
  describeReaderQaHttpError,
  loadQaSession,
  parseReaderQaSseStream,
  parseRetryAfterSeconds,
  saveQaSession,
  trimQaMessages,
  type ReaderQaCitation,
  type ReaderQaConfig,
  type ReaderQaMessage,
} from "./readerQa.ts";

/** Distance below the sticky header where a heading starts to count. */
const SCROLLSPY_OFFSET = 24;
const TOAST_DURATION_MS = 1800;
const COPY_FEEDBACK_MS = 1800;
const FOCUS_OPTIONS: FocusOptions = { preventScroll: true };

const asElement = (node: unknown): Element | null => {
  if (!node || typeof node !== "object") return null;
  const candidate = node as Node;
  return candidate.nodeType === 1 ? (candidate as Element) : null;
};

const focusable = (node: Element | null): HTMLElement | null =>
  node && typeof (node as HTMLElement).focus === "function"
    ? (node as HTMLElement)
    : null;

const prefersReducedMotion = (view: Window | null): boolean =>
  Boolean(
    view &&
    typeof view.matchMedia === "function" &&
    view.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

// ---------------------------------------------------------------------------
// Shared dialog plumbing
// ---------------------------------------------------------------------------

/** One modal `<dialog>`: native showModal/close when available, page scroll
 * locked while open, focus handed back to the element that opened it. */
interface Modal {
  dialog: HTMLDialogElement;
  locked: boolean;
  opener: HTMLElement | null;
}

let scrollLocks = 0;

function lockScroll(doc: Document): void {
  scrollLocks += 1;
  if (scrollLocks === 1) doc.documentElement.style.overflow = "hidden";
}

function unlockScroll(doc: Document): void {
  if (scrollLocks === 0) return;
  scrollLocks -= 1;
  if (scrollLocks === 0) doc.documentElement.style.removeProperty("overflow");
}

const isModalOpen = (modal: Modal): boolean => modal.dialog.open;

function openModal(doc: Document, modal: Modal): void {
  modal.opener = focusable(doc.activeElement);
  if (!modal.locked) {
    lockScroll(doc);
    modal.locked = true;
  }
  if (typeof modal.dialog.showModal === "function") {
    if (!modal.dialog.open) modal.dialog.showModal();
  } else {
    modal.dialog.setAttribute("open", "");
  }
}

function closeModal(doc: Document, modal: Modal, restore: boolean): void {
  if (typeof modal.dialog.close === "function" && modal.dialog.open) {
    modal.dialog.close();
  }
  modal.dialog.removeAttribute("open");
  releaseModal(doc, modal, restore);
}

/** Idempotent teardown; also runs for a close that bypassed `closeModal`. */
function releaseModal(doc: Document, modal: Modal, restore: boolean): void {
  if (modal.locked) {
    unlockScroll(doc);
    modal.locked = false;
  }
  if (restore && modal.opener) restoreFocus(doc, modal.opener, null);
  modal.opener = null;
}

/** Focus `target` when it is still on the page; `fallback` is tried otherwise. */
function restoreFocus(
  doc: Document,
  target: Element | null,
  fallback: Element | null,
): void {
  const candidate = target && target.isConnected ? target : fallback;
  focusable(candidate)?.focus(FOCUS_OPTIONS);
}

let announceTimer = 0;

/** `role="status"` feedback for clipboard results and other short outcomes. */
function announce(doc: Document, message: string): void {
  const view = doc.defaultView;
  const toast = doc.querySelector<HTMLElement>("#reader-toast");
  if (!toast || !view) return;
  // The region stays in the accessibility tree (never display:none): some
  // screen readers skip a change made while the live region was hidden.
  toast.textContent = message;
  toast.classList.add("is-visible");
  view.clearTimeout(announceTimer);
  announceTimer = view.setTimeout(() => {
    toast.classList.remove("is-visible");
  }, TOAST_DURATION_MS);
}

/** Clipboard API first; the legacy selection copy covers plain-http origins. */
export async function copyText(doc: Document, text: string): Promise<boolean> {
  const clipboard = doc.defaultView?.navigator?.clipboard;
  if (clipboard && typeof clipboard.writeText === "function") {
    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy path.
    }
  }
  const area = doc.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.className = "reader-copy-fallback";
  doc.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = doc.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

// ---------------------------------------------------------------------------
// Document tree: a Folder only folds; a parent document opens AND folds
// ---------------------------------------------------------------------------

function setFolded(doc: Document, toggle: HTMLElement, folded: boolean): void {
  toggle.setAttribute("aria-expanded", folded ? "false" : "true");
  const panelId = toggle.getAttribute("aria-controls");
  const panel = panelId ? doc.getElementById(panelId) : null;
  if (!panel) return;
  if (folded) panel.setAttribute("hidden", "");
  else panel.removeAttribute("hidden");
}

const branchIdOf = (toggle: Element): string =>
  toggle.parentElement
    ? (toggle.parentElement
        .closest("[data-nav-node]")
        ?.getAttribute("data-nav-node") ?? "")
    : "";

/** Remember exactly what is folded now; an empty set clears the key. */
function persistNavCollapse(doc: Document, storageKey: string): void {
  const view = doc.defaultView;
  if (!view) return;
  const ids: string[] = [];
  for (const toggle of doc.querySelectorAll<HTMLElement>(
    '[data-nav-toggle][aria-expanded="false"]',
  )) {
    const id = branchIdOf(toggle);
    if (id && !ids.includes(id)) ids.push(id);
  }
  try {
    if (ids.length > 0) {
      view.sessionStorage.setItem(storageKey, JSON.stringify(ids));
    } else {
      view.sessionStorage.removeItem(storageKey);
    }
  } catch {
    // The tree already folded; only the memory of it is lost.
  }
}

/**
 * Fold controls of every document tree on the page. A control only toggles its
 * own subtree: it never navigates, and it keeps the focus (Safari does not move
 * focus to a button on click). The desktop sidebar and the mobile drawer show
 * the same tree, so both stay in step.
 */
export function mountNavToggles(doc: Document, storageKey: string): void {
  doc.addEventListener("click", (event) => {
    const toggle = asElement(event.target)?.closest<HTMLElement>(
      "[data-nav-toggle]",
    );
    if (!toggle) return;
    const nodeId = branchIdOf(toggle);
    const fold = toggle.getAttribute("aria-expanded") !== "false";
    if (nodeId) {
      for (const peer of doc.querySelectorAll<HTMLElement>(
        "[data-nav-toggle]",
      )) {
        if (branchIdOf(peer) === nodeId) setFolded(doc, peer, fold);
      }
    } else {
      setFolded(doc, toggle, fold);
    }
    persistNavCollapse(doc, storageKey);
    toggle.focus(FOCUS_OPTIONS);
  });
}

// ---------------------------------------------------------------------------
// Desktop sidebar layout (width drag + collapse)
// ---------------------------------------------------------------------------

export interface NavLayoutOptions {
  /** Site scope (`mountPrefix` or `/`) the preferences belong to. */
  scope: string;
  /** Shell Locale override; defaults to the page's `data-ui-locale`. */
  locale?: string | null;
  minWidth?: number;
  maxWidth?: number;
}

export interface NavLayoutController {
  width(): number;
  collapsed(): boolean;
  dispose(): void;
}

const NAV_RESIZE_STEP = 16;

/**
 * Desktop sidebar width drag, keyboard resize, double-click reset and the
 * header collapse toggle. Preferences are stored per Site in localStorage; the
 * inline head script has already applied them before the first paint, so this
 * only keeps the ARIA state and the live values in step.
 */
export function mountNavLayout(
  doc: Document,
  options: NavLayoutOptions,
): NavLayoutController | null {
  const view = doc.defaultView;
  const root = doc.documentElement;
  const sidebar = doc.getElementById("reader-nav");
  if (!view || !root || !sidebar) return null;

  const t = readerMessages(options.locale ?? uiLocaleOf(root));
  const resizer = doc.querySelector<HTMLElement>("[data-nav-resizer]");
  const panelToggle = doc.querySelector<HTMLElement>("[data-nav-panel-toggle]");
  const minWidth = options.minWidth ?? NAV_WIDTH_MIN;
  const maxWidth = options.maxWidth ?? NAV_WIDTH_MAX;
  const widthKey = navWidthStorageKey(options.scope);
  const panelKey = navPanelStorageKey(options.scope);

  const clamp = (value: number): number =>
    Math.min(maxWidth, Math.max(minWidth, Math.round(value)));

  const templateWidth = (): number => {
    const raw = view
      .getComputedStyle(root)
      .getPropertyValue("--sidebar-w")
      .trim();
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? Math.round(parsed) : 260;
  };
  const defaultWidth = clamp(templateWidth());

  const storedWidth = (): number | null => {
    try {
      const raw = view.localStorage.getItem(widthKey);
      const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10);
      return Number.isFinite(parsed) ? clamp(parsed) : null;
    } catch {
      return null;
    }
  };

  let width = storedWidth() ?? defaultWidth;

  const applyWidth = (): void => {
    root.style.setProperty("--reader-nav-w", `${width}px`);
    resizer?.setAttribute("aria-valuenow", String(width));
  };

  const persistWidth = (): void => {
    try {
      view.localStorage.setItem(widthKey, String(width));
    } catch {
      // Storage may be disabled; the in-page width still applies.
    }
  };

  const collapsed = (): boolean =>
    root.getAttribute("data-nav-collapsed") === "true";

  const applyCollapsed = (next: boolean, persist: boolean): void => {
    if (next) root.setAttribute("data-nav-collapsed", "true");
    else root.removeAttribute("data-nav-collapsed");
    if (panelToggle) {
      const label = next ? t.header.expandNav : t.header.collapseNav;
      panelToggle.setAttribute("aria-expanded", next ? "false" : "true");
      panelToggle.setAttribute("aria-label", label);
      panelToggle.setAttribute("title", label);
    }
    if (persist) {
      try {
        view.localStorage.setItem(panelKey, next ? "true" : "false");
      } catch {
        // Storage may be disabled; the in-page state still applies.
      }
    }
  };

  applyWidth();
  applyCollapsed(collapsed(), false);

  let drag: {
    pointerId: number;
    startX: number;
    startWidth: number;
  } | null = null;

  const endDrag = (persist: boolean): void => {
    if (!drag) return;
    drag = null;
    resizer?.removeAttribute("data-dragging");
    doc.body.style.userSelect = "";
    doc.body.style.cursor = "";
    view.removeEventListener("pointermove", onPointerMove);
    view.removeEventListener("pointerup", onPointerUp);
    view.removeEventListener("pointercancel", onPointerUp);
    if (persist) persistWidth();
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    width = clamp(drag.startWidth + (event.clientX - drag.startX));
    applyWidth();
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    endDrag(true);
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: width,
    };
    resizer?.setAttribute("data-dragging", "true");
    doc.body.style.userSelect = "none";
    doc.body.style.cursor = "col-resize";
    view.addEventListener("pointermove", onPointerMove);
    view.addEventListener("pointerup", onPointerUp);
    view.addEventListener("pointercancel", onPointerUp);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = width - NAV_RESIZE_STEP;
    else if (event.key === "ArrowRight") next = width + NAV_RESIZE_STEP;
    else if (event.key === "Home") next = minWidth;
    else if (event.key === "End") next = maxWidth;
    if (next === null) return;
    event.preventDefault();
    width = clamp(next);
    applyWidth();
    persistWidth();
  };

  const onDoubleClick = (): void => {
    width = defaultWidth;
    applyWidth();
    persistWidth();
  };

  const onPanelToggle = (event: MouseEvent): void => {
    const target = asElement(event.target)?.closest("[data-nav-panel-toggle]");
    if (!target) return;
    applyCollapsed(!collapsed(), true);
  };

  resizer?.addEventListener("pointerdown", onPointerDown);
  resizer?.addEventListener("keydown", onKeyDown);
  resizer?.addEventListener("dblclick", onDoubleClick);
  doc.addEventListener("click", onPanelToggle);

  return {
    width: () => width,
    collapsed,
    dispose: () => {
      endDrag(false);
      resizer?.removeEventListener("pointerdown", onPointerDown);
      resizer?.removeEventListener("keydown", onKeyDown);
      resizer?.removeEventListener("dblclick", onDoubleClick);
      doc.removeEventListener("click", onPanelToggle);
    },
  };
}

// ---------------------------------------------------------------------------
// TOC scrollspy
// ---------------------------------------------------------------------------

export interface ScrollspyController {
  /** Recompute the active section from the current scroll position. */
  update(): void;
  dispose(): void;
}

/**
 * Keep every TOC (the right-hand aside and the mobile drawer) in step with the
 * headings the reader is looking at. IntersectionObserver reports headings
 * crossing the activation line; the active one is then read from geometry, so
 * a short last section or a long multi-line heading is still tracked.
 */
export function mountScrollspy(doc: Document): ScrollspyController | null {
  const view = doc.defaultView;
  // ReaderLayout scrolls inside a shell below the fixed header; pages without
  // the shell (standalone embeds, old fixtures) keep window scrolling.
  const scroller = doc.querySelector<HTMLElement>("[data-reader-scroll]");
  const links = Array.from(
    doc.querySelectorAll<HTMLAnchorElement>("[data-toc-id]"),
  );
  if (!view || links.length === 0) return null;
  const headingOf = new Map<string, HTMLElement>();
  for (const link of links) {
    const id = link.getAttribute("data-toc-id") ?? "";
    if (!id || headingOf.has(id)) continue;
    const heading = doc.getElementById(id);
    if (heading) headingOf.set(id, heading);
  }
  const ids = [...headingOf.keys()];
  if (ids.length === 0) return null;

  const activationLine = (): number => {
    const header = doc.querySelector(".site-header");
    const bottom = header ? header.getBoundingClientRect().bottom : 0;
    return Math.max(0, bottom) + SCROLLSPY_OFFSET;
  };

  /** True when the page cannot scroll any further, so the last section counts
   * even if its heading never reached the activation line. */
  const atEnd = (): boolean => {
    if (scroller) {
      return (
        scroller.scrollHeight - scroller.clientHeight > 4 &&
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2
      );
    }
    const root = doc.documentElement;
    return (
      root.scrollHeight - view.innerHeight > 4 &&
      view.innerHeight + view.scrollY >= root.scrollHeight - 2
    );
  };

  /** The last heading whose top passed the line; at the very end of a
   * scrollable page the last section counts even if it never reached it. */
  const currentId = (): string | null => {
    const line = activationLine();
    let current: string | null = null;
    for (const id of ids) {
      const heading = headingOf.get(id);
      if (!heading) continue;
      if (heading.getBoundingClientRect().top > line) break;
      current = id;
    }
    if (current !== ids[ids.length - 1] && atEnd()) {
      return ids[ids.length - 1];
    }
    return current;
  };

  /** Keep the active row visible inside a scrolling TOC without moving the page. */
  const revealActive = (): void => {
    const aside = doc.querySelector<HTMLElement>(".sidebar-right.toc-aside");
    if (!aside || aside.scrollHeight <= aside.clientHeight) return;
    const link = aside.querySelector<HTMLElement>("[data-toc-id].is-active");
    if (!link) return;
    const row = link.getBoundingClientRect();
    const box = aside.getBoundingClientRect();
    if (row.top < box.top) aside.scrollTop -= box.top - row.top + 8;
    else if (row.bottom > box.bottom) {
      aside.scrollTop += row.bottom - box.bottom + 8;
    }
  };

  const render = (): void => {
    const active = currentId();
    for (const link of links) {
      const on = active !== null && link.getAttribute("data-toc-id") === active;
      link.classList.toggle("is-active", on);
      link.closest(".toc-item")?.classList.toggle("is-active", on);
      if (on) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
    revealActive();
  };

  let frame = 0;
  const schedule = (): void => {
    if (frame) return;
    frame = view.requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  };

  let observer: IntersectionObserver | null = null;
  const observe = (): void => {
    observer?.disconnect();
    observer = null;
    if (typeof view.IntersectionObserver !== "function") return;
    observer = new view.IntersectionObserver(schedule, {
      rootMargin: `-${Math.round(activationLine())}px 0px -40% 0px`,
      threshold: [0, 0.25, 0.5, 0.75, 1],
    });
    for (const heading of headingOf.values()) observer.observe(heading);
  };
  const onResize = (): void => {
    observe();
    schedule();
  };

  observe();
  // Without IntersectionObserver the scroll position itself drives the update.
  if (!observer) {
    view.addEventListener("scroll", schedule, { passive: true });
    scroller?.addEventListener("scroll", schedule, { passive: true });
  }
  view.addEventListener("resize", onResize);
  view.addEventListener("hashchange", schedule);
  view.addEventListener("load", schedule);
  schedule();
  return {
    update: render,
    dispose() {
      observer?.disconnect();
      view.removeEventListener("scroll", schedule);
      scroller?.removeEventListener("scroll", schedule);
      view.removeEventListener("resize", onResize);
      view.removeEventListener("hashchange", schedule);
      view.removeEventListener("load", schedule);
      if (frame) view.cancelAnimationFrame(frame);
    },
  };
}

// ---------------------------------------------------------------------------
// `#` heading anchor copy
// ---------------------------------------------------------------------------

const ANCHOR_HEADINGS = ".kdoc-body :is(h2, h3, h4)[id]";

/**
 * Put a `#` copy control next to every h2–h4 of the article body. The heading
 * text is wrapped so the control sits beside a wrapped title, and a centered
 * or right-aligned authored heading keeps its alignment.
 */
export function mountHeadingAnchors(
  doc: Document,
  locale?: string | null,
): void {
  const view = doc.defaultView;
  const main = doc.getElementById("reader-main");
  if (!view || !main) return;
  const t = readerMessages(locale ?? uiLocaleOf(doc.documentElement));
  for (const heading of main.querySelectorAll<HTMLElement>(ANCHOR_HEADINGS)) {
    if (heading.closest(".kdoc-ref-popover-body")) continue;
    if (heading.querySelector("[data-copy-anchor]")) continue;
    const text = (heading.textContent ?? "").trim();
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "anchor-copy-btn";
    button.setAttribute("data-copy-anchor", "");
    button.setAttribute(
      "aria-label",
      t.common.copyAnchorAria(text || heading.id),
    );
    const glyph = doc.createElement("span");
    glyph.className = "anchor-copy-glyph";
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = "#";
    button.appendChild(glyph);
    const wrapper = doc.createElement("span");
    wrapper.className = "kdoc-heading-text";
    while (heading.firstChild) wrapper.appendChild(heading.firstChild);
    heading.appendChild(wrapper);
    heading.appendChild(button);
    heading.classList.add("has-anchor");
    const align = heading.style.textAlign;
    heading.style.justifyContent =
      align === "center"
        ? "center"
        : align === "right" || align === "end"
          ? "flex-end"
          : "flex-start";
  }
  doc.addEventListener("click", async (event) => {
    const button = asElement(event.target)?.closest<HTMLElement>(
      "[data-copy-anchor]",
    );
    if (!button) return;
    const id = button.parentElement?.id;
    if (!id) return;
    const url = new URL(view.location.href);
    url.hash = id;
    const copied = await copyText(doc, url.href);
    announce(doc, copied ? t.common.anchorCopied : t.common.anchorCopyFailed);
    const glyph = button.querySelector<HTMLElement>(".anchor-copy-glyph");
    button.classList.toggle("copied", copied);
    if (glyph) glyph.textContent = copied ? "✓" : "#";
    view.setTimeout(() => {
      button.classList.remove("copied");
      if (glyph) glyph.textContent = "#";
    }, COPY_FEEDBACK_MS);
  });
}

// ---------------------------------------------------------------------------
// Image lightbox
// ---------------------------------------------------------------------------

const ZOOM_ICON_SVG = "http://www.w3.org/2000/svg";

function zoomIcon(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(ZOOM_ICON_SVG, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  const circle = doc.createElementNS(ZOOM_ICON_SVG, "circle");
  circle.setAttribute("cx", "7");
  circle.setAttribute("cy", "7");
  circle.setAttribute("r", "4.5");
  circle.setAttribute("stroke", "currentColor");
  circle.setAttribute("stroke-width", "1.4");
  const paths = ["m10.5 10.5 3 3", "M7 5v4", "M5 7h4"];
  svg.appendChild(circle);
  for (const d of paths) {
    const path = doc.createElementNS(ZOOM_ICON_SVG, "path");
    path.setAttribute("d", d);
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.4");
    path.setAttribute("stroke-linecap", "round");
    svg.appendChild(path);
  }
  return svg;
}

/** An authored icon-sized image (explicit tiny box) is decoration, not a figure. */
function isIconSized(image: HTMLImageElement): boolean {
  // The shared renderer writes an authored size as `width: Npx; height: Mpx`.
  const declared =
    /^\s*width:\s*(\d+)px\s*;\s*height:\s*(\d+)px\s*;?\s*$/i.exec(
      image.getAttribute("style") ?? "",
    );
  if (!declared) return false;
  return Number(declared[1]) <= 48 && Number(declared[2]) <= 48;
}

/**
 * Make every published body image a zoom trigger and open it in the `<dialog>`
 * lightbox with its AltText. Escape, the backdrop and the close button close
 * it and hand the focus back to the trigger that opened it.
 */
export function mountLightbox(doc: Document, locale?: string | null): void {
  const view = doc.defaultView;
  const main = doc.getElementById("reader-main");
  const dialog = doc.getElementById(
    "reader-lightbox",
  ) as HTMLDialogElement | null;
  if (!view || !main || !dialog) return;
  const t = readerMessages(locale ?? uiLocaleOf(doc.documentElement));
  for (const figure of main.querySelectorAll<HTMLElement>(
    "figure.kdoc-image, figure.kdoc-drawing",
  )) {
    if (figure.closest(".kdoc-ref-popover-body")) continue;
    const image = figure.querySelector<HTMLImageElement>(
      "img.kdoc-image-img, img.kdoc-drawing-img",
    );
    if (!image || figure.querySelector("[data-lightbox-open]")) continue;
    if (image.getAttribute("role") === "presentation" || isIconSized(image))
      continue;
    const isDrawing = figure.classList.contains("kdoc-drawing");
    const alt = (
      image.alt ||
      figure.querySelector("figcaption")?.textContent ||
      ""
    ).trim();
    const trigger = doc.createElement("button");
    trigger.type = "button";
    trigger.className = "reader-figure-trigger";
    trigger.setAttribute("data-lightbox-open", "");
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute(
      "aria-label",
      t.common.zoomImageAria(alt || (isDrawing ? "画板" : t.common.image)),
    );
    const hint = doc.createElement("span");
    hint.className = "reader-figure-zoom-hint";
    hint.setAttribute("aria-hidden", "true");
    hint.appendChild(zoomIcon(doc));
    hint.appendChild(doc.createTextNode(t.common.zoomHint));
    const imageHost = image.parentElement ?? figure;
    imageHost.insertBefore(trigger, image);
    trigger.appendChild(image);
    trigger.appendChild(hint);
  }

  const modal: Modal = { dialog, locked: false, opener: null };
  const stage = dialog.querySelector<HTMLElement>("[data-lightbox-stage]");
  const title = doc.getElementById("reader-lightbox-title");
  const caption = dialog.querySelector<HTMLElement>("[data-lightbox-caption]");
  if (!stage) return;

  const release = (): void => {
    // Drop the enlarged copy so the dialog never keeps the bytes decoded.
    stage.replaceChildren();
    const opener = modal.opener;
    releaseModal(doc, modal, false);
    restoreFocus(doc, opener, doc.querySelector("[data-lightbox-open]"));
  };
  // Covers every close path, including a `method="dialog"` submit.
  dialog.addEventListener("close", release);

  doc.addEventListener("click", (event) => {
    const target = asElement(event.target);
    if (!target) return;
    // Clicks on the ::backdrop are dispatched to the dialog element itself.
    if (target === dialog || target.closest("[data-lightbox-close]")) {
      closeModal(doc, modal, false);
      release();
      return;
    }
    const trigger = target.closest<HTMLElement>("[data-lightbox-open]");
    if (!trigger) return;
    const image = trigger.querySelector<HTMLImageElement>(
      "img.kdoc-image-img, img.kdoc-drawing-img",
    );
    if (!image) return;
    const alt = (
      image.alt ||
      trigger.closest("figure")?.querySelector("figcaption")?.textContent ||
      ""
    ).trim();
    openModal(doc, modal);
    if (title) title.textContent = alt || t.layout.lightboxTitle;
    if (caption) {
      caption.textContent = alt;
      if (alt) caption.removeAttribute("hidden");
      else caption.setAttribute("hidden", "");
    }
    const enlarged = doc.createElement("img");
    enlarged.className = image.classList.contains("kdoc-drawing-img")
      ? "reader-lightbox-image reader-lightbox-image--drawing"
      : "reader-lightbox-image";
    enlarged.alt = alt;
    enlarged.src = image.currentSrc || image.src;
    stage.replaceChildren(enlarged);
    focusable(dialog.querySelector("[data-lightbox-close]"))?.focus(
      FOCUS_OPTIONS,
    );
  });
  // Escape: take the cancel, then close through the shared path so the focus
  // is returned exactly once.
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeModal(doc, modal, false);
    release();
  });
}

// ---------------------------------------------------------------------------
// Cmd/Ctrl+K quick-search palette
// ---------------------------------------------------------------------------

export interface QuickSearchOptions {
  /** Network call; tests inject a fake gateway. */
  fetchImpl?: typeof fetch;
  /** Destination change; tests observe it instead of navigating. */
  navigate?: (href: string) => void;
  /** Same-document `#blockId` jump, e.g. the shared anchor reveal. */
  reveal?: (target: HTMLElement) => void;
  /** Re-login path of a restricted Site; tests observe it. */
  reload?: () => void;
  /** P9-T009: open the reader AI Q&A drawer, optionally seeding the query. */
  onAskAi?: (query: string) => void;
  /** Shell Locale override; defaults to the page's `data-ui-locale`. */
  locale?: string | null;
}

type PaletteState =
  QuickSearchFailure | "hint" | "loading" | "index-loading" | "empty";

/** Palette notices in the shell Locale of the page (data-ui-locale). */
const stateCopy = (
  t: ReaderMessages,
): Record<PaletteState, { title: string; description: string }> => ({
  "needs-login": {
    title: t.quickSearch.stateNeedsLoginTitle,
    description: t.quickSearch.stateNeedsLoginDesc,
  },
  forbidden: {
    title: t.quickSearch.stateForbiddenTitle,
    description: t.quickSearch.stateForbiddenDesc,
  },
  unavailable: {
    title: t.quickSearch.stateUnavailableTitle,
    description: t.quickSearch.stateUnavailableDesc,
  },
  loading: { title: t.quickSearch.stateLoadingTitle, description: "" },
  "index-loading": {
    title: t.quickSearch.stateIndexLoadingTitle,
    description: "",
  },
  hint: {
    title: t.quickSearch.stateHintTitle,
    description: t.quickSearch.stateHintDesc,
  },
  empty: {
    title: t.quickSearch.stateEmptyTitle,
    description: t.quickSearch.stateEmptyDesc,
  },
});

/** Text nodes plus `<mark>` for the matched ranges; never innerHTML. */
function appendHighlighted(
  doc: Document,
  parent: HTMLElement,
  text: string,
  query: string,
): void {
  const ranges = matchRanges(text, query);
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) {
      parent.appendChild(doc.createTextNode(text.slice(cursor, range.start)));
    }
    const mark = doc.createElement("mark");
    mark.textContent = text.slice(range.start, range.end);
    parent.appendChild(mark);
    cursor = range.end;
  }
  if (cursor < text.length) {
    parent.appendChild(doc.createTextNode(text.slice(cursor)));
  }
}

/** A text field keeps Cmd/Ctrl+K for itself and for the browser. */
const isEditable = (node: Element | null): boolean => {
  if (!node) return false;
  const tag = node.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if ((node as HTMLElement).isContentEditable) return true;
  return Boolean(
    node.closest("[contenteditable]:not([contenteditable='false'])"),
  );
};

/**
 * The palette: the header trigger and Cmd/Ctrl+K open it. A managed runtime
 * asks the same-origin gateway (a 401/403 answer becomes a notice, never a
 * row); static modes search the serialized Publication index. ↑/↓, Enter and
 * Esc work from the input, and closing hands the focus back.
 */
export function mountQuickSearch(
  doc: Document,
  config: QuickSearchConfig,
  options: QuickSearchOptions = {},
): void {
  const view = doc.defaultView;
  const dialog = doc.getElementById("quick-search") as HTMLDialogElement | null;
  const input = doc.querySelector<HTMLInputElement>(
    "[data-quick-search-input]",
  );
  const list = doc.querySelector<HTMLElement>("[data-quick-search-results]");
  const status = doc.querySelector<HTMLElement>("[data-quick-search-status]");
  const fullLink = doc.querySelector<HTMLAnchorElement>(
    "[data-quick-search-full]",
  );
  const askAiBtn = doc.querySelector<HTMLButtonElement>("[data-quick-ask-ai]");
  const modePill = doc.querySelector<HTMLElement>("[data-quick-search-mode]");
  if (!view || !dialog || !input || !list) return;
  const t = readerMessages(options.locale ?? uiLocaleOf(doc.documentElement));
  const labels = stateCopy(t);
  const fetchImpl =
    options.fetchImpl ??
    ((request: RequestInfo | URL, init?: RequestInit) =>
      view.fetch(request, init));
  const navigate =
    options.navigate ??
    ((href: string) => {
      view.location.assign(href);
    });
  const reveal =
    options.reveal ??
    ((target: HTMLElement) => {
      target.scrollIntoView?.({ block: "start" });
    });
  const reload =
    options.reload ??
    (() => {
      view.location.reload();
    });

  // The triggers only become palette controls once this script runs; without
  // it they stay plain links to the full search page.
  const triggers = Array.from(
    doc.querySelectorAll<HTMLElement>("[data-quick-search-open]"),
  );
  const syncTriggers = (): void => {
    for (const trigger of triggers) {
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-controls", dialog.id || "quick-search");
      trigger.setAttribute("aria-expanded", dialog.open ? "true" : "false");
    }
  };
  syncTriggers();
  input.setAttribute("aria-controls", list.id);
  input.setAttribute("aria-expanded", "false");
  if (fullLink) {
    if (config.searchUrl) fullLink.href = config.searchUrl;
    else fullLink.remove();
  }
  const syncAskAiLabel = (): void => {
    if (!askAiBtn) return;
    if (!config.qaEnabled || !options.onAskAi) {
      askAiBtn.hidden = true;
      return;
    }
    askAiBtn.hidden = false;
    const q = query();
    askAiBtn.textContent = q ? `向 AI 提问：“${q}”` : "向 AI 提问";
  };
  const setSearchModeLabel = (mode: "hybrid" | "keyword_fallback" | null) => {
    if (!modePill) return;
    if (!mode) {
      modePill.hidden = true;
      modePill.textContent = "";
      return;
    }
    modePill.hidden = false;
    modePill.textContent =
      mode === "hybrid" ? "混合语义检索" : "关键词回退检索";
  };

  const modal: Modal = { dialog, locked: false, opener: null };
  let items: QuickSearchItem[] = [];
  let active = 0;
  let timer = 0;
  let sequence = 0;
  let controller: AbortController | null = null;
  let indexPromise: Promise<QuickSearchItem[] | null> | null = null;

  const query = (): string =>
    input.value.trim().slice(0, QUICK_SEARCH_MAX_QUERY);
  syncAskAiLabel();
  setSearchModeLabel(null);

  /** The static index is fetched once per page and shared by every search. */
  const loadIndex = (): Promise<QuickSearchItem[] | null> => {
    if (!indexPromise) {
      indexPromise = (async (): Promise<QuickSearchItem[] | null> => {
        if (!config.indexUrl) return null;
        try {
          const response = await fetchImpl(config.indexUrl, {
            credentials: "same-origin",
          });
          if (response.status !== 200) return null;
          return parseQuickSearchIndex(await response.json());
        } catch {
          return null;
        }
      })();
    }
    return indexPromise;
  };

  const text = (className: string, value: string): HTMLElement => {
    const node = doc.createElement("span");
    node.className = className;
    node.textContent = value;
    return node;
  };

  const say = (message: string): void => {
    if (status) status.textContent = message;
  };

  /** The one action a state offers, if any. */
  const stateAction = (state: PaletteState): HTMLElement | null => {
    const q = query();
    if (state === "needs-login" || state === "unavailable") {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "quick-search-action";
      button.setAttribute(
        "data-quick-action",
        state === "needs-login" ? "reload" : "retry",
      );
      button.textContent = state === "needs-login" ? "重新登录" : "重试";
      return button;
    }
    if (state === "empty" && config.searchUrl && q) {
      const link = doc.createElement("a");
      link.className = "quick-search-action";
      link.setAttribute("data-quick-action", "full");
      link.href = buildSearchUrl(q, null, 0, null, null, config.mountPrefix);
      link.textContent = "在完整检索页中查看";
      return link;
    }
    return null;
  };

  const renderState = (state: PaletteState, q = ""): void => {
    items = [];
    // A message is not a list of options: drop the listbox role with the rows.
    list.removeAttribute("role");
    list.removeAttribute("aria-label");
    input.removeAttribute("aria-activedescendant");
    const copy = labels[state];
    const box = doc.createElement("div");
    box.className = "quick-search-message";
    box.setAttribute("data-quick-state", state);
    box.appendChild(text("quick-search-message-title", copy.title));
    const description =
      state === "empty" && q
        ? t.quickSearch.stateEmptyQuery(q)
        : copy.description;
    if (description)
      box.appendChild(text("quick-search-message-desc", description));
    const action = stateAction(state);
    if (action) box.appendChild(action);
    list.replaceChildren(box);
    say(copy.title);
  };

  const renderOption = (
    item: QuickSearchItem,
    index: number,
    q: string,
  ): HTMLElement => {
    const option = doc.createElement("div");
    option.className = "quick-search-option";
    option.id = `${list.id}-option-${index}`;
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", "false");
    option.setAttribute("data-quick-index", String(index));
    const title = doc.createElement("span");
    title.className = "quick-search-option-title";
    appendHighlighted(doc, title, item.title, q);
    const context = item.subtitle || t.quickSearch.groups[item.kind];
    // A row from another Locale than the one being read says so.
    const foreign =
      config.locale !== null &&
      item.locale !== "" &&
      item.locale !== config.locale;
    option.appendChild(title);
    option.appendChild(
      text(
        "quick-search-option-sub",
        foreign ? `${item.locale} · ${context}` : context,
      ),
    );
    return option;
  };

  const setActive = (index: number, scroll: boolean): void => {
    if (items.length === 0) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    active = ((index % items.length) + items.length) % items.length;
    for (const option of list.querySelectorAll<HTMLElement>(
      "[data-quick-index]",
    )) {
      option.setAttribute(
        "aria-selected",
        Number(option.getAttribute("data-quick-index")) === active
          ? "true"
          : "false",
      );
    }
    const option = doc.getElementById(`${list.id}-option-${active}`);
    if (option) {
      input.setAttribute("aria-activedescendant", option.id);
      if (scroll) option.scrollIntoView?.({ block: "nearest" });
    }
  };

  const renderResults = (q: string, announcement: string): void => {
    if (items.length === 0) {
      renderState("empty", q);
      return;
    }
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "搜索结果");
    const fragment = doc.createDocumentFragment();
    groupQuickItems(items, options.locale).forEach((group, groupIndex) => {
      const wrap = doc.createElement("div");
      wrap.setAttribute("role", "group");
      const labelId = `${list.id}-group-${groupIndex}`;
      wrap.setAttribute("aria-labelledby", labelId);
      const label = text("quick-search-group-label", group.label);
      label.id = labelId;
      wrap.appendChild(label);
      for (const row of group.rows) {
        wrap.appendChild(renderOption(row.item, row.index, q));
      }
      fragment.appendChild(wrap);
    });
    list.replaceChildren(fragment);
    if (active >= items.length) active = 0;
    setActive(active, false);
    say(announcement);
  };

  /** Nothing typed yet: the reading Locale's documents in nav order. */
  const showSuggestions = (): void => {
    setSearchModeLabel(null);
    syncAskAiLabel();
    const suggestions = suggestQuickItems(config.suggestions, config.locale);
    if (suggestions.length === 0) {
      renderState("hint");
      return;
    }
    items = suggestions;
    active = 0;
    renderResults("", `显示 ${items.length} 个快捷入口`);
  };

  /** Dismiss: pending work is cancelled and the focus returns to the opener. */
  const close = (restore = true): void => {
    view.clearTimeout(timer);
    timer = 0;
    sequence += 1;
    controller?.abort();
    controller = null;
    input.setAttribute("aria-expanded", "false");
    closeModal(doc, modal, restore);
    syncTriggers();
  };

  const askAi = (): void => {
    if (!config.qaEnabled || !options.onAskAi) return;
    const q = query();
    close(false);
    options.onAskAi(q);
  };
  askAiBtn?.addEventListener("click", askAi);

  const submitFullSearch = (): void => {
    const q = query();
    if (!config.searchUrl || !q) return;
    const href = buildSearchUrl(q, null, 0, null, null, config.mountPrefix);
    close();
    navigate(href);
  };

  const open = (): void => {
    if (dialog.open) {
      input.focus(FOCUS_OPTIONS);
      return;
    }
    openModal(doc, modal);
    sequence += 1;
    controller?.abort();
    controller = null;
    view.clearTimeout(timer);
    timer = 0;
    input.value = "";
    input.setAttribute("aria-expanded", "true");
    showSuggestions();
    syncTriggers();
    input.focus(FOCUS_OPTIONS);
  };

  /** Open one row: a same-document anchor is revealed in place. */
  const choose = (index: number): void => {
    const item = items[index];
    if (!item) return;
    const href = quickSearchHref(config, item);
    const target = new URL(href, view.location.href);
    const here =
      target.pathname === view.location.pathname &&
      target.search === view.location.search;
    let targetElement: HTMLElement | null = null;
    if (here && target.hash.length > 1) {
      try {
        targetElement = doc.getElementById(
          decodeURIComponent(target.hash.slice(1)),
        );
      } catch {
        targetElement = null;
      }
    }
    close();
    if (targetElement) {
      if (view.location.hash !== target.hash) view.location.hash = target.hash;
      reveal(targetElement);
      return;
    }
    navigate(href);
  };

  /** One search for the current query; a newer one or a close cancels it. */
  const run = async (): Promise<void> => {
    const q = query();
    if (!q) {
      showSuggestions();
      return;
    }
    const runId = (sequence += 1);
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    if (config.mode === "gateway") {
      if (!config.endpoint) {
        renderState("unavailable", q);
        return;
      }
      renderState("loading", q);
      try {
        const response = await fetchImpl(
          quickSearchGatewayUrl(config.endpoint, q),
          {
            credentials: "same-origin",
            headers: { accept: "application/json" },
            signal,
          },
        );
        if (runId !== sequence) return;
        // A denied answer is never turned into rows: it only picks the notice.
        const failure = gatewayFailure(response.status);
        if (failure) {
          setSearchModeLabel(null);
          renderState(failure, q);
          return;
        }
        const payload = await response.json();
        const hits = itemsFromSearchResponse(payload);
        if (runId !== sequence) return;
        setSearchModeLabel(searchResponseMode(payload));
        items = orderQuickItems(hits, config.locale);
        active = 0;
        renderResults(q, `找到 ${items.length} 条结果`);
      } catch {
        if (runId !== sequence) return;
        renderState("unavailable", q);
      }
      return;
    }
    if (!indexPromise) renderState("index-loading", q);
    const index = await loadIndex();
    if (runId !== sequence) return;
    if (!index) {
      // Let a later search or the retry action fetch the index again.
      indexPromise = null;
      renderState("unavailable", q);
      return;
    }
    items = searchQuickIndex(index, q, config.locale);
    active = 0;
    renderResults(q, `找到 ${items.length} 条结果`);
  };

  const schedule = (): void => {
    view.clearTimeout(timer);
    timer = view.setTimeout(() => {
      timer = 0;
      void run();
    }, QUICK_SEARCH_DEBOUNCE_MS);
  };

  // An IME commits a composition as a whole; pinyin keystrokes are not queries.
  input.addEventListener("input", (event) => {
    syncAskAiLabel();
    if ((event as InputEvent).isComposing) return;
    active = 0;
    schedule();
  });
  input.addEventListener("compositionend", () => {
    syncAskAiLabel();
    active = 0;
    schedule();
  });
  input.addEventListener("keydown", (event) => {
    // Enter that commits an IME candidate belongs to the composition.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(moveQuickSelection(active, 1, items.length), true);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(moveQuickSelection(active, -1, items.length), true);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (items.length > 0) choose(active);
      else submitFullSearch();
    } else if (event.key === "Escape") {
      // A `type="search"` input would spend Escape on clearing itself; the
      // palette owes the reader a close with focus restored (spec §4.3.1).
      event.preventDefault();
      close();
    }
  });

  // Clicking a row must not pull the focus out of the input.
  list.addEventListener("mousedown", (event) => {
    const target = asElement(event.target);
    if (target?.closest("[data-quick-index]")) event.preventDefault();
  });
  list.addEventListener("mouseover", (event) => {
    const option = asElement(event.target)?.closest<HTMLElement>(
      "[data-quick-index]",
    );
    if (option)
      setActive(Number(option.getAttribute("data-quick-index")), false);
  });
  list.addEventListener("click", (event) => {
    const target = asElement(event.target);
    const action = target?.closest<HTMLElement>("[data-quick-action]");
    if (action) {
      const kind = action.getAttribute("data-quick-action");
      if (kind === "reload") reload();
      else if (kind === "retry") void run();
      else close();
      return;
    }
    const option = target?.closest<HTMLElement>("[data-quick-index]");
    if (option) choose(Number(option.getAttribute("data-quick-index")));
  });

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  // Clicks on the ::backdrop are dispatched to the dialog element itself.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });
  doc
    .querySelector("[data-quick-search-close]")
    ?.addEventListener("click", () => close());
  // A close that bypassed `close()` (for example a `method="dialog"` submit)
  // must still release the page scroll and return the focus.
  dialog.addEventListener("close", () => {
    if (modal.locked || modal.opener) {
      releaseModal(doc, modal, true);
      syncTriggers();
    }
  });

  doc.addEventListener("click", (event) => {
    const trigger = asElement(event.target)?.closest<HTMLElement>(
      "[data-quick-search-open]",
    );
    if (!trigger) return;
    event.preventDefault();
    open();
  });
  doc.addEventListener("keydown", (event) => {
    if (
      event.key.toLowerCase() !== "k" ||
      !(event.metaKey || event.ctrlKey) ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    if (dialog.open) {
      event.preventDefault();
      close();
      return;
    }
    if (isEditable(asElement(event.target))) return;
    event.preventDefault();
    open();
  });
}

// ---------------------------------------------------------------------------
// P9-T009: Reader Grounded RAG Q&A drawer
// ---------------------------------------------------------------------------

export interface ReaderQaDrawerOptions {
  fetchImpl?: typeof fetch;
  navigate?: (href: string) => void;
  reveal?: (target: HTMLElement) => void;
  reload?: () => void;
  currentRoute?: string;
  /** Shell Locale override; defaults to the page's `data-ui-locale`. */
  locale?: string | null;
}

export interface ReaderQaController {
  open: (opener?: HTMLElement | null) => void;
  openWithQuery: (query: string, opener?: HTMLElement | null) => void;
  close: (restoreFocus?: boolean) => void;
}

export function mountReaderQaDrawer(
  doc: Document,
  config: ReaderQaConfig,
  options: ReaderQaDrawerOptions = {},
): ReaderQaController | null {
  const view = doc.defaultView;
  const drawer = doc.getElementById("reader-qa-drawer");
  const backdrop = doc.querySelector<HTMLElement>("[data-qa-backdrop]");
  const messagesEl = doc.querySelector<HTMLElement>("[data-qa-messages]");
  const form = doc.querySelector<HTMLFormElement>("[data-qa-form]");
  const input = doc.querySelector<HTMLTextAreaElement>("[data-qa-input]");
  const submitBtn = doc.querySelector<HTMLButtonElement>("[data-qa-submit]");
  const stopBtn = doc.querySelector<HTMLButtonElement>("[data-qa-stop]");
  const clearBtn = doc.querySelector<HTMLButtonElement>("[data-qa-clear]");
  const closeBtn = doc.querySelector<HTMLButtonElement>("[data-qa-close]");
  const statusEl = doc.querySelector<HTMLElement>("[data-qa-status]");
  if (!view || !drawer || !messagesEl || !form || !input) return null;

  const t = readerMessages(options.locale ?? uiLocaleOf(doc.documentElement));
  const fetchImpl =
    options.fetchImpl ??
    ((req: RequestInfo | URL, init?: RequestInit) => view.fetch(req, init));
  const navigate =
    options.navigate ??
    ((href: string) => {
      view.location.assign(href);
    });
  const reveal =
    options.reveal ??
    ((target: HTMLElement) => {
      target.scrollIntoView?.({ block: "start" });
    });
  const reload =
    options.reload ??
    (() => {
      view.location.reload();
    });

  const sessionStore = (() => {
    try {
      return view.sessionStorage;
    } catch {
      return null;
    }
  })();

  const visitorSession = ensureVisitorSession({
    cookieValue: cookieVisitorValue(doc.cookie),
    setCookie: (value) => {
      doc.cookie = visitorCookie(value, view.location.protocol === "https:");
    },
    sessionStore,
  });

  let messages: ReaderQaMessage[] = loadQaSession(sessionStore, config.scope);
  let opener: HTMLElement | null = null;
  let controller: AbortController | null = null;
  let streamingId: string | null = null;

  const triggers = Array.from(
    doc.querySelectorAll<HTMLElement>("[data-qa-open]"),
  );

  const syncOpenState = (isOpen: boolean): void => {
    doc.documentElement.classList.toggle("reader-qa-open", isOpen);
    for (const trigger of triggers) {
      trigger.setAttribute("aria-expanded", String(isOpen));
    }
    if (backdrop) {
      if (isOpen) backdrop.removeAttribute("hidden");
      else backdrop.setAttribute("hidden", "");
    }
    if (isOpen) drawer.removeAttribute("hidden");
    else drawer.setAttribute("hidden", "");
  };

  const syncStreamingUi = (): void => {
    const busy = streamingId !== null;
    if (submitBtn) submitBtn.disabled = busy;
    if (stopBtn) stopBtn.hidden = !busy;
    if (clearBtn) clearBtn.disabled = busy || messages.length === 0;
  };

  const say = (text: string): void => {
    if (statusEl) statusEl.textContent = text;
  };

  const persist = (): void => {
    messages = trimQaMessages(messages);
    saveQaSession(sessionStore, config.scope, messages);
  };

  const renderCitationCard = (citation: ReaderQaCitation): HTMLElement => {
    const href = citationHref(config.mountPrefix, citation);
    const card = doc.createElement(href ? "a" : "div");
    card.className = "reader-qa-citation";
    card.setAttribute("data-qa-citation", "");
    if (href && card instanceof view.HTMLAnchorElement) {
      card.href = href;
    }
    const top = doc.createElement("div");
    top.className = "reader-qa-citation-head";
    const badge = doc.createElement("span");
    badge.className = "reader-qa-citation-badge";
    badge.textContent = `[${citation.index}] ${citationKindLabel(
      citation.kind,
      options.locale,
    )}`;
    top.appendChild(badge);
    const title = doc.createElement("span");
    title.className = "reader-qa-citation-title";
    title.textContent = citation.title;
    top.appendChild(title);
    if (citation.blockId) {
      const anchor = doc.createElement("span");
      anchor.className = "reader-qa-citation-anchor";
      anchor.textContent = `#${citation.blockId}`;
      top.appendChild(anchor);
    }
    card.appendChild(top);
    if (citation.headingPath.length > 0) {
      const pathEl = doc.createElement("div");
      pathEl.className = "reader-qa-citation-path";
      pathEl.textContent = citation.headingPath.join(" › ");
      card.appendChild(pathEl);
    }
    if (citation.snippet) {
      const snippet = doc.createElement("p");
      snippet.className = "reader-qa-citation-snippet";
      snippet.textContent = citation.snippet;
      card.appendChild(snippet);
    }
    return card;
  };

  const submitMessageFeedback = async (
    msgId: string,
    helpful: boolean,
  ): Promise<void> => {
    const msg = messages.find((m) => m.id === msgId);
    if (!msg) return;
    const voteRoute =
      msg.citations?.find((c) => c.route)?.route || options.currentRoute || "/";
    const tally = await submitFeedback(
      { analyticsEndpoint: config.feedbackEndpoint },
      voteRoute,
      helpful,
      visitorSession,
      fetchImpl,
    );
    if (tally) {
      msg.feedback = helpful ? "helpful" : "not_helpful";
      persist();
      renderMessages();
      say(t.qa.feedbackRecorded);
    } else {
      announce(doc, t.qa.feedbackFailed);
    }
  };

  const renderMessages = (): void => {
    const frag = doc.createDocumentFragment();
    if (messages.length === 0) {
      const empty = doc.createElement("div");
      empty.className = "reader-qa-empty";
      empty.setAttribute("data-qa-empty", "");
      const heading = doc.createElement("p");
      heading.className = "reader-qa-empty-title";
      heading.textContent = t.qa.emptyTitle;
      const desc = doc.createElement("p");
      desc.className = "reader-qa-empty-desc";
      desc.textContent = t.qa.emptyDesc;
      empty.appendChild(heading);
      empty.appendChild(desc);
      frag.appendChild(empty);
      messagesEl.replaceChildren(frag);
      syncStreamingUi();
      return;
    }

    for (const msg of messages) {
      const item = doc.createElement("article");
      item.className = `reader-qa-msg reader-qa-msg-${msg.role}`;
      item.setAttribute("data-qa-msg-role", msg.role);
      item.setAttribute("data-qa-msg-id", msg.id);

      const roleLabel = doc.createElement("div");
      roleLabel.className = "reader-qa-msg-label";
      roleLabel.textContent =
        msg.role === "user" ? t.qa.labelUser : t.qa.labelAssistant;
      item.appendChild(roleLabel);

      if (msg.role === "assistant" && msg.finishReason === "grounded_refusal") {
        const refusalBadge = doc.createElement("div");
        refusalBadge.className = "reader-qa-refusal-badge";
        refusalBadge.setAttribute("data-qa-refusal", "true");
        refusalBadge.textContent = t.qa.refusal;
        item.appendChild(refusalBadge);
      }

      if (msg.error) {
        const errBox = doc.createElement("div");
        errBox.className = "reader-qa-error";
        errBox.setAttribute("role", "alert");
        errBox.setAttribute(
          "data-qa-error-status",
          String(msg.error.status ?? 503),
        );
        const errText = doc.createElement("p");
        errText.textContent = msg.error.message;
        errBox.appendChild(errText);
        if (msg.error.status === 401) {
          const loginBtn = doc.createElement("button");
          loginBtn.type = "button";
          loginBtn.className = "reader-qa-action-btn";
          loginBtn.setAttribute("data-qa-login", "");
          loginBtn.textContent = t.qa.loginAction;
          loginBtn.addEventListener("click", () => reload());
          errBox.appendChild(loginBtn);
        }
        item.appendChild(errBox);
      } else {
        const body = doc.createElement("div");
        body.className = "reader-qa-msg-body";
        body.textContent =
          msg.content || (streamingId === msg.id ? t.qa.searching : "");
        item.appendChild(body);
      }

      if (
        msg.role === "assistant" &&
        msg.citations &&
        msg.citations.length > 0
      ) {
        const citeWrap = doc.createElement("div");
        citeWrap.className = "reader-qa-citations";
        citeWrap.setAttribute("data-qa-citations", "");
        const citeLabel = doc.createElement("div");
        citeLabel.className = "reader-qa-citations-title";
        citeLabel.textContent = t.qa.citationsTitle(msg.citations.length);
        citeWrap.appendChild(citeLabel);
        for (const citation of msg.citations) {
          citeWrap.appendChild(renderCitationCard(citation));
        }
        item.appendChild(citeWrap);
      }

      if (
        msg.role === "assistant" &&
        !msg.error &&
        streamingId !== msg.id &&
        msg.finishReason &&
        msg.finishReason !== "grounded_refusal" &&
        msg.content.trim().length > 0
      ) {
        const fbBar = doc.createElement("div");
        fbBar.className = "reader-qa-feedback";
        fbBar.setAttribute("role", "group");
        fbBar.setAttribute("aria-label", t.qa.feedbackAria);
        const upBtn = doc.createElement("button");
        upBtn.type = "button";
        upBtn.className = "reader-qa-fb-btn";
        upBtn.setAttribute("data-qa-feedback", "helpful");
        upBtn.setAttribute("aria-pressed", String(msg.feedback === "helpful"));
        upBtn.textContent = t.qa.helpful;
        upBtn.addEventListener(
          "click",
          () => void submitMessageFeedback(msg.id, true),
        );
        const downBtn = doc.createElement("button");
        downBtn.type = "button";
        downBtn.className = "reader-qa-fb-btn";
        downBtn.setAttribute("data-qa-feedback", "not_helpful");
        downBtn.setAttribute(
          "aria-pressed",
          String(msg.feedback === "not_helpful"),
        );
        downBtn.textContent = t.qa.notHelpful;
        downBtn.addEventListener(
          "click",
          () => void submitMessageFeedback(msg.id, false),
        );
        fbBar.appendChild(upBtn);
        fbBar.appendChild(downBtn);
        item.appendChild(fbBar);
      }

      frag.appendChild(item);
    }

    messagesEl.replaceChildren(frag);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    syncStreamingUi();
  };

  const stopGeneration = (markCancelled = true): void => {
    if (!controller) return;
    controller.abort();
    controller = null;
    if (streamingId) {
      const target = messages.find((m) => m.id === streamingId);
      if (target && markCancelled) {
        target.finishReason = "cancelled";
        if (!target.content.trim()) {
          target.content = t.qa.stopped;
        }
      }
      streamingId = null;
      persist();
      renderMessages();
      say(t.qa.stoppedSay);
    }
  };

  const askQuestion = async (rawQuery: string): Promise<void> => {
    const queryText = rawQuery.trim().slice(0, READER_QA_MAX_QUERY_CHARS);
    if (!queryText) return;
    if (streamingId) stopGeneration(true);

    const history = buildAskHistory(messages);
    const userMsg: ReaderQaMessage = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: "user",
      content: queryText,
    };
    const assistantMsg: ReaderQaMessage = {
      id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: "assistant",
      content: "",
    };
    messages = trimQaMessages([...messages, userMsg, assistantMsg]);
    streamingId = assistantMsg.id;
    input.value = "";
    persist();
    renderMessages();
    say(t.qa.thinking);

    const reqController = new AbortController();
    controller = reqController;

    try {
      const response = await fetchImpl(config.askEndpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          accept:
            "text/event-stream, application/json, application/problem+json",
          "x-docfabric-anonymous-session": visitorSession,
        },
        body: JSON.stringify({
          query: queryText,
          history,
          locale: config.locale || undefined,
          anonymousSessionId: visitorSession,
        }),
        signal: reqController.signal,
      });

      if (!response.ok) {
        let code: string | undefined;
        try {
          const problem = (await response.json()) as { code?: unknown };
          if (typeof problem?.code === "string") code = problem.code;
        } catch {
          code = undefined;
        }
        const retryAfter = parseRetryAfterSeconds(
          response.headers.get("retry-after"),
        );
        assistantMsg.error = describeReaderQaHttpError(
          response.status,
          code,
          retryAfter,
          options.locale,
        );
        streamingId = null;
        controller = null;
        persist();
        renderMessages();
        say(assistantMsg.error.message);
        return;
      }

      if (!response.body) {
        assistantMsg.error = describeReaderQaHttpError(
          503,
          "AI_UNAVAILABLE",
          undefined,
          options.locale,
        );
        streamingId = null;
        controller = null;
        persist();
        renderMessages();
        say(assistantMsg.error.message);
        return;
      }

      await parseReaderQaSseStream(
        response.body,
        {
          onDelta: (chunk) => {
            assistantMsg.content += chunk;
            renderMessages();
          },
          onCitations: (citations) => {
            assistantMsg.citations = citations;
            renderMessages();
          },
          onDone: (finishReason) => {
            assistantMsg.finishReason = finishReason;
            streamingId = null;
            controller = null;
            persist();
            renderMessages();
            say(
              finishReason === "grounded_refusal"
                ? t.qa.refusedSay
                : t.qa.doneSay,
            );
          },
          onError: (err) => {
            assistantMsg.error = err;
            streamingId = null;
            controller = null;
            persist();
            renderMessages();
            say(err.message);
          },
        },
        reqController.signal,
      );
    } catch {
      if (reqController.signal.aborted) return;
      assistantMsg.error = describeReaderQaHttpError(
        503,
        "AI_UNAVAILABLE",
        undefined,
        options.locale,
      );
      streamingId = null;
      controller = null;
      persist();
      renderMessages();
      say(assistantMsg.error.message);
    }
  };

  const open = (trigger?: HTMLElement | null): void => {
    opener = trigger ?? focusable(doc.activeElement) ?? triggers[0] ?? null;
    syncOpenState(true);
    renderMessages();
    input.focus(FOCUS_OPTIONS);
  };

  const openWithQuery = (
    queryText: string,
    trigger?: HTMLElement | null,
  ): void => {
    open(trigger);
    const trimmed = queryText.trim();
    if (trimmed) {
      input.value = trimmed;
      void askQuestion(trimmed);
    }
  };

  const close = (restore = true): void => {
    stopGeneration(true);
    syncOpenState(false);
    if (restore) {
      restoreFocus(doc, opener, triggers[0] ?? null);
    }
    opener = null;
  };

  renderMessages();

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void askQuestion(input.value);
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void askQuestion(input.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    }
  });
  stopBtn?.addEventListener("click", () => stopGeneration(true));
  clearBtn?.addEventListener("click", () => {
    stopGeneration(false);
    messages = [];
    clearQaSession(sessionStore, config.scope);
    renderMessages();
    say(t.qa.cleared);
    input.focus(FOCUS_OPTIONS);
  });
  closeBtn?.addEventListener("click", () => close(true));
  backdrop?.addEventListener("click", () => close(true));

  messagesEl.addEventListener("click", (event) => {
    const link = asElement(event.target)?.closest<HTMLAnchorElement>(
      "a[data-qa-citation]",
    );
    if (!link) return;
    const href = link.getAttribute("href");
    if (!href) return;
    const target = new URL(href, view.location.href);
    const samePage =
      target.pathname === view.location.pathname &&
      target.search === view.location.search;
    if (samePage && target.hash.length > 1) {
      let targetEl: HTMLElement | null = null;
      try {
        targetEl = doc.getElementById(decodeURIComponent(target.hash.slice(1)));
      } catch {
        targetEl = null;
      }
      if (targetEl) {
        event.preventDefault();
        if (view.location.hash !== target.hash) {
          view.location.hash = target.hash;
        }
        reveal(targetEl);
        if (view.innerWidth <= 1023) {
          close(false);
        }
      }
    } else {
      event.preventDefault();
      navigate(href);
    }
  });

  doc.addEventListener("click", (event) => {
    const trigger = asElement(event.target)?.closest<HTMLElement>(
      "[data-qa-open]",
    );
    if (!trigger) return;
    event.preventDefault();
    if (drawer.getAttribute("hidden") === null) {
      close(true);
    } else {
      const prefill = trigger.getAttribute("data-qa-prefill");
      if (prefill) openWithQuery(prefill, trigger);
      else open(trigger);
    }
  });

  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (drawer.getAttribute("hidden") === null) {
      event.preventDefault();
      close(true);
    }
  });

  return { open, openWithQuery, close };
}
