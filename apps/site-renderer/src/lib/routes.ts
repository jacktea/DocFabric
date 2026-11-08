import type {
  PublicationApi,
  PublicationDocument,
  PublicationFaq,
} from "../types";
import type { ReaderSource } from "./loader";
import { apiIndexRoute } from "./api";
import { faqEntriesForLocale, faqIndexRoute } from "./site";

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

/** Resolve one on-demand route from the request slug. Unknown slugs stay null
 * so the page can answer a content-free 404 without echoing the path. */
export function readerRouteProps(
  source: ReaderSource,
  slug: string | undefined,
): ReaderPageProps | null {
  const normalized = (slug ?? "").replace(/^\/+|\/+$/g, "");
  const route = readerRoutes(source).find((entry) => entry.slug === normalized);
  return route ? route.props : null;
}
