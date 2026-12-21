// P3-T022 restricted-Site same-origin authentication gateway (spec §4.6). The
// Renderer keeps the Organization OIDC SSO entry and adds the local
// username-or-email + password form. Every credential exchange happens on Core
// (`/api/v1/auth/*`); the Renderer only forwards the browser form, rewrites the
// Core-issued `docfabric_session` cookie to the current Site mount prefix and
// returns a 303 to the validated in-Site path. Denial and login pages never
// mention the Site name, a route, a count or a restricted group.
import type { CoreTransportResponse } from "./coreTransport.ts";
import { coreApiUrl, coreRequest } from "./coreTransport.ts";
import { getRendererMetrics } from "./metrics.ts";
import { readRequestBodyWithinLimit } from "./requestBody.ts";
import { withMountPrefix } from "./routes.ts";
import type { ReaderGatewayContext } from "./sameOriginGateway.ts";

export const AUTH_LOGIN_PATH = "/_auth/login";
export const AUTH_LOGIN_ORGANIZATION_PATH = "/_auth/login/organization";
export const AUTH_LOGOUT_PATH = "/_auth/logout";
export const AUTH_OIDC_AUTHORIZE_PATH = "/_auth/oidc/authorize";
export const AUTH_OIDC_CALLBACK_PATH = "/_auth/oidc/callback";

const ORGANIZATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SELECTION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,512}$/;
const MAX_FORM_BYTES = 16 * 1024;
const RETURN_TO_MAX_LENGTH = 2_048;

export type AuthGatewayRoute =
  | { kind: "login" }
  | { kind: "login-organization" }
  | { kind: "logout" }
  | { kind: "oidc-callback" }
  | { kind: "oidc-authorize" };

export function authGatewayRoute(innerPath: string): AuthGatewayRoute | null {
  if (innerPath === AUTH_LOGIN_PATH) return { kind: "login" };
  if (innerPath === AUTH_LOGIN_ORGANIZATION_PATH) {
    return { kind: "login-organization" };
  }
  if (innerPath === AUTH_LOGOUT_PATH) return { kind: "logout" };
  if (innerPath === AUTH_OIDC_CALLBACK_PATH) return { kind: "oidc-callback" };
  if (innerPath === AUTH_OIDC_AUTHORIZE_PATH) return { kind: "oidc-authorize" };
  return null;
}

/**
 * Only a same-Site relative path may become a post-login redirect. External
 * URLs, protocol-relative URLs, backslash variants, encoded separators and
 * paths outside the current mount prefix are rejected outright so the gateway
 * cannot be turned into an open redirect.
 */
export function safeReaderReturnTo(
  value: string | null | undefined,
  mountPrefix: string,
): string | null {
  if (!value || value.length > RETURN_TO_MAX_LENGTH) return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return null;
  if (/%(2f|5c|00|0d|0a)/i.test(value)) return null;
  const pathOnly = value.split("?")[0].split("#")[0];
  if (pathOnly.includes("..")) return null;
  let parsed: URL;
  try {
    parsed = new URL(value, "http://docfabric.invalid");
  } catch {
    return null;
  }
  if (parsed.origin !== "http://docfabric.invalid") return null;
  const prefix = mountPrefix.replace(/\/+$/, "");
  if (prefix !== "") {
    if (
      parsed.pathname !== prefix &&
      !parsed.pathname.startsWith(`${prefix}/`)
    ) {
      return null;
    }
  }
  return value;
}

/** Rewrite a Core session cookie to a host-only, Site-prefixed cookie. */
export function rewriteSessionSetCookie(
  cookie: string,
  mountPrefix: string,
): string {
  const parts = cookie
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  const pair = parts.shift() ?? "";
  if (!/^docfabric_session=/i.test(pair)) return cookie;
  const kept = parts.filter((part) => {
    const name = part.split("=")[0].trim().toLowerCase();
    return name !== "domain" && name !== "path";
  });
  const path = mountPrefix && mountPrefix !== "/" ? mountPrefix : "/";
  return [pair, `Path=${path}`, ...kept].join("; ");
}

function responseSetCookies(response: CoreTransportResponse): string[] {
  const value = response.headers["set-cookie"];
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function responseHeader(
  response: CoreTransportResponse,
  name: string,
): string | null {
  const value = response.headers[name];
  if (Array.isArray(value)) return value.join(", ");
  return value ?? null;
}

function noStoreHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers({
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    // Chromium sends `Origin: null` for form POSTs from documents served with
    // `no-referrer`, which Astro's checkOrigin rejects. Same-origin keeps the
    // path off external referrers while preserving a real Origin for the
    // same-origin login form.
    "referrer-policy": "same-origin",
  });
  for (const [key, value] of Object.entries(extra ?? {})) {
    headers.append(key, value);
  }
  return headers;
}

function htmlResponse(
  html: string,
  status: number,
  setCookies: string[] = [],
  extra?: Record<string, string>,
): Response {
  const headers = noStoreHeaders(extra);
  headers.set("content-type", "text/html; charset=utf-8");
  for (const cookie of setCookies) headers.append("set-cookie", cookie);
  return new Response(html, { status, headers });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface AuthFormValues {
  [key: string]: string;
}

type AuthFormReadResult =
  { ok: true; values: AuthFormValues } | { ok: false; status: 400 | 413 };

async function readAuthForm(request: Request): Promise<AuthFormReadResult> {
  const limited = await readRequestBodyWithinLimit(request, MAX_FORM_BYTES);
  if (limited.tooLarge) return { ok: false, status: 413 };
  const text = limited.bytes.toString("utf8");
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, status: 400 };
    }
    if (!parsed || typeof parsed !== "object") {
      return { ok: false, status: 400 };
    }
    const values: AuthFormValues = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (typeof value === "string") values[key] = value;
    }
    return { ok: true, values };
  }
  const params = new URLSearchParams(text);
  const values: AuthFormValues = {};
  for (const [key, value] of params) values[key] = value;
  return { ok: true, values };
}

export interface LoginPageOptions {
  mountPrefix: string;
  /** Site-relative post-login path; never an absolute or external URL. */
  returnTo: string;
  requestUrl: URL;
  organizationId?: string | null;
  error?: string | null;
  selection?: {
    token: string;
    organizations: Array<{ organizationId: string; name: string }>;
  } | null;
}

const PAGE_STYLE = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.5rem;font-family:Inter,system-ui,-apple-system,"Segoe UI","Noto Sans SC","PingFang SC",sans-serif;background:#f4f6f4;color:#1a2821;line-height:1.65;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:26rem;padding:2.25rem 2rem 2rem;background:#fff;border:1px solid #dbe2dd;border-radius:16px;box-shadow:0 1px 2px rgb(26 40 33/.05),0 18px 40px -32px rgb(26 40 33/.35)}
.private-mark{width:44px;height:44px;margin:0 auto 1rem;border-radius:12px;background:#e1efe7;color:#1a5e48;display:grid;place-items:center}
.private-mark svg{width:22px;height:22px}
.private-eyebrow{font-size:.6875rem;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#516459;margin:0 0 .35rem;text-align:center}
h1{font-size:1.375rem;line-height:1.3;letter-spacing:-.01em;margin:0 0 .6rem;color:#1a2821;text-align:center}
p{line-height:1.65;margin:.4rem 0;color:#394b41;font-size:.875rem}
.private-hint{font-size:.75rem;color:#516459;margin-top:.85rem}
.private-error{font-size:.8125rem;color:#8a2c20;background:#fbeeec;border:1px solid #f0cfc9;border-radius:8px;padding:.5rem .75rem;margin:.75rem 0}
form{margin-top:1.25rem;display:grid;gap:.85rem}
label{display:grid;gap:.3rem;font-size:.8125rem;font-weight:600;color:#394b41}
input[type=text],input[type=password]{min-height:2.5rem;padding:.45rem .7rem;border:1px solid #c9d5ce;border-radius:9px;font-size:.875rem;color:#1a2821;background:#fff}
input:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid #1a5e48;outline-offset:2px}
button{min-height:2.5rem;border-radius:9px;border:1px solid #1a5e48;background:#1a5e48;color:#fff;font-size:.8125rem;font-weight:600;cursor:pointer}
button:hover{background:#124836}
.private-choice{display:grid;gap:.5rem;margin:.35rem 0 .25rem}
.private-choice label{display:flex;align-items:center;gap:.5rem;font-weight:500;border:1px solid #dbe2dd;border-radius:9px;padding:.5rem .7rem}
.private-sso{display:block;text-align:center;margin-top:1rem;font-size:.8125rem;color:#1a5e48}
.private-footer{margin-top:1.4rem;padding-top:.9rem;border-top:1px solid #dbe2dd;font-size:.6875rem;color:#516459;text-align:center}
`;

function oidcHref(options: LoginPageOptions): string | null {
  if (!options.organizationId) return null;
  const inner = `${AUTH_OIDC_AUTHORIZE_PATH}?returnTo=${encodeURIComponent(options.returnTo)}`;
  return withMountPrefix(options.mountPrefix, inner);
}

/** The 401 dual-entry page: local account form plus OIDC SSO (when the
 * Organization has a provider). Only names the reader already knows. */
export function loginPageHtml(options: LoginPageOptions): string {
  const formAction = withMountPrefix(options.mountPrefix, AUTH_LOGIN_PATH);
  const organizationAction = withMountPrefix(
    options.mountPrefix,
    AUTH_LOGIN_ORGANIZATION_PATH,
  );
  const returnTo = escapeHtml(options.returnTo);
  const error = options.error
    ? `<p class="private-error" role="alert">${escapeHtml(options.error)}</p>`
    : "";
  const sso = oidcHref(options);
  const ssoBlock = options.selection
    ? ""
    : sso
      ? `<a class="private-sso" href="${escapeHtml(sso)}">使用组织账号登录（SSO）</a>`
      : `<p class="private-hint">组织尚未配置单点登录入口，请使用本地账号登录或联系组织管理员。</p>`;
  const body = options.selection
    ? `<h1>选择组织</h1>
<p>该账号属于多个组织，请选择要登录的组织。</p>
${error}
<form method="post" action="${escapeHtml(organizationAction)}">
<input type="hidden" name="selectionToken" value="${escapeHtml(options.selection.token)}">
<input type="hidden" name="returnTo" value="${returnTo}">
<div class="private-choice" role="radiogroup" aria-label="可选组织">
${options.selection.organizations
  .map(
    (organization, index) =>
      `<label><input type="radio" name="organizationId" value="${escapeHtml(
        organization.organizationId,
      )}"${index === 0 ? " checked" : ""} required>${escapeHtml(
        organization.name,
      )}</label>`,
  )
  .join("\n")}
</div>
<button type="submit">继续登录</button>
</form>
<p class="private-hint"><a href="${returnTo}">返回登录页</a></p>`
    : `<h1>需要登录</h1>
<p>此页面仅对组织成员开放。使用本地账号或组织单点登录后继续访问。</p>
${error}
<form method="post" action="${escapeHtml(formAction)}">
<input type="hidden" name="returnTo" value="${returnTo}">
<label>用户名或邮箱
<input type="text" name="identifier" autocomplete="username" required maxlength="254" spellcheck="false">
</label>
<label>密码
<input type="password" name="password" autocomplete="current-password" required maxlength="256">
</label>
<button type="submit">使用本地账号登录</button>
</form>
${ssoBlock}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light">
<title>需要登录</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
<div class="private-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M7.5 10V7.5a4.5 4.5 0 0 1 9 0V10" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><rect x="5" y="10" width="14" height="9.5" rx="2.2" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="14.6" r="1.1" fill="currentColor"/></svg></div>
<p class="private-eyebrow">内部知识站</p>
${body}
<p class="private-footer">访问受组织身份与站点授权约束；本页不展示站点内容。</p>
</main>
</body>
</html>`;
}

function loginError(status: number): string {
  if (status === 429) return "尝试次数过多，请稍后再试。";
  if (status === 403) return "该账号无权访问此组织。";
  return "用户名或密码不正确，或账号状态不可用。";
}

/**
 * The Renderer is the trusted proxy for a Site login, so it must apply the
 * same CSRF admission Core applies to cookie-authenticated unsafe requests:
 * a cross-site browser form or a mismatched Origin is refused here. A verified
 * request is forwarded without an Origin header, because Core's
 * `DOCFABRIC_CONSOLE_ORIGINS` allowlist covers the console origins and not
 * every custom Site domain.
 */
export function sameOriginAuthRequest(context: ReaderGatewayContext): boolean {
  if (
    context.request.headers.get("sec-fetch-site") === "cross-site" ||
    context.request.headers.get("sec-fetch-site") === "same-site"
  ) {
    return false;
  }
  const origin = context.request.headers.get("origin");
  if (!origin) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const host = context.request.headers.get("host") || context.requestUrl.host;
  return parsed.host.toLowerCase() === host.toLowerCase();
}

async function coreAuthRequest(
  context: ReaderGatewayContext,
  path: string,
  body?: Record<string, unknown>,
): Promise<CoreTransportResponse> {
  const host = context.request.headers.get("host") || context.requestUrl.host;
  const headers: Record<string, string> = {
    host,
    accept: "application/json",
  };
  const cookie = context.request.headers.get("cookie");
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  try {
    const response = await coreRequest({
      url: coreApiUrl(context.coreBaseUrl, path),
      method: "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status >= 500) {
      getRendererMetrics().recordCoreProxyError("auth");
    }
    return response;
  } catch (error) {
    getRendererMetrics().recordCoreProxyError("auth");
    throw error;
  }
}

function redirectToSite(
  location: string,
  setCookies: string[],
  extra?: Record<string, string>,
): Response {
  const headers = noStoreHeaders(extra);
  headers.set("location", location);
  for (const cookie of setCookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

function authenticatedResponse(
  context: ReaderGatewayContext,
  response: CoreTransportResponse,
  returnTo: string,
): Response {
  const issued = responseSetCookies(response);
  const cookies = issued.map((cookie) =>
    rewriteSessionSetCookie(cookie, context.mountPrefix),
  );
  const hasSession = issued.some((cookie) =>
    /^docfabric_session=/i.test(cookie.trim()),
  );
  if (!hasSession) {
    return htmlResponse(
      loginPageHtml({
        mountPrefix: context.mountPrefix,
        returnTo,
        requestUrl: context.requestUrl,
        organizationId: context.organizationId,
        error: "登录服务未返回会话，请稍后重试。",
      }),
      503,
    );
  }
  return redirectToSite(returnTo, cookies);
}

function parseLoginResult(response: CoreTransportResponse): {
  status?: string;
  selectionToken?: string;
  organizations?: Array<{ organizationId: string; name: string }>;
} | null {
  try {
    const value = JSON.parse(response.body.toString("utf8")) as {
      status?: unknown;
      selectionToken?: unknown;
      organizations?: unknown;
    };
    if (!value || typeof value !== "object") return null;
    const organizations = Array.isArray(value.organizations)
      ? value.organizations.flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          const record = item as Record<string, unknown>;
          if (
            typeof record.organizationId !== "string" ||
            typeof record.name !== "string"
          ) {
            return [];
          }
          return [
            {
              organizationId: record.organizationId,
              name: record.name,
            },
          ];
        })
      : [];
    return {
      status: typeof value.status === "string" ? value.status : undefined,
      selectionToken:
        typeof value.selectionToken === "string"
          ? value.selectionToken
          : undefined,
      organizations,
    };
  } catch {
    return null;
  }
}

async function handlePasswordLogin(
  context: ReaderGatewayContext,
): Promise<Response> {
  if (context.request.method !== "POST") return authNotFound();
  if (!sameOriginAuthRequest(context)) {
    return authBadRequest(context, "请求来源不受信任。", 403);
  }
  const formResult = await readAuthForm(context.request);
  if (!formResult.ok) {
    return authBadRequest(
      context,
      formResult.status === 413 ? "登录请求体过大。" : "登录请求格式无效。",
      formResult.status,
    );
  }
  const form = formResult.values;
  const returnTo = safeReaderReturnTo(form.returnTo, context.mountPrefix);
  if (!returnTo) return authBadRequest(context, "登录返回地址无效。");
  const identifier = (
    form.identifier ??
    form.email ??
    form.username ??
    ""
  ).trim();
  const password = form.password ?? "";
  if (!identifier || !password) {
    return htmlResponse(
      loginPageHtml({
        mountPrefix: context.mountPrefix,
        returnTo,
        requestUrl: context.requestUrl,
        organizationId: context.organizationId,
        error: "请输入用户名或邮箱和密码。",
      }),
      401,
    );
  }
  const body: Record<string, unknown> = { password };
  if (identifier.includes("@")) body.email = identifier.toLowerCase();
  else body.username = identifier.toLowerCase();
  const siteOrganizationId = context.organizationId ?? null;
  if (form.organizationId) {
    if (!ORGANIZATION_ID_PATTERN.test(form.organizationId)) {
      return authBadRequest(context, "组织参数无效。");
    }
    if (!siteOrganizationId || form.organizationId !== siteOrganizationId) {
      return authBadRequest(context, "该账号无权访问此组织。", 403);
    }
    body.organizationId = siteOrganizationId;
  } else if (
    siteOrganizationId &&
    ORGANIZATION_ID_PATTERN.test(siteOrganizationId)
  ) {
    body.organizationId = siteOrganizationId;
  }

  let response: CoreTransportResponse;
  try {
    response = await coreAuthRequest(context, "/auth/login", body);
  } catch {
    return htmlResponse(
      loginPageHtml({
        mountPrefix: context.mountPrefix,
        returnTo,
        requestUrl: context.requestUrl,
        organizationId: context.organizationId,
        error: "登录服务暂时不可用，请稍后重试。",
      }),
      503,
    );
  }
  if (response.status === 200) {
    const result = parseLoginResult(response);
    if (result?.status === "authenticated") {
      return authenticatedResponse(context, response, returnTo);
    }
    if (
      result?.status === "organization_selection_required" &&
      result.selectionToken &&
      SELECTION_TOKEN_PATTERN.test(result.selectionToken) &&
      result.organizations &&
      result.organizations.length > 0
    ) {
      const organizations = siteOrganizationId
        ? result.organizations.filter(
            (item) => item.organizationId === siteOrganizationId,
          )
        : result.organizations;
      if (organizations.length === 0) {
        return htmlResponse(
          loginPageHtml({
            mountPrefix: context.mountPrefix,
            returnTo,
            requestUrl: context.requestUrl,
            organizationId: context.organizationId,
            error: "该账号无权访问此组织。",
          }),
          403,
        );
      }
      return htmlResponse(
        loginPageHtml({
          mountPrefix: context.mountPrefix,
          returnTo,
          requestUrl: context.requestUrl,
          organizationId: context.organizationId,
          selection: {
            token: result.selectionToken,
            organizations,
          },
        }),
        200,
      );
    }
    return htmlResponse(
      loginPageHtml({
        mountPrefix: context.mountPrefix,
        returnTo,
        requestUrl: context.requestUrl,
        organizationId: context.organizationId,
        error: "登录服务返回了无法识别的结果，请稍后重试。",
      }),
      502,
    );
  }
  const retryAfter = responseHeader(response, "retry-after");
  return htmlResponse(
    loginPageHtml({
      mountPrefix: context.mountPrefix,
      returnTo,
      requestUrl: context.requestUrl,
      organizationId: context.organizationId,
      error: loginError(response.status),
    }),
    response.status === 429 ? 429 : 401,
    [],
    retryAfter ? { "retry-after": retryAfter } : undefined,
  );
}

async function handleOrganizationSelection(
  context: ReaderGatewayContext,
): Promise<Response> {
  if (context.request.method !== "POST") return authNotFound();
  if (!sameOriginAuthRequest(context)) {
    return authBadRequest(context, "请求来源不受信任。", 403);
  }
  const formResult = await readAuthForm(context.request);
  if (!formResult.ok) {
    return authBadRequest(
      context,
      formResult.status === 413 ? "登录请求体过大。" : "登录请求格式无效。",
      formResult.status,
    );
  }
  const form = formResult.values;
  const returnTo = safeReaderReturnTo(form.returnTo, context.mountPrefix);
  if (!returnTo) return authBadRequest(context, "登录返回地址无效。");
  const token = form.selectionToken ?? "";
  const organizationId = form.organizationId ?? "";
  if (
    !SELECTION_TOKEN_PATTERN.test(token) ||
    !ORGANIZATION_ID_PATTERN.test(organizationId)
  ) {
    return authBadRequest(context, "组织选择参数无效。");
  }
  if (!context.organizationId || organizationId !== context.organizationId) {
    return authBadRequest(context, "该账号无权访问此组织。", 403);
  }
  let response: CoreTransportResponse;
  try {
    response = await coreAuthRequest(context, "/auth/login/organization", {
      selectionToken: token,
      organizationId,
    });
  } catch {
    return htmlResponse(
      loginPageHtml({
        mountPrefix: context.mountPrefix,
        returnTo,
        requestUrl: context.requestUrl,
        organizationId: context.organizationId,
        error: "登录服务暂时不可用，请稍后重试。",
      }),
      503,
    );
  }
  if (response.status === 200) {
    return authenticatedResponse(context, response, returnTo);
  }
  return htmlResponse(
    loginPageHtml({
      mountPrefix: context.mountPrefix,
      returnTo,
      requestUrl: context.requestUrl,
      organizationId: context.organizationId,
      error: "组织选择已失效，请返回登录页重新登录。",
    }),
    401,
  );
}

/**
 * Absolute Site URL for Core-facing `returnTo` values. Astro 7 can expose the
 * Node listener origin on `context.url` (e.g. localhost:port) instead of the
 * public Host header, so prefer the exact resolved entrypoint base. The raw
 * Host header is deliberately not used as a fallback: it is caller-controlled
 * and must not become an open-redirect origin.
 */
function absoluteSiteUrl(
  context: ReaderGatewayContext,
  returnTo: string,
): string {
  const canonical = context.canonicalBaseUrl?.trim();
  if (canonical) {
    try {
      return new URL(returnTo, canonical).toString();
    } catch {
      // Fall through to the Host-based origin when the resolved base is malformed.
    }
  }
  return new URL(returnTo, context.requestUrl).toString();
}

async function handleOidcAuthorize(
  context: ReaderGatewayContext,
): Promise<Response> {
  if (context.request.method !== "GET") return authNotFound();
  if (context.requestUrl.searchParams.has("organizationId")) {
    return authBadRequest(context, "组织参数无效。");
  }
  const organizationId = context.organizationId ?? "";
  if (!ORGANIZATION_ID_PATTERN.test(organizationId)) return authNotFound();
  const returnTo = safeReaderReturnTo(
    context.requestUrl.searchParams.get("returnTo"),
    context.mountPrefix,
  );
  if (!returnTo) return authBadRequest(context, "登录返回地址无效。");
  const absolute = absoluteSiteUrl(context, returnTo);
  let response: CoreTransportResponse;
  try {
    response = await coreRequest({
      url: coreApiUrl(
        context.coreBaseUrl,
        `/auth/oidc/${organizationId}/authorize?returnTo=${encodeURIComponent(absolute)}`,
      ),
      method: "GET",
      headers: { accept: "application/json" },
    });
  } catch {
    getRendererMetrics().recordCoreProxyError("auth");
    return authUnavailable();
  }
  if (response.status === 303) {
    const location = responseHeader(response, "location");
    if (!location) return authUnavailable();
    return redirectToSite(location, []);
  }
  if (response.status >= 500) {
    getRendererMetrics().recordCoreProxyError("auth");
  }
  return problemPassthrough(response);
}

async function handleOidcCallback(
  context: ReaderGatewayContext,
): Promise<Response> {
  if (context.request.method !== "GET") return authNotFound();
  let response: CoreTransportResponse;
  try {
    response = await coreRequest({
      url: coreApiUrl(
        context.coreBaseUrl,
        `/auth/oidc/callback${context.requestUrl.search}`,
      ),
      method: "GET",
      headers: { accept: "application/json" },
    });
  } catch {
    getRendererMetrics().recordCoreProxyError("auth");
    return authUnavailable();
  }
  if (response.status === 303) {
    const location = responseHeader(response, "location");
    if (!location) return authUnavailable();
    const cookies = responseSetCookies(response).map((cookie) =>
      rewriteSessionSetCookie(cookie, context.mountPrefix),
    );
    return redirectToSite(location, cookies);
  }
  if (response.status >= 500) {
    getRendererMetrics().recordCoreProxyError("auth");
  }
  return problemPassthrough(response);
}

async function handleLogout(context: ReaderGatewayContext): Promise<Response> {
  if (context.request.method !== "POST") return authNotFound();
  if (!sameOriginAuthRequest(context)) {
    return authBadRequest(context, "请求来源不受信任。", 403);
  }
  let response: CoreTransportResponse;
  try {
    response = await coreAuthRequest(context, "/auth/logout");
  } catch {
    return authUnavailable();
  }
  if (response.status === 204) {
    const cookies = responseSetCookies(response).map((cookie) =>
      rewriteSessionSetCookie(cookie, context.mountPrefix),
    );
    const headers = noStoreHeaders();
    for (const cookie of cookies) headers.append("set-cookie", cookie);
    return new Response(null, { status: 204, headers });
  }
  return problemPassthrough(response);
}

function authNotFound(): Response {
  return new Response(null, {
    status: 404,
    headers: noStoreHeaders(),
  });
}

function authBadRequest(
  context: ReaderGatewayContext,
  message: string,
  status = 400,
): Response {
  const current = `${context.requestUrl.pathname}${context.requestUrl.search}`;
  const returnTo =
    safeReaderReturnTo(current, context.mountPrefix) ??
    withMountPrefix(context.mountPrefix, "/");
  return htmlResponse(
    loginPageHtml({
      mountPrefix: context.mountPrefix,
      returnTo,
      requestUrl: context.requestUrl,
      organizationId: context.organizationId,
      error: message,
    }),
    status,
  );
}

function authUnavailable(): Response {
  return new Response(null, {
    status: 503,
    headers: noStoreHeaders(),
  });
}

/** A Core problem answer is forwarded as a content-free problem body. */
function problemPassthrough(response: CoreTransportResponse): Response {
  const body = response.body.length
    ? (new Uint8Array(response.body) as unknown as BodyInit)
    : null;
  return new Response(body, {
    status: response.status,
    headers: noStoreHeaders({
      "content-type":
        responseHeader(response, "content-type") ?? "application/problem+json",
    }),
  });
}

/** Entry point for every `{mountPrefix}/_auth/*` request. */
export async function handleAuthGateway(
  context: ReaderGatewayContext,
  innerPath: string,
): Promise<Response> {
  const route = authGatewayRoute(innerPath);
  if (!route) return authNotFound();
  switch (route.kind) {
    case "login":
      return handlePasswordLogin(context);
    case "login-organization":
      return handleOrganizationSelection(context);
    case "logout":
      return handleLogout(context);
    case "oidc-callback":
      return handleOidcCallback(context);
    case "oidc-authorize":
      return handleOidcAuthorize(context);
  }
}

/** Login page for a 401 denial; `returnTo` is the current Site path. */
export function privateLoginResponse(
  context: ReaderGatewayContext,
  status: number,
  message?: string | null,
): Response {
  const returnTo = safeReaderReturnTo(
    `${context.requestUrl.pathname}${context.requestUrl.search}`,
    context.mountPrefix,
  );
  if (returnTo) {
    const response = htmlResponse(
      loginPageHtml({
        mountPrefix: context.mountPrefix,
        returnTo,
        requestUrl: context.requestUrl,
        organizationId: context.organizationId,
        error: message ?? null,
      }),
      status,
    );
    // The denial belongs to the restricted runtime even though the page body
    // itself is Site-independent: never cache it, always vary on credentials.
    response.headers.set("cache-control", "no-store, private");
    response.headers.set("vary", "Cookie, Authorization");
    return response;
  }
  return new Response(null, { status, headers: noStoreHeaders() });
}
