// Candidate #4 unit matrix tests: consolidated ReaderRequestPipeline routing
// precedence, restricted fail-closed headers, Leak 1/2/3 security & ETag fixes,
// PrivateAccessError catch-all boundary, and unified MCP error mapping.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import type { PublicationManifest, RuntimeSiteDistribution } from "../types";
import {
  DEFAULT_SITE_DISTRIBUTION,
  publicPageHeaders,
  type MaterializedPublication,
  type RuntimeEntrypoint,
} from "../lib/multiSiteCache.ts";
import {
  PrivateAccessError,
  type PrivateReaderConfig,
  type PublicationEnvelope,
} from "../lib/private.ts";
import { ReaderMcpHttpError } from "../lib/readerMcp.ts";
import {
  ReaderRequestPipeline,
  mapPrivateAccessErrorToMcpError,
  publicPageVariant,
  type ReaderPipelineAdapter,
  type ReaderPipelineLocals,
  type ReaderPipelineRequest,
  type ResolvedReaderSite,
} from "../lib/readerPipeline.ts";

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

const ASSET_BYTES = Buffer.from("png-bytes");
const ASSET_SHA = crypto.createHash("sha256").update(ASSET_BYTES).digest("hex");

function makeManifest(
  siteId: string,
  publicationId: string,
  accessMode: "public" | "restricted" = "public",
): PublicationManifest {
  return {
    schema: "publication",
    version: 1,
    publicationId,
    site: {
      siteId,
      projectId: "prj_1",
      name: "Docs Portal",
      access: { mode: accessMode },
    },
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
        audience: accessMode === "restricted" ? "Restricted" : "Public",
        title: "Guide",
        route: "/en/v1/guide",
        body: { schema: "kdoc", version: 1, type: "document", content: [] },
        bindings: { assets: [], snippets: [], documents: [], apis: [] },
      },
    ],
    snippets: [],
    faqs: [],
    apis: [],
    assets: [
      {
        assetId: "ast_1",
        version: 1,
        resource: {
          path: "assets/ast_1/v1.png",
          sha256: ASSET_SHA,
          mediaType: "image/png",
        },
        defaultAltText: "logo",
      },
    ],
    resolution: { hidden: [], archivedSpaces: [] },
  };
}

function makeEntrypoint(
  overrides: Partial<RuntimeEntrypoint> = {},
): RuntimeEntrypoint {
  return {
    entrypointId: "ept_1",
    siteId: "site_1",
    organizationId: "org_1",
    mountPrefix: "/s/docs",
    servingState: "serving",
    accessMode: "public",
    activePublicationId: "pub_1",
    activeBuildId: "bld_1",
    canonicalBaseUrl: "https://docs.example.test/s/docs",
    readerQaEnabled: false,
    distribution: { ...DEFAULT_SITE_DISTRIBUTION },
    redirect: null,
    ...overrides,
  };
}

function makeSite(
  overrides: Partial<ResolvedReaderSite> = {},
): ResolvedReaderSite {
  const accessMode = overrides.accessMode ?? "public";
  const entrypoint =
    overrides.entrypoint ??
    makeEntrypoint({
      siteId: overrides.siteId ?? "site_1",
      mountPrefix: overrides.mountPrefix ?? "/s/docs",
      accessMode,
      canonicalBaseUrl:
        overrides.canonicalBaseUrl ?? "https://docs.example.test/s/docs",
      distribution: overrides.distribution ?? { ...DEFAULT_SITE_DISTRIBUTION },
      redirect: overrides.redirect ?? null,
    });
  const privateConfig: PrivateReaderConfig | null =
    overrides.privateConfig !== undefined
      ? overrides.privateConfig
      : accessMode === "restricted"
        ? {
            siteId: entrypoint.siteId,
            coreBaseUrl: "http://core.internal/api/v1",
            organizationId: entrypoint.organizationId,
            publicUrl: entrypoint.canonicalBaseUrl,
          }
        : null;

  return {
    mode: "multi-site",
    siteId: entrypoint.siteId,
    organizationId: entrypoint.organizationId,
    mountPrefix: entrypoint.mountPrefix,
    innerPath: "/en/v1/guide",
    accessMode,
    coreBaseUrl: "http://core.internal/api/v1",
    canonicalBaseUrl: entrypoint.canonicalBaseUrl,
    readerQaEnabled: entrypoint.readerQaEnabled,
    distribution: (overrides.distribution ??
      entrypoint.distribution ??
      DEFAULT_SITE_DISTRIBUTION) as RuntimeSiteDistribution,
    activePublicationId: entrypoint.activePublicationId,
    activeBuildId: entrypoint.activeBuildId,
    redirect: entrypoint.redirect ?? null,
    privateConfig,
    entrypoint,
    ...overrides,
  };
}

function makeRequestContext(options: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  locals?: ReaderPipelineLocals;
  next?: (rewriteTarget?: string) => Promise<Response>;
}): ReaderPipelineRequest {
  const method = options.method ?? "GET";
  const url = new URL(options.url);
  const request = new Request(url, {
    method,
    headers: options.headers,
  });
  return {
    request,
    url,
    clientAddress: "127.0.0.1",
    locals: options.locals ?? {},
    next:
      options.next ??
      (async () =>
        new Response("<html>ok</html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        })),
  };
}

function makeAdapter(
  site: ResolvedReaderSite,
  overrides: Partial<ReaderPipelineAdapter> = {},
): ReaderPipelineAdapter {
  const manifest = makeManifest(site.siteId, "pub_1", site.accessMode);
  const materialized: MaterializedPublication = {
    siteId: site.siteId,
    publicationId: "pub_1",
    buildId: "bld_1",
    manifest,
    effectiveTheme: THEME,
    payloads: new Map(),
    resources: new Map(),
    directory: "/tmp/unused",
  };
  const envelope: PublicationEnvelope = {
    siteId: site.siteId,
    publicationId: "pub_1",
    buildId: "bld_1",
    manifest,
    effectiveTheme: THEME,
  };
  return {
    mode: site.mode,
    rendererRevision: "rev-test",
    handleControl: async () => null,
    resolveSite: async (req) => {
      const stripped = site.mountPrefix
        ? req.url.pathname === site.mountPrefix
          ? "/"
          : req.url.pathname.startsWith(`${site.mountPrefix}/`)
            ? req.url.pathname.slice(site.mountPrefix.length)
            : "/"
        : req.url.pathname;
      return {
        matched: true,
        site: { ...site, innerPath: stripped },
      };
    },
    materializePublic: async () => materialized,
    servePublicAsset: async () =>
      new Response(ASSET_BYTES, {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    fetchRestrictedPublication: async () => envelope,
    fetchRestrictedPayloads: async () => new Map(),
    fetchRestrictedRoutePayloads: async () => new Map(),
    fetchRestrictedResource: async () => ({
      status: 200,
      mediaType: "image/png",
      bytes: ASSET_BYTES,
    }),
    fetchLegacySearch: async () => ({
      status: 200,
      mediaType: "application/json",
      bytes: Buffer.from("{}"),
    }),
    fetchLegacyAnalytics: async () => ({
      status: 204,
      mediaType: "",
      bytes: Buffer.alloc(0),
    }),
    privateConfigForSiteId: () => site.privateConfig,
    ...overrides,
  };
}

function assertRestrictedNoLeakHeaders(response: Response): void {
  assert.equal(response.headers.get("cache-control"), "no-store, private");
  assert.equal(response.headers.get("vary"), "Cookie, Authorization");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
}

test("Leak 1 fix: restricted /sitemap.xml emits 404 with private + noindex headers and empty HEAD body", async () => {
  let materializedCalls = 0;
  const site = makeSite({ accessMode: "restricted" });
  const pipeline = new ReaderRequestPipeline(
    makeAdapter(site, {
      materializePublic: async () => {
        materializedCalls += 1;
        throw new Error("must not materialize sitemap on restricted site");
      },
    }),
  );

  const getRes = await pipeline.handle(
    makeRequestContext({ url: "https://docs.example.test/s/docs/sitemap.xml" }),
  );
  assert.equal(getRes.status, 404);
  assertRestrictedNoLeakHeaders(getRes);
  assert.equal(materializedCalls, 0);

  const headRes = await pipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/sitemap.xml",
      method: "HEAD",
    }),
  );
  assert.equal(headRes.status, 404);
  assertRestrictedNoLeakHeaders(headRes);
  assert.equal(await headRes.text(), "");
});

test("Leak 2 fix: restricted /_pub/* validates buildId/resourcePath, emits private headers on 404, and catches upstream throws as 503", async () => {
  let resourceCalls = 0;
  const site = makeSite({ accessMode: "restricted", activeBuildId: "bld_1" });

  const invalidPipeline = new ReaderRequestPipeline(
    makeAdapter(site, {
      fetchRestrictedResource: async () => {
        resourceCalls += 1;
        return { status: 200, mediaType: "image/png", bytes: ASSET_BYTES };
      },
    }),
  );

  for (const badPath of [
    "/s/docs/_pub/!bad!/assets/ast_1/v1.png",
    "/s/docs/_pub/bld_1/../secret.txt",
    "/s/docs/_pub/bld_1/assets/noextension",
    "/s/docs/_pub/bld_other/assets/ast_1/v1.png",
  ]) {
    const res = await invalidPipeline.handle(
      makeRequestContext({ url: `https://docs.example.test${badPath}` }),
    );
    assert.equal(res.status, 404, `${badPath} must return 404`);
    assertRestrictedNoLeakHeaders(res);
  }
  assert.equal(
    resourceCalls,
    0,
    "invalid buildId or resource path must never call Core resource fetch",
  );

  // Valid buildId + path when upstream throws must return private 503 instead of unhandled rejection
  const failingPipeline = new ReaderRequestPipeline(
    makeAdapter(site, {
      fetchRestrictedResource: async () => {
        throw new Error("socket hang up");
      },
    }),
  );

  const pub503 = await failingPipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/_pub/bld_1/assets/ast_1/v1.png",
    }),
  );
  assert.equal(pub503.status, 503);
  assertRestrictedNoLeakHeaders(pub503);

  // Legacy /publication/* also catches upstream throw as private 503
  const legacySite = makeSite({
    mode: "legacy-private",
    mountPrefix: "",
    accessMode: "restricted",
    activeBuildId: null,
  });
  const legacyFailingPipeline = new ReaderRequestPipeline(
    makeAdapter(legacySite, {
      fetchRestrictedResource: async () => {
        throw new Error("upstream timeout");
      },
    }),
  );
  const legacy503 = await legacyFailingPipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/publication/assets/ast_1/v1.png",
    }),
  );
  assert.equal(legacy503.status, 503);
  assertRestrictedNoLeakHeaders(legacy503);
});

test("Leak 3 fix: public Pass 1 stores variant and re-render Pass 2 passes variant so ETags match and react to distribution toggles", async () => {
  const entrypointA = makeEntrypoint({
    distribution: {
      ...DEFAULT_SITE_DISTRIBUTION,
      robotsDisallowAll: false,
      markdownEndpointsEnabled: true,
    },
  });
  const entrypointB = makeEntrypoint({
    distribution: {
      ...DEFAULT_SITE_DISTRIBUTION,
      robotsDisallowAll: true,
      markdownEndpointsEnabled: false,
    },
  });

  const variantA = publicPageVariant(entrypointA);
  const variantB = publicPageVariant(entrypointB);
  const expectedA = publicPageHeaders(
    "bld_1",
    "/en/v1/guide",
    "rev-test",
    false,
    variantA,
  );
  const expectedB = publicPageHeaders(
    "bld_1",
    "/en/v1/guide",
    "rev-test",
    false,
    variantB,
  );
  assert.notEqual(expectedA.etag, expectedB.etag);

  const siteA = makeSite({ entrypoint: entrypointA });
  const pipeline = new ReaderRequestPipeline(makeAdapter(siteA));

  // Pass 1 stores locals.multiSite.variant and decorates ETag with variantA
  const pass1Ctx = makeRequestContext({
    url: "https://docs.example.test/s/docs/en/v1/guide",
  });
  const pass1Res = await pipeline.handle(pass1Ctx);
  assert.equal(pass1Res.status, 200);
  assert.deepEqual(pass1Ctx.locals.multiSite?.variant, variantA);
  assert.equal(pass1Res.headers.get("etag"), expectedA.etag);

  // Re-render Pass 2 (locals.multiSite already set) MUST pass resolved.variant to decoratePublicResponse
  const pass2Ctx = makeRequestContext({
    url: "https://docs.example.test/en/v1/guide",
    locals: { ...pass1Ctx.locals },
  });
  const pass2Res = await pipeline.handle(pass2Ctx);
  assert.equal(pass2Res.status, 200);
  assert.equal(pass2Res.headers.get("etag"), expectedA.etag);

  // If distribution flips (robotsDisallowAll / markdownEndpointsEnabled), Pass 2 computes the new ETag
  const pass2ToggledCtx = makeRequestContext({
    url: "https://docs.example.test/en/v1/guide",
    locals: {
      ...pass1Ctx.locals,
      multiSite: {
        ...pass1Ctx.locals.multiSite!,
        variant: variantB,
      },
    },
  });
  const pass2ToggledRes = await pipeline.handle(pass2ToggledCtx);
  assert.equal(pass2ToggledRes.status, 200);
  assert.equal(pass2ToggledRes.headers.get("etag"), expectedB.etag);
  assert.notEqual(pass2ToggledRes.headers.get("etag"), expectedA.etag);
});

test("Route precedence: gateways, auth, MCP, and robots precede redirects; restricted redirects require live auth before Location", async () => {
  const redirect = { statusCode: 301 as const, location: "/en/v1/guide" };
  let materializeCalls = 0;

  // Restricted site with a configured redirect
  const restrictedSite = makeSite({
    accessMode: "restricted",
    redirect,
  });
  const restrictedPipeline = new ReaderRequestPipeline(
    makeAdapter(restrictedSite, {
      proxySearch: async () => new Response("gw-search", { status: 200 }),
      handleAuth: async () => new Response("auth-login", { status: 200 }),
      fetchRestrictedPublication: async (_cfg, credentials) => {
        if (!credentials.authorization) {
          throw new PrivateAccessError(401);
        }
        if (credentials.authorization === "Bearer denied") {
          throw new PrivateAccessError(403);
        }
        return {
          siteId: "site_1",
          publicationId: "pub_1",
          buildId: "bld_1",
          manifest: makeManifest("site_1", "pub_1", "restricted"),
          effectiveTheme: THEME,
        };
      },
    }),
  );

  // Gateway & Auth & Robots precede redirect on restricted site
  const gwRes = await restrictedPipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/_gateway/search?q=hi",
    }),
  );
  assert.equal(await gwRes.text(), "gw-search");

  const authRes = await restrictedPipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/_auth/login",
    }),
  );
  assert.equal(await authRes.text(), "auth-login");

  const robotsRes = await restrictedPipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/robots.txt",
    }),
  );
  assert.equal(robotsRes.status, 200);
  assert.equal(await robotsRes.text(), "User-agent: *\nDisallow: /\n");

  // Unauthenticated or unauthorized request MUST NOT leak Location header
  const unauthRedirect = await restrictedPipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/old-path?utm=1",
    }),
  );
  assert.equal(unauthRedirect.status, 401);
  assert.equal(unauthRedirect.headers.get("location"), null);

  const deniedRedirect = await restrictedPipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/old-path?utm=1",
      headers: { authorization: "Bearer denied" },
    }),
  );
  assert.equal(deniedRedirect.status, 403);
  assert.equal(deniedRedirect.headers.get("location"), null);

  // Authorized user receives 301 with query merge + restricted headers
  const authedRedirect = await restrictedPipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/old-path?utm=1",
      headers: { authorization: "Bearer valid" },
    }),
  );
  assert.equal(authedRedirect.status, 301);
  assert.equal(authedRedirect.headers.get("location"), "/en/v1/guide?utm=1");
  assertRestrictedNoLeakHeaders(authedRedirect);

  // Public redirect answers before materialization and MCP precedes redirect
  const publicSite = makeSite({ accessMode: "public", redirect });
  const publicPipeline = new ReaderRequestPipeline(
    makeAdapter(publicSite, {
      materializePublic: async () => {
        materializeCalls += 1;
        throw new Error("must not materialize on public redirect");
      },
      handleMcp: async () =>
        new Response('{"jsonrpc":"2.0","id":1,"result":{}}', { status: 200 }),
    }),
  );

  const mcpRes = await publicPipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/_mcp",
      method: "POST",
    }),
  );
  assert.equal(mcpRes.status, 200);
  assert.equal(await mcpRes.json().then((d) => d.jsonrpc), "2.0");

  const pubRedirect = await publicPipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/legacy?ref=doc",
    }),
  );
  assert.equal(pubRedirect.status, 301);
  assert.equal(pubRedirect.headers.get("location"), "/en/v1/guide?ref=doc");
  assert.equal(pubRedirect.headers.get("cache-control"), "public, max-age=300");
  assert.equal(materializeCalls, 0);
});

test("[...slug] PrivateAccessError(404) is converted to restricted 404 denial in both Pass 1 and Pass 2", async () => {
  const site = makeSite({ accessMode: "restricted" });
  const pipeline = new ReaderRequestPipeline(makeAdapter(site));

  // Pass 1: Astro route throws PrivateAccessError(404)
  const pass1 = await pipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/en/v1/missing",
      headers: { authorization: "Bearer valid" },
      next: async () => {
        throw new PrivateAccessError(404);
      },
    }),
  );
  assert.equal(pass1.status, 404);
  assertRestrictedNoLeakHeaders(pass1);

  // Pass 2: Pre-populated locals (re-render pass) throws PrivateAccessError(404)
  const pass2 = await pipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/en/v1/missing",
      locals: {
        privateMode: true,
        multiSite: {
          siteId: "site_1",
          mountPrefix: "/s/docs",
          accessMode: "restricted",
          publicationId: "pub_1",
          buildId: "bld_1",
          innerPath: "/en/v1/missing",
        },
      },
      next: async () => {
        throw new PrivateAccessError(404);
      },
    }),
  );
  assert.equal(pass2.status, 404);
  assertRestrictedNoLeakHeaders(pass2);
});

test("Unified MCP error mapping handles 401/403/404/503 and enforces restricted auth before mcpEnabled", async () => {
  const unauth = mapPrivateAccessErrorToMcpError(new PrivateAccessError(401));
  assert.equal(unauth.status, 401);
  assert.equal(unauth.wwwAuthenticate, "Bearer");

  const forbidden = mapPrivateAccessErrorToMcpError(
    new PrivateAccessError(403),
  );
  assert.equal(forbidden.status, 403);

  const notFound = mapPrivateAccessErrorToMcpError(new PrivateAccessError(404));
  assert.equal(notFound.status, 404);

  const unexpected = mapPrivateAccessErrorToMcpError(new Error("boom"));
  assert.equal(unexpected.status, 503);

  const passthrough = new ReaderMcpHttpError(401, "CUSTOM", "Custom");
  assert.equal(mapPrivateAccessErrorToMcpError(passthrough), passthrough);

  // Restricted MCP must return 401 BEFORE checking mcpEnabled=false when credentials are missing
  let publicationFetchCount = 0;
  const restrictedDisabledMcp = makeSite({
    accessMode: "restricted",
    distribution: { ...DEFAULT_SITE_DISTRIBUTION, mcpEnabled: false },
  });
  const unauthMcpPipeline = new ReaderRequestPipeline(
    makeAdapter(restrictedDisabledMcp, {
      fetchRestrictedPublication: async () => {
        publicationFetchCount += 1;
        throw new PrivateAccessError(401);
      },
    }),
  );

  const unauthMcp = await unauthMcpPipeline.handle(
    makeRequestContext({
      url: "https://docs.example.test/s/docs/_mcp",
      method: "POST",
      headers: { "content-type": "application/json" },
    }),
  );
  assert.equal(unauthMcp.status, 401);
  assert.equal(unauthMcp.headers.get("www-authenticate"), "Bearer");
  assertRestrictedNoLeakHeaders(unauthMcp);
  assert.equal(publicationFetchCount, 0);

  // When authenticated payloads fail during loadSource tool execution, MCP reports 503
  const restrictedEnabledMcp = makeSite({
    accessMode: "restricted",
    distribution: { ...DEFAULT_SITE_DISTRIBUTION, mcpEnabled: true },
  });
  const payloadFailPipeline = new ReaderRequestPipeline(
    makeAdapter(restrictedEnabledMcp, {
      fetchRestrictedPayloads: async () => {
        throw new Error("payload store offline");
      },
    }),
  );
  const req = new Request("https://docs.example.test/s/docs/_mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer valid",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "list-tools",
      method: "tools/list",
    }),
  });
  const failRes = await payloadFailPipeline.handle({
    request: req,
    url: new URL(req.url),
    clientAddress: "127.0.0.1",
    locals: {},
    next: async () => new Response("unused"),
  });
  // `tools/list` still succeeds without calling loadSource, whereas `get_page` hits loadSource -> 503
  assert.equal(failRes.status, 200);

  const callReq = new Request("https://docs.example.test/s/docs/_mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer valid",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "read-page",
      method: "tools/call",
      params: { name: "get_page", arguments: { route: "/en/v1/guide" } },
    }),
  });
  const toolFailRes = await payloadFailPipeline.handle({
    request: callReq,
    url: new URL(callReq.url),
    clientAddress: "127.0.0.1",
    locals: {},
    next: async () => new Response("unused"),
  });
  assert.equal(toolFailRes.status, 503);
  assertRestrictedNoLeakHeaders(toolFailRes);
});
