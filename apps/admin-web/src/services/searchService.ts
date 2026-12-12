import type { components } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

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

    const response = await apiFetch(url.toString(), {
      method: "GET",
      signal,
      headers: {
        Accept: "application/json, application/problem+json",
        ...this.headers(),
      },
    });

    if (!response.ok) {
      let body: any;
      try {
        body = await response.json();
      } catch {
        body = { status: response.status, title: response.statusText };
      }
      const error: any = new Error(
        body.title || `Search failed with status ${response.status}`,
      );
      error.status = response.status;
      error.problem = body;
      throw error;
    }

    return response.json();
  }
}

export const defaultSearchService = new HttpSearchService(DEFAULT_API_BASE_URL);
const httpSearchService = new HttpSearchService(DEFAULT_API_BASE_URL);

export function projectSearchService(demo: boolean): SearchService {
  return demo ? defaultSearchService : httpSearchService;
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureSearchService,
  ProjectSearchHit,
} from "../fixtures/services/searchServiceFixture.ts";
