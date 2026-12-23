// P3-T046 SEO metadata, robots.txt, sitemap.xml, JSON-LD, and redirect URL helpers
// (ADR-068 §D3, seo-redirects-and-ai-ready-spec.md §2–§4).
//
// Pure functions only: no Astro runtime, DOM, or filesystem dependencies.

import type { PublicationManifest, RuntimeSiteDistribution } from "../types";
import { apiIndexRoute } from "./api.ts";
import {
  DEFAULT_SITE_DISTRIBUTION,
  effectiveSiteDistribution,
  registerCacheInvalidator,
} from "./multiSiteCache.ts";
import { withMountPrefix } from "./routes.ts";
import { faqEntriesForLocale, faqIndexRoute } from "./site.ts";

export const SEO_AND_AI_EXACT_PATHS: ReadonlySet<string> = new Set([
  "/robots.txt",
  "/sitemap.xml",
  "/llms.txt",
  "/llms-full.txt",
]);

/**
 * Static asset guard for Astro middleware. Explicitly excludes `/robots.txt`,
 * `/sitemap.xml`, `/llms.txt`, `/llms-full.txt`, and `*.md` routes so they are
 * never misclassified as static files and handed to `next()` as 404s.
 */
export function isStaticAsset(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  if (SEO_AND_AI_EXACT_PATHS.has(lower) || lower.endsWith(".md")) {
    return false;
  }
  return (
    pathname.startsWith("/_astro/") ||
    pathname.startsWith("/_image") ||
    /\.[A-Za-z0-9]+$/.test(pathname)
  );
}

export interface BuildRobotsTxtOptions {
  accessMode: "public" | "restricted" | string;
  distribution?: Partial<RuntimeSiteDistribution> | null;
  canonicalBaseUrl?: string | null;
}

export interface BuildSitemapXmlOptions {
  manifest: PublicationManifest;
  accessMode?: "public" | "restricted" | string;
  distribution?: Partial<RuntimeSiteDistribution> | null;
  canonicalBaseUrl?: string | null;
  lastmod?: string | null;
  excludedInnerPaths?: Iterable<string>;
}

export interface SeoBreadcrumbInput {
  label: string;
  /** Site-internal route (without mountPrefix) or null when unlinked. */
  innerRoute?: string | null;
}

export interface SeoFaqItemInput {
  question: string;
  answerText: string;
}

export type SeoPageKind =
  | "home"
  | "document"
  | "file"
  | "board"
  | "faq"
  | "faq-index"
  | "api"
  | "api-index"
  | "other";

export interface BuildPageSeoMetaOptions {
  manifest: PublicationManifest;
  title: string;
  siteName: string;
  description?: string | null;
  /** Site-internal route (e.g. "/" or "/en/v1/guide"), null for search/404. */
  innerPath: string | null;
  canonicalBaseUrl?: string | null;
  mountPrefix?: string | null;
  distribution?: Partial<RuntimeSiteDistribution> | null;
  pageKind?: SeoPageKind;
  locale?: string | null;
  logoAssetUrl?: string | null;
  noIndex?: boolean;
  breadcrumbs?: SeoBreadcrumbInput[];
  faqItems?: SeoFaqItemInput[];
}

export interface ComputedPageSeoMeta {
  isRestricted: boolean;
  noIndex: boolean;
  canonicalUrl: string | null;
  description: string | null;
  ogTitle: string;
  ogDescription: string | null;
  ogType: "website" | "article";
  ogUrl: string | null;
  ogSiteName: string;
  ogImage: string | null;
  twitterCard: "summary" | "summary_large_image";
  twitterTitle: string;
  twitterDescription: string | null;
  markdownAlternateHref: string | null;
  jsonLdScripts: string[];
}

const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;

const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => XML_ESCAPES[ch]);
}

/** Escape `</` inside inline JSON-LD script blocks to prevent `</script>` XSS. */
export function safeJsonLdStringify(data: unknown): string {
  return JSON.stringify(data)
    .replace(/<\//g, "\\u003c/")
    .replace(/</g, "\\u003c");
}

export function normalizeCanonicalBaseUrl(
  raw: string | null | undefined,
): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  return trimmed.replace(/\/+$/, "");
}

function normalizeInnerRoute(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/") return "/";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/\/+$/, "") || "/";
}

export function buildCanonicalUrl(
  canonicalBaseUrl: string | null | undefined,
  innerPath: string | null | undefined,
): string | null {
  const base = normalizeCanonicalBaseUrl(canonicalBaseUrl);
  if (!base || innerPath === null || innerPath === undefined) return null;
  const normalized = normalizeInnerRoute(innerPath);
  return normalized === "/" ? `${base}/` : `${base}${normalized}`;
}

export function buildMarkdownAlternateHref(options: {
  canonicalBaseUrl?: string | null;
  mountPrefix?: string | null;
  innerPath?: string | null;
}): string | null {
  if (options.innerPath === null || options.innerPath === undefined) {
    return null;
  }
  const normalized = normalizeInnerRoute(options.innerPath);
  const mdInner =
    normalized === "/"
      ? "/index.md"
      : normalized.toLowerCase().endsWith(".md")
        ? normalized
        : `${normalized}.md`;
  const base = normalizeCanonicalBaseUrl(options.canonicalBaseUrl);
  if (base) {
    return `${base}${mdInner}`;
  }
  return withMountPrefix(options.mountPrefix ?? "", mdInner);
}

export function truncateSeoText(
  raw: string | null | undefined,
  maxLength = 160,
): string {
  const collapsed = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!collapsed || maxLength <= 0) return "";
  if (collapsed.length <= maxLength) return collapsed;
  if (maxLength === 1) return collapsed.slice(0, 1);
  return `${collapsed.slice(0, maxLength - 1).trimEnd()}…`;
}

/**
 * Generate `/robots.txt` content (spec §2.2):
 * - Restricted sites and `robotsDisallowAll` sites strictly emit `Disallow: /`
 *   with no `Sitemap:` and no custom extra rules.
 * - Public indexable sites emit default allow/disallow rules, sanitized extra
 *   rules (never allowing `Sitemap:` injection), and `Sitemap:` when base URL is known.
 */
export function buildRobotsTxt(options: BuildRobotsTxtOptions): string {
  const dist = effectiveSiteDistribution(options.distribution);
  if (options.accessMode === "restricted" || dist.robotsDisallowAll) {
    return "User-agent: *\nDisallow: /\n";
  }

  const lines = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /_auth/",
    "Disallow: /_gateway/",
    "Disallow: /search",
    "Disallow: /_mcp",
  ];

  const extraLines = dist.robotsExtraRules
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^sitemap\s*:/i.test(line));

  if (extraLines.length > 0) {
    lines.push("", ...extraLines);
  }

  const base = normalizeCanonicalBaseUrl(options.canonicalBaseUrl);
  if (base) {
    lines.push("", `Sitemap: ${base}/sitemap.xml`);
  }

  return `${lines.join("\n")}\n`;
}

function isSitemapExcludedPath(
  innerPath: string,
  excludedSet: ReadonlySet<string>,
): boolean {
  if (excludedSet.has(innerPath)) return true;
  const lower = innerPath.toLowerCase();
  if (
    lower === "/search" ||
    lower === "/404" ||
    lower === "/robots.txt" ||
    lower === "/sitemap.xml" ||
    lower === "/llms.txt" ||
    lower === "/llms-full.txt" ||
    lower === "/_healthz" ||
    lower === "/_mcp" ||
    lower.endsWith(".md")
  ) {
    return true;
  }
  for (const prefix of ["/_auth", "/_gateway", "/_pub", "/_internal"]) {
    if (lower === prefix || lower.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

/**
 * Generate `/sitemap.xml` for public indexable sites (spec §2.3).
 * Returns `null` when restricted, `robotsDisallowAll=true`, or `canonicalBaseUrl`
 * is missing/invalid (callers return 404).
 */
export function buildSitemapXml(
  options: BuildSitemapXmlOptions,
): string | null {
  const accessMode =
    options.accessMode ?? options.manifest.site?.access?.mode ?? "public";
  const dist = effectiveSiteDistribution(options.distribution);
  if (accessMode === "restricted" || dist.robotsDisallowAll) {
    return null;
  }
  const base = normalizeCanonicalBaseUrl(options.canonicalBaseUrl);
  if (!base) return null;

  const excluded = new Set<string>();
  for (const raw of options.excludedInnerPaths ?? []) {
    excluded.add(normalizeInnerRoute(raw));
  }

  const candidates: string[] = ["/"];
  for (const doc of options.manifest.documents) {
    if (doc?.route) candidates.push(doc.route);
  }
  if (options.manifest.version === 3) {
    for (const file of options.manifest.files ?? []) {
      if (file?.route) candidates.push(file.route);
    }
    for (const board of options.manifest.boards ?? []) {
      if (board?.route) candidates.push(board.route);
    }
  }
  for (const locale of options.manifest.locales.targets) {
    const entries = faqEntriesForLocale(options.manifest, locale);
    if (entries.length > 0) {
      const faqIndex = faqIndexRoute(options.manifest, locale);
      if (faqIndex) candidates.push(faqIndex);
    }
    const apiIndex = apiIndexRoute(options.manifest, locale);
    if (apiIndex) candidates.push(apiIndex);
  }
  for (const faq of options.manifest.faqs) {
    if (faq?.route) candidates.push(faq.route);
  }
  for (const api of options.manifest.apis) {
    if (api?.route) candidates.push(api.route);
  }

  const seen = new Set<string>();
  const routes: string[] = [];
  for (const raw of candidates) {
    const normalized = normalizeInnerRoute(raw);
    if (seen.has(normalized) || isSitemapExcludedPath(normalized, excluded)) {
      continue;
    }
    seen.add(normalized);
    routes.push(normalized);
  }

  const manifestGeneratedAt = (
    options.manifest as unknown as { generatedAt?: unknown }
  )?.generatedAt;
  const rawLastmod =
    typeof options.lastmod === "string" && options.lastmod.trim()
      ? options.lastmod.trim()
      : typeof manifestGeneratedAt === "string" && manifestGeneratedAt.trim()
        ? manifestGeneratedAt.trim()
        : null;
  const lastmod =
    rawLastmod && ISO_TIMESTAMP_PATTERN.test(rawLastmod) ? rawLastmod : null;

  const urlNodes = routes
    .map((route) => {
      const loc = route === "/" ? `${base}/` : `${base}${route}`;
      const lastmodXml = lastmod
        ? `\n    <lastmod>${escapeXml(lastmod)}</lastmod>`
        : "";
      return `  <url>\n    <loc>${escapeXml(loc)}</loc>${lastmodXml}\n  </url>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urlNodes}\n</urlset>\n`;
}

/**
 * Append incoming request query string to a resolved redirect `location` (spec §3.2).
 * When `targetLocation` already contains query parameters, target parameters win on
 * key conflict and non-conflicting incoming parameters are preserved.
 */
export function resolveRedirectLocationWithQuery(
  targetLocation: string,
  requestSearch: string,
): string {
  const search = requestSearch ?? "";
  if (!search || search === "?") return targetLocation;

  const hashIdx = targetLocation.indexOf("#");
  const beforeHash =
    hashIdx >= 0 ? targetLocation.slice(0, hashIdx) : targetLocation;
  const hashPart = hashIdx >= 0 ? targetLocation.slice(hashIdx) : "";

  const queryIdx = beforeHash.indexOf("?");
  if (queryIdx < 0) {
    const normalizedSearch = search.startsWith("?") ? search : `?${search}`;
    return `${beforeHash}${normalizedSearch}${hashPart}`;
  }

  const basePart = beforeHash.slice(0, queryIdx);
  const existingQuery = beforeHash.slice(queryIdx + 1);
  const targetParams = new URLSearchParams(existingQuery);
  const incomingParams = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  const merged = new URLSearchParams(targetParams);
  for (const [key, value] of incomingParams.entries()) {
    if (!targetParams.has(key)) {
      merged.append(key, value);
    }
  }
  const mergedStr = merged.toString();
  return mergedStr
    ? `${basePart}?${mergedStr}${hashPart}`
    : `${basePart}${hashPart}`;
}

function resolveAbsoluteAssetUrl(
  canonicalBaseUrl: string | null | undefined,
  assetUrl: string | null | undefined,
): string | null {
  if (!assetUrl) return null;
  if (/^https?:\/\//i.test(assetUrl)) return assetUrl;
  const base = normalizeCanonicalBaseUrl(canonicalBaseUrl);
  if (!base) return assetUrl;
  try {
    return new URL(assetUrl, base).toString();
  } catch {
    return assetUrl;
  }
}

export function buildPageSeoMeta(
  options: BuildPageSeoMetaOptions,
): ComputedPageSeoMeta {
  const isRestricted = options.manifest.site?.access?.mode === "restricted";
  const dist = options.distribution
    ? effectiveSiteDistribution(options.distribution)
    : DEFAULT_SITE_DISTRIBUTION;
  const noIndex =
    isRestricted || dist.robotsDisallowAll || options.noIndex === true;

  if (isRestricted) {
    return {
      isRestricted: true,
      noIndex: true,
      canonicalUrl: null,
      description: null,
      ogTitle: options.title,
      ogDescription: null,
      ogType: options.pageKind === "home" ? "website" : "article",
      ogUrl: null,
      ogSiteName: options.siteName,
      ogImage: null,
      twitterCard: "summary",
      twitterTitle: options.title,
      twitterDescription: null,
      markdownAlternateHref: null,
      jsonLdScripts: [],
    };
  }

  const pageKind = options.pageKind ?? "other";
  const canonicalUrl = buildCanonicalUrl(
    options.canonicalBaseUrl,
    options.innerPath,
  );
  const description = truncateSeoText(options.description, 160) || null;
  const ogImage = resolveAbsoluteAssetUrl(
    options.canonicalBaseUrl,
    options.logoAssetUrl,
  );
  const ogType: "website" | "article" =
    pageKind === "home" || pageKind === "other" ? "website" : "article";

  const supportsMarkdown =
    pageKind === "home" ||
    pageKind === "document" ||
    pageKind === "faq" ||
    pageKind === "api";
  const markdownAlternateHref =
    dist.markdownEndpointsEnabled && supportsMarkdown && !options.noIndex
      ? buildMarkdownAlternateHref({
          canonicalBaseUrl: options.canonicalBaseUrl,
          mountPrefix: options.mountPrefix,
          innerPath: options.innerPath,
        })
      : null;

  const jsonLdItems: unknown[] = [];
  if (!options.noIndex) {
    if (pageKind === "home") {
      const siteHomeUrl = buildCanonicalUrl(options.canonicalBaseUrl, "/");
      jsonLdItems.push({
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: options.siteName,
        ...(description ? { description } : {}),
        ...(siteHomeUrl ? { url: siteHomeUrl } : {}),
      });
    } else if (pageKind === "document") {
      const graph: unknown[] = [
        {
          "@type": "TechArticle",
          headline: options.title,
          ...(description ? { description } : {}),
          ...(options.locale ? { inLanguage: options.locale } : {}),
          ...(canonicalUrl
            ? { url: canonicalUrl, mainEntityOfPage: canonicalUrl }
            : {}),
          isPartOf: {
            "@type": "WebSite",
            name: options.siteName,
          },
        },
      ];
      if (options.breadcrumbs && options.breadcrumbs.length > 0) {
        graph.push({
          "@type": "BreadcrumbList",
          itemListElement: options.breadcrumbs.map((crumb, index) => {
            const itemUrl = crumb.innerRoute
              ? buildCanonicalUrl(options.canonicalBaseUrl, crumb.innerRoute)
              : null;
            return {
              "@type": "ListItem",
              position: index + 1,
              name: crumb.label,
              ...(itemUrl ? { item: itemUrl } : {}),
            };
          }),
        });
      }
      jsonLdItems.push({
        "@context": "https://schema.org",
        "@graph": graph,
      });
    } else if (
      (pageKind === "faq" || pageKind === "faq-index") &&
      options.faqItems &&
      options.faqItems.length > 0
    ) {
      jsonLdItems.push({
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: options.faqItems.map((item) => ({
          "@type": "Question",
          name: item.question,
          acceptedAnswer: {
            "@type": "Answer",
            text: item.answerText,
          },
        })),
      });
    }
  }

  return {
    isRestricted: false,
    noIndex,
    canonicalUrl,
    description,
    ogTitle: options.title,
    ogDescription: description,
    ogType,
    ogUrl: canonicalUrl,
    ogSiteName: options.siteName,
    ogImage,
    twitterCard: ogImage ? "summary_large_image" : "summary",
    twitterTitle: options.title,
    twitterDescription: description,
    markdownAlternateHref,
    jsonLdScripts: jsonLdItems.map((item) => safeJsonLdStringify(item)),
  };
}

const SITEMAP_CACHE_MAX = 16;
const sitemapCache = new Map<string, string | null>();

export function sitemapCacheKey(
  buildId: string,
  canonicalBaseUrl: string,
  distribution: RuntimeSiteDistribution | undefined,
  siteId = "",
): string {
  const dist = effectiveSiteDistribution(distribution);
  return [
    buildId,
    siteId,
    canonicalBaseUrl,
    dist.robotsDisallowAll ? "robots1" : "robots0",
    dist.robotsExtraRules,
  ].join("\u0000");
}

export function getCachedSitemapXml(key: string): string | null | undefined {
  return sitemapCache.get(key);
}

export function setCachedSitemapXml(key: string, xml: string): void {
  if (sitemapCache.size >= SITEMAP_CACHE_MAX) {
    const oldest = sitemapCache.keys().next().value;
    if (oldest !== undefined) sitemapCache.delete(oldest);
  }
  sitemapCache.set(key, xml);
}

export function clearSitemapCache(buildId?: string, siteId?: string): number {
  if (!buildId && !siteId) {
    const count = sitemapCache.size;
    sitemapCache.clear();
    return count;
  }
  let removed = 0;
  for (const key of sitemapCache.keys()) {
    const parts = key.split("\u0000");
    if ((buildId && parts[0] === buildId) || (siteId && parts[1] === siteId)) {
      sitemapCache.delete(key);
      removed += 1;
    }
  }
  return removed;
}

registerCacheInvalidator(({ buildId, siteId }) => {
  clearSitemapCache(buildId, siteId);
});
