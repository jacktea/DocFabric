// P3-T046 tests: SEO metadata, robots.txt, sitemap.xml, isStaticAsset guard,
// 301 query forwarding, restricted-site auth-before-redirect & zero-leakage,
// and backward-compatible RuntimeResolver parsing.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { PublicationManifestV3 } from "../types";
import { getFixtureDirectory } from "../lib/loader.ts";
import {
  DEFAULT_SITE_DISTRIBUTION,
  RuntimeResolver,
  materializedReaderSource,
  serveableEntrypoint,
  type RuntimeEntrypoint,
} from "../lib/multiSiteCache.ts";
import {
  buildPageSeoMeta,
  buildRobotsTxt,
  buildSitemapXml,
  isStaticAsset,
  resolveRedirectLocationWithQuery,
  safeJsonLdStringify,
} from "../lib/seo.ts";
import { ensureSiteRendererBuild } from "./_build-cache.ts";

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

const API_BYTES = fs.readFileSync(
  path.join(getFixtureDirectory(), "api/airplm-users-r9-en.json"),
);
const API_SHA = crypto.createHash("sha256").update(API_BYTES).digest("hex");

function makeFaqPayload(question: string, answerText: string) {
  const payload = {
    schema: "faq-payload",
    version: 3,
    projectId: "prj_1",
    faqId: "faq-1",
    revision: 1,
    locale: { target: "en", actual: "en", fallback: false },
    question,
    audience: "Public",
    answer: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "faq-p1",
          content: [{ type: "text", text: answerText }],
        },
      ],
    },
    bindings: { assets: [], snippets: [], documents: [], apis: [] },
    categories: [],
  };
  const bytes = Buffer.from(JSON.stringify(payload), "utf8");
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  return { bytes, sha256 };
}

const FAQ_PAYLOAD = makeFaqPayload(
  "How to configure redirects?",
  "Add a redirect rule under domain and entrypoints.",
);

function manifestFor(options: {
  siteId: string;
  publicationId: string;
  name: string;
  mode: "public" | "restricted";
  docTitle?: string;
  docRoute?: string;
  includeApiAndFaq?: boolean;
}): PublicationManifestV3 {
  return {
    schema: "publication",
    version: 3,
    publicationId: options.publicationId,
    site: {
      siteId: options.siteId,
      projectId: "prj_1",
      name: options.name,
      access: { mode: options.mode },
    },
    theme: {
      name: "default",
      tokens: { brandPrimary: "#1A5E48" },
      appearance: {
        colorMode: "light",
        homeMode: "portal",
        contentWidth: "standard",
        brandSubtitle: "Help & Docs",
        hero: {
          title: options.name,
          subtitle: "Comprehensive product guides and APIs.",
        },
      },
    },
    locales: { default: "en", targets: ["en"], missingTranslation: "hide" },
    navigation: [
      {
        targetLocale: "en",
        items: [
          {
            kind: "group",
            id: "grp-1",
            label: "Guides",
            children: [
              {
                kind: "page",
                id: "pg-1",
                label: options.docTitle ?? "Getting Started",
                target: { kind: "document", documentId: "doc_1" },
              },
            ],
          },
        ],
      },
    ],
    documents: [
      {
        documentId: "doc_1",
        spaceId: "spc_1",
        revision: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: options.mode === "public" ? "Public" : "Internal",
        title: options.docTitle ?? "Getting Started",
        route: options.docRoute ?? "/en/v1/guide",
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "heading",
              id: "h-1",
              attrs: { level: 1 },
              content: [{ type: "text", text: "Overview" }],
            },
            {
              type: "paragraph",
              id: "p-1",
              content: [
                {
                  type: "text",
                  text: "First paragraph summary for SEO description.",
                },
              ],
            },
          ],
        },
        bindings: { assets: [], snippets: [], documents: [], apis: [] },
      },
    ],
    snippets: [],
    faqs: options.includeApiAndFaq
      ? [
          {
            scope: "project",
            projectId: "prj_1",
            faqId: "faq-1",
            revision: 1,
            locale: { target: "en", actual: "en", fallback: false },
            audience: "Public",
            title: "How to configure redirects?",
            route: "/en/faq/faq-1",
            payload: {
              path: "faqs/faq-1.json",
              sha256: FAQ_PAYLOAD.sha256,
              mediaType: "application/json",
            },
          },
        ]
      : [],
    apis: options.includeApiAndFaq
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
              path: "api/airplm-users-r9-en.json",
              sha256: API_SHA,
              mediaType: "application/json",
            },
          },
        ]
      : [],
    assets: [],
    excerpts: [],
    resolution: { hidden: [], archivedSpaces: [] },
  };
}

// ---------------------------------------------------------------------------
// Pure unit tests

test("RuntimeResolver maintains backward compatibility and safely parses distribution and redirect", async () => {
  const resolver = new RuntimeResolver({
    coreBaseUrl: "http://core.example/api/v1",
    rendererSecret: "0123456789abcdef",
    ttlMs: 3_000,
    fetchImpl: (async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const reqPath = url.searchParams.get("path") ?? "";
      if (reqPath === "/legacy") {
        return new Response(
          JSON.stringify({
            matched: true,
            entrypointId: "ept_1",
            siteId: "site_1",
            organizationId: "org_1",
            mountPrefix: "",
            servingState: "serving",
            accessMode: "public",
            activePublicationId: "pub_1",
            activeBuildId: "bld_1",
            canonicalBaseUrl: "https://docs.example.com",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (reqPath === "/with-dist") {
        return new Response(
          JSON.stringify({
            matched: true,
            entrypointId: "ept_1",
            siteId: "site_1",
            organizationId: "org_1",
            mountPrefix: "/s/help",
            servingState: "serving",
            accessMode: "public",
            activePublicationId: "pub_1",
            activeBuildId: "bld_1",
            canonicalBaseUrl: "https://docs.example.com/s/help",
            distribution: {
              robotsDisallowAll: true,
              robotsExtraRules: "User-agent: GPTBot\nDisallow: /",
              llmsTxtEnabled: false,
              llmsFullTxtEnabled: true,
              llmsFullMaxBytes: 131072,
              markdownEndpointsEnabled: false,
            },
            redirect: {
              statusCode: 301,
              location: "/s/help/en/v1/guide",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          matched: true,
          entrypointId: "ept_1",
          siteId: "site_1",
          organizationId: "org_1",
          mountPrefix: "",
          servingState: "serving",
          accessMode: "public",
          activePublicationId: "pub_1",
          activeBuildId: "bld_1",
          canonicalBaseUrl: "https://docs.example.com",
          redirect: {
            statusCode: 301,
            location: "javascript:alert(1)",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch,
  });

  const legacy = await resolver.resolve("docs.example.com", "/legacy");
  const legacyEp = serveableEntrypoint(legacy);
  assert.ok(legacyEp);
  assert.deepEqual(legacyEp.distribution, DEFAULT_SITE_DISTRIBUTION);
  assert.equal(legacyEp.redirect, null);

  const distRes = await resolver.resolve("docs.example.com", "/with-dist");
  const distEp = serveableEntrypoint(distRes);
  assert.ok(distEp);
  assert.equal(distEp.distribution?.robotsDisallowAll, true);
  assert.equal(distEp.distribution?.llmsTxtEnabled, false);
  assert.equal(distEp.distribution?.llmsFullMaxBytes, 131072);
  assert.equal(distEp.distribution?.markdownEndpointsEnabled, false);
  assert.deepEqual(distEp.redirect, {
    statusCode: 301,
    location: "/s/help/en/v1/guide",
  });

  const unsafe = await resolver.resolve("docs.example.com", "/bad-redirect");
  assert.equal(serveableEntrypoint(unsafe)?.redirect, null);

  const source = materializedReaderSource(
    {
      siteId: "site_1",
      publicationId: "pub_1",
      buildId: "bld_1",
      manifest: manifestFor({
        siteId: "site_1",
        publicationId: "pub_1",
        name: "Docs",
        mode: "public",
      }),
      effectiveTheme: THEME,
      payloads: new Map(),
      resources: new Map(),
      directory: "/tmp/unused",
    },
    distEp as RuntimeEntrypoint,
  );
  assert.equal(source.canonicalBaseUrl, "https://docs.example.com/s/help");
  assert.equal(source.distribution?.robotsDisallowAll, true);
});

test("isStaticAsset does not intercept .xml, .txt, or .md SEO/AI endpoints", () => {
  assert.equal(isStaticAsset("/robots.txt"), false);
  assert.equal(isStaticAsset("/sitemap.xml"), false);
  assert.equal(isStaticAsset("/llms.txt"), false);
  assert.equal(isStaticAsset("/llms-full.txt"), false);
  assert.equal(isStaticAsset("/en/v1/guide.md"), false);
  assert.equal(isStaticAsset("/index.md"), false);

  assert.equal(isStaticAsset("/_astro/app.js"), true);
  assert.equal(isStaticAsset("/_image"), true);
  assert.equal(isStaticAsset("/assets/logo.png"), true);
  assert.equal(isStaticAsset("/favicon.ico"), true);
});

test("buildRobotsTxt enforces public, robotsDisallowAll, extra rule sanitization, and restricted rules", () => {
  const publicTxt = buildRobotsTxt({
    accessMode: "public",
    canonicalBaseUrl: "https://docs.example.com/s/help/",
    distribution: {
      robotsDisallowAll: false,
      robotsExtraRules:
        "User-agent: GPTBot\nDisallow: /private/\nSitemap: https://evil.example/fake.xml\n# ok",
    },
  });
  assert.ok(publicTxt.includes("Allow: /"));
  assert.ok(publicTxt.includes("Disallow: /_auth/"));
  assert.ok(publicTxt.includes("Disallow: /_gateway/"));
  assert.ok(publicTxt.includes("Disallow: /search"));
  assert.ok(publicTxt.includes("User-agent: GPTBot"));
  assert.ok(!publicTxt.includes("evil.example"));
  assert.ok(
    publicTxt.includes("Sitemap: https://docs.example.com/s/help/sitemap.xml"),
  );

  const disallowAll = buildRobotsTxt({
    accessMode: "public",
    canonicalBaseUrl: "https://docs.example.com",
    distribution: {
      robotsDisallowAll: true,
      robotsExtraRules: "Allow: /",
    },
  });
  assert.equal(disallowAll, "User-agent: *\nDisallow: /\n");

  const restricted = buildRobotsTxt({
    accessMode: "restricted",
    canonicalBaseUrl: "https://secret.example.com",
    distribution: {
      robotsDisallowAll: false,
      robotsExtraRules: "Allow: /",
    },
  });
  assert.equal(restricted, "User-agent: *\nDisallow: /\n");

  const noBaseUrl = buildRobotsTxt({
    accessMode: "public",
    canonicalBaseUrl: null,
  });
  assert.ok(!noBaseUrl.includes("Sitemap:"));
});

test("buildSitemapXml escapes XML, includes public routes with lastmod, and returns null when disallowed or restricted", () => {
  const manifest = manifestFor({
    siteId: "site_1",
    publicationId: "pub_1",
    name: "AirPLM Docs",
    mode: "public",
    docRoute: "/en/v1/guide&tips",
    includeApiAndFaq: true,
  });
  const xml = buildSitemapXml({
    manifest,
    accessMode: "public",
    canonicalBaseUrl: "https://docs.example.com/s/help",
    lastmod: "2026-12-10T12:00:00Z",
    excludedInnerPaths: ["/en/v1/redirected"],
  });
  assert.ok(xml);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes("<loc>https://docs.example.com/s/help/</loc>"));
  assert.ok(
    xml.includes(
      "<loc>https://docs.example.com/s/help/en/v1/guide&amp;tips</loc>",
    ),
  );
  assert.ok(xml.includes("<loc>https://docs.example.com/s/help/en/faq</loc>"));
  assert.ok(
    xml.includes("<loc>https://docs.example.com/s/help/en/faq/faq-1</loc>"),
  );
  assert.ok(
    xml.includes("<loc>https://docs.example.com/s/help/en/v1/api-users</loc>"),
  );
  assert.ok(xml.includes("<lastmod>2026-12-10T12:00:00Z</lastmod>"));
  assert.ok(!xml.includes("/search"));

  assert.equal(
    buildSitemapXml({
      manifest,
      accessMode: "public",
      canonicalBaseUrl: "https://docs.example.com",
      distribution: { robotsDisallowAll: true },
    }),
    null,
  );
  assert.equal(
    buildSitemapXml({
      manifest,
      accessMode: "restricted",
      canonicalBaseUrl: "https://docs.example.com",
    }),
    null,
  );
  assert.equal(
    buildSitemapXml({
      manifest,
      accessMode: "public",
      canonicalBaseUrl: null,
    }),
    null,
  );
});

test("resolveRedirectLocationWithQuery forwards query parameters cleanly", () => {
  assert.equal(
    resolveRedirectLocationWithQuery("/s/help/en/new", "?utm_source=x&a=1"),
    "/s/help/en/new?utm_source=x&a=1",
  );
  assert.equal(
    resolveRedirectLocationWithQuery("/s/help/en/new#sec", "?utm_source=x"),
    "/s/help/en/new?utm_source=x#sec",
  );
  assert.equal(
    resolveRedirectLocationWithQuery(
      "https://other.example/page?mode=full#top",
      "?mode=old&utm=1",
    ),
    "https://other.example/page?mode=full&utm=1#top",
  );
  assert.equal(
    resolveRedirectLocationWithQuery("/s/help/en/new", ""),
    "/s/help/en/new",
  );
});

test("buildPageSeoMeta emits safe JSON-LD for public pages and minimal noindex metadata for restricted sites", () => {
  const pubManifest = manifestFor({
    siteId: "site_pub",
    publicationId: "pub_1",
    name: "Docs",
    mode: "public",
    docTitle: "Guide </script><script>alert(1)</script>",
  });
  const docMeta = buildPageSeoMeta({
    manifest: pubManifest,
    title: "Guide </script><script>alert(1)</script> - Docs",
    siteName: "Docs",
    description: "Short SEO summary.",
    innerPath: "/en/v1/guide",
    canonicalBaseUrl: "https://docs.example.com/s/help",
    mountPrefix: "/s/help",
    pageKind: "document",
    locale: "en",
    breadcrumbs: [
      { label: "Home", innerRoute: "/" },
      { label: "Guide", innerRoute: "/en/v1/guide" },
    ],
  });
  assert.equal(docMeta.isRestricted, false);
  assert.equal(docMeta.noIndex, false);
  assert.equal(
    docMeta.canonicalUrl,
    "https://docs.example.com/s/help/en/v1/guide",
  );
  assert.equal(
    docMeta.markdownAlternateHref,
    "https://docs.example.com/s/help/en/v1/guide.md",
  );
  assert.equal(docMeta.jsonLdScripts.length, 1);
  assert.ok(!docMeta.jsonLdScripts[0].includes("</script>"));
  assert.ok(docMeta.jsonLdScripts[0].includes("\\u003c/script>"));
  assert.ok(docMeta.jsonLdScripts[0].includes('"TechArticle"'));
  assert.ok(docMeta.jsonLdScripts[0].includes('"BreadcrumbList"'));

  assert.equal(
    safeJsonLdStringify({ x: "</script>" }),
    '{"x":"\\u003c/script>"}',
  );

  const restrictedManifest = manifestFor({
    siteId: "site_sec",
    publicationId: "pub_sec",
    name: "Secret Docs",
    mode: "restricted",
  });
  const restrictedMeta = buildPageSeoMeta({
    manifest: restrictedManifest,
    title: "Secret Guide - Secret Docs",
    siteName: "Secret Docs",
    description: "Should never leak",
    innerPath: "/en/v1/guide",
    canonicalBaseUrl: "https://secret.example.com/s/secret",
    pageKind: "document",
  });
  assert.equal(restrictedMeta.isRestricted, true);
  assert.equal(restrictedMeta.noIndex, true);
  assert.equal(restrictedMeta.canonicalUrl, null);
  assert.equal(restrictedMeta.description, null);
  assert.equal(restrictedMeta.markdownAlternateHref, null);
  assert.deepEqual(restrictedMeta.jsonLdScripts, []);
});

// ---------------------------------------------------------------------------
// End-to-end multi-site Astro server integration tests

const PUBLIC_SITE_ID = "site_seo_pub";
const DISALLOW_SITE_ID = "site_seo_noindex";
const RESTRICTED_SITE_ID = "site_seo_sec";
const SECRET = "p3-t046-seo-secret-0123456789";

function httpRequest(
  port: number,
  requestPath: string,
  options: {
    host: string;
    method?: string;
    headers?: Record<string, string>;
  },
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: requestPath,
        method: options.method ?? "GET",
        headers: { host: options.host, ...(options.headers ?? {}) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

let coreServer: http.Server | null = null;
let rendererProcess: ChildProcess | null = null;
let rendererPort = 0;
let cacheDir = "";

before(async () => {
  const pubManifest = manifestFor({
    siteId: PUBLIC_SITE_ID,
    publicationId: "pub_seo_pub",
    name: "Public SEO Help",
    mode: "public",
    includeApiAndFaq: true,
  });
  const disallowManifest = manifestFor({
    siteId: DISALLOW_SITE_ID,
    publicationId: "pub_seo_noindex",
    name: "Noindex Public Help",
    mode: "public",
  });
  const secManifest = manifestFor({
    siteId: RESTRICTED_SITE_ID,
    publicationId: "pub_seo_sec",
    name: "Secret Portal",
    mode: "restricted",
    docTitle: "Secret Guide",
    docRoute: "/en/v1/secret-guide",
  });

  coreServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/api/v1/internal/runtime/resolve") {
      if (req.headers["x-docfabric-renderer-token"] !== SECRET) {
        res.writeHead(401).end();
        return;
      }
      const host = (url.searchParams.get("host") ?? "").split(":")[0];
      const reqPath = url.searchParams.get("path") ?? "/";
      if (host === "help.example.test") {
        let redirect: { statusCode: number; location: string } | null = null;
        if (reqPath === "/s/help/old-guide" || reqPath === "/s/help/old.html") {
          redirect = { statusCode: 301, location: "/s/help/en/v1/guide" };
        }
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            matched: true,
            entrypointId: "ept_pub",
            siteId: PUBLIC_SITE_ID,
            organizationId: "org_1",
            mountPrefix: "/s/help",
            servingState: "serving",
            accessMode: "public",
            activePublicationId: "pub_seo_pub",
            activeBuildId: "bld_seo_pub",
            canonicalBaseUrl: "http://help.example.test/s/help",
            readerQaEnabled: false,
            distribution: {
              robotsDisallowAll: false,
              robotsExtraRules: "User-agent: GPTBot\nDisallow: /drafts",
              llmsTxtEnabled: true,
              llmsFullTxtEnabled: true,
              llmsFullMaxBytes: 2097152,
              markdownEndpointsEnabled: true,
            },
            redirect,
          }),
        );
        return;
      }
      if (host === "noindex.example.test") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            matched: true,
            entrypointId: "ept_noindex",
            siteId: DISALLOW_SITE_ID,
            organizationId: "org_1",
            mountPrefix: "/s/noindex",
            servingState: "serving",
            accessMode: "public",
            activePublicationId: "pub_seo_noindex",
            activeBuildId: "bld_seo_noindex",
            canonicalBaseUrl: "http://noindex.example.test/s/noindex",
            readerQaEnabled: false,
            distribution: {
              robotsDisallowAll: true,
              robotsExtraRules: "",
              llmsTxtEnabled: true,
              llmsFullTxtEnabled: true,
              llmsFullMaxBytes: 2097152,
              markdownEndpointsEnabled: true,
            },
            redirect: null,
          }),
        );
        return;
      }
      if (host === "secret.example.test") {
        let redirect: { statusCode: number; location: string } | null = null;
        if (reqPath === "/s/secret/old-secret") {
          redirect = {
            statusCode: 301,
            location: "/s/secret/en/v1/secret-guide",
          };
        }
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            matched: true,
            entrypointId: "ept_sec",
            siteId: RESTRICTED_SITE_ID,
            organizationId: "org_1",
            mountPrefix: "/s/secret",
            servingState: "serving",
            accessMode: "restricted",
            activePublicationId: "pub_seo_sec",
            activeBuildId: "bld_seo_sec",
            canonicalBaseUrl: "http://secret.example.test/s/secret",
            readerQaEnabled: false,
            distribution: {
              robotsDisallowAll: false,
              robotsExtraRules: "Allow: /",
              llmsTxtEnabled: true,
              llmsFullTxtEnabled: true,
              llmsFullMaxBytes: 2097152,
              markdownEndpointsEnabled: true,
            },
            redirect,
          }),
        );
        return;
      }
      res.writeHead(404).end();
      return;
    }

    if (url.pathname === `/api/v1/public/sites/${PUBLIC_SITE_ID}/publication`) {
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          siteId: PUBLIC_SITE_ID,
          publicationId: "pub_seo_pub",
          buildId: "bld_seo_pub",
          manifest: pubManifest,
          effectiveTheme: THEME,
        }),
      );
      return;
    }

    if (
      url.pathname ===
      `/api/v1/public/sites/${PUBLIC_SITE_ID}/publication/resources`
    ) {
      const resourcePath = url.searchParams.get("path") ?? "";
      if (resourcePath === "api/airplm-users-r9-en.json") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            sha256: API_SHA,
            content: API_BYTES.toString("base64"),
          }),
        );
        return;
      }
      if (resourcePath === "faqs/faq-1.json") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            sha256: FAQ_PAYLOAD.sha256,
            content: FAQ_PAYLOAD.bytes.toString("base64"),
          }),
        );
        return;
      }
      res.writeHead(404).end();
      return;
    }

    if (
      url.pathname === `/api/v1/public/sites/${DISALLOW_SITE_ID}/publication`
    ) {
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          siteId: DISALLOW_SITE_ID,
          publicationId: "pub_seo_noindex",
          buildId: "bld_seo_noindex",
          manifest: disallowManifest,
          effectiveTheme: THEME,
        }),
      );
      return;
    }

    if (
      url.pathname === `/api/v1/public/sites/${RESTRICTED_SITE_ID}/publication`
    ) {
      const auth = req.headers.authorization ?? "";
      if (!auth) {
        res.writeHead(401, { "content-type": "application/json" }).end("{}");
        return;
      }
      if (auth === "Bearer denied") {
        res.writeHead(403, { "content-type": "application/json" }).end("{}");
        return;
      }
      if (auth === "Bearer valid") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            siteId: RESTRICTED_SITE_ID,
            publicationId: "pub_seo_sec",
            buildId: "bld_seo_sec",
            manifest: secManifest,
            effectiveTheme: THEME,
          }),
        );
        return;
      }
      res.writeHead(401).end();
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) =>
    coreServer!.listen(0, "127.0.0.1", resolve),
  );
  const corePort = (coreServer.address() as { port: number }).port;

  const buildDir = ensureSiteRendererBuild({ mode: "multi-site" });
  const entry = path.join(buildDir, "server/entry.mjs");
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-seo-cache-"));
  const portProbe = http.createServer();
  await new Promise<void>((resolve) =>
    portProbe.listen(0, "127.0.0.1", resolve),
  );
  rendererPort = (portProbe.address() as { port: number }).port;
  await new Promise<void>((resolve) => portProbe.close(() => resolve()));

  rendererProcess = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(rendererPort),
      DOCFABRIC_RENDERER_MODE: "multi-site",
      DOCFABRIC_CORE_URL: `http://127.0.0.1:${corePort}/api/v1`,
      DOCFABRIC_RENDERER_SECRET: SECRET,
      DOCFABRIC_RENDERER_CACHE_DIR: cacheDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const probe = await httpRequest(rendererPort, "/_healthz", {
        host: "127.0.0.1",
      });
      if (probe.status === 200) break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
});

after(async () => {
  if (rendererProcess) {
    rendererProcess.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 200));
  }
  if (coreServer) {
    await new Promise<void>((resolve) => coreServer!.close(() => resolve()));
  }
  if (cacheDir) {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("public site serves /robots.txt, /sitemap.xml, SEO head/JSON-LD, and 301 redirects with query forwarding", async () => {
  const robots = await httpRequest(rendererPort, "/s/help/robots.txt", {
    host: "help.example.test",
  });
  assert.equal(robots.status, 200);
  assert.match(robots.headers["content-type"] ?? "", /text\/plain/);
  assert.equal(robots.headers["cache-control"], "public, max-age=300");
  const robotsBody = robots.body.toString("utf8");
  assert.ok(robotsBody.includes("Allow: /"));
  assert.ok(robotsBody.includes("User-agent: GPTBot"));
  assert.ok(
    robotsBody.includes("Sitemap: http://help.example.test/s/help/sitemap.xml"),
  );

  const sitemap = await httpRequest(rendererPort, "/s/help/sitemap.xml", {
    host: "help.example.test",
  });
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers["content-type"] ?? "", /application\/xml/);
  const sitemapXml = sitemap.body.toString("utf8");
  assert.ok(sitemapXml.includes("<loc>http://help.example.test/s/help/</loc>"));
  assert.ok(
    sitemapXml.includes(
      "<loc>http://help.example.test/s/help/en/v1/guide</loc>",
    ),
  );
  assert.ok(
    sitemapXml.includes("<loc>http://help.example.test/s/help/en/faq</loc>"),
  );
  assert.ok(
    sitemapXml.includes(
      "<loc>http://help.example.test/s/help/en/faq/faq-1</loc>",
    ),
  );
  assert.ok(
    sitemapXml.includes(
      "<loc>http://help.example.test/s/help/en/v1/api-users</loc>",
    ),
  );

  const redirect = await httpRequest(
    rendererPort,
    "/s/help/old-guide?utm_source=x&ref=2",
    { host: "help.example.test" },
  );
  assert.equal(redirect.status, 301);
  assert.equal(
    redirect.headers.location,
    "/s/help/en/v1/guide?utm_source=x&ref=2",
  );
  assert.equal(redirect.headers["cache-control"], "public, max-age=300");

  // Dotted source path must not be swallowed by isStaticAsset
  const dottedRedirect = await httpRequest(
    rendererPort,
    "/s/help/old.html?v=1",
    { host: "help.example.test" },
  );
  assert.equal(dottedRedirect.status, 301);
  assert.equal(dottedRedirect.headers.location, "/s/help/en/v1/guide?v=1");

  const docPage = await httpRequest(rendererPort, "/s/help/en/v1/guide", {
    host: "help.example.test",
  });
  assert.equal(docPage.status, 200);
  const docHtml = docPage.body.toString("utf8");
  assert.ok(
    docHtml.includes(
      '<link rel="canonical" href="http://help.example.test/s/help/en/v1/guide">',
    ),
    docHtml,
  );
  assert.ok(
    docHtml.includes(
      '<meta name="description" content="First paragraph summary for SEO description.">',
    ),
  );
  assert.ok(docHtml.includes('<meta property="og:title"'));
  assert.ok(docHtml.includes('<meta name="twitter:card" content="summary">'));
  assert.ok(
    docHtml.includes(
      '<link rel="alternate" type="text/markdown" title="Markdown" href="http://help.example.test/s/help/en/v1/guide.md">',
    ),
  );
  assert.ok(docHtml.includes('<script type="application/ld+json">'));
  assert.ok(docHtml.includes('"@type":"TechArticle"'));
  assert.ok(docHtml.includes('"@type":"BreadcrumbList"'));
});

test("public site with robotsDisallowAll=true emits Disallow: /, 404 sitemap.xml, and noindex meta", async () => {
  const robots = await httpRequest(rendererPort, "/s/noindex/robots.txt", {
    host: "noindex.example.test",
  });
  assert.equal(robots.status, 200);
  assert.equal(robots.body.toString("utf8"), "User-agent: *\nDisallow: /\n");

  const sitemap = await httpRequest(rendererPort, "/s/noindex/sitemap.xml", {
    host: "noindex.example.test",
  });
  assert.equal(sitemap.status, 404);

  const docPage = await httpRequest(rendererPort, "/s/noindex/en/v1/guide", {
    host: "noindex.example.test",
  });
  assert.equal(docPage.status, 200);
  assert.ok(
    docPage.body
      .toString("utf8")
      .includes('<meta name="robots" content="noindex, nofollow">'),
  );
});

test("restricted site isolates robots.txt, returns 404 sitemap.xml, never leaks 301 before auth, and strips SEO head metadata", async () => {
  const robots = await httpRequest(rendererPort, "/s/secret/robots.txt", {
    host: "secret.example.test",
  });
  assert.equal(robots.status, 200);
  assert.equal(robots.body.toString("utf8"), "User-agent: *\nDisallow: /\n");
  assert.equal(robots.headers["x-robots-tag"], "noindex, nofollow");

  const sitemap = await httpRequest(rendererPort, "/s/secret/sitemap.xml", {
    host: "secret.example.test",
  });
  assert.equal(sitemap.status, 404);

  // Unauthenticated redirect probe MUST return 401 and MUST NOT leak Location
  const unauthRedirect = await httpRequest(
    rendererPort,
    "/s/secret/old-secret?foo=bar",
    { host: "secret.example.test" },
  );
  assert.equal(unauthRedirect.status, 401);
  assert.equal(unauthRedirect.headers.location, undefined);
  assert.ok(!unauthRedirect.body.toString("utf8").includes("secret-guide"));

  // Unauthorized user MUST return 403 and MUST NOT leak Location
  const deniedRedirect = await httpRequest(
    rendererPort,
    "/s/secret/old-secret?foo=bar",
    {
      host: "secret.example.test",
      headers: { authorization: "Bearer denied" },
    },
  );
  assert.equal(deniedRedirect.status, 403);
  assert.equal(deniedRedirect.headers.location, undefined);
  assert.ok(!deniedRedirect.body.toString("utf8").includes("secret-guide"));

  // Authorized user receives 301 with query forwarding and private no-store headers
  const authRedirect = await httpRequest(
    rendererPort,
    "/s/secret/old-secret?foo=bar",
    {
      host: "secret.example.test",
      headers: { authorization: "Bearer valid" },
    },
  );
  assert.equal(authRedirect.status, 301);
  assert.equal(
    authRedirect.headers.location,
    "/s/secret/en/v1/secret-guide?foo=bar",
  );
  assert.equal(authRedirect.headers["cache-control"], "no-store, private");
  assert.equal(authRedirect.headers.vary, "Cookie, Authorization");
  assert.equal(authRedirect.headers["x-robots-tag"], "noindex, nofollow");

  // Authorized restricted HTML page keeps only basic title + noindex, nofollow
  const secPage = await httpRequest(
    rendererPort,
    "/s/secret/en/v1/secret-guide",
    {
      host: "secret.example.test",
      headers: { authorization: "Bearer valid" },
    },
  );
  assert.equal(secPage.status, 200);
  const secHtml = secPage.body.toString("utf8");
  assert.ok(secHtml.includes("<title>Secret Guide - Secret Portal</title>"));
  assert.ok(
    secHtml.includes('<meta name="robots" content="noindex, nofollow">'),
  );
  assert.ok(!secHtml.includes('rel="canonical"'));
  assert.ok(!secHtml.includes('property="og:'));
  assert.ok(!secHtml.includes('name="twitter:'));
  assert.ok(!secHtml.includes('type="text/markdown"'));
  assert.ok(!secHtml.includes("application/ld+json"));
});
