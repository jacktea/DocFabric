import crypto from "node:crypto";
import type {
  PublicationManifest,
  RuntimeSiteDistribution,
  ThemeTokens,
  PublicationApi,
  PublicationFaq,
} from "../types";
import { AUTH_OIDC_AUTHORIZE_PATH, safeReaderReturnTo } from "./authGateway.ts";
import { publicationManifestProblem, type ReaderSource } from "./loader.ts";
import { manifestIndexFor } from "./manifestIndex.ts";
import { getRendererMetrics } from "./metrics.ts";
import { readRequestBodyWithinLimit } from "./requestBody.ts";
import { mountAssetPrefix, withMountPrefix } from "./routes.ts";
import type { Bindings } from "../types";

/** Every Core call made on the restricted reader path is time-bounded so one
 * hung upstream can never pin a reader request open. */
export const PRIVATE_REQUEST_TIMEOUT_MS = 10_000;
/** Bounded concurrent pinned-payload reads (never a full-site serial storm). */
export const PRIVATE_PAYLOAD_CONCURRENCY = 6;

/** Reader resource proxy prefix inside a Site (legacy + restricted runtime). */
export const PRIVATE_RESOURCE_PREFIX = "/publication";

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

/**
 * P3-T021 multi-site restricted context: the Site, Organization and canonical
 * base URL come from the Core runtime resolution instead of process env.
 */
export function privateReaderConfigForEntrypoint(
  coreBaseUrl: string,
  siteId: string,
  organizationId: string | null,
  canonicalBaseUrl: string | null,
): PrivateReaderConfig {
  return {
    siteId,
    coreBaseUrl: coreBaseUrl.replace(/\/$/, ""),
    organizationId: organizationId || null,
    publicUrl: canonicalBaseUrl || null,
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
  const problem = publicationManifestProblem(m);
  if (problem) {
    throw new Error(`Private publication rejected: ${problem}`);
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
  let response: Response;
  try {
    response = await fetchImpl(
      `${config.coreBaseUrl}/public/sites/${config.siteId}/publication`,
      {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(PRIVATE_REQUEST_TIMEOUT_MS),
      },
    );
  } catch (error) {
    getRendererMetrics().recordCoreProxyError("publication");
    throw error;
  }
  if (!response.ok) {
    if (response.status >= 500) {
      getRendererMetrics().recordCoreProxyError("publication");
    }
    throw new PrivateAccessError(normalizeStatus(response.status));
  }
  return (await response.json()) as PublicationEnvelope;
}

function isLegacyPrivateJsonResponse(response: Response): boolean {
  if (response.headers.has("x-docfabric-sha256")) {
    return false;
  }
  const mediaType =
    response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ??
    "";
  return (
    mediaType === "" ||
    mediaType === "application/json" ||
    mediaType === "text/json" ||
    mediaType === "text/plain" ||
    mediaType.endsWith("+json")
  );
}

function mergePrivateResourceHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === "accept") {
      return headers;
    }
  }
  return { ...headers, accept: "application/octet-stream, application/json" };
}

/** Fetch and digest-verify one pinned FAQ/API payload for the same request. */
export async function fetchPrivatePayload(
  config: PrivateReaderConfig,
  headers: Record<string, string>,
  pinned: { path: string; sha256: string },
  fetchImpl: typeof fetch = fetch,
): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetchImpl(
      `${config.coreBaseUrl}/public/sites/${config.siteId}/publication/resources?path=${encodeURIComponent(pinned.path)}`,
      {
        headers: mergePrivateResourceHeaders(headers),
        cache: "no-store",
        signal: AbortSignal.timeout(PRIVATE_REQUEST_TIMEOUT_MS),
      },
    );
  } catch (error) {
    getRendererMetrics().recordCoreProxyError("payload");
    throw error;
  }
  if (!response.ok) {
    if (response.status >= 500) {
      getRendererMetrics().recordCoreProxyError("payload");
    }
    throw new PrivateAccessError(normalizeStatus(response.status));
  }
  if (isLegacyPrivateJsonResponse(response)) {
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
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  const declaredSha = response.headers
    .get("x-docfabric-sha256")
    ?.trim()
    .toLowerCase();
  if (actual !== pinned.sha256 || (declaredSha && actual !== declaredSha)) {
    throw new PrivateAccessError(503);
  }
  return bytes;
}

export interface PinnedPayloadRef {
  path: string;
  sha256: string;
}

export interface PrivatePayloadPlan {
  faqPins: PinnedPayloadRef[];
  apiPins: PinnedPayloadRef[];
  /** FAQ payloads may reference APIs themselves; those pins are collected
   * after the FAQ bytes arrive (two-phase, still only referenced payloads). */
  resolveFaqApiRefs: boolean;
}

/** All FAQ/API payload pins of one head (MCP and AI distribution need the
 * full frozen text surface). */
export function allPrivatePayloadPins(
  manifest: PublicationManifest,
): PinnedPayloadRef[] {
  return [
    ...(manifest.faqs as PublicationFaq[]).map((faq) => ({
      path: faq.payload.path,
      sha256: faq.payload.sha256,
    })),
    ...(manifest.apis as PublicationApi[]).map((api) => ({
      path: api.payload.path,
      sha256: api.payload.sha256,
    })),
  ];
}

function collectApiPins(
  manifest: PublicationManifest,
  bindings: Bindings,
  seen: Set<string>,
  out: PinnedPayloadRef[],
  depth = 0,
): void {
  const index = manifestIndexFor(manifest);
  for (const binding of bindings.apis) {
    const entry = index.apiByIdentityKey(
      binding.apiDefinitionId,
      binding.definitionRevision,
      binding.targetLocale,
    );
    if (!entry || seen.has(entry.payload.path)) continue;
    seen.add(entry.payload.path);
    out.push({ path: entry.payload.path, sha256: entry.payload.sha256 });
  }
  if (depth >= 8) return;
  for (const binding of bindings.snippets) {
    const snippet = index.snippet(
      binding.snippetId,
      binding.revision,
      binding.locale,
    );
    if (snippet)
      collectApiPins(manifest, snippet.bindings, seen, out, depth + 1);
  }
}

/**
 * Payloads actually needed by the route that matched, instead of every FAQ and
 * API payload of the Site. A normal document page reads none unless its body
 * references an API; FAQ detail reads one FAQ; API detail reads one API; the
 * FAQ/API index and the full-text surfaces read the set they render.
 */
export function privatePayloadPlan(
  manifest: PublicationManifest,
  innerPath: string,
): PrivatePayloadPlan {
  const plan: PrivatePayloadPlan = {
    faqPins: [],
    apiPins: [],
    resolveFaqApiRefs: false,
  };
  const index = manifestIndexFor(manifest);
  const seeFaq = (pin: PinnedPayloadRef): void => {
    if (plan.faqPins.some((entry) => entry.path === pin.path)) return;
    plan.faqPins.push(pin);
  };
  const seeApi = (pin: PinnedPayloadRef): void => {
    if (plan.apiPins.some((entry) => entry.path === pin.path)) return;
    plan.apiPins.push(pin);
  };
  const normalized = innerPath.replace(/^\/+|\/+$/g, "");
  const lower = `/${normalized}`.toLowerCase();
  if (lower === "/llms.txt") {
    // /llms.txt reads summaries and links strictly from the manifest.
    return plan;
  }
  if (lower === "/llms-full.txt") {
    const faqPaths = new Set(manifest.faqs.map((faq) => faq.payload.path));
    for (const pin of allPrivatePayloadPins(manifest)) {
      if (faqPaths.has(pin.path)) seeFaq(pin);
      else seeApi(pin);
    }
    plan.resolveFaqApiRefs = plan.faqPins.length > 0;
    return plan;
  }
  if (lower.endsWith(".md") && lower.length > 4) {
    const targetRoute = normalized.slice(0, -3).replace(/^\/+|\/+$/g, "");
    if (!targetRoute || targetRoute.toLowerCase() === "index") {
      // /index.md summarizes manifest links only.
      return plan;
    }
    return privatePayloadPlan(manifest, targetRoute);
  }
  if (lower === "/search") {
    for (const faq of manifest.faqs) {
      seeFaq({ path: faq.payload.path, sha256: faq.payload.sha256 });
    }
    return plan;
  }
  if (normalized === "") {
    // Home templates read at most the first four FAQ answers and one API
    // preview; never every payload of the Site.
    const defaultLocale = manifest.locales.default;
    for (const faq of (index.faqsByLocale.get(defaultLocale) ?? []).slice(
      0,
      4,
    )) {
      seeFaq({ path: faq.payload.path, sha256: faq.payload.sha256 });
    }
    const primaryApi =
      (index.apisByLocale.get(defaultLocale) ?? [])[0] ?? manifest.apis[0];
    if (primaryApi) {
      seeApi({
        path: primaryApi.payload.path,
        sha256: primaryApi.payload.sha256,
      });
    }
    plan.resolveFaqApiRefs = plan.faqPins.length > 0;
    return plan;
  }

  const props = index.routeProps(normalized);
  if (!props) {
    const apiMatch = index.apiForSubpageSlug(normalized);
    if (apiMatch) {
      seeApi({
        path: apiMatch.api.payload.path,
        sha256: apiMatch.api.payload.sha256,
      });
    }
    return plan;
  }
  if (props.file) {
    if (
      props.file.previewKind === "text" &&
      props.file.byteSize <= 2 * 1024 * 1024
    ) {
      seeApi({
        path: props.file.resource.path,
        sha256: props.file.resource.sha256,
      });
    }
    return plan;
  }
  if (props.document) {
    collectApiPins(
      manifest,
      props.document.bindings,
      new Set<string>(),
      plan.apiPins,
    );
  }
  if (props.faq) {
    seeFaq({ path: props.faq.payload.path, sha256: props.faq.payload.sha256 });
    plan.resolveFaqApiRefs = true;
  }
  if (props.api) {
    seeApi({ path: props.api.payload.path, sha256: props.api.payload.sha256 });
  }
  if (props.faqIndex) {
    for (const faq of props.faqIndex.entries) {
      seeFaq({ path: faq.payload.path, sha256: faq.payload.sha256 });
    }
    plan.resolveFaqApiRefs = plan.faqPins.length > 0;
  }
  if (props.apiIndex) {
    for (const api of props.apiIndex.entries) {
      seeApi({ path: api.payload.path, sha256: api.payload.sha256 });
    }
  }
  return plan;
}

/** Bounded-concurrency pinned-payload fetch: no serial O(N) Core round trips. */
export async function fetchPrivatePayloads(
  config: PrivateReaderConfig,
  headers: Record<string, string>,
  pinned: readonly PinnedPayloadRef[],
  fetchImpl: typeof fetch = fetch,
): Promise<Map<string, Buffer>> {
  const payloads = new Map<string, Buffer>();
  const queue = [...pinned];
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const position = cursor;
      cursor += 1;
      const pin = queue[position];
      if (!pin) return;
      const bytes = await fetchPrivatePayload(config, headers, pin, fetchImpl);
      payloads.set(pin.path, bytes);
    }
  };
  const workers = Math.min(PRIVATE_PAYLOAD_CONCURRENCY, queue.length);
  await Promise.all(
    Array.from({ length: Math.max(1, workers) }, () => worker()),
  );
  return payloads;
}

function apiPinsFromFaqPayloads(
  manifest: PublicationManifest,
  payloads: Map<string, Buffer>,
): PinnedPayloadRef[] {
  const out: PinnedPayloadRef[] = [];
  const seen = new Set<string>();
  for (const bytes of payloads.values()) {
    let bindings: Bindings | undefined;
    try {
      const payload = JSON.parse(bytes.toString("utf8")) as {
        bindings?: Bindings;
      };
      bindings = payload.bindings;
    } catch {
      continue;
    }
    if (bindings) collectApiPins(manifest, bindings, seen, out);
  }
  return out;
}

/** Resolve the route-scoped payload map for one restricted request. */
export async function fetchPrivateRoutePayloads(
  config: PrivateReaderConfig,
  headers: Record<string, string>,
  manifest: PublicationManifest,
  innerPath: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Map<string, Buffer>> {
  const plan = privatePayloadPlan(manifest, innerPath);
  const payloads = await fetchPrivatePayloads(
    config,
    headers,
    [...plan.faqPins, ...plan.apiPins],
    fetchImpl,
  );
  if (!plan.resolveFaqApiRefs || plan.faqPins.length === 0) {
    return payloads;
  }
  const referencedApis = apiPinsFromFaqPayloads(manifest, payloads);
  if (referencedApis.length > 0) {
    const extra = await fetchPrivatePayloads(
      config,
      headers,
      referencedApis,
      fetchImpl,
    );
    for (const [path, bytes] of extra) payloads.set(path, bytes);
  }
  return payloads;
}

export function privateReaderSource(
  envelope: PublicationEnvelope,
  payloads: Map<string, Buffer>,
  mountPrefix: string = process.env.DOCFABRIC_MANAGED_PREFIX ?? "",
  readerQaEnabled: boolean = false,
  options?: {
    canonicalBaseUrl?: string | null;
    distribution?: RuntimeSiteDistribution;
  },
): ReaderSource {
  return {
    mode: "private",
    manifest: envelope.manifest,
    effectiveTheme: envelope.effectiveTheme,
    publicationId: envelope.publicationId,
    buildId: envelope.buildId,
    assetPrefix: mountAssetPrefix(mountPrefix, `${PRIVATE_RESOURCE_PREFIX}/`),
    payloads,
    mountPrefix,
    managed: true,
    readerQaEnabled,
    ...(options?.canonicalBaseUrl !== undefined
      ? { canonicalBaseUrl: options.canonicalBaseUrl }
      : {}),
    ...(options?.distribution !== undefined
      ? { distribution: options.distribution }
      : {}),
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

function relativeReturnToPath(requestUrl: string, mountPrefix: string): string {
  let candidate = requestUrl;
  if (/^https?:\/\//i.test(requestUrl)) {
    try {
      const parsed = new URL(requestUrl);
      candidate = `${parsed.pathname}${parsed.search}`;
    } catch {
      candidate = "/";
    }
  }
  return (
    safeReaderReturnTo(candidate, mountPrefix) ??
    withMountPrefix(mountPrefix, "/")
  );
}

export function loginUrl(
  config: PrivateReaderConfig,
  requestUrl: string,
  mountPrefix = "",
): string | null {
  if (!config.organizationId) return null;
  const returnTo = relativeReturnToPath(requestUrl, mountPrefix);
  return withMountPrefix(
    mountPrefix,
    `${AUTH_OIDC_AUTHORIZE_PATH}?returnTo=${encodeURIComponent(returnTo)}`,
  );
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
  mountPrefix = "",
): string {
  const copy: Record<number, { title: string; message: string; hint: string }> =
    {
      401: {
        title: "需要登录",
        message: "此站点仅对组织成员开放。请使用组织账号登录后访问。",
        hint: "登录状态会在组织身份提供方完成验证后返回此页。",
      },
      403: {
        title: "无法访问此站点",
        message: "你的账号没有访问此站点的权限。如需访问，请联系组织管理员。",
        hint: "站点访问由组织身份与站点授权共同决定。",
      },
      404: {
        title: "页面不存在",
        message: "请求的页面不存在或已被移除。",
        hint: "请从已知的站点入口重新进入。",
      },
      503: {
        title: "站点暂时不可用",
        message: "站点内容暂时无法加载，请稍后重试或联系组织管理员。",
        hint: "我们不会为此状态返回缓存内容或替代页面。",
      },
    };
  const item = copy[status] ?? copy[503];
  const login =
    status === 401 && config ? loginUrl(config, requestUrl, mountPrefix) : null;
  const action = login
    ? `<p class="private-action"><a href="${escapeHtml(login)}">使用组织账号登录</a></p>`
    : "";
  const hint =
    status === 401 && !login
      ? "组织尚未配置单点登录入口，请联系组织管理员获取访问方式。"
      : item.hint;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light">
<title>${item.title}</title>
<style>
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.5rem;font-family:Inter,system-ui,-apple-system,"Segoe UI","Noto Sans SC","PingFang SC",sans-serif;background:#f4f6f4;color:#1a2821;line-height:1.65;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:26rem;padding:2.25rem 2rem 2rem;text-align:center;background:#fff;border:1px solid #dbe2dd;border-radius:16px;box-shadow:0 1px 2px rgb(26 40 33/.05),0 18px 40px -32px rgb(26 40 33/.35)}
.private-mark{width:44px;height:44px;margin:0 auto 1rem;border-radius:12px;background:#e1efe7;color:#1a5e48;display:grid;place-items:center}
.private-mark svg{width:22px;height:22px}
.private-eyebrow{font-size:.75rem;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#516459;margin:0 0 .35rem}
h1{font-size:1.375rem;line-height:1.3;letter-spacing:-.01em;margin:0 0 .6rem;color:#1a2821}
p{line-height:1.65;margin:.4rem 0;color:#394b41;font-size:.875rem}
.private-hint{font-size:.75rem;color:#516459;margin-top:.85rem}
.private-action{margin-top:1.25rem}
.private-action a{display:inline-flex;align-items:center;justify-content:center;min-height:2.4rem;padding:0 1.1rem;border-radius:9px;background:#1a5e48;border:1px solid #1a5e48;color:#fff;font-size:.8125rem;font-weight:600;text-decoration:none}
.private-action a:hover{background:#124836}
.private-action a:focus-visible{outline:2px solid #1a5e48;outline-offset:2px}
.private-footer{margin-top:1.4rem;padding-top:.9rem;border-top:1px solid #dbe2dd;font-size:.75rem;color:#516459}
</style>
</head>
<body>
<main>
<div class="private-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M7.5 10V7.5a4.5 4.5 0 0 1 9 0V10" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><rect x="5" y="10" width="14" height="9.5" rx="2.2" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="14.6" r="1.1" fill="currentColor"/></svg></div>
<p class="private-eyebrow">内部知识站</p>
<h1>${item.title}</h1>
<p>${item.message}</p>
${action}
<p class="private-hint">${hint}</p>
<p class="private-footer">访问受组织身份与站点授权约束；本页不展示站点内容。</p>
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
  let response: Response;
  try {
    response = await fetchImpl(
      `${config.coreBaseUrl}/public/sites/${config.siteId}/search${search}`,
      {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(PRIVATE_REQUEST_TIMEOUT_MS),
      },
    );
  } catch (error) {
    getRendererMetrics().recordCoreProxyError("search");
    throw error;
  }
  if (response.status >= 500) {
    getRendererMetrics().recordCoreProxyError("search");
  }
  return {
    status: response.status,
    mediaType:
      response.headers.get("content-type") || "application/problem+json",
    bytes: Buffer.from(await response.arrayBuffer()),
  };
}

/** P8-T004: the reader analytics page-view POST and feedback GET/POST are
 * same-origin in private mode, so the middleware proxies them with the
 * reader's own credential exactly like the search gateway. */
export function isPrivateAnalyticsPath(
  pathname: string,
  siteId: string,
): boolean {
  return (
    pathname === `/api/v1/public/sites/${siteId}/analytics/page-views` ||
    pathname === `/api/v1/public/sites/${siteId}/analytics/feedback`
  );
}

export interface PrivateAnalyticsResult {
  status: number;
  mediaType: string;
  bytes: Buffer;
}

/** Forward one reader analytics request to Core, preserving the method, body
 * and query. Credentials are only forwarded, never minted; the answer is never
 * cached. A 204 carries an empty body. */
export async function fetchPrivateAnalytics(
  config: PrivateReaderConfig,
  headers: Record<string, string>,
  request: Request,
  fetchImpl: typeof fetch = fetch,
): Promise<PrivateAnalyticsResult> {
  const url = new URL(request.url);
  const prefix = `/api/v1/public/sites/${config.siteId}`;
  if (!url.pathname.startsWith(prefix)) {
    throw new Error("analytics path is outside the configured reader Site");
  }
  const suffix = url.pathname.slice(prefix.length);
  let body: string | undefined;
  if (request.method !== "GET" && request.method !== "HEAD") {
    const bounded = await readRequestBodyWithinLimit(request, 16 * 1024);
    if (bounded.tooLarge) {
      return {
        status: 413,
        mediaType: "application/problem+json",
        bytes: Buffer.from(
          JSON.stringify({
            code: "PAYLOAD_TOO_LARGE",
            message: "request body exceeds limit",
          }),
        ),
      };
    }
    body = bounded.bytes.toString("utf8");
  }
  const forwardHeaders: Record<string, string> = { ...headers };
  const contentType = request.headers.get("content-type");
  if (body !== undefined && contentType)
    forwardHeaders["content-type"] = contentType;
  let response: Response;
  try {
    response = await fetchImpl(
      `${config.coreBaseUrl}/public/sites/${config.siteId}${suffix}${url.search}`,
      {
        method: request.method,
        headers: forwardHeaders,
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(PRIVATE_REQUEST_TIMEOUT_MS),
      },
    );
  } catch (error) {
    getRendererMetrics().recordCoreProxyError("analytics");
    throw error;
  }
  if (response.status >= 500) {
    getRendererMetrics().recordCoreProxyError("analytics");
  }
  return {
    status: response.status,
    mediaType: response.headers.get("content-type") || "",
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

export interface PrivateResourceResult {
  status: number;
  mediaType: string;
  bytes?: Buffer;
  stream?: ReadableStream<Uint8Array> | null;
  headers?: Record<string, string>;
}

export interface FetchPrivateResourceOptions {
  range?: string | null;
  download?: boolean;
  method?: string;
}

export async function fetchPrivateResource(
  config: PrivateReaderConfig,
  headers: Record<string, string>,
  path: string,
  fetchImpl: typeof fetch = fetch,
  options: FetchPrivateResourceOptions = {},
): Promise<PrivateResourceResult> {
  const url = new URL(
    `${config.coreBaseUrl}/public/sites/${config.siteId}/publication/resources`,
  );
  url.searchParams.set("path", path);
  if (options.download) {
    url.searchParams.set("download", "1");
  }
  const reqHeaders = mergePrivateResourceHeaders(headers);
  if (options.range && options.range.trim()) {
    reqHeaders.range = options.range.trim();
  }
  const reqMethod = options.method === "HEAD" ? "HEAD" : "GET";
  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: reqMethod,
      headers: reqHeaders,
      cache: "no-store",
      signal: AbortSignal.timeout(PRIVATE_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    getRendererMetrics().recordCoreProxyError("resource");
    throw error;
  }
  const forwardedHeaders: Record<string, string> = {};
  for (const h of [
    "content-range",
    "accept-ranges",
    "content-disposition",
    "content-security-policy",
    "x-content-type-options",
    "content-length",
    "etag",
    "x-docfabric-sha256",
  ]) {
    const val = response.headers.get(h);
    if (val) forwardedHeaders[h] = val;
  }
  const hasForwardedHeaders = Object.keys(forwardedHeaders).length > 0;
  if (response.status === 416) {
    return {
      status: 416,
      mediaType:
        response.headers.get("content-type") || "application/problem+json",
      bytes: Buffer.from(await response.arrayBuffer()),
      ...(hasForwardedHeaders ? { headers: forwardedHeaders } : {}),
    };
  }
  if (!response.ok && response.status !== 206) {
    if (response.status >= 500) {
      getRendererMetrics().recordCoreProxyError("resource");
    }
    return {
      status: normalizeStatus(response.status),
      mediaType: "",
      bytes: Buffer.alloc(0),
    };
  }
  if (response.status === 200 && isLegacyPrivateJsonResponse(response)) {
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
    return {
      status: 200,
      mediaType: content.mediaType,
      bytes,
      ...(hasForwardedHeaders ? { headers: forwardedHeaders } : {}),
    };
  }
  const mediaType =
    response.headers.get("content-type") || "application/octet-stream";
  if (
    response.status === 206 ||
    options.range ||
    options.download ||
    reqMethod === "HEAD"
  ) {
    return {
      status: response.status,
      mediaType,
      stream: reqMethod === "HEAD" ? null : response.body,
      ...(hasForwardedHeaders ? { headers: forwardedHeaders } : {}),
    };
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  const declaredSha = response.headers
    .get("x-docfabric-sha256")
    ?.trim()
    .toLowerCase();
  if (declaredSha && actual !== declaredSha) {
    return { status: 503, mediaType: "", bytes: Buffer.alloc(0) };
  }
  return {
    status: response.status,
    mediaType,
    bytes,
    ...(hasForwardedHeaders ? { headers: forwardedHeaders } : {}),
  };
}
