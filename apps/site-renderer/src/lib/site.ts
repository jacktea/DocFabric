// Pure reader helpers over one frozen Publication Manifest (P3-T010).
// No Astro, DOM or network imports: everything here is unit-testable with
// node --test and deterministic over an immutable manifest.
import crypto from "node:crypto";
import type {
  FaqCategoryRef,
  FaqPayload,
  KDocNode,
  NavNode,
  PublicationFaq,
  PublicationManifest,
  PublicationDocument,
  ThemeTokens,
} from "../types";

export interface NavEntry {
  kind: "document" | "unavailable" | "group";
  /** faq/api targets are Phase 5/6; the label stays visible with an explicit state */
  targetKind?: "faq" | "api";
  documentId?: string;
  route: string | null;
  label: string;
  /** Depth inside its section; 0 is the section's first level. */
  depth: number;
}

export interface NavSection {
  id: string;
  label: string;
  entries: NavEntry[];
}

export interface ReaderHeading {
  id: string;
  text: string;
  level: number;
}

export interface ReaderPage {
  route: string;
  documentId: string;
  label: string;
}

/** Documents in nav order for one target locale; only document targets. */
export function orderedPages(
  manifest: PublicationManifest,
  targetLocale: string,
): ReaderPage[] {
  const pages: ReaderPage[] = [];
  const visit = (nodes: NavNode[]): void => {
    for (const node of nodes) {
      if (node.kind === "group") {
        visit(node.children);
        continue;
      }
      if (
        node.target.kind === "document" &&
        typeof node.target.documentId === "string"
      ) {
        const document = manifest.documents.find(
          (d) =>
            d.documentId === node.target.documentId &&
            d.locale.target === targetLocale,
        );
        if (document) {
          pages.push({
            route: document.route,
            documentId: document.documentId,
            label: node.label,
          });
        }
      }
      // Wiki hierarchy: a page's own document precedes its children in
      // reading order, so prev/next follows the visible tree depth-first.
      if (node.children?.length) visit(node.children);
    }
  };
  const tree = manifest.navigation.find((n) => n.targetLocale === targetLocale);
  if (tree) visit(tree.items);
  return pages;
}

/** Previous/next neighbours in nav order; route-based lookup. */
export function prevNext(
  pages: ReaderPage[],
  route: string,
): { prev: ReaderPage | null; next: ReaderPage | null } {
  const index = pages.findIndex((page) => page.route === route);
  if (index < 0) return { prev: null, next: null };
  return {
    prev: index > 0 ? pages[index - 1] : null,
    next: index < pages.length - 1 ? pages[index + 1] : null,
  };
}

/** Sidebar sections for one locale; nested groups flatten with their own label. */
export function navSections(
  manifest: PublicationManifest,
  targetLocale: string,
): NavSection[] {
  const sections: NavSection[] = [];
  const documentFor = (node: NavNode, depth: number): NavEntry[] => {
    if (node.kind === "group") {
      // A group nested inside a document page stays inline; top-level groups
      // become their own sections below.
      return [
        { kind: "group", route: null, label: node.label, depth },
        ...node.children.flatMap((child) => documentFor(child, depth + 1)),
      ];
    }
    let entry: NavEntry;
    const document =
      node.target.kind === "document" &&
      typeof node.target.documentId === "string"
        ? manifest.documents.find(
            (d) =>
              d.documentId === node.target.documentId &&
              d.locale.target === targetLocale,
          )
        : undefined;
    if (document) {
      entry = {
        kind: "document",
        documentId: document.documentId,
        route: document.route,
        label: node.label,
        depth,
      };
    } else if (node.target.kind === "faq" || node.target.kind === "api") {
      entry = {
        kind: "unavailable",
        targetKind: node.target.kind,
        route: null,
        label: node.label,
        depth,
      };
    } else {
      entry = { kind: "unavailable", route: null, label: node.label, depth };
    }
    return [
      entry,
      ...(node.children ?? []).flatMap((child) =>
        documentFor(child, depth + 1),
      ),
    ];
  };
  const walk = (label: string, id: string, nodes: NavNode[]): void => {
    const section: NavSection = { id, label, entries: [] };
    const nested: Array<{ id: string; label: string; children: NavNode[] }> =
      [];
    for (const node of nodes) {
      if (node.kind === "group") {
        nested.push(node);
        continue;
      }
      section.entries.push(...documentFor(node, 0));
    }
    if (section.entries.length > 0 || nested.length === 0) {
      sections.push(section);
    }
    for (const child of nested) {
      walk(child.label, child.id, child.children);
    }
  };
  const tree = manifest.navigation.find((n) => n.targetLocale === targetLocale);
  if (tree) walk("", "root", tree.items);
  return sections.filter((section) => section.entries.length > 0);
}

/** Home cards: one per top-level group with its document entries. */
export function homeGroups(
  manifest: PublicationManifest,
  targetLocale: string,
): NavSection[] {
  return navSections(manifest, targetLocale).filter(
    (section) => section.id !== "root",
  );
}

/** Heading anchors for the right-hand TOC (h2–h4). */
export function tocOf(body: KDocNode[]): ReaderHeading[] {
  const headings: ReaderHeading[] = [];
  const walk = (nodes: KDocNode[]): void => {
    for (const node of nodes) {
      if (node.type === "heading" && node.id) {
        const level = Number(node.attrs?.level ?? 2);
        if (level >= 2 && level <= 4) {
          headings.push({ id: node.id, text: headingText(node), level });
        }
      }
      if (node.content && node.type !== "codeBlock") walk(node.content);
    }
  };
  walk(body);
  return headings;
}

export function headingText(node: KDocNode): string {
  return (node.content ?? [])
    .map((child) => child.text ?? "")
    .join("")
    .trim();
}

/** Group label chain for the breadcrumb (outermost group wins). */
export function breadcrumbLabel(
  manifest: PublicationManifest,
  targetLocale: string,
  documentId: string,
): string | null {
  const tree = manifest.navigation.find((n) => n.targetLocale === targetLocale);
  if (!tree) return null;
  const contains = (nodes: NavNode[]): boolean => {
    for (const node of nodes) {
      if (node.kind === "group") {
        if (contains(node.children)) return true;
        continue;
      }
      if (
        node.target.kind === "document" &&
        node.target.documentId === documentId
      ) {
        return true;
      }
      // Wiki children are still part of the outer group's breadcrumb.
      if (node.children?.length && contains(node.children)) return true;
    }
    return false;
  };
  for (const group of tree.items) {
    if (group.kind === "group" && contains(group.children)) return group.label;
  }
  return null;
}

export interface ReaderCrumb {
  label: string;
  /** Frozen route for an ancestor document page; groups stay unlinked. */
  route: string | null;
}

/**
 * Ancestor chain of one document in the frozen navigation tree. A nested page
 * contributes its own label (and its route when the document is published),
 * so a child page reads Home / parent page / child page instead of only the
 * outermost group.
 */
export function documentBreadcrumb(
  manifest: PublicationManifest,
  targetLocale: string,
  documentId: string,
): ReaderCrumb[] {
  const tree = manifest.navigation.find((n) => n.targetLocale === targetLocale);
  if (!tree) return [];
  const routeOf = (node: NavNode): string | null => {
    if (
      node.kind !== "page" ||
      node.target.kind !== "document" ||
      typeof node.target.documentId !== "string"
    )
      return null;
    return (
      manifest.documents.find(
        (d) =>
          d.documentId === node.target.documentId &&
          d.locale.target === targetLocale,
      )?.route ?? null
    );
  };
  const walk = (
    nodes: NavNode[],
    trail: ReaderCrumb[],
  ): ReaderCrumb[] | null => {
    for (const node of nodes) {
      if (node.kind === "group") {
        const nested = walk(node.children, [
          ...trail,
          { label: node.label, route: null },
        ]);
        if (nested) return nested;
        continue;
      }
      if (
        node.target.kind === "document" &&
        node.target.documentId === documentId
      )
        return trail;
      if (node.children?.length) {
        const nested = walk(node.children, [
          ...trail,
          { label: node.label, route: routeOf(node) },
        ]);
        if (nested) return nested;
      }
    }
    return null;
  };
  return walk(tree.items, []) ?? [];
}

/** Same-document variants in other enabled locales; missing variants stay null. */
export function localeAlternatives(
  manifest: PublicationManifest,
  document: PublicationDocument,
): Array<{ locale: string; route: string | null; fallback: boolean }> {
  const alternatives: Array<{
    locale: string;
    route: string | null;
    fallback: boolean;
  }> = [];
  for (const locale of manifest.locales.targets) {
    if (locale === document.locale.target) continue;
    const variant = manifest.documents.find(
      (d) => d.documentId === document.documentId && d.locale.target === locale,
    );
    alternatives.push({
      locale,
      route: variant ? variant.route : null,
      fallback: variant ? variant.locale.fallback : false,
    });
  }
  return alternatives;
}

const FONT_STACKS: Record<string, string> = {
  "system-sans":
    "system-ui, -apple-system, 'Segoe UI', 'Noto Sans SC', 'PingFang SC', sans-serif",
  "system-serif": "Georgia, 'Times New Roman', 'Noto Serif SC', serif",
  monospace: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
};

const BASELINE: ThemeTokens = {
  brandPrimary: "#1A5E48",
  pageBackground: "#FFFFFF",
  bodyText: "#1A2821",
  bodyLink: "#1A5E48",
  sidebarBackground: "#EAEFEC",
  mutedText: "#516459",
  borderDivider: "#DBE2DD",
  containerBackground: "#F4F6F4",
};

export interface ReaderThemeVars {
  [key: string]: string;
}

/**
 * Map the publication theme to CSS custom properties. Remote mode uses the
 * publication row's full eight-token set; the offline fixture only carries the
 * manifest's four-token subset, so missing keys fall back to the frozen
 * baseline palette (never fabricated from other tokens).
 */
export function themeVars(theme: ThemeTokens | null): ReaderThemeVars {
  const resolved = { ...BASELINE, ...(theme ?? {}) };
  const font =
    theme && "fontFamily" in theme && typeof theme.fontFamily === "string"
      ? (FONT_STACKS[theme.fontFamily] ?? FONT_STACKS["system-sans"])
      : FONT_STACKS["system-sans"];
  return {
    "--reader-brand": resolved.brandPrimary,
    "--reader-page": resolved.pageBackground,
    "--reader-text": resolved.bodyText,
    "--reader-link": resolved.bodyLink,
    "--reader-sidebar": resolved.sidebarBackground,
    "--reader-muted": resolved.mutedText,
    "--reader-border": resolved.borderDivider,
    "--reader-container": resolved.containerBackground,
    "--reader-font": font,
  };
}

export function themeStyle(theme: ThemeTokens | null): string {
  return Object.entries(themeVars(theme))
    .map(([key, value]) => `${key}:${value}`)
    .join(";");
}

/** FAQs visible in one target Locale of the frozen manifest. */
export function faqEntriesForLocale(
  manifest: PublicationManifest,
  targetLocale: string,
): PublicationFaq[] {
  return manifest.faqs.filter((faq) => faq.locale.target === targetLocale);
}

/** Derived FAQ index route: detail routes are `<base>/<locale>/faq/<faqId>`,
 * so the index is the same prefix without the identity segment. */
export function faqIndexRoute(
  manifest: PublicationManifest,
  targetLocale: string,
): string | null {
  const entry = faqEntriesForLocale(manifest, targetLocale)[0];
  if (!entry) return null;
  return entry.route.replace(/\/[^/]+$/, "");
}

export interface FaqCategoryCount {
  categoryId: string;
  /** Opaque UI filter key; internal category ids never reach the page HTML. */
  key: string;
  name: string;
  count: number;
}

export function faqCategoryFilterKey(categoryId: string): string {
  return (
    "cat-" +
    crypto.createHash("sha256").update(categoryId).digest("hex").slice(0, 12)
  );
}

/** Category filter counts come from the same pinned FAQ set, grouped by the
 * Publication-selected categories carried inside each payload. */
export function faqCategoryCounts(payloads: FaqPayload[]): FaqCategoryCount[] {
  const counts = new Map<string, FaqCategoryCount>();
  for (const payload of payloads) {
    for (const category of payload.categories) {
      const existing = counts.get(category.categoryId);
      if (existing) existing.count += 1;
      else
        counts.set(category.categoryId, {
          categoryId: category.categoryId,
          key: faqCategoryFilterKey(category.categoryId),
          name: category.name,
          count: 1,
        });
    }
  }
  return [...counts.values()].sort(
    (a, b) =>
      a.name.localeCompare(b.name) || a.categoryId.localeCompare(b.categoryId),
  );
}

/** One FAq payload's category chips, ordered by the frozen sort hint. */
export function faqChips(payload: FaqPayload): FaqCategoryRef[] {
  return [...payload.categories].sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      a.name.localeCompare(b.name) ||
      a.categoryId.localeCompare(b.categoryId),
  );
}
