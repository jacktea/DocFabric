// P3-T021 unit tests: runtime resolution caching/invalidation, immutable
// Public materialization (single-flight + SHA-256 refusal), mount prefix
// helpers, generic failure shapes and internal control endpoints.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PublicationManifest } from "../types";
import {
  PublicationMaterializationError,
  PublicationMaterializer,
  RuntimeResolver,
  decodeResolvePath,
  genericStatusHtml,
  genericStatusResponse,
  handleRendererControlRequest,
  ifNoneMatchMatches,
  materializedReaderSource,
  normalizeRequestHost,
  publicPageHeaders,
  serveableEntrypoint,
  servePublicResource,
  verifyRendererToken,
  type RuntimeEntrypoint,
  type RuntimeResolution,
} from "../lib/multiSiteCache.ts";
import {
  isRenderableReaderPath,
  legacySnapshotBasePath,
  mountAssetPrefix,
  normalizeMountPrefix,
  readerRouteProps,
  stripMountPrefix,
  withMountPrefix,
} from "../lib/routes.ts";
import { loadReaderSource } from "../lib/loader.ts";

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
const ASSET_BYTES = Buffer.from("verified-public-bytes");
const ASSET_SHA = crypto.createHash("sha256").update(ASSET_BYTES).digest("hex");

function manifestFor(
  siteId: string,
  publicationId: string,
): PublicationManifest {
  return {
    schema: "publication",
    version: 1,
    publicationId,
    site: {
      siteId,
      projectId: "prj_1",
      name: "Public Help",
      access: { mode: "public" },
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
        audience: "Public",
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

function envelopeFor(
  siteId = "site_1",
  publicationId = "pub_1",
  buildId = "bld_1",
): Record<string, unknown> {
  return {
    siteId,
    publicationId,
    buildId,
    manifest: manifestFor(siteId, publicationId),
    effectiveTheme: THEME,
  };
}

function resolutionFor(
  overrides: Partial<RuntimeEntrypoint> = {},
): RuntimeEntrypoint {
  return {
    entrypointId: "ept_1",
    siteId: "site_1",
    organizationId: "org_1",
    mountPrefix: "/s/public-help",
    servingState: "serving",
    accessMode: "public",
    readerQaEnabled: false,
    activePublicationId: "pub_1",
    activeBuildId: "bld_1",
    canonicalBaseUrl: "http://localhost:4321/s/public-help",
    ...overrides,
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** @returns a fetch stub counting calls per URL path. */
function stubCore(
  options: {
    envelope?: Record<string, unknown> | (() => Record<string, unknown>);
    resourceBytes?: Buffer;
    resolve?: (host: string, requestPath: string) => RuntimeResolution;
    delayMs?: number;
  } = {},
) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push(`${url.pathname}${url.search}`);
    if (url.pathname.endsWith("/internal/runtime/resolve")) {
      const host = url.searchParams.get("host") ?? "";
      const requestPath = url.searchParams.get("path") ?? "";
      const result: RuntimeResolution = options.resolve
        ? options.resolve(host, requestPath)
        : { available: true, entrypoint: resolutionFor() };
      if (!result.available) return jsonResponse({ code: "NOT_FOUND" }, 404);
      return jsonResponse({
        matched: true,
        entrypointId: result.entrypoint.entrypointId,
        siteId: result.entrypoint.siteId,
        organizationId: result.entrypoint.organizationId,
        mountPrefix: result.entrypoint.mountPrefix,
        servingState: result.entrypoint.servingState,
        accessMode: result.entrypoint.accessMode,
        activePublicationId: result.entrypoint.activePublicationId,
        activeBuildId: result.entrypoint.activeBuildId,
        canonicalBaseUrl: result.entrypoint.canonicalBaseUrl,
      });
    }
    if (url.pathname.endsWith("/publication")) {
      if (options.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
      const envelope = options.envelope ?? envelopeFor();
      return jsonResponse(
        typeof envelope === "function" ? envelope() : envelope,
      );
    }
    if (url.pathname.endsWith("/publication/resources")) {
      if (options.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
      const bytes = options.resourceBytes ?? ASSET_BYTES;
      const sha = crypto.createHash("sha256").update(bytes).digest("hex");
      return jsonResponse({ sha256: sha, content: bytes.toString("base64") });
    }
    return jsonResponse({ code: "NOT_FOUND" }, 404);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function temporaryCacheRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-public-cache-"));
}

// ---------------------------------------------------------------------------
// Mount prefix helpers (spec §4.4).

test("mount prefix helpers join and strip Site-internal paths", () => {
  assert.equal(normalizeMountPrefix(null), "");
  assert.equal(normalizeMountPrefix("/"), "");
  assert.equal(normalizeMountPrefix("/s/public-help/"), "/s/public-help");
  assert.throws(() => normalizeMountPrefix("/s/../x"));
  assert.throws(() => normalizeMountPrefix("//"));

  assert.equal(withMountPrefix("", "/en/v1/guide"), "/en/v1/guide");
  assert.equal(withMountPrefix("/s/public-help", "/"), "/s/public-help");
  assert.equal(
    withMountPrefix("/s/public-help", "/en/v1/guide#overview"),
    "/s/public-help/en/v1/guide#overview",
  );
  assert.equal(
    withMountPrefix("/s/public-help", "/search?q=hello"),
    "/s/public-help/search?q=hello",
  );
  assert.equal(mountAssetPrefix(""), "/");
  assert.equal(mountAssetPrefix("/s/public-help"), "/s/public-help/");
  assert.equal(
    mountAssetPrefix("/s/public-help", "/publication/"),
    "/s/public-help/publication/",
  );

  assert.equal(stripMountPrefix("", "/en/v1/guide"), "/en/v1/guide");
  assert.equal(stripMountPrefix("/s/public-help", "/s/public-help"), "/");
  assert.equal(
    stripMountPrefix("/s/public-help", "/s/public-help/en/v1/guide"),
    "/en/v1/guide",
  );
  assert.equal(stripMountPrefix("/s/public-help", "/en/v1/guide"), null);
  assert.equal(
    stripMountPrefix("/s/public-help", "/s/public-help-other/x"),
    null,
  );
});

test("legacy non-root basePath snapshots still resolve and stay untouched", () => {
  const base = manifestFor("site_1", "pub_1");
  const legacy = {
    ...base,
    documents: base.documents.map((document) => ({
      ...document,
      route: `/docs${document.route}`,
    })),
    faqs: [],
    apis: [],
  } as PublicationManifest;
  const source = loadReaderSource(null);
  const legacySource = { ...source, manifest: legacy };
  assert.equal(legacySnapshotBasePath(legacy), "/docs");
  assert.equal(legacySnapshotBasePath(base), "");
  assert.equal(legacySnapshotBasePath({ ...base, documents: [] }), "");
  // Exact frozen route and the same route without the legacy prefix both work.
  const exact = readerRouteProps(legacySource, "/docs/en/v1/guide");
  const aligned = readerRouteProps(legacySource, "/en/v1/guide");
  assert.equal(exact?.document?.documentId, "doc_1");
  assert.equal(aligned?.document?.documentId, "doc_1");
  assert.equal(readerRouteProps(legacySource, "/unknown"), null);
  assert.equal(isRenderableReaderPath(legacySource, "/"), true);
  assert.equal(isRenderableReaderPath(legacySource, "/search"), true);
  assert.equal(isRenderableReaderPath(legacySource, "/en/v1/guide"), true);
  assert.equal(isRenderableReaderPath(legacySource, "/en/v1/missing"), false);
});

// ---------------------------------------------------------------------------
// Host/path + resolution contract.

test("host and path validation fail closed like Core", () => {
  assert.equal(normalizeRequestHost("LocalHost:4321"), "localhost:4321");
  assert.equal(normalizeRequestHost("127.0.0.1:8080"), "127.0.0.1:8080");
  assert.equal(normalizeRequestHost("bad host"), null);
  assert.equal(normalizeRequestHost(""), null);
  assert.equal(normalizeRequestHost("a..b"), null);

  assert.equal(decodeResolvePath("/en/v1/guide"), "/en/v1/guide");
  assert.equal(decodeResolvePath("/en/v1/%E6%8C%87%E5%8D%97"), "/en/v1/指南");
  assert.equal(decodeResolvePath("/a/../b"), null);
  assert.equal(decodeResolvePath("/a/%2E%2E/b"), null);
  assert.equal(decodeResolvePath("/en/%23x"), null);
  assert.equal(decodeResolvePath("en/v1"), null);
  assert.equal(decodeResolvePath("/en/v1/guide%2Fhidden"), null);
});

test("runtime resolution caches (host, path), expires and invalidates", async () => {
  let now = 1_000;
  const core = stubCore();
  const resolver = new RuntimeResolver({
    coreBaseUrl: "http://core.example/api/v1",
    rendererSecret: "0123456789abcdef",
    ttlMs: 3_000,
    fetchImpl: core.fetchImpl,
    now: () => now,
  });
  const first = await resolver.resolve("localhost:4321", "/s/x/en/a");
  assert.equal(serveableEntrypoint(first)?.siteId, "site_1");
  assert.equal(core.calls.length, 1);
  await resolver.resolve("localhost:4321", "/s/x/en/a");
  assert.equal(core.calls.length, 1, "second request must hit the TTL cache");
  now += 3_001;
  await resolver.resolve("localhost:4321", "/s/x/en/a");
  assert.equal(core.calls.length, 2, "an expired entry is refetched");
  // Different path is its own cache key.
  await resolver.resolve("localhost:4321", "/s/x/en/b");
  assert.equal(core.calls.length, 3);

  const invalidated = resolver.invalidate({ siteId: "site_1" });
  assert.equal(invalidated, 2);
  await resolver.resolve("localhost:4321", "/s/x/en/a");
  assert.equal(core.calls.length, 4, "invalidate evicts the Site immediately");
});

test("resolution rejects stopped, headless, deactivated and malformed answers", async () => {
  const cases: RuntimeResolution[] = [
    { available: false },
    {
      available: true,
      entrypoint: resolutionFor({ servingState: "deactivated" }),
    },
    {
      available: true,
      entrypoint: resolutionFor({ activePublicationId: null }),
    },
    { available: true, entrypoint: resolutionFor({ activeBuildId: null }) },
  ];
  for (const value of cases) {
    if (value.available) assert.equal(serveableEntrypoint(value), null);
  }
  assert.equal(
    serveableEntrypoint({ available: true, entrypoint: resolutionFor() })
      ?.siteId,
    "site_1",
  );

  for (const payload of [
    { matched: false },
    { matched: true, siteId: "site_1" },
    {
      matched: true,
      entrypointId: "ept_1",
      siteId: "site_1",
      organizationId: "org_1",
      mountPrefix: "/s/x",
      servingState: "serving",
      accessMode: "internal",
      activePublicationId: "pub_1",
      activeBuildId: "bld_1",
      canonicalBaseUrl: "http://localhost/s/x",
    },
    {
      matched: true,
      entrypointId: "ept_1",
      siteId: "site_1",
      organizationId: "org_1",
      mountPrefix: "/../x",
      servingState: "serving",
      accessMode: "public",
      activePublicationId: "pub_1",
      activeBuildId: "bld_1",
      canonicalBaseUrl: "http://localhost/s/x",
    },
  ]) {
    const core = stubCore();
    const resolver = new RuntimeResolver({
      coreBaseUrl: "http://core.example/api/v1",
      rendererSecret: "0123456789abcdef",
      ttlMs: 3_000,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes("/internal/runtime/resolve")) {
          assert.equal(
            (init?.headers as Record<string, string>)[
              "x-docfabric-renderer-token"
            ],
            "0123456789abcdef",
          );
          return jsonResponse(payload);
        }
        return core.fetchImpl(input, init);
      }) as typeof fetch,
    });
    const outcome = await resolver.resolve("localhost", "/s/x/a");
    assert.equal(serveableEntrypoint(outcome), null);
  }
});

test("an unreachable Core answers the same generic 404 without leaking", async () => {
  const resolver = new RuntimeResolver({
    coreBaseUrl: "http://core.example/api/v1",
    rendererSecret: "0123456789abcdef",
    ttlMs: 3_000,
    fetchImpl: (async () => {
      throw new Error("connection refused");
    }) as typeof fetch,
  });
  const outcome = await resolver.resolve("localhost", "/s/x/a");
  assert.deepEqual(outcome, { available: false });
  assert.equal(genericStatusHtml(404), genericStatusHtml(404));
  assert.equal(genericStatusResponse(404).status, 404);
  assert.equal(genericStatusResponse(503).status, 503);
  for (const leak of [
    "site_1",
    "Public Help",
    "/s/x",
    "Guide",
    "publication",
  ]) {
    assert.equal(genericStatusHtml(404).includes(leak), false);
  }
});

// ---------------------------------------------------------------------------
// Immutable Public materialization (spec §4.3).

test("Public materialization is single-flight and verified on disk", async () => {
  const cacheRoot = temporaryCacheRoot();
  const core = stubCore({ delayMs: 5 });
  const materializer = new PublicationMaterializer({
    coreBaseUrl: "http://core.example/api/v1",
    cacheRoot,
    fetchImpl: core.fetchImpl,
  });
  try {
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        materializer.load("site_1", "pub_1", "bld_1"),
      ),
    );
    assert.equal(results.length, 6);
    assert.equal(core.calls.length, 2, "one envelope + one resource fetch");
    const directory = materializer.directoryFor("bld_1");
    assert.equal(fs.existsSync(path.join(directory, ".verified")), true);
    assert.deepEqual(
      fs.readFileSync(path.join(directory, "assets/ast_1/v1.png")),
      ASSET_BYTES,
    );
    assert.equal(
      results[0].payloads.has("assets/ast_1/v1.png"),
      false,
      "binary assets stay off-heap on disk rather than inside memory payloads",
    );

    // A fresh process reads the verified cache without any Core call.
    const second = new PublicationMaterializer({
      coreBaseUrl: "http://core.example/api/v1",
      cacheRoot,
      fetchImpl: (async () => {
        throw new Error("must not fetch");
      }) as typeof fetch,
    });
    const loaded = await second.load("site_1", "pub_1", "bld_1");
    assert.equal(loaded.publicationId, "pub_1");
    assert.equal(
      loaded.resources.get("assets/ast_1/v1.png")?.mediaType,
      "image/png",
    );
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("SHA-256 mismatch refuses to write the cache and maps to 503", async () => {
  const cacheRoot = temporaryCacheRoot();
  const core = stubCore({ resourceBytes: Buffer.from("tampered bytes") });
  const materializer = new PublicationMaterializer({
    coreBaseUrl: "http://core.example/api/v1",
    cacheRoot,
    fetchImpl: core.fetchImpl,
  });
  try {
    await assert.rejects(
      () => materializer.load("site_1", "pub_1", "bld_1"),
      (error) =>
        error instanceof PublicationMaterializationError &&
        error.status === 503 &&
        /digest mismatch/.test(error.message),
    );
    const directory = materializer.directoryFor("bld_1");
    assert.equal(fs.existsSync(directory), false);
    assert.equal(fs.existsSync(path.join(directory, ".verified")), false);
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("a non-public head or mismatched build id is refused", async () => {
  const cacheRoot = temporaryCacheRoot();
  try {
    for (const envelope of [
      (() => {
        const value = envelopeFor();
        (value.manifest as PublicationManifest).site.access.mode = "restricted";
        return value;
      })(),
      envelopeFor("site_1", "pub_1", "bld_other"),
      envelopeFor("site_2", "pub_1", "bld_1"),
      { ...envelopeFor(), effectiveTheme: { brandPrimary: "#111111" } },
    ]) {
      const core = stubCore({ envelope });
      const materializer = new PublicationMaterializer({
        coreBaseUrl: "http://core.example/api/v1",
        cacheRoot,
        fetchImpl: core.fetchImpl,
      });
      await assert.rejects(
        () => materializer.load("site_1", "pub_1", "bld_1"),
        PublicationMaterializationError,
      );
    }
    assert.equal(fs.existsSync(path.join(cacheRoot, "bld_1")), false);
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("a corrupted cache is discarded and re-materialized", async () => {
  const cacheRoot = temporaryCacheRoot();
  const core = stubCore();
  try {
    const materializer = new PublicationMaterializer({
      coreBaseUrl: "http://core.example/api/v1",
      cacheRoot,
      fetchImpl: core.fetchImpl,
    });
    await materializer.load("site_1", "pub_1", "bld_1");
    fs.writeFileSync(
      path.join(cacheRoot, "bld_1", "assets/ast_1/v1.png"),
      "corrupted",
    );
    const fresh = new PublicationMaterializer({
      coreBaseUrl: "http://core.example/api/v1",
      cacheRoot,
      fetchImpl: core.fetchImpl,
    });
    const callsBefore = core.calls.length;
    const loaded = await fresh.load("site_1", "pub_1", "bld_1");
    assert.equal(core.calls.length, callsBefore + 2);
    assert.equal(
      loaded.payloads.has("assets/ast_1/v1.png"),
      false,
      "binary assets stay off-heap on disk after re-materialization",
    );
    assert.deepEqual(
      fs.readFileSync(path.join(cacheRoot, "bld_1", "assets/ast_1/v1.png")),
      ASSET_BYTES,
    );
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("published resources serve verified bytes with immutable caching", async () => {
  const cacheRoot = temporaryCacheRoot();
  const core = stubCore();
  const materializer = new PublicationMaterializer({
    coreBaseUrl: "http://core.example/api/v1",
    cacheRoot,
    fetchImpl: core.fetchImpl,
  });
  try {
    const active = resolutionFor();
    const response = await servePublicResource({
      materializer,
      entrypoint: active,
      requestedBuildId: "bld_1",
      resourcePath: "assets/ast_1/v1.png",
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.equal(
      response.headers.get("cache-control"),
      "public, max-age=31536000, immutable",
    );
    assert.equal(response.headers.get("etag"), `"${ASSET_SHA}"`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), ASSET_BYTES);

    const notModified = await servePublicResource({
      materializer,
      entrypoint: active,
      requestedBuildId: "bld_1",
      resourcePath: "assets/ast_1/v1.png",
      ifNoneMatch: `"${ASSET_SHA}"`,
    });
    assert.equal(notModified.status, 304);

    // An older, previously materialized build stays byte-immutable.
    const older = await servePublicResource({
      materializer,
      entrypoint: resolutionFor({ activeBuildId: "bld_2" }),
      requestedBuildId: "bld_1",
      resourcePath: "assets/ast_1/v1.png",
    });
    assert.equal(older.status, 200);

    for (const requestedBuildId of ["bld_unknown", "../bld_1"]) {
      const denied = await servePublicResource({
        materializer,
        entrypoint: active,
        requestedBuildId,
        resourcePath: "assets/ast_1/v1.png",
      });
      assert.equal(denied.status, 404);
    }
    const traversal = await servePublicResource({
      materializer,
      entrypoint: active,
      requestedBuildId: "bld_1",
      resourcePath: "../envelope.json",
    });
    assert.equal(traversal.status, 404);
    const unknownResource = await servePublicResource({
      materializer,
      entrypoint: active,
      requestedBuildId: "bld_1",
      resourcePath: "assets/ast_1/v9.png",
    });
    assert.equal(unknownResource.status, 404);
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("materialized Public source carries the immutable /_pub prefix", () => {
  const publication = {
    siteId: "site_1",
    publicationId: "pub_1",
    buildId: "bld_1",
    manifest: manifestFor("site_1", "pub_1"),
    effectiveTheme: THEME,
    payloads: new Map<string, Buffer>(),
    resources: new Map<string, { sha256: string; mediaType: string }>(),
    directory: "/tmp/unused",
  };
  const source = materializedReaderSource(publication, resolutionFor());
  assert.equal(source.mode, "remote");
  assert.equal(source.mountPrefix, "/s/public-help");
  assert.equal(source.assetPrefix, "/s/public-help/_pub/bld_1/");
  const rootSource = materializedReaderSource(
    publication,
    resolutionFor({ mountPrefix: "" }),
  );
  assert.equal(rootSource.assetPrefix, "/_pub/bld_1/");
});

// ---------------------------------------------------------------------------
// Control endpoints.

test("renderer tokens compare in constant time and reject missing values", () => {
  assert.equal(
    verifyRendererToken("0123456789abcdef", "0123456789abcdef"),
    true,
  );
  assert.equal(
    verifyRendererToken("0123456789abcde", "0123456789abcdef"),
    false,
  );
  assert.equal(verifyRendererToken("", "0123456789abcdef"), false);
  assert.equal(verifyRendererToken(null, "0123456789abcdef"), false);
  assert.equal(verifyRendererToken("0123456789abcdef", ""), false);
});

test("/_healthz answers the Core probe contract", async () => {
  const response = await handleRendererControlRequest(
    new Request("http://renderer.example/_healthz"),
    { rendererSecret: "0123456789abcdef", mode: "multi-site" },
  );
  assert(response);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const payload = (await response.json()) as Record<string, string>;
  assert.deepEqual(payload, {
    status: "ok",
    mode: "multi-site",
    version: "0.72.0",
  });
  const wrongMethod = await handleRendererControlRequest(
    new Request("http://renderer.example/_healthz", { method: "POST" }),
    { rendererSecret: "0123456789abcdef" },
  );
  assert.equal(wrongMethod?.status, 405);
});

test("/_internal/invalidate requires the secret and evicts the Site", async () => {
  const resolver = new RuntimeResolver({
    coreBaseUrl: "http://core.example/api/v1",
    rendererSecret: "0123456789abcdef",
    ttlMs: 30_000,
    fetchImpl: stubCore().fetchImpl,
  });
  await resolver.resolve("localhost", "/s/x/en/a");
  assert.equal(resolver.size, 1);
  const options = { rendererSecret: "0123456789abcdef", resolver };
  const missing = await handleRendererControlRequest(
    new Request("http://renderer.example/_internal/invalidate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ siteId: "site_1" }),
    }),
    options,
  );
  assert.equal(missing?.status, 401);
  const wrong = await handleRendererControlRequest(
    new Request("http://renderer.example/_internal/invalidate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-docfabric-renderer-token": "0123456789abcdeg",
      },
      body: JSON.stringify({ siteId: "site_1" }),
    }),
    options,
  );
  assert.equal(wrong?.status, 401);
  const malformed = await handleRendererControlRequest(
    new Request("http://renderer.example/_internal/invalidate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-docfabric-renderer-token": "0123456789abcdef",
      },
      body: "not-json",
    }),
    options,
  );
  assert.equal(malformed?.status, 400);
  const accepted = await handleRendererControlRequest(
    new Request("http://renderer.example/_internal/invalidate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-docfabric-region": "x",
        "x-docfabric-renderer-token": "0123456789abcdef",
      },
      body: JSON.stringify({ siteId: "site_1", reason: "activation" }),
    }),
    options,
  );
  assert.equal(accepted?.status, 204);
  assert.equal(accepted?.headers.get("cache-control"), "no-store");
  assert.equal(resolver.size, 0);
});

test("control handler ignores every other path", async () => {
  const response = await handleRendererControlRequest(
    new Request("http://renderer.example/en/v1/guide"),
    { rendererSecret: "0123456789abcdef" },
  );
  assert.equal(response, null);
});

test("page/resource validators and immutable cache headers", () => {
  const headers = publicPageHeaders("bld_1", "/en/v1/guide");
  assert.equal(headers.etag, '"bld_1:/en/v1/guide"');
  assert.equal(headers["cache-control"], "public, max-age=0, must-revalidate");
  assert.equal(ifNoneMatchMatches('"bld_1:/en/v1/guide"', headers.etag), true);
  assert.equal(
    ifNoneMatchMatches('W/"bld_1:/en/v1/guide"', headers.etag),
    true,
  );
  assert.equal(ifNoneMatchMatches("*", headers.etag), true);
  assert.equal(ifNoneMatchMatches('"other"', headers.etag), false);
  assert.equal(ifNoneMatchMatches(null, headers.etag), false);

  // A renderer restart/deploy must invalidate HTML produced by the previous
  // renderer even when the Publication build id and path are unchanged.
  const revised = publicPageHeaders("bld_1", "/en/v1/guide", "rev-2");
  assert.equal(revised.etag, '"rev-2:bld_1:/en/v1/guide"');
  assert.equal(ifNoneMatchMatches(headers.etag, revised.etag), false);
});

test("RuntimeResolver bounds 10,000 missing paths via separate negative LRU", async () => {
  const resolver = new RuntimeResolver({
    coreBaseUrl: "http://core.example/api/v1",
    rendererSecret: "0123456789abcdef",
    ttlMs: 5_000,
    maxEntries: 16,
    maxNegativeEntries: 64,
    fetchImpl: (async () => new Response("", { status: 404 })) as typeof fetch,
  });
  for (let i = 0; i < 10_000; i += 1) {
    const res = await resolver.resolve("docs.example", `/missing-${i}`);
    assert.equal(res.available, false);
  }
  assert.equal(
    resolver.size <= 64,
    true,
    `unexpected resolver size=${resolver.size}`,
  );
});

test("PublicationMaterializer enforces memory LRU, disk GC, and zero-read 304", async () => {
  const cacheRoot = temporaryCacheRoot();
  let currentBuild = "bld_1";
  const core = stubCore({
    envelope: () => envelopeFor("site_1", "pub_1", currentBuild),
  });
  const materializer = new PublicationMaterializer({
    coreBaseUrl: "http://core.example/api/v1",
    cacheRoot,
    fetchImpl: core.fetchImpl,
    maxMemoryBuilds: 2,
    maxDiskBuilds: 2,
  });
  try {
    for (const id of ["bld_1", "bld_2", "bld_3"]) {
      currentBuild = id;
      await materializer.load("site_1", "pub_1", id);
    }
    assert.equal(materializer.memorySize, 2);
    await materializer.gcDisk("bld_3");
    const dirs = fs.readdirSync(cacheRoot);
    assert.equal(
      dirs.length <= 2,
      true,
      `expected <= 2 builds on disk, got ${dirs.join(",")}`,
    );

    const etag = `"${ASSET_SHA}"`;
    // Remove disk file after load to prove 304 skips fs.readFileSync completely.
    fs.rmSync(path.join(cacheRoot, "bld_3", "assets/ast_1/v1.png"), {
      force: true,
    });
    const notModified = await servePublicResource({
      materializer,
      entrypoint: resolutionFor({ activeBuildId: "bld_3" }),
      requestedBuildId: "bld_3",
      resourcePath: "assets/ast_1/v1.png",
      ifNoneMatch: etag,
    });
    assert.equal(notModified.status, 304);
    assert.equal(notModified.headers.get("etag"), etag);
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("P8-R2 P1: gcDisk preserves all in-memory hot builds, cleans stale .tmp- dirs, and servePublicResource evicts missing disk build", async () => {
  const cacheRoot = temporaryCacheRoot();
  let currentSite = "site_1";
  let currentPub = "pub_a";
  let currentBuild = "bld_a";
  const core = stubCore({
    envelope: () => envelopeFor(currentSite, currentPub, currentBuild),
  });
  const materializer = new PublicationMaterializer({
    coreBaseUrl: "http://core.example/api/v1",
    cacheRoot,
    fetchImpl: core.fetchImpl,
    maxMemoryBuilds: 4,
    maxDiskBuilds: 2,
  });
  try {
    currentSite = "site_1";
    currentPub = "pub_a";
    currentBuild = "bld_a";
    await materializer.load("site_1", "pub_a", "bld_a");
    const oldTime = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(path.join(cacheRoot, "bld_a"), oldTime, oldTime);
    const staleTmp = path.join(cacheRoot, ".tmp-crashed-123");
    fs.mkdirSync(staleTmp, { recursive: true });
    fs.utimesSync(staleTmp, oldTime, oldTime);

    currentSite = "site_2";
    currentPub = "pub_b";
    currentBuild = "bld_b";
    await materializer.load("site_2", "pub_b", "bld_b");
    currentSite = "site_3";
    currentPub = "pub_c";
    currentBuild = "bld_c";
    await materializer.load("site_3", "pub_c", "bld_c");

    await materializer.gcDisk("bld_c");
    assert.equal(
      fs.existsSync(path.join(cacheRoot, "bld_a")),
      true,
      "in-memory hot build bld_a for another site must not be deleted by gcDisk",
    );
    assert.equal(
      fs.existsSync(staleTmp),
      false,
      "stale .tmp-* directories older than 5m must be reclaimed",
    );

    fs.rmSync(path.join(cacheRoot, "bld_a"), { recursive: true, force: true });
    currentSite = "site_1";
    currentPub = "pub_a";
    currentBuild = "bld_a";
    const resp = await servePublicResource({
      materializer,
      entrypoint: resolutionFor({
        activePublicationId: "pub_a",
        activeBuildId: "bld_a",
      }),
      requestedBuildId: "bld_a",
      resourcePath: "assets/ast_1/v1.png",
    });
    assert.equal(resp.status, 503);
    assert.equal(
      materializer.peekResource("site_1", "bld_a", "assets/ast_1/v1.png"),
      null,
      "missing disk build must be evicted from hot memory cache",
    );
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("P8-R2 P1: pre-304 disallows wildcard '*' and publicPageHeaders binds runtime distribution/mount config", () => {
  const baseHeaders = publicPageHeaders("bld_1", "/en/guide", "rev-1", false, {
    robotsDisallowAll: false,
    markdownEndpointsEnabled: false,
    canonicalBaseUrl: "https://docs.example.com",
    mountPrefix: "",
  });
  assert.equal(
    ifNoneMatchMatches("*", baseHeaders.etag, { allowWildcard: false }),
    false,
  );
  assert.equal(
    ifNoneMatchMatches(baseHeaders.etag, baseHeaders.etag, {
      allowWildcard: false,
    }),
    true,
  );

  const robotsChanged = publicPageHeaders(
    "bld_1",
    "/en/guide",
    "rev-1",
    false,
    {
      robotsDisallowAll: true,
      markdownEndpointsEnabled: false,
      canonicalBaseUrl: "https://docs.example.com",
      mountPrefix: "",
    },
  );
  const markdownChanged = publicPageHeaders(
    "bld_1",
    "/en/guide",
    "rev-1",
    false,
    {
      robotsDisallowAll: false,
      markdownEndpointsEnabled: true,
      canonicalBaseUrl: "https://docs.example.com",
      mountPrefix: "",
    },
  );
  const canonicalChanged = publicPageHeaders(
    "bld_1",
    "/en/guide",
    "rev-1",
    false,
    {
      robotsDisallowAll: false,
      markdownEndpointsEnabled: false,
      canonicalBaseUrl: "https://help.example.com",
      mountPrefix: "",
    },
  );
  assert.notEqual(robotsChanged.etag, baseHeaders.etag);
  assert.notEqual(markdownChanged.etag, baseHeaders.etag);
  assert.notEqual(canonicalChanged.etag, baseHeaders.etag);
});

test("PublicationMaterializer streams binary octet-stream resources directly to disk and rejects tampered streams", async () => {
  const cacheRoot = temporaryCacheRoot();
  try {
    const acceptHeaders: string[] = [];
    const fetchImpl = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith("/publication")) {
        return jsonResponse(envelopeFor());
      }
      if (url.pathname.endsWith("/publication/resources")) {
        const headers = new Headers(init?.headers);
        acceptHeaders.push(headers.get("accept") ?? "");
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const half = Math.floor(ASSET_BYTES.length / 2);
            controller.enqueue(ASSET_BYTES.subarray(0, half));
            controller.enqueue(ASSET_BYTES.subarray(half));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            "content-type": "image/png",
            "x-docfabric-sha256": ASSET_SHA,
          },
        });
      }
      return jsonResponse({ code: "NOT_FOUND" }, 404);
    }) as typeof fetch;

    const materializer = new PublicationMaterializer({
      coreBaseUrl: "http://core.internal/api/v1",
      cacheRoot,
      fetchImpl,
    });
    const pub = await materializer.load("site_1", "pub_1", "bld_1");
    assert.equal(pub.resources.get("assets/ast_1/v1.png")?.sha256, ASSET_SHA);
    assert.match(acceptHeaders[0] ?? "", /application\/octet-stream/);

    const resp = await servePublicResource({
      materializer,
      entrypoint: resolutionFor(),
      requestedBuildId: "bld_1",
      resourcePath: "assets/ast_1/v1.png",
    });
    assert.equal(resp.status, 200);
    assert.deepEqual(Buffer.from(await resp.arrayBuffer()), ASSET_BYTES);

    // Clear in-memory cache and re-load from disk to exercise streaming warm verification.
    materializer.clear();
    const fromDisk = await materializer.load("site_1", "pub_1", "bld_1");
    assert.equal(
      fromDisk.resources.get("assets/ast_1/v1.png")?.sha256,
      ASSET_SHA,
    );

    // Tampered X-DocFabric-Sha256 or body must reject cleanly without leaving dirty build dir.
    const badFetch = (async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith("/publication")) {
        return jsonResponse(envelopeFor("site_1", "pub_bad", "bld_bad"));
      }
      if (url.pathname.endsWith("/publication/resources")) {
        return new Response(Buffer.from("corrupted-stream"), {
          status: 200,
          headers: {
            "content-type": "image/png",
            "x-docfabric-sha256": ASSET_SHA,
          },
        });
      }
      return jsonResponse({ code: "NOT_FOUND" }, 404);
    }) as typeof fetch;
    const badMat = new PublicationMaterializer({
      coreBaseUrl: "http://core.internal/api/v1",
      cacheRoot,
      fetchImpl: badFetch,
    });
    await assert.rejects(
      () => badMat.load("site_1", "pub_bad", "bld_bad"),
      (err) => err instanceof PublicationMaterializationError,
    );
    assert.equal(fs.existsSync(path.join(cacheRoot, "bld_bad")), false);
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});
