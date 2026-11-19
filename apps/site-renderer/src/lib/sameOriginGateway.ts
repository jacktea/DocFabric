// P3-T022 same-origin reader gateway (spec §4.2/§4.5). Every browser call the
// reader page makes stays on the Site origin: search, page views and feedback
// are proxied to Core under the fixed `_gateway` prefix, and the managed
// cross-site `follow`/`arrive` entrypoints are proxied to Core's Site-root
// navigation route with the original Host and path. The public HTML never
// carries a Site id or a Core base URL; only the mount-prefixed relative
// endpoints below are serialized into the page.
import {
  coreApiUrl,
  coreRequest,
  coreRootUrl,
  type CoreTransportResponse,
} from "./coreTransport.ts";
import { withMountPrefix } from "./routes.ts";

export type ReaderAccessMode = "public" | "restricted";

export const GATEWAY_SEARCH_PATH = "/_gateway/search";
export const GATEWAY_ANALYTICS_PATH = "/_gateway/analytics";
export const CROSS_SITE_NAVIGATION_PATH = "/_docfabric";

export interface ReaderGatewayContext {
  coreBaseUrl: string;
  siteId: string;
  accessMode: ReaderAccessMode;
  mountPrefix: string;
  organizationId?: string | null;
  request: Request;
  /** The public request URL, still carrying the mount prefix. */
  requestUrl: URL;
}

export function gatewaySearchEndpoint(mountPrefix: string): string {
  return withMountPrefix(mountPrefix, GATEWAY_SEARCH_PATH);
}

export function gatewayAnalyticsEndpoint(mountPrefix: string): string {
  return withMountPrefix(mountPrefix, GATEWAY_ANALYTICS_PATH);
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
    analyticsGatewaySuffix(innerPath) !== null
  );
}

export function isCrossSiteNavigationPath(innerPath: string): boolean {
  return (
    innerPath.startsWith(`${CROSS_SITE_NAVIGATION_PATH}/follow/`) ||
    innerPath.startsWith(`${CROSS_SITE_NAVIGATION_PATH}/arrive/`)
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
    return genericGatewayUnavailable();
  }
  return new Response(responseBody(response), {
    status: response.status,
    headers: gatewayHeaders(
      context,
      headerValue(response, "content-type") ?? "application/problem+json",
    ),
  });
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
    const bytes = Buffer.from(await context.request.arrayBuffer());
    body = bytes;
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
    return genericGatewayUnavailable();
  }
  return new Response(response.status === 204 ? null : responseBody(response), {
    status: response.status,
    headers: gatewayHeaders(context, headerValue(response, "content-type")),
  });
}

const NAVIGATION_HEADERS = [
  "location",
  "cache-control",
  "referrer-policy",
  "content-type",
  "x-content-type-options",
  "vary",
  "retry-after",
] as const;

/**
 * Transparent proxy for `{mountPrefix}/_docfabric/follow|arrive/{token}`.
 * Core's `ServeCrossSiteNavigation` is mounted at the Core server root and
 * selects the entrypoint from the original Host plus the unmodified path, so
 * the proxy forwards both exactly. Core's 303 Location, no-store,
 * no-referrer and the single-use ticket semantics stay untouched.
 */
export async function proxyCrossSiteNavigation(
  context: ReaderGatewayContext,
): Promise<Response> {
  const host =
    context.request.headers.get("host") || context.requestUrl.host || "";
  const headers: Record<string, string> = {
    host,
    accept: "text/html, application/json",
  };
  const cookie = context.request.headers.get("cookie");
  if (cookie) headers.cookie = cookie;
  const authorization = context.request.headers.get("authorization");
  if (authorization) headers.authorization = authorization;

  let response: CoreTransportResponse;
  try {
    response = await coreRequest({
      url: `${coreRootUrl(context.coreBaseUrl)}${context.requestUrl.pathname}${context.requestUrl.search}`,
      method: context.request.method,
      headers,
    });
  } catch {
    return genericGatewayUnavailable();
  }
  const outgoing = new Headers();
  for (const name of NAVIGATION_HEADERS) {
    const value = headerValue(response, name);
    if (value) outgoing.set(name, value);
  }
  if (!outgoing.has("cache-control")) outgoing.set("cache-control", "no-store");
  if (!outgoing.has("referrer-policy")) {
    outgoing.set("referrer-policy", "no-referrer");
  }
  if (!outgoing.has("x-content-type-options")) {
    outgoing.set("x-content-type-options", "nosniff");
  }
  return new Response(response.status === 204 ? null : responseBody(response), {
    status: response.status,
    headers: outgoing,
  });
}
