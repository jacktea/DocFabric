import { randomUUID } from "node:crypto";
import type { APIContext, MiddlewareNext } from "astro";
import { defineMiddleware } from "astro:middleware";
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

export const onRequest = defineMiddleware((context, next: MiddlewareNext) => {
  if (!pipeline) {
    return next();
  }
  return pipeline.handle({
    request: context.request,
    url: context.url,
    clientAddress: safeClientAddress(context),
    locals: context.locals,
    next: (rewriteTarget) =>
      rewriteTarget !== undefined ? next(rewriteTarget) : next(),
  });
});
