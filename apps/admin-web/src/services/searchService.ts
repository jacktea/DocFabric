import type { components } from "@docfabric/core-client";
import { demoServices } from "./demoServices.ts";
import { DEFAULT_API_BASE_URL, requestJson } from "./http.ts";

export type Schemas = components["schemas"];
export type ProjectSearchResult = Schemas["ProjectSearchResult"];
export type ProjectSearchFacets = Schemas["ProjectSearchFacets"];
export type ProjectSearchHighlights = Schemas["ProjectSearchHighlights"];

export interface SearchQueryOptions {
  q?: string;
  kind?: "document" | "faq" | "api_contract" | "snippet";
  spaceId?: string;
  /** FAQ-only Project category filter (P5-T005). */
  categoryId?: string;
  locale?: string;
  editorialState?: "draft" | "in_review" | "approved" | "archived";
  offset?: number;
  limit?: number;
}

export interface SearchService {
  readonly demo: boolean;
  search(
    projectId: string,
    options?: SearchQueryOptions,
    signal?: AbortSignal,
  ): Promise<ProjectSearchResult>;
}

export class HttpSearchService implements SearchService {
  readonly demo = false;
  private readonly baseUrl: string;
  private readonly headers: () => Record<string, string>;

  constructor(
    baseUrl: string,
    headers:
      Record<string, string> | (() => Record<string, string>) = () => ({}),
  ) {
    this.baseUrl = baseUrl;
    this.headers = typeof headers === "function" ? headers : () => headers;
  }

  async search(
    projectId: string,
    options: SearchQueryOptions = {},
    signal?: AbortSignal,
  ): Promise<ProjectSearchResult> {
    const origin =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "http://127.0.0.1";
    const url = new URL(
      `${this.baseUrl.replace(/\/+$/, "")}/projects/${encodeURIComponent(projectId)}/search`,
      origin,
    );

    if (options.q !== undefined && options.q.trim() !== "") {
      url.searchParams.set("q", options.q.trim());
    }
    if (options.kind) {
      url.searchParams.set("kind", options.kind);
    }
    if (options.spaceId) {
      url.searchParams.set("spaceId", options.spaceId);
    }
    if (options.categoryId) {
      url.searchParams.set("categoryId", options.categoryId);
    }
    if (options.locale) {
      url.searchParams.set("locale", options.locale);
    }
    if (options.editorialState) {
      url.searchParams.set("editorialState", options.editorialState);
    }
    if (options.offset !== undefined) {
      url.searchParams.set("offset", String(options.offset));
    }
    if (options.limit !== undefined) {
      url.searchParams.set("limit", String(options.limit));
    }

    const { data } = await requestJson<ProjectSearchResult>(url.toString(), {
      method: "GET",
      signal,
      bypassCache: true,
      headers: {
        Accept: "application/json, application/problem+json",
        ...this.headers(),
      },
      errorFactory: (status, body) => {
        const problem =
          body && typeof body === "object"
            ? (body as { status?: number; title?: string })
            : { status, title: "" };
        const error = new Error(
          problem.title || `Search failed with status ${status}`,
        ) as Error & { status: number; problem: unknown };
        error.status = status;
        error.problem = problem;
        return error;
      },
    });
    return data;
  }
}

export const defaultSearchService = new HttpSearchService(DEFAULT_API_BASE_URL);
const httpSearchService = new HttpSearchService(DEFAULT_API_BASE_URL);

export function projectSearchService(demo: boolean): SearchService {
  return demo ? demoServices().search() : httpSearchService;
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureSearchService,
  ProjectSearchHit,
} from "../fixtures/services/searchServiceFixture.ts";
