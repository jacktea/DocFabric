/**
 * One same-origin HTTP entry point for the console (P7-T008/ADR-043).
 * The browser session cookie is the only credential; no bearer token, API
 * base URL or Organization ID is collected from the user. A 401 from a
 * non-auth endpoint invalidates the session and returns the console to the
 * login page.
 *
 * P8-T016 adds one shared request layer on top of `apiFetch`:
 * - `requestJson` / `requestPaginated` are the only places that parse
 *   Problem+JSON bodies, apply a default timeout and forward AbortSignal;
 * - every GET is de-duplicated in flight by `(principal, scope, url)` so two
 *   components asking for the same resource share one `fetch`;
 * - reads may opt into a short TTL cache. Mutations and
 *   `NAV_COUNTS_CHANGED_EVENT` clear the exact `(principal, scope)` entries,
 *   so a Project never serves another Project's cached counts.
 */
export const DEFAULT_API_BASE_URL = "/api/v1";

/** Header callback for service constructors that still accept one. */
export const NO_HEADERS = (): Record<string, string> => ({});

export const UNAUTHORIZED_EVENT = "docfabric:unauthorized";
export const PASSWORD_CHANGE_EVENT = "docfabric:password-change-required";

export const unauthorizedEvent = () => new CustomEvent(UNAUTHORIZED_EVENT);
export const passwordChangeEvent = () => new CustomEvent(PASSWORD_CHANGE_EVENT);

/** Default per-request timeout; callers may pass `timeoutMs: 0` to disable. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

/**
 * Short TTL used by shared reads (counts, project context, space name lists).
 * The cache is intentionally short: it removes StrictMode/duplicate mounts and
 * same-page fan-out without turning the console into an eventually consistent
 * reader.
 */
export const DEFAULT_SHARED_CACHE_TTL_MS = 5_000;

/**
 * Fetch with credentials included. Authentication endpoints are allowed to
 * answer 401/403 without invalidating the console (wrong password, no
 * session, invalid selection); other endpoints signal the auth provider.
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const response = await fetch(input, {
    ...init,
    credentials: "include",
  });
  const url = typeof input === "string" ? input : input.toString();
  const authEndpoint = url.includes("/auth/");
  if (
    typeof window === "undefined" ||
    init.signal?.aborted ||
    (input instanceof Request && input.signal.aborted)
  )
    return response;
  if (!authEndpoint && response.status === 401) {
    window.dispatchEvent(unauthorizedEvent());
  }
  if (!authEndpoint && response.status === 403) {
    // Peek at a clone so the caller still owns the body.
    void response
      .clone()
      .json()
      .then((body: { code?: string } | null) => {
        if (body?.code === "PASSWORD_CHANGE_REQUIRED") {
          window.dispatchEvent(passwordChangeEvent());
        }
      })
      .catch(() => {});
  }
  return response;
}

// --------------------------------------------------------------------------
// Problem+JSON
// --------------------------------------------------------------------------

export interface HttpProblem {
  code?: string;
  message?: string;
  errors?: { pointer?: string; code?: string; message?: string }[];
  [key: string]: unknown;
}

export interface HttpError extends Error {
  /** HTTP status; 0 for transport failures such as timeout/abort. */
  status: number;
  code?: string;
  url?: string;
  body?: unknown;
  problem?: HttpProblem;
}

export function parseProblem(body: unknown): HttpProblem {
  if (body && typeof body === "object") {
    const value = body as Record<string, unknown>;
    return {
      ...value,
      code: typeof value.code === "string" ? value.code : undefined,
      message: typeof value.message === "string" ? value.message : undefined,
      errors: Array.isArray(value.errors)
        ? (value.errors as HttpProblem["errors"])
        : undefined,
    };
  }
  return {};
}

/** Generic Problem+JSON error: honest read semantics, no resource path leak. */
export function httpError(
  status: number,
  body: unknown,
  url: string,
): HttpError {
  const problem = parseProblem(body);
  const message =
    status === 401
      ? "登录凭证缺失或已过期，请重新登录"
      : status === 403
        ? "当前账号无权访问该资源"
        : status === 404
          ? "目标不存在或不可见（同形 404，不区分无权与缺失）"
          : status === 409
            ? "目标状态已变化：请刷新后重试"
            : status === 412 || status === 428
              ? "资源已被并发修改或缺少前置条件，请重新加载后重试"
              : status === 422
                ? "请求参数校验失败"
                : `请求失败（HTTP ${status}）`;
  const error = new Error(message) as HttpError;
  error.status = status;
  error.code = problem.code;
  error.url = url;
  error.body = body;
  error.problem = problem;
  return error;
}

function abortError(signal?: AbortSignal): HttpError {
  const error = new Error(
    signal?.reason instanceof Error ? signal.reason.message : "请求已取消",
  ) as HttpError;
  error.name = "AbortError";
  error.status = 0;
  return error;
}

function timeoutError(url: string, timeoutMs: number): HttpError {
  const error = new Error(`请求超时（${timeoutMs}ms）：${url}`) as HttpError;
  error.name = "TimeoutError";
  error.status = 0;
  error.url = url;
  return error;
}

// --------------------------------------------------------------------------
// Principal / scope isolation
// --------------------------------------------------------------------------

let currentPrincipal: string | null = null;

/**
 * The authenticated principal every cache key is bound to. The AuthProvider
 * updates this on session change; tests call it directly.
 */
export function setHttpPrincipal(principalId: string | null): void {
  if (currentPrincipal !== principalId) {
    currentPrincipal = principalId;
    responseCache.clear();
    inflight.clear();
    globalEpoch += 1;
  }
}

export function getHttpPrincipal(): string | null {
  return currentPrincipal;
}

export interface HttpScope {
  organizationId?: string | null;
  projectId?: string | null;
}

const PROJECT_SCOPE = /\/projects\/([^/?#]+)/;
const ORGANIZATION_SCOPE = /\/organizations\/([^/?#]+)/;

/** Derives the Project/Organization scope encoded in a request URL. */
export function httpScopeOf(url: string): HttpScope {
  const path = url.split("?")[0] ?? url;
  const projectId = path.match(PROJECT_SCOPE)?.[1] ?? null;
  const organizationId = path.match(ORGANIZATION_SCOPE)?.[1] ?? null;
  return {
    organizationId: organizationId ? decodeURIComponent(organizationId) : null,
    projectId: projectId ? decodeURIComponent(projectId) : null,
  };
}

export function httpScopeKey(scope: HttpScope): string {
  if (scope.projectId) return `project:${scope.projectId}`;
  if (scope.organizationId) return `org:${scope.organizationId}`;
  return "global";
}

// --------------------------------------------------------------------------
// In-flight de-dupe + short TTL cache
// --------------------------------------------------------------------------

interface JsonPayload {
  data: unknown;
  headers: Headers;
  status: number;
}

interface CacheEntry {
  payload: JsonPayload;
  expiresAt: number;
  principal: string;
  scope: string;
  url: string;
}

/**
 * Invalidation generations a read started under. They only ever increase: a
 * read that was already in flight when a write committed must neither be
 * cached afterwards nor be joined by callers that asked after the write,
 * because its payload predates the write.
 */
interface ReadEpoch {
  /** Principal-wide / whole-layer invalidation counter. */
  global: number;
  /** Exact Project/Organization scope invalidation counter. */
  scope: number;
}

interface InFlightEntry {
  promise: Promise<JsonPayload>;
  controller: AbortController;
  consumers: number;
  settled: boolean;
  epoch: ReadEpoch;
}

const responseCache = new Map<string, CacheEntry>();
const inflight = new Map<string, InFlightEntry>();
let globalEpoch = 0;
const scopeEpochs = new Map<string, number>();

function readEpoch(scopeKey: string): ReadEpoch {
  return { global: globalEpoch, scope: scopeEpochs.get(scopeKey) ?? 0 };
}

function isCurrentEpoch(epoch: ReadEpoch, scopeKey: string): boolean {
  return (
    epoch.global === globalEpoch &&
    epoch.scope === (scopeEpochs.get(scopeKey) ?? 0)
  );
}

/** Clears the whole shared layer (tests and logout/principal changes). */
export function clearHttpCache(): void {
  responseCache.clear();
  inflight.clear();
  globalEpoch += 1;
}

/**
 * Invalidates cached/shared reads for one exact scope. Called by mutations
 * automatically and by `NAV_COUNTS_CHANGED_EVENT` handlers.
 */
function clearPrincipalCache(principal: string): void {
  globalEpoch += 1;
  for (const [key, entry] of responseCache) {
    if (entry.principal === principal) responseCache.delete(key);
  }
}

export function invalidateHttpCache(scope: HttpScope, urlPart?: string): void {
  const scopeKey = httpScopeKey(scope);
  scopeEpochs.set(scopeKey, (scopeEpochs.get(scopeKey) ?? 0) + 1);
  for (const [key, entry] of responseCache) {
    if (entry.scope !== scopeKey) continue;
    if (urlPart && !entry.url.includes(urlPart)) continue;
    responseCache.delete(key);
  }
}

function cacheKeyFor(
  principal: string,
  scope: HttpScope,
  url: string,
  method: string,
  explicit?: string,
): string {
  return `${principal}|${explicit ?? httpScopeKey(scope)}|${method}|${url}`;
}

function clonePayload(payload: JsonPayload): JsonPayload {
  return {
    ...payload,
    headers: new Headers(payload.headers),
  };
}

/**
 * Reads one JSON payload. GETs go through the shared in-flight map; when
 * `cacheTtlMs > 0` a successful read is also cached for that window.
 */
export interface RequestJsonOptions {
  method?: string;
  headers?: HeadersInit | Record<string, string>;
  body?: BodyInit | null;
  cache?: RequestCache;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Opt-in short TTL for this specific read; 0 disables the persistent cache. */
  cacheTtlMs?: number;
  /** Explicit cache bucket (defaults to the URL-derived Project/Org scope). */
  cacheKey?: string;
  /** Ignore a cached response and start/join a fresh in-flight read. */
  bypassCache?: boolean;
  /** Problem+JSON mapping owned by the calling service. */
  errorFactory?: (status: number, body: unknown, url: string) => Error;
}

export interface JsonResult<T> {
  data: T;
  headers: Headers;
  status: number;
}

function fetchJsonPayload(
  url: string,
  options: RequestJsonOptions,
  controller: AbortController,
): Promise<JsonPayload> {
  const method = (options.method ?? "GET").toUpperCase();
  const timeoutMs =
    options.timeoutMs === undefined
      ? DEFAULT_REQUEST_TIMEOUT_MS
      : options.timeoutMs;
  const timeoutSignal =
    timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
  const signals = [controller.signal];
  if (timeoutSignal) signals.push(timeoutSignal);
  const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);
  // Keep a plain object so callers/tests see the header names they supplied;
  // HTTP header names are case-insensitive but request logging is not.
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.body) headers["Content-Type"] = "application/json";
  if (options.headers instanceof Headers) {
    options.headers.forEach((value, key) => {
      headers[key] = value;
    });
  } else if (options.headers) {
    for (const [key, value] of Object.entries(options.headers))
      headers[key] = String(value);
  }
  const request = apiFetch(url, {
    method,
    headers,
    body: options.body ?? undefined,
    cache: options.cache,
    signal,
  });
  // Race the fetch with the combined signal so a stubbed/ignoring transport
  // still honors the timeout and caller abort.
  const aborted = new Promise<never>((_, reject) => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    signal.addEventListener("abort", () => reject(abortError(signal)), {
      once: true,
    });
  });
  return Promise.race([request, aborted])
    .then(async (response) => {
      const status = response.status;
      if (status === 204) {
        return { data: undefined, headers: response.headers, status };
      }
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (!response.ok) {
        throw (options.errorFactory ?? httpError)(status, body, url);
      }
      return { data: body as unknown, headers: response.headers, status };
    })
    .catch((error: unknown) => {
      if (timeoutSignal?.aborted) throw timeoutError(url, timeoutMs);
      if (controller.signal.aborted && (error as Error).name !== "AbortError")
        throw abortError(controller.signal);
      throw error;
    });
}

/**
 * Consumers of a shared in-flight read: a caller's abort only rejects that
 * caller; the underlying fetch is aborted once every consumer has gone away.
 */
function consume(
  entry: InFlightEntry,
  signal?: AbortSignal,
): Promise<JsonPayload> {
  entry.consumers += 1;
  return new Promise<JsonPayload>((resolve, reject) => {
    let finished = false;
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const onAbort = () => {
      if (finished) return;
      finished = true;
      entry.consumers -= 1;
      if (entry.consumers <= 0 && !entry.settled) entry.controller.abort();
      cleanup();
      reject(abortError(signal));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    entry.promise.then(
      (payload) => {
        if (finished) return;
        finished = true;
        entry.consumers -= 1;
        cleanup();
        resolve(payload);
      },
      (error) => {
        if (finished) return;
        finished = true;
        entry.consumers -= 1;
        cleanup();
        reject(error);
      },
    );
  });
}

export async function requestJson<T = unknown>(
  url: string,
  options: RequestJsonOptions = {},
): Promise<JsonResult<T>> {
  const method = (options.method ?? "GET").toUpperCase();
  const principal = currentPrincipal ?? "anonymous";
  const scope = httpScopeOf(url);
  const key = cacheKeyFor(principal, scope, url, method, options.cacheKey);
  const isGet = method === "GET";
  const authEndpoint = url.includes("/auth/");
  const cacheable = isGet && !authEndpoint && (options.cacheTtlMs ?? 0) > 0;
  const ttl = options.cacheTtlMs ?? 0;
  const scopeKey = httpScopeKey(scope);
  const epoch = readEpoch(scopeKey);

  if (cacheable && !options.bypassCache) {
    const cached = responseCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return clonePayload(cached.payload) as JsonResult<T>;
    }
    if (cached) responseCache.delete(key);
  }

  if (isGet && !authEndpoint) {
    const existing = inflight.get(key);
    // Never join a doomed read: an entry whose last consumer aborted is still
    // in the map until its rejected fetch settles, and an entry that started
    // before an invalidation carries pre-write data.
    if (
      existing &&
      !options.bypassCache &&
      !existing.controller.signal.aborted &&
      isCurrentEpoch(existing.epoch, scopeKey)
    ) {
      return (await consume(existing, options.signal)) as JsonResult<T>;
    }
  }

  if (options.signal?.aborted) {
    throw abortError(options.signal);
  }

  const controller = new AbortController();
  const entry: InFlightEntry = {
    controller,
    consumers: 0,
    settled: false,
    epoch,
    promise: fetchJsonPayload(url, options, controller),
  };
  if (isGet && !authEndpoint) inflight.set(key, entry);
  const finalize = () => {
    entry.settled = true;
    if (inflight.get(key) === entry) inflight.delete(key);
  };
  entry.promise.then(finalize, finalize);

  // MUTATION INVALIDATION: a successful write clears every cached read of the
  // exact Project/Organization scope so counts and aggregates refetch.
  if (!isGet) {
    try {
      const payload = await consume(entry, options.signal);
      // Exact scope when the URL names a Project/Organization; otherwise a
      // resource-scoped mutation (for example `/spaces/{id}/documents`) has no
      // Project in its path, so conservatively drop this principal's reads.
      if (httpScopeKey(scope) === "global") clearPrincipalCache(principal);
      else invalidateHttpCache(scope);
      return payload as JsonResult<T>;
    } catch (error) {
      throw error;
    }
  }

  const payload = await consume(entry, options.signal);
  if (cacheable && ttl > 0 && isCurrentEpoch(entry.epoch, scopeKey)) {
    responseCache.set(key, {
      payload,
      expiresAt: Date.now() + ttl,
      principal,
      scope: httpScopeKey(scope),
      url,
    });
  }
  return payload as JsonResult<T>;
}

/**
 * Walks a cursor-paginated collection end to end, checking the AbortSignal
 * before every page so an unmounted view never leaves a pagination loop
 * running in the background.
 */
export interface RequestPaginatedOptions extends RequestJsonOptions {
  /** Query parameter used for the cursor (default `cursor`). */
  cursorParam?: string;
  limit?: number;
  maxPages?: number;
  /** Builds the page URL; defaults to `url` + cursor/limit params. */
  pageUrl?: (cursor: string | null) => string;
}

export async function requestPaginated<T>(
  url: string,
  options: RequestPaginatedOptions = {},
): Promise<{ items: T[]; nextCursor: null; pages: number; total?: number }> {
  const items: T[] = [];
  const cursorParam = options.cursorParam ?? "cursor";
  const limit = options.limit ?? 100;
  const maxPages = options.maxPages ?? 100;
  let cursor: string | null = null;
  let pages = 0;
  let total: number | undefined;
  do {
    options.signal?.throwIfAborted();
    if (pages >= maxPages) break;
    pages += 1;
    const pageUrl: string =
      options.pageUrl?.(cursor) ??
      (() => {
        const parsed = new URL(url, "http://localhost");
        parsed.searchParams.set("limit", String(limit));
        if (cursor) parsed.searchParams.set(cursorParam, cursor);
        else parsed.searchParams.delete(cursorParam);
        return /^http/.test(url)
          ? parsed.toString()
          : `${parsed.pathname}${parsed.search}`;
      })();
    const page: JsonResult<{
      items?: T[];
      nextCursor?: string | null;
      total?: number;
    }> = await requestJson(pageUrl, options);
    items.push(...(page.data.items ?? []));
    if (typeof page.data.total === "number") total = page.data.total;
    if (page.data.nextCursor === cursor) break;
    cursor = page.data.nextCursor ?? null;
  } while (cursor);
  return { items, nextCursor: null, pages, total };
}

export const retiredAssetMessage =
  "部分图片或附件已被清理。编辑内容已保留，请重新选择素材或移除失效引用后再保存。";

export function hasRetiredAssetIssue(problem: unknown): boolean {
  const issues = (problem as { errors?: { code?: string }[] } | null)?.errors;
  return (
    Array.isArray(issues) &&
    issues.some((issue) => issue?.code === "asset_unavailable")
  );
}
