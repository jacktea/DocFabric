// P3-T041 collapsible document tree (ADR-058 §D6.1, spec §4.1).
//
// Pure navigation tree model, collapse-state rules and markup for the reader.
// A Folder only folds (one full-row button); a document with children is a
// two-control row (the link opens the page, a separate button only folds its
// subtree); the active page's ancestors are always expanded. The module has no
// Astro, DOM or Node imports, so NavTree.astro, the no-flash inline restore
// script, the bundled interaction script and node --test all share it.
import type { PublicationManifest } from "../types.ts";
import { withMountPrefix } from "./mountPrefix.ts";
import { readerMessages } from "./readerI18n.ts";
import { manifestIndexFor } from "./manifestIndex.ts";

export type {
  NavTreeFolder,
  NavTreePage,
  NavTreeNode,
  NavTreeSection,
} from "./manifestIndex.ts";
import type {
  NavTreePage,
  NavTreeNode,
  NavTreeSection,
} from "./manifestIndex.ts";

/** Title of a navigation entry that cannot open anything, in shell Locale. */
export function unavailableTitle(
  targetKind?: string,
  locale?: string | null,
): string {
  const t = readerMessages(locale);
  if (targetKind === "faq") return t.navTree.unavailableFaq;
  if (targetKind === "api") return t.navTree.unavailableApi;
  return t.navTree.unavailable;
}

/**
 * Nested tree for one Locale. Top-level groups become sections whose header is
 * the Folder toggle; pages outside any group share the implicit root section.
 * Groups keep their nesting (a Folder inside a Folder or a page stays inside
 * it) and a Folder without any child is dropped: it could only fold nothing.
 * The immutable tree itself is prebuilt once per Manifest build index.
 */
export function readerNavTree(
  manifest: PublicationManifest,
  targetLocale: string,
): NavTreeSection[] {
  return manifestIndexFor(manifest).navTree(targetLocale);
}

/** True for every node that owns a fold control. */
export function hasFoldControl(node: NavTreeNode): boolean {
  return node.children.length > 0;
}

/**
 * Ids of every foldable node on the path to one route (the active page's
 * Folder and parent-document ancestors, outermost last). These must never stay
 * collapsed, otherwise the `aria-current="page"` entry is hidden.
 */
export function activeAncestorIds(
  sections: NavTreeSection[],
  route: string | null,
): string[] {
  const ids: string[] = [];
  if (route === null) return ids;
  const contains = (node: NavTreeNode): boolean => {
    let hit = node.kind === "page" && node.route === route;
    for (const child of node.children) {
      if (contains(child)) hit = true;
    }
    if (hit && hasFoldControl(node) && node.id) ids.push(node.id);
    return hit;
  };
  for (const section of sections) {
    let hit = false;
    for (const child of section.children) {
      if (contains(child)) hit = true;
    }
    if (hit && section.label !== null && section.id) ids.push(section.id);
  }
  return ids;
}

export const NAV_COLLAPSED_STORAGE_PREFIX = "docfabric:reader:nav-collapsed:";
/** Upper bound of remembered ids; a hand-edited value never grows the set. */
export const NAV_COLLAPSED_MAX_IDS = 500;

/** sessionStorage key of one Site's folded nodes, isolated by mount prefix. */
export function navCollapseStorageKey(scope: string): string {
  return `${NAV_COLLAPSED_STORAGE_PREFIX}${scope || "/"}`;
}

export const NAV_SCROLL_STORAGE_PREFIX = "docfabric:reader:nav-scroll:";

/** sessionStorage key of one Site's last desktop tree scroll offset. */
export function navScrollStorageKey(scope: string): string {
  return `${NAV_SCROLL_STORAGE_PREFIX}${scope || "/"}`;
}

/** Desktop sidebar width bounds (px) and its localStorage key prefix. */
export const NAV_WIDTH_MIN = 200;
export const NAV_WIDTH_MAX = 460;
export const NAV_WIDTH_STORAGE_PREFIX = "docfabric:reader:nav-width:";
/** Desktop sidebar collapsed flag, independent from the folded node ids. */
export const NAV_PANEL_STORAGE_PREFIX = "docfabric:reader:nav-panel:";

/** localStorage key of one Site's desktop sidebar width. */
export function navWidthStorageKey(scope: string): string {
  return `${NAV_WIDTH_STORAGE_PREFIX}${scope || "/"}`;
}

/** localStorage key of one Site's desktop sidebar collapsed flag. */
export function navPanelStorageKey(scope: string): string {
  return `${NAV_PANEL_STORAGE_PREFIX}${scope || "/"}`;
}

/** Tolerant read of the stored set: unknown shapes, non-strings and blanks
 * are dropped; a value that is not a JSON array means "everything expanded". */
export function parseCollapsedIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const ids: string[] = [];
  for (const value of parsed) {
    if (typeof value !== "string") continue;
    const id = value.trim();
    if (!id || ids.includes(id)) continue;
    if (ids.length >= NAV_COLLAPSED_MAX_IDS) break;
    ids.push(id);
  }
  return ids;
}

/** The stored set after dropping ids the tree no longer has and the ids on the
 * active page's path. */
export function effectiveCollapsedIds(
  stored: readonly string[],
  sections: NavTreeSection[],
  activeRoute: string | null,
): string[] {
  const known = new Set<string>();
  const collect = (nodes: NavTreeNode[]): void => {
    for (const node of nodes) {
      if (hasFoldControl(node) && node.id) known.add(node.id);
      collect(node.children);
    }
  };
  for (const section of sections) {
    if (section.label !== null && section.id) known.add(section.id);
    collect(section.children);
  }
  const protectedIds = new Set(activeAncestorIds(sections, activeRoute));
  return stored.filter((id) => known.has(id) && !protectedIds.has(id));
}

export interface NavTreeHtmlOptions {
  /** Unique per rendered tree; prefixes every panel id (desktop vs drawer). */
  idPrefix: string;
  mountPrefix?: string;
  currentRoute?: string | null;
  /** Shell Locale of the surrounding page; defaults to English. */
  locale?: string | null;
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ESCAPES[char]);

const CHEVRON =
  '<span class="nav-chevron" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" focusable="false"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"></path></svg></span>';

const NAV_ICON_PATHS: Record<"folder" | "document" | "file" | "board", string> =
  {
    folder:
      '<path d="M2.25 4.25A1.25 1.25 0 0 1 3.5 3h3l1.35 1.5H12.5A1.25 1.25 0 0 1 13.75 5.75v6A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25v-7.5Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"></path>',
    document:
      '<path d="M4.25 2.25h5.2l3.3 3.3v7.2a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1v-9.5a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"></path><path d="M9.25 2.4v3.25h3.25M5.75 8h4.5M5.75 10.5h3.25" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"></path>',
    file: '<path d="M4.25 2.25h5.2l3.3 3.3v7.2a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1v-9.5a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"></path><path d="M9.25 2.4v3.25h3.25" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"></path>',
    board:
      '<path d="M10.4 3.1a1.5 1.5 0 0 1 2.12 2.12L6.6 11.15l-3.1.9.9-3.1L10.4 3.1Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"></path><path d="M9.1 4.4l2.1 2.1" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"></path>',
  };

function navIconHtml(kind: "folder" | "document" | "file" | "board"): string {
  return `<span class="nav-item-icon" data-nav-icon="${kind}" aria-hidden="true"><svg viewBox="0 0 16 16" width="15" height="15" fill="none" focusable="false">${NAV_ICON_PATHS[kind]}</svg></span>`;
}

/**
 * Markup of the whole tree. Every foldable node renders a `data-nav-toggle`
 * button with `aria-expanded` + `aria-controls` and a panel `<ul>` carrying
 * that id; panel ids are prefixed per tree instance so the desktop sidebar and
 * the mobile drawer never share an id. All nodes start expanded: the stored
 * state is applied by `restoreNavCollapse` before the tree is first painted.
 */
export function renderNavTreeHtml(
  sections: NavTreeSection[],
  options: NavTreeHtmlOptions,
): string {
  const mountPrefix = options.mountPrefix ?? "";
  const currentRoute = options.currentRoute ?? null;
  const t = readerMessages(options.locale);

  const linkOrState = (page: NavTreePage): string => {
    const iconKind =
      page.targetKind === "file"
        ? "file"
        : page.targetKind === "board"
          ? "board"
          : "document";
    const icon = navIconHtml(iconKind);
    const label = `<span class="nav-label">${escapeHtml(page.label)}</span>`;
    if (page.route === null) {
      // The row title explains why it cannot open; the label keeps the full
      // title available when the row truncates.
      return `<span class="nav-page-unavailable" title="${escapeHtml(unavailableTitle(page.targetKind, options.locale))}">${icon}<span class="nav-label" title="${escapeHtml(page.label)}">${escapeHtml(page.label)}</span></span>`;
    }
    const active = page.route === currentRoute;
    return `<a href="${escapeHtml(withMountPrefix(mountPrefix, page.route))}" class="nav-link${active ? " active" : ""}"${active ? ' aria-current="page"' : ""} title="${escapeHtml(page.label)}">${icon}${label}</a>`;
  };

  const groupToggle = (label: string, ariaControls: string): string =>
    `<button type="button" class="nav-group-toggle" data-nav-toggle aria-expanded="true" aria-controls="${ariaControls}" title="${escapeHtml(label)}">` +
    `${CHEVRON}${navIconHtml("folder")}<span class="nav-toggle-label">${escapeHtml(label)}</span></button>`;

  const renderNodes = (nodes: NavTreeNode[], path: string): string =>
    nodes
      .map((node, index) => {
        const key = `${path}-${index}`;
        const panelId = `${options.idPrefix}-${key}`;
        if (node.kind === "folder") {
          return (
            `<li class="nav-tree-item nav-folder" data-nav-node="${escapeHtml(node.id)}">` +
            groupToggle(node.label, panelId) +
            `<ul class="nav-children" id="${panelId}">${renderNodes(node.children, key)}</ul>` +
            "</li>"
          );
        }
        const control = linkOrState(node);
        if (!hasFoldControl(node)) {
          return `<li class="nav-tree-item nav-page-item">${control}</li>`;
        }
        return (
          `<li class="nav-tree-item nav-page-item nav-parent" data-nav-node="${escapeHtml(node.id)}">` +
          `<div class="nav-parent-row">${control}` +
          `<button type="button" class="nav-branch-toggle" data-nav-toggle aria-expanded="true" aria-controls="${panelId}" aria-label="${escapeHtml(t.navTree.foldAria(node.label))}">${CHEVRON}</button>` +
          "</div>" +
          `<ul class="nav-children" id="${panelId}">${renderNodes(node.children, key)}</ul>` +
          "</li>"
        );
      })
      .join("");

  return sections
    .map((section, sectionIndex) => {
      const base = `${options.idPrefix}-s${sectionIndex}`;
      const items = renderNodes(section.children, `s${sectionIndex}`);
      if (section.label === null) {
        return `<div class="nav-section"><ul class="nav-list" id="${base}">${items}</ul></div>`;
      }
      return (
        `<div class="nav-section" data-nav-section data-nav-node="${escapeHtml(section.id)}">` +
        groupToggle(section.label, base) +
        `<ul class="nav-list" id="${base}">${items}</ul>` +
        "</div>"
      );
    })
    .join("");
}

/**
 * Restore the per-session folded state on every tree under `root`, keeping the
 * active page visible, and persist the pruned set.
 *
 * Self-contained on purpose: ReaderLayout serializes this function verbatim
 * (`Function.prototype.toString`) into a blocking inline script right after the
 * navigation markup, so a folded tree never flashes expanded before the
 * deferred interaction bundle runs. Do not reference module scope or nest
 * closures here.
 */
export function restoreNavCollapse(root: ParentNode, storageKey: string): void {
  // `root` is the document itself when the inline script runs.
  const doc: Document | null =
    root.nodeType === 9 ? (root as unknown as Document) : root.ownerDocument;
  if (!doc) return;
  const view: Window | null = doc.defaultView;
  const collapsed: Record<string, boolean> = {};
  try {
    const raw = view ? view.sessionStorage.getItem(storageKey) : null;
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      for (const value of parsed) {
        if (typeof value === "string" && value) collapsed[value] = true;
      }
    }
  } catch {
    // Storage may be disabled (sandboxed or private contexts): start expanded.
  }
  // The active page must never be folded away: drop its ancestors first.
  for (const active of root.querySelectorAll('[aria-current="page"]')) {
    let branch: Element | null = active.parentElement
      ? active.parentElement.closest("[data-nav-node]")
      : null;
    while (branch) {
      const id = branch.getAttribute("data-nav-node");
      if (id) delete collapsed[id];
      branch = branch.parentElement
        ? branch.parentElement.closest("[data-nav-node]")
        : null;
    }
  }
  const applied: string[] = [];
  for (const toggle of root.querySelectorAll("[data-nav-toggle]")) {
    const branch: Element | null = toggle.parentElement
      ? toggle.parentElement.closest("[data-nav-node]")
      : null;
    const id = branch ? branch.getAttribute("data-nav-node") || "" : "";
    const isCollapsed = Boolean(id) && collapsed[id] === true;
    toggle.setAttribute("aria-expanded", isCollapsed ? "false" : "true");
    const panelId = toggle.getAttribute("aria-controls");
    const panel = panelId ? doc.getElementById(panelId) : null;
    if (panel) {
      if (isCollapsed) panel.setAttribute("hidden", "");
      else panel.removeAttribute("hidden");
    }
    if (isCollapsed && applied.indexOf(id) === -1) applied.push(id);
  }
  // Remember the pruned set only: a retired node or a folded active ancestor
  // must not linger for the rest of the session.
  try {
    if (view) {
      if (applied.length > 0) {
        view.sessionStorage.setItem(storageKey, JSON.stringify(applied));
      } else {
        view.sessionStorage.removeItem(storageKey);
      }
    }
  } catch {
    // Ignore: the DOM state is already applied.
  }
}

/**
 * Restore the last desktop tree scroll offset for one Site before the first
 * paint.
 *
 * Every document is a full page load, so the browser resets an overflowed
 * sidebar to the top. Saving the offset on navigation and restoring it after
 * the tree markup keeps the reader near the branch they just used instead of
 * making them scroll back down from the first section.
 *
 * Self-contained on purpose: ReaderLayout serializes this function verbatim
 * (`Function.prototype.toString`) into a blocking inline script right after
 * the tree markup. Do not reference module scope here.
 */
export function restoreNavScroll(root: ParentNode, storageKey: string): void {
  // `root` is the document itself when the inline script runs.
  const doc: Document | null =
    root.nodeType === 9 ? (root as unknown as Document) : root.ownerDocument;
  if (!doc) return;
  const view: Window | null = doc.defaultView;
  const nav = doc.querySelector<HTMLElement>("[data-nav-scroll]");
  if (!view || !nav) return;
  let stored = Number.NaN;
  try {
    const raw = view.sessionStorage.getItem(storageKey);
    stored = raw === null ? Number.NaN : Number.parseInt(raw, 10);
  } catch {
    // Storage may be disabled (sandboxed or private contexts): leave the tree
    // at the top rather than failing the page.
    return;
  }
  if (!Number.isFinite(stored) || stored <= 0) return;
  const max = nav.scrollHeight - nav.clientHeight;
  // The mobile drawer is `display:none` at this point and has no measurable
  // scroll range; restoring there would clamp a valid desktop offset to 0.
  if (max <= 0) return;
  nav.scrollTop = Math.min(stored, max);
}

/**
 * Apply the stored desktop sidebar width and collapsed flag before the first
 * paint.
 *
 * Self-contained on purpose: ReaderLayout serializes this function verbatim
 * (`Function.prototype.toString`) into a blocking inline script in `<head>`,
 * so a resized or collapsed sidebar never flashes at the template default.
 * Do not reference module scope here.
 */
export function restoreNavLayout(
  doc: Document,
  widthKey: string,
  panelKey: string,
  minWidth: number,
  maxWidth: number,
): void {
  const view: Window | null = doc.defaultView;
  const html = doc.documentElement;
  if (!view || !html) return;
  try {
    const raw = view.localStorage.getItem(widthKey);
    const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10);
    if (Number.isFinite(parsed)) {
      const clamped = Math.min(maxWidth, Math.max(minWidth, parsed));
      html.style.setProperty("--reader-nav-w", `${clamped}px`);
    }
  } catch {
    // Storage may be disabled (sandboxed or private contexts): use the
    // template's own sidebar width.
  }
  try {
    if (view.localStorage.getItem(panelKey) === "true") {
      html.setAttribute("data-nav-collapsed", "true");
    }
  } catch {
    // Storage may be disabled: keep the sidebar expanded.
  }
}
