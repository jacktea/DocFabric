// P3-T041 quick search index, suggestions and page config (server side).
//
// Static export and the offline fixture have no search service, so the palette
// searches a serialized index of the frozen Publication: documents, their h2–h4
// headings, FAQs and API endpoints. The managed runtime asks the same-origin
// gateway instead, so its page config carries only a handful of suggestions.
import type { NavNode, PublicationManifest } from "../types.ts";
import type { ReaderSource } from "./loader.ts";
import { loadApiPayload, remoteReaderConfig } from "./loader.ts";
import {
  buildApiSubpageIndex,
  operationAnchor,
  shouldSplitApiPages,
} from "./api.ts";
import { orderedPages, tocOf } from "./site.ts";
import { gatewaySearchEndpoint } from "./sameOriginGateway.ts";
import { withMountPrefix } from "./mountPrefix.ts";
import { readerMessages } from "./readerI18n.ts";
import {
  QUICK_SEARCH_SUGGESTION_LIMIT,
  type QuickSearchConfig,
  type QuickSearchItem,
} from "./quickSearch.ts";

/** Label of the closest Folder around every document, per Locale (the most
 * specific one wins; a page outside every group has no entry). */
function groupLabels(
  manifest: PublicationManifest,
  locale: string,
): Map<string, string> {
  const labels = new Map<string, string>();
  const tree = manifest.navigation.find((n) => n.targetLocale === locale);
  const visit = (nodes: NavNode[] | undefined, group: string | null): void => {
    for (const node of nodes ?? []) {
      if (node.kind === "group") {
        visit(node.children, node.label);
        continue;
      }
      const documentId = node.target.documentId;
      if (group && typeof documentId === "string") {
        labels.set(documentId, group);
      }
      visit(node.children, group);
    }
  };
  if (tree) visit(tree.items, null);
  return labels;
}

/**
 * Documents offered before anything is typed: the reading Locale in nav order,
 * then the default Locale when the reading one has no document at all.
 */
export function quickSearchSuggestions(
  manifest: PublicationManifest,
  locale: string | null,
  limit: number = QUICK_SEARCH_SUGGESTION_LIMIT,
): QuickSearchItem[] {
  const pages =
    locale !== null
      ? orderedPages(manifest, locale)
      : manifest.locales.targets.length > 0
        ? orderedPages(manifest, manifest.locales.targets[0])
        : [];
  const fallback =
    pages.length === 0 ? orderedPages(manifest, manifest.locales.default) : [];
  const seen = new Set<string>();
  const items: QuickSearchItem[] = [];
  // One document can hang under several navigation nodes; offer it once.
  for (const page of [...pages, ...fallback]) {
    if (items.length >= limit) break;
    if (seen.has(page.route)) continue;
    seen.add(page.route);
    items.push({
      kind: "document",
      title: page.label,
      subtitle: "",
      route: page.route,
      locale:
        pages.includes(page) && locale !== null
          ? locale
          : manifest.locales.default,
    });
  }
  return items;
}

/**
 * The whole searchable surface of one frozen Publication, in manifest order.
 * An FAQ/API family that was not published simply contributes no rows.
 */
export function buildQuickSearchIndex(source: ReaderSource): QuickSearchItem[] {
  const manifest = source.manifest;
  const items: QuickSearchItem[] = [];
  const labels = new Map<string, Map<string, string>>();
  const labelOf = (documentId: string, locale: string): string => {
    let byDocument = labels.get(locale);
    if (!byDocument) {
      byDocument = groupLabels(manifest, locale);
      labels.set(locale, byDocument);
    }
    return byDocument.get(documentId) ?? "";
  };
  for (const document of manifest.documents) {
    const locale = document.locale.target;
    items.push({
      kind: "document",
      title: document.title,
      subtitle: labelOf(document.documentId, locale),
      route: document.route,
      locale,
    });
    for (const heading of tocOf(document.body.content)) {
      if (!heading.text) continue;
      items.push({
        kind: "heading",
        title: heading.text,
        subtitle: document.title,
        route: `${document.route}#${heading.id}`,
        locale,
      });
    }
  }
  for (const faq of manifest.faqs) {
    items.push({
      kind: "faq",
      title: faq.title,
      subtitle: "",
      route: faq.route,
      locale: faq.locale.target,
    });
  }
  for (const api of manifest.apis) {
    const locale = api.locale.target;
    items.push({
      kind: "api",
      title: api.title,
      subtitle: "",
      route: api.route,
      locale,
    });
    let payload: ReturnType<typeof loadApiPayload>;
    try {
      payload = loadApiPayload(source, api);
    } catch {
      // A payload that fails its identity or digest check is not rendered on
      // the reference page either, so its endpoints are not searchable.
      continue;
    }
    const subIndex = shouldSplitApiPages(payload.contract)
      ? buildApiSubpageIndex(api, payload.contract)
      : null;
    payload.contract.operations.forEach((operation, index) => {
      const summary = operation.summary?.trim();
      const endpoint = `${operation.method.toUpperCase()} ${operation.path}`;
      const opRoute =
        subIndex?.operationRoutes[index] ??
        `${api.route}#${operationAnchor(operation, index)}`;
      items.push({
        kind: "api_operation",
        title:
          summary ||
          operation.operationId?.trim() ||
          endpoint ||
          readerMessages(locale).api.unnamedOperation,
        subtitle: endpoint,
        route: opRoute,
        locale,
      });
    });
  }
  return items;
}

/**
 * Palette configuration of one page.
 *
 * - managed runtime (multi-site and legacy private): the mount-prefixed
 *   same-origin `_gateway/search`; the reader credential never leaves this
 *   origin and a 401/403 answer stays with the gateway.
 * - static export / fixture: the lazily fetched Publication index. The full
 *   `/search` page is linked only where a search service really answers it
 *   (the explicit cross-origin export configuration), never in the offline
 *   fixture.
 */
export function readerQuickSearchConfig(
  source: ReaderSource,
  locale: string | null,
): QuickSearchConfig {
  const mountPrefix = source.mountPrefix ?? "";
  const suggestions = quickSearchSuggestions(source.manifest, locale);
  const searchPage = withMountPrefix(mountPrefix, "/search");
  if (source.managed) {
    return {
      mode: "gateway",
      mountPrefix,
      locale,
      suggestions,
      endpoint: gatewaySearchEndpoint(mountPrefix),
      searchUrl: searchPage,
      ...(source.readerQaEnabled ? { qaEnabled: true } : {}),
    };
  }
  const crossOriginExport =
    source.mode === "remote" && remoteReaderConfig() !== null;
  return {
    mode: "local",
    mountPrefix,
    locale,
    suggestions,
    indexUrl: withMountPrefix(mountPrefix, "/search-index.json"),
    ...(crossOriginExport ? { searchUrl: searchPage } : {}),
  };
}
