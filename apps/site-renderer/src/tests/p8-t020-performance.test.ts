// P8-T020 regression suite: Manifest index, budgeted llms-full generation,
// route-scoped restricted payloads, reader apiRef rendering and pre-render 304.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  renderKdocHtml,
  type KDocNode as RenderNode,
} from "@docfabric/kdoc-renderer";
import {
  buildAiDistributionCached,
  buildLlmsFullTxt,
  clearAiDistributionCache,
} from "../lib/aiDistribution.ts";
import {
  RuntimeResolver,
  handleRendererControlRequest,
} from "../lib/multiSiteCache.ts";
import {
  getCachedSitemapXml,
  setCachedSitemapXml,
  sitemapCacheKey,
} from "../lib/seo.ts";
import {
  loadApiPayload,
  loadFaqPayload,
  loadPublicationFixture,
  type ReaderSource,
} from "../lib/loader.ts";
import {
  fetchPrivateRoutePayloads,
  privatePayloadPlan,
} from "../lib/private.ts";
import { manifestIndex, manifestIndexFor } from "../lib/manifestIndex.ts";
import { readerRouteProps, readerRoutes } from "../lib/routes.ts";
import { orderedPages, navSections } from "../lib/site.ts";
import { readerNavTree } from "../lib/navTree.ts";
import {
  PUBLIC_SITE,
  httpJson,
  startStack,
  type Stack,
} from "./p3-t041-harness.ts";
import type {
  ApiPayload,
  KDocNode,
  PublicationApi,
  PublicationDocument,
  PublicationFaq,
  PublicationManifestV1,
} from "../types.ts";

function fixtureSource(
  manifest = loadPublicationFixture("normal"),
  payloads?: Map<string, Buffer>,
): ReaderSource {
  return {
    mode: payloads ? "remote" : "fixture",
    manifest,
    effectiveTheme: null,
    publicationId: manifest.publicationId,
    buildId: payloads ? "bld_fixture_test" : null,
    assetPrefix: "/",
    ...(payloads ? { payloads } : {}),
  };
}

function syntheticManifest(): PublicationManifestV1 {
  const locale = { target: "en", actual: "en", fallback: false };
  const document: PublicationDocument = {
    documentId: "doc_1",
    spaceId: "spc_1",
    revision: 1,
    locale,
    audience: "Internal",
    title: "Guide",
    route: "/en/guide",
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "p-1",
          content: [{ type: "text", text: "Plain document body." }],
        },
      ],
    },
    bindings: { assets: [], snippets: [], documents: [], apis: [] },
  };
  const faqs: PublicationFaq[] = Array.from({ length: 5 }, (_, index) => ({
    scope: "project",
    projectId: "prj_1",
    faqId: `faq_${index + 1}`,
    revision: 1,
    locale,
    audience: "Internal",
    title: `FAQ ${index + 1}`,
    route: `/en/faq/faq_${index + 1}`,
    payload: {
      path: `faqs/faq_${index + 1}.json`,
      sha256: "a".repeat(64),
      mediaType: "application/json",
    },
  }));
  const apis: PublicationApi[] = Array.from({ length: 5 }, (_, index) => ({
    scope: "project",
    projectId: "prj_1",
    apiDefinitionId: `api_${index + 1}`,
    definitionRevision: 1,
    apiVersion: "1.0",
    locale,
    audience: "Internal",
    title: `API ${index + 1}`,
    route: `/en/api/api_${index + 1}`,
    payload: {
      path: `apis/api_${index + 1}.json`,
      sha256: "b".repeat(64),
      mediaType: "application/json",
    },
  }));
  return {
    schema: "publication",
    version: 1,
    publicationId: "pub_private_plan",
    site: {
      siteId: "site_private_plan",
      projectId: "prj_1",
      name: "Restricted",
      access: { mode: "restricted" },
    },
    theme: { name: "help-center", tokens: {} },
    locales: {
      default: "en",
      targets: ["en"],
      missingTranslation: "hide",
    },
    productVersion: null,
    navigation: [{ targetLocale: "en", items: [] }],
    documents: [document],
    snippets: [],
    faqs,
    apis,
    assets: [],
    resolution: { hidden: [], archivedSpaces: [] },
  };
}

function bigDocument(index: number): PublicationDocument {
  return {
    documentId: `doc_${index}`,
    spaceId: "spc_big",
    revision: 1,
    locale: { target: "en", actual: "en", fallback: false },
    audience: "Public",
    title: `Document ${index + 1}`,
    route: `/en/docs/${index + 1}`,
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: `p-${index}`,
          content: [
            {
              type: "text",
              text: `Repeated budget filler ${index} ${"lorem ipsum ".repeat(1600)}`,
            },
          ],
        },
      ],
    },
    bindings: { assets: [], snippets: [], documents: [], apis: [] },
  };
}

function bigManifest(count: number): PublicationManifestV1 {
  return {
    schema: "publication",
    version: 1,
    publicationId: "pub_500",
    site: {
      siteId: "site_500",
      projectId: "prj_500",
      name: "Five Hundred",
      access: { mode: "public" },
    },
    theme: { name: "help-center", tokens: {} },
    locales: { default: "en", targets: ["en"], missingTranslation: "hide" },
    productVersion: null,
    navigation: [{ targetLocale: "en", items: [] }],
    documents: Array.from({ length: count }, (_, index) => bigDocument(index)),
    snippets: [],
    faqs: [],
    apis: [],
    assets: [],
    resolution: { hidden: [], archivedSpaces: [] },
  };
}

test("ManifestIndex builds identity/route/nav tables once per build and reuses parsed payload objects", () => {
  const manifest = loadPublicationFixture("normal");
  const source = fixtureSource(manifest);
  const index = manifestIndex(source);
  assert.equal(
    index.document("getting-started", "en")?.route,
    "/en/v1/getting-started",
  );
  assert.equal(index.document("getting-started", "fr"), undefined);
  assert.equal(
    index.asset("airplm-users", 2)?.defaultAltText.length! > 0,
    true,
  );
  assert.equal(
    index.apiByIdentityKey("airplm-users-api", 9, "en")?.title.length! > 0,
    true,
  );
  assert.deepEqual(
    index.orderedPages("en").map((page) => page.documentId),
    orderedPages(manifest, "en").map((page) => page.documentId),
  );
  assert.equal(
    index.navSections("en").length,
    navSections(manifest, "en").length,
  );
  assert.deepEqual(readerNavTree(manifest, "en"), index.navTree("en"));
  assert.equal(
    readerRouteProps(source, "/en/v1/getting-started")?.document?.documentId,
    "getting-started",
  );
  assert.equal(readerRouteProps(source, "/en/v1/not-there"), null);
  assert.equal(readerRoutes(source).length, index.routes.length);

  const api = manifest.apis[0]!;
  const first = loadApiPayload(source, api);
  const second = loadApiPayload(source, api);
  assert.equal(
    first,
    second,
    "validated payload object is cached, not reparsed",
  );
});

test("restricted plain pages request no FAQ/API payloads; FAQ/API pages request exactly their own", async () => {
  const manifest = syntheticManifest();
  const index = manifestIndex({
    mode: "private",
    manifest,
    publicationId: manifest.publicationId,
    buildId: "bld_private_plan",
  });
  const documentPlan = privatePayloadPlan(manifest, "/en/guide");
  assert.deepEqual(documentPlan.faqPins, []);
  assert.deepEqual(documentPlan.apiPins, []);

  const faqPlan = privatePayloadPlan(manifest, "/en/faq/faq_1");
  assert.equal(faqPlan.faqPins.length, 1);
  assert.equal(faqPlan.apiPins.length, 0);

  const apiPlan = privatePayloadPlan(manifest, "/en/api/api_1");
  assert.equal(apiPlan.apiPins.length, 1);
  assert.equal(apiPlan.faqPins.length, 0);

  const faqIndexPlan = privatePayloadPlan(manifest, "/en/faq");
  assert.equal(faqIndexPlan.faqPins.length, 5);
  assert.equal(index.routeProps("en/faq")?.faqIndex?.entries.length, 5);

  let payloadRequests = 0;
  const payloads = await fetchPrivateRoutePayloads(
    {
      siteId: "site_private_plan",
      coreBaseUrl: "https://core.example",
      organizationId: null,
      publicUrl: null,
    },
    {},
    manifest,
    "/en/guide",
    (async () => {
      payloadRequests += 1;
      return new Response("{}");
    }) as typeof fetch,
  );
  assert.equal(
    payloadRequests,
    0,
    "plain document page performs zero payload reads",
  );
  assert.equal(payloads.size, 0);
});

test("llms-full generation stops rendering once the UTF-8 budget is spent", () => {
  const manifest = bigManifest(500);
  const source: ReaderSource = {
    mode: "remote",
    manifest,
    effectiveTheme: null,
    publicationId: manifest.publicationId,
    buildId: "bld_500",
    assetPrefix: "/_pub/bld_500/",
    mountPrefix: "",
    managed: true,
    canonicalBaseUrl: "https://docs.example.com",
    distribution: {
      robotsDisallowAll: false,
      robotsExtraRules: "",
      llmsTxtEnabled: true,
      llmsFullTxtEnabled: true,
      llmsFullMaxBytes: 2_097_152,
      markdownEndpointsEnabled: true,
      mcpEnabled: true,
    },
  };
  const rendered: number[] = [];
  const started = Date.now();
  const result = buildLlmsFullTxt(source, {
    maxBytes: 2_097_152,
    onPageRender: (pageIndex) => rendered.push(pageIndex),
  });
  const elapsed = Date.now() - started;
  assert.equal(result.totalPages, 500);
  assert.equal(result.truncated, true);
  assert.ok(result.byteLength <= 2_097_152);
  assert.equal(result.renderedPages, rendered.length);
  assert.ok(
    result.renderedPages <= result.includedPages + 1,
    `rendered ${result.renderedPages} for ${result.includedPages} included pages`,
  );
  assert.ok(
    result.renderedPages < 200,
    `rendered ${result.renderedPages}/500 pages`,
  );
  assert.ok(elapsed < 5_000, `generation took ${elapsed}ms`);
});

test("ai distribution results are cached by immutable build id", () => {
  const manifest = bigManifest(50);
  const source: ReaderSource = {
    mode: "remote",
    manifest,
    effectiveTheme: null,
    publicationId: manifest.publicationId,
    buildId: "bld_ai_cache",
    assetPrefix: "/_pub/bld_ai_cache/",
    mountPrefix: "",
    managed: true,
    canonicalBaseUrl: "https://docs.example.com",
  };
  const hits: boolean[] = [];
  const first = buildAiDistributionCached(source, "/llms-full.txt", {
    onCache: (hit) => hits.push(hit),
  });
  const second = buildAiDistributionCached(source, "/llms-full.txt", {
    onCache: (hit) => hits.push(hit),
  });
  assert.deepEqual(hits, [false, true]);
  assert.equal(first.body, second.body);
});

test("reader apiRef cards resolve operation metadata and never expose internal definition ids", () => {
  const nodes: KDocNode[] = [
    { type: "apiRef", id: "api-ref-1", attrs: { operationId: "listUsers" } },
  ];
  const context = {
    resolveApiRef: () => ({
      apiDefinitionId: "api_def_internal",
      operationId: "listUsers",
      method: "get",
      path: "/users",
      summary: "List users",
      apiName: "Users API",
      href: "/en/api/users",
    }),
  };
  const readerHtml = renderKdocHtml(nodes as RenderNode[], {
    context,
    redactApiDefinitionId: true,
  });
  assert.match(readerHtml, /class="kdoc-ref-card"/);
  assert.match(readerHtml, /href="\/en\/api\/users"/);
  assert.match(readerHtml, />GET</);
  assert.match(readerHtml, /<code>\/users<\/code>/);
  assert.equal(
    readerHtml.includes("api_def_internal"),
    false,
    "public DOM carries no internal apiDefinitionId",
  );
  assert.equal(readerHtml.includes("data-api-definition-id"), false);

  const editorHtml = renderKdocHtml(nodes as RenderNode[], { context });
  assert.match(editorHtml, /data-api-definition-id="api_def_internal"/);
});

let stack: Stack;

before(async () => {
  stack = await startStack();
});

after(async () => {
  await stack?.stop();
});

test("valid If-None-Match answers HTML, published resources and llms-full.txt before rendering", async () => {
  const page = await httpJson(
    stack.rendererPort,
    "/s/tree/en/guide",
    PUBLIC_SITE.host,
  );
  assert.equal(page.status, 200);
  assert.equal(
    (page.body.match(/class="sidebar-left nav-tree"/g) ?? []).length,
    1,
    "the page renders one navigation tree DOM",
  );
  assert.equal(
    page.body.includes("data-copy-markdown-text"),
    false,
    "no full-page Markdown JSON is inlined",
  );
  assert.match(page.body, /data-copy-markdown-href="/);
  const pageEtag = page.headers.etag;
  assert.equal(typeof pageEtag, "string");
  const conditionalPage = await httpJson(
    stack.rendererPort,
    "/s/tree/en/guide",
    PUBLIC_SITE.host,
    { "if-none-match": String(pageEtag) },
  );
  assert.equal(conditionalPage.status, 304);
  assert.equal(conditionalPage.body, "");

  const resourceMatch = /(?:src|href)="([^"]*_pub\/bld_tree\/[^"]+)"/.exec(
    page.body,
  );
  assert.ok(resourceMatch, "the page references a published resource");
  const resourcePath = resourceMatch![1]!;
  const resource = await httpJson(
    stack.rendererPort,
    resourcePath,
    PUBLIC_SITE.host,
  );
  assert.equal(resource.status, 200);
  const resourceEtag = resource.headers.etag;
  assert.equal(typeof resourceEtag, "string");
  const conditionalResource = await httpJson(
    stack.rendererPort,
    resourcePath,
    PUBLIC_SITE.host,
    { "if-none-match": String(resourceEtag) },
  );
  assert.equal(conditionalResource.status, 304);
  assert.equal(conditionalResource.body, "");

  const full = await httpJson(
    stack.rendererPort,
    "/s/tree/llms-full.txt",
    PUBLIC_SITE.host,
  );
  assert.equal(full.status, 200);
  const fullEtag = full.headers.etag;
  assert.equal(typeof fullEtag, "string");
  assert.equal(full.headers["x-docfabric-truncated"], "false");
  const conditionalFull = await httpJson(
    stack.rendererPort,
    "/s/tree/llms-full.txt",
    PUBLIC_SITE.host,
    { "if-none-match": String(fullEtag) },
  );
  assert.equal(conditionalFull.status, 304);
  assert.equal(conditionalFull.body, "");
});

test("P8-T028: /llms.txt 和单页 *.md 不在受限站过度拉取全站 FAQ/API payload", () => {
  const manifest = syntheticManifest();

  const llmsPlan = privatePayloadPlan(manifest, "/llms.txt");
  assert.deepEqual(llmsPlan.faqPins, []);
  assert.deepEqual(llmsPlan.apiPins, []);
  assert.equal(llmsPlan.resolveFaqApiRefs, false);

  const indexMdPlan = privatePayloadPlan(manifest, "/index.md");
  assert.deepEqual(indexMdPlan.faqPins, []);
  assert.deepEqual(indexMdPlan.apiPins, []);

  const docMdPlan = privatePayloadPlan(manifest, "/en/guide.md");
  assert.deepEqual(docMdPlan.faqPins, []);
  assert.deepEqual(docMdPlan.apiPins, []);

  const faqMdPlan = privatePayloadPlan(manifest, "/en/faq/faq_1.md");
  assert.equal(faqMdPlan.faqPins.length, 1);
  assert.equal(faqMdPlan.apiPins.length, 0);

  const llmsFullPlan = privatePayloadPlan(manifest, "/llms-full.txt");
  assert.equal(llmsFullPlan.faqPins.length, manifest.faqs.length);
  assert.equal(llmsFullPlan.apiPins.length, manifest.apis.length);
});

test("P8-T028: /_internal/invalidate 同时清理 negative cache、aiDistributionCache 与 sitemapCache", async () => {
  // 1. Negative cache cleared by RuntimeResolver.invalidate.
  let resolveCount = 0;
  let available = false;
  const resolver = new RuntimeResolver({
    coreBaseUrl: "http://core.example/api/v1",
    rendererSecret: "0123456789abcdef",
    ttlMs: 60_000,
    fetchImpl: (async () => {
      resolveCount += 1;
      if (!available) {
        return new Response(JSON.stringify({ status: "not_found" }), {
          status: 404,
        });
      }
      return Response.json({
        matched: true,
        entrypointId: "ept_neg",
        siteId: "site_neg",
        organizationId: "org_neg",
        servingState: "serving",
        accessMode: "public",
        mountPrefix: "/s/neg",
        activePublicationId: "pub_neg",
        activeBuildId: "bld_neg",
        canonicalBaseUrl: "https://docs.example/s/neg",
        readerQaEnabled: false,
      });
    }) as typeof fetch,
  });

  const miss1 = await resolver.resolve("docs.example", "/s/neg/en");
  assert.equal(miss1.available, false);
  const miss2 = await resolver.resolve("docs.example", "/s/neg/en");
  assert.equal(miss2.available, false);
  assert.equal(resolveCount, 1, "404 response is served from negative cache");

  // 2. Populate aiDistributionCache + sitemapCache for build bld_neg / site_neg.
  const manifest = syntheticManifest();
  manifest.site.siteId = "site_neg";
  const source: ReaderSource = {
    mode: "remote",
    manifest,
    effectiveTheme: manifestIndex({
      mode: "remote",
      manifest,
      publicationId: "pub_neg",
      buildId: "bld_neg",
    }).routeProps("")
      ? (loadPublicationFixture() as unknown as ReaderSource["effectiveTheme"])
      : ({} as ReaderSource["effectiveTheme"]),
    publicationId: "pub_neg",
    buildId: "bld_neg",
    assetPrefix: "/",
    payloads: new Map(),
  };
  let aiHits = 0;
  buildAiDistributionCached(source, "/llms.txt", {
    onCache: (hit) => {
      if (hit) aiHits += 1;
    },
  });
  buildAiDistributionCached(source, "/llms.txt", {
    onCache: (hit) => {
      if (hit) aiHits += 1;
    },
  });
  assert.equal(aiHits, 1, "warm llms.txt hits aiDistributionCache");

  const smKey = sitemapCacheKey(
    "bld_neg",
    "https://docs.example/s/neg",
    undefined,
    "site_neg",
  );
  setCachedSitemapXml(smKey, "<urlset/>");
  assert.equal(getCachedSitemapXml(smKey), "<urlset/>");

  // 3. Invalidate via /_internal/invalidate.
  available = true;
  const invRes = await handleRendererControlRequest(
    new Request("http://renderer.example/_internal/invalidate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-docfabric-renderer-token": "0123456789abcdef",
      },
      body: JSON.stringify({ siteId: "site_neg", buildId: "bld_neg" }),
    }),
    {
      rendererSecret: "0123456789abcdef",
      resolver,
    },
  );
  assert.equal(invRes?.status, 204);

  // Negative cache must be gone; resolver hits core and sees activated site.
  const hitAfter = await resolver.resolve("docs.example", "/s/neg/en");
  assert.equal(hitAfter.available, true);
  assert.equal(resolveCount, 2);

  // Both aiDistributionCache and sitemapCache must be evicted.
  assert.equal(getCachedSitemapXml(smKey), undefined);
  let missedAfter = false;
  buildAiDistributionCached(source, "/llms.txt", {
    onCache: (hit) => {
      if (!hit) missedAfter = true;
    },
  });
  assert.equal(
    missedAfter,
    true,
    "aiDistributionCache must miss after invalidate",
  );
  clearAiDistributionCache("bld_neg", "site_neg");
});
