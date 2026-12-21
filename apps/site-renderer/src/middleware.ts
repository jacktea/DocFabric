import { randomUUID } from "node:crypto";
import type { APIContext, MiddlewareNext } from "astro";
import { defineMiddleware } from "astro:middleware";
import {
  getRendererMetrics,
  maybeStartRendererMetricsServer,
  normalizeRendererMethod,
  rendererStatusClass,
  type RendererRequestMode,
} from "./lib/metrics";
import { PublicationMaterializer, RuntimeResolver } from "./lib/multiSiteCache";
import {
  createLegacyPrivateAdapter,
  createMultiSiteAdapter,
} from "./lib/readerAdapters";
import { ReaderRequestPipeline } from "./lib/readerPipeline";
import { multiSiteConfig, rendererMode } from "./lib/runtime";

// Public reader HTML is cached by buildId + inner path. A renderer deploy
// (code/template change) reuses the same Publication build id, so the
// validator must also change per process/deploy or clients keep 304-ing old
// HTML. The env value lets a deploy pin an explicit revision.
const rendererRevision =
  (process.env.DOCFABRIC_RENDERER_REVISION ?? "").trim().slice(0, 32) ||
  randomUUID().slice(0, 12);

const mode = rendererMode();

const pipeline: ReaderRequestPipeline | null = (() => {
  if (mode === "fixture" || mode === "export") {
    return null;
  }
  if (mode === "private") {
    return new ReaderRequestPipeline(
      createLegacyPrivateAdapter({
        rendererRevision,
        rendererSecret: process.env.DOCFABRIC_RENDERER_SECRET ?? "",
      }),
    );
  }
  const config = multiSiteConfig();
  return new ReaderRequestPipeline(
    createMultiSiteAdapter({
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
      rendererRevision,
    }),
  );
})();

function safeClientAddress(context: APIContext): string | null {
  try {
    return context.clientAddress ?? null;
  } catch {
    return null;
  }
}

function requestMode(
  context: APIContext,
  pathname: string,
): RendererRequestMode {
  if (pathname === "/_healthz" || pathname.startsWith("/_internal/")) {
    return "control";
  }
  if (context.locals.privateMode) return "restricted";
  const accessMode =
    context.locals.resolvedMode ?? context.locals.multiSite?.accessMode;
  if (accessMode === "public") return "public";
  if (accessMode === "restricted") return "restricted";
  return "other";
}

maybeStartRendererMetricsServer();

export const onRequest = defineMiddleware(
  async (context, next: MiddlewareNext) => {
    const started = process.hrtime.bigint();
    const pathname = context.url.pathname;
    const record = (status: number, responseMode?: RendererRequestMode) => {
      const seconds = Number(process.hrtime.bigint() - started) / 1_000_000_000;
      getRendererMetrics().observeHttp(
        responseMode ?? requestMode(context, pathname),
        normalizeRendererMethod(context.request.method),
        rendererStatusClass(status),
        seconds,
      );
    };
    try {
      const response = pipeline
        ? await pipeline.handle({
            request: context.request,
            url: context.url,
            clientAddress: safeClientAddress(context),
            locals: context.locals,
            next: (rewriteTarget) =>
              rewriteTarget !== undefined ? next(rewriteTarget) : next(),
          })
        : await next();
      record(response.status);
      return response;
    } catch (error) {
      record(500);
      throw error;
    }
  },
);
