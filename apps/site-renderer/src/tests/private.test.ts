// P7-T004 unit tests: private SSR access helpers and generic denial pages.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import {
  PrivateAccessError,
  checkPrivateEnvelope,
  denialHtml,
  fetchPrivateAnalytics,
  fetchPrivatePayload,
  fetchPrivatePublication,
  fetchPrivateResource,
  fetchPrivateSearch,
  isPrivateAnalyticsPath,
  isPrivateMode,
  isPrivateSearchPath,
  loginUrl,
  privateReaderConfig,
  privateReaderSource,
  privateResponseHeaders,
  publicationResourcePath,
  readerCredentialHeaders,
  type PublicationEnvelope,
} from "../lib/private.ts";

const manifest = {
  schema: "publication",
  version: 1,
  publicationId: "pub-1",
  site: {
    siteId: "site-1",
    name: "Secret Site",
    access: { mode: "restricted" },
  },
  locales: { default: "en", targets: ["en"], resolution: [] },
  documents: [
    {
      documentId: "doc-1",
      title: "Secret Guide",
      route: "/secret/guide",
      revision: 1,
      locale: { target: "en", actual: "en", fallback: false },
      audience: "Internal",
      body: { schema: "kdoc", version: 1, type: "document", content: [] },
    },
  ],
  snippets: [],
  assets: [],
  faqs: [],
  apis: [],
};

const envelope: PublicationEnvelope = {
  siteId: "site-1",
  publicationId: "pub-1",
  buildId: "build-1",
  manifest: manifest as unknown as PublicationEnvelope["manifest"],
  effectiveTheme: {
    tokens: {},
    modes: {},
  } as unknown as PublicationEnvelope["effectiveTheme"],
};

const config = {
  siteId: "site-1",
  coreBaseUrl: "https://core.example",
  organizationId: "org-1",
  publicUrl: "https://reader.example",
};

test("private mode is opt-in and requires Site/Core configuration", () => {
  assert.equal(isPrivateMode({} as NodeJS.ProcessEnv), false);
  assert.equal(
    isPrivateMode({ DOCFABRIC_SITE_MODE: "private" } as NodeJS.ProcessEnv),
    true,
  );
  assert.equal(privateReaderConfig({} as NodeJS.ProcessEnv), null);
  assert.throws(() =>
    privateReaderConfig({
      DOCFABRIC_SITE_MODE: "private",
      DOCFABRIC_SITE_ID: "site-1",
    } as NodeJS.ProcessEnv),
  );
  assert.deepEqual(
    privateReaderConfig({
      DOCFABRIC_SITE_MODE: "private",
      DOCFABRIC_SITE_ID: "site-1",
      DOCFABRIC_CORE_URL: "https://core.example/",
      DOCFABRIC_ORGANIZATION_ID: "org-1",
    } as NodeJS.ProcessEnv),
    { ...config, publicUrl: null },
  );
});

test("restricted and public heads validate, mismatched private heads do not", () => {
  assert.equal(checkPrivateEnvelope(config, envelope), "restricted");
  const publicHead = {
    ...envelope,
    manifest: {
      ...manifest,
      site: { ...manifest.site, access: { mode: "public" } },
    },
  } as unknown as PublicationEnvelope;
  assert.equal(checkPrivateEnvelope(config, publicHead), "public");
  assert.throws(() =>
    checkPrivateEnvelope({ ...config, siteId: "site-2" }, envelope),
  );
  assert.throws(() =>
    checkPrivateEnvelope(config, {
      ...envelope,
      publicationId: "pub-2",
    }),
  );
  assert.throws(() =>
    checkPrivateEnvelope(config, {
      ...envelope,
      manifest: {
        ...manifest,
        site: { ...manifest.site, access: { mode: "hidden" } },
      },
    } as unknown as PublicationEnvelope),
  );
});

test("denial pages are generic and only 401 may offer an SSO entry", () => {
  const forbidden = denialHtml(
    403,
    config,
    "https://reader.example/secret/guide",
  );
  assert.match(forbidden, /无法访问此站点/);
  for (const leak of [
    "Secret Site",
    "Secret Guide",
    "/secret/guide",
    "Internal",
    "articles",
  ]) {
    assert.equal(forbidden.includes(leak), false, `403 leaked ${leak}`);
  }
  const login = denialHtml(401, config, "https://reader.example/secret/guide");
  assert.match(login, /需要登录/);
  assert.match(
    login,
    /href="\/_auth\/oidc\/authorize\?returnTo=%2Fsecret%2Fguide"/,
  );
  assert.equal(
    login.includes("org-1"),
    false,
    "401 HTML must not leak organizationId",
  );
  assert.equal(
    login.includes("core.example"),
    false,
    "401 HTML must not leak coreBaseUrl",
  );
  assert.equal(
    loginUrl(config, "https://reader.example/secret/guide"),
    "/_auth/oidc/authorize?returnTo=%2Fsecret%2Fguide",
  );
  assert.equal(
    loginUrl(config, "/s/secret/guide", "/s/secret"),
    "/s/secret/_auth/oidc/authorize?returnTo=%2Fs%2Fsecret%2Fguide",
  );
  const anonymous = denialHtml(401, { ...config, organizationId: null }, "/x");
  assert.equal(anonymous.includes("<a href="), false);
  // Unknown statuses fail closed to the generic unavailable page.
  assert.match(denialHtml(500, config, "/x"), /站点暂时不可用/);
});

test("private responses are uncacheable and vary by credential", () => {
  assert.deepEqual(privateResponseHeaders(), {
    "cache-control": "no-store, private",
    vary: "Cookie, Authorization",
    "x-content-type-options": "nosniff",
  });
});

test("reader credentials are forwarded, never minted", () => {
  const request = new Request("https://reader.example/doc", {
    headers: { cookie: "docfabric_session=abc", authorization: "Bearer t" },
  });
  assert.deepEqual(readerCredentialHeaders(request), {
    accept: "application/json",
    cookie: "docfabric_session=abc",
    authorization: "Bearer t",
  });
  assert.deepEqual(
    readerCredentialHeaders(new Request("https://reader.example/doc")),
    { accept: "application/json" },
  );
});

test("Core denials map to contract statuses and success builds a private source", async () => {
  const seen: Array<{ url: string; cookie?: string }> = [];
  const fakeFetch = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    seen.push({
      url: String(url),
      cookie: (init?.headers as Record<string, string>)?.cookie,
    });
    return new Response(JSON.stringify(envelope), { status: 200 });
  }) as typeof fetch;
  const loaded = await fetchPrivatePublication(
    config,
    { cookie: "docfabric_session=abc" },
    fakeFetch,
  );
  assert.equal(loaded.publicationId, "pub-1");
  assert.equal(
    seen[0].url,
    "https://core.example/public/sites/site-1/publication",
  );
  assert.equal(seen[0].cookie, "docfabric_session=abc");

  for (const [status, expected] of [
    [401, 401],
    [403, 403],
    [404, 404],
    [500, 503],
  ]) {
    const deny = (async () => new Response("", { status })) as typeof fetch;
    await assert.rejects(
      fetchPrivatePublication(config, {}, deny),
      (error) =>
        error instanceof PrivateAccessError && error.status === expected,
    );
  }

  const source = privateReaderSource(loaded, new Map());
  assert.equal(source.mode, "private");
  assert.equal(source.assetPrefix, "/publication/");
  assert.equal(source.publicationId, "pub-1");
});

test("private search proxy is same-origin and forwards only reader credentials", async () => {
  assert.equal(
    isPrivateSearchPath("/api/v1/public/sites/site-1/search", "site-1"),
    true,
  );
  assert.equal(
    isPrivateSearchPath("/api/v1/public/sites/site-2/search", "site-1"),
    false,
  );
  assert.equal(
    isPrivateSearchPath("/api/v1/public/sites/site-1/search/extra", "site-1"),
    false,
  );
  const seen: Array<{ url: string; headers?: Record<string, string> }> = [];
  const fakeFetch = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    seen.push({
      url: String(url),
      headers: init?.headers as Record<string, string>,
    });
    return new Response(JSON.stringify({ code: "FORBIDDEN" }), {
      status: 403,
      headers: { "content-type": "application/problem+json" },
    });
  }) as typeof fetch;
  const result = await fetchPrivateSearch(
    config,
    { accept: "application/json", cookie: "docfabric_session=abc" },
    "?q=guide",
    fakeFetch,
  );
  assert.equal(result.status, 403);
  assert.equal(result.mediaType, "application/problem+json");
  assert.equal(
    seen[0].url,
    "https://core.example/public/sites/site-1/search?q=guide",
  );
  assert.equal(
    seen[0].headers?.cookie,
    "docfabric_session=abc",
    "the reader credential is forwarded, never minted",
  );
});

test("pinned payloads are digest-verified before rendering", async () => {
  const bytes = Buffer.from('{"items":[]}');
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const good = (async () =>
    new Response(
      JSON.stringify({
        sha256,
        mediaType: "application/json",
        content: bytes.toString("base64"),
      }),
      { status: 200 },
    )) as typeof fetch;
  const payload = await fetchPrivatePayload(
    config,
    {},
    { path: "faq/one.json", sha256 },
    good,
  );
  assert.deepEqual(payload, bytes);
  const bad = (async () =>
    new Response(
      JSON.stringify({
        sha256: "0".repeat(64),
        mediaType: "application/json",
        content: bytes.toString("base64"),
      }),
      { status: 200 },
    )) as typeof fetch;
  await assert.rejects(
    fetchPrivatePayload(config, {}, { path: "faq/one.json", sha256 }, bad),
    (error) => error instanceof PrivateAccessError && error.status === 503,
  );
});

test("publication resources only accept manifest-shaped paths", () => {
  assert.equal(
    publicationResourcePath("/publication/assets/asset-1/v1.png"),
    "assets/asset-1/v1.png",
  );
  assert.equal(publicationResourcePath("/publication/"), null);
  assert.equal(publicationResourcePath("/publication/../secret"), null);
  assert.equal(publicationResourcePath("/publication/assets/a/plain"), null);
  assert.equal(publicationResourcePath("/other/assets/a/v1.png"), null);
});

test("resource proxy verifies bytes and maps denials without content", async () => {
  const bytes = Buffer.from("png-bytes");
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const good = (async () =>
    new Response(
      JSON.stringify({
        sha256,
        mediaType: "image/png",
        content: bytes.toString("base64"),
      }),
      { status: 200 },
    )) as typeof fetch;
  const resource = await fetchPrivateResource(
    config,
    {},
    "assets/asset-1/v1.png",
    good,
  );
  assert.equal(resource.status, 200);
  assert.equal(resource.mediaType, "image/png");
  assert.deepEqual(resource.bytes, bytes);
  const denied = (async () =>
    new Response("", { status: 403 })) as typeof fetch;
  const result = await fetchPrivateResource(
    config,
    {},
    "assets/a/v1.png",
    denied,
  );
  assert.deepEqual(result, {
    status: 403,
    mediaType: "",
    bytes: Buffer.alloc(0),
  });
});

test("analytics proxy forwards the exact method, body, query and credential", async () => {
  assert.equal(
    isPrivateAnalyticsPath(
      "/api/v1/public/sites/site-1/analytics/page-views",
      "site-1",
    ),
    true,
  );
  assert.equal(
    isPrivateAnalyticsPath(
      "/api/v1/public/sites/site-1/analytics/feedback",
      "site-1",
    ),
    true,
  );
  assert.equal(
    isPrivateAnalyticsPath(
      "/api/v1/public/sites/site-2/analytics/feedback",
      "site-1",
    ),
    false,
  );
  assert.equal(
    isPrivateAnalyticsPath("/api/v1/public/sites/site-1/search", "site-1"),
    false,
  );

  const captured: Array<{ url: string; init: RequestInit }> = [];
  const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({ url: String(input), init: init ?? {} });
    return new Response(
      JSON.stringify({
        route: "/secret/guide",
        helpfulVotes: 1,
        totalVotes: 2,
        helpfulRate: 0.5,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  const request = new Request(
    "https://reader.example/api/v1/public/sites/site-1/analytics/feedback?route=%2Fsecret%2Fguide",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: "docfabric_session=reader-session",
        authorization: "Bearer reader-token",
      },
      body: JSON.stringify({
        route: "/secret/guide",
        vote: "helpful",
        anonymousSessionId: "0123456789abcdef0123456789abcdef",
      }),
    },
  );
  const result = await fetchPrivateAnalytics(
    config,
    {
      accept: "application/json",
      cookie: "docfabric_session=reader-session",
      authorization: "Bearer reader-token",
    },
    request,
    fake,
  );
  assert.equal(result.status, 200);
  assert.equal(result.mediaType, "application/json");
  assert.equal(captured.length, 1);
  const seen = captured[0]!;
  assert.equal(
    seen.url,
    "https://core.example/public/sites/site-1/analytics/feedback?route=%2Fsecret%2Fguide",
  );
  assert.equal(seen.init.method, "POST");
  const headers = new Headers(seen.init.headers);
  assert.equal(headers.get("cookie"), "docfabric_session=reader-session");
  assert.equal(headers.get("authorization"), "Bearer reader-token");
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(
    seen.init.body,
    JSON.stringify({
      route: "/secret/guide",
      vote: "helpful",
      anonymousSessionId: "0123456789abcdef0123456789abcdef",
    }),
  );

  const pageView = new Request(
    "https://reader.example/api/v1/public/sites/site-1/analytics/page-views",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        route: "/secret/guide",
        anonymousSessionId: "0123456789abcdef0123456789abcdef",
      }),
    },
  );
  const noContent = (async () =>
    new Response(null, { status: 204 })) as typeof fetch;
  const accepted = await fetchPrivateAnalytics(config, {}, pageView, noContent);
  assert.deepEqual(accepted, {
    status: 204,
    mediaType: "",
    bytes: Buffer.alloc(0),
  });

  // P8-R2 P1: fetchPrivateAnalytics enforces 16 KiB streaming body ceiling
  // (including chunked requests without Content-Length).
  let upstreamCalled = false;
  const oversizedChunked = new Request(
    "https://reader.example/api/v1/public/sites/site-1/analytics/page-views",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(10 * 1024).fill(97));
          controller.enqueue(new Uint8Array(10 * 1024).fill(98));
          controller.close();
        },
      }),
      duplex: "half",
    } as RequestInit,
  );
  const rejected = await fetchPrivateAnalytics(
    config,
    {},
    oversizedChunked,
    (async () => {
      upstreamCalled = true;
      return new Response(null, { status: 204 });
    }) as typeof fetch,
  );
  assert.equal(rejected.status, 413);
  assert.equal(upstreamCalled, false);
});
