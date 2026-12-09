// Pure reader helpers over one frozen Publication Manifest (P3-T010).
// No Astro, DOM or network imports: everything here is unit-testable with
// node --test and deterministic over an immutable manifest.
import crypto from "node:crypto";
import {
  computeHeadingNumbers,
  type KDocNode as RenderNode,
} from "@docfabric/kdoc-renderer";
import type {
  FaqCategoryRef,
  FaqPayload,
  KDocNode,
  NavNode,
  PublicationFaq,
  PublicationManifest,
  PublicationDocument,
  SiteColorMode,
  SiteContentWidth,
  SiteHomeMode,
  SiteTemplateKey,
  ThemeAppearanceAsset,
  ThemeAppearanceLink,
  ThemeTokens,
} from "../types";
import { readerMessages } from "./readerI18n.ts";
import { templateDefaults } from "./templateCopy.ts";
import { withMountPrefix } from "./routes.ts";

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
  number?: string;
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
  const headingNumbers = computeHeadingNumbers(body as RenderNode[]);
  const headings: ReaderHeading[] = [];
  const walk = (nodes: KDocNode[]): void => {
    for (const node of nodes) {
      if (node.type === "heading" && node.id) {
        const level = Number(node.attrs?.level ?? 2);
        if (level >= 2 && level <= 4) {
          const number =
            node.attrs?.numbering === true
              ? headingNumbers.get(node.id)
              : undefined;
          headings.push({
            id: node.id,
            text: headingText(node),
            level,
            ...(number ? { number } : {}),
          });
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

export interface SiteTemplatePreset {
  key: SiteTemplateKey;
  label: string;
  defaultSubtitle: string;
  defaultHomeMode: SiteHomeMode;
  defaultWidth: SiteContentWidth;
  lightTokens: ThemeTokens;
  darkTokens: ThemeTokens;
}

export const SITE_TEMPLATE_PRESETS: Record<
  SiteTemplateKey,
  SiteTemplatePreset
> = {
  "help-center": {
    key: "help-center",
    label: "帮助中心",
    defaultSubtitle: "帮助中心",
    defaultHomeMode: "portal",
    defaultWidth: "standard",
    lightTokens: {
      brandPrimary: "#2563EB",
      pageBackground: "#FFFFFF",
      bodyText: "#0F172A",
      bodyLink: "#1D4ED8",
      sidebarBackground: "#F8FAFC",
      mutedText: "#5B6B82",
      borderDivider: "#E2E8F0",
      containerBackground: "#F8FAFC",
    },
    darkTokens: {
      brandPrimary: "#60A5FA",
      pageBackground: "#0B0F17",
      bodyText: "#F1F5F9",
      bodyLink: "#93C5FD",
      sidebarBackground: "#111827",
      mutedText: "#94A3B8",
      borderDivider: "#263246",
      containerBackground: "#111827",
    },
  },
  "developer-portal": {
    key: "developer-portal",
    label: "开发者门户",
    defaultSubtitle: "开发者文档",
    defaultHomeMode: "portal",
    defaultWidth: "wide",
    lightTokens: {
      brandPrimary: "#0F766E",
      pageBackground: "#FFFFFF",
      bodyText: "#0F172A",
      bodyLink: "#0F766E",
      sidebarBackground: "#F7F9FA",
      mutedText: "#5A697D",
      borderDivider: "#DCE3E8",
      containerBackground: "#F7F9FA",
    },
    darkTokens: {
      brandPrimary: "#2DD4BF",
      pageBackground: "#090D11",
      bodyText: "#EDF2F7",
      bodyLink: "#5EEAD4",
      sidebarBackground: "#0F141B",
      mutedText: "#93A3B8",
      borderDivider: "#25303F",
      containerBackground: "#0F141B",
    },
  },
  "internal-knowledge": {
    key: "internal-knowledge",
    label: "内部知识库",
    defaultSubtitle: "内部知识库",
    defaultHomeMode: "portal",
    defaultWidth: "standard",
    lightTokens: {
      brandPrimary: "#4338CA",
      pageBackground: "#FFFFFF",
      bodyText: "#18181B",
      bodyLink: "#4338CA",
      sidebarBackground: "#FAFAFA",
      mutedText: "#5F5F69",
      borderDivider: "#E4E4E7",
      containerBackground: "#FAFAFA",
    },
    darkTokens: {
      brandPrimary: "#818CF8",
      pageBackground: "#0E0E11",
      bodyText: "#F4F4F5",
      bodyLink: "#A5B4FC",
      sidebarBackground: "#15151A",
      mutedText: "#A1A1AA",
      borderDivider: "#2E2E38",
      containerBackground: "#15151A",
    },
  },
  "partner-portal": {
    key: "partner-portal",
    label: "合作伙伴门户",
    defaultSubtitle: "合作伙伴门户",
    defaultHomeMode: "portal",
    defaultWidth: "standard",
    lightTokens: {
      brandPrimary: "#15614B",
      pageBackground: "#FCFCFB",
      bodyText: "#1A2421",
      bodyLink: "#15614B",
      sidebarBackground: "#F4F6F4",
      mutedText: "#52645D",
      borderDivider: "#DCE3DF",
      containerBackground: "#F4F6F4",
    },
    darkTokens: {
      brandPrimary: "#34D399",
      pageBackground: "#0C1210",
      bodyText: "#ECF3F0",
      bodyLink: "#6EE7B7",
      sidebarBackground: "#121B18",
      mutedText: "#91AAA0",
      borderDivider: "#293A34",
      containerBackground: "#121B18",
    },
  },
  blank: {
    key: "blank",
    label: "极简空白",
    defaultSubtitle: "文档",
    defaultHomeMode: "first-doc",
    defaultWidth: "standard",
    lightTokens: {
      brandPrimary: "#111827",
      pageBackground: "#FFFFFF",
      bodyText: "#111827",
      bodyLink: "#111827",
      sidebarBackground: "#FFFFFF",
      mutedText: "#59606D",
      borderDivider: "#E5E7EB",
      containerBackground: "#FFFFFF",
    },
    darkTokens: {
      brandPrimary: "#F4F4F5",
      pageBackground: "#0A0A0A",
      bodyText: "#F4F4F5",
      bodyLink: "#FFFFFF",
      sidebarBackground: "#111111",
      mutedText: "#9CA3AF",
      borderDivider: "#262626",
      containerBackground: "#111111",
    },
  },
};

const HEX_COLOR_PATTERN = /^#[A-Fa-f0-9]{6}$/;
const SAFE_APPEARANCE_URL_PATTERN =
  /^(?:\/$|\/[^/\s\u0000-\u001f\u007f<>"\\][^\s\u0000-\u001f\u007f<>"\\]*|https?:\/\/[^\s\u0000-\u001f\u007f<>"\\]+)$/;
const SAFE_RESOURCE_PATH_PATTERN =
  /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.[A-Za-z0-9]+$/;
const SAFE_IMAGE_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/avif",
]);

function isSiteTemplateKey(value: unknown): value is SiteTemplateKey {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(SITE_TEMPLATE_PRESETS, value)
  );
}

/** Resolve one of the 5 SiteTemplateKeys; unknown/legacy presets fall back to help-center. */
export function resolveTemplateKey(
  manifest: PublicationManifest,
): SiteTemplateKey {
  const presetKey = manifest.theme?.presetKey;
  if (isSiteTemplateKey(presetKey)) return presetKey;
  const name = manifest.theme?.name;
  if (isSiteTemplateKey(name)) return name;
  return "help-center";
}

function parseHexColor(hex: string): [number, number, number] | null {
  if (!HEX_COLOR_PATTERN.test(hex)) return null;
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function toHexColor(rgb: [number, number, number]): string {
  return (
    "#" +
    rgb
      .map((channel) => {
        const clamped = Math.max(0, Math.min(255, Math.round(channel)));
        return clamped.toString(16).padStart(2, "0").toUpperCase();
      })
      .join("")
  );
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channels = [r, g, b].map((value) => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

export function hexContrastRatio(hexA: string, hexB: string): number {
  const rgbA = parseHexColor(hexA);
  const rgbB = parseHexColor(hexB);
  if (!rgbA || !rgbB) return 1;
  const lumA = relativeLuminance(rgbA);
  const lumB = relativeLuminance(rgbB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function ensureHexContrast(
  hex: string,
  backgroundHex: string,
  towardHex: string,
  minRatio: number,
): string {
  const rgb = parseHexColor(hex);
  const target = parseHexColor(towardHex);
  if (!rgb || !target) return hex;
  if (hexContrastRatio(hex, backgroundHex) >= minRatio) return hex;
  for (let step = 1; step <= 24; step += 1) {
    const t = step / 24;
    const mixed: [number, number, number] = [
      rgb[0] + (target[0] - rgb[0]) * t,
      rgb[1] + (target[1] - rgb[1]) * t,
      rgb[2] + (target[2] - rgb[2]) * t,
    ];
    const candidate = toHexColor(mixed);
    if (hexContrastRatio(candidate, backgroundHex) >= minRatio) {
      return candidate;
    }
  }
  return towardHex;
}

export function adaptBrandForDarkMode(
  brandHex: string,
  darkSurfaceHex = "#111827",
): string {
  return ensureHexContrast(brandHex, darkSurfaceHex, "#F1F5F9", 4.8);
}

function bestOnSolidColor(brandHex: string, darkFallback = "#090D11"): string {
  return hexContrastRatio(brandHex, "#FFFFFF") >=
    hexContrastRatio(brandHex, darkFallback)
    ? "#FFFFFF"
    : darkFallback;
}

/** Validate appearance URLs: only `/` relative routes or `http(s)://`. */
export function safeAppearanceUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (!SAFE_APPEARANCE_URL_PATTERN.test(trimmed)) return null;
  return trimmed;
}

function sanitizeLinks(
  links: ThemeAppearanceLink[] | undefined,
  maxItems: number,
): Array<{ label: string; url: string }> {
  if (!Array.isArray(links)) return [];
  const valid: Array<{ label: string; url: string }> = [];
  for (const item of links) {
    if (!item || typeof item !== "object") continue;
    const label = typeof item.label === "string" ? item.label.trim() : "";
    const url = safeAppearanceUrl(item.url);
    if (!label || !url) continue;
    valid.push({ label: label.slice(0, 40), url });
    if (valid.length >= maxItems) break;
  }
  return valid;
}

function resolveAppearanceAssetPath(
  manifest: PublicationManifest,
  ref: ThemeAppearanceAsset | null | undefined,
): string | null {
  if (!ref || typeof ref !== "object") return null;
  if (
    typeof ref.assetId !== "string" ||
    !Number.isInteger(ref.version) ||
    ref.version < 1 ||
    typeof ref.resourcePath !== "string" ||
    !SAFE_RESOURCE_PATH_PATTERN.test(ref.resourcePath)
  ) {
    return null;
  }
  const pinned = manifest.assets.find(
    (asset) =>
      asset.assetId === ref.assetId &&
      asset.version === ref.version &&
      asset.resource.path === ref.resourcePath &&
      SAFE_IMAGE_MEDIA_TYPES.has(asset.resource.mediaType),
  );
  return pinned ? pinned.resource.path : null;
}

export interface ResolvedSiteAppearance {
  templateKey: SiteTemplateKey;
  templateLabel: string;
  colorMode: SiteColorMode;
  homeMode: SiteHomeMode;
  contentWidth: SiteContentWidth;
  brandSubtitle: string;
  logoPath: string | null;
  darkLogoPath: string | null;
  faviconPath: string | null;
  announcement: {
    text: string;
    linkLabel: string | null;
    linkUrl: string | null;
  } | null;
  hero: {
    title: string;
    subtitle: string;
    cliCommand: string | null;
    quickTopics: Array<{ label: string; url: string }>;
  };
  headerLinks: Array<{ label: string; url: string }>;
  footer: {
    copyright: string;
    columns: Array<{
      title: string;
      links: Array<{ label: string; url: string }>;
    }>;
  };
}

/** Preset hero copy in the Site's default (shell) Locale. */
function defaultHeroCopy(
  templateKey: SiteTemplateKey,
  siteName: string,
  locale: string,
): { title: string; subtitle: string } {
  const preset = templateDefaults(templateKey, locale);
  return {
    title: preset.heroTitle(siteName),
    subtitle: preset.heroSubtitle(siteName),
  };
}

/** Resolve appearance settings deterministically for any V1/V2/V3 manifest. */
export function resolveSiteAppearance(
  manifest: PublicationManifest,
): ResolvedSiteAppearance {
  const templateKey = resolveTemplateKey(manifest);
  const preset = SITE_TEMPLATE_PRESETS[templateKey];
  const raw = manifest.theme?.appearance;
  const siteName = manifest.site.name;

  const colorMode: SiteColorMode =
    raw?.colorMode === "dark" || raw?.colorMode === "system"
      ? raw.colorMode
      : "light";
  const homeMode: SiteHomeMode =
    raw?.homeMode === "portal" || raw?.homeMode === "first-doc"
      ? raw.homeMode
      : preset.defaultHomeMode;
  const contentWidth: SiteContentWidth =
    raw?.contentWidth === "standard" || raw?.contentWidth === "wide"
      ? raw.contentWidth
      : preset.defaultWidth;
  // Preset copy is chrome: it follows the Site's default Locale, so an English
  // Site never renders a Chinese subtitle when the appearance leaves it empty.
  const shellLocale = manifest.locales.default;
  const brandSubtitle =
    typeof raw?.brandSubtitle === "string" && raw.brandSubtitle.trim()
      ? raw.brandSubtitle.trim().slice(0, 60)
      : templateDefaults(templateKey, shellLocale).defaultSubtitle;

  const announcementText =
    raw?.announcement?.enabled === true &&
    typeof raw.announcement.text === "string"
      ? raw.announcement.text.trim().slice(0, 160)
      : "";
  const announcementUrl = safeAppearanceUrl(raw?.announcement?.linkUrl);
  const announcementLabel =
    typeof raw?.announcement?.linkLabel === "string"
      ? raw.announcement.linkLabel.trim().slice(0, 40)
      : "";

  const fallbackHero = defaultHeroCopy(templateKey, siteName, shellLocale);
  const heroTitle =
    typeof raw?.hero?.title === "string" && raw.hero.title.trim()
      ? raw.hero.title.trim().slice(0, 100)
      : fallbackHero.title;
  const heroSubtitle =
    typeof raw?.hero?.subtitle === "string" && raw.hero.subtitle.trim()
      ? raw.hero.subtitle.trim().slice(0, 240)
      : fallbackHero.subtitle;
  const cliCommand =
    templateKey === "developer-portal" &&
    typeof raw?.hero?.cliCommand === "string" &&
    raw.hero.cliCommand.trim()
      ? raw.hero.cliCommand.trim().slice(0, 160)
      : null;

  const footerColumns: Array<{
    title: string;
    links: Array<{ label: string; url: string }>;
  }> = [];
  if (Array.isArray(raw?.footer?.columns)) {
    for (const col of raw.footer.columns) {
      if (!col || typeof col !== "object") continue;
      const title = typeof col.title === "string" ? col.title.trim() : "";
      const links = sanitizeLinks(col.links, 6);
      if (!title || links.length === 0) continue;
      footerColumns.push({ title: title.slice(0, 40), links });
      if (footerColumns.length >= 2) break;
    }
  }

  return {
    templateKey,
    templateLabel: templateDefaults(templateKey, shellLocale).label,
    colorMode,
    homeMode,
    contentWidth,
    brandSubtitle,
    logoPath: resolveAppearanceAssetPath(manifest, raw?.logo),
    darkLogoPath: resolveAppearanceAssetPath(manifest, raw?.darkLogo),
    faviconPath: resolveAppearanceAssetPath(manifest, raw?.favicon),
    announcement: announcementText
      ? {
          text: announcementText,
          linkLabel: announcementUrl
            ? announcementLabel ||
              readerMessages(shellLocale).layout.announcementFallbackLink
            : null,
          linkUrl: announcementUrl,
        }
      : null,
    hero: {
      title: heroTitle,
      subtitle: heroSubtitle,
      cliCommand,
      quickTopics: sanitizeLinks(raw?.hero?.quickTopics, 6),
    },
    headerLinks: sanitizeLinks(raw?.headerLinks, 5),
    footer: {
      // Exactly what the author configured. An empty copyright stays empty and
      // an empty column list stays empty: the reader renders no footer rather
      // than inventing copyright text, article links or technical copy.
      copyright:
        typeof raw?.footer?.copyright === "string" &&
        raw.footer.copyright.trim()
          ? raw.footer.copyright.trim().slice(0, 160)
          : "",
      columns: footerColumns,
    },
  };
}

function validHexOr(value: unknown, fallback: string): string {
  return typeof value === "string" && HEX_COLOR_PATTERN.test(value)
    ? value
    : fallback;
}

/** Resolve light & dark ThemeTokens deterministically across V1/V2/old-V3/new-V3. */
export function resolveDualModeTheme(
  manifest: PublicationManifest,
  effectiveTheme: ThemeTokens | null,
): {
  light: ThemeTokens;
  dark: ThemeTokens;
  font: string;
  lightInk: string;
  darkInk: string;
  lightOnSolid: string;
  darkOnSolid: string;
} {
  const templateKey = resolveTemplateKey(manifest);
  const preset = SITE_TEMPLATE_PRESETS[templateKey];
  const rawTokens = manifest.theme?.tokens ?? {};
  const legacyPrimary = validHexOr(
    rawTokens.primaryColor,
    preset.lightTokens.brandPrimary,
  );
  const legacyPage = validHexOr(
    rawTokens.backgroundColor,
    preset.lightTokens.pageBackground,
  );
  const legacyText = validHexOr(
    rawTokens.textColor,
    preset.lightTokens.bodyText,
  );

  const light: ThemeTokens = {
    brandPrimary: validHexOr(effectiveTheme?.brandPrimary, legacyPrimary),
    pageBackground: validHexOr(effectiveTheme?.pageBackground, legacyPage),
    bodyText: validHexOr(effectiveTheme?.bodyText, legacyText),
    bodyLink: validHexOr(effectiveTheme?.bodyLink, legacyPrimary),
    sidebarBackground: validHexOr(
      effectiveTheme?.sidebarBackground,
      preset.lightTokens.sidebarBackground,
    ),
    mutedText: validHexOr(
      effectiveTheme?.mutedText,
      preset.lightTokens.mutedText,
    ),
    borderDivider: validHexOr(
      effectiveTheme?.borderDivider,
      preset.lightTokens.borderDivider,
    ),
    containerBackground: validHexOr(
      effectiveTheme?.containerBackground,
      preset.lightTokens.containerBackground,
    ),
  };

  const rawDark = manifest.theme?.darkTokens;
  const hasExplicitDarkBrand = Boolean(
    rawDark && HEX_COLOR_PATTERN.test(rawDark.brandPrimary ?? ""),
  );
  const customBrandActive =
    light.brandPrimary.toUpperCase() !==
    preset.lightTokens.brandPrimary.toUpperCase();
  const darkContainer = validHexOr(
    rawDark?.containerBackground,
    preset.darkTokens.containerBackground,
  );
  const adaptedDarkBrand = hasExplicitDarkBrand
    ? rawDark!.brandPrimary!
    : customBrandActive
      ? adaptBrandForDarkMode(light.brandPrimary, darkContainer)
      : preset.darkTokens.brandPrimary;

  const dark: ThemeTokens = {
    brandPrimary: adaptedDarkBrand,
    pageBackground: validHexOr(
      rawDark?.pageBackground,
      preset.darkTokens.pageBackground,
    ),
    bodyText: validHexOr(rawDark?.bodyText, preset.darkTokens.bodyText),
    bodyLink: validHexOr(
      rawDark?.bodyLink,
      hasExplicitDarkBrand || customBrandActive
        ? adaptedDarkBrand
        : preset.darkTokens.bodyLink,
    ),
    sidebarBackground: validHexOr(
      rawDark?.sidebarBackground,
      preset.darkTokens.sidebarBackground,
    ),
    mutedText: validHexOr(rawDark?.mutedText, preset.darkTokens.mutedText),
    borderDivider: validHexOr(
      rawDark?.borderDivider,
      preset.darkTokens.borderDivider,
    ),
    containerBackground: darkContainer,
  };

  const fontKey =
    (effectiveTheme && typeof effectiveTheme.fontFamily === "string"
      ? effectiveTheme.fontFamily
      : undefined) ??
    (typeof rawTokens.fontFamily === "string"
      ? rawTokens.fontFamily
      : undefined) ??
    manifest.fontFamily;
  const font =
    (fontKey ? FONT_STACKS[fontKey] : undefined) ?? FONT_STACKS["system-sans"];

  const lightInk = ensureHexContrast(
    light.bodyLink,
    light.pageBackground,
    "#0F172A",
    4.5,
  );
  const darkInk = ensureHexContrast(
    dark.bodyLink,
    dark.pageBackground,
    "#F8FAFC",
    4.5,
  );

  return {
    light,
    dark,
    font,
    lightInk,
    darkInk,
    lightOnSolid: bestOnSolidColor(light.brandPrimary, "#0F172A"),
    darkOnSolid: bestOnSolidColor(dark.brandPrimary, "#090D11"),
  };
}

export function readerThemeVars(
  manifest: PublicationManifest,
  effectiveTheme: ThemeTokens | null,
): ReaderThemeVars {
  const dual = resolveDualModeTheme(manifest, effectiveTheme);
  return {
    "--reader-brand-light": dual.light.brandPrimary,
    "--reader-brand-dark": dual.dark.brandPrimary,
    "--reader-brand-ink-light": dual.lightInk,
    "--reader-brand-ink-dark": dual.darkInk,
    "--reader-brand-on-solid-light": dual.lightOnSolid,
    "--reader-brand-on-solid-dark": dual.darkOnSolid,
    "--reader-page-light": dual.light.pageBackground,
    "--reader-page-dark": dual.dark.pageBackground,
    "--reader-text-light": dual.light.bodyText,
    "--reader-text-dark": dual.dark.bodyText,
    "--reader-link-light": dual.light.bodyLink,
    "--reader-link-dark": dual.dark.bodyLink,
    "--reader-sidebar-light": dual.light.sidebarBackground,
    "--reader-sidebar-dark": dual.dark.sidebarBackground,
    "--reader-muted-light": dual.light.mutedText,
    "--reader-muted-dark": dual.dark.mutedText,
    "--reader-border-light": dual.light.borderDivider,
    "--reader-border-dark": dual.dark.borderDivider,
    "--reader-container-light": dual.light.containerBackground,
    "--reader-container-dark": dual.dark.containerBackground,
    "--reader-font": dual.font,
  };
}

export function readerThemeStyle(
  manifest: PublicationManifest,
  effectiveTheme: ThemeTokens | null,
): string {
  return Object.entries(readerThemeVars(manifest, effectiveTheme))
    .map(([key, value]) => `${key}:${value}`)
    .join(";");
}

export function isExternalAppearanceUrl(url: string): boolean {
  return url.startsWith("http://") || url.startsWith("https://");
}

export function resolveAppearanceHref(
  mountPrefix: string,
  url: string,
): string {
  return url.startsWith("/") ? withMountPrefix(mountPrefix, url) : url;
}

/** First visible document in navigation order for a target locale (for homeMode = "first-doc"). */
export function firstVisibleDocument(
  manifest: PublicationManifest,
  targetLocale: string,
): PublicationDocument | null {
  const pages = orderedPages(manifest, targetLocale);
  for (const page of pages) {
    const doc = manifest.documents.find(
      (candidate) =>
        candidate.documentId === page.documentId &&
        candidate.locale.target === targetLocale,
    );
    if (doc) return doc;
  }
  return (
    manifest.documents.find((doc) => doc.locale.target === targetLocale) ??
    manifest.documents[0] ??
    null
  );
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
