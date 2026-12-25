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

/** Remember the tree's current offset; zero/empty clears the per-Site key. */
function persistNavScroll(doc: Document, storageKey: string): void {
  const view = doc.defaultView;
  const nav = doc.querySelector<HTMLElement>("[data-nav-scroll]");
  if (!view || !nav) return;
  try {
    if (nav.scrollTop > 0) {
      view.sessionStorage.setItem(
        storageKey,
        String(Math.round(nav.scrollTop)),
      );
    } else {
      view.sessionStorage.removeItem(storageKey);
    }
  } catch {
    // Storage may be disabled; the current page still works.
  }
}

/**
 * Keep the desktop tree's scroll offset across full page loads. The inline
 * restore script in ReaderLayout applies it before paint; this only writes the
 * value on scroll, on a tree link click and when the page goes away.
 */
export function mountNavScroll(doc: Document, storageKey: string): void {
  const view = doc.defaultView;
  const nav = doc.querySelector<HTMLElement>("[data-nav-scroll]");
  if (!view || !nav) return;
  let frame = 0;
  const save = (): void => {
    persistNavScroll(doc, storageKey);
  };
  const schedule = (): void => {
    if (frame) return;
    frame = view.requestAnimationFrame(() => {
      frame = 0;
      save();
    });
  };
  nav.addEventListener("scroll", schedule, { passive: true });
  view.addEventListener("pagehide", save);
  doc.addEventListener("click", (event) => {
    const link = asElement(event.target)?.closest("[data-nav-scroll] a[href]");
    if (link) save();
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
    const subheader = doc.querySelector(".doc-subheader");
    const headerBottom = header ? header.getBoundingClientRect().bottom : 0;
    const subheaderBottom = subheader
      ? subheader.getBoundingClientRect().bottom
      : 0;
    return Math.max(0, headerBottom, subheaderBottom) + SCROLLSPY_OFFSET;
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
  // Keep scroll updates wired on an inner scroll container even when
  // IntersectionObserver is present so short trailing sections trigger reliably.
  scroller?.addEventListener("scroll", schedule, { passive: true });
  // Without IntersectionObserver the window scroll position itself drives updates.
  if (!observer) {
    view.addEventListener("scroll", schedule, { passive: true });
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
// Copy page as Markdown (P3-T047)
// ---------------------------------------------------------------------------

const mountedCopyMarkdownDocs = new WeakSet<Document>();

export interface CopyMarkdownOptions {
  locale?: string | null;
  fetchImpl?: typeof fetch;
}

/**
 * Progressive enhancement for "Copy as Markdown" buttons on Document, FAQ, and
 * API pages. Reads the inline Markdown payload when present or fetches the
 * corresponding `.md` endpoint, writes to clipboard with legacy textarea
 * fallback, announces status via `aria-live="polite"`, and reveals the `.md`
 * link fallback if clipboard access fails.
 */
export function mountCopyMarkdown(
  doc: Document,
  optionsOrLocale?: string | null | CopyMarkdownOptions,
): void {
  if (mountedCopyMarkdownDocs.has(doc)) return;
  mountedCopyMarkdownDocs.add(doc);

  const view = doc.defaultView;
  if (!view) return;
  const opts: CopyMarkdownOptions =
    typeof optionsOrLocale === "string" || optionsOrLocale == null
      ? { locale: optionsOrLocale }
      : optionsOrLocale;
  const fetchImpl = opts.fetchImpl ?? view.fetch?.bind(view);
  const resetTimers = new WeakMap<HTMLElement, number>();

  doc.addEventListener("click", async (event) => {
    const button = asElement(event.target)?.closest<HTMLButtonElement>(
      "[data-copy-markdown]",
    );
    if (!button) return;

    const t = readerMessages(opts.locale ?? uiLocaleOf(doc.documentElement));
    const root = button.closest<HTMLElement>("[data-copy-markdown-root]");
    const labelEl = button.querySelector<HTMLElement>(
      "[data-copy-markdown-label]",
    );
    const statusEl = root?.querySelector<HTMLElement>(
      "[data-copy-markdown-status]",
    );
    const fallbackEl = root?.querySelector<HTMLElement>(
      "[data-copy-markdown-fallback]",
    );
    const copyLabel =
      button.getAttribute("data-copy-label") || t.document.copyMarkdown;
    const copiedLabel =
      button.getAttribute("data-copied-label") || t.document.copiedMarkdown;
    const failedLabel =
      button.getAttribute("data-failed-label") || t.document.copyMarkdownFailed;

    const existingTimer = resetTimers.get(button);
    if (existingTimer) view.clearTimeout(existingTimer);

    let markdownText: string | null = null;
    const inlineScript = root?.querySelector<HTMLScriptElement>(
      "[data-copy-markdown-text]",
    );
    if (inlineScript?.textContent) {
      try {
        const parsed = JSON.parse(inlineScript.textContent);
        if (typeof parsed === "string") {
          markdownText = parsed;
        }
      } catch {
        markdownText = null;
      }
    }

    if (markdownText === null) {
      const href = button.getAttribute("data-copy-markdown-href");
      if (href && typeof fetchImpl === "function") {
        try {
          const response = await fetchImpl(href, {
            credentials: "same-origin",
            headers: { accept: "text/markdown, text/plain" },
          });
          if (response.ok) {
            markdownText = await response.text();
          }
        } catch {
          markdownText = null;
        }
      }
    }

    const copied =
      markdownText !== null ? await copyText(doc, markdownText) : false;

    if (copied) {
      button.classList.add("is-copied");
      button.classList.remove("is-error");
      if (labelEl) labelEl.textContent = copiedLabel;
      if (statusEl) statusEl.textContent = copiedLabel;
      if (fallbackEl) fallbackEl.setAttribute("hidden", "");
      announce(doc, copiedLabel);
    } else {
      button.classList.remove("is-copied");
      button.classList.add("is-error");
      if (labelEl) labelEl.textContent = copyLabel;
      if (statusEl) statusEl.textContent = failedLabel;
      if (fallbackEl) fallbackEl.removeAttribute("hidden");
      announce(doc, failedLabel);
    }

    const timer = view.setTimeout(() => {
      button.classList.remove("is-copied", "is-error");
      if (labelEl) labelEl.textContent = copyLabel;
    }, COPY_FEEDBACK_MS);
    resetTimers.set(button, timer);
  });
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

// ---------------------------------------------------------------------------
// Gallery geometry, icons and breadcrumbs (mdreader imageViewer parity)
// ---------------------------------------------------------------------------

interface GalleryEntry {
  src: string;
  alt: string;
  drawing: boolean;
  trigger: HTMLElement;
  figure: HTMLElement;
}

interface GalleryRect {
  width: number;
  height: number;
  x: number;
  y: number;
}

interface GalleryHeading {
  level: number;
  id: string;
  text: string;
}

const GALLERY_SCALE_MIN = 0.5;
const GALLERY_SCALE_MAX = 8;
/** The fitted copy leaves this share of the viewport as breathing room. */
const GALLERY_VIEWPORT_RATIO = 0.9;
const GALLERY_IDLE_MS = 2000;
/** Zoom factor of the +/− buttons; the wheel applies a third of it. */
const GALLERY_ZOOM_STEP = 0.3;

/** `node` follows `heading` in document order (DOM DOCUMENT_POSITION_FOLLOWING;
 * the numeric constant avoids the `Node` global, which test DOMs lack). */
const POSITION_FOLLOWING = 4;

/** Headings before `node` in document order; only anchored ones are usable. */
function collectHeadingsBefore(
  root: ParentNode,
  node: Element,
): GalleryHeading[] {
  const headings = root.querySelectorAll("h1, h2, h3, h4, h5, h6");
  const found: GalleryHeading[] = [];
  for (const heading of headings) {
    if (!(heading.compareDocumentPosition(node) & POSITION_FOLLOWING)) continue;
    const id = heading.id;
    // The anchor-copy control inside the heading is chrome, not title text.
    const clone = heading.cloneNode(true) as Element;
    for (const control of clone.querySelectorAll("[data-copy-anchor]"))
      control.remove();
    const text = (clone.textContent ?? "").trim();
    if (id && text)
      found.push({ level: Number(heading.tagName.charAt(1)), id, text });
  }
  return found;
}

/** The breadcrumb chain: every level keeps its nearest heading before the
 * image; a heading of at least that level resets the tail. */
function buildHeadingChain(headings: GalleryHeading[]): GalleryHeading[] {
  const chain: GalleryHeading[] = [];
  for (const heading of headings) {
    while (chain.length > 0 && chain[chain.length - 1].level >= heading.level)
      chain.pop();
    chain.push(heading);
  }
  return chain;
}

/** Natural size when it fits the viewport, else scaled down to fill it. */
function fitRect(view: Window, width: number, height: number): GalleryRect {
  const budgetW = view.innerWidth * GALLERY_VIEWPORT_RATIO;
  const budgetH = view.innerHeight * GALLERY_VIEWPORT_RATIO;
  let w = width > 0 ? width : budgetW;
  let h = height > 0 ? height : budgetH;
  const ratio = w / h;
  if (w > budgetW || h > budgetH) {
    w = budgetW;
    h = w / ratio;
    if (h > budgetH) {
      h = budgetH;
      w = h * ratio;
    }
  }
  return {
    width: w,
    height: h,
    x: (view.innerWidth - w) / 2,
    y: (view.innerHeight - h) / 2,
  };
}

/** The 1:1 rectangle: natural pixels, centered; overflow pans and zooms. */
function actualRect(view: Window, width: number, height: number): GalleryRect {
  if (width <= 0 || height <= 0) return fitRect(view, width, height);
  return {
    width,
    height,
    x: (view.innerWidth - width) / 2,
    y: (view.innerHeight - height) / 2,
  };
}

/** 24×24 stroke icons for the gallery chrome; the figure hint keeps its 16px one. */
const GALLERY_ICONS: Record<string, string[]> = {
  close: ["M6 6l12 12", "M18 6 6 18"],
  prev: ["m14.5 5.5-6.5 6.5 6.5 6.5"],
  next: ["m9.5 5.5 6.5 6.5-6.5 6.5"],
  "zoom-in": [
    "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13Z",
    "m15.5 15.5 4.5 4.5",
    "M10.5 7.5v6",
    "M7.5 10.5h6",
  ],
  "zoom-out": [
    "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13Z",
    "m15.5 15.5 4.5 4.5",
    "M7.5 10.5h6",
  ],
  fit: [
    "M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9",
    "M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9",
    "M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15",
    "M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15",
  ],
  rotate: ["M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8", "M21 3v5h-5"],
  broken: [
    "M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5v-11Z",
    "m4 16 4.5-4.5 4 4",
    "m14.5 13.5 1.5-1.5 4 4",
    "M14.5 9.5h.01",
  ],
};

function galleryIcon(doc: Document, name: string, size = 18): SVGSVGElement {
  const svg = doc.createElementNS(ZOOM_ICON_SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  for (const d of GALLERY_ICONS[name] ?? []) {
    const path = doc.createElementNS(ZOOM_ICON_SVG, "path");
    path.setAttribute("d", d);
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.6");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
  }
  return svg;
}

export interface LightboxOptions {
  /** Chrome idle timeout before it fades, in ms; tests shorten it. 0 keeps
   * the chrome permanently visible. */
  idleMs?: number;
}

/**
 * Make every published body image a zoom trigger and open the fullscreen
 * gallery: all images of the page form one filmstrip with prev/next (buttons,
 * thumbnail strip, ←/→ keys), pan by drag, wheel/button zoom, 90° rotation,
 * a heading breadcrumb and AltText captions. Escape, the stage background and
 * the close button close it and hand the focus back to the opening trigger.
 * The chrome fades away after `idleMs` without input and comes back on any
 * pointer, wheel or key activity.
 */
export function mountLightbox(
  doc: Document,
  locale?: string | null,
  options: LightboxOptions = {},
): void {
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

  const stage = dialog.querySelector<HTMLElement>("[data-lightbox-stage]");
  const title = doc.getElementById("reader-lightbox-title");
  const caption = dialog.querySelector<HTMLElement>("[data-lightbox-caption]");
  if (!stage) return;

  // One gallery per dialog: a remount only wraps figures the first pass
  // missed, every listener and piece of chrome is wired exactly once.
  if (dialog.hasAttribute("data-lightbox-wired")) return;
  dialog.setAttribute("data-lightbox-wired", "");

  const modal: Modal = { dialog, locked: false, opener: null };
  const closeButton = dialog.querySelector<HTMLElement>(
    "[data-lightbox-close]",
  );
  const chromeHost = dialog.querySelector(".reader-lightbox-panel") ?? dialog;
  const idleMs = options.idleMs ?? GALLERY_IDLE_MS;

  // ---- chrome, built once (the dialog markup stays thin) ----
  const crumbs = doc.createElement("nav");
  crumbs.className = "reader-lightbox-breadcrumb";
  crumbs.setAttribute("data-lightbox-breadcrumb", "");
  crumbs.setAttribute("aria-label", t.layout.lightboxBreadcrumb);
  crumbs.setAttribute("hidden", "");
  const thumbs = doc.createElement("div");
  thumbs.className = "reader-lightbox-thumbs";
  thumbs.setAttribute("data-lightbox-thumbs", "");
  thumbs.setAttribute("aria-label", t.layout.lightboxThumbs);
  thumbs.setAttribute("hidden", "");
  const controls = doc.createElement("div");
  controls.className = "reader-lightbox-controls";
  controls.setAttribute("data-lightbox-controls", "");
  const chromeButton = (
    attribute: string,
    label: string,
    icon: string,
  ): HTMLButtonElement => {
    const button = doc.createElement("button");
    button.type = "button";
    button.setAttribute(`data-lightbox-${attribute}`, "");
    button.setAttribute("aria-label", label);
    button.appendChild(galleryIcon(doc, icon));
    return button;
  };
  const separator = (): HTMLElement => {
    const span = doc.createElement("span");
    span.className = "reader-lightbox-sep";
    span.setAttribute("aria-hidden", "true");
    return span;
  };
  const fitButton = chromeButton("fit", t.layout.lightboxFit, "fit");
  const zoomOutButton = chromeButton(
    "zoom-out",
    t.layout.lightboxZoomOut,
    "zoom-out",
  );
  const scaleLabel = doc.createElement("button");
  scaleLabel.type = "button";
  scaleLabel.className = "reader-lightbox-scale";
  scaleLabel.setAttribute("data-lightbox-scale", "");
  scaleLabel.setAttribute("aria-label", `100% — ${t.layout.lightboxFit}`);
  scaleLabel.textContent = "100%";
  const zoomInButton = chromeButton(
    "zoom-in",
    t.layout.lightboxZoomIn,
    "zoom-in",
  );
  const actualButton = doc.createElement("button");
  actualButton.type = "button";
  actualButton.className = "reader-lightbox-actual";
  actualButton.setAttribute("data-lightbox-actual", "");
  // Same axe rule: the visible "1:1" must be part of the accessible name.
  actualButton.setAttribute("aria-label", `1:1 ${t.layout.lightboxActual}`);
  actualButton.textContent = "1:1";
  const prevButton = chromeButton("prev", t.layout.lightboxPrev, "prev");
  const counter = doc.createElement("span");
  counter.className = "reader-lightbox-counter";
  counter.setAttribute("data-lightbox-counter", "");
  counter.textContent = "1 / 1";
  const nextButton = chromeButton("next", t.layout.lightboxNext, "next");
  const rotateButton = chromeButton(
    "rotate",
    t.layout.lightboxRotate,
    "rotate",
  );
  controls.append(
    fitButton,
    zoomOutButton,
    scaleLabel,
    zoomInButton,
    actualButton,
    separator(),
    prevButton,
    counter,
    nextButton,
    separator(),
    rotateButton,
  );
  chromeHost.append(crumbs, thumbs, controls);

  // ---- gallery state ----
  const state = {
    images: [] as GalleryEntry[],
    index: 0,
    base: { width: 0, height: 0, x: 0, y: 0 } as GalleryRect,
    scale: 1,
    rotation: 0,
    tx: 0,
    ty: 0,
  };
  let galleryImage: HTMLImageElement | null = null;
  let idleTimer = 0;
  let resizeTimer = 0;
  let panPointer: number | null = null;
  let panLast: { x: number; y: number } | null = null;
  /** What the active press started on: a pan that leaves the image must not
   * register afterwards as a click on the stage background. */
  let pressOnImage = false;

  const wake = (): void => {
    dialog.classList.remove("reader-lightbox--idle");
    if (idleTimer) view.clearTimeout(idleTimer);
    idleTimer =
      dialog.open && idleMs > 0
        ? view.setTimeout(() => {
            idleTimer = 0;
            dialog.classList.add("reader-lightbox--idle");
          }, idleMs)
        : 0;
  };

  const naturalSize = (): { width: number; height: number } => ({
    width: galleryImage?.naturalWidth ?? 0,
    height: galleryImage?.naturalHeight ?? 0,
  });

  const applyTransform = (): void => {
    if (!galleryImage) return;
    galleryImage.style.left = `${state.base.x}px`;
    galleryImage.style.top = `${state.base.y}px`;
    galleryImage.style.width = `${state.base.width}px`;
    galleryImage.style.height = `${state.base.height}px`;
    galleryImage.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale}) rotate(${state.rotation}deg)`;
    // The accessible name must contain the visible "100%" (axe
    // label-content-name-mismatch), so the label carries the readout too.
    const percent = Math.round(state.scale * 100);
    scaleLabel.textContent = `${percent}%`;
    scaleLabel.setAttribute(
      "aria-label",
      `${percent}% — ${t.layout.lightboxFit}`,
    );
  };

  /** Fit or 1:1: a fresh base rectangle with an identity transform. */
  const transformTo = (rect: GalleryRect): void => {
    state.base = rect;
    state.scale = 1;
    state.rotation = 0;
    state.tx = 0;
    state.ty = 0;
    applyTransform();
  };

  const fitView = (): void => {
    const size = naturalSize();
    transformTo(fitRect(view, size.width, size.height));
  };

  const actualSize = (): void => {
    const size = naturalSize();
    transformTo(actualRect(view, size.width, size.height));
  };

  /** Keep the point under `clientX/Y` fixed while scaling by `factor`; both
   * scale and rotation act on the image center, so the center never moves. */
  const zoomAt = (clientX: number, clientY: number, factor: number): void => {
    const next = Math.min(
      GALLERY_SCALE_MAX,
      Math.max(GALLERY_SCALE_MIN, state.scale * factor),
    );
    if (next === state.scale) return;
    const carry = 1 - next / state.scale;
    const centerX = state.base.x + state.base.width / 2 + state.tx;
    const centerY = state.base.y + state.base.height / 2 + state.ty;
    state.tx += (clientX - centerX) * carry;
    state.ty += (clientY - centerY) * carry;
    state.scale = next;
    applyTransform();
  };

  const zoomStep = (zoomIn: boolean): void => {
    const rect = stage.getBoundingClientRect();
    zoomAt(
      rect.width > 0 ? rect.left + rect.width / 2 : view.innerWidth / 2,
      rect.height > 0 ? rect.top + rect.height / 2 : view.innerHeight / 2,
      Math.exp(zoomIn ? GALLERY_ZOOM_STEP : -GALLERY_ZOOM_STEP),
    );
    wake();
  };

  const collectGalleryImages = (): GalleryEntry[] =>
    [...main.querySelectorAll<HTMLElement>("[data-lightbox-open]")].flatMap(
      (trigger) => {
        const image = trigger.querySelector<HTMLImageElement>(
          "img.kdoc-image-img, img.kdoc-drawing-img",
        );
        if (!image) return [];
        return [
          {
            src: image.currentSrc || image.src,
            alt: (
              image.alt ||
              trigger.closest("figure")?.querySelector("figcaption")
                ?.textContent ||
              ""
            ).trim(),
            drawing: image.classList.contains("kdoc-drawing-img"),
            trigger,
            figure: trigger.closest("figure") ?? trigger,
          },
        ];
      },
    );

  const updateBreadcrumb = (): void => {
    const entry = state.images[state.index];
    const chain = entry
      ? buildHeadingChain(collectHeadingsBefore(main, entry.figure))
      : [];
    crumbs.replaceChildren();
    if (!chain.length) {
      crumbs.setAttribute("hidden", "");
      return;
    }
    chain.forEach((item, index) => {
      if (index > 0) {
        const sep = doc.createElement("span");
        sep.className = "reader-lightbox-breadcrumb-sep";
        sep.setAttribute("aria-hidden", "true");
        sep.textContent = "›";
        crumbs.appendChild(sep);
      }
      const crumb = doc.createElement("button");
      crumb.type = "button";
      crumb.setAttribute("data-lightbox-crumb", item.id);
      crumb.setAttribute("title", item.text);
      crumb.setAttribute("aria-label", t.layout.lightboxCrumbAria(item.text));
      crumb.textContent = item.text;
      crumbs.appendChild(crumb);
    });
    crumbs.removeAttribute("hidden");
  };

  const updateChrome = (): void => {
    const total = state.images.length;
    counter.textContent = `${state.index + 1} / ${total}`;
    prevButton.toggleAttribute("disabled", state.index <= 0);
    nextButton.toggleAttribute("disabled", state.index >= total - 1);
    if (total > 1) {
      thumbs.removeAttribute("hidden");
      [...thumbs.children].forEach((thumb, index) => {
        const current = index === state.index;
        thumb.classList.toggle("is-current", current);
        if (current) thumb.setAttribute("aria-current", "true");
        else thumb.removeAttribute("aria-current");
      });
      const current = thumbs.children[state.index];
      if (current && typeof current.scrollIntoView === "function")
        current.scrollIntoView({ behavior: "smooth", inline: "center" });
    } else {
      thumbs.setAttribute("hidden", "");
    }
    updateBreadcrumb();
  };

  const buildThumbs = (): void => {
    thumbs.replaceChildren();
    state.images.forEach((entry, index) => {
      const thumb = doc.createElement("button");
      thumb.type = "button";
      thumb.className = "reader-lightbox-thumb";
      thumb.setAttribute("data-lightbox-thumb", String(index));
      thumb.setAttribute(
        "aria-label",
        t.layout.lightboxThumbLabel(index + 1, entry.alt || t.common.image),
      );
      const preview = doc.createElement("img");
      preview.alt = "";
      preview.loading = "lazy";
      preview.draggable = false;
      preview.src = entry.src;
      preview.addEventListener("error", () => {
        thumb.classList.add("is-broken");
        thumb.replaceChildren(galleryIcon(doc, "broken", 20));
      });
      thumb.appendChild(preview);
      thumb.addEventListener("click", () => switchTo(index));
      thumbs.appendChild(thumb);
    });
  };

  const renderImage = (): void => {
    const entry = state.images[state.index];
    if (!entry) return;
    const image = doc.createElement("img");
    image.className = entry.drawing
      ? "reader-lightbox-image reader-lightbox-image--drawing"
      : "reader-lightbox-image";
    image.setAttribute("data-lightbox-image", "");
    image.alt = entry.alt;
    image.draggable = false;
    // Once decoded the real aspect ratio replaces the pre-load estimate.
    image.addEventListener(
      "load",
      () => {
        if (galleryImage === image) fitView();
      },
      { once: true },
    );
    image.addEventListener("dblclick", () => fitView());
    image.src = entry.src;
    stage.replaceChildren(image);
    galleryImage = image;
    if (title) title.textContent = entry.alt || t.layout.lightboxTitle;
    if (caption) {
      caption.textContent = entry.alt;
      if (entry.alt) caption.removeAttribute("hidden");
      else caption.setAttribute("hidden", "");
    }
    fitView();
    updateChrome();
  };

  const switchTo = (index: number): void => {
    if (index < 0 || index >= state.images.length || index === state.index)
      return;
    state.index = index;
    renderImage();
    wake();
  };

  /** The trigger the gallery was opened from; the focus returns to it. A click
   * does not move the focus by itself (synthetic clicks in tests, Safari's
   * click on a button), so `activeElement` is not a reliable opener here. */
  let galleryTrigger: HTMLElement | null = null;

  const openGallery = (images: GalleryEntry[], index: number): void => {
    if (!images.length) return;
    state.images = images;
    state.index = Math.min(Math.max(index, 0), images.length - 1);
    galleryTrigger = focusable(state.images[state.index].trigger);
    openModal(doc, modal);
    modal.opener = galleryTrigger ?? modal.opener;
    focusHandedBack = false;
    buildThumbs();
    renderImage();
    focusable(closeButton)?.focus(FOCUS_OPTIONS);
    wake();
  };

  /** `dialog.close()` fires `close` as a queued task, so `release` runs twice
   * (inline from `closeGallery`, then from the event). The focus hand-back
   * must happen exactly once, or the late run yanks the focus away from
   * whatever the reader already moved it to. */
  let focusHandedBack = true;

  const release = (): void => {
    // Drop the enlarged copy so the dialog never keeps the bytes decoded.
    stage.replaceChildren();
    galleryImage = null;
    panPointer = null;
    panLast = null;
    pressOnImage = false;
    if (idleTimer) {
      view.clearTimeout(idleTimer);
      idleTimer = 0;
    }
    if (resizeTimer) {
      view.clearTimeout(resizeTimer);
      resizeTimer = 0;
    }
    dialog.classList.remove("reader-lightbox--idle");
    const opener = modal.opener;
    releaseModal(doc, modal, false);
    if (!focusHandedBack) {
      focusHandedBack = true;
      restoreFocus(
        doc,
        opener,
        galleryTrigger ?? doc.querySelector("[data-lightbox-open]"),
      );
    }
  };

  const closeGallery = (): void => {
    closeModal(doc, modal, false);
    release();
  };

  // ---- wiring ----
  // Covers every close path, including a `method="dialog"` submit.
  dialog.addEventListener("close", release);
  // Escape: take the cancel, then close through the shared path so the focus
  // is returned exactly once.
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeGallery();
  });

  doc.addEventListener("click", (event) => {
    const target = asElement(event.target);
    if (!target) return;
    // Clicks on the ::backdrop are dispatched to the dialog element itself.
    if (target === dialog || target.closest("[data-lightbox-close]")) {
      closeGallery();
      return;
    }
    if (dialog.open) {
      // The stage background acts as the backdrop; a press that began on the
      // image (a pan ending elsewhere) never counts as one.
      if (target === stage && !pressOnImage) closeGallery();
      return;
    }
    const trigger = target.closest<HTMLElement>("[data-lightbox-open]");
    if (!trigger) return;
    const images = collectGalleryImages();
    const index = images.findIndex((entry) => entry.trigger === trigger);
    if (index >= 0) openGallery(images, index);
  });

  // ←/→ walk the filmstrip; the palette and text fields keep their keys.
  doc.addEventListener("keydown", (event) => {
    if (!dialog.open) return;
    if ((doc.getElementById("quick-search") as HTMLDialogElement | null)?.open)
      return;
    if (isEditable(asElement(event.target))) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      switchTo(state.index - 1);
      wake();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      switchTo(state.index + 1);
      wake();
    }
  });

  // Idle chrome: any pointer, wheel or key input brings it back.
  for (const type of [
    "pointermove",
    "pointerdown",
    "mousedown",
    "wheel",
    "keydown",
  ]) {
    dialog.addEventListener(type, wake);
  }

  // Wheel zoom keeps the point under the cursor; drag pans in screen pixels.
  stage.addEventListener(
    "wheel",
    (event) => {
      const wheel = event as WheelEvent;
      wheel.preventDefault();
      const delta =
        wheel.deltaY === 0 && wheel.deltaX ? wheel.deltaX : wheel.deltaY;
      zoomAt(
        wheel.clientX,
        wheel.clientY,
        Math.exp((delta < 0 ? 1 : -1) * (GALLERY_ZOOM_STEP / 3)),
      );
      wake();
    },
    { passive: false },
  );
  stage.addEventListener("pointerdown", (event) => {
    const pointer = event as PointerEvent;
    if (panPointer !== null) return;
    pressOnImage = pointer.target === galleryImage;
    if (!pressOnImage) return;
    panPointer = pointer.pointerId;
    panLast = { x: pointer.clientX, y: pointer.clientY };
    stage.setPointerCapture?.(pointer.pointerId);
    galleryImage?.classList.add("is-panning");
    wake();
  });
  stage.addEventListener("pointermove", (event) => {
    const pointer = event as PointerEvent;
    if (panPointer === null || pointer.pointerId !== panPointer || !panLast)
      return;
    state.tx += pointer.clientX - panLast.x;
    state.ty += pointer.clientY - panLast.y;
    panLast = { x: pointer.clientX, y: pointer.clientY };
    applyTransform();
    wake();
  });
  const endPan = (event: Event): void => {
    const pointer = event as PointerEvent;
    if (panPointer !== null && pointer.pointerId !== panPointer) return;
    panPointer = null;
    panLast = null;
    galleryImage?.classList.remove("is-panning");
  };
  stage.addEventListener("pointerup", endPan);
  stage.addEventListener("pointercancel", endPan);

  controls.addEventListener("click", (event) => {
    const target = asElement(event.target);
    if (!target) return;
    if (
      target.closest("[data-lightbox-fit]") ||
      target.closest("[data-lightbox-scale]")
    )
      fitView();
    else if (target.closest("[data-lightbox-zoom-in]")) zoomStep(true);
    else if (target.closest("[data-lightbox-zoom-out]")) zoomStep(false);
    else if (target.closest("[data-lightbox-actual]")) actualSize();
    else if (target.closest("[data-lightbox-rotate]")) {
      state.rotation += 90;
      applyTransform();
      wake();
    } else if (target.closest("[data-lightbox-prev]"))
      switchTo(state.index - 1);
    else if (target.closest("[data-lightbox-next]")) switchTo(state.index + 1);
  });

  crumbs.addEventListener("click", (event) => {
    const crumb = asElement(event.target)?.closest<HTMLElement>(
      "[data-lightbox-crumb]",
    );
    if (!crumb) return;
    const target = doc.getElementById(
      crumb.getAttribute("data-lightbox-crumb") ?? "",
    );
    closeGallery();
    if (target && typeof target.scrollIntoView === "function")
      target.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  // A debounced re-fit keeps the copy inside a resized window.
  view.addEventListener("resize", () => {
    if (!dialog.open) return;
    if (resizeTimer) view.clearTimeout(resizeTimer);
    resizeTimer = view.setTimeout(() => {
      resizeTimer = 0;
      if (dialog.open) fitView();
    }, 60);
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
      delete modePill.dataset.searchMode;
      return;
    }
    modePill.hidden = false;
    modePill.dataset.searchMode = mode;
    modePill.textContent =
      mode === "hybrid"
        ? t.quickSearch.searchModeHybrid
        : t.quickSearch.searchModeKeyword;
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

// ---------------------------------------------------------------------------
// Document subheader popovers (info panel & board download menu)
// ---------------------------------------------------------------------------

const mountedDocPopoverDocs = new WeakSet<Document>();

/**
 * Progressive enhancement for disclosure popovers inside `.doc-subheader`
 * (file/board info panels and the board download dropdown). Ensures mutual
 * exclusion, outside-click dismissal, menu-item auto-close, and Escape with
 * focus return to the opening trigger.
 */
export function mountDocPopovers(doc: Document): void {
  if (mountedDocPopoverDocs.has(doc)) return;
  mountedDocPopoverDocs.add(doc);

  const roots = (): HTMLElement[] =>
    Array.from(doc.querySelectorAll<HTMLElement>("[data-doc-popover-root]"));

  const controlsOf = (
    root: HTMLElement,
  ): { toggle: HTMLElement | null; panel: HTMLElement | null } => {
    const toggle = root.querySelector<HTMLElement>("[data-doc-popover-toggle]");
    const panelId = toggle?.getAttribute("aria-controls") ?? "";
    const panel = panelId
      ? doc.getElementById(panelId)
      : root.querySelector<HTMLElement>("[data-doc-popover-panel]");
    return { toggle, panel };
  };

  const setOpen = (root: HTMLElement, open: boolean, restore = false): void => {
    const { toggle, panel } = controlsOf(root);
    if (!toggle || !panel) return;
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) panel.removeAttribute("hidden");
    else panel.setAttribute("hidden", "");
    if (!open && restore) restoreFocus(doc, toggle, null);
  };

  const closeOthers = (except?: HTMLElement): void => {
    for (const root of roots()) {
      if (root === except) continue;
      setOpen(root, false, false);
    }
  };

  doc.addEventListener("click", (event) => {
    const target = asElement(event.target);
    const toggle = target?.closest<HTMLElement>("[data-doc-popover-toggle]");
    if (toggle) {
      const root = toggle.closest<HTMLElement>("[data-doc-popover-root]");
      if (!root) return;
      event.preventDefault();
      const willOpen = toggle.getAttribute("aria-expanded") !== "true";
      closeOthers(root);
      setOpen(root, willOpen, false);
      return;
    }
    const menuItem = target?.closest<HTMLElement>(".doc-action-menu-item");
    if (menuItem) {
      const root = menuItem.closest<HTMLElement>("[data-doc-popover-root]");
      if (root) setOpen(root, false, false);
      return;
    }
    const insideRoot = target?.closest<HTMLElement>("[data-doc-popover-root]");
    if (!insideRoot) {
      closeOthers();
    }
  });

  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const root of roots()) {
      const { toggle, panel } = controlsOf(root);
      if (toggle && panel && !panel.hasAttribute("hidden")) {
        event.preventDefault();
        setOpen(root, false, true);
      }
    }
  });
}
