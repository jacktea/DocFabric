// Unified framework-free reader request pipeline for Astro middleware.
//
// Consolidates multi-site public/restricted and legacy single-site private SSR
// request routing, header policy, ETag validation, conditional 304 checks,
// published resource validation, AI/SEO distribution, auth/same-origin
// gateways, and stateless reader MCP under one ordered pipeline.

import {
  buildAiDistribution,
  buildAiDistributionCached,
  isAiDistributionPath,
  isMarkdownPagePath,
} from "./aiDistribution.ts";
import { handleAuthGateway, privateLoginResponse } from "./authGateway.ts";
import type { ReaderSource } from "./loader.ts";
import {
  effectiveSiteDistribution,
  genericStatusResponse,
  ifNoneMatchMatches,
  isValidBuildId,
  isValidResourcePath,
  materializedReaderSource,
  publicPageHeaders,
  type MaterializedPublication,
  type PublicPageValidatorVariant,
  type RuntimeEntrypoint,
} from "./multiSiteCache.ts";
import {
  PrivateAccessError,
  allPrivatePayloadPins,
  checkPrivateEnvelope,
  denialHtml,
  privateReaderSource,
  privateResponseHeaders,
  publicationResourcePath,
  readerCredentialHeaders,
  isPrivateAnalyticsPath,
  isPrivateSearchPath,
  type FetchPrivateResourceOptions,
  type PinnedPayloadRef,
  type PrivateAnalyticsResult,
  type PrivateReaderConfig,
  type PrivateResourceResult,
  type PrivateSearchResult,
  type PublicationEnvelope,
} from "./private.ts";
import {
  READER_MCP_PATH,
  ReaderMcpHttpError,
  createCoreSiteSearch,
  handleReaderMcpRequest,
  type ReaderMcpOptions,
} from "./readerMcp.ts";
import { isRenderableReaderPath } from "./routes.ts";
import {
  GATEWAY_AI_ASK_PATH,
  GATEWAY_SEARCH_PATH,
  analyticsGatewaySuffix,
  isSameOriginGatewayPath,
  proxyReaderAiAsk,
  proxyReaderAnalytics,
  proxyReaderSearch,
  type ReaderAccessMode,
  type ReaderGatewayContext,
} from "./sameOriginGateway.ts";
import {
  buildRobotsTxt,
  buildSitemapXml,
  getCachedSitemapXml,
  isStaticAsset,
  resolveRedirectLocationWithQuery,
  setCachedSitemapXml,
  sitemapCacheKey,
} from "./seo.ts";
import type {
  PublicationManifest,
  RuntimeRedirectDirective,
  RuntimeSiteDistribution,
} from "../types";

export interface ReaderPipelineLocals {
  source?: ReaderSource;
  privateMode?: boolean;
  resolvedMode?: "public" | "restricted";
  multiSite?: {
    siteId: string;
    mountPrefix: string;
    accessMode: ReaderAccessMode;
    publicationId: string;
    buildId: string;
    innerPath: string;
    variant?: PublicPageValidatorVariant;
  };
}

export interface ReaderPipelineRequest {
  request: Request;
  url: URL;
  clientAddress: string | null;
  locals: ReaderPipelineLocals;
  next: (rewriteTarget?: string) => Promise<Response>;
}

export interface ResolvedReaderSite {
  mode: "multi-site" | "legacy-private";
  siteId: string;
  organizationId: string | null;
  mountPrefix: string;
  innerPath: string;
  accessMode: ReaderAccessMode;
  coreBaseUrl: string;
  canonicalBaseUrl: string | null;
  readerQaEnabled: boolean;
  distribution: RuntimeSiteDistribution;
  activePublicationId: string | null;
  activeBuildId: string | null;
  redirect: RuntimeRedirectDirective | null;
  privateConfig: PrivateReaderConfig | null;
  entrypoint?: RuntimeEntrypoint;
}

export type SiteResolutionResult =
  | { matched: true; site: ResolvedReaderSite }
  | { matched: false; response: Response };

export interface ReaderPipelineAdapter {
  readonly mode: "multi-site" | "legacy-private";
  readonly rendererRevision: string;
  handleControl(request: Request): Promise<Response | null>;
  resolveSite(req: ReaderPipelineRequest): Promise<SiteResolutionResult>;
  materializePublic(
    site: ResolvedReaderSite,
    failureContext: string,
  ): Promise<MaterializedPublication>;
  servePublicAsset(
    site: ResolvedReaderSite,
    requestedBuildId: string,
    resourcePath: string,
    ifNoneMatch: string | null,
    options?: {
      range?: string | null;
      download?: boolean;
      method?: string;
    },
  ): Promise<Response>;
  fetchRestrictedPublication(
    config: PrivateReaderConfig,
    credentials: Record<string, string>,
  ): Promise<PublicationEnvelope>;
  fetchRestrictedPayloads(
    config: PrivateReaderConfig,
    credentials: Record<string, string>,
    pins: readonly PinnedPayloadRef[],
  ): Promise<Map<string, Buffer>>;
  fetchRestrictedRoutePayloads(
    config: PrivateReaderConfig,
    credentials: Record<string, string>,
    manifest: PublicationManifest,
    innerPath: string,
  ): Promise<Map<string, Buffer>>;
  fetchRestrictedResource(
    config: PrivateReaderConfig,
    credentials: Record<string, string>,
    resourcePath: string,
    options?: FetchPrivateResourceOptions,
  ): Promise<PrivateResourceResult>;
  fetchLegacySearch(
    config: PrivateReaderConfig,
    credentials: Record<string, string>,
    search: string,
  ): Promise<PrivateSearchResult>;
  fetchLegacyAnalytics(
    config: PrivateReaderConfig,
    credentials: Record<string, string>,
    request: Request,
  ): Promise<PrivateAnalyticsResult>;
  privateConfigForSiteId?: (
    siteId: string,
    canonicalBaseUrl?: string | null,
  ) => PrivateReaderConfig | null;
  /** Optional dependency overrides for isolated in-process tests. */
  proxySearch?: (context: ReaderGatewayContext) => Promise<Response>;
  proxyAnalytics?: (
    context: ReaderGatewayContext,
    suffix: string,
  ) => Promise<Response>;
  proxyAiAsk?: (context: ReaderGatewayContext) => Promise<Response>;
  handleAuth?: (
    context: ReaderGatewayContext,
    innerPath: string,
  ) => Promise<Response>;
  handleMcp?: (
    request: Request,
    options: ReaderMcpOptions,
  ) => Promise<Response>;
  createMcpSearch?: typeof createCoreSiteSearch;
}

export function isAstroAssetPath(pathname: string): boolean {
  return (
    pathname.startsWith("/_astro/") ||
    pathname.startsWith("/pdfjs/") ||
    pathname === "/favicon.ico"
  );
}

export function hasReaderCredential(request: Request): boolean {
  return Boolean(
    request.headers.get("cookie") || request.headers.get("authorization"),
  );
}

export function publicPageVariant(
  entrypoint: Pick<
    RuntimeEntrypoint,
    "distribution" | "canonicalBaseUrl" | "mountPrefix"
  >,
): PublicPageValidatorVariant {
  const dist = effectiveSiteDistribution(entrypoint.distribution);
  return {
    robotsDisallowAll: dist.robotsDisallowAll,
    markdownEndpointsEnabled: dist.markdownEndpointsEnabled,
    canonicalBaseUrl: entrypoint.canonicalBaseUrl,
    mountPrefix: entrypoint.mountPrefix,
  };
}

export function withPrivateHeaders(response: Response): Response {
  for (const [key, value] of Object.entries(privateResponseHeaders())) {
    response.headers.set(key, value);
  }
  return response;
}

/** Single mapper turning Core/envelope PrivateAccessError or unexpected
 * upstream failures into spec-compliant ReaderMcpHttpError responses. */
export function mapPrivateAccessErrorToMcpError(
  error: unknown,
): ReaderMcpHttpError {
  if (error instanceof ReaderMcpHttpError) return error;
  if (error instanceof PrivateAccessError) {
    if (error.status === 401) {
      return new ReaderMcpHttpError(
        401,
        "UNAUTHENTICATED",
        "Authentication required",
        "Bearer",
      );
    }
    if (error.status === 403) {
      return new ReaderMcpHttpError(403, "FORBIDDEN", "Forbidden");
    }
    if (error.status === 404) {
      return new ReaderMcpHttpError(404, "NOT_FOUND", "Not found");
    }
  }
  return new ReaderMcpHttpError(
    503,
    "SERVICE_UNAVAILABLE",
    "Service unavailable",
  );
}

/** Public HTML/text answers are revalidated per request; the exact build
 * identity plus inner path, renderer revision, and runtime variant forms the
 * strong validator. */
export function decoratePublicResponse(
  request: Request,
  response: Response,
  buildId: string,
  innerPath: string,
  rendererRevision: string,
  readerQaEnabled = false,
  variant?: PublicPageValidatorVariant,
): Response {
  const headers = publicPageHeaders(
    buildId,
    innerPath,
    rendererRevision,
    readerQaEnabled,
    variant,
  );
  const etag = headers.etag;
  if (ifNoneMatchMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  for (const [key, value] of Object.entries(headers)) {
    response.headers.set(key, value);
  }
  response.headers.set("x-content-type-options", "nosniff");
  return response;
}

function buildGatewayContext(
  req: ReaderPipelineRequest,
  site: Pick<
    ResolvedReaderSite,
    | "coreBaseUrl"
    | "siteId"
    | "accessMode"
    | "mountPrefix"
    | "organizationId"
    | "canonicalBaseUrl"
  >,
): ReaderGatewayContext {
  return {
    coreBaseUrl: site.coreBaseUrl,
    siteId: site.siteId,
    accessMode: site.accessMode,
    mountPrefix: site.mountPrefix,
    organizationId: site.organizationId,
    clientAddress: req.clientAddress,
    request: req.request,
    requestUrl: req.url,
    canonicalBaseUrl: site.canonicalBaseUrl,
  };
}

function aiDistributionEtagPath(
  innerPath: string,
  dist: RuntimeSiteDistribution,
  canonicalBaseUrl: string | null | undefined,
): string {
  const lower = innerPath.toLowerCase();
  const base = canonicalBaseUrl ?? "";
  return lower === "/llms-full.txt"
    ? `${innerPath}:max=${dist.llmsFullMaxBytes}:base=${base}`
    : `${innerPath}:base=${base}`;
}

export class ReaderRequestPipeline {
  private readonly adapter: ReaderPipelineAdapter;

  constructor(adapter: ReaderPipelineAdapter) {
    this.adapter = adapter;
  }

  async handle(req: ReaderPipelineRequest): Promise<Response> {
    const control = await this.adapter.handleControl(req.request);
    if (control) return control;

    // A missing adapter-owned asset must not reach the [...slug] catch-all.
    if (isAstroAssetPath(req.url.pathname)) {
      return this.statusResponse(404, req.request.method);
    }

    // Re-render pass after an internal Astro rewrite reuses the request-scoped
    // locals already populated during Pass 1.
    const rerenderResponse = await this.handleRerenderPass(req);
    if (rerenderResponse) return rerenderResponse;

    const resolution = await this.adapter.resolveSite(req);
    if (!resolution.matched) return resolution.response;
    const site = resolution.site;
    req.locals.resolvedMode = site.accessMode;

    // Precedence step 1: same-origin search / analytics / AI ask gateways.
    if (isSameOriginGatewayPath(site.innerPath)) {
      return this.handleGateway(req, site);
    }

    // Precedence step 2: auth gateway (restricted Sites only).
    if (site.innerPath.startsWith("/_auth/")) {
      if (site.accessMode === "restricted") {
        const handleAuth = this.adapter.handleAuth ?? handleAuthGateway;
        return handleAuth(buildGatewayContext(req, site), site.innerPath);
      }
      return this.statusResponse(404, req.request.method);
    }

    // Precedence step 3: legacy private direct Core search/analytics proxy.
    if (site.mode === "legacy-private") {
      const legacyProxy = await this.handleLegacyPrivateProxy(req, site);
      if (legacyProxy) return legacyProxy;
    }

    // Precedence step 4: stateless reader MCP endpoint (before redirects,
    // static asset guard, and GET/HEAD gate).
    if (site.innerPath === READER_MCP_PATH) {
      return this.handleMcp(req, site);
    }

    // Precedence step 5: published assets (/_pub/* and legacy /publication/*).
    if (site.innerPath.startsWith("/_pub/")) {
      return this.handlePubResource(req, site);
    }
    if (site.accessMode === "restricted") {
      const legacyResourcePath = publicationResourcePath(site.innerPath);
      if (legacyResourcePath) {
        return this.serveRestrictedResource(req, site, legacyResourcePath);
      }
    }

    // Precedence step 6: HTTP GET/HEAD gate.
    const isGetOrHead =
      req.request.method === "GET" || req.request.method === "HEAD";
    if (!isGetOrHead) {
      if (site.mode === "legacy-private") {
        return req.next();
      }
      return this.statusResponse(404, req.request.method);
    }

    // Precedence step 7: /robots.txt (public-readable even on restricted sites).
    if (site.innerPath === "/robots.txt") {
      return this.handleRobotsTxt(req, site);
    }

    // Precedence step 8: /sitemap.xml (restricted always gets private 404).
    if (site.innerPath === "/sitemap.xml") {
      return this.handleSitemapXml(req, site);
    }

    // Precedence step 9: restricted vs public content, redirects & AI endpoints.
    if (site.accessMode === "restricted") {
      return this.handleRestrictedContent(req, site);
    }
    return this.handlePublicContent(req, site);
  }

  private statusResponse(status: 404 | 503, method: string): Response {
    const base = genericStatusResponse(status);
    if (method !== "HEAD") return base;
    return new Response(null, { status: base.status, headers: base.headers });
  }

  private privateDenial(
    req: ReaderPipelineRequest,
    config: PrivateReaderConfig | null,
    site: {
      coreBaseUrl: string;
      siteId: string;
      mountPrefix: string;
      organizationId: string | null;
      canonicalBaseUrl?: string | null;
    },
    status: number,
    extraHeaders?: Record<string, string>,
  ): Response {
    if (status === 401 && config) {
      const resp = privateLoginResponse(
        buildGatewayContext(req, {
          coreBaseUrl: config.coreBaseUrl,
          siteId: config.siteId,
          accessMode: "restricted",
          mountPrefix: site.mountPrefix,
          organizationId: config.organizationId,
          canonicalBaseUrl: site.canonicalBaseUrl ?? null,
        }),
        status,
      );
      if (extraHeaders) {
        for (const [k, v] of Object.entries(extraHeaders)) {
          resp.headers.set(k, v);
        }
      }
      if (req.request.method === "HEAD") {
        return new Response(null, {
          status: resp.status,
          headers: resp.headers,
        });
      }
      return resp;
    }
    const html =
      req.request.method === "HEAD"
        ? null
        : denialHtml(status, config, req.url.toString(), site.mountPrefix);
    return new Response(html, {
      status,
      headers: {
        ...privateResponseHeaders(),
        "content-type": "text/html; charset=utf-8",
        ...(extraHeaders ?? {}),
      },
    });
  }

  private async handleRerenderPass(
    req: ReaderPipelineRequest,
  ): Promise<Response | null> {
    const resolved = req.locals.multiSite;
    if (!resolved && !req.locals.privateMode) {
      return null;
    }

    const isRestricted =
      Boolean(req.locals.privateMode) || resolved?.accessMode === "restricted";

    try {
      const response = await req.next();
      if (isRestricted) {
        return withPrivateHeaders(response);
      }
      if (resolved) {
        return decoratePublicResponse(
          req.request,
          response,
          resolved.buildId,
          resolved.innerPath,
          this.adapter.rendererRevision,
          Boolean(req.locals.source?.readerQaEnabled),
          resolved.variant,
        );
      }
      return response;
    } catch (error) {
      if (error instanceof PrivateAccessError) {
        if (isRestricted) {
          const fallbackConfig = resolved
            ? (this.adapter.privateConfigForSiteId?.(
                resolved.siteId,
                req.locals.source?.canonicalBaseUrl ?? null,
              ) ?? null)
            : null;
          return this.privateDenial(
            req,
            fallbackConfig,
            {
              coreBaseUrl: fallbackConfig?.coreBaseUrl ?? "",
              siteId: resolved?.siteId ?? "",
              mountPrefix: resolved?.mountPrefix ?? "",
              organizationId: fallbackConfig?.organizationId ?? null,
            },
            error.status,
            { "x-robots-tag": "noindex, nofollow" },
          );
        }
        return this.statusResponse(404, req.request.method);
      }
      throw error;
    }
  }

  private async handleGateway(
    req: ReaderPipelineRequest,
    site: ResolvedReaderSite,
  ): Promise<Response> {
    const gateway = buildGatewayContext(req, site);
    if (site.innerPath === GATEWAY_SEARCH_PATH) {
      const handler = this.adapter.proxySearch ?? proxyReaderSearch;
      return handler(gateway);
    }
    if (site.innerPath === GATEWAY_AI_ASK_PATH) {
      const handler = this.adapter.proxyAiAsk ?? proxyReaderAiAsk;
      return handler(gateway);
    }
    const suffix = analyticsGatewaySuffix(site.innerPath);
    if (suffix) {
      const handler = this.adapter.proxyAnalytics ?? proxyReaderAnalytics;
      return handler(gateway, suffix);
    }
    return this.statusResponse(404, req.request.method);
  }

  private async handleLegacyPrivateProxy(
    req: ReaderPipelineRequest,
    site: ResolvedReaderSite,
  ): Promise<Response | null> {
    const config = site.privateConfig;
    if (!config) return null;
    const credentials = readerCredentialHeaders(req.request);

    if (
      req.request.method === "GET" &&
      isPrivateSearchPath(site.innerPath, config.siteId)
    ) {
      try {
        const result = await this.adapter.fetchLegacySearch(
          config,
          credentials,
          req.url.search,
        );
        return new Response(new Uint8Array(result.bytes), {
          status: result.status,
          headers: {
            ...privateResponseHeaders(),
            "content-type": result.mediaType,
          },
        });
      } catch {
        return new Response(null, {
          status: 503,
          headers: privateResponseHeaders(),
        });
      }
    }

    if (
      (req.request.method === "GET" || req.request.method === "POST") &&
      isPrivateAnalyticsPath(site.innerPath, config.siteId)
    ) {
      try {
        const result = await this.adapter.fetchLegacyAnalytics(
          config,
          credentials,
          req.request,
        );
        return new Response(
          result.status === 204 ? null : new Uint8Array(result.bytes),
          {
            status: result.status,
            headers: {
              ...privateResponseHeaders(),
              ...(result.mediaType ? { "content-type": result.mediaType } : {}),
            },
          },
        );
      } catch {
        return new Response(null, {
          status: 503,
          headers: privateResponseHeaders(),
        });
      }
    }

    return null;
  }

  private async handleMcp(
    req: ReaderPipelineRequest,
    site: ResolvedReaderSite,
  ): Promise<Response> {
    const handleMcp = this.adapter.handleMcp ?? handleReaderMcpRequest;
    const createSearch = this.adapter.createMcpSearch ?? createCoreSiteSearch;
    const searchSite = createSearch({
      coreBaseUrl: site.coreBaseUrl,
      siteId: site.siteId,
      accessMode: site.accessMode,
      request: req.request,
    });

    if (site.accessMode === "restricted") {
      const config = site.privateConfig;
      const credentials = readerCredentialHeaders(req.request);
      let cachedSource: ReaderSource | null = null;
      let authenticatedEnvelope: PublicationEnvelope | null = null;

      return handleMcp(req.request, {
        accessMode: "restricted",
        mcpEnabled: site.distribution.mcpEnabled,
        authenticate: async () => {
          if (!config || !hasReaderCredential(req.request)) {
            throw new ReaderMcpHttpError(
              401,
              "UNAUTHENTICATED",
              "Authentication required",
              "Bearer",
            );
          }
          try {
            const envelope = await this.adapter.fetchRestrictedPublication(
              config,
              credentials,
            );
            const resolvedAccessMode = checkPrivateEnvelope(config, envelope);
            if (
              resolvedAccessMode === "restricted" &&
              !hasReaderCredential(req.request)
            ) {
              throw new PrivateAccessError(401);
            }
            authenticatedEnvelope = envelope;
          } catch (error) {
            throw mapPrivateAccessErrorToMcpError(error);
          }
        },
        loadSource: async () => {
          if (cachedSource) return cachedSource;
          if (!config || !authenticatedEnvelope) {
            throw new ReaderMcpHttpError(
              401,
              "UNAUTHENTICATED",
              "Authentication required",
              "Bearer",
            );
          }
          try {
            const payloads = await this.adapter.fetchRestrictedPayloads(
              config,
              credentials,
              allPrivatePayloadPins(authenticatedEnvelope.manifest),
            );
            cachedSource = privateReaderSource(
              authenticatedEnvelope,
              payloads,
              site.mountPrefix,
              site.readerQaEnabled,
              {
                canonicalBaseUrl: site.canonicalBaseUrl,
                distribution: site.distribution,
              },
            );
            return cachedSource;
          } catch (error) {
            throw mapPrivateAccessErrorToMcpError(error);
          }
        },
        searchSite,
      });
    }

    let cachedSource: ReaderSource | null = null;
    return handleMcp(req.request, {
      accessMode: "public",
      mcpEnabled: site.distribution.mcpEnabled,
      loadSource: async () => {
        if (cachedSource) return cachedSource;
        if (!site.activePublicationId || !site.activeBuildId) {
          throw new ReaderMcpHttpError(404, "NOT_FOUND", "Not found");
        }
        try {
          const publication = await this.adapter.materializePublic(
            site,
            "reader mcp materialization failed",
          );
          cachedSource = materializedReaderSource(
            publication,
            site.entrypoint!,
          );
          return cachedSource;
        } catch {
          throw new ReaderMcpHttpError(
            503,
            "SERVICE_UNAVAILABLE",
            "Service unavailable",
          );
        }
      },
      searchSite,
    });
  }

  private async handlePubResource(
    req: ReaderPipelineRequest,
    site: ResolvedReaderSite,
  ): Promise<Response> {
    const rest = site.innerPath.slice("/_pub/".length);
    const slash = rest.indexOf("/");
    const restrictedDenialHeaders = { "x-robots-tag": "noindex, nofollow" };

    if (slash <= 0) {
      if (site.accessMode === "restricted") {
        return this.privateDenial(
          req,
          site.privateConfig,
          site,
          404,
          restrictedDenialHeaders,
        );
      }
      return this.statusResponse(404, req.request.method);
    }

    const requestedBuildId = rest.slice(0, slash);
    let resourcePath: string;
    try {
      resourcePath = decodeURIComponent(rest.slice(slash + 1));
    } catch {
      if (site.accessMode === "restricted") {
        return this.privateDenial(
          req,
          site.privateConfig,
          site,
          404,
          restrictedDenialHeaders,
        );
      }
      return this.statusResponse(404, req.request.method);
    }

    if (site.accessMode === "restricted") {
      if (
        !isValidBuildId(requestedBuildId) ||
        !isValidResourcePath(resourcePath) ||
        !site.activeBuildId ||
        requestedBuildId !== site.activeBuildId
      ) {
        return this.privateDenial(
          req,
          site.privateConfig,
          site,
          404,
          restrictedDenialHeaders,
        );
      }
      return this.serveRestrictedResource(req, site, resourcePath);
    }

    const dlParam = req.url.searchParams.get("download")?.toLowerCase();
    const forceDownload = dlParam === "1" || dlParam === "true";
    return this.adapter.servePublicAsset(
      site,
      requestedBuildId,
      resourcePath,
      req.request.headers.get("if-none-match"),
      {
        range: req.request.headers.get("range"),
        download: forceDownload,
        method: req.request.method,
      },
    );
  }

  private async serveRestrictedResource(
    req: ReaderPipelineRequest,
    site: ResolvedReaderSite,
    resourcePath: string,
  ): Promise<Response> {
    const restrictedDenialHeaders = { "x-robots-tag": "noindex, nofollow" };
    const config = site.privateConfig;
    if (!config) {
      return this.privateDenial(req, null, site, 503, restrictedDenialHeaders);
    }

    const dlParam = req.url.searchParams.get("download")?.toLowerCase();
    const forceDownload = dlParam === "1" || dlParam === "true";
    let resource: PrivateResourceResult;
    try {
      resource = await this.adapter.fetchRestrictedResource(
        config,
        readerCredentialHeaders(req.request),
        resourcePath,
        {
          range: req.request.headers.get("range"),
          download: forceDownload,
          method: req.request.method,
        },
      );
    } catch {
      return this.privateDenial(
        req,
        config,
        site,
        503,
        restrictedDenialHeaders,
      );
    }

    if (resource.status === 416) {
      const headers: Record<string, string> = {
        ...privateResponseHeaders(),
        "content-type": resource.mediaType || "application/problem+json",
        "x-robots-tag": "noindex, nofollow",
      };
      if (resource.headers?.["content-range"]) {
        headers["content-range"] = resource.headers["content-range"];
      }
      return new Response(
        req.request.method === "HEAD"
          ? null
          : resource.bytes
            ? new Uint8Array(resource.bytes)
            : null,
        { status: 416, headers },
      );
    }

    if (resource.status !== 200 && resource.status !== 206) {
      return this.privateDenial(
        req,
        config,
        site,
        resource.status,
        restrictedDenialHeaders,
      );
    }

    const headers: Record<string, string> = {
      ...(resource.headers ?? {}),
      ...privateResponseHeaders(),
      "content-type": resource.mediaType || "application/octet-stream",
      "x-robots-tag": "noindex, nofollow",
    };
    const body =
      req.request.method === "HEAD"
        ? null
        : resource.stream !== undefined
          ? resource.stream
          : resource.bytes
            ? new Uint8Array(resource.bytes)
            : null;
    if (resource.bytes && !headers["content-length"]) {
      headers["content-length"] = String(resource.bytes.length);
    }
    return new Response(body, {
      status: resource.status,
      headers,
    });
  }

  private handleRobotsTxt(
    req: ReaderPipelineRequest,
    site: ResolvedReaderSite,
  ): Response {
    const body = buildRobotsTxt({
      accessMode: site.accessMode,
      distribution: site.distribution,
      canonicalBaseUrl: site.canonicalBaseUrl,
    });
    const headers: Record<string, string> =
      site.accessMode === "restricted"
        ? {
            ...privateResponseHeaders(),
            "content-type": "text/plain; charset=utf-8",
            "x-robots-tag": "noindex, nofollow",
          }
        : {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "public, max-age=300",
            "x-content-type-options": "nosniff",
          };
    return new Response(req.request.method === "HEAD" ? null : body, {
      status: 200,
      headers,
    });
  }

  private async handleSitemapXml(
    req: ReaderPipelineRequest,
    site: ResolvedReaderSite,
  ): Promise<Response> {
    if (site.accessMode === "restricted") {
      return this.privateDenial(req, site.privateConfig, site, 404, {
        "x-robots-tag": "noindex, nofollow",
      });
    }
    if (
      site.distribution.robotsDisallowAll ||
      !site.activePublicationId ||
      !site.activeBuildId
    ) {
      return this.statusResponse(404, req.request.method);
    }

    const cacheKey = sitemapCacheKey(
      site.activeBuildId,
      site.canonicalBaseUrl ?? "",
      site.distribution,
      site.siteId,
    );
    let xml = getCachedSitemapXml(cacheKey);
    if (xml === undefined) {
      let publication: MaterializedPublication;
      try {
        publication = await this.adapter.materializePublic(
          site,
          "sitemap materialization failed",
        );
      } catch {
        return this.statusResponse(503, req.request.method);
      }
      xml = buildSitemapXml({
        manifest: publication.manifest,
        accessMode: site.accessMode,
        distribution: site.distribution,
        canonicalBaseUrl: site.canonicalBaseUrl,
      });
      if (xml !== null) {
        setCachedSitemapXml(cacheKey, xml);
      }
    }
    if (!xml) {
      return this.statusResponse(404, req.request.method);
    }
    return new Response(req.request.method === "HEAD" ? null : xml, {
      status: 200,
      headers: {
        "content-type": "application/xml; charset=utf-8",
        "cache-control": "public, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  }

  private async handleRestrictedContent(
    req: ReaderPipelineRequest,
    site: ResolvedReaderSite,
  ): Promise<Response> {
    if (!site.redirect && isStaticAsset(site.innerPath)) {
      return req.next();
    }
    const config = site.privateConfig;
    if (!config) {
      return this.privateDenial(req, null, site, 503, {
        "x-robots-tag": "noindex, nofollow",
      });
    }

    const credentials = readerCredentialHeaders(req.request);
    try {
      const envelope = await this.adapter.fetchRestrictedPublication(
        config,
        credentials,
      );
      const envelopeAccessMode = checkPrivateEnvelope(config, envelope);
      // Defense in depth: a restricted head must never render without a live
      // reader credential, even if an intermediate proxy strips headers.
      if (
        envelopeAccessMode === "restricted" &&
        !hasReaderCredential(req.request)
      ) {
        throw new PrivateAccessError(401);
      }
      // Restricted redirects MUST only emit after live auth succeeds.
      if (site.redirect) {
        const location = resolveRedirectLocationWithQuery(
          site.redirect.location,
          req.url.search,
        );
        return new Response(null, {
          status: site.redirect.statusCode,
          headers: {
            ...privateResponseHeaders(),
            location,
            "x-robots-tag": "noindex, nofollow",
          },
        });
      }

      const payloads = await this.adapter.fetchRestrictedRoutePayloads(
        config,
        credentials,
        envelope.manifest,
        site.innerPath,
      );
      const source = privateReaderSource(
        envelope,
        payloads,
        site.mountPrefix,
        site.readerQaEnabled,
        {
          canonicalBaseUrl: site.canonicalBaseUrl,
          distribution: site.distribution,
        },
      );

      if (isAiDistributionPath(site.innerPath)) {
        const aiResult = buildAiDistribution(source, site.innerPath);
        if (aiResult.status !== 200 || aiResult.body === undefined) {
          return this.privateDenial(req, config, site, 404, {
            "x-robots-tag": "noindex, nofollow",
          });
        }
        return new Response(
          req.request.method === "HEAD" ? null : aiResult.body,
          {
            status: 200,
            headers: {
              ...privateResponseHeaders(),
              "content-type": aiResult.contentType!,
              "x-robots-tag": "noindex, nofollow",
              ...(aiResult.extraHeaders ?? {}),
            },
          },
        );
      }

      req.locals.source = source;
      req.locals.privateMode = true;
      req.locals.multiSite = {
        siteId: envelope.siteId,
        mountPrefix: site.mountPrefix,
        accessMode:
          envelopeAccessMode === "restricted" ? "restricted" : "public",
        publicationId: envelope.publicationId,
        buildId: envelope.buildId,
        innerPath: site.innerPath,
      };
      const response =
        site.innerPath === req.url.pathname
          ? await req.next()
          : await req.next(`${site.innerPath}${req.url.search}`);
      return withPrivateHeaders(response);
    } catch (error) {
      const status = error instanceof PrivateAccessError ? error.status : 503;
      return this.privateDenial(req, config, site, status, {
        "x-robots-tag": "noindex, nofollow",
      });
    }
  }

  private async handlePublicContent(
    req: ReaderPipelineRequest,
    site: ResolvedReaderSite,
  ): Promise<Response> {
    if (site.redirect) {
      const location = resolveRedirectLocationWithQuery(
        site.redirect.location,
        req.url.search,
      );
      const headers: Record<string, string> = {
        location,
        "cache-control": "public, max-age=300",
        "x-content-type-options": "nosniff",
      };
      if (site.distribution.robotsDisallowAll) {
        headers["x-robots-tag"] = "noindex, nofollow";
      }
      return new Response(null, {
        status: site.redirect.statusCode,
        headers,
      });
    }

    const activePublicationId = site.activePublicationId;
    const activeBuildId = site.activeBuildId;
    const entrypoint = site.entrypoint;

    if (isAiDistributionPath(site.innerPath)) {
      const lower = site.innerPath.toLowerCase();
      if (
        (lower === "/llms.txt" && !site.distribution.llmsTxtEnabled) ||
        (lower === "/llms-full.txt" && !site.distribution.llmsFullTxtEnabled) ||
        (isMarkdownPagePath(site.innerPath) &&
          !site.distribution.markdownEndpointsEnabled)
      ) {
        return this.statusResponse(404, req.request.method);
      }
      if (!activePublicationId || !activeBuildId || !entrypoint) {
        return this.statusResponse(404, req.request.method);
      }
      const pageVariant = publicPageVariant(entrypoint);
      if (lower === "/llms.txt" || lower === "/llms-full.txt") {
        const etagPath = aiDistributionEtagPath(
          site.innerPath,
          site.distribution,
          site.canonicalBaseUrl,
        );
        const headers = publicPageHeaders(
          activeBuildId,
          etagPath,
          this.adapter.rendererRevision,
          site.readerQaEnabled,
          pageVariant,
        );
        if (
          ifNoneMatchMatches(
            req.request.headers.get("if-none-match"),
            headers.etag,
            { allowWildcard: false },
          )
        ) {
          return new Response(null, { status: 304, headers });
        }
      }

      let publication: MaterializedPublication;
      try {
        publication = await this.adapter.materializePublic(
          site,
          "ai distribution materialization failed",
        );
      } catch {
        return this.statusResponse(503, req.request.method);
      }

      const source = materializedReaderSource(publication, entrypoint);
      const aiResult = buildAiDistributionCached(source, site.innerPath);
      if (aiResult.status !== 200 || aiResult.body === undefined) {
        return this.statusResponse(404, req.request.method);
      }
      const headers: Record<string, string> = {
        "content-type": aiResult.contentType!,
        ...(aiResult.extraHeaders ?? {}),
      };
      if (site.distribution.robotsDisallowAll) {
        headers["x-robots-tag"] = "noindex, nofollow";
      }
      const etagPath = aiDistributionEtagPath(
        site.innerPath,
        site.distribution,
        source.canonicalBaseUrl,
      );
      const response = new Response(
        req.request.method === "HEAD" ? null : aiResult.body,
        { status: 200, headers },
      );
      return decoratePublicResponse(
        req.request,
        response,
        publication.buildId,
        etagPath,
        this.adapter.rendererRevision,
        site.readerQaEnabled,
        pageVariant,
      );
    }

    if (isStaticAsset(site.innerPath)) {
      return this.statusResponse(404, req.request.method);
    }

    if (!activePublicationId || !activeBuildId || !entrypoint) {
      return this.statusResponse(404, req.request.method);
    }
    const pageVariant = publicPageVariant(entrypoint);
    {
      const headers = publicPageHeaders(
        activeBuildId,
        site.innerPath,
        this.adapter.rendererRevision,
        site.readerQaEnabled,
        pageVariant,
      );
      if (
        ifNoneMatchMatches(
          req.request.headers.get("if-none-match"),
          headers.etag,
          { allowWildcard: false },
        )
      ) {
        return new Response(null, { status: 304, headers });
      }
    }

    let publication: MaterializedPublication;
    try {
      publication = await this.adapter.materializePublic(
        site,
        "public head materialization failed",
      );
    } catch {
      return this.statusResponse(503, req.request.method);
    }

    const source = materializedReaderSource(publication, entrypoint);
    if (!isRenderableReaderPath(source, site.innerPath)) {
      return this.statusResponse(404, req.request.method);
    }

    req.locals.source = source;
    req.locals.multiSite = {
      siteId: site.siteId,
      mountPrefix: site.mountPrefix,
      accessMode: "public",
      publicationId: publication.publicationId,
      buildId: publication.buildId,
      innerPath: site.innerPath,
      variant: pageVariant,
    };
    const response = await req.next(`${site.innerPath}${req.url.search}`);
    return decoratePublicResponse(
      req.request,
      response,
      publication.buildId,
      site.innerPath,
      this.adapter.rendererRevision,
      site.readerQaEnabled,
      pageVariant,
    );
  }
}
