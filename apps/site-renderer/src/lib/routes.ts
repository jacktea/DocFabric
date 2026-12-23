import type {
  PublicationApi,
  PublicationBoardDocument,
  PublicationDocument,
  PublicationFaq,
  PublicationFileDocument,
} from "../types";
import {
  buildApiSubpageIndex,
  shouldSplitApiPages,
  type ApiSubpageIndex,
  type ApiSubpageTarget,
} from "./api.ts";
import { loadApiPayload, type ReaderSource } from "./loader.ts";
import {
  ManifestIndex,
  manifestIndex,
  manifestIndexFor,
} from "./manifestIndex.ts";

// Mount prefix helpers live in a Node-free module so the browser search script
// can share them without importing this server-only route table.
export {
  mountAssetPrefix,
  normalizeMountPrefix,
  stripMountPrefix,
  withMountPrefix,
} from "./mountPrefix.ts";

export interface FaqIndexProps {
  locale: string;
  entries: PublicationFaq[];
}

export interface ApiIndexProps {
  locale: string;
  entries: PublicationApi[];
}

export interface ReaderPageProps {
  document?: PublicationDocument;
  file?: PublicationFileDocument;
  board?: PublicationBoardDocument;
  api?: PublicationApi;
  apiPage?: ApiSubpageTarget;
  faq?: PublicationFaq;
  faqIndex?: FaqIndexProps;
  apiIndex?: ApiIndexProps;
  source: ReaderSource;
}

export interface ReaderRoute {
  slug: string;
  props: ReaderPageProps;
}

export function apiSubpageIndexFor(
  source: ReaderSource,
  api: PublicationApi,
  index: ManifestIndex = manifestIndex(source),
): ApiSubpageIndex | null {
  const key = `${api.apiDefinitionId}\0${api.definitionRevision}\0${api.locale.target}`;
  const cached = index.apiSubroutes.get(key);
  if (cached) return cached;
  const payload = loadApiPayload(source, api);
  if (!shouldSplitApiPages(payload.contract)) return null;
  const built = buildApiSubpageIndex(api, payload.contract);
  index.apiSubroutes.set(key, built);
  return built;
}

/** All reader routes of one frozen Publication, shared by static prerender and
 * P7-T004 on-demand SSR so both modes render the same pages. The route table
 * itself is built once per immutable build id by the Manifest index. */
export function readerRoutes(source: ReaderSource): ReaderRoute[] {
  const index = manifestIndex(source);
  const routes: ReaderRoute[] = [];
  for (const route of index.routes) {
    routes.push({
      slug: route.slug,
      props: { ...route.props, source },
    });
    if (route.props.api) {
      const subIndex = apiSubpageIndexFor(source, route.props.api, index);
      if (subIndex) {
        for (const entry of subIndex.entries) {
          routes.push({
            slug: entry.slug,
            props: {
              api: route.props.api,
              apiPage: entry.apiPage,
              source,
            },
          });
        }
      }
    }
  }
  return routes;
}

function normalizeInnerSlug(slug: string | undefined): string {
  return (slug ?? "").replace(/^\/+|\/+$/g, "");
}

/**
 * Historical snapshots frozen from a non-`/` `SiteDraft.basePath` carry that
 * prefix inside their stored routes (for example `/docs/en/v1/...`). ADR-053 §3
 * keeps those artifacts byte-identical, so the router infers one legacy base
 * path and also accepts the same route without it. The prefix is only inferred
 * when every route starts with one segment that is not an enabled target
 * Locale, which keeps normal root-relative manifests (locales as first
 * segment) untouched.
 */
export function legacySnapshotBasePath(
  manifest: import("../types").PublicationManifest,
): string {
  return manifestIndexFor(manifest).legacyBasePath;
}

/** Resolve one on-demand route from the request slug. Unknown slugs stay null
 * so the page can answer a content-free 404 without echoing the path. */
export function readerRouteProps(
  source: ReaderSource,
  slug: string | undefined,
): ReaderPageProps | null {
  const normalized = normalizeInnerSlug(slug);
  const index = manifestIndex(source);
  const props = index.routeProps(normalized);
  if (props) return { ...props, source };
  const apiMatch = index.apiForSubpageSlug(normalized);
  if (!apiMatch) return null;
  let subIndex: ApiSubpageIndex | null;
  try {
    subIndex = apiSubpageIndexFor(source, apiMatch.api, index);
  } catch {
    return null;
  }
  if (!subIndex) return null;
  const apiPage = subIndex.subpageBySlug.get(apiMatch.canonicalSlug);
  if (!apiPage) return null;
  return { api: apiMatch.api, apiPage, source };
}

/** True for paths the multi-site runtime can render: the home page, the search
 * shell, the 404 page, and any frozen document/FAQ/API route. */
export function isRenderableReaderPath(
  source: ReaderSource,
  innerPath: string,
): boolean {
  const normalized = `/${normalizeInnerSlug(innerPath)}`;
  if (normalized === "/") return true;
  if (normalized === "/search" || normalized === "/404") return true;
  return readerRouteProps(source, innerPath) !== null;
}
