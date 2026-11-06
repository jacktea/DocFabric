// P4-T005 reader search page helpers. Pure logic only: every renderer input
// is escaped before the fixed <mark> highlight tags are restored, URL state is
// a shareable query string, and pagination math never invents results. The
// browser talks only to the Core gateway (ADR-030: never to the engine).

/** The fixed reader page size; the prototype's result list and pagination. */
export const READER_SEARCH_PAGE_SIZE = 10;

/** Contract bounds of the searchSite limit parameter. */
export const READER_SEARCH_MAX_LIMIT = 100;

export interface SearchPageConfig {
  siteId: string;
  coreBaseUrl: string;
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

/** One shareable search URL for the given query/locale/page. Empty segments
 * are dropped so the clean form submits to /search itself. */
export function buildSearchUrl(
  query: string,
  locale: string | null,
  page: number,
): string {
  const params = new URLSearchParams();
  const q = query.trim();
  if (q) params.set("q", q);
  if (locale) params.set("locale", locale);
  const offset = Math.max(0, page) * READER_SEARCH_PAGE_SIZE;
  if (offset > 0) params.set("offset", String(offset));
  const querystring = params.toString();
  return querystring ? `/search?${querystring}` : "/search";
}

export interface SearchUrlState {
  query: string;
  locale: string | null;
  offset: number;
}

/** Parse the shareable URL state. Unknown or out-of-range values fall back to
 * the defaults instead of erroring: a hand-edited URL can never crash the
 * reader. */
export function parseSearchUrl(search: string): SearchUrlState {
  const params = new URLSearchParams(search);
  const localeRaw = params.get("locale") ?? "";
  const offsetRaw = Number.parseInt(params.get("offset") ?? "0", 10);
  return {
    query: (params.get("q") ?? "").trim(),
    locale: /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(localeRaw)
      ? localeRaw
      : null,
    offset: Number.isInteger(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0,
  };
}

/** First result index shown by the pagination caption ("显示第 X 至 Y 条"). */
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

export interface SearchFacets {
  kinds: Record<string, number>;
  locales: Record<string, number>;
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

/** The content-type filter rows. V1 indexes documents only; FAQ and API are
 * honest later-phase entries and never pretend to have counts. */
export function kindFilterRows(facets: SearchFacets): Array<{
  kind: string;
  label: string;
  count: number | null;
  enabled: boolean;
}> {
  return [
    {
      kind: "document",
      label: "产品文档",
      count: facets.kinds["document"] ?? 0,
      enabled: true,
    },
    { kind: "faq", label: "常见问题 FAQ", count: null, enabled: false },
    { kind: "api_contract", label: "API 契约", count: null, enabled: false },
  ];
}

/** Build the anonymous gateway URL for one search request. */
export function searchApiUrl(
  config: SearchPageConfig,
  query: string,
  locale: string | null,
  offset: number,
): string {
  const base = config.coreBaseUrl.replace(/\/$/, "");
  const params = new URLSearchParams();
  params.set("q", query.trim());
  if (locale) params.set("locale", locale);
  params.set("offset", String(offset));
  params.set("limit", String(READER_SEARCH_PAGE_SIZE));
  return `${base}/api/v1/public/sites/${config.siteId}/search?${params.toString()}`;
}
