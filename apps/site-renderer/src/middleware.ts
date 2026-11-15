import { defineMiddleware } from "astro:middleware";
import {
  PrivateAccessError,
  checkPrivateEnvelope,
  denialHtml,
  fetchPrivateAnalytics,
  fetchPrivatePayloads,
  fetchPrivatePublication,
  fetchPrivateResource,
  fetchPrivateSearch,
  isPrivateAnalyticsPath,
  isPrivateMode,
  isPrivateSearchPath,
  privateReaderConfig,
  privateReaderSource,
  privateResponseHeaders,
  publicationResourcePath,
  readerCredentialHeaders,
  type PrivateAnalyticsResult,
  type PrivateSearchResult,
} from "./lib/private";

function isStaticAsset(pathname: string): boolean {
  return (
    pathname.startsWith("/_astro/") ||
    pathname.startsWith("/_image") ||
    /\.[A-Za-z0-9]+$/.test(pathname)
  );
}

function hasReaderCredential(request: Request): boolean {
  return Boolean(
    request.headers.get("cookie") || request.headers.get("authorization"),
  );
}

// Static exports keep their build-time pipeline: this middleware is inert
// unless DOCFABRIC_SITE_MODE=private. In private mode every HTML request and
// every /publication/ subresource is resolved against the live Active
// Publication with the reader's own credential, never from a shared cache.
export const onRequest = defineMiddleware(async (context, next) => {
  if (!isPrivateMode()) return next();
  const config = privateReaderConfig();
  if (!config) return next();

  const credentials = readerCredentialHeaders(context.request);
  // P7-T005 same-origin search gateway: the reader page's browser fetch never
  // reaches Core directly, so the reader credential stays on this origin and
  // the Core answer (restricted 401/403 included) is proxied verbatim, no-store.
  if (
    context.request.method === "GET" &&
    isPrivateSearchPath(context.url.pathname, config.siteId)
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
    isPrivateAnalyticsPath(context.url.pathname, config.siteId)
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
  const resourcePath = publicationResourcePath(context.url.pathname);
  if (resourcePath) {
    const resource = await fetchPrivateResource(
      config,
      credentials,
      resourcePath,
    );
    if (resource.status !== 200) {
      return new Response(
        denialHtml(resource.status, config, context.url.toString()),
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
  if (
    !["GET", "HEAD"].includes(context.request.method) ||
    isStaticAsset(context.url.pathname)
  ) {
    return next();
  }

  try {
    const envelope = await fetchPrivatePublication(config, credentials);
    const mode = checkPrivateEnvelope(config, envelope);
    // Defense in depth: a restricted head must never render for a request that
    // carries no reader credential, even if a proxy mislabels the response.
    if (mode === "restricted" && !hasReaderCredential(context.request)) {
      throw new PrivateAccessError(401);
    }
    const payloads = await fetchPrivatePayloads(
      config,
      credentials,
      envelope.manifest,
    );
    context.locals.source = privateReaderSource(envelope, payloads);
    context.locals.privateMode = true;
    const response = await next();
    for (const [key, value] of Object.entries(privateResponseHeaders())) {
      response.headers.set(key, value);
    }
    return response;
  } catch (error) {
    const status = error instanceof PrivateAccessError ? error.status : 503;
    return new Response(denialHtml(status, config, context.url.toString()), {
      status,
      headers: {
        ...privateResponseHeaders(),
        "content-type": "text/html; charset=utf-8",
      },
    });
  }
});
