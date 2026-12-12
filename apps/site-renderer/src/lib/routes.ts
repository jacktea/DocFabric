import type {
  PublicationApi,
  PublicationDocument,
  PublicationFaq,
} from "../types";
import type { ReaderSource } from "./loader";
import { manifestIndex, manifestIndexFor } from "./manifestIndex.ts";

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
  api?: PublicationApi;
  faq?: PublicationFaq;
  faqIndex?: FaqIndexProps;
  apiIndex?: ApiIndexProps;
  source: ReaderSource;
}

export interface ReaderRoute {
  slug: string;
  props: ReaderPageProps;
}

/** All reader routes of one frozen Publication, shared by static prerender and
 * P7-T004 on-demand SSR so both modes render the same pages. The route table
 * itself is built once per immutable build id by the Manifest index. */
export function readerRoutes(source: ReaderSource): ReaderRoute[] {
  return manifestIndex(source).routes.map((route) => ({
    slug: route.slug,
    props: { ...route.props, source },
  }));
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
  const props = manifestIndex(source).routeProps(normalized);
  return props ? { ...props, source } : null;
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
  return (
    manifestIndex(source).routeProps(normalizeInnerSlug(innerPath)) !== null
  );
}
