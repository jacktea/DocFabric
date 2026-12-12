// P5-T005 reader search page helpers. Pure logic only: every renderer input
// is escaped before the fixed <mark> highlight tags are restored, URL state is
// a shareable query string, pagination math never invents results, and the
// type/category filters stay within the exact queried Publication family.
// The browser talks only to the Core gateway (ADR-030: never to the engine).

import { readerMessages } from "./readerI18n.ts";

/** The fixed reader page size; the prototype's result list and pagination. */
export const READER_SEARCH_PAGE_SIZE = 10;

/** Contract bounds of the searchSite limit parameter. */
export const READER_SEARCH_MAX_LIMIT = 100;

/** Delivered reader projection kinds. P6-T007 adds API definitions pinned to
 * the exact Active Publication, alongside documents and FAQs. */
export const READER_SEARCH_KINDS = ["document", "faq", "api_contract"] as const;
export type ReaderSearchKind = (typeof READER_SEARCH_KINDS)[number];

export const FAQ_CATEGORY_KEY_PATTERN = /^cat-[0-9a-f]{12}$/;

export interface SearchPageConfig {
  /** P3-T022 managed same-origin gateway, already mount-prefixed. */
  searchEndpoint?: string;
  /** Static SSG export only: explicit Core origin and Site identity. */
  siteId?: string;
  coreBaseUrl?: string;
  /** Managed entrypoint prefix for same-origin fetches. */
  mountPrefix?: string;
}

/** Escape every HTML character; the only markup ever restored afterwards is
 * the engine's fixed <mark>/</mark> highlight pair. */
export function escapeHighlightHtml(value: string): string {
  const escaped = value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  return escaped
    .replace(/&lt;mark&gt;/g, "<mark>")
    .replace(/&lt;\/mark&gt;/g, "</mark>");
}

/** One shareable search URL for the given query/filters/page. Empty segments
 * are dropped so the clean form submits to /search itself. `mountPrefix` keeps
 * history/pagination links inside a managed entrypoint (P3-T021). */
export function buildSearchUrl(
  query: string,
  locale: string | null,
  page: number,
  kind: ReaderSearchKind | null = null,
  category: string | null = null,
  mountPrefix: string = "",
): string {
  const params = new URLSearchParams();
  const q = query.trim();
  if (q) params.set("q", q);
  if (locale) params.set("locale", locale);
  if (kind) params.set("kind", kind);
  if (category) params.set("category", category);
  const offset = Math.max(0, page) * READER_SEARCH_PAGE_SIZE;
  if (offset > 0) params.set("offset", String(offset));
  const querystring = params.toString();
  const base = `${mountPrefix}/search`;
  return querystring ? `${base}?${querystring}` : base;
}

export interface SearchUrlState {
  query: string;
  locale: string | null;
  kind: ReaderSearchKind | null;
  category: string | null;
  offset: number;
}

/** Parse the shareable URL state. Unknown or out-of-range values fall back to
 * the defaults instead of erroring: a hand-edited URL can never crash the
 * reader, and an internal category id never becomes a filter. */
export function parseSearchUrl(search: string): SearchUrlState {
  const params = new URLSearchParams(search);
  const localeRaw = params.get("locale") ?? "";
  const kindRaw = params.get("kind") ?? "";
  const categoryRaw = params.get("category") ?? "";
  const offsetRaw = Number.parseInt(params.get("offset") ?? "0", 10);
  return {
    query: (params.get("q") ?? "").trim(),
    locale: /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(localeRaw)
      ? localeRaw
      : null,
    kind: (READER_SEARCH_KINDS as readonly string[]).includes(kindRaw)
      ? (kindRaw as ReaderSearchKind)
      : null,
    category: FAQ_CATEGORY_KEY_PATTERN.test(categoryRaw) ? categoryRaw : null,
    offset: Number.isInteger(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0,
  };
}

/** First result index shown by the pagination caption ("Showing X–Y of N"). */
export function paginationWindow(
  total: number,
  offset: number,
  limit: number,
): {
  from: number;
  to: number;
} {
  if (total <= 0) return { from: 0, to: 0 };
  const from = offset + 1;
  const to = Math.min(total, offset + limit);
  return { from, to: Math.max(from, to) };
}

/** Number of pages for the pagination rail, always at least one so a single
 * page still renders its caption. */
export function pageCount(total: number, limit: number): number {
  if (limit < 1) return 1;
  return Math.max(1, Math.ceil(total / limit));
}

/** Visible page indices of the pagination rail with one ellipsis slot between
 * non-adjacent runs. A long result set never renders one link per page. */
export type PaginationPageItem = number | "gap";

export function paginationPageItems(
  totalPages: number,
  currentPage: number,
  radius = 1,
): PaginationPageItem[] {
  if (totalPages <= 0) return [];
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index);
  }
  const first = Math.max(0, currentPage - radius);
  const last = Math.min(totalPages - 1, currentPage + radius);
  const visible = new Set<number>([0, totalPages - 1]);
  for (let page = first; page <= last; page += 1) visible.add(page);
  if (first <= 1) visible.add(1);
  if (last >= totalPages - 2) visible.add(totalPages - 2);
  const pages = [...visible].sort((a, b) => a - b);
  const items: PaginationPageItem[] = [];
  let previous: number | null = null;
  for (const page of pages) {
    if (previous !== null && page - previous > 1) items.push("gap");
    items.push(page);
    previous = page;
  }
  return items;
}

export interface SearchFacets {
  kinds: Record<string, number>;
  locales: Record<string, number>;
  faqCategories?: Record<string, number>;
}

/** Locale filter rows derived from the facet counts of the exact queried
 * family. Sorted for stable rendering; the active locale keeps its place. */
export function localeFilterRows(
  facets: SearchFacets,
  activeLocale: string | null,
): Array<{ locale: string; count: number; active: boolean }> {
  return Object.entries(facets.locales)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([locale, count]) => ({
      locale,
      count,
      active: activeLocale === locale,
    }));
}

/** The content-type filter rows. Documents, FAQs and API definitions are all
 * real projection types since P6-T007; every count is the engine facet of the
 * exact current-Publication family. */
export function kindFilterRows(
  facets: SearchFacets,
  locale?: string | null,
): Array<{
  kind: string;
  label: string;
  count: number | null;
  enabled: boolean;
}> {
  const t = readerMessages(locale).searchPage;
  return [
    {
      kind: "document",
      label: t.kindDocument,
      count: facets.kinds["document"] ?? 0,
      enabled: true,
    },
    {
      kind: "faq",
      label: t.kindFaq,
      count: facets.kinds["faq"] ?? 0,
      enabled: true,
    },
    {
      kind: "api_contract",
      label: t.kindApi,
      count: facets.kinds["api_contract"] ?? 0,
      enabled: true,
    },
  ];
}

/** Total deliverable hits in the current facet family ("全部类型"). */
export function totalKindCount(facets: SearchFacets): number {
  return (
    (facets.kinds["document"] ?? 0) +
    (facets.kinds["faq"] ?? 0) +
    (facets.kinds["api_contract"] ?? 0)
  );
}

export interface FaqCategoryRow {
  key: string;
  name: string;
  count: number;
  active: boolean;
}

/** FAQ category filter rows: counts are the engine facet of the same queried
 * Publication family, names come from the same frozen payloads baked at build
 * time. An unknown opaque key is rendered without inventing a name. */
export function faqCategoryRows(
  facets: SearchFacets,
  names: Record<string, string>,
  activeCategory: string | null,
  locale?: string | null,
): FaqCategoryRow[] {
  return Object.entries(facets.faqCategories ?? {})
    .filter(([key]) => FAQ_CATEGORY_KEY_PATTERN.test(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, count]) => ({
      key,
      name: names[key] ?? readerMessages(locale).searchPage.unnamedCategory,
      count,
      active: activeCategory === key,
    }));
}

/** Build the gateway URL for one search request. The managed runtime only
 * serializes the mount-prefixed same-origin endpoint; the explicit Core
 * origin + Site form remains for the standalone static export. */
export function searchApiUrl(
  config: SearchPageConfig,
  query: string,
  locale: string | null,
  offset: number,
  kind: ReaderSearchKind | null = null,
  category: string | null = null,
): string {
  const params = new URLSearchParams();
  params.set("q", query.trim());
  if (locale) params.set("locale", locale);
  if (kind) params.set("kind", kind);
  if (category) params.set("category", category);
  params.set("offset", String(offset));
  params.set("limit", String(READER_SEARCH_PAGE_SIZE));
  if (config.searchEndpoint) {
    return `${config.searchEndpoint}?${params.toString()}`;
  }
  const base = (config.coreBaseUrl ?? "").replace(/\/$/, "");
  const mountPrefix = config.mountPrefix ?? "";
  return `${mountPrefix}${base}/api/v1/public/sites/${config.siteId}/search?${params.toString()}`;
}
