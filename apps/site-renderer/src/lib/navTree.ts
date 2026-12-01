// P3-T041 collapsible document tree (ADR-058 §D6.1, spec §4.1).
//
// Pure navigation tree model, collapse-state rules and markup for the reader.
// A Folder only folds (one full-row button); a document with children is a
// two-control row (the link opens the page, a separate button only folds its
// subtree); the active page's ancestors are always expanded. The module has no
// Astro, DOM or Node imports, so NavTree.astro, the no-flash inline restore
// script, the bundled interaction script and node --test all share it.
import type { NavNode, PublicationManifest } from "../types.ts";
import { withMountPrefix } from "./mountPrefix.ts";
import { readerMessages } from "./readerI18n.ts";

export interface NavTreeFolder {
  kind: "folder";
  /** Frozen manifest node id; keys the per-session collapsed set. */
  id: string;
  label: string;
  children: NavTreeNode[];
}

export interface NavTreePage {
  kind: "page";
  id: string;
  label: string;
  /** Set only when the target is a document published in this Locale. */
  route: string | null;
  /** faq/api targets stay visible as an explicit non-link state. */
  targetKind?: "faq" | "api";
  children: NavTreeNode[];
}

export type NavTreeNode = NavTreeFolder | NavTreePage;

export interface NavTreeSection {
  id: string;
  /** null for the implicit root section (pages outside any top-level group). */
  label: string | null;
  children: NavTreeNode[];
}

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
 */
export function readerNavTree(
  manifest: PublicationManifest,
  targetLocale: string,
): NavTreeSection[] {
  const tree = manifest.navigation.find((n) => n.targetLocale === targetLocale);
  if (!tree) return [];
  const toNodes = (nodes: NavNode[] | undefined): NavTreeNode[] => {
    const out: NavTreeNode[] = [];
    for (const node of nodes ?? []) {
      const children = toNodes(node.children);
      if (node.kind === "group") {
        if (children.length > 0) {
          out.push({
            kind: "folder",
            id: node.id,
            label: node.label,
            children,
          });
        }
        continue;
      }
      const documentId = node.target.documentId;
      const document =
        node.target.kind === "document" &&
        typeof documentId === "string" &&
        manifest.documents.find(
          (d) =>
            d.documentId === documentId && d.locale.target === targetLocale,
        );
      const targetKind =
        node.target.kind === "faq" || node.target.kind === "api"
          ? node.target.kind
          : undefined;
      out.push({
        kind: "page",
        id: node.id,
        label: node.label,
        route: document ? document.route : null,
        ...(targetKind ? { targetKind } : {}),
        children,
      });
    }
    return out;
  };
  const root: NavTreeSection = { id: "root", label: null, children: [] };
  const sections: NavTreeSection[] = [];
  for (const node of tree.items) {
    if (node.kind === "group") {
      const children = toNodes(node.children);
      if (children.length > 0) {
        sections.push({ id: node.id, label: node.label, children });
      }
    } else {
      root.children.push(...toNodes([node]));
    }
  }
  return root.children.length > 0 ? [root, ...sections] : sections;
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
    const label = `<span class="nav-label">${escapeHtml(page.label)}</span>`;
    if (page.route === null) {
      // The row title explains why it cannot open; the label keeps the full
      // title available when the row truncates.
      return `<span class="nav-page-unavailable" title="${escapeHtml(unavailableTitle(page.targetKind, options.locale))}"><span class="nav-label" title="${escapeHtml(page.label)}">${escapeHtml(page.label)}</span></span>`;
    }
    const active = page.route === currentRoute;
    return `<a href="${escapeHtml(withMountPrefix(mountPrefix, page.route))}" class="nav-link${active ? " active" : ""}"${active ? ' aria-current="page"' : ""} title="${escapeHtml(page.label)}">${label}</a>`;
  };

  const groupToggle = (label: string, ariaControls: string): string =>
    `<button type="button" class="nav-group-toggle" data-nav-toggle aria-expanded="true" aria-controls="${ariaControls}" title="${escapeHtml(label)}">` +
    `<span class="nav-toggle-label">${escapeHtml(label)}</span>${CHEVRON}</button>`;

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
