// P3-T041 Cmd/Ctrl+K quick search (ADR-058 §D6.2, spec §4.3.1).
//
// Browser-safe pure helpers shared by the quick-search palette, the static
// index endpoint and node --test: ranking, grouping, gateway URL and response
// normalization. Nothing here imports Node built-ins, so the bundled reader
// script can use the same rules the tests pin down.
import { withMountPrefix } from "./mountPrefix.ts";
import { readerMessages } from "./readerI18n.ts";

export type QuickSearchKind =
  "document" | "file" | "board" | "heading" | "faq" | "api" | "api_operation";

/** One searchable target of the current Publication. Routes are Site-internal. */
export interface QuickSearchItem {
  kind: QuickSearchKind;
  title: string;
  /** Context line under the title: parent document, group or snippet. */
  subtitle: string;
  /** Site-internal route, optionally carrying a `#blockId` fragment. */
  route: string;
  locale: string;
}

/** Rows are listed group by group in this order. */
export const QUICK_SEARCH_KIND_ORDER: readonly QuickSearchKind[] = [
  "document",
  "file",
  "board",
  "heading",
  "faq",
  "api",
  "api_operation",
];

/** Group headings in the shell Locale of the page the palette is opened on. */
export function quickSearchGroupLabels(
  locale: string | null | undefined,
): Record<QuickSearchKind, string> {
  return readerMessages(locale).quickSearch.groups;
}

/** Per-kind rows, so a broad query cannot crowd FAQ and API out of the list. */
export const QUICK_SEARCH_KIND_LIMITS: Record<QuickSearchKind, number> = {
  document: 5,
  file: 3,
  board: 3,
  heading: 4,
  faq: 3,
  api: 3,
  api_operation: 3,
};

/** Every group can reach its own cap, so no group is starved by the ones
 * listed before it; a caller may pass a smaller limit to trim from the tail. */
export const QUICK_SEARCH_LIMIT =
  QUICK_SEARCH_KIND_LIMITS.document +
  QUICK_SEARCH_KIND_LIMITS.file +
  QUICK_SEARCH_KIND_LIMITS.board +
  QUICK_SEARCH_KIND_LIMITS.heading +
  QUICK_SEARCH_KIND_LIMITS.faq +
  QUICK_SEARCH_KIND_LIMITS.api +
  QUICK_SEARCH_KIND_LIMITS.api_operation;
export const QUICK_SEARCH_SUGGESTION_LIMIT = 8;
/** Key repeat, paste and IME commits all settle before a request leaves. */
export const QUICK_SEARCH_DEBOUNCE_MS = 180;
/** Mirrors the full search page input, so both entry points agree. */
export const QUICK_SEARCH_MAX_QUERY = 200;
/** More rows than shown: Locale preference and kind limits still fill it. */
export const QUICK_SEARCH_GATEWAY_LIMIT = 24;
/** Snippet length of a gateway row; the full body stays on the search page. */
export const QUICK_SEARCH_SNIPPET_LENGTH = 80;

export function isQuickSearchKind(value: unknown): value is QuickSearchKind {
  return (
    typeof value === "string" &&
    (QUICK_SEARCH_KIND_ORDER as readonly string[]).includes(value)
  );
}

/** Whitespace-separated terms, compared case-insensitively as substrings. */
export function splitSearchTerms(query: string): string[] {
  return query
    .trim()
    .split(/\s+/)
    .filter((term) => term.length > 0)
    .slice(0, 8);
}

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function termPattern(terms: readonly string[]): RegExp | null {
  if (terms.length === 0) return null;
  try {
    return new RegExp(terms.map((term) => escapeRegExp(term)).join("|"), "giu");
  } catch {
    // A lone surrogate cannot form a Unicode pattern; it simply matches nothing.
    return null;
  }
}

export interface TextRange {
  start: number;
  end: number;
}

/**
 * Non-overlapping ranges of the query terms inside one raw string. The offsets
 * index the original text, so a caller can build text nodes and `<mark>`
 * elements without ever touching innerHTML.
 */
export function matchRanges(text: string, query: string): TextRange[] {
  const pattern = termPattern(splitSearchTerms(query));
  if (!pattern) return [];
  const ranges: TextRange[] = [];
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (ranges.length > 0 && start < ranges[ranges.length - 1].end) continue;
    ranges.push({ start, end });
    if (ranges.length >= 100) break;
  }
  return ranges;
}

interface Ranked {
  item: QuickSearchItem;
  /** 0 = title prefix, (0,1) = inside the title (earlier is lower), 1 = context only. */
  score: number;
  order: number;
}

/**
 * Final row order: group by kind, the reading Locale first inside a group,
 * then by score and finally by the original order (engine rank or nav order).
 */
function assembleRows(
  byKind: Map<QuickSearchKind, Ranked[]>,
  locale: string | null,
  limit: number,
): QuickSearchItem[] {
  const out: QuickSearchItem[] = [];
  for (const kind of QUICK_SEARCH_KIND_ORDER) {
    const rows = byKind.get(kind);
    if (!rows || rows.length === 0) continue;
    rows.sort((a, b) => {
      const otherA = locale !== null && a.item.locale !== locale ? 1 : 0;
      const otherB = locale !== null && b.item.locale !== locale ? 1 : 0;
      return otherA - otherB || a.score - b.score || a.order - b.order;
    });
    for (const row of rows) {
      if (out.length >= limit) return out;
      if (rows.indexOf(row) >= QUICK_SEARCH_KIND_LIMITS[kind]) break;
      out.push(row.item);
    }
  }
  return out;
}

function rankRows(
  items: readonly QuickSearchItem[],
): Map<QuickSearchKind, Ranked[]> {
  const byKind = new Map<QuickSearchKind, Ranked[]>();
  items.forEach((item, order) => {
    const rows = byKind.get(item.kind) ?? [];
    rows.push({ item, score: 0, order });
    byKind.set(item.kind, rows);
  });
  return byKind;
}

/** Order already-matched rows (gateway hits) into the palette list. */
export function orderQuickItems(
  items: readonly QuickSearchItem[],
  locale: string | null,
  limit: number = QUICK_SEARCH_LIMIT,
): QuickSearchItem[] {
  return assembleRows(rankRows(items), locale, limit);
}

/**
 * Client-side search over the serialized Publication index (static export and
 * offline fixture). Every term must occur in the title or the context line.
 */
export function searchQuickIndex(
  index: readonly QuickSearchItem[],
  query: string,
  locale: string | null,
  limit: number = QUICK_SEARCH_LIMIT,
): QuickSearchItem[] {
  const terms = splitSearchTerms(query);
  const any = termPattern(terms);
  if (!any) return [];
  const patterns: RegExp[] = [];
  for (const term of terms) {
    const pattern = termPattern([term]);
    if (pattern) patterns.push(pattern);
  }
  const byKind = new Map<QuickSearchKind, Ranked[]>();
  index.forEach((item, order) => {
    const haystack = `${item.title} ${item.subtitle}`;
    for (const pattern of patterns) {
      if (haystack.search(pattern) === -1) return;
    }
    const position = item.title.search(any);
    const score =
      position === 0
        ? 0
        : position > 0
          ? position / (item.title.length + 1)
          : 1;
    const rows = byKind.get(item.kind) ?? [];
    rows.push({ item, score, order });
    byKind.set(item.kind, rows);
  });
  return assembleRows(byKind, locale, limit);
}

/** Documents offered before anything is typed, in nav order, reading Locale first. */
export function suggestQuickItems(
  items: readonly QuickSearchItem[],
  locale: string | null,
  limit: number = QUICK_SEARCH_SUGGESTION_LIMIT,
): QuickSearchItem[] {
  return items
    .filter((item) => item.kind === "document")
    .map((item, order) => ({ item, order }))
    .sort((a, b) => {
      const otherA = locale !== null && a.item.locale !== locale ? 1 : 0;
      const otherB = locale !== null && b.item.locale !== locale ? 1 : 0;
      return otherA - otherB || a.order - b.order;
    })
    .slice(0, limit)
    .map((row) => row.item);
}

export interface QuickSearchGroup {
  kind: QuickSearchKind;
  label: string;
  /** `index` is the flat position used by ↑/↓ and `aria-activedescendant`. */
  rows: Array<{ item: QuickSearchItem; index: number }>;
}

/** Consecutive rows of one kind under a labelled group. */
export function groupQuickItems(
  items: readonly QuickSearchItem[],
  locale?: string | null,
): QuickSearchGroup[] {
  const labels = quickSearchGroupLabels(locale);
  const groups: QuickSearchGroup[] = [];
  items.forEach((item, index) => {
    let group = groups.find((candidate) => candidate.kind === item.kind);
    if (!group) {
      group = {
        kind: item.kind,
        label: labels[item.kind] ?? item.kind,
        rows: [],
      };
      groups.push(group);
    }
    group.rows.push({ item, index });
  });
  return groups;
}

/** Wrap ↑/↓ movement so the first row follows the last one. */
export function moveQuickSelection(
  active: number,
  delta: number,
  count: number,
): number {
  if (count <= 0) return 0;
  return (active + delta + count) % count;
}

/** Only a Site-internal path may become a destination; the gateway answer is
 * data, never a licence to send the reader to another origin. */
export function isSiteInternalRoute(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !/[\\\u0000-\u001f\u007f]/.test(value)
  );
}

function snippetOf(value: unknown): string {
  if (typeof value !== "string") return "";
  const plain = value
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > QUICK_SEARCH_SNIPPET_LENGTH
    ? `${plain.slice(0, QUICK_SEARCH_SNIPPET_LENGTH - 1)}…`
    : plain;
}

const HIT_KINDS: Record<string, QuickSearchKind> = {
  document: "document",
  faq: "faq",
  api_contract: "api",
};

const VALID_BLOCK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export type ReaderSearchMode = "hybrid" | "keyword_fallback";

export function searchResponseMode(payload: unknown): ReaderSearchMode | null {
  const mode = (payload as { searchMode?: unknown } | null)?.searchMode;
  return mode === "hybrid" || mode === "keyword_fallback" ? mode : null;
}

/**
 * Reader Search hits as palette rows. Unknown kinds and anything but a
 * Site-internal route are dropped; the engine order is kept for `orderQuickItems`.
 * Hybrid hits carrying `blockId`/`headingPath` route straight to `#blockId` and
 * surface the section path in the subtitle.
 */
export function itemsFromSearchResponse(payload: unknown): QuickSearchItem[] {
  const source = payload as { items?: unknown } | null;
  if (!source || !Array.isArray(source.items)) return [];
  const items: QuickSearchItem[] = [];
  for (const hit of source.items) {
    if (!hit || typeof hit !== "object") continue;
    const record = hit as Record<string, unknown>;
    const baseKind =
      typeof record.kind === "string" ? HIT_KINDS[record.kind] : undefined;
    const kind: QuickSearchKind | undefined =
      baseKind === "document" && record.documentKind === "file"
        ? "file"
        : baseKind === "document" && record.documentKind === "board"
          ? "board"
          : baseKind;
    if (!kind) continue;
    if (typeof record.title !== "string" || !record.title.trim()) continue;
    if (!isSiteInternalRoute(record.route)) continue;
    let route = record.route;
    if (
      typeof record.blockId === "string" &&
      VALID_BLOCK_ID.test(record.blockId) &&
      !route.includes("#")
    ) {
      route = `${route}#${record.blockId}`;
    }
    const headingPath = Array.isArray(record.headingPath)
      ? record.headingPath.filter(
          (seg): seg is string => typeof seg === "string" && seg.trim() !== "",
        )
      : [];
    const snippet = snippetOf(record.bodySnippet);
    const subtitle =
      headingPath.length > 0 && snippet
        ? `${headingPath.join(" › ")} · ${snippet}`
        : headingPath.length > 0
          ? headingPath.join(" › ")
          : snippet;
    items.push({
      kind,
      title: record.title.trim(),
      subtitle,
      route,
      locale: typeof record.locale === "string" ? record.locale : "",
    });
  }
  return items;
}

/** Shape check of the lazily fetched static index. */
export function parseQuickSearchIndex(payload: unknown): QuickSearchItem[] {
  if (!Array.isArray(payload)) return [];
  const items: QuickSearchItem[] = [];
  for (const entry of payload) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (!isQuickSearchKind(record.kind)) continue;
    if (typeof record.title !== "string" || !record.title.trim()) continue;
    if (!isSiteInternalRoute(record.route)) continue;
    items.push({
      kind: record.kind,
      title: record.title,
      subtitle: typeof record.subtitle === "string" ? record.subtitle : "",
      route: record.route,
      locale: typeof record.locale === "string" ? record.locale : "",
    });
  }
  return items;
}

/** Same-origin `_gateway/search` URL; `endpoint` is already mount-prefixed. */
export function quickSearchGatewayUrl(
  endpoint: string,
  query: string,
  limit: number = QUICK_SEARCH_GATEWAY_LIMIT,
): string {
  const params = new URLSearchParams();
  params.set("q", query.trim());
  params.set("offset", "0");
  params.set("limit", String(limit));
  return `${endpoint}?${params.toString()}`;
}

export type QuickSearchFailure = "needs-login" | "forbidden" | "unavailable";

/** 401 asks for a login, 403 says the reader may not search; nothing else is
 * ever rendered from a denied answer. */
export function gatewayFailure(status: number): QuickSearchFailure | null {
  if (status === 401) return "needs-login";
  if (status === 403) return "forbidden";
  return status === 200 ? null : "unavailable";
}

export type QuickSearchMode = "gateway" | "local";

/** Serialized into every page; managed HTML carries same-origin paths only. */
export interface QuickSearchConfig {
  /** `gateway` for the managed runtime, `local` for static export / fixture. */
  mode: QuickSearchMode;
  mountPrefix: string;
  /** Locale of the page the palette was opened on; rows in it come first. */
  locale: string | null;
  /** Rows offered before anything is typed. */
  suggestions: QuickSearchItem[];
  /** Managed runtime only: the mount-prefixed same-origin search gateway. */
  endpoint?: string;
  /** Static modes only: the lazily fetched Publication index. */
  indexUrl?: string;
  /** The full search page, when it has a search service behind it. */
  searchUrl?: string;
  /** P9-T009: true only on managed sites where reader_qa_enabled is active. */
  qaEnabled?: boolean;
}

/** Destination of one row, kept inside the managed entrypoint prefix. */
export function quickSearchHref(
  config: Pick<QuickSearchConfig, "mountPrefix">,
  item: Pick<QuickSearchItem, "route">,
): string {
  return withMountPrefix(config.mountPrefix, item.route);
}
