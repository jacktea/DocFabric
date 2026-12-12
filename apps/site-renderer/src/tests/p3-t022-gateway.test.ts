// P3-T022 targeted acceptance: same-origin `_gateway` search/analytics and the
// restricted 401 local-account login gateway. The retired `_docfabric`
// follow/arrive navigation (ADR-055 §8) is gone; P3-T035 asserts it answers
// 404. The whole file runs against a real `site-renderer` server process backed
// by a behaviour-real local mock Core; nothing touches a real database, object
// storage or the search engine.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ensureSiteRendererBuild } from "./_build-cache.ts";
import {
  AUTH_LOGIN_ORGANIZATION_PATH,
  AUTH_LOGIN_PATH,
  AUTH_LOGOUT_PATH,
  AUTH_OIDC_AUTHORIZE_PATH,
  AUTH_OIDC_CALLBACK_PATH,
  authGatewayRoute,
  handleAuthGateway,
  rewriteSessionSetCookie,
  safeReaderReturnTo,
  sameOriginAuthRequest,
} from "../lib/authGateway.ts";
import { resolveForwardedClientIp } from "../lib/requestBody.ts";
import { getFixtureDirectory, getRepositoryRoot } from "../lib/loader.ts";
import {
  analyticsGatewaySuffix,
  gatewayAnalyticsEndpoint,
  gatewaySearchEndpoint,
  isSameOriginGatewayPath,
} from "../lib/sameOriginGateway.ts";

const THEME = {
  brandPrimary: "#1A5E48",
  pageBackground: "#FFFFFF",
  bodyText: "#1A2821",
  bodyLink: "#1A5E48",
  sidebarBackground: "#EAEFEC",
  mutedText: "#516459",
  borderDivider: "#DBE2DD",
  containerBackground: "#F4F6F4",
};

const PUBLIC_SITE_ID = "site_pub";
const RESTRICTED_SITE_ID = "site_sec";
const PUBLIC_BUILD_ID = "bld_pub";
const RESTRICTED_BUILD_ID = "bld_sec";
const PUBLIC_PUBLICATION_ID = "pub_pub";
const RESTRICTED_PUBLICATION_ID = "pub_sec";

const API_BYTES = fs.readFileSync(
  path.join(getFixtureDirectory(), "api/airplm-users-r9-en.json"),
);
const API_SHA = crypto.createHash("sha256").update(API_BYTES).digest("hex");

function manifestFor(
  siteId: string,
  publicationId: string,
  name: string,
  mode: "public" | "restricted",
  title: string,
) {
  return {
    schema: "publication",
    version: 1,
    publicationId,
    site: { siteId, projectId: "prj_1", name, access: { mode } },
    theme: { name: "default", tokens: { brandPrimary: "#1A5E48" } },
    locales: { default: "en", targets: ["en"], missingTranslation: "hide" },
    productVersion: null,
    navigation: [{ targetLocale: "en", items: [] }],
    documents: [
      {
        documentId: "doc_1",
        spaceId: "spc_1",
        revision: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: mode === "public" ? "Public" : "Internal",
        title,
        route: "/en/v1/guide",
        body: { schema: "kdoc", version: 1, type: "document", content: [] },
        bindings: { assets: [], snippets: [], documents: [], apis: [] },
      },
    ],
    snippets: [],
    faqs: [],
    apis:
      mode === "public"
        ? [
            {
              scope: "project",
              projectId: "airplm",
              apiDefinitionId: "airplm-users-api",
              definitionRevision: 9,
              apiVersion: "2026-01",
              locale: { target: "en", actual: "en", fallback: false },
              audience: "Public",
              title: "AirPLM Users API",
              route: "/en/v1/api-users",
              payload: {
                path: "apis/airplm-users-r9-en.json",
                sha256: API_SHA,
                mediaType: "application/json",
              },
            },
          ]
        : [],
    assets: [],
    resolution: { hidden: [], archivedSpaces: [] },
  };
}

const PUBLIC_MANIFEST = manifestFor(
  PUBLIC_SITE_ID,
  PUBLIC_PUBLICATION_ID,
  "Help Site",
  "public",
  "Guide",
);
const RESTRICTED_MANIFEST = manifestFor(
  RESTRICTED_SITE_ID,
  RESTRICTED_PUBLICATION_ID,
  "Secret Site",
  "restricted",
  "Secret Guide",
);

interface CapturedRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function httpRequest(
  port: number,
  requestPath: string,
  options: {
    method?: string;
    host?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const body = options.body;
    const headers: Record<string, string> = {
      host: options.host ?? "help.example.test",
      ...options.headers,
    };
    if (body !== undefined) {
      headers["content-length"] = String(Buffer.byteLength(body));
    }
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: requestPath,
        method: options.method ?? "GET",
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

function headerOf(result: HttpResult, name: string): string[] {
  const value = result.headers[name];
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function entrypointFor(pathname: string): Record<string, unknown> | null {
  if (pathname.startsWith("/s/secret")) {
    return {
      matched: true,
      entrypointId: "ept_sec",
      siteId: RESTRICTED_SITE_ID,
      organizationId: "org_1",
      mountPrefix: "/s/secret",
      servingState: "serving",
      accessMode: "restricted",
      activePublicationId: RESTRICTED_PUBLICATION_ID,
      activeBuildId: RESTRICTED_BUILD_ID,
      canonicalBaseUrl: "http://secret.example.test/s/secret",
    };
  }
  if (pathname.startsWith("/s/help")) {
    return {
      matched: true,
      entrypointId: "ept_pub",
      siteId: PUBLIC_SITE_ID,
      organizationId: "org_1",
      mountPrefix: "/s/help",
      servingState: "serving",
      accessMode: "public",
      activePublicationId: PUBLIC_PUBLICATION_ID,
      activeBuildId: PUBLIC_BUILD_ID,
      canonicalBaseUrl: "http://help.example.test/s/help",
    };
  }
  return null;
}

function sessionCookie(token = "session-" + "a".repeat(56)): string {
  return `docfabric_session=${token}; Domain=core.example.test; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600`;
}

function json(
  response: http.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, {
    "content-type": "application/json",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

let core: http.Server;
let corePort = 0;
let renderer: ChildProcess | null = null;
let rendererPort = 0;
let cacheRoot = "";
const captured: CapturedRequest[] = [];

function capturedTo(suffix: string): CapturedRequest[] {
  return captured.filter((entry) => entry.path.includes(suffix));
}

function startMockCore(): Promise<number> {
  return new Promise((resolve) => {
    core = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const url = new URL(
          request.url ?? "/",
          `http://${request.headers.host ?? "127.0.0.1"}`,
        );
        captured.push({
          method: request.method ?? "GET",
          path: `${url.pathname}${url.search}`,
          headers: request.headers,
          body,
        });

        if (url.pathname === "/api/v1/internal/runtime/resolve") {
          const entrypoint = entrypointFor(url.searchParams.get("path") ?? "");
          if (!entrypoint) {
            json(response, 404, { code: "NOT_FOUND" });
            return;
          }
          json(response, 200, entrypoint);
          return;
        }

        if (
          url.pathname ===
          "/api/v1/public/sites" + `/${PUBLIC_SITE_ID}/publication`
        ) {
          json(response, 200, {
            siteId: PUBLIC_SITE_ID,
            publicationId: PUBLIC_PUBLICATION_ID,
            buildId: PUBLIC_BUILD_ID,
            manifest: PUBLIC_MANIFEST,
            effectiveTheme: THEME,
          });
          return;
        }
        if (
          url.pathname ===
          "/api/v1/public/sites" + `/${RESTRICTED_SITE_ID}/publication`
        ) {
          const cookie = request.headers.cookie ?? "";
          if (!cookie.includes("docfabric_session=")) {
            json(response, 401, { code: "UNAUTHENTICATED" });
            return;
          }
          if (cookie.includes("docfabric_session=forbidden")) {
            json(response, 403, { code: "FORBIDDEN" });
            return;
          }
          json(response, 200, {
            siteId: RESTRICTED_SITE_ID,
            publicationId: RESTRICTED_PUBLICATION_ID,
            buildId: RESTRICTED_BUILD_ID,
            manifest: RESTRICTED_MANIFEST,
            effectiveTheme: THEME,
          });
          return;
        }
        if (url.pathname.endsWith("/publication/resources")) {
          const pinned = url.searchParams.get("path") ?? "";
          const bytes = pinned.startsWith("apis/")
            ? API_BYTES
            : Buffer.from("asset-bytes");
          const sha = crypto.createHash("sha256").update(bytes).digest("hex");
          json(response, 200, {
            sha256: sha,
            mediaType: "application/json",
            content: bytes.toString("base64"),
          });
          return;
        }
        if (url.pathname.endsWith("/search")) {
          json(response, 200, {
            total: 1,
            offset: 0,
            limit: 10,
            items: [
              {
                revision: 1,
                kind: "document",
                locale: "en",
                actualLocale: "en",
                localeFallback: false,
                title: "Guide",
                bodySnippet: "Guide body",
                highlights: { title: "Guide", bodyText: "Guide body" },
                route: "/en/v1/guide",
                audience: "Public",
              },
            ],
            facets: { kinds: { document: 1 }, locales: { en: 1 } },
          });
          return;
        }
        if (url.pathname.endsWith("/analytics/page-views")) {
          response.writeHead(204);
          response.end();
          return;
        }
        if (url.pathname.endsWith("/analytics/feedback")) {
          json(response, 200, {
            helpfulVotes: 1,
            totalVotes: 2,
            helpfulRate: 0.5,
          });
          return;
        }

        if (url.pathname === "/api/v1/auth/login") {
          const payload = JSON.parse(body || "{}") as {
            email?: string;
            username?: string;
            password?: string;
          };
          if (payload.password !== "correct") {
            json(response, 401, { code: "UNAUTHENTICATED" });
            return;
          }
          if (payload.username === "multi") {
            json(response, 200, {
              status: "organization_selection_required",
              selectionToken: "sel_" + "b".repeat(20),
              organizations: [
                { organizationId: "org_1", name: "Alpha Org", current: false },
                { organizationId: "org_2", name: "Beta Org", current: false },
              ],
            });
            return;
          }
          json(
            response,
            200,
            {
              status: "authenticated",
              session: { principalId: "usr_1", organizationId: "org_1" },
            },
            { "set-cookie": sessionCookie() },
          );
          return;
        }
        if (url.pathname === "/api/v1/auth/login/organization") {
          const payload = JSON.parse(body || "{}") as {
            selectionToken?: string;
            organizationId?: string;
          };
          if (
            payload.selectionToken !== "sel_" + "b".repeat(20) ||
            !["org_1", "org_2"].includes(payload.organizationId ?? "")
          ) {
            json(response, 400, { code: "LOGIN_SELECTION_INVALID" });
            return;
          }
          json(
            response,
            200,
            { principalId: "usr_2", organizationId: payload.organizationId },
            { "set-cookie": sessionCookie("session-" + "c".repeat(56)) },
          );
          return;
        }
        if (url.pathname === "/api/v1/auth/logout") {
          response.writeHead(204, {
            "set-cookie":
              "docfabric_session=; Domain=core.example.test; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
          });
          response.end();
          return;
        }
        if (url.pathname === "/api/v1/auth/oidc/org_1/authorize") {
          response.writeHead(303, {
            location: "https://idp.example.test/authorize?state=state-1",
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          });
          response.end();
          return;
        }
        if (url.pathname === "/api/v1/auth/oidc/callback") {
          response.writeHead(303, {
            location: "http://secret.example.test/s/secret/en/v1/guide",
            "set-cookie": sessionCookie("session-" + "d".repeat(56)),
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          });
          response.end();
          return;
        }

        json(response, 404, { code: "NOT_FOUND" });
      });
    });
    core.listen(0, "127.0.0.1", () => {
      const address = core.address();
      resolve(address && typeof address === "object" ? address.port : 0);
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = http.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForRenderer(port: number): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const result = await httpRequest(port, "/_healthz", {
        host: "help.example.test",
      });
      if (result.status === 200) return;
    } catch {
      // The server process is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("site-renderer did not become healthy");
}

before(async () => {
  corePort = await startMockCore();
  rendererPort = await freePort();
  const root = getRepositoryRoot();
  const appDir = path.join(root, "apps/site-renderer");
  cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-p3-t022-"));
  const env = {
    ...process.env,
    DOCFABRIC_RENDERER_MODE: "multi-site",
    DOCFABRIC_CORE_URL: `http://127.0.0.1:${corePort}/api/v1`,
    DOCFABRIC_RENDERER_SECRET: "p3-t022-renderer-secret",
    DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
    DOCFABRIC_RENDERER_CACHE_DIR: cacheRoot,
  };
  const outDir = ensureSiteRendererBuild({ mode: "multi-site" });
  renderer = spawn(process.execPath, [path.join(outDir, "server/entry.mjs")], {
    cwd: appDir,
    env: {
      ...env,
      PORT: String(rendererPort),
      HOST: "127.0.0.1",
    },
    stdio: "ignore",
  });
  renderer.on("error", () => {});
  await waitForRenderer(rendererPort);
});

after(() => {
  renderer?.kill("SIGTERM");
  core?.close();
  if (cacheRoot) fs.rmSync(cacheRoot, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Pure gateway/auth helpers.

test("returnTo only accepts the current Site's relative path", () => {
  assert.equal(safeReaderReturnTo("/s/help/en/a", "/s/help"), "/s/help/en/a");
  assert.equal(
    safeReaderReturnTo("/s/help/en/a?x=1#h", "/s/help"),
    "/s/help/en/a?x=1#h",
  );
  assert.equal(safeReaderReturnTo("/anything", ""), "/anything");
  assert.equal(safeReaderReturnTo("/", "/s/help"), null);
  for (const bad of [
    "https://evil.example/",
    "http://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "/s/help/../other",
    "/s/help/%2e%2e/other",
    "/s/help%2fother",
    "/other/s/help",
    "",
  ]) {
    assert.equal(safeReaderReturnTo(bad, "/s/help"), null, bad);
  }
});

test("auth login admission requires a same-origin browser request", () => {
  const base = {
    coreBaseUrl: "http://core.example.test/api/v1",
    siteId: RESTRICTED_SITE_ID,
    accessMode: "restricted" as const,
    mountPrefix: "/s/secret",
    organizationId: "org_1",
    requestUrl: new URL("http://secret.example.test/s/secret/_auth/login"),
  };
  const contextFor = (headers: Record<string, string>) =>
    ({
      ...base,
      request: new Request(base.requestUrl, { method: "POST", headers }),
    }) as unknown as Parameters<typeof sameOriginAuthRequest>[0];
  assert.equal(
    sameOriginAuthRequest(
      contextFor({
        host: "secret.example.test",
        origin: "http://secret.example.test",
        "sec-fetch-site": "same-origin",
      }),
    ),
    true,
  );
  assert.equal(
    sameOriginAuthRequest(
      contextFor({
        host: "secret.example.test",
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
      }),
    ),
    false,
  );
  assert.equal(
    sameOriginAuthRequest(
      contextFor({
        host: "secret.example.test",
        origin: "https://help.example.test",
        "sec-fetch-site": "same-site",
      }),
    ),
    false,
    "a sibling subdomain is not the Site origin",
  );
  assert.equal(
    sameOriginAuthRequest(contextFor({ host: "secret.example.test" })),
    true,
    "non-browser clients without Origin are admitted",
  );
});

test("Core session cookies are rewritten to a host-only Site path", () => {
  assert.equal(
    rewriteSessionSetCookie(sessionCookie(), "/s/help"),
    `docfabric_session=${sessionCookie().split(";")[0].split("=")[1]}; Path=/s/help; HttpOnly; SameSite=Lax; Max-Age=3600`,
  );
  assert.ok(
    !rewriteSessionSetCookie(sessionCookie(), "/s/help").includes("Domain"),
  );
  assert.equal(
    rewriteSessionSetCookie(
      "docfabric_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
      "/s/help",
    ),
    "docfabric_session=; Path=/s/help; HttpOnly; SameSite=Lax; Max-Age=0",
  );
  assert.equal(
    rewriteSessionSetCookie("other=1; Path=/", "/s/help"),
    "other=1; Path=/",
  );
});

test("gateway prefixes and auth routes are exact", () => {
  assert.equal(gatewaySearchEndpoint("/s/help"), "/s/help/_gateway/search");
  assert.equal(
    gatewayAnalyticsEndpoint("/s/help"),
    "/s/help/_gateway/analytics",
  );
  assert.equal(
    analyticsGatewaySuffix("/_gateway/analytics/page-views"),
    "page-views",
  );
  assert.equal(
    analyticsGatewaySuffix("/_gateway/analytics/feedback"),
    "feedback",
  );
  assert.equal(analyticsGatewaySuffix("/_gateway/analytics/other"), null);
  assert.equal(isSameOriginGatewayPath("/_gateway/search"), true);
  assert.equal(isSameOriginGatewayPath("/_gateway/analytics/feedback"), true);
  assert.equal(isSameOriginGatewayPath("/en/v1/guide"), false);
  assert.deepEqual(authGatewayRoute(AUTH_LOGIN_PATH), { kind: "login" });
  assert.deepEqual(authGatewayRoute(AUTH_LOGIN_ORGANIZATION_PATH), {
    kind: "login-organization",
  });
  assert.deepEqual(authGatewayRoute(AUTH_LOGOUT_PATH), { kind: "logout" });
  assert.deepEqual(authGatewayRoute(AUTH_OIDC_CALLBACK_PATH), {
    kind: "oidc-callback",
  });
  assert.deepEqual(authGatewayRoute(AUTH_OIDC_AUTHORIZE_PATH), {
    kind: "oidc-authorize",
  });
  assert.equal(authGatewayRoute("/_auth/oidc/org_1/authorize"), null);
  assert.equal(authGatewayRoute("/_auth/oidc/../authorize"), null);
});

// ---------------------------------------------------------------------------
// Public runtime: zero internal identifiers and same-origin gateways.

test("public reader HTML carries no Site id or Core base URL", async () => {
  const home = await httpRequest(rendererPort, "/s/help/en/v1/guide", {
    host: "help.example.test",
  });
  assert.equal(home.status, 200);
  const html = home.body.toString("utf8");
  assert.ok(html.includes("/s/help/_gateway/analytics"), "analytics endpoint");
  assert.ok(!html.includes("siteId"), "no siteId in HTML");
  assert.ok(!html.includes("coreBaseUrl"), "no coreBaseUrl in HTML");
  assert.ok(!html.includes(PUBLIC_SITE_ID), "no internal Site id in HTML");
  assert.ok(!html.includes(PUBLIC_PUBLICATION_ID), "no publication id in HTML");

  const search = await httpRequest(rendererPort, "/s/help/search", {
    host: "help.example.test",
  });
  assert.equal(search.status, 200);
  const searchHtml = search.body.toString("utf8");
  assert.ok(searchHtml.includes("/s/help/_gateway/search"));
  assert.ok(!searchHtml.includes("siteId"));
  assert.ok(!searchHtml.includes("coreBaseUrl"));
  assert.ok(!searchHtml.includes(PUBLIC_SITE_ID));

  // Developer Portal surface: the API reference uses the same reader shell.
  const api = await httpRequest(rendererPort, "/s/help/en/v1/api-users", {
    host: "help.example.test",
  });
  assert.equal(api.status, 200);
  const apiHtml = api.body.toString("utf8");
  assert.ok(!apiHtml.includes("siteId"), "API page has no siteId");
  assert.ok(!apiHtml.includes("coreBaseUrl"), "API page has no coreBaseUrl");
  assert.ok(
    !apiHtml.includes(PUBLIC_SITE_ID),
    "API page has no internal Site id",
  );
});

test("public search gateway ignores credentials and keeps Core status/type", async () => {
  const before = capturedTo(`/public/sites/${PUBLIC_SITE_ID}/search`).length;
  const result = await httpRequest(
    rendererPort,
    "/s/help/_gateway/search?q=Guide&offset=0&limit=10",
    {
      host: "help.example.test",
      headers: { cookie: "docfabric_session=should-not-be-forwarded" },
    },
  );
  assert.equal(result.status, 200);
  assert.equal(headerOf(result, "cache-control")[0], "no-store");
  assert.equal(headerOf(result, "vary").length, 0);
  assert.match(headerOf(result, "content-type")[0], /application\/json/);
  const forwarded = capturedTo(`/public/sites/${PUBLIC_SITE_ID}/search`).at(-1);
  assert.equal(
    capturedTo(`/public/sites/${PUBLIC_SITE_ID}/search`).length,
    before + 1,
  );
  assert.equal(
    forwarded?.headers.cookie,
    undefined,
    "public gateway drops cookies",
  );
  assert.equal(forwarded?.headers.authorization, undefined);
});

test("public analytics gateway proxies page-view and feedback", async () => {
  const view = await httpRequest(
    rendererPort,
    "/s/help/_gateway/analytics/page-views",
    {
      host: "help.example.test",
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "docfabric_session=x",
      },
      body: JSON.stringify({
        route: "/en/v1/guide",
        anonymousSessionId: "0123456789abcdef0123456789abcdef",
      }),
    },
  );
  assert.equal(view.status, 204);
  assert.equal(view.body.length, 0);
  const forwarded = capturedTo(
    `/public/sites/${PUBLIC_SITE_ID}/analytics/page-views`,
  ).at(-1);
  assert.equal(forwarded?.headers.cookie, undefined);
  assert.equal(
    forwarded?.body,
    JSON.stringify({
      route: "/en/v1/guide",
      anonymousSessionId: "0123456789abcdef0123456789abcdef",
    }),
  );

  const feedback = await httpRequest(
    rendererPort,
    "/s/help/_gateway/analytics/feedback?route=%2Fen%2Fv1%2Fguide",
    { host: "help.example.test" },
  );
  assert.equal(feedback.status, 200);
  assert.match(headerOf(feedback, "content-type")[0], /application\/json/);
  assert.equal(headerOf(feedback, "cache-control")[0], "no-store");
});

// ---------------------------------------------------------------------------
// Restricted runtime: 401 dual login, local accounts and multi-Organization.

test("restricted 401 page has dual login and leaks no Site content", async () => {
  const result = await httpRequest(rendererPort, "/s/secret/en/v1/guide", {
    host: "secret.example.test",
  });
  assert.equal(result.status, 401);
  const html = result.body.toString("utf8");
  assert.ok(html.includes("/s/secret/_auth/login"));
  assert.ok(
    html.includes(
      "/s/secret/_auth/oidc/authorize?returnTo=%2Fs%2Fsecret%2Fen%2Fv1%2Fguide",
    ),
  );
  assert.ok(!html.includes("org_1"), "401 HTML must not leak organizationId");
  assert.ok(!html.includes("/_auth/oidc/org_1/authorize"));
  assert.ok(html.includes("用户名或邮箱"));
  assert.ok(!html.includes("Secret Site"));
  assert.ok(!html.includes(RESTRICTED_SITE_ID));
  assert.ok(!html.includes("Secret Guide"));
  assert.ok(!html.includes("siteId"));
  assert.ok(!html.includes("coreBaseUrl"));
  assert.equal(headerOf(result, "cache-control")[0], "no-store, private");
  // Same-origin (not no-referrer): Chromium would otherwise send Origin:null
  // on the local-account form POST and Astro's checkOrigin would reject it.
  assert.equal(headerOf(result, "referrer-policy")[0], "same-origin");
});

test("restricted 403 stays a generic denial without login or Site content", async () => {
  const result = await httpRequest(rendererPort, "/s/secret/en/v1/guide", {
    host: "secret.example.test",
    headers: { cookie: "docfabric_session=forbidden-user" },
  });
  assert.equal(result.status, 403);
  const html = result.body.toString("utf8");
  assert.ok(!html.includes("Secret Site"));
  assert.ok(!html.includes(RESTRICTED_SITE_ID));
  assert.ok(!html.includes("Secret Guide"));
  assert.ok(!html.includes("/s/secret/_auth/login"));
  assert.ok(!html.includes("siteId"));
  assert.ok(!html.includes("coreBaseUrl"));
  assert.equal(headerOf(result, "cache-control")[0], "no-store, private");
});

test("local login returns a Site cookie and the original restricted page", async () => {
  const login = await httpRequest(rendererPort, "/s/secret/_auth/login", {
    host: "secret.example.test",
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "http://secret.example.test",
      "sec-fetch-site": "same-origin",
    },
    body: new URLSearchParams({
      identifier: "alice",
      password: "correct",
      returnTo: "/s/secret/en/v1/guide",
    }).toString(),
  });
  assert.equal(login.status, 303);
  assert.equal(headerOf(login, "location")[0], "/s/secret/en/v1/guide");
  const cookie = headerOf(login, "set-cookie")[0];
  assert.match(cookie, /^docfabric_session=/);
  assert.match(cookie, /Path=\/s\/secret/);
  assert.ok(!cookie.includes("Domain"));
  assert.equal(headerOf(login, "cache-control")[0], "no-store");

  const authRequest = capturedTo("/api/v1/auth/login").at(-1);
  assert.equal(authRequest?.headers.host, "secret.example.test");
  assert.equal(
    authRequest?.headers.origin,
    undefined,
    "the Renderer validates the Origin itself and forwards no console origin",
  );
  assert.deepEqual(JSON.parse(authRequest?.body ?? "{}"), {
    username: "alice",
    password: "correct",
    organizationId: "org_1",
  });

  const token = cookie.split(";")[0];
  const page = await httpRequest(rendererPort, "/s/secret/en/v1/guide", {
    host: "secret.example.test",
    headers: { cookie: token },
  });
  assert.equal(page.status, 200);
  assert.match(headerOf(page, "cache-control")[0], /no-store, private/);
  assert.equal(headerOf(page, "vary")[0], "Cookie, Authorization");
  const html = page.body.toString("utf8");
  assert.ok(html.includes("/s/secret/_gateway/analytics"));
  assert.ok(!html.includes(RESTRICTED_SITE_ID));
});

test("restricted search gateway forwards the reader credential", async () => {
  const result = await httpRequest(
    rendererPort,
    "/s/secret/_gateway/search?q=Secret",
    {
      host: "secret.example.test",
      headers: { cookie: "docfabric_session=" + "e".repeat(56) },
    },
  );
  assert.equal(result.status, 200);
  const forwarded = capturedTo(`/public/sites/${RESTRICTED_SITE_ID}/search`).at(
    -1,
  );
  assert.match(forwarded?.headers.cookie ?? "", /docfabric_session=/);
  assert.equal(headerOf(result, "vary")[0], "Cookie, Authorization");
  assert.equal(headerOf(result, "cache-control")[0], "no-store");
});

test("login rejects external and protocol-relative returnTo", async () => {
  const before = capturedTo("/api/v1/auth/login").length;
  for (const returnTo of [
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example",
  ]) {
    const result = await httpRequest(rendererPort, "/s/secret/_auth/login", {
      host: "secret.example.test",
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "http://secret.example.test",
      },
      body: new URLSearchParams({
        identifier: "alice",
        password: "correct",
        returnTo,
      }).toString(),
    });
    assert.equal(result.status, 400, returnTo);
    assert.equal(headerOf(result, "location").length, 0, "no redirect");
    assert.match(result.body.toString("utf8"), /登录返回地址无效/);
  }
  assert.equal(capturedTo("/api/v1/auth/login").length, before);
});

test("cross-site login attempts are refused before Core", async () => {
  const before = capturedTo("/api/v1/auth/login").length;
  const result = await httpRequest(rendererPort, "/s/secret/_auth/login", {
    host: "secret.example.test",
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
    },
    body: new URLSearchParams({
      identifier: "alice",
      password: "correct",
      returnTo: "/s/secret/en/v1/guide",
    }).toString(),
  });
  // Astro's checkOrigin rejects a cross-site form before any middleware; the
  // gateway's own same-origin admission is covered by the pure test below.
  assert.equal(result.status, 403);
  assert.equal(headerOf(result, "location").length, 0);
  assert.equal(capturedTo("/api/v1/auth/login").length, before);
});

test("multi-Organization login scopes selection to current Site organization and rejects cross-org attempts", async () => {
  const first = await httpRequest(rendererPort, "/s/secret/_auth/login", {
    host: "secret.example.test",
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: "http://secret.example.test",
    },
    body: new URLSearchParams({
      identifier: "multi",
      password: "correct",
      returnTo: "/s/secret/en/v1/guide",
    }).toString(),
  });
  assert.equal(first.status, 200);
  const html = first.body.toString("utf8");
  assert.ok(html.includes("Alpha Org"));
  assert.ok(
    !html.includes("Beta Org"),
    "cross-organization name must not leak",
  );
  assert.ok(!html.includes("Secret Site"));
  assert.ok(!html.includes(RESTRICTED_SITE_ID));
  assert.ok(html.includes("/s/secret/_auth/login/organization"));
  assert.ok(html.includes('name="selectionToken"'));

  // Cross-organization login/selection must be refused before reaching Core.
  const beforeLoginCalls = capturedTo("/api/v1/auth/login").length;
  const crossPassword = await httpRequest(
    rendererPort,
    "/s/secret/_auth/login",
    {
      host: "secret.example.test",
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "http://secret.example.test",
      },
      body: new URLSearchParams({
        identifier: "alice",
        password: "correct",
        organizationId: "org_2",
        returnTo: "/s/secret/en/v1/guide",
      }).toString(),
    },
  );
  assert.equal(crossPassword.status, 403);
  assert.equal(capturedTo("/api/v1/auth/login").length, beforeLoginCalls);

  const beforeSelectCalls = capturedTo(
    "/api/v1/auth/login/organization",
  ).length;
  const crossSelect = await httpRequest(
    rendererPort,
    "/s/secret/_auth/login/organization",
    {
      host: "secret.example.test",
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "http://secret.example.test",
      },
      body: new URLSearchParams({
        selectionToken: "sel_" + "b".repeat(20),
        organizationId: "org_2",
        returnTo: "/s/secret/en/v1/guide",
      }).toString(),
    },
  );
  assert.equal(crossSelect.status, 403);
  assert.equal(
    capturedTo("/api/v1/auth/login/organization").length,
    beforeSelectCalls,
  );

  const second = await httpRequest(
    rendererPort,
    "/s/secret/_auth/login/organization",
    {
      host: "secret.example.test",
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "http://secret.example.test",
      },
      body: new URLSearchParams({
        selectionToken: "sel_" + "b".repeat(20),
        organizationId: "org_1",
        returnTo: "/s/secret/en/v1/guide",
      }).toString(),
    },
  );
  assert.equal(second.status, 303);
  assert.equal(headerOf(second, "location")[0], "/s/secret/en/v1/guide");
  assert.match(headerOf(second, "set-cookie")[0], /Path=\/s\/secret/);
});

test("OIDC authorize and callback stay on the Site origin and block cross-org probing", async () => {
  // Legacy /_auth/oidc/<orgId>/authorize path must be 404.
  const legacyAuthorize = await httpRequest(
    rendererPort,
    "/s/secret/_auth/oidc/org_1/authorize?returnTo=%2Fs%2Fsecret%2Fen%2Fv1%2Fguide",
    { host: "secret.example.test" },
  );
  assert.equal(legacyAuthorize.status, 404);

  // Supplying organizationId query parameter must be rejected.
  const beforeOidcCalls = capturedTo(
    "/api/v1/auth/oidc/org_1/authorize",
  ).length;
  const probeAuthorize = await httpRequest(
    rendererPort,
    "/s/secret/_auth/oidc/authorize?organizationId=org_2&returnTo=%2Fs%2Fsecret%2Fen%2Fv1%2Fguide",
    { host: "secret.example.test" },
  );
  assert.equal(probeAuthorize.status, 400);
  assert.equal(
    capturedTo("/api/v1/auth/oidc/org_1/authorize").length,
    beforeOidcCalls,
  );

  const authorize = await httpRequest(
    rendererPort,
    "/s/secret/_auth/oidc/authorize?returnTo=%2Fs%2Fsecret%2Fen%2Fv1%2Fguide",
    { host: "secret.example.test" },
  );
  assert.equal(authorize.status, 303);
  assert.equal(
    headerOf(authorize, "location")[0],
    "https://idp.example.test/authorize?state=state-1",
  );
  const forwarded = capturedTo("/api/v1/auth/oidc/org_1/authorize").at(-1);
  const returnTo = new URL(
    forwarded?.path ?? "",
    "http://core.example.test",
  ).searchParams.get("returnTo");
  assert.ok(
    returnTo?.startsWith("http://secret.example.test/"),
    "Core receives an absolute Site returnTo",
  );
  assert.ok(returnTo?.endsWith("/s/secret/en/v1/guide"));

  const callback = await httpRequest(
    rendererPort,
    "/s/secret/_auth/oidc/callback?code=code-1&state=state-1",
    { host: "secret.example.test" },
  );
  assert.equal(callback.status, 303);
  assert.equal(
    headerOf(callback, "location")[0],
    "http://secret.example.test/s/secret/en/v1/guide",
  );
  assert.match(headerOf(callback, "set-cookie")[0], /Path=\/s\/secret/);
});

test("chunked oversized auth and analytics bodies return 413 without full buffering, and XFF is sanitized", async () => {
  const sendChunked = (requestPath: string, totalBytes: number, host: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: rendererPort,
          path: requestPath,
          method: "POST",
          headers: {
            host,
            origin: `http://${host}`,
            "content-type": "application/x-www-form-urlencoded",
            "transfer-encoding": "chunked",
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      const chunk = Buffer.alloc(4096, "a");
      let sent = 0;
      while (sent < totalBytes) {
        req.write(chunk);
        sent += chunk.length;
      }
      req.end();
    });

  const oversizedAuth = await sendChunked(
    "/s/secret/_auth/login",
    20 * 1024,
    "secret.example.test",
  );
  assert.equal(oversizedAuth.status, 413);

  const oversizedAnalytics = await sendChunked(
    "/s/help/_gateway/analytics/page-views",
    20 * 1024,
    "help.example.test",
  );
  assert.equal(oversizedAnalytics.status, 413);

  // Unconfigured DOCFABRIC_TRUSTED_PROXIES strips spoofed x-forwarded-for completely
  // (preventing Astro Node adapter's clientAddress XFF poisoning from propagating).
  const spoofReq = new Request("https://docs.example.test/_gateway/ai/ask", {
    method: "POST",
    headers: { "x-forwarded-for": "1.2.3.4, 5.6.7.8" },
  });
  assert.equal(resolveForwardedClientIp(spoofReq, "1.2.3.4", {}), null);
  assert.equal(resolveForwardedClientIp(spoofReq, null, {}), null);
  const directReq = new Request("https://docs.example.test/_gateway/ai/ask", {
    method: "POST",
  });
  assert.equal(
    resolveForwardedClientIp(directReq, "198.51.100.9", {}),
    "198.51.100.9",
  );

  // Trusted proxy parses right-most non-proxy hop.
  assert.equal(
    resolveForwardedClientIp(spoofReq, "10.0.0.5", {
      DOCFABRIC_TRUSTED_PROXIES: "10.0.0.0/8",
    }),
    "5.6.7.8",
  );

  // Direct handler rejects cross-org loginPageHtml leakage even on missing org.
  const resp = await handleAuthGateway(
    {
      coreBaseUrl: "http://core.example.test/api/v1",
      siteId: RESTRICTED_SITE_ID,
      accessMode: "restricted",
      mountPrefix: "/s/secret",
      organizationId: "org_1",
      requestUrl: new URL(
        "http://secret.example.test/s/secret/_auth/oidc/authorize?returnTo=%2Fs%2Fsecret%2Fen%2Fv1%2Fguide",
      ),
      request: new Request(
        "http://secret.example.test/s/secret/_auth/oidc/authorize?returnTo=%2Fs%2Fsecret%2Fen%2Fv1%2Fguide",
      ),
    },
    AUTH_OIDC_AUTHORIZE_PATH,
  );
  assert.equal(resp.status, 503);
});

test("logout clears the Site-scoped session cookie", async () => {
  const result = await httpRequest(rendererPort, "/s/secret/_auth/logout", {
    host: "secret.example.test",
    method: "POST",
    headers: {
      cookie: "docfabric_session=" + "f".repeat(56),
      origin: "http://secret.example.test",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "",
  });
  assert.equal(result.status, 204);
  assert.match(headerOf(result, "set-cookie")[0], /Path=\/s\/secret/);
  assert.match(headerOf(result, "set-cookie")[0], /Max-Age=0/);
});
