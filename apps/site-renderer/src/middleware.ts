import type { APIContext, MiddlewareNext } from "astro";
import { randomUUID } from "node:crypto";
import { defineMiddleware } from "astro:middleware";
import { managedPrefixFromEnv } from "./lib/loader";
import {
  PublicationMaterializer,
  RuntimeResolver,
  decodeResolvePath,
  genericStatusResponse,
  handleRendererControlRequest,
  ifNoneMatchMatches,
  materializedReaderSource,
  normalizeRequestHost,
  publicPageHeaders,
  serveableEntrypoint,
  servePublicResource,
  type MaterializedPublication,
  type PublicPageValidatorVariant,
  type RuntimeEntrypoint,
} from "./lib/multiSiteCache";
import {
  PrivateAccessError,
  allPrivatePayloadPins,
  checkPrivateEnvelope,
  denialHtml,
  fetchPrivateAnalytics,
  fetchPrivatePayloads,
  fetchPrivatePublication,
  fetchPrivateResource,
  fetchPrivateRoutePayloads,
  fetchPrivateSearch,
  isPrivateAnalyticsPath,
  isPrivateSearchPath,
  privateReaderConfig,
  privateReaderConfigForEntrypoint,
  privateReaderSource,
  privateResponseHeaders,
  publicationResourcePath,
  readerCredentialHeaders,
  type PrivateAnalyticsResult,
  type PrivateReaderConfig,
  type PrivateSearchResult,
} from "./lib/private";
import { handleAuthGateway, privateLoginResponse } from "./lib/authGateway";
import { isRenderableReaderPath, stripMountPrefix } from "./lib/routes";
import { multiSiteConfig, rendererMode } from "./lib/runtime";
import type {
  RuntimeRedirectDirective,
  RuntimeSiteDistribution,
} from "./types";
import {
  buildRobotsTxt,
  buildSitemapXml,
  isStaticAsset,
  resolveRedirectLocationWithQuery,
} from "./lib/seo";
import {
  buildAiDistributionCached,
  buildLlmsFullTxt,
  buildLlmsTxt,
  isAiDistributionPath,
  isMarkdownPagePath,
  renderMarkdownPage,
} from "./lib/aiDistribution";
import { effectiveSiteDistribution } from "./lib/multiSiteCache";
import type { ReaderSource } from "./lib/loader";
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
} from "./lib/sameOriginGateway";
import {
  READER_MCP_PATH,
  ReaderMcpHttpError,
  createCoreSiteSearch,
  handleReaderMcpRequest,
} from "./lib/readerMcp";

function isAstroAssetPath(pathname: string): boolean {
  return pathname.startsWith("/_astro/") || pathname === "/favicon.ico";
}

function hasReaderCredential(request: Request): boolean {
  return Boolean(
    request.headers.get("cookie") || request.headers.get("authorization"),
  );
}

// Public reader HTML is cached by buildId + inner path. A renderer deploy
// (code/template change) reuses the same Publication build id, so the
// validator must also change per process/deploy or clients keep 304-ing old
// HTML. The env value lets a deploy pin an explicit revision.
const rendererRevision =
  (process.env.DOCFABRIC_RENDERER_REVISION ?? "").trim().slice(0, 32) ||
  randomUUID().slice(0, 12);

// P8-T020: public /sitemap.xml is a pure function of one immutable build and
// its runtime distribution/canonical base. Cache the generated XML per build
// instead of rebuilding route lists on every crawler request.
const SITEMAP_CACHE_MAX = 16;
const sitemapCache = new Map<string, string | null>();

function sitemapCacheKey(
  buildId: string,
  canonicalBaseUrl: string,
  distribution: RuntimeSiteDistribution | undefined,
): string {
  const dist = effectiveSiteDistribution(distribution);
  return [
    buildId,
    canonicalBaseUrl,
    dist.robotsDisallowAll ? "robots1" : "robots0",
    dist.robotsExtraRules,
  ].join("\u0000");
}

// P3-T021 mode dispatch: the static fixture/export builds have no runtime
// middleware; legacy `DOCFABRIC_SITE_MODE=private` keeps the P7-T004 single
// Site behavior, and the default multi-site server resolves every request
// against Core.
const mode = rendererMode();
const multiSite =
  mode === "multi-site"
    ? (() => {
        const config = multiSiteConfig();
        return {
          config,
          resolver: new RuntimeResolver({
            coreBaseUrl: config.coreBaseUrl,
            rendererSecret: config.rendererSecret,
            ttlMs: config.resolveTtlMs,
          }),
          materializer: new PublicationMaterializer({
            coreBaseUrl: config.coreBaseUrl,
            cacheRoot: config.cacheRoot,
          }),
        };
      })()
    : null;

function withPrivateHeaders(response: Response): Response {
  for (const [key, value] of Object.entries(privateResponseHeaders())) {
    response.headers.set(key, value);
  }
  return response;
}

function safeClientAddress(context: APIContext): string | null {
  try {
    return context.clientAddress ?? null;
  } catch {
    return null;
  }
}

/** P3-T022 reader gateway context shared by the legacy private runtime and the
 * multi-site runtime. `requestUrl` still carries the mount prefix. */
function readerGatewayContext(
  context: APIContext,
  config: PrivateReaderConfig,
  mountPrefix: string,
  accessMode: ReaderAccessMode,
): ReaderGatewayContext {
  return {
    coreBaseUrl: config.coreBaseUrl,
    siteId: config.siteId,
    accessMode,
    mountPrefix,
    organizationId: config.organizationId,
    clientAddress: safeClientAddress(context),
    request: context.request,
    requestUrl: context.url,
  };
}

/** 401 answers get the dual-entry login page; every other denial stays the
 * fixed generic body. */
function privateDenialResponse(
  context: APIContext,
  config: PrivateReaderConfig,
  mountPrefix: string,
  status: number,
): Response {
  if (status === 401) {
    return privateLoginResponse(
      readerGatewayContext(context, config, mountPrefix, "restricted"),
      status,
    );
  }
  return new Response(
    denialHtml(status, config, context.url.toString(), mountPrefix),
    {
      status,
      headers: {
        ...privateResponseHeaders(),
        "content-type": "text/html; charset=utf-8",
      },
    },
  );
}

function buildAiDistributionResponse(
  source: ReaderSource,
  innerPath: string,
): {
  status: 200 | 404;
  body?: string;
  contentType?: string;
  extraHeaders?: Record<string, string>;
} {
  const dist = effectiveSiteDistribution(source.distribution);
  const lower = innerPath.toLowerCase();
  if (lower === "/llms.txt") {
    if (!dist.llmsTxtEnabled) return { status: 404 };
    return {
      status: 200,
      body: buildLlmsTxt(source),
      contentType: "text/plain; charset=utf-8",
    };
  }
  if (lower === "/llms-full.txt") {
    if (!dist.llmsFullTxtEnabled) return { status: 404 };
    const result = buildLlmsFullTxt(source);
    return {
      status: 200,
      body: result.body,
      contentType: "text/plain; charset=utf-8",
      extraHeaders: result.headers,
    };
  }
  if (isMarkdownPagePath(innerPath)) {
    if (!dist.markdownEndpointsEnabled) return { status: 404 };
    const markdown = renderMarkdownPage(source, innerPath);
    if (markdown === null) return { status: 404 };
    return {
      status: 200,
      body: markdown,
      contentType: "text/markdown; charset=utf-8",
    };
  }
  return { status: 404 };
}

function publicPageVariant(
  entrypoint: RuntimeEntrypoint,
): PublicPageValidatorVariant {
  const dist = effectiveSiteDistribution(entrypoint.distribution);
  return {
    robotsDisallowAll: dist.robotsDisallowAll,
    markdownEndpointsEnabled: dist.markdownEndpointsEnabled,
    canonicalBaseUrl: entrypoint.canonicalBaseUrl,
    mountPrefix: entrypoint.mountPrefix,
  };
}

/** Public HTML answers are revalidated per request; the exact build identity
 * plus the Site-internal path and runtime config is the strong validator. */
function decoratePublicResponse(
  context: APIContext,
  response: Response,
  buildId: string,
  innerPath: string,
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
  if (ifNoneMatchMatches(context.request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  for (const [key, value] of Object.entries(headers)) {
    response.headers.set(key, value);
  }
  response.headers.set("x-content-type-options", "nosniff");
  return response;
}

/**
 * Shared restricted-site request path (legacy private SSR and multi-site
 * restricted Sites). The reader credential is only forwarded, every response
 * is `no-store, private` + `Vary: Cookie, Authorization`, nothing is cached.
 */
async function handlePrivateRequest(
  context: APIContext,
  next: MiddlewareNext,
  config: PrivateReaderConfig,
  mountPrefix: string,
  readerQaEnabled = false,
  runtimeOptions?: {
    redirect?: RuntimeRedirectDirective | null;
    distribution?: RuntimeSiteDistribution;
    canonicalBaseUrl?: string | null;
  },
): Promise<Response> {
  // A missing adapter-owned asset must not reach the [...slug] catch-all.
  if (isAstroAssetPath(context.url.pathname)) return genericStatusResponse(404);
  const innerPath = stripMountPrefix(mountPrefix, context.url.pathname);
  if (innerPath === null) {
    return new Response(
      denialHtml(404, config, context.url.toString(), mountPrefix),
      {
        status: 404,
        headers: {
          ...privateResponseHeaders(),
          "content-type": "text/html; charset=utf-8",
        },
      },
    );
  }
  const credentials = readerCredentialHeaders(context.request);
  const gateway = readerGatewayContext(
    context,
    config,
    mountPrefix,
    "restricted",
  );
  // P3-T022 managed entrypoints: the same-origin search/analytics/auth
  // gateways are handled before any Publication fetch, so they stay fast and
  // never enter a page cache. The retired `_docfabric` cross-site navigation
  // has no route (ADR-055 §8).
  if (innerPath.startsWith("/_auth/")) {
    return handleAuthGateway(gateway, innerPath);
  }
  if (isSameOriginGatewayPath(innerPath)) {
    if (innerPath === GATEWAY_SEARCH_PATH) return proxyReaderSearch(gateway);
    if (innerPath === GATEWAY_AI_ASK_PATH) return proxyReaderAiAsk(gateway);
    const suffix = analyticsGatewaySuffix(innerPath);
    if (suffix) return proxyReaderAnalytics(gateway, suffix);
    return genericStatusResponse(404);
  }
  // P7-T005 same-origin search gateway: the reader page's browser fetch never
  // reaches Core directly, so the reader credential stays on this origin and
  // the Core answer (restricted 401/403 included) is proxied verbatim, no-store.
  if (
    context.request.method === "GET" &&
    isPrivateSearchPath(innerPath, config.siteId)
  ) {
    let result: PrivateSearchResult;
    try {
      result = await fetchPrivateSearch(
        config,
        credentials,
        context.url.search,
      );
    } catch {
      return new Response(null, {
        status: 503,
        headers: privateResponseHeaders(),
      });
    }
    return new Response(new Uint8Array(result.bytes), {
      status: result.status,
      headers: {
        ...privateResponseHeaders(),
        "content-type": result.mediaType,
      },
    });
  }
  // P8-T004 same-origin analytics gateway: the reader page's PV and feedback
  // calls stay on this origin so the reader credential never leaves it. The
  // Core answer (204, tally, 401/403/404/503 problem) is proxied verbatim and
  // never cached.
  if (
    (context.request.method === "GET" || context.request.method === "POST") &&
    isPrivateAnalyticsPath(innerPath, config.siteId)
  ) {
    let result: PrivateAnalyticsResult;
    try {
      result = await fetchPrivateAnalytics(
        config,
        credentials,
        context.request,
      );
    } catch {
      return new Response(null, {
        status: 503,
        headers: privateResponseHeaders(),
      });
    }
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
  }
  const resourcePath = publicationResourcePath(innerPath);
  if (resourcePath) {
    const resource = await fetchPrivateResource(
      config,
      credentials,
      resourcePath,
    );
    if (resource.status !== 200) {
      return new Response(
        denialHtml(
          resource.status,
          config,
          context.url.toString(),
          mountPrefix,
        ),
        {
          status: resource.status,
          headers: {
            ...privateResponseHeaders(),
            "content-type": "text/html; charset=utf-8",
          },
        },
      );
    }
    return new Response(new Uint8Array(resource.bytes), {
      status: 200,
      headers: {
        ...privateResponseHeaders(),
        "content-type": resource.mediaType || "application/octet-stream",
        "content-length": String(resource.bytes.length),
      },
    });
  }
  const isGetOrHead =
    context.request.method === "GET" || context.request.method === "HEAD";
  if (isGetOrHead && innerPath === "/robots.txt") {
    const body = buildRobotsTxt({
      accessMode: "restricted",
      distribution: runtimeOptions?.distribution,
      canonicalBaseUrl: runtimeOptions?.canonicalBaseUrl ?? config.publicUrl,
    });
    return new Response(context.request.method === "HEAD" ? null : body, {
      status: 200,
      headers: {
        ...privateResponseHeaders(),
        "content-type": "text/plain; charset=utf-8",
        "x-robots-tag": "noindex, nofollow",
      },
    });
  }
  if (isGetOrHead && innerPath === "/sitemap.xml") {
    return new Response(
      context.request.method === "HEAD"
        ? null
        : denialHtml(404, config, context.url.toString(), mountPrefix),
      {
        status: 404,
        headers: {
          ...privateResponseHeaders(),
          "content-type": "text/html; charset=utf-8",
          "x-robots-tag": "noindex, nofollow",
        },
      },
    );
  }
  if (innerPath === READER_MCP_PATH) {
    const dist = effectiveSiteDistribution(runtimeOptions?.distribution);
    let cachedSource: ReaderSource | null = null;
    let authenticatedEnvelope: Awaited<
      ReturnType<typeof fetchPrivatePublication>
    > | null = null;
    return handleReaderMcpRequest(context.request, {
      accessMode: "restricted",
      mcpEnabled: dist.mcpEnabled,
      authenticate: async () => {
        if (!hasReaderCredential(context.request)) {
          throw new ReaderMcpHttpError(
            401,
            "UNAUTHENTICATED",
            "Authentication required",
            "Bearer",
          );
        }
        try {
          const envelope = await fetchPrivatePublication(config, credentials);
          const resolvedAccessMode = checkPrivateEnvelope(config, envelope);
          if (
            resolvedAccessMode === "restricted" &&
            !hasReaderCredential(context.request)
          ) {
            throw new PrivateAccessError(401);
          }
          authenticatedEnvelope = envelope;
        } catch (error) {
          if (error instanceof PrivateAccessError) {
            if (error.status === 401) {
              throw new ReaderMcpHttpError(
                401,
                "UNAUTHENTICATED",
                "Authentication required",
                "Bearer",
              );
            }
            if (error.status === 403) {
              throw new ReaderMcpHttpError(403, "FORBIDDEN", "Forbidden");
            }
            if (error.status === 404) {
              throw new ReaderMcpHttpError(404, "NOT_FOUND", "Not found");
            }
          }
          throw new ReaderMcpHttpError(
            503,
            "SERVICE_UNAVAILABLE",
            "Service unavailable",
          );
        }
      },
      loadSource: async () => {
        if (cachedSource) return cachedSource;
        const envelope = authenticatedEnvelope;
        if (!envelope) {
          throw new ReaderMcpHttpError(
            401,
            "UNAUTHENTICATED",
            "Authentication required",
            "Bearer",
          );
        }
        try {
          const payloads = await fetchPrivatePayloads(
            config,
            credentials,
            allPrivatePayloadPins(envelope.manifest),
          );
          cachedSource = privateReaderSource(
            envelope,
            payloads,
            mountPrefix,
            readerQaEnabled,
            {
              canonicalBaseUrl:
                runtimeOptions?.canonicalBaseUrl ?? config.publicUrl,
              distribution: runtimeOptions?.distribution,
            },
          );
          return cachedSource;
        } catch (error) {
          if (error instanceof PrivateAccessError) {
            if (error.status === 401) {
              throw new ReaderMcpHttpError(
                401,
                "UNAUTHENTICATED",
                "Authentication required",
                "Bearer",
              );
            }
            if (error.status === 403) {
              throw new ReaderMcpHttpError(403, "FORBIDDEN", "Forbidden");
            }
            if (error.status === 404) {
              throw new ReaderMcpHttpError(404, "NOT_FOUND", "Not found");
            }
          }
          throw new ReaderMcpHttpError(
            503,
            "SERVICE_UNAVAILABLE",
            "Service unavailable",
          );
        }
      },
      searchSite: createCoreSiteSearch({
        coreBaseUrl: config.coreBaseUrl,
        siteId: config.siteId,
        accessMode: "restricted",
        request: context.request,
      }),
    });
  }
  const hasRedirect = Boolean(runtimeOptions?.redirect);
  if (!isGetOrHead || (!hasRedirect && isStaticAsset(innerPath))) {
    return next();
  }

  try {
    const envelope = await fetchPrivatePublication(config, credentials);
    const accessMode = checkPrivateEnvelope(config, envelope);
    // Defense in depth: a restricted head must never render for a request that
    // carries no reader credential, even if a proxy mislabels the response.
    if (accessMode === "restricted" && !hasReaderCredential(context.request)) {
      throw new PrivateAccessError(401);
    }
    // Security invariant (ADR-068 §D3): restricted redirects MUST only be
    // emitted after live credential & Core authorization succeed.
    if (runtimeOptions?.redirect) {
      const location = resolveRedirectLocationWithQuery(
        runtimeOptions.redirect.location,
        context.url.search,
      );
      return new Response(null, {
        status: runtimeOptions.redirect.statusCode,
        headers: {
          ...privateResponseHeaders(),
          location,
          "x-robots-tag": "noindex, nofollow",
        },
      });
    }
    // P8-T020: only the payloads the matched route renders are fetched. A
    // plain document page normally reads none; FAQ/API pages read their exact
    // pinned entry (index pages read the set they list).
    const payloads = await fetchPrivateRoutePayloads(
      config,
      credentials,
      envelope.manifest,
      innerPath,
    );
    const source = privateReaderSource(
      envelope,
      payloads,
      mountPrefix,
      readerQaEnabled,
      {
        canonicalBaseUrl: runtimeOptions?.canonicalBaseUrl ?? config.publicUrl,
        distribution: runtimeOptions?.distribution,
      },
    );
    if (isAiDistributionPath(innerPath)) {
      const aiResult = buildAiDistributionResponse(source, innerPath);
      if (aiResult.status !== 200 || aiResult.body === undefined) {
        return new Response(
          context.request.method === "HEAD"
            ? null
            : denialHtml(404, config, context.url.toString(), mountPrefix),
          {
            status: 404,
            headers: {
              ...privateResponseHeaders(),
              "content-type": "text/html; charset=utf-8",
              "x-robots-tag": "noindex, nofollow",
            },
          },
        );
      }
      return new Response(
        context.request.method === "HEAD" ? null : aiResult.body,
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
    context.locals.source = source;
    context.locals.privateMode = true;
    context.locals.multiSite = {
      siteId: envelope.siteId,
      mountPrefix,
      accessMode: accessMode === "restricted" ? "restricted" : "public",
      publicationId: envelope.publicationId,
      buildId: envelope.buildId,
      innerPath,
    };
    const response =
      innerPath === context.url.pathname
        ? await next()
        : await next(`${innerPath}${context.url.search}`);
    return withPrivateHeaders(response);
  } catch (error) {
    const status = error instanceof PrivateAccessError ? error.status : 503;
    return privateDenialResponse(context, config, mountPrefix, status);
  }
}

function legacyPrivate(
  context: APIContext,
  next: MiddlewareNext,
): Promise<Response> {
  const control = handleRendererControlRequest(context.request, {
    rendererSecret: process.env.DOCFABRIC_RENDERER_SECRET ?? "",
    mode: "private",
    resolver: null,
    materializer: null,
  });
  return control.then((response) => {
    if (response) return response;
    // Re-render pass after the mount-prefix rewrite: the source is already
    // request-scoped, so only headers remain to be applied.
    if (context.locals.privateMode) {
      return next().then(withPrivateHeaders);
    }
    const config = privateReaderConfig();
    if (!config) return next();
    return handlePrivateRequest(context, next, config, managedPrefixFromEnv());
  });
}

async function multiSiteRequest(
  context: APIContext,
  next: MiddlewareNext,
): Promise<Response> {
  if (!multiSite) return next();
  const control = await handleRendererControlRequest(context.request, {
    rendererSecret: multiSite.config.rendererSecret,
    mode: "multi-site",
    resolver: multiSite.resolver,
    materializer: multiSite.materializer,
  });
  if (control) return control;
  // A missing adapter-owned asset must not reach the [...slug] catch-all.
  if (isAstroAssetPath(context.url.pathname)) return genericStatusResponse(404);

  // A re-render pass may occur on some adapters/dev flows after the rewrite.
  // It reuses the request-scoped source; decoration is idempotent.
  const resolved = context.locals.multiSite;
  if (resolved) {
    const response = await next();
    if (context.locals.privateMode || resolved.accessMode === "restricted") {
      return withPrivateHeaders(response);
    }
    return decoratePublicResponse(
      context,
      response,
      resolved.buildId,
      resolved.innerPath,
      Boolean(context.locals.source?.readerQaEnabled),
    );
  }

  const host = normalizeRequestHost(
    context.request.headers.get("host") ?? context.url.host,
  );
  const resolvePath = decodeResolvePath(context.url.pathname);
  if (!host || !resolvePath) return genericStatusResponse(404);

  const resolution = await multiSite.resolver.resolve(host, resolvePath);
  const entrypoint = serveableEntrypoint(resolution);
  if (!entrypoint) return genericStatusResponse(404);

  const innerPath = stripMountPrefix(entrypoint.mountPrefix, resolvePath);
  if (innerPath === null) return genericStatusResponse(404);

  const gateway: ReaderGatewayContext = {
    coreBaseUrl: multiSite.config.coreBaseUrl,
    siteId: entrypoint.siteId,
    accessMode: entrypoint.accessMode,
    mountPrefix: entrypoint.mountPrefix,
    organizationId: entrypoint.organizationId,
    clientAddress: safeClientAddress(context),
    request: context.request,
    requestUrl: context.url,
  };

  // P3-T022: the managed reader entrypoints are resolved before any
  // Publication materialization. The same-origin search/analytics gateways
  // work for both Public and Restricted Sites; the auth gateway exists only
  // where a reader could actually be denied. A retired `_docfabric` path is
  // an ordinary unknown route and fails closed.
  if (isSameOriginGatewayPath(innerPath)) {
    if (innerPath === GATEWAY_SEARCH_PATH) return proxyReaderSearch(gateway);
    if (innerPath === GATEWAY_AI_ASK_PATH) return proxyReaderAiAsk(gateway);
    const suffix = analyticsGatewaySuffix(innerPath);
    if (suffix) return proxyReaderAnalytics(gateway, suffix);
    return genericStatusResponse(404);
  }
  if (innerPath.startsWith("/_auth/")) {
    if (entrypoint.accessMode === "restricted") {
      return handlePrivateRequest(
        context,
        next,
        privateReaderConfigForEntrypoint(
          multiSite.config.coreBaseUrl,
          entrypoint.siteId,
          entrypoint.organizationId,
          entrypoint.canonicalBaseUrl,
        ),
        entrypoint.mountPrefix,
        entrypoint.readerQaEnabled,
      );
    }
    return genericStatusResponse(404);
  }

  // P3-T053 stateless reader MCP endpoint (`/{mountPrefix}/_mcp`) mounted
  // before `isStaticAsset`, HTTP GET/HEAD gate, and redirect dispatch.
  if (innerPath === READER_MCP_PATH) {
    if (entrypoint.accessMode === "restricted") {
      return handlePrivateRequest(
        context,
        next,
        privateReaderConfigForEntrypoint(
          multiSite.config.coreBaseUrl,
          entrypoint.siteId,
          entrypoint.organizationId,
          entrypoint.canonicalBaseUrl,
        ),
        entrypoint.mountPrefix,
        entrypoint.readerQaEnabled,
        {
          redirect: entrypoint.redirect,
          distribution: entrypoint.distribution,
          canonicalBaseUrl: entrypoint.canonicalBaseUrl,
        },
      );
    }
    const dist = effectiveSiteDistribution(entrypoint.distribution);
    let cachedSource: ReaderSource | null = null;
    return handleReaderMcpRequest(context.request, {
      accessMode: "public",
      mcpEnabled: dist.mcpEnabled,
      loadSource: async () => {
        if (cachedSource) return cachedSource;
        const activePublicationId = entrypoint.activePublicationId;
        const activeBuildId = entrypoint.activeBuildId;
        if (!activePublicationId || !activeBuildId) {
          throw new ReaderMcpHttpError(404, "NOT_FOUND", "Not found");
        }
        try {
          const publication = await multiSite.materializer.load(
            entrypoint.siteId,
            activePublicationId,
            activeBuildId,
          );
          cachedSource = materializedReaderSource(publication, entrypoint);
          return cachedSource;
        } catch (error) {
          console.error(
            "reader mcp materialization failed",
            JSON.stringify({
              siteId: entrypoint.siteId,
              publicationId: activePublicationId,
              buildId: activeBuildId,
              reason: error instanceof Error ? error.message : String(error),
            }),
          );
          throw new ReaderMcpHttpError(
            503,
            "SERVICE_UNAVAILABLE",
            "Service unavailable",
          );
        }
      },
      searchSite: createCoreSiteSearch({
        coreBaseUrl: multiSite.config.coreBaseUrl,
        siteId: entrypoint.siteId,
        accessMode: "public",
        request: context.request,
      }),
    });
  }

  // Published resources: Public serves exact verified bytes with long-lived
  // immutable caching; Restricted proxies them with the reader credential.
  if (innerPath.startsWith("/_pub/")) {
    const rest = innerPath.slice("/_pub/".length);
    const slash = rest.indexOf("/");
    if (slash <= 0) return genericStatusResponse(404);
    const requestedBuildId = rest.slice(0, slash);
    let resourcePath: string;
    try {
      resourcePath = decodeURIComponent(rest.slice(slash + 1));
    } catch {
      return genericStatusResponse(404);
    }
    if (entrypoint.accessMode !== "public") {
      if (
        !entrypoint.activeBuildId ||
        requestedBuildId !== entrypoint.activeBuildId
      ) {
        return genericStatusResponse(404);
      }
      const config = privateReaderConfigForEntrypoint(
        multiSite.config.coreBaseUrl,
        entrypoint.siteId,
        entrypoint.organizationId,
        entrypoint.canonicalBaseUrl,
      );
      const resource = await fetchPrivateResource(
        config,
        readerCredentialHeaders(context.request),
        resourcePath,
      );
      if (resource.status !== 200) {
        return new Response(
          denialHtml(
            resource.status,
            config,
            context.url.toString(),
            entrypoint.mountPrefix,
          ),
          {
            status: resource.status,
            headers: {
              ...privateResponseHeaders(),
              "content-type": "text/html; charset=utf-8",
            },
          },
        );
      }
      return new Response(new Uint8Array(resource.bytes), {
        status: 200,
        headers: {
          ...privateResponseHeaders(),
          "content-type": resource.mediaType || "application/octet-stream",
          "content-length": String(resource.bytes.length),
        },
      });
    }
    return servePublicResource({
      materializer: multiSite.materializer,
      entrypoint,
      requestedBuildId,
      resourcePath,
      ifNoneMatch: context.request.headers.get("if-none-match"),
    });
  }

  if (context.request.method !== "GET" && context.request.method !== "HEAD") {
    return genericStatusResponse(404);
  }

  // P3-T046 SEO endpoints before isStaticAsset & restricted/public split:
  // - /robots.txt is public-readable even on restricted sites (fixed Disallow: /)
  // - /sitemap.xml returns 404 on restricted or robotsDisallowAll sites
  if (innerPath === "/robots.txt") {
    const body = buildRobotsTxt({
      accessMode: entrypoint.accessMode,
      distribution: entrypoint.distribution,
      canonicalBaseUrl: entrypoint.canonicalBaseUrl,
    });
    const headers: Record<string, string> =
      entrypoint.accessMode === "restricted"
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
    return new Response(context.request.method === "HEAD" ? null : body, {
      status: 200,
      headers,
    });
  }

  if (innerPath === "/sitemap.xml") {
    if (
      entrypoint.accessMode === "restricted" ||
      entrypoint.distribution?.robotsDisallowAll
    ) {
      return genericStatusResponse(404);
    }
    const activePublicationId = entrypoint.activePublicationId;
    const activeBuildId = entrypoint.activeBuildId;
    if (!activePublicationId || !activeBuildId) {
      return genericStatusResponse(404);
    }
    const cacheKey = sitemapCacheKey(
      activeBuildId,
      entrypoint.canonicalBaseUrl,
      entrypoint.distribution,
    );
    let xml = sitemapCache.get(cacheKey);
    if (xml === undefined) {
      let publication: MaterializedPublication;
      try {
        publication = await multiSite.materializer.load(
          entrypoint.siteId,
          activePublicationId,
          activeBuildId,
        );
      } catch (error) {
        console.error(
          "sitemap materialization failed",
          JSON.stringify({
            siteId: entrypoint.siteId,
            publicationId: activePublicationId,
            buildId: activeBuildId,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
        return genericStatusResponse(503);
      }
      xml = buildSitemapXml({
        manifest: publication.manifest,
        accessMode: entrypoint.accessMode,
        distribution: entrypoint.distribution,
        canonicalBaseUrl: entrypoint.canonicalBaseUrl,
      });
      if (xml !== null) {
        if (sitemapCache.size >= SITEMAP_CACHE_MAX) {
          const oldest = sitemapCache.keys().next().value;
          if (oldest !== undefined) sitemapCache.delete(oldest);
        }
        sitemapCache.set(cacheKey, xml);
      }
    }
    if (!xml) {
      return genericStatusResponse(404);
    }
    return new Response(context.request.method === "HEAD" ? null : xml, {
      status: 200,
      headers: {
        "content-type": "application/xml; charset=utf-8",
        "cache-control": "public, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  }

  if (entrypoint.accessMode === "restricted") {
    return handlePrivateRequest(
      context,
      next,
      privateReaderConfigForEntrypoint(
        multiSite.config.coreBaseUrl,
        entrypoint.siteId,
        entrypoint.organizationId,
        entrypoint.canonicalBaseUrl,
      ),
      entrypoint.mountPrefix,
      entrypoint.readerQaEnabled,
      {
        redirect: entrypoint.redirect,
        distribution: entrypoint.distribution,
        canonicalBaseUrl: entrypoint.canonicalBaseUrl,
      },
    );
  }

  // Public site redirects: dispatched before isStaticAsset / materialization,
  // with short cache (max-age=300) and incoming query forwarding.
  if (entrypoint.redirect) {
    const location = resolveRedirectLocationWithQuery(
      entrypoint.redirect.location,
      context.url.search,
    );
    const headers: Record<string, string> = {
      location,
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    };
    if (entrypoint.distribution?.robotsDisallowAll) {
      headers["x-robots-tag"] = "noindex, nofollow";
    }
    return new Response(null, {
      status: entrypoint.redirect.statusCode,
      headers,
    });
  }

  // P3-T047 AI-Ready endpoints (/llms.txt, /llms-full.txt, *.md) before
  // isStaticAsset guard on public sites.
  if (isAiDistributionPath(innerPath)) {
    const dist = effectiveSiteDistribution(entrypoint.distribution);
    const lower = innerPath.toLowerCase();
    if (
      (lower === "/llms.txt" && !dist.llmsTxtEnabled) ||
      (lower === "/llms-full.txt" && !dist.llmsFullTxtEnabled) ||
      (isMarkdownPagePath(innerPath) && !dist.markdownEndpointsEnabled)
    ) {
      return genericStatusResponse(404);
    }
    const activePublicationId = entrypoint.activePublicationId;
    const activeBuildId = entrypoint.activeBuildId;
    if (!activePublicationId || !activeBuildId) {
      return genericStatusResponse(404);
    }
    // P8-T020 conditional precheck: the text surfaces are pure functions of
    // (build id, path, canonical base, mount prefix, byte budget), so a valid
    // If-None-Match answers 304 before materialization and without reading a
    // single cached resource from disk.
    const pageVariant = publicPageVariant(entrypoint);
    if (lower === "/llms.txt" || lower === "/llms-full.txt") {
      const etagPath =
        lower === "/llms-full.txt"
          ? `${innerPath}:max=${dist.llmsFullMaxBytes}:base=${entrypoint.canonicalBaseUrl ?? ""}`
          : `${innerPath}:base=${entrypoint.canonicalBaseUrl ?? ""}`;
      const headers = publicPageHeaders(
        activeBuildId,
        etagPath,
        rendererRevision,
        entrypoint.readerQaEnabled,
        pageVariant,
      );
      if (
        ifNoneMatchMatches(
          context.request.headers.get("if-none-match"),
          headers.etag,
          { allowWildcard: false },
        )
      ) {
        return new Response(null, { status: 304, headers });
      }
    }
    let publication: MaterializedPublication;
    try {
      publication = await multiSite.materializer.load(
        entrypoint.siteId,
        activePublicationId,
        activeBuildId,
      );
    } catch (error) {
      console.error(
        "ai distribution materialization failed",
        JSON.stringify({
          siteId: entrypoint.siteId,
          publicationId: activePublicationId,
          buildId: activeBuildId,
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      return genericStatusResponse(503);
    }
    const source = materializedReaderSource(publication, entrypoint);
    const aiResult = buildAiDistributionCached(source, innerPath);
    if (aiResult.status !== 200 || aiResult.body === undefined) {
      return genericStatusResponse(404);
    }
    const headers: Record<string, string> = {
      "content-type": aiResult.contentType!,
      ...(aiResult.extraHeaders ?? {}),
    };
    if (dist.robotsDisallowAll) {
      headers["x-robots-tag"] = "noindex, nofollow";
    }
    const etagPath =
      lower === "/llms-full.txt"
        ? `${innerPath}:max=${dist.llmsFullMaxBytes}:base=${source.canonicalBaseUrl ?? ""}`
        : `${innerPath}:base=${source.canonicalBaseUrl ?? ""}`;
    const response = new Response(
      context.request.method === "HEAD" ? null : aiResult.body,
      { status: 200, headers },
    );
    return decoratePublicResponse(
      context,
      response,
      publication.buildId,
      etagPath,
      entrypoint.readerQaEnabled,
      pageVariant,
    );
  }

  if (isStaticAsset(innerPath)) {
    return genericStatusResponse(404);
  }

  // Public Sites materialize the exact (siteId, publicationId, buildId) head
  // once and then serve verified immutable bytes.
  const activePublicationId = entrypoint.activePublicationId;
  const activeBuildId = entrypoint.activeBuildId;
  if (!activePublicationId || !activeBuildId) {
    return genericStatusResponse(404);
  }
  const pageVariant = publicPageVariant(entrypoint);
  // P8-T020 pre-render conditional: the HTML validator binds the immutable
  // build id, the renderer revision, runtime config and the Site-internal path.
  // A matching exact ETag answers 304 before SSR; `*` is deferred until route
  // existence and materialization are verified.
  {
    const headers = publicPageHeaders(
      activeBuildId,
      innerPath,
      rendererRevision,
      entrypoint.readerQaEnabled,
      pageVariant,
    );
    if (
      ifNoneMatchMatches(
        context.request.headers.get("if-none-match"),
        headers.etag,
        { allowWildcard: false },
      )
    ) {
      return new Response(null, { status: 304, headers });
    }
  }
  let publication: MaterializedPublication;
  try {
    publication = await multiSite.materializer.load(
      entrypoint.siteId,
      activePublicationId,
      activeBuildId,
    );
  } catch (error) {
    // Fail closed, but never silently: an operator must be able to tell a Core
    // outage from a snapshot/archive mismatch instead of seeing only a 503.
    console.error(
      "public head materialization failed",
      JSON.stringify({
        siteId: entrypoint.siteId,
        publicationId: activePublicationId,
        buildId: activeBuildId,
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
    return genericStatusResponse(503);
  }
  const source = materializedReaderSource(publication, entrypoint);
  if (!isRenderableReaderPath(source, innerPath)) {
    return genericStatusResponse(404);
  }
  context.locals.source = source;
  context.locals.multiSite = {
    siteId: entrypoint.siteId,
    mountPrefix: entrypoint.mountPrefix,
    accessMode: "public",
    publicationId: publication.publicationId,
    buildId: publication.buildId,
    innerPath,
  };
  // `next(payload)` renders the Site-internal path; on the Node adapter it
  // does not re-run this middleware, so decorate the response in this pass.
  const response = await next(`${innerPath}${context.url.search}`);
  return decoratePublicResponse(
    context,
    response,
    publication.buildId,
    innerPath,
    entrypoint.readerQaEnabled,
    pageVariant,
  );
}

export const onRequest = defineMiddleware(async (context, next) => {
  if (mode === "fixture" || mode === "export") return next();
  if (mode === "private") return legacyPrivate(context, next);
  return multiSiteRequest(context, next);
});
