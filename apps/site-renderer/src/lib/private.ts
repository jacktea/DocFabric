import crypto from "node:crypto";
import type {
  PublicationManifest,
  ThemeTokens,
  PublicationApi,
  PublicationFaq,
} from "../types";
import type { ReaderSource } from "./loader";

// P7-T004 Private Site SSR (ADR-041). The runtime never queries Core drafts:
// it re-reads the exact restricted activation head with the reader's own
// credential on every request and renders from that frozen envelope only.
// Denial pages are static generic bodies with no title, route, count, group or
// content from the Publication.

export interface PublicationEnvelope {
  siteId: string;
  publicationId: string;
  buildId: string;
  manifest: PublicationManifest;
  effectiveTheme: ThemeTokens;
}

export interface PrivateReaderConfig {
  siteId: string;
  coreBaseUrl: string;
  organizationId: string | null;
  publicUrl: string | null;
}

export function isPrivateMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DOCFABRIC_SITE_MODE === "private";
}

export function privateReaderConfig(
  env: NodeJS.ProcessEnv = process.env,
): PrivateReaderConfig | null {
  if (!isPrivateMode(env)) return null;
  const siteId = env.DOCFABRIC_SITE_ID ?? "";
  const coreBaseUrl = env.DOCFABRIC_CORE_URL ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(siteId) || !coreBaseUrl) {
    throw new Error(
      "DOCFABRIC_SITE_ID and DOCFABRIC_CORE_URL are required for private SSR mode",
    );
  }
  return {
    siteId,
    coreBaseUrl: coreBaseUrl.replace(/\/$/, ""),
    organizationId: env.DOCFABRIC_ORGANIZATION_ID || null,
    publicUrl: env.DOCFABRIC_PUBLIC_URL || null,
  };
}

/** Forward only reader credentials; the SSR server never mints or extends one. */
export function readerCredentialHeaders(
  request: Request,
): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  const cookie = request.headers.get("cookie");
  if (cookie) headers.cookie = cookie;
  const authorization = request.headers.get("authorization");
  if (authorization) headers.authorization = authorization;
  return headers;
}

export class PrivateAccessError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`private reader access failed with ${status}`);
    this.status = status;
  }
}

export function checkPrivateEnvelope(
  config: PrivateReaderConfig,
  envelope: PublicationEnvelope,
): "public" | "restricted" {
  const m = envelope?.manifest;
  if (!m) throw new Error("Private publication rejected: missing manifest");
  if (m.schema !== "publication" || m.version !== 1) {
    throw new Error("Private publication rejected: schema/version");
  }
  if (m.publicationId !== envelope.publicationId) {
    throw new Error("Private publication rejected: publicationId mismatch");
  }
  if (m.site?.siteId !== config.siteId || envelope.siteId !== config.siteId) {
    throw new Error("Private publication rejected: site mismatch");
  }
  const mode = m.site?.access?.mode;
  if (mode !== "public" && mode !== "restricted") {
    throw new Error("Private publication rejected: unknown access mode");
  }
  if (
    !Array.isArray(m.documents) ||
    !Array.isArray(m.assets) ||
    !Array.isArray(m.faqs) ||
    !Array.isArray(m.apis)
  ) {
    throw new Error("Private publication rejected: malformed arrays");
  }
  return mode;
}

function normalizeStatus(status: number): number {
  if (status === 401 || status === 403 || status === 404 || status === 503) {
    return status;
  }
  return 503;
}

export async function fetchPrivatePublication(
  config: PrivateReaderConfig,
  headers: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<PublicationEnvelope> {
  const response = await fetchImpl(
    `${config.coreBaseUrl}/public/sites/${config.siteId}/publication`,
    { headers, cache: "no-store" },
  );
  if (!response.ok)
    throw new PrivateAccessError(normalizeStatus(response.status));
  return (await response.json()) as PublicationEnvelope;
}

/** Fetch and digest-verify one pinned FAQ/API payload for the same request. */
export async function fetchPrivatePayload(
  config: PrivateReaderConfig,
  headers: Record<string, string>,
  pinned: { path: string; sha256: string },
  fetchImpl: typeof fetch = fetch,
): Promise<Buffer> {
  const response = await fetchImpl(
    `${config.coreBaseUrl}/public/sites/${config.siteId}/publication/resources?path=${encodeURIComponent(pinned.path)}`,
    { headers, cache: "no-store" },
  );
  if (!response.ok)
    throw new PrivateAccessError(normalizeStatus(response.status));
  const content = (await response.json()) as {
    sha256: string;
    content: string;
  };
  const bytes = Buffer.from(content.content, "base64");
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual !== pinned.sha256 || actual !== content.sha256) {
    throw new PrivateAccessError(503);
  }
  return bytes;
}

export async function fetchPrivatePayloads(
  config: PrivateReaderConfig,
  headers: Record<string, string>,
  manifest: PublicationManifest,
  fetchImpl: typeof fetch = fetch,
): Promise<Map<string, Buffer>> {
  const payloads = new Map<string, Buffer>();
  const pinned = [
    ...(manifest.faqs as PublicationFaq[]).map((faq) => faq.payload),
    ...(manifest.apis as PublicationApi[]).map((api) => api.payload),
  ];
  for (const pin of pinned) {
    const bytes = await fetchPrivatePayload(config, headers, pin, fetchImpl);
    payloads.set(pin.path, bytes);
  }
  return payloads;
}

export function privateReaderSource(
  envelope: PublicationEnvelope,
  payloads: Map<string, Buffer>,
): ReaderSource {
  return {
    mode: "private",
    manifest: envelope.manifest,
    effectiveTheme: envelope.effectiveTheme,
    publicationId: envelope.publicationId,
    buildId: envelope.buildId,
    assetPrefix: "/publication/",
    payloads,
  };
}

/** Identity-dependent SSR responses are never cacheable and always vary on
 * the reader credential (belt-and-braces with the Core's no-store). */
export function privateResponseHeaders(): Record<string, string> {
  return {
    "cache-control": "no-store, private",
    vary: "Cookie, Authorization",
    "x-content-type-options": "nosniff",
  };
}

export function loginUrl(
  config: PrivateReaderConfig,
  requestUrl: string,
): string | null {
  if (!config.organizationId) return null;
  const returnTo = config.publicUrl
    ? new URL(requestUrl, config.publicUrl).toString()
    : requestUrl;
  return `${config.coreBaseUrl}/auth/oidc/${config.organizationId}/authorize?returnTo=${encodeURIComponent(returnTo)}`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Generic denial body: status/title plus an optional SSO entry, and nothing
 * derived from the Site, its routes, its counts or any restricted group. */
export function denialHtml(
  status: number,
  config: PrivateReaderConfig | null,
  requestUrl: string,
): string {
  const copy: Record<number, { title: string; message: string }> = {
    401: {
      title: "需要登录",
      message: "此站点仅对组织成员开放。请使用组织账号登录后访问。",
    },
    403: {
      title: "无法访问此站点",
      message: "你的账号没有访问此站点的权限。如需访问，请联系组织管理员。",
    },
    404: {
      title: "页面不存在",
      message: "请求的页面不存在或已被移除。",
    },
    503: {
      title: "站点暂时不可用",
      message: "站点内容暂时无法加载，请稍后重试或联系组织管理员。",
    },
  };
  const item = copy[status] ?? copy[503];
  const login = status === 401 && config ? loginUrl(config, requestUrl) : null;
  const action = login
    ? `<p class="private-action"><a href="${escapeHtml(login)}">使用组织账号登录</a></p>`
    : "";
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${item.title}</title>
<style>
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f7f9;color:#1f2937}
main{max-width:32rem;padding:2.5rem 2rem;text-align:center}
h1{font-size:1.5rem;margin:0 0 .75rem}
p{line-height:1.7;margin:.5rem 0}
a{color:#2563eb;text-decoration:none}
a:hover{text-decoration:underline}
@media (prefers-color-scheme:dark){body{background:#111827;color:#e5e7eb}a{color:#93c5fd}}
</style>
</head>
<body>
<main>
<h1>${item.title}</h1>
<p>${item.message}</p>
${action}
</main>
</body>
</html>`;
}

/** P7-T005: the private SSR search page is same-origin, so its browser fetch
 * targets this path and this middleware proxies it to Core with the reader's
 * own Cookie/Authorization. */
export function isPrivateSearchPath(pathname: string, siteId: string): boolean {
  return pathname === `/api/v1/public/sites/${siteId}/search`;
}

export interface PrivateSearchResult {
  status: number;
  mediaType: string;
  bytes: Buffer;
}

/** Forward one reader search to Core. Credentials are only forwarded, never
 * minted; the Core answer is never cached and its denial body is already a
 * content-free problem. */
export async function fetchPrivateSearch(
  config: PrivateReaderConfig,
  headers: Record<string, string>,
  search: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PrivateSearchResult> {
  const response = await fetchImpl(
    `${config.coreBaseUrl}/public/sites/${config.siteId}/search${search}`,
    { headers, cache: "no-store" },
  );
  return {
    status: response.status,
    mediaType:
      response.headers.get("content-type") || "application/problem+json",
    bytes: Buffer.from(await response.arrayBuffer()),
  };
}

/** Map a decoded /publication/<path> URL segment to the Core resource path. */
export function publicationResourcePath(pathname: string): string | null {
  const prefix = "/publication/";
  if (!pathname.startsWith(prefix)) return null;
  let path: string;
  try {
    path = decodeURIComponent(pathname.slice(prefix.length));
  } catch {
    return null;
  }
  if (
    path.length > 512 ||
    !/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\.[A-Za-z0-9]+$/.test(path)
  ) {
    return null;
  }
  return path;
}

export async function fetchPrivateResource(
  config: PrivateReaderConfig,
  headers: Record<string, string>,
  path: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; mediaType: string; bytes: Buffer }> {
  const response = await fetchImpl(
    `${config.coreBaseUrl}/public/sites/${config.siteId}/publication/resources?path=${encodeURIComponent(path)}`,
    { headers, cache: "no-store" },
  );
  if (!response.ok) {
    return {
      status: normalizeStatus(response.status),
      mediaType: "",
      bytes: Buffer.alloc(0),
    };
  }
  const content = (await response.json()) as {
    sha256: string;
    mediaType: string;
    content: string;
  };
  const bytes = Buffer.from(content.content, "base64");
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual !== content.sha256) {
    return { status: 503, mediaType: "", bytes: Buffer.alloc(0) };
  }
  return { status: 200, mediaType: content.mediaType, bytes };
}
