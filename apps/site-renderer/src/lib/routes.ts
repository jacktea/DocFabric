import type {
  PublicationApi,
  PublicationDocument,
  PublicationFaq,
  PublicationManifest,
} from "../types";
import type { ReaderSource } from "./loader";
import { apiIndexRoute } from "./api.ts";
import { faqEntriesForLocale, faqIndexRoute } from "./site.ts";

// ---------------------------------------------------------------------------
// P3-T021 mount prefix helpers (ADR-053 §3, spec §4.4). Every internal link is
// assembled through `withMountPrefix` so one runtime can serve a Site below any
// managed entrypoint prefix (`/s/<slug>`, `/docs`, ...). Paths inside a
// Publication Manifest always stay relative to the Site root.

/** Entrypoint base path contract (same pattern as Core `site_entrypoints`). */
const MOUNT_PREFIX_PATTERN = /^(|\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*)$/;

/** Normalize a configured/registered mount prefix; "/" and "" mean the root. */
export function normalizeMountPrefix(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (raw === "" || raw === "/") return "";
  const trimmed = raw.replace(/\/+$/, "");
  if (trimmed === "" || !MOUNT_PREFIX_PATTERN.test(trimmed)) {
    throw new Error(`invalid mount prefix: ${JSON.stringify(value)}`);
  }
  return trimmed;
}

/** Join a mount prefix with a Site-internal path, preserving `#`/`?` suffixes. */
export function withMountPrefix(
  mountPrefix: string,
  innerPath: string,
): string {
  const prefix = normalizeMountPrefix(mountPrefix);
  if (!prefix) return innerPath;
  const suffixIndex = innerPath.search(/[?#]/);
  const pathPart =
    suffixIndex === -1 ? innerPath : innerPath.slice(0, suffixIndex);
  const suffix = suffixIndex === -1 ? "" : innerPath.slice(suffixIndex);
  if (pathPart === "" || pathPart === "/") return `${prefix}${suffix}`;
  const normalized = pathPart.startsWith("/") ? pathPart : `/${pathPart}`;
  return `${prefix}${normalized}${suffix}`;
}

/**
 * Strip the mount prefix from a request pathname.
 * Returns "/" for the prefix itself and null when the path is outside it.
 */
export function stripMountPrefix(
  mountPrefix: string,
  pathname: string,
): string | null {
  const prefix = normalizeMountPrefix(mountPrefix);
  if (!prefix) return pathname;
  if (pathname === prefix) return "/";
  if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length);
  return null;
}

/** Asset base URL ending in "/" (`/`, `/s/x/`, `/s/x/publication/`). */
export function mountAssetPrefix(
  mountPrefix: string,
  innerPrefix: string = "/",
): string {
  const prefix = normalizeMountPrefix(mountPrefix);
  const inner = innerPrefix.startsWith("/") ? innerPrefix : `/${innerPrefix}`;
  return `${prefix}${inner}`;
}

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
 * P7-T004 on-demand SSR so both modes render the same pages. */
export function readerRoutes(source: ReaderSource): ReaderRoute[] {
  const manifest = source.manifest;
  const routes: Array<
    Omit<ReaderRoute, "props"> & { props: Omit<ReaderPageProps, "source"> }
  > = [];
  for (const document of manifest.documents) {
    routes.push({
      slug: document.route.replace(/^\//, ""),
      props: { document },
    });
  }
  for (const api of manifest.apis) {
    routes.push({
      slug: api.route.replace(/^\//, ""),
      props: { api },
    });
  }
  for (const locale of manifest.locales.targets) {
    const index = apiIndexRoute(manifest, locale);
    if (!index) continue;
    routes.push({
      slug: index.replace(/^\//, ""),
      props: {
        apiIndex: {
          locale,
          entries: manifest.apis.filter(
            (entry) => entry.locale.target === locale,
          ),
        },
      },
    });
  }
  for (const locale of manifest.locales.targets) {
    const entries = faqEntriesForLocale(manifest, locale);
    if (entries.length === 0) continue;
    const index = faqIndexRoute(manifest, locale);
    if (!index) continue;
    routes.push({
      slug: index.replace(/^\//, ""),
      props: { faqIndex: { locale, entries } },
    });
    for (const entry of entries) {
      routes.push({
        slug: entry.route.replace(/^\//, ""),
        props: { faq: entry },
      });
    }
  }
  return routes.map((route) => ({
    ...route,
    props: { ...route.props, source },
  }));
}

function normalizeInnerSlug(slug: string | undefined): string {
  return (slug ?? "").replace(/^\/+|\/+$/g, "");
}

function publicationRoutes(manifest: PublicationManifest): string[] {
  return [
    ...manifest.documents.map((entry) => entry.route),
    ...manifest.faqs.map((entry) => entry.route),
    ...manifest.apis.map((entry) => entry.route),
  ];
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
export function legacySnapshotBasePath(manifest: PublicationManifest): string {
  const routes = publicationRoutes(manifest);
  if (routes.length === 0) return "";
  const firstSegments = new Set(
    routes.map((route) => route.split("/").filter(Boolean)[0] ?? ""),
  );
  if (firstSegments.size !== 1) return "";
  const first = [...firstSegments][0];
  if (!first || manifest.locales.targets.includes(first)) return "";
  // A document named after a single segment would otherwise look like a base.
  if (routes.some((route) => route.split("/").filter(Boolean).length < 2)) {
    return "";
  }
  return `/${first}`;
}

/** Resolve one on-demand route from the request slug. Unknown slugs stay null
 * so the page can answer a content-free 404 without echoing the path. */
export function readerRouteProps(
  source: ReaderSource,
  slug: string | undefined,
): ReaderPageProps | null {
  const normalized = normalizeInnerSlug(slug);
  const routes = readerRoutes(source);
  const exact = routes.find((entry) => entry.slug === normalized);
  if (exact) return exact.props;
  // Historical non-"/" basePath snapshots: `/docs/en/v1/x` also answers for
  // `/en/v1/x` without mutating the frozen manifest.
  const legacy = legacySnapshotBasePath(source.manifest);
  if (!legacy) return null;
  const legacySlug = legacy.replace(/^\//, "");
  for (const entry of routes) {
    if (!entry.slug.startsWith(`${legacySlug}/`)) continue;
    if (entry.slug.slice(legacySlug.length + 1) === normalized) {
      return entry.props;
    }
  }
  return null;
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
  return readerRouteProps(source, normalized) !== null;
}
