import type { components } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

type Schemas = components["schemas"];
export type ProjectSearchResult = Schemas["ProjectSearchResult"];
export type ProjectSearchHit = Schemas["ProjectSearchHit"];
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
  productVersionId?: string;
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
    if (options.productVersionId) {
      url.searchParams.set("productVersionId", options.productVersionId);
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

export class FixtureSearchService implements SearchService {
  readonly demo = true;

  async search(
    projectId: string,
    options: SearchQueryOptions = {},
  ): Promise<ProjectSearchResult> {
    if (typeof window !== "undefined") {
      if (window.location.hash.includes("scenario=search-error")) {
        const err: any = new Error("搜索引擎服务暂不可用");
        err.status = 503;
        err.problem = {
          code: "SEARCH_UNAVAILABLE",
          status: 503,
          title: "Search service unavailable",
          detail: "搜索引擎连接不可用，请稍后重试",
        };
        throw err;
      }
      if (window.location.hash.includes("scenario=search-loading")) {
        await new Promise((resolve) => setTimeout(resolve, 10000));
      }
    }

    const q = (options.q || "").toLowerCase();
    const mockHits: ProjectSearchHit[] = [
      {
        indexId: `adm-${projectId.length}-${projectId}-5-doc-2-zh-CN`,
        documentKey: `adm:${projectId}:doc-2:zh-CN`,
        kind: "document",
        projectId: projectId,
        spaceId: "space-user-guide",
        spaceName: "用户指南",
        documentId: "doc-2",
        locale: "zh-CN",
        editorialState: "draft",
        workingCopyVersion: "wc-1",
        title: "SSO 统一身份认证集成与 SAML 规范",
        bodySnippet:
          "...支持 SAML 2.0 与 OIDC 协议接入<mark>SSO</mark>企业身份源。管理员可配置 IdP 元数据以实现免密统一登录...",
        audience: "Internal",
        applicableProductVersionIds: ["v3.0"],
        applicableProductVersionKeys: ["v3.0"],
        updatedAt: new Date(Date.now() - 7200000).toISOString(),
        approvedRevision: null,
        reviewRevision: null,
        ownerUserId: "user-admin",
        highlights: {
          title: "<mark>SSO</mark> 统一身份认证集成与 SAML 规范",
          bodyText:
            "...支持 SAML 2.0 与 OIDC 协议接入<mark>SSO</mark>企业身份源...",
        },
      },
      {
        indexId: "admf-6-airplm-15-faq-sso-config-zh-CN",
        documentKey: `admf:${projectId}:faq-sso-config:zh-CN`,
        kind: "faq",
        projectId: projectId,
        faqId: "faq-sso-config",
        faqCategoryIds: ["cat-login"],
        faqCategoryNames: ["登录与认证"],
        locale: "zh-CN",
        editorialState: "approved",
        workingCopyVersion: "wc-2",
        title: "如何配置企业 SSO？",
        bodySnippet:
          "...AirPLM 支持通过组织级身份提供商接入企业单点登录 (<mark>SSO</mark>)。管理员可以根据现有体系完成对接...",
        audience: "Customer",
        applicableProductVersionIds: ["v3.0"],
        applicableProductVersionKeys: ["v3.0"],
        updatedAt: new Date(Date.now() - 86400000).toISOString(),
        approvedRevision: 6,
        reviewRevision: null,
        ownerUserId: "user-wang",
        highlights: {
          title: "如何配置企业 <mark>SSO</mark>？",
          bodyText: "...接入企业单点登录 (<mark>SSO</mark>)...",
        },
      },
      {
        // API definitions are Project-owned and locale-neutral (ADR-035):
        // no Space, locale, audience or editorial state. The admin index pins
        // the latest imported DefinitionRevision only.
        indexId: "adma-6-airplm-10-api-sso-cb",
        documentKey: `adma:${projectId}:api-sso-cb`,
        kind: "api_contract",
        projectId: projectId,
        apiDefinitionId: "api-sso-cb",
        apiDefinitionName: "SSO 登录凭证回调与验签",
        definitionRevision: 2,
        apiVersion: "1.4.0",
        openapiVersion: "3.1.0",
        lifecycle: "active",
        validationState: "valid",
        title: "SSO 登录凭证回调与验签",
        bodySnippet:
          "...处理外部 IdP 回传的 SAML Assertion 或 OIDC Code，完成 <mark>SSO</mark> 令牌置换与会话初始化...",
        applicableProductVersionIds: ["v3.0"],
        applicableProductVersionKeys: ["v3.0"],
        updatedAt: new Date(Date.now() - 172800000).toISOString(),
        highlights: {
          title: "<mark>SSO</mark> 登录凭证回调与验签",
          bodyText: "...完成 <mark>SSO</mark> 令牌置换...",
        },
      },
      {
        indexId: "adm-6-airplm-14-snippet-sec-zh",
        documentKey: `adm:${projectId}:snp-sec:zh-CN`,
        kind: "snippet",
        projectId: projectId,
        spaceId: "space-guides",
        spaceName: "操作指南",
        documentId: "snp-sec",
        locale: "zh-CN",
        editorialState: "approved",
        workingCopyVersion: "wc-4",
        title: "企业安全与合规提示 (Enterprise Security Callout)",
        bodySnippet:
          "...警告：生产环境更新 <mark>SSO</mark> 签名证书时必须保留双证书重叠期，避免全员鉴权中断...",
        audience: "Internal",
        applicableProductVersionIds: ["v3.0", "v2.1"],
        applicableProductVersionKeys: ["v3.0", "v2.1"],
        updatedAt: new Date(Date.now() - 259200000).toISOString(),
        approvedRevision: 4,
        reviewRevision: null,
        ownerUserId: "user-liu",
        highlights: {
          title: "企业安全与合规提示",
          bodyText: "...生产环境更新 <mark>SSO</mark> 签名证书时...",
        },
      },
    ];

    let filtered = mockHits;
    if (q) {
      filtered = filtered.filter(
        (h) =>
          h.title.toLowerCase().includes(q) ||
          h.bodySnippet.toLowerCase().includes(q),
      );
    }
    if (options.kind) {
      filtered = filtered.filter((h) => h.kind === options.kind);
    }
    if (options.editorialState) {
      filtered = filtered.filter(
        (h) => h.editorialState === options.editorialState,
      );
    }
    if (options.locale) {
      filtered = filtered.filter((h) => h.locale === options.locale);
    }

    const offset = options.offset || 0;
    const limit = options.limit || 20;
    const pageItems = filtered.slice(offset, offset + limit);

    return {
      items: pageItems,
      total: filtered.length,
      offset,
      limit,
      facets: {
        kinds: {
          document: filtered.filter((h) => h.kind === "document").length,
          faq: filtered.filter((h) => h.kind === "faq").length,
          api_contract: filtered.filter((h) => h.kind === "api_contract")
            .length,
          snippet: filtered.filter((h) => h.kind === "snippet").length,
        },
        editorialStates: {
          draft: filtered.filter((h) => h.editorialState === "draft").length,
          in_review: filtered.filter((h) => h.editorialState === "in_review")
            .length,
          approved: filtered.filter((h) => h.editorialState === "approved")
            .length,
          archived: filtered.filter((h) => h.editorialState === "archived")
            .length,
        },
        locales: {
          "zh-CN": filtered.length,
        },
        spaces: {
          "space-guides": filtered.filter((h) => h.spaceId === "space-guides")
            .length,
          "space-api": filtered.filter((h) => h.spaceId === "space-api").length,
        },
      },
    };
  }
}

export const defaultSearchService = new FixtureSearchService();
const httpSearchService = new HttpSearchService(DEFAULT_API_BASE_URL);

export function projectSearchService(demo: boolean): SearchService {
  return demo ? defaultSearchService : httpSearchService;
}
