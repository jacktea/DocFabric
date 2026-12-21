// P3-T022 same-origin reader gateway (spec §4.2/§4.5). Every browser call the
// reader page makes stays on the Site origin: search, page views and feedback
// are proxied to Core under the fixed `_gateway` prefix. The public HTML never
// carries a Site id or a Core base URL; only the mount-prefixed relative
// endpoints below are serialized into the page. The retired cross-site
// `follow`/`arrive` entrypoints (ADR-055 §8) have no route here anymore.
import {
  coreApiUrl,
  coreRequest,
  coreStreamRequest,
  type CoreStreamResponse,
  type CoreTransportResponse,
} from "./coreTransport.ts";
import {
  readRequestBodyWithinLimit,
  resolveForwardedClientIp,
} from "./requestBody.ts";
import { getRendererMetrics } from "./metrics.ts";
import { withMountPrefix } from "./routes.ts";

export type ReaderAccessMode = "public" | "restricted";

export const GATEWAY_SEARCH_PATH = "/_gateway/search";
export const GATEWAY_ANALYTICS_PATH = "/_gateway/analytics";
export const GATEWAY_AI_ASK_PATH = "/_gateway/ai/ask";

const MAX_ANALYTICS_BODY_BYTES = 16 * 1024;
const MAX_AI_ASK_BODY_BYTES = 64 * 1024;

export interface ReaderGatewayContext {
  coreBaseUrl: string;
  siteId: string;
  accessMode: ReaderAccessMode;
  mountPrefix: string;
  organizationId?: string | null;
  clientAddress?: string | null;
  request: Request;
  /** The public request URL, still carrying the mount prefix. */
  requestUrl: URL;
  /** Exact Site origin/base from the resolved entrypoint, when available. */
  canonicalBaseUrl?: string | null;
}

export function gatewaySearchEndpoint(mountPrefix: string): string {
  return withMountPrefix(mountPrefix, GATEWAY_SEARCH_PATH);
}

export function gatewayAnalyticsEndpoint(mountPrefix: string): string {
  return withMountPrefix(mountPrefix, GATEWAY_ANALYTICS_PATH);
}

export function gatewayAiAskEndpoint(mountPrefix: string): string {
  return withMountPrefix(mountPrefix, GATEWAY_AI_ASK_PATH);
}

/** One `_gateway` analytics suffix; anything else is outside the gateway. */
export function analyticsGatewaySuffix(innerPath: string): string | null {
  if (innerPath === `${GATEWAY_ANALYTICS_PATH}/page-views`) return "page-views";
  if (innerPath === `${GATEWAY_ANALYTICS_PATH}/feedback`) return "feedback";
  return null;
}

export function isSameOriginGatewayPath(innerPath: string): boolean {
  return (
    innerPath === GATEWAY_SEARCH_PATH ||
    innerPath === GATEWAY_AI_ASK_PATH ||
    analyticsGatewaySuffix(innerPath) !== null
  );
}

function genericGatewayNotFound(): Response {
  return new Response(null, {
    status: 404,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function genericGatewayUnavailable(): Response {
  return new Response(null, {
    status: 503,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

/** Public gateways never forward a reader credential; restricted ones only
 * forward the credential the browser already holds on this origin. */
function forwardedCredentialHeaders(
  context: ReaderGatewayContext,
): Record<string, string> {
  if (context.accessMode !== "restricted") return {};
  const headers: Record<string, string> = {};
  const cookie = context.request.headers.get("cookie");
  if (cookie) headers.cookie = cookie;
  const authorization = context.request.headers.get("authorization");
  if (authorization) headers.authorization = authorization;
  return headers;
}

function gatewayHeaders(
  context: ReaderGatewayContext,
  mediaType: string | null,
): Headers {
  const headers = new Headers();
  if (mediaType) headers.set("content-type", mediaType);
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  if (context.accessMode === "restricted") {
    headers.set("vary", "Cookie, Authorization");
  }
  return headers;
}

function headerValue(
  response: CoreTransportResponse,
  name: string,
): string | null {
  const value = response.headers[name];
  if (Array.isArray(value)) return value.join(", ");
  return value ?? null;
}

function responseBody(response: CoreTransportResponse): BodyInit | null {
  if (!response.body.length) return null;
  return new Uint8Array(response.body) as unknown as BodyInit;
}

/** Forward one reader search. The Core answer (200, 400, 401/403, 404, 503) is
 * returned with its own status and media type and is never cached. */
export async function proxyReaderSearch(
  context: ReaderGatewayContext,
): Promise<Response> {
  if (context.request.method !== "GET") return genericGatewayNotFound();
  let response: CoreTransportResponse;
  try {
    response = await coreRequest({
      url: coreApiUrl(
        context.coreBaseUrl,
        `/public/sites/${context.siteId}/search${context.requestUrl.search}`,
      ),
      method: "GET",
      headers: {
        accept: "application/json",
        ...forwardedCredentialHeaders(context),
      },
    });
  } catch {
    getRendererMetrics().recordCoreProxyError("search");
    return genericGatewayUnavailable();
  }
  if (response.status >= 500) {
    getRendererMetrics().recordCoreProxyError("search");
  }
  return new Response(responseBody(response), {
    status: response.status,
    headers: gatewayHeaders(
      context,
      headerValue(response, "content-type") ?? "application/problem+json",
    ),
  });
}

function gatewayPayloadTooLargeResponse(
  context: ReaderGatewayContext,
): Response {
  const headers = gatewayHeaders(context, "application/problem+json");
  if (context.accessMode === "restricted") {
    headers.set("cache-control", "no-store, private");
  }
  return new Response(
    JSON.stringify({
      type: "urn:docfabric:problem:payload-too-large",
      title: "Request body too large",
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
    }),
    { status: 413, headers },
  );
}

/** Forward one reader page-view POST or feedback GET/POST, preserving the
 * method, JSON body and query. A 204 stays an empty 204. */
export async function proxyReaderAnalytics(
  context: ReaderGatewayContext,
  suffix: string,
): Promise<Response> {
  const method = context.request.method;
  const allowed =
    suffix === "feedback"
      ? method === "GET" || method === "POST"
      : method === "POST";
  if (!allowed) return genericGatewayNotFound();

  let body: Buffer | undefined;
  let requestHeaders: Record<string, string> = {
    accept: "application/json",
    ...forwardedCredentialHeaders(context),
  };
  if (method !== "GET" && method !== "HEAD") {
    const readResult = await readRequestBodyWithinLimit(
      context.request,
      MAX_ANALYTICS_BODY_BYTES,
    );
    if (readResult.tooLarge) {
      return gatewayPayloadTooLargeResponse(context);
    }
    body = readResult.bytes;
    const contentType = context.request.headers.get("content-type");
    if (contentType) requestHeaders["content-type"] = contentType;
    requestHeaders = { ...requestHeaders };
  }

  let response: CoreTransportResponse;
  try {
    response = await coreRequest({
      url: coreApiUrl(
        context.coreBaseUrl,
        `/public/sites/${context.siteId}/analytics/${suffix}${context.requestUrl.search}`,
      ),
      method,
      headers: requestHeaders,
      body,
    });
  } catch {
    getRendererMetrics().recordCoreProxyError("analytics");
    return genericGatewayUnavailable();
  }
  if (response.status >= 500) {
    getRendererMetrics().recordCoreProxyError("analytics");
  }
  return new Response(response.status === 204 ? null : responseBody(response), {
    status: response.status,
    headers: gatewayHeaders(context, headerValue(response, "content-type")),
  });
}

function streamHeaderValue(
  response: CoreStreamResponse,
  name: string,
): string | null {
  const value = response.headers[name];
  if (Array.isArray(value)) return value.join(", ");
  return value ?? null;
}

/** Forward one reader RAG Q&A POST (`/_gateway/ai/ask`) as a streaming SSE
 * response. Public mode strips credentials; restricted mode forwards Cookie /
 * Authorization and forces `Cache-Control: no-store, private` + `Vary`.
 * Preserves 429 `Retry-After` and returns 401/403 problems without leaking
 * site content. */
export async function proxyReaderAiAsk(
  context: ReaderGatewayContext,
): Promise<Response> {
  if (context.request.method !== "POST") {
    const headers = gatewayHeaders(context, "application/problem+json");
    headers.set("allow", "POST");
    return new Response(
      JSON.stringify({
        type: "urn:docfabric:problem:method-not-allowed",
        title: "Method not allowed",
        status: 405,
        code: "METHOD_NOT_ALLOWED",
      }),
      { status: 405, headers },
    );
  }

  const readResult = await readRequestBodyWithinLimit(
    context.request,
    MAX_AI_ASK_BODY_BYTES,
  );
  if (readResult.tooLarge) {
    return gatewayPayloadTooLargeResponse(context);
  }
  const bytes = readResult.bytes;

  const requestHeaders: Record<string, string> = {
    accept: "text/event-stream, application/json, application/problem+json",
    "content-type":
      context.request.headers.get("content-type") || "application/json",
    ...forwardedCredentialHeaders(context),
  };
  const anonSession = context.request.headers.get(
    "x-docfabric-anonymous-session",
  );
  if (anonSession) {
    requestHeaders["x-docfabric-anonymous-session"] = anonSession;
  }
  const clientIp = resolveForwardedClientIp(
    context.request,
    context.clientAddress,
  );
  if (clientIp) {
    requestHeaders["x-forwarded-for"] = clientIp;
  }

  let response: CoreStreamResponse;
  try {
    response = await coreStreamRequest({
      url: coreApiUrl(
        context.coreBaseUrl,
        `/public/sites/${context.siteId}/ai/ask${context.requestUrl.search}`,
      ),
      method: "POST",
      headers: requestHeaders,
      body: bytes,
      signal: context.request.signal,
    });
  } catch {
    getRendererMetrics().recordCoreProxyError("ai_ask");
    const unavailable = genericGatewayUnavailable();
    if (context.accessMode === "restricted") {
      unavailable.headers.set("cache-control", "no-store, private");
      unavailable.headers.set("vary", "Cookie, Authorization");
    }
    return unavailable;
  }
  if (response.status >= 500) {
    getRendererMetrics().recordCoreProxyError("ai_ask");
  }

  const mediaType =
    streamHeaderValue(response, "content-type") ??
    (response.status >= 400
      ? "application/problem+json"
      : "text/event-stream; charset=utf-8");
  const headers = gatewayHeaders(context, mediaType);
  if (context.accessMode === "restricted") {
    headers.set("cache-control", "no-store, private");
    headers.set("vary", "Cookie, Authorization");
  }
  if (response.status === 401 || response.status === 403) {
    let code = response.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN";
    if (response.body) {
      try {
        const raw = await new Response(response.body).text();
        const parsed = JSON.parse(raw) as { code?: unknown };
        if (parsed?.code === "AI_FEATURE_DISABLED") {
          code = "AI_FEATURE_DISABLED";
        }
      } catch {
        // Ignore upstream body errors; never leak raw upstream details on 401/403.
      }
    }
    headers.set("content-type", "application/problem+json");
    return new Response(
      JSON.stringify({
        type: `urn:docfabric:problem:${code.toLowerCase()}`,
        title: response.status === 401 ? "Unauthenticated" : "Forbidden",
        status: response.status,
        code,
      }),
      { status: response.status, headers },
    );
  }
  if (mediaType.toLowerCase().includes("text/event-stream")) {
    headers.set("x-accel-buffering", "no");
  }
  const retryAfter = streamHeaderValue(response, "retry-after");
  if (retryAfter) {
    headers.set("retry-after", retryAfter);
  }
  for (const rlHeader of [
    "x-ratelimit-limit",
    "x-ratelimit-remaining",
    "x-ratelimit-reset",
  ]) {
    const val = streamHeaderValue(response, rlHeader);
    if (val) headers.set(rlHeader, val);
  }

  return new Response(response.body, {
    status: response.status,
    headers,
  });
}
