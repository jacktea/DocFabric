// Runtime adapters binding ReaderRequestPipeline to multi-site core runtime
// resolution/materialization and legacy single-site private SSR.

import { managedPrefixFromEnv } from "./loader.ts";
import {
  PublicationMaterializer,
  RuntimeResolver,
  decodeResolvePath,
  effectiveSiteDistribution,
  genericStatusResponse,
  handleRendererControlRequest,
  normalizeRequestHost,
  serveableEntrypoint,
  servePublicResource,
  type MaterializedPublication,
} from "./multiSiteCache.ts";
import {
  denialHtml,
  fetchPrivateAnalytics,
  fetchPrivatePayloads,
  fetchPrivatePublication,
  fetchPrivateResource,
  fetchPrivateRoutePayloads,
  fetchPrivateSearch,
  privateReaderConfig,
  privateReaderConfigForEntrypoint,
  privateResponseHeaders,
  type FetchPrivateResourceOptions,
  type PrivateReaderConfig,
  type PrivateResourceResult,
} from "./private.ts";
import type {
  ReaderPipelineAdapter,
  ReaderPipelineRequest,
  ResolvedReaderSite,
  SiteResolutionResult,
} from "./readerPipeline.ts";
import { stripMountPrefix } from "./routes.ts";
import type { MultiSiteRuntimeConfig } from "./runtime.ts";

export interface MultiSiteAdapterOptions {
  config: MultiSiteRuntimeConfig;
  resolver: RuntimeResolver;
  materializer: PublicationMaterializer;
  rendererRevision: string;
}

export function createMultiSiteAdapter(
  options: MultiSiteAdapterOptions,
): ReaderPipelineAdapter {
  const { config, resolver, materializer, rendererRevision } = options;

  const statusResponse = (status: 404 | 503, method: string): Response => {
    const base = genericStatusResponse(status);
    if (method !== "HEAD") return base;
    return new Response(null, { status: base.status, headers: base.headers });
  };

  return {
    mode: "multi-site",
    rendererRevision,

    handleControl(request: Request): Promise<Response | null> {
      return handleRendererControlRequest(request, {
        rendererSecret: config.rendererSecret,
        mode: "multi-site",
        resolver,
        materializer,
      });
    },

    async resolveSite(
      req: ReaderPipelineRequest,
    ): Promise<SiteResolutionResult> {
      const host = normalizeRequestHost(
        req.request.headers.get("host") ?? req.url.host,
      );
      const resolvePath = decodeResolvePath(req.url.pathname);
      if (!host || !resolvePath) {
        return {
          matched: false,
          response: statusResponse(404, req.request.method),
        };
      }

      const resolution = await resolver.resolve(host, resolvePath);
      const entrypoint = serveableEntrypoint(resolution);
      if (!entrypoint) {
        return {
          matched: false,
          response: statusResponse(404, req.request.method),
        };
      }

      const innerPath = stripMountPrefix(entrypoint.mountPrefix, resolvePath);
      if (innerPath === null) {
        return {
          matched: false,
          response: statusResponse(404, req.request.method),
        };
      }

      const privateConfig =
        entrypoint.accessMode === "restricted"
          ? privateReaderConfigForEntrypoint(
              config.coreBaseUrl,
              entrypoint.siteId,
              entrypoint.organizationId,
              entrypoint.canonicalBaseUrl,
            )
          : null;

      return {
        matched: true,
        site: {
          mode: "multi-site",
          siteId: entrypoint.siteId,
          organizationId: entrypoint.organizationId,
          mountPrefix: entrypoint.mountPrefix,
          innerPath,
          accessMode: entrypoint.accessMode,
          coreBaseUrl: config.coreBaseUrl,
          canonicalBaseUrl: entrypoint.canonicalBaseUrl,
          readerQaEnabled: entrypoint.readerQaEnabled,
          distribution: effectiveSiteDistribution(entrypoint.distribution),
          activePublicationId: entrypoint.activePublicationId,
          activeBuildId: entrypoint.activeBuildId,
          redirect: entrypoint.redirect ?? null,
          privateConfig,
          entrypoint,
        },
      };
    },

    async materializePublic(
      site: ResolvedReaderSite,
      failureContext: string,
    ): Promise<MaterializedPublication> {
      if (!site.activePublicationId || !site.activeBuildId) {
        throw new Error(`${failureContext}: missing active publication head`);
      }
      try {
        return await materializer.load(
          site.siteId,
          site.activePublicationId,
          site.activeBuildId,
        );
      } catch (error) {
        // Fail closed, never silently: log structured failure reason for operators.
        console.error(
          failureContext,
          JSON.stringify({
            siteId: site.siteId,
            publicationId: site.activePublicationId,
            buildId: site.activeBuildId,
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
        throw error;
      }
    },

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
    ): Promise<Response> {
      if (!site.entrypoint) {
        return Promise.resolve(genericStatusResponse(404));
      }
      return servePublicResource({
        materializer,
        entrypoint: site.entrypoint,
        requestedBuildId,
        resourcePath,
        ifNoneMatch,
        range: options?.range ?? null,
        download: options?.download === true,
        method: options?.method,
      });
    },

    fetchRestrictedPublication: (cfg, credentials) =>
      fetchPrivatePublication(cfg, credentials),
    fetchRestrictedPayloads: (cfg, credentials, pins) =>
      fetchPrivatePayloads(cfg, credentials, pins),
    fetchRestrictedRoutePayloads: (cfg, credentials, manifest, innerPath) =>
      fetchPrivateRoutePayloads(cfg, credentials, manifest, innerPath),
    fetchRestrictedResource: (
      cfg,
      credentials,
      resourcePath,
      reqOptions?: FetchPrivateResourceOptions,
    ): Promise<PrivateResourceResult> =>
      fetchPrivateResource(cfg, credentials, resourcePath, fetch, reqOptions),
    fetchLegacySearch: (cfg, credentials, search) =>
      fetchPrivateSearch(cfg, credentials, search),
    fetchLegacyAnalytics: (cfg, credentials, request) =>
      fetchPrivateAnalytics(cfg, credentials, request),

    privateConfigForSiteId(
      siteId: string,
      canonicalBaseUrl: string | null = null,
    ): PrivateReaderConfig | null {
      if (!siteId) return null;
      return privateReaderConfigForEntrypoint(
        config.coreBaseUrl,
        siteId,
        null,
        canonicalBaseUrl,
      );
    },
  };
}

export interface LegacyPrivateAdapterOptions {
  rendererRevision: string;
  rendererSecret?: string;
  getConfig?: () => PrivateReaderConfig | null;
  getMountPrefix?: () => string;
}

export function createLegacyPrivateAdapter(
  options: LegacyPrivateAdapterOptions,
): ReaderPipelineAdapter {
  const {
    rendererRevision,
    rendererSecret = "",
    getConfig = () => privateReaderConfig(),
    getMountPrefix = () => managedPrefixFromEnv(),
  } = options;

  return {
    mode: "legacy-private",
    rendererRevision,

    handleControl(request: Request): Promise<Response | null> {
      return handleRendererControlRequest(request, {
        rendererSecret,
        mode: "private",
        resolver: null,
        materializer: null,
      });
    },

    async resolveSite(
      req: ReaderPipelineRequest,
    ): Promise<SiteResolutionResult> {
      const config = getConfig();
      if (!config) {
        return { matched: false, response: await req.next() };
      }
      const mountPrefix = getMountPrefix();
      const innerPath = stripMountPrefix(mountPrefix, req.url.pathname);
      if (innerPath === null) {
        return {
          matched: false,
          response: new Response(
            req.request.method === "HEAD"
              ? null
              : denialHtml(404, config, req.url.toString(), mountPrefix),
            {
              status: 404,
              headers: {
                ...privateResponseHeaders(),
                "content-type": "text/html; charset=utf-8",
                "x-robots-tag": "noindex, nofollow",
              },
            },
          ),
        };
      }
      return {
        matched: true,
        site: {
          mode: "legacy-private",
          siteId: config.siteId,
          organizationId: config.organizationId,
          mountPrefix,
          innerPath,
          accessMode: "restricted",
          coreBaseUrl: config.coreBaseUrl,
          canonicalBaseUrl: config.publicUrl,
          readerQaEnabled: false,
          distribution: effectiveSiteDistribution(null),
          activePublicationId: null,
          activeBuildId: null,
          redirect: null,
          privateConfig: config,
        },
      };
    },

    materializePublic(): Promise<MaterializedPublication> {
      return Promise.reject(
        new Error("legacy private mode does not materialize public heads"),
      );
    },

    servePublicAsset(): Promise<Response> {
      return Promise.resolve(genericStatusResponse(404));
    },

    fetchRestrictedPublication: (cfg, credentials) =>
      fetchPrivatePublication(cfg, credentials),
    fetchRestrictedPayloads: (cfg, credentials, pins) =>
      fetchPrivatePayloads(cfg, credentials, pins),
    fetchRestrictedRoutePayloads: (cfg, credentials, manifest, innerPath) =>
      fetchPrivateRoutePayloads(cfg, credentials, manifest, innerPath),
    fetchRestrictedResource: (
      cfg,
      credentials,
      resourcePath,
      reqOptions?: FetchPrivateResourceOptions,
    ): Promise<PrivateResourceResult> =>
      fetchPrivateResource(cfg, credentials, resourcePath, fetch, reqOptions),
    fetchLegacySearch: (cfg, credentials, search) =>
      fetchPrivateSearch(cfg, credentials, search),
    fetchLegacyAnalytics: (cfg, credentials, request) =>
      fetchPrivateAnalytics(cfg, credentials, request),

    privateConfigForSiteId(): PrivateReaderConfig | null {
      return getConfig();
    },
  };
}
