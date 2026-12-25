// P3-T040 tests: 5 site templates, dual-mode light/dark/system tokens,
// controlled appearance & frozen logo/favicon rendering, dynamic nav &
// zero-empty degradation, homeMode="first-doc", upgraded FAQ page, and
// restricted zero-leakage invariants.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ensureSiteRendererBuild } from "./_build-cache.ts";
import type { PublicationManifest, PublicationManifestV3 } from "../types.ts";
import { getRepositoryRoot } from "../lib/loader.ts";
import {
  SITE_TEMPLATE_PRESETS,
  firstVisibleDocument,
  hexContrastRatio,
  readerThemeVars,
  resolveDualModeTheme,
  resolveSiteAppearance,
  resolveTemplateKey,
  safeAppearanceUrl,
} from "../lib/site.ts";

const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const PNG_SHA = crypto.createHash("sha256").update(PNG_BYTES).digest("hex");

const kdoc = (content: unknown[]) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});

function faqPayloadBytes(faqId: string, question: string, docId: string) {
  const json = JSON.stringify({
    schema: "faq-payload",
    version: 3,
    projectId: "prj_1",
    faqId,
    revision: 5,
    locale: { target: "en", actual: "en", fallback: false },
    question,
    audience: "Public",
    answer: kdoc([
      {
        type: "paragraph",
        id: "faq-p1",
        content: [{ type: "text", text: "Answer body for " + question }],
      },
    ]),
    bindings: {
      assets: [],
      snippets: [],
      documents: [
        {
          blockId: "faq-p1",
          documentId: docId,
          targetLocale: "en",
        },
      ],
      apis: [],
    },
    categories: [{ categoryId: "cat_setup", name: "Setup", sortOrder: 0 }],
  });
  const bytes = Buffer.from(json, "utf8");
  return {
    bytes,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  };
}

function apiPayloadBytes() {
  const docText = "openapi: 3.1.0\ninfo:\n  title: Demo\n  version: 1.0.0\n";
  const docBytes = Buffer.from(docText, "utf8");
  const docSha = crypto.createHash("sha256").update(docBytes).digest("hex");
  const json = JSON.stringify({
    schema: "api-payload",
    version: 1,
    projectId: "prj_1",
    apiDefinitionId: "api_1",
    definitionRevision: 2,
    apiVersion: "1.0.0",
    openapiVersion: "3.1.0",
    sourceFormat: "yaml",
    title: "Platform API",
    description: "Contract reference",
    locale: { target: "en", actual: "en", fallback: false },
    validationState: "valid",
    document: docText,
    documentSha256: docSha,
    documentByteSize: docBytes.length,
    contract: {
      apiVersion: "1.0.0",
      openapiVersion: "3.1.0",
      tags: [{ name: "Sites", description: null, operationCount: 1 }],
      operations: [
        {
          method: "POST",
          path: "/api/v1/sites/{siteId}/publications",
          operationId: "createPublication",
          summary: "Trigger build",
          description: "Queue a Publication V3 snapshot build.",
          deprecated: false,
          tags: ["Sites"],
          parameters: [
            {
              name: "siteId",
              in: "path",
              required: true,
              deprecated: false,
              description: "Site ID",
              schema: {
                type: "string",
                format: null,
                nullable: false,
                ref: null,
                items: null,
              },
            },
          ],
          requestBody: null,
          responses: [
            {
              status: "202",
              description: "Queued",
              contentTypes: ["application/json"],
              schema: {
                type: "object",
                format: null,
                nullable: false,
                ref: null,
                items: null,
              },
            },
          ],
          security: [],
          securityExplicit: true,
        },
      ],
      schemas: [],
      securitySchemes: [],
      security: [],
      servers: [{ url: "https://api.example.test", description: null }],
      unresolvedReferences: [],
    },
  });
  const bytes = Buffer.from(json, "utf8");
  return {
    bytes,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  };
}

const FAQ_PAYLOAD = faqPayloadBytes("faq_1", "How does build differ?", "doc_1");
const API_PAYLOAD = apiPayloadBytes();

/** A Site big enough that the derived footer prefers labelled columns. */
function richManifest(): PublicationManifestV3 {
  const base = buildV3Manifest({
    siteId: "site_rich",
    template: "help-center",
  });
  const extra = Array.from({ length: 3 }, (_, index) => ({
    ...base.documents[1]!,
    documentId: `doc_extra_${index}`,
    title: `Runbook ${index + 1}`,
    route: `/en/runbook-${index + 1}`,
  }));
  const tree = base.navigation[0]!;
  return {
    ...base,
    documents: [...base.documents, ...extra],
    navigation: [
      {
        ...tree,
        items: [
          ...tree.items,
          {
            kind: "group" as const,
            id: "grp_ops",
            label: "Operations",
            children: extra.map((doc, index) => ({
              kind: "page" as const,
              id: `pg_ops_${index}`,
              label: doc.title,
              target: { kind: "document" as const, documentId: doc.documentId },
            })),
          },
        ],
      },
    ],
  };
}

const RICH_MANIFEST = richManifest();

function buildV3Manifest(options: {
  siteId?: string;
  accessMode?: "public" | "restricted";
  template?: string;
  withApis?: boolean;
  withFaqs?: boolean;
  appearance?: Record<string, unknown>;
  darkTokens?: Record<string, string>;
}): PublicationManifestV3 {
  const withApis = options.withApis ?? true;
  const withFaqs = options.withFaqs ?? true;
  const template = options.template ?? "help-center";
  return {
    schema: "publication",
    version: 3,
    publicationId: "pub_t040",
    site: {
      siteId: options.siteId ?? "site_t040",
      projectId: "prj_1",
      name: "Acme Docs",
      access: { mode: options.accessMode ?? "public" },
    },
    theme: {
      name: template,
      presetKey: template,
      tokens: {
        primaryColor:
          SITE_TEMPLATE_PRESETS[template as keyof typeof SITE_TEMPLATE_PRESETS]
            ?.lightTokens.brandPrimary ?? "#2563EB",
        backgroundColor: "#FFFFFF",
        textColor: "#0F172A",
        fontFamily: "system-sans",
      },
      ...(options.darkTokens ? { darkTokens: options.darkTokens } : {}),
      ...(options.appearance
        ? {
            appearance:
              options.appearance as unknown as PublicationManifestV3["theme"]["appearance"],
          }
        : {}),
    },
    locales: { default: "en", targets: ["en"], missingTranslation: "hide" },
    navigation: [
      {
        targetLocale: "en",
        items: [
          {
            kind: "group",
            id: "grp_core",
            label: "Core Guides",
            children: [
              {
                kind: "page",
                id: "pg_1",
                label: "Quickstart",
                target: { kind: "document", documentId: "doc_1" },
              },
              {
                kind: "page",
                id: "pg_2",
                label: "Architecture",
                target: { kind: "document", documentId: "doc_2" },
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
        revision: 4,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "Quickstart",
        route: "/en/quickstart",
        body: kdoc([
          {
            type: "heading",
            id: "h-setup",
            attrs: { level: 2 },
            content: [{ type: "text", text: "Setup" }],
          },
          {
            type: "codeBlock",
            id: "cb-1",
            attrs: { language: "ts" },
            content: [{ type: "text", text: "const mode = 'dark';" }],
          },
        ]) as PublicationManifestV3["documents"][number]["body"],
        bindings: { assets: [], snippets: [], documents: [], apis: [] },
      },
      {
        documentId: "doc_2",
        spaceId: "spc_1",
        revision: 9,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Internal",
        title: "Architecture",
        route: "/en/architecture",
        body: kdoc([
          {
            type: "paragraph",
            id: "p-arch",
            content: [{ type: "text", text: "Architecture overview." }],
          },
        ]) as PublicationManifestV3["documents"][number]["body"],
        bindings: { assets: [], snippets: [], documents: [], apis: [] },
      },
    ],
    snippets: [],
    faqs: withFaqs
      ? [
          {
            scope: "project",
            projectId: "prj_1",
            faqId: "faq_1",
            revision: 5,
            locale: { target: "en", actual: "en", fallback: false },
            audience: "Public",
            title: "How does build differ?",
            route: "/en/faq/faq_1",
            payload: {
              path: "faqs/faq_1-r5-en.json",
              sha256: FAQ_PAYLOAD.sha256,
              mediaType: "application/json",
            },
          },
        ]
      : [],
    apis: withApis
      ? [
          {
            scope: "project",
            projectId: "prj_1",
            apiDefinitionId: "api_1",
            definitionRevision: 2,
            apiVersion: "1.0.0",
            locale: { target: "en", actual: "en", fallback: false },
            audience: "Public",
            title: "Platform API",
            route: "/en/api/platform",
            payload: {
              path: "apis/api_1-r2-en.json",
              sha256: API_PAYLOAD.sha256,
              mediaType: "application/json",
            },
          },
        ]
      : [],
    assets: [
      {
        assetId: "asset_logo_light",
        version: 2,
        resource: {
          path: "assets/logo-light-v2.png",
          sha256: PNG_SHA,
          mediaType: "image/png",
        },
        defaultAltText: "Light Logo",
      },
      {
        assetId: "asset_logo_dark",
        version: 3,
        resource: {
          path: "assets/logo-dark-v3.png",
          sha256: PNG_SHA,
          mediaType: "image/png",
        },
        defaultAltText: "Dark Logo",
      },
      {
        assetId: "asset_favicon",
        version: 1,
        resource: {
          path: "assets/favicon-v1.png",
          sha256: PNG_SHA,
          mediaType: "image/png",
        },
        defaultAltText: "Favicon",
      },
    ],
    resolution: { hidden: [], archivedSpaces: [] },
    excerpts: [],
  };
}

// ---------------------------------------------------------------------------
// Unit tests for dual-mode theme, dark adaptation, URL & asset safety

test("all 5 templates expose distinct light/dark palettes and defaults", () => {
  const keys = [
    "help-center",
    "developer-portal",
    "internal-knowledge",
    "partner-portal",
    "blank",
  ] as const;
  const brands = new Set<string>();
  for (const key of keys) {
    const m = buildV3Manifest({ template: key });
    assert.equal(resolveTemplateKey(m), key);
    const app = resolveSiteAppearance(m);
    assert.equal(app.templateKey, key);
    brands.add(SITE_TEMPLATE_PRESETS[key].lightTokens.brandPrimary);
    assert.ok(
      hexContrastRatio(
        SITE_TEMPLATE_PRESETS[key].darkTokens.brandPrimary,
        SITE_TEMPLATE_PRESETS[key].darkTokens.containerBackground,
      ) >= 4.5,
      `${key} dark brand must pass WCAG AA`,
    );
  }
  assert.equal(brands.size, 5);
  assert.equal(
    resolveSiteAppearance(buildV3Manifest({ template: "blank" })).homeMode,
    "first-doc",
  );
  assert.equal(
    resolveSiteAppearance(buildV3Manifest({ template: "developer-portal" }))
      .contentWidth,
    "wide",
  );
});

test("legacy V1/V2/old-V3 manifests adapt custom brandPrimary for dark mode deterministically", () => {
  const legacyV1 = {
    schema: "publication",
    version: 1,
    publicationId: "pub_legacy",
    site: {
      siteId: "site_legacy",
      projectId: "prj_1",
      name: "Legacy Site",
      access: { mode: "public" },
    },
    theme: {
      name: "AirPLM",
      tokens: {
        primaryColor: "#1E3A8A",
        backgroundColor: "#FFFFFF",
        textColor: "#0F172A",
        fontFamily: "system-serif",
      },
    },
    locales: { default: "en", targets: ["en"], missingTranslation: "hide" },
    productVersion: null,
    navigation: [],
    documents: [],
    snippets: [],
    faqs: [],
    apis: [],
    assets: [],
    resolution: { hidden: [], archivedSpaces: [] },
  } as unknown as PublicationManifest;

  assert.equal(resolveTemplateKey(legacyV1), "help-center");
  const dual = resolveDualModeTheme(legacyV1, null);
  assert.equal(dual.light.brandPrimary, "#1E3A8A");
  assert.ok(
    hexContrastRatio(dual.dark.brandPrimary, dual.dark.containerBackground) >=
      4.5,
    "dark brand must be lightened to >= 4.5:1 for dark container",
  );
  const vars = readerThemeVars(legacyV1, null);
  assert.equal(vars["--reader-brand-light"], "#1E3A8A");
  assert.match(vars["--reader-font"] ?? "", /Georgia/);
});

test("safeAppearanceUrl and resolveSiteAppearance block XSS schemes and over-limit links", () => {
  assert.equal(safeAppearanceUrl("/en/guide"), "/en/guide");
  assert.equal(
    safeAppearanceUrl("https://example.com/docs"),
    "https://example.com/docs",
  );
  assert.equal(safeAppearanceUrl("javascript:alert(1)"), null);
  assert.equal(safeAppearanceUrl("data:text/html,<script>"), null);
  assert.equal(safeAppearanceUrl("//evil.example"), null);

  const m = buildV3Manifest({
    template: "help-center",
    appearance: {
      colorMode: "system",
      homeMode: "portal",
      contentWidth: "standard",
      brandSubtitle: "自定义支持",
      logo: {
        assetId: "missing_asset",
        version: 1,
        resourcePath: "assets/missing.png",
      },
      announcement: {
        enabled: true,
        text: "Maintenance window",
        linkLabel: "Details",
        linkUrl: "javascript:alert(1)",
      },
      hero: {
        cliCommand: "should-be-ignored-outside-dev-portal",
        quickTopics: [
          { label: "Safe", url: "/en/quickstart" },
          { label: "Bad", url: "javascript:void(0)" },
        ],
      },
      headerLinks: [
        { label: "1", url: "/en/1" },
        { label: "2", url: "/en/2" },
        { label: "3", url: "/en/3" },
        { label: "4", url: "/en/4" },
        { label: "5", url: "/en/5" },
        { label: "6-overflow", url: "/en/6" },
      ],
    },
  });
  const app = resolveSiteAppearance(m);
  assert.equal(app.logoPath, null, "dangling logo asset must degrade to null");
  assert.equal(
    app.announcement?.linkUrl,
    null,
    "unsafe announcement link blocked",
  );
  assert.equal(
    app.hero.cliCommand,
    null,
    "cliCommand only renders for developer-portal",
  );
  assert.equal(app.hero.quickTopics.length, 1);
  assert.equal(app.headerLinks.length, 5);
  assert.equal(firstVisibleDocument(m, "en")?.documentId, "doc_1");
});

// ---------------------------------------------------------------------------
// Multi-site SSR server verification across all 5 templates, degradation & restricted

const SITES: Record<
  string,
  {
    siteId: string;
    mountPrefix: string;
    accessMode: "public" | "restricted";
    buildId: string;
    manifest: PublicationManifestV3;
  }
> = {
  "hc.example.test": {
    siteId: "site_hc",
    mountPrefix: "/s/hc",
    accessMode: "public",
    buildId: "bld_hc",
    manifest: buildV3Manifest({
      siteId: "site_hc",
      template: "help-center",
      appearance: {
        colorMode: "system",
        homeMode: "portal",
        contentWidth: "standard",
        brandSubtitle: "客户支持中心",
        logo: {
          assetId: "asset_logo_light",
          version: 2,
          resourcePath: "assets/logo-light-v2.png",
        },
        darkLogo: {
          assetId: "asset_logo_dark",
          version: 3,
          resourcePath: "assets/logo-dark-v3.png",
        },
        favicon: {
          assetId: "asset_favicon",
          version: 1,
          resourcePath: "assets/favicon-v1.png",
        },
        announcement: {
          enabled: true,
          text: "V3 新版帮助中心上线",
          linkLabel: "查看快速开始",
          linkUrl: "/en/quickstart",
        },
        headerLinks: [
          { label: "状态页", url: "https://status.example.com" },
          { label: "BadJS", url: "javascript:alert(1)" },
        ],
        footer: {
          copyright: "© 2026 Acme Help",
          columns: [
            {
              title: "支持",
              links: [{ label: "快速开始", url: "/en/quickstart" }],
            },
          ],
        },
      },
    }),
  },
  "dev.example.test": {
    siteId: "site_dev",
    mountPrefix: "/s/dev",
    accessMode: "public",
    buildId: "bld_dev",
    manifest: buildV3Manifest({
      siteId: "site_dev",
      template: "developer-portal",
      withApis: true,
      withFaqs: false,
      appearance: {
        colorMode: "dark",
        homeMode: "portal",
        contentWidth: "wide",
        hero: {
          title: "Build on Acme",
          subtitle: "SDKs & Contracts",
          cliCommand: "npx @acme/cli init",
        },
      },
    }),
  },
  "dev-noapi.example.test": {
    siteId: "site_dev_noapi",
    mountPrefix: "",
    accessMode: "public",
    buildId: "bld_dev_noapi",
    manifest: buildV3Manifest({
      siteId: "site_dev_noapi",
      template: "developer-portal",
      withApis: false,
      withFaqs: false,
    }),
  },
  "ik.example.test": {
    siteId: "site_ik",
    mountPrefix: "/s/ik",
    accessMode: "restricted",
    buildId: "bld_ik",
    manifest: buildV3Manifest({
      siteId: "site_ik",
      accessMode: "restricted",
      template: "internal-knowledge",
      withApis: false,
      withFaqs: true,
      appearance: {
        colorMode: "light",
        homeMode: "portal",
        contentWidth: "standard",
        favicon: {
          assetId: "asset_favicon",
          version: 1,
          resourcePath: "assets/favicon-v1.png",
        },
      },
    }),
  },
  "pp.example.test": {
    siteId: "site_pp",
    mountPrefix: "",
    accessMode: "public",
    buildId: "bld_pp",
    manifest: buildV3Manifest({
      siteId: "site_pp",
      template: "partner-portal",
    }),
  },
  "rich.example.test": {
    siteId: "site_rich",
    mountPrefix: "",
    accessMode: "public",
    buildId: "bld_rich",
    manifest: RICH_MANIFEST,
  },
  "blank.example.test": {
    siteId: "site_blank",
    mountPrefix: "",
    accessMode: "public",
    buildId: "bld_blank",
    manifest: buildV3Manifest({
      siteId: "site_blank",
      template: "blank",
      appearance: {
        colorMode: "light",
        homeMode: "first-doc",
        contentWidth: "standard",
      },
    }),
  },
};

function httpReq(
  port: number,
  reqPath: string,
  host: string,
  headers: Record<string, string> = {},
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: reqPath,
        method: "GET",
        headers: { host, ...headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

let core: http.Server;
let corePort = 0;
let renderer: ChildProcess | null = null;
let rendererPort = 0;
let cacheRoot = "";

before(async () => {
  const repoRoot = getRepositoryRoot();
  const siteRendererDir = path.join(repoRoot, "apps/site-renderer");
  const outDir = ensureSiteRendererBuild({ mode: "multi-site" });

  core = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/api/v1/internal/runtime/resolve") {
      const host = url.searchParams.get("host") ?? "";
      const site = SITES[host];
      if (!site) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: "NOT_FOUND" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          matched: true,
          entrypointId: `ep_${site.siteId}`,
          siteId: site.siteId,
          organizationId: "org_1",
          mountPrefix: site.mountPrefix,
          servingState: "serving",
          accessMode: site.accessMode,
          activePublicationId: site.manifest.publicationId,
          activeBuildId: site.buildId,
          canonicalBaseUrl: `http://${host}${site.mountPrefix}`,
        }),
      );
      return;
    }

    const pubMatch = url.pathname.match(
      /^\/api\/v1\/public\/sites\/([^/]+)\/publication(\/resources)?$/,
    );
    if (pubMatch) {
      const siteId = pubMatch[1];
      const site = Object.values(SITES).find((s) => s.siteId === siteId);
      if (!site) {
        res.writeHead(404);
        res.end();
        return;
      }
      if (site.accessMode === "restricted") {
        const cookie = req.headers.cookie ?? "";
        if (!cookie.includes("docfabric_session=valid")) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ code: "UNAUTHORIZED" }));
          return;
        }
      }
      const preset =
        SITE_TEMPLATE_PRESETS[
          site.manifest.theme.name as keyof typeof SITE_TEMPLATE_PRESETS
        ] ?? SITE_TEMPLATE_PRESETS["help-center"];
      if (!pubMatch[2]) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            siteId: site.siteId,
            publicationId: site.manifest.publicationId,
            buildId: site.buildId,
            manifest: site.manifest,
            effectiveTheme: preset.lightTokens,
          }),
        );
        return;
      }
      const resourcePath = url.searchParams.get("path") ?? "";
      let bytes: Buffer | null = null;
      let sha = "";
      if (resourcePath === "faqs/faq_1-r5-en.json") {
        bytes = FAQ_PAYLOAD.bytes;
        sha = FAQ_PAYLOAD.sha256;
      } else if (resourcePath === "apis/api_1-r2-en.json") {
        bytes = API_PAYLOAD.bytes;
        sha = API_PAYLOAD.sha256;
      } else if (resourcePath.startsWith("assets/")) {
        bytes = PNG_BYTES;
        sha = PNG_SHA;
      }
      if (!bytes) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ sha256: sha, content: bytes.toString("base64") }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => core.listen(0, "127.0.0.1", resolve));
  corePort = (core.address() as { port: number }).port;

  cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-t040-cache-"));
  const portProbe = http.createServer();
  await new Promise<void>((resolve) =>
    portProbe.listen(0, "127.0.0.1", resolve),
  );
  rendererPort = (portProbe.address() as { port: number }).port;
  await new Promise<void>((resolve) => portProbe.close(() => resolve()));

  renderer = spawn(process.execPath, [path.join(outDir, "server/entry.mjs")], {
    cwd: siteRendererDir,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(rendererPort),
      DOCFABRIC_CORE_URL: `http://127.0.0.1:${corePort}/api/v1`,
      DOCFABRIC_RENDERER_SECRET: "t040-renderer-secret-value",
      DOCFABRIC_RENDERER_CACHE_DIR: cacheRoot,
      DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const probe = await httpReq(rendererPort, "/_healthz", "localhost");
      if (probe.status === 200) break;
    } catch {
      // wait
    }
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(async () => {
  renderer?.kill("SIGTERM");
  await new Promise<void>((resolve) => core.close(() => resolve()));
  if (cacheRoot) fs.rmSync(cacheRoot, { recursive: true, force: true });
});

test("help-center renders appearance, frozen logos/favicon, dynamic nav, and upgraded FAQ", async () => {
  const home = await httpReq(rendererPort, "/s/hc", "hc.example.test");
  assert.equal(home.status, 200);
  assert.match(home.body, /data-template="help-center"/);
  assert.match(home.body, /data-color-pref="system"/);
  assert.match(home.body, /data-test="color-mode-toggle"/);
  assert.match(home.body, /客户支持中心/);
  assert.match(home.body, /V3 新版帮助中心上线/);
  assert.match(home.body, /\/s\/hc\/_pub\/bld_hc\/assets\/logo-light-v2\.png/);
  assert.match(home.body, /\/s\/hc\/_pub\/bld_hc\/assets\/logo-dark-v3\.png/);
  assert.match(home.body, /\/s\/hc\/_pub\/bld_hc\/assets\/favicon-v1\.png/);
  assert.match(home.body, /https:\/\/status\.example\.com/);
  assert.ok(
    !home.body.includes("javascript:alert"),
    "unsafe link must be stripped",
  );
  assert.match(home.body, /© 2026 Acme Help/);
  // The footer renders only what the author configured: one column with one
  // link is a single row (a labelled grid would need two titled columns).
  assert.match(home.body, /data-footer-mode="compact"/);
  assert.match(home.body, /class="footer-inline-link"[^>]*>\s*快速开始/);
  assert.ok(
    !home.body.includes("footer-col-title"),
    "a single configured column renders no column heading",
  );
  assert.ok(!home.body.includes("site_hc"), "no siteId leakage");
  assert.ok(!home.body.includes("127.0.0.1"), "no coreBaseUrl leakage");
  // The home FAQ answer keeps the canonical `.kdoc-body` scope: every
  // kdoc-renderer rule (tabs/steps/tables/typography) is rooted there, so a
  // card without the wrapper renders raw HTML. Regression for the FAQ card.
  assert.match(
    home.body,
    /<div class="hc-faq-panel">\s*<div class="kdoc-body">\s*<p id="faq-p1"/,
    "home FAQ answer is wrapped in .kdoc-body",
  );
  // 首页折叠箭头与 FAQ 列表页同款：由 CSS ::after 绘制并在展开时旋转，
  // 不再依赖「▾」字面量（跨字体可能渲染成带方框的替代字形）。
  assert.ok(
    !home.body.includes("hc-faq-chevron") && !home.body.includes("▾"),
    "home FAQ chevron is drawn by CSS, not a literal glyph",
  );
  const readerCss = fs.readFileSync(
    new URL("../styles/reader.css", import.meta.url),
    "utf8",
  );
  assert.match(
    readerCss,
    /\.hc-faq-summary::after\s*\{[^}]*border-right/,
    "home FAQ summary draws a CSS chevron",
  );
  assert.match(
    readerCss,
    /\.hc-faq-item\[open\]\s*>\s*\.hc-faq-summary::after\s*\{[^}]*rotate\(225deg\)/,
    "home FAQ chevron flips when the item opens",
  );
  // FAQ 列表页卡片与首页一致：分类 chip 与问题标题同一行（窄屏整体换行）。
  assert.match(
    readerCss,
    /\.faq-item-summary\s*\{[^}]*display:\s*flex/,
    "FAQ index cards keep the category chips and question title in one row",
  );
  assert.ok(
    !/\.faq-item-meta\s*\{[^}]*margin-bottom/.test(readerCss),
    "FAQ index meta no longer forces the question onto its own line",
  );
  assert.match(
    readerCss,
    /\.faq-item summary::after\s*\{[^}]*translateY\(-50%\) rotate\(45deg\)/,
    "FAQ index chevron stays vertically centered in the summary row",
  );

  const faq = await httpReq(rendererPort, "/s/hc/en/faq", "hc.example.test");
  assert.equal(faq.status, 200);
  assert.match(faq.body, /data-faq-inline-filter/);
  assert.match(faq.body, /Revision r5/);
  assert.match(faq.body, /Related document: Quickstart/);
  assert.ok(
    !faq.body.includes("article-container-wide"),
    "FAQ index narrows back to the standard reading column",
  );
  assert.ok(
    !faq.body.includes("faq-eyebrow") && !faq.body.includes("faq-search-form"),
    "FAQ index removes eyebrow badge and duplicate hero search form",
  );
  assert.match(
    faq.body,
    /data-faq-global-search[^>]*href="\/s\/hc\/search\?kind=faq(?:&amp;|&#38;|&)locale=en"|href="\/s\/hc\/search\?kind=faq(?:&amp;|&#38;|&)locale=en"[^>]*data-faq-global-search/,
  );
  // Same scope requirement for the FAQ index card.
  assert.match(
    faq.body,
    /<div class="faq-item-body">\s*<div class="kdoc-body">\s*<p id="faq-p1"/,
    "FAQ index card answer is wrapped in .kdoc-body",
  );

  const doc = await httpReq(
    rendererPort,
    "/s/hc/en/quickstart",
    "hc.example.test",
  );
  assert.equal(doc.status, 200);
  assert.match(doc.body, /class="tok-kw">const</);
  assert.match(doc.body, /class="tok-str">&#039;dark&#039;</);
  assert.ok(
    !doc.body.includes('data-test="site-footer"'),
    "document page omits the site footer",
  );
});

test("developer-portal renders dual-column hero, CLI bar, and degrades gracefully without API/FAQ", async () => {
  const dev = await httpReq(rendererPort, "/s/dev", "dev.example.test");
  assert.equal(dev.status, 200);
  assert.match(dev.body, /data-template="developer-portal"/);
  assert.match(dev.body, /data-width="wide"/);
  assert.match(dev.body, /data-mode="dark"/);
  assert.match(dev.body, /npx @acme\/cli init/);
  assert.match(dev.body, /Trigger build/);
  assert.match(dev.body, /API Reference/);
  assert.ok(!dev.body.includes(">FAQ<"), "FAQ nav hidden when faqs=[]");
  assert.ok(
    !dev.body.includes("Publication V") &&
      !dev.body.includes("dev-kicker") &&
      !dev.body.includes("dev-guide-index"),
    "developer-portal hides Publication V kicker and 01/02 decorative indices",
  );

  const noApi = await httpReq(rendererPort, "/", "dev-noapi.example.test");
  assert.equal(noApi.status, 200);
  assert.match(noApi.body, /Quick start example/);
  assert.ok(
    !noApi.body.includes("API contract list"),
    "API table hidden when apis=[]",
  );
  assert.ok(
    !noApi.body.includes("API Reference"),
    "API nav hidden when apis=[]",
  );
  assert.ok(!noApi.body.includes("nav-disabled"), "no grayed-out placeholder");
});

test("internal-knowledge maintains restricted auth & no-store headers and renders workbench", async () => {
  const anon = await httpReq(rendererPort, "/s/ik", "ik.example.test");
  assert.equal(anon.status, 401);
  assert.equal(anon.headers["cache-control"], "no-store, private");
  assert.match(String(anon.headers.vary), /Cookie/i);

  const authed = await httpReq(rendererPort, "/s/ik", "ik.example.test", {
    cookie: "docfabric_session=valid",
  });
  assert.equal(authed.status, 200);
  assert.equal(authed.headers["cache-control"], "no-store, private");
  assert.match(authed.body, /data-template="internal-knowledge"/);
  assert.match(authed.body, /Space tree overview/);
  assert.match(authed.body, /Recently approved revisions/);
  assert.match(authed.body, /\/s\/ik\/publication\/assets\/favicon-v1\.png/);
  assert.ok(!authed.body.includes("site_ik"));
  assert.ok(
    !authed.body.includes("ik-rev-pill") && !/>r\d+</.test(authed.body),
    "internal-knowledge hides rN revision pills on home cards and rows",
  );

  const doc = await httpReq(
    rendererPort,
    "/s/ik/en/architecture",
    "ik.example.test",
    {
      cookie: "docfabric_session=valid",
    },
  );
  assert.equal(doc.status, 200);
  assert.match(doc.body, /data-test="ik-doc-meta"/);
  assert.match(doc.body, /Audience: Internal/);
});

test("an unconfigured Site renders no footer at all", async () => {
  // `dev.example.test` has no `appearance.footer`: nothing is invented, no
  // article links and no technical copy.
  const page = await httpReq(rendererPort, "/s/dev", "dev.example.test");
  assert.equal(page.status, 200);
  assert.ok(
    !page.body.includes('data-test="site-footer"'),
    "an unconfigured Site renders no <footer> element",
  );
  assert.ok(
    !page.body.includes("footer-inline-link"),
    "no derived navigation is injected into the footer",
  );
  assert.ok(
    !page.body.includes("publication snapshot"),
    "no technical snapshot copy is invented",
  );

  // The rich Publication does not change that: the footer is configuration,
  // not a function of how many documents exist.
  const rich = await httpReq(rendererPort, "/", "rich.example.test");
  assert.equal(rich.status, 200);
  assert.ok(!rich.body.includes('data-test="site-footer"'));
});

test("partner-portal renders resource stats & blank with first-doc renders first document at root", async () => {
  const pp = await httpReq(rendererPort, "/", "pp.example.test");
  assert.equal(pp.status, 200);
  assert.match(pp.body, /data-template="partner-portal"/);
  assert.match(pp.body, /Published resources at a glance/);
  assert.match(pp.body, /Browse by partnership scenario/);
  assert.ok(
    !pp.body.includes("Publication V") && !pp.body.includes("pp-scenario-tag"),
    "partner-portal hides Publication V protocol row and 01/02 scenario tags",
  );

  const blank = await httpReq(rendererPort, "/", "blank.example.test");
  assert.equal(blank.status, 200);
  assert.match(blank.body, /data-template="blank"/);
  assert.match(
    blank.body,
    /<h1 class="article-title"[^>]*>\s*Quickstart\s*<\/h1>/,
  );
  assert.match(blank.body, /class="tok-kw">const</);
});
