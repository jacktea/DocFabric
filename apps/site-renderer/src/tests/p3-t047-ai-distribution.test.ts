// P3-T047 tests: AI-Ready distribution (/llms.txt, /llms-full.txt, *.md),
// restricted-site auth & zero-leakage headers, Copy as Markdown UI/i18n/DOM
// interactions, and DOCFABRIC_RENDERER_MODE=export static export artifacts.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Window } from "happy-dom";
import { chromium } from "playwright";
import type { PublicationManifestV3 } from "../types";
import {
  buildLlmsFullTxt,
  buildLlmsTxt,
  formatStaticRedirectsFile,
  isAiDistributionPath,
  renderMarkdownPage,
} from "../lib/aiDistribution.ts";
import {
  getFixtureDirectory,
  getRepositoryRoot,
  type ReaderSource,
} from "../lib/loader.ts";
import { mountCopyMarkdown } from "../lib/readerInteractions.ts";
import { readerMessages } from "../lib/readerI18n.ts";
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
    bindings: {
      assets: [],
      snippets: [],
      documents: [
        {
          blockId: "faq-rel-1",
          documentId: "doc_1",
          targetLocale: "en",
        },
      ],
      apis: [],
    },
    categories: [{ categoryId: "cat-1", name: "General", sortOrder: 1 }],
  };
  const bytes = Buffer.from(JSON.stringify(payload), "utf8");
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  return { bytes, sha256 };
}

const FAQ_PAYLOAD = makeFaqPayload(
  "How to configure AI endpoints?",
  "Enable llmsTxtEnabled and markdownEndpointsEnabled in distribution settings.",
);

function makeRichManifest(options: {
  siteId: string;
  publicationId: string;
  name: string;
  mode: "public" | "restricted";
  routePrefix?: string;
  extraLongDocs?: number;
}): PublicationManifestV3 {
  const prefix = options.routePrefix ?? "";
  const docs: PublicationManifestV3["documents"] = [
    {
      documentId: "doc_1",
      spaceId: "spc_1",
      revision: 3,
      locale: { target: "en", actual: "en", fallback: false },
      audience: options.mode === "public" ? "Public" : "Internal",
      title: "Getting Started",
      route: `${prefix}/en/v1/guide`,
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "heading",
            id: "h-overview",
            attrs: { level: 2 },
            content: [{ type: "text", text: "Overview" }],
          },
          {
            type: "paragraph",
            id: "p-1",
            content: [
              {
                type: "text",
                text: "Read the ",
              },
              {
                type: "text",
                text: "API guide",
                marks: [
                  {
                    type: "documentLink",
                    attrs: {
                      occurrenceId: "occ-1",
                      documentId: "doc_2",
                      blockId: "h-details",
                    },
                  },
                ],
              },
              { type: "text", text: " for advanced options." },
            ],
          },
        ],
      },
      bindings: {
        assets: [],
        snippets: [],
        documents: [
          {
            blockId: "p-1",
            occurrenceId: "occ-1",
            documentId: "doc_2",
            targetLocale: "en",
          },
        ],
        apis: [],
      },
    },
    {
      documentId: "doc_2",
      spaceId: "spc_1",
      revision: 2,
      locale: { target: "en", actual: "en", fallback: false },
      audience: options.mode === "public" ? "Public" : "Internal",
      title: "Advanced Configuration",
      route: `${prefix}/en/v1/advanced`,
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "heading",
            id: "h-details",
            attrs: { level: 2 },
            content: [{ type: "text", text: "Details" }],
          },
          {
            type: "paragraph",
            id: "p-adv",
            content: [
              { type: "text", text: "中文多字节内容与 configuration details." },
            ],
          },
        ],
      },
      bindings: { assets: [], snippets: [], documents: [], apis: [] },
    },
    {
      documentId: "doc_1",
      spaceId: "spc_1",
      revision: 3,
      locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
      audience: options.mode === "public" ? "Public" : "Internal",
      title: "快速开始",
      route: `${prefix}/zh-CN/v1/guide`,
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: "p-zh",
            content: [{ type: "text", text: "这是中文快速开始指南。" }],
          },
        ],
      },
      bindings: { assets: [], snippets: [], documents: [], apis: [] },
    },
  ];

  const navEnChildren: PublicationManifestV3["navigation"][number]["items"] = [
    {
      kind: "page",
      id: "pg-1",
      label: "Getting Started",
      target: { kind: "document", documentId: "doc_1" },
    },
    {
      kind: "page",
      id: "pg-2",
      label: "Advanced Configuration",
      target: { kind: "document", documentId: "doc_2" },
    },
  ];

  const extraCount = options.extraLongDocs ?? 0;
  for (let i = 0; i < extraCount; i += 1) {
    const id = `doc_extra_${i}`;
    docs.push({
      documentId: id,
      spaceId: "spc_1",
      revision: 1,
      locale: { target: "en", actual: "en", fallback: false },
      audience: "Public",
      title: `Long Guide ${i + 1}`,
      route: `${prefix}/en/v1/long-${i + 1}`,
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: `p-extra-${i}`,
            content: [
              {
                type: "text",
                text: `文档段落 ${i + 1} `.repeat(700),
              },
            ],
          },
        ],
      },
      bindings: { assets: [], snippets: [], documents: [], apis: [] },
    });
    navEnChildren.push({
      kind: "page",
      id: `pg-extra-${i}`,
      label: `Long Guide ${i + 1}`,
      target: { kind: "document", documentId: id },
    });
  }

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
          subtitle: "Authoritative product docs and API contracts.",
        },
      },
    },
    locales: {
      default: "en",
      targets: ["en", "zh-CN"],
      missingTranslation: "hide",
    },
    navigation: [
      {
        targetLocale: "en",
        items: [
          {
            kind: "group",
            id: "grp-en",
            label: "Guides",
            children: navEnChildren,
          },
        ],
      },
      {
        targetLocale: "zh-CN",
        items: [
          {
            kind: "group",
            id: "grp-zh",
            label: "指南",
            children: [
              {
                kind: "page",
                id: "pg-zh-1",
                label: "快速开始",
                target: { kind: "document", documentId: "doc_1" },
              },
            ],
          },
        ],
      },
    ],
    documents: docs,
    snippets: [],
    faqs: [
      {
        scope: "project",
        projectId: "prj_1",
        faqId: "faq-1",
        revision: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "How to configure AI endpoints?",
        route: `${prefix}/en/faq/faq-1`,
        payload: {
          path: "faqs/faq-1.json",
          sha256: FAQ_PAYLOAD.sha256,
          mediaType: "application/json",
        },
      },
    ],
    apis: [
      {
        scope: "project",
        projectId: "airplm",
        apiDefinitionId: "airplm-users-api",
        definitionRevision: 9,
        apiVersion: "2026-01",
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "AirPLM Users API",
        route: `${prefix}/en/v1/api-users`,
        payload: {
          path: "api/airplm-users-r9-en.json",
          sha256: API_SHA,
          mediaType: "application/json",
        },
      },
    ],
    assets: [],
    excerpts: [],
    resolution: { hidden: [], archivedSpaces: [] },
  };
}

function makeSource(options: {
  manifest: PublicationManifestV3;
  canonicalBaseUrl?: string | null;
  mountPrefix?: string;
  llmsFullMaxBytes?: number;
}): ReaderSource {
  const payloads = new Map<string, Buffer>([
    ["faqs/faq-1.json", FAQ_PAYLOAD.bytes],
    ["api/airplm-users-r9-en.json", API_BYTES],
  ]);
  return {
    mode: "remote",
    manifest: options.manifest,
    effectiveTheme: THEME,
    publicationId: options.manifest.publicationId,
    buildId: "bld_test",
    assetPrefix: "/_pub/bld_test/",
    payloads,
    mountPrefix: options.mountPrefix ?? "",
    managed: true,
    canonicalBaseUrl: options.canonicalBaseUrl ?? "https://docs.example.com",
    distribution: {
      robotsDisallowAll: false,
      robotsExtraRules: "",
      llmsTxtEnabled: true,
      llmsFullTxtEnabled: true,
      llmsFullMaxBytes: options.llmsFullMaxBytes ?? 2_097_152,
      markdownEndpointsEnabled: true,
      mcpEnabled: true,
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Pure unit tests for aiDistribution.ts

test("buildLlmsTxt generates ordered Documents, FAQs, and API Reference links", () => {
  const manifest = makeRichManifest({
    siteId: "site_unit",
    publicationId: "pub_unit",
    name: "AirPLM Docs",
    mode: "public",
  });
  const source = makeSource({
    manifest,
    canonicalBaseUrl: "https://docs.example.com/s/help",
    mountPrefix: "/s/help",
  });
  const txt = buildLlmsTxt(source);
  assert.ok(txt.startsWith("# AirPLM Docs\n"));
  assert.ok(txt.includes("> Authoritative product docs and API contracts."));
  assert.ok(txt.includes("- Base URL: https://docs.example.com/s/help"));
  assert.ok(txt.includes("- Default Locale: en"));
  assert.ok(
    txt.includes(
      "- [Getting Started](https://docs.example.com/s/help/en/v1/guide.md): Read the API guide for advanced options.",
    ),
  );
  assert.ok(
    txt.includes(
      "- [How to configure AI endpoints?](https://docs.example.com/s/help/en/faq/faq-1.md)",
    ),
  );
  assert.ok(
    txt.includes(
      "- [AirPLM Users API](https://docs.example.com/s/help/en/v1/api-users.md)",
    ),
  );
  // Default locale (en) appears before zh-CN
  assert.ok(txt.indexOf("/en/v1/guide.md") < txt.indexOf("/zh-CN/v1/guide.md"));
});

test("buildLlmsFullTxt concatenates in canonical order and truncates strictly at document boundaries by UTF-8 bytes", () => {
  const manifest = makeRichManifest({
    siteId: "site_trunc",
    publicationId: "pub_trunc",
    name: "AirPLM Docs",
    mode: "public",
  });
  const source = makeSource({ manifest });

  const full = buildLlmsFullTxt(source);
  assert.equal(full.truncated, false);
  assert.equal(full.includedPages, 5);
  assert.equal(full.totalPages, 5);
  assert.equal(full.headers["x-docfabric-truncated"], "false");
  assert.equal(full.headers["x-docfabric-included-pages"], "5");
  assert.equal(full.headers["x-docfabric-total-pages"], "5");
  // Ordering: Getting Started -> Advanced -> 快速开始 -> FAQ -> API
  const idxDoc1 = full.body.indexOf("# Getting Started");
  const idxDoc2 = full.body.indexOf("# Advanced Configuration");
  const idxZh = full.body.indexOf("# 快速开始");
  const idxFaq = full.body.indexOf("# How to configure AI endpoints?");
  const idxApi = full.body.indexOf("# AirPLM Users API");
  assert.ok(
    idxDoc1 < idxDoc2 && idxDoc2 < idxZh && idxZh < idxFaq && idxFaq < idxApi,
  );

  // Truncate with a tight UTF-8 byte budget (covers multibyte CJK)
  const limited = buildLlmsFullTxt(source, { maxBytes: 1200 });
  assert.equal(limited.truncated, true);
  assert.equal(limited.headers["x-docfabric-truncated"], "true");
  assert.ok(limited.includedPages >= 1 && limited.includedPages < 5);
  assert.equal(limited.totalPages, 5);
  assert.ok(
    Buffer.byteLength(limited.body, "utf8") <= 1200,
    `UTF-8 byteLength ${Buffer.byteLength(limited.body, "utf8")} must be <= 1200`,
  );
  assert.ok(limited.body.includes("## Truncated"));
  assert.ok(limited.body.includes("# Getting Started"));
  // Next included doc must be complete if present, or completely excluded
  if (limited.body.includes("# Advanced Configuration")) {
    assert.ok(limited.body.includes("中文多字节内容与 configuration details."));
  } else {
    assert.ok(!limited.body.includes("中文多字节内容"));
  }
});

test("renderMarkdownPage handles /index.md, documents (rewriting documentLinks to .md), FAQs, APIs, and legacy basePath", () => {
  const manifest = makeRichManifest({
    siteId: "site_md",
    publicationId: "pub_md",
    name: "Legacy Base Site",
    mode: "public",
    routePrefix: "/docs",
  });
  (manifest as unknown as { generatedAt: string }).generatedAt =
    "2026-12-10T08:00:00Z";
  const source = makeSource({
    manifest,
    canonicalBaseUrl: "https://docs.example.com",
    mountPrefix: "",
  });

  const indexMd = renderMarkdownPage(source, "/index.md");
  assert.ok(indexMd);
  assert.ok(indexMd.includes('title: "Legacy Base Site"'));
  assert.ok(indexMd.includes('route: "/"'));
  assert.ok(indexMd.includes('updatedAt: "2026-12-10T08:00:00Z"'));
  assert.ok(indexMd.includes("[Getting Started](/docs/en/v1/guide.md)"));

  // Both legacy-prefixed and stripped routes resolve
  const docExact = renderMarkdownPage(source, "/docs/en/v1/guide.md");
  const docStripped = renderMarkdownPage(source, "/en/v1/guide.md");
  assert.ok(docExact);
  assert.equal(docExact, docStripped);
  assert.ok(docExact.includes('title: "Getting Started"'));
  assert.ok(
    docExact.includes('url: "https://docs.example.com/docs/en/v1/guide"'),
  );
  assert.ok(
    docExact.includes("[API guide](/docs/en/v1/advanced.md#h-details)"),
  );

  const faqMd = renderMarkdownPage(source, "/docs/en/faq/faq-1.md");
  assert.ok(faqMd);
  assert.ok(faqMd.includes("# How to configure AI endpoints?"));
  assert.ok(faqMd.includes("Enable llmsTxtEnabled"));
  assert.ok(faqMd.includes("[Getting Started](/docs/en/v1/guide.md)"));

  const apiMd = renderMarkdownPage(source, "/docs/en/v1/api-users.md");
  assert.ok(apiMd);
  assert.ok(apiMd.includes("# AirPLM Users API"));
  assert.ok(apiMd.includes("## Operations"));
  assert.ok(apiMd.includes("`GET /users`"));
  assert.ok(apiMd.includes("`POST /users`"));
  assert.ok(apiMd.includes("## Schemas"));
  assert.ok(apiMd.includes("CreateUserRequest"));

  assert.equal(renderMarkdownPage(source, "/missing.md"), null);
  assert.equal(isAiDistributionPath("/llms.txt"), true);
  assert.equal(isAiDistributionPath("/llms-full.txt"), true);
  assert.equal(isAiDistributionPath("/en/v1/guide.md"), true);
  assert.equal(isAiDistributionPath("/.md"), false);
});

test("mountCopyMarkdown copies inline or fetched markdown, updates aria-live status, and exposes .md fallback on clipboard failure", async () => {
  const win = new Window({ url: "https://docs.example.com/en/v1/guide" });
  const doc = win.document as unknown as Document;

  const copiedWrites: string[] = [];
  Object.defineProperty(win.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copiedWrites.push(text);
      },
    },
  });

  doc.documentElement.setAttribute("data-ui-locale", "zh-CN");
  doc.body.innerHTML = `
    <div class="copy-md-wrap" data-copy-markdown-root>
      <button type="button" class="copy-md-btn" data-copy-markdown data-copy-markdown-href="/en/v1/guide.md"
        data-copy-label="复制为 Markdown" data-copied-label="已复制 Markdown" data-failed-label="复制失败">
        <span data-copy-markdown-label>复制为 Markdown</span>
      </button>
      <a href="/en/v1/guide.md" data-copy-markdown-fallback hidden>打开 .md</a>
      <span role="status" aria-live="polite" data-copy-markdown-status></span>
      <script type="application/json" data-copy-markdown-text>"# Guide\\n\\nHello world"</script>
    </div>
    <p id="reader-toast" role="status"></p>
  `;

  mountCopyMarkdown(doc, "zh-CN");
  const btn = doc.querySelector<HTMLButtonElement>("[data-copy-markdown]")!;
  btn.click();
  await new Promise((r) => setTimeout(r, 20));

  assert.deepEqual(copiedWrites, ["# Guide\n\nHello world"]);
  assert.equal(btn.classList.contains("is-copied"), true);
  assert.equal(
    doc.querySelector("[data-copy-markdown-label]")?.textContent,
    "已复制 Markdown",
  );
  assert.equal(
    doc.querySelector("[data-copy-markdown-status]")?.textContent,
    "已复制 Markdown",
  );
  assert.equal(
    doc.querySelector("#reader-toast")?.textContent,
    "已复制 Markdown",
  );

  // Second instance: fetch fallback + clipboard error fallback
  const win2 = new Window({ url: "https://docs.example.com/en/v1/guide" });
  const doc2 = win2.document as unknown as Document;
  Object.defineProperty(win2.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async () => {
        throw new Error("clipboard denied");
      },
    },
  });
  (doc2 as unknown as { execCommand: () => boolean }).execCommand = () => false;
  doc2.documentElement.setAttribute("data-ui-locale", "en");
  doc2.body.innerHTML = `
    <div class="copy-md-wrap" data-copy-markdown-root>
      <button type="button" class="copy-md-btn" data-copy-markdown data-copy-markdown-href="/en/v1/guide.md"
        data-copy-label="Copy as Markdown" data-copied-label="Copied Markdown" data-failed-label="Copy failed">
        <span data-copy-markdown-label>Copy as Markdown</span>
      </button>
      <a href="/en/v1/guide.md" data-copy-markdown-fallback hidden>Open .md</a>
      <span role="status" aria-live="polite" data-copy-markdown-status></span>
    </div>
    <p id="reader-toast" role="status"></p>
  `;

  let fetchedHref = "";
  mountCopyMarkdown(doc2, {
    locale: "en",
    fetchImpl: (async (input: string | URL | Request) => {
      fetchedHref = String(input);
      return new Response("# Fetched", { status: 200 });
    }) as typeof fetch,
  });
  doc2.querySelector<HTMLButtonElement>("[data-copy-markdown]")!.click();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(fetchedHref, "/en/v1/guide.md");
  const fallbackLink = doc2.querySelector<HTMLElement>(
    "[data-copy-markdown-fallback]",
  )!;
  assert.equal(fallbackLink.hasAttribute("hidden"), false);
  assert.equal(
    doc2.querySelector("[data-copy-markdown-status]")?.textContent,
    "Copy failed",
  );
  assert.equal(readerMessages("en").document.copyMarkdown, "Copy as Markdown");
  assert.equal(
    readerMessages("zh-CN").document.copyMarkdown,
    "复制为 Markdown",
  );
});

test("formatStaticRedirectsFile formats mount-prefixed and external redirects", () => {
  const out = formatStaticRedirectsFile(
    [
      { sourcePath: "/old-guide", targetPath: "/en/v1/guide", statusCode: 301 },
      {
        sourcePath: "/legacy",
        targetPath: "https://example.org/docs",
        statusCode: 302,
      },
    ],
    "/s/help",
  );
  assert.equal(
    out,
    "/s/help/old-guide /s/help/en/v1/guide 301\n/s/help/legacy https://example.org/docs 302\n",
  );
});

// ---------------------------------------------------------------------------
// 2. Multi-site Astro server integration + static export tests

const PUBLIC_SITE_ID = "site_ai_pub";
const TRUNC_SITE_ID = "site_ai_trunc";
const DISABLED_SITE_ID = "site_ai_off";
const RESTRICTED_SITE_ID = "site_ai_sec";
const SECRET = "p3-t047-ai-secret-0123456789";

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
let corePort = 0;
let rendererProcess: ChildProcess | null = null;
let rendererPort = 0;
let cacheDir = "";

before(async () => {
  const pubManifest = makeRichManifest({
    siteId: PUBLIC_SITE_ID,
    publicationId: "pub_ai_pub",
    name: "Public AI Docs",
    mode: "public",
  });
  const truncManifest = makeRichManifest({
    siteId: TRUNC_SITE_ID,
    publicationId: "pub_ai_trunc",
    name: "Large AI Docs",
    mode: "public",
    extraLongDocs: 8,
  });
  const offManifest = makeRichManifest({
    siteId: DISABLED_SITE_ID,
    publicationId: "pub_ai_off",
    name: "Disabled AI Docs",
    mode: "public",
  });
  const secManifest = makeRichManifest({
    siteId: RESTRICTED_SITE_ID,
    publicationId: "pub_ai_sec",
    name: "Secret AI Portal",
    mode: "restricted",
  });

  coreServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/api/v1/internal/runtime/resolve") {
      if (req.headers["x-docfabric-renderer-token"] !== SECRET) {
        res.writeHead(401).end();
        return;
      }
      const host = (url.searchParams.get("host") ?? "").split(":")[0];
      if (host === "help.example.test") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            matched: true,
            entrypointId: "ept_pub",
            siteId: PUBLIC_SITE_ID,
            organizationId: "org_1",
            mountPrefix: "/s/help",
            servingState: "serving",
            accessMode: "public",
            activePublicationId: "pub_ai_pub",
            activeBuildId: "bld_ai_pub",
            canonicalBaseUrl: "http://help.example.test/s/help",
            readerQaEnabled: false,
            distribution: {
              robotsDisallowAll: false,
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
      if (host === "trunc.example.test") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            matched: true,
            entrypointId: "ept_trunc",
            siteId: TRUNC_SITE_ID,
            organizationId: "org_1",
            mountPrefix: "",
            servingState: "serving",
            accessMode: "public",
            activePublicationId: "pub_ai_trunc",
            activeBuildId: "bld_ai_trunc",
            canonicalBaseUrl: "http://trunc.example.test",
            readerQaEnabled: false,
            distribution: {
              robotsDisallowAll: false,
              robotsExtraRules: "",
              llmsTxtEnabled: true,
              llmsFullTxtEnabled: true,
              llmsFullMaxBytes: 65536,
              markdownEndpointsEnabled: true,
            },
            redirect: null,
          }),
        );
        return;
      }
      if (host === "disabled.example.test") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            matched: true,
            entrypointId: "ept_off",
            siteId: DISABLED_SITE_ID,
            organizationId: "org_1",
            mountPrefix: "",
            servingState: "serving",
            accessMode: "public",
            activePublicationId: "pub_ai_off",
            activeBuildId: "bld_ai_off",
            canonicalBaseUrl: "http://disabled.example.test",
            readerQaEnabled: false,
            distribution: {
              robotsDisallowAll: false,
              robotsExtraRules: "",
              llmsTxtEnabled: false,
              llmsFullTxtEnabled: false,
              llmsFullMaxBytes: 2097152,
              markdownEndpointsEnabled: false,
            },
            redirect: null,
          }),
        );
        return;
      }
      if (host === "secret.example.test") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            matched: true,
            entrypointId: "ept_sec",
            siteId: RESTRICTED_SITE_ID,
            organizationId: "org_1",
            mountPrefix: "/s/secret",
            servingState: "serving",
            accessMode: "restricted",
            activePublicationId: "pub_ai_sec",
            activeBuildId: "bld_ai_sec",
            canonicalBaseUrl: "http://secret.example.test/s/secret",
            readerQaEnabled: false,
            distribution: {
              robotsDisallowAll: false,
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
      res.writeHead(404).end();
      return;
    }

    const publicPubMatch =
      /^\/api\/v1\/public\/sites\/([^/]+)\/publication$/.exec(url.pathname);
    if (publicPubMatch) {
      const siteId = publicPubMatch[1];
      if (siteId === PUBLIC_SITE_ID) {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            siteId: PUBLIC_SITE_ID,
            publicationId: "pub_ai_pub",
            buildId: "bld_ai_pub",
            manifest: pubManifest,
            effectiveTheme: THEME,
          }),
        );
        return;
      }
      if (siteId === TRUNC_SITE_ID) {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            siteId: TRUNC_SITE_ID,
            publicationId: "pub_ai_trunc",
            buildId: "bld_ai_trunc",
            manifest: truncManifest,
            effectiveTheme: THEME,
          }),
        );
        return;
      }
      if (siteId === DISABLED_SITE_ID) {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            siteId: DISABLED_SITE_ID,
            publicationId: "pub_ai_off",
            buildId: "bld_ai_off",
            manifest: offManifest,
            effectiveTheme: THEME,
          }),
        );
        return;
      }
      if (siteId === RESTRICTED_SITE_ID) {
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
              publicationId: "pub_ai_sec",
              buildId: "bld_ai_sec",
              manifest: secManifest,
              effectiveTheme: THEME,
            }),
          );
          return;
        }
        res.writeHead(401).end();
        return;
      }
    }

    if (
      /^\/api\/v1\/public\/sites\/[^/]+\/publication\/resources$/.test(
        url.pathname,
      )
    ) {
      if (url.pathname.includes(RESTRICTED_SITE_ID)) {
        if (req.headers.authorization !== "Bearer valid") {
          res.writeHead(401).end();
          return;
        }
      }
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
      url.pathname === `/api/v1/sites/${PUBLIC_SITE_ID}/distribution-settings`
    ) {
      if (req.headers.authorization !== "Bearer export-token") {
        res.writeHead(401).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          siteId: PUBLIC_SITE_ID,
          projectId: "prj_1",
          robotsDisallowAll: false,
          robotsExtraRules: "User-agent: GPTBot\nDisallow: /private",
          llmsTxtEnabled: true,
          llmsFullTxtEnabled: true,
          llmsFullMaxBytes: 2097152,
          markdownEndpointsEnabled: true,
        }),
      );
      return;
    }

    if (url.pathname === `/api/v1/sites/${PUBLIC_SITE_ID}/redirects`) {
      if (req.headers.authorization !== "Bearer export-token") {
        res.writeHead(401).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          siteId: PUBLIC_SITE_ID,
          projectId: "prj_1",
          total: 1,
          items: [
            {
              redirectId: "rd_1",
              siteId: PUBLIC_SITE_ID,
              sourcePath: "/old-guide",
              targetPath: "/en/v1/guide",
              statusCode: 301,
              note: "moved",
            },
          ],
          nextCursor: null,
        }),
      );
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) =>
    coreServer!.listen(0, "127.0.0.1", resolve),
  );
  corePort = (coreServer.address() as { port: number }).port;

  const buildDir = ensureSiteRendererBuild({ mode: "multi-site" });
  const entry = path.join(buildDir, "server/entry.mjs");
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-ai-cache-"));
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

test("public site serves /llms.txt, /llms-full.txt, *.md with ETag/304 and Copy as Markdown buttons", async () => {
  const llms = await httpRequest(rendererPort, "/s/help/llms.txt", {
    host: "help.example.test",
  });
  assert.equal(llms.status, 200);
  assert.match(llms.headers["content-type"] ?? "", /text\/plain/);
  assert.ok(llms.headers.etag);
  const llmsBody = llms.body.toString("utf8");
  assert.ok(llmsBody.includes("# Public AI Docs"));
  assert.ok(
    llmsBody.includes("http://help.example.test/s/help/en/v1/guide.md"),
  );
  assert.ok(
    llmsBody.includes("http://help.example.test/s/help/en/faq/faq-1.md"),
  );
  assert.ok(
    llmsBody.includes("http://help.example.test/s/help/en/v1/api-users.md"),
  );

  // 304 ETag revalidation
  const llms304 = await httpRequest(rendererPort, "/s/help/llms.txt", {
    host: "help.example.test",
    headers: { "if-none-match": String(llms.headers.etag) },
  });
  assert.equal(llms304.status, 304);

  // HEAD request returns headers with empty body
  const llmsHead = await httpRequest(rendererPort, "/s/help/llms.txt", {
    host: "help.example.test",
    method: "HEAD",
  });
  assert.equal(llmsHead.status, 200);
  assert.equal(llmsHead.body.length, 0);

  const llmsFull = await httpRequest(rendererPort, "/s/help/llms-full.txt", {
    host: "help.example.test",
  });
  assert.equal(llmsFull.status, 200);
  assert.equal(llmsFull.headers["x-docfabric-truncated"], "false");
  assert.equal(llmsFull.headers["x-docfabric-included-pages"], "5");
  assert.equal(llmsFull.headers["x-docfabric-total-pages"], "5");

  for (const mdPath of [
    "/s/help/index.md",
    "/s/help/en/v1/guide.md",
    "/s/help/en/faq/faq-1.md",
    "/s/help/en/v1/api-users.md",
  ]) {
    const res = await httpRequest(rendererPort, mdPath, {
      host: "help.example.test",
    });
    assert.equal(res.status, 200, `${mdPath} should return 200`);
    assert.match(res.headers["content-type"] ?? "", /text\/markdown/);
    assert.ok(res.headers.etag);
  }

  const missingMd = await httpRequest(rendererPort, "/s/help/missing-doc.md", {
    host: "help.example.test",
  });
  assert.equal(missingMd.status, 404);

  // HTML pages render Copy as Markdown button with zero leaked internal IDs
  for (const [htmlPath, expectedLabel] of [
    ["/s/help/en/v1/guide", "Copy as Markdown"],
    ["/s/help/zh-CN/v1/guide", "复制为 Markdown"],
    ["/s/help/en/faq/faq-1", "Copy as Markdown"],
    ["/s/help/en/v1/api-users", "Copy as Markdown"],
  ] as const) {
    const htmlRes = await httpRequest(rendererPort, htmlPath, {
      host: "help.example.test",
    });
    assert.equal(htmlRes.status, 200);
    const html = htmlRes.body.toString("utf8");
    assert.ok(html.includes('data-test="copy-markdown-btn"'), htmlPath);
    assert.ok(
      html.includes(expectedLabel),
      `${htmlPath} should have ${expectedLabel}`,
    );
    assert.ok(html.includes('aria-live="polite"'), htmlPath);
    for (const banned of [
      "documentId",
      "publicationId",
      "siteId",
      "projectId",
      "apiDefinitionId",
      "definitionRevision",
    ]) {
      assert.ok(!html.includes(banned), `${htmlPath} must not leak ${banned}`);
    }
  }
});

test("public site over llmsFullMaxBytes truncates cleanly at document boundary with headers", async () => {
  const res = await httpRequest(rendererPort, "/llms-full.txt", {
    host: "trunc.example.test",
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers["x-docfabric-truncated"], "true");
  const included = Number(res.headers["x-docfabric-included-pages"]);
  const total = Number(res.headers["x-docfabric-total-pages"]);
  assert.ok(included >= 1 && included < total);
  assert.ok(res.body.length <= 65536);
  const text = res.body.toString("utf8");
  assert.ok(text.includes("## Truncated"));
  assert.ok(text.includes("# Getting Started"));
});

test("disabled distribution toggles return 404 on AI endpoints and hide Copy as Markdown button", async () => {
  for (const endpoint of ["/llms.txt", "/llms-full.txt", "/en/v1/guide.md"]) {
    const res = await httpRequest(rendererPort, endpoint, {
      host: "disabled.example.test",
    });
    assert.equal(res.status, 404, `${endpoint} should be 404 when disabled`);
  }

  const docRes = await httpRequest(rendererPort, "/en/v1/guide", {
    host: "disabled.example.test",
  });
  assert.equal(docRes.status, 200);
  const html = docRes.body.toString("utf8");
  assert.ok(!html.includes('data-test="copy-markdown-btn"'));
  assert.ok(!html.includes('type="text/markdown"'));
});

test("restricted site enforces live auth (401/403 zero-leak) before AI endpoints and emits no-store + Vary + X-Robots-Tag", async () => {
  for (const endpoint of [
    "/s/secret/llms.txt",
    "/s/secret/llms-full.txt",
    "/s/secret/index.md",
    "/s/secret/en/v1/guide.md",
    "/s/secret/en/faq/faq-1.md",
    "/s/secret/en/v1/api-users.md",
  ]) {
    const unauth = await httpRequest(rendererPort, endpoint, {
      host: "secret.example.test",
    });
    assert.equal(unauth.status, 401, `${endpoint} unauth must be 401`);
    assert.ok(!unauth.body.toString("utf8").includes("Getting Started"));

    const denied = await httpRequest(rendererPort, endpoint, {
      host: "secret.example.test",
      headers: { authorization: "Bearer denied" },
    });
    assert.equal(denied.status, 403, `${endpoint} denied must be 403`);
    assert.ok(!denied.body.toString("utf8").includes("Getting Started"));

    const authed = await httpRequest(rendererPort, endpoint, {
      host: "secret.example.test",
      headers: { authorization: "Bearer valid" },
    });
    assert.equal(authed.status, 200, `${endpoint} authed must be 200`);
    assert.equal(authed.headers["cache-control"], "no-store, private");
    assert.equal(authed.headers.vary, "Cookie, Authorization");
    assert.equal(authed.headers["x-robots-tag"], "noindex, nofollow");
  }

  // Restricted HTML page still exposes Copy as Markdown button once authorized
  const secDoc = await httpRequest(rendererPort, "/s/secret/en/v1/guide", {
    host: "secret.example.test",
    headers: { authorization: "Bearer valid" },
  });
  assert.equal(secDoc.status, 200);
  assert.ok(
    secDoc.body.toString("utf8").includes('data-test="copy-markdown-btn"'),
  );
});

test("DOCFABRIC_RENDERER_MODE=export generates robots.txt, sitemap.xml (only with base URL), llms.txt, llms-full.txt, *.md, and _redirects", async () => {
  const siteRendererDir = path.join(getRepositoryRoot(), "apps/site-renderer");
  const outWithBase = fs.mkdtempSync(
    path.join(os.tmpdir(), "docfabric-export-1-"),
  );
  const outNoBase = fs.mkdtempSync(
    path.join(os.tmpdir(), "docfabric-export-2-"),
  );
  const publicDir = path.join(siteRendererDir, "public");

  const runExport = async (outDir: string, siteBaseUrl?: string) => {
    fs.rmSync(publicDir, { recursive: true, force: true });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DOCFABRIC_RENDERER_MODE: "export",
      DOCFABRIC_SITE_ID: PUBLIC_SITE_ID,
      DOCFABRIC_CORE_URL: `http://127.0.0.1:${corePort}/api/v1`,
      DOCFABRIC_CORE_TOKEN: "export-token",
    };
    delete env.DOCFABRIC_RENDERER_SECRET;
    delete env.DOCFABRIC_SITE_BASE_URL;
    if (siteBaseUrl) {
      env.DOCFABRIC_SITE_BASE_URL = siteBaseUrl;
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          "pnpm",
          ["exec", "astro", "build", "--outDir", outDir],
          {
            cwd: siteRendererDir,
            env,
            stdio: ["ignore", "ignore", "pipe"],
          },
        );
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`astro export exited ${code}: ${stderr}`));
        });
      });
    } finally {
      fs.rmSync(publicDir, { recursive: true, force: true });
    }
  };

  try {
    await runExport(outWithBase, "https://docs.static.example");
    const robots = fs.readFileSync(
      path.join(outWithBase, "robots.txt"),
      "utf8",
    );
    assert.ok(robots.includes("User-agent: GPTBot"));
    assert.ok(
      robots.includes("Sitemap: https://docs.static.example/sitemap.xml"),
    );

    const sitemap = fs.readFileSync(
      path.join(outWithBase, "sitemap.xml"),
      "utf8",
    );
    assert.ok(
      sitemap.includes("<loc>https://docs.static.example/en/v1/guide</loc>"),
    );
    assert.ok(!sitemap.includes("/old-guide"));

    const llms = fs.readFileSync(path.join(outWithBase, "llms.txt"), "utf8");
    assert.ok(llms.includes("https://docs.static.example/en/v1/guide.md"));

    const llmsFull = fs.readFileSync(
      path.join(outWithBase, "llms-full.txt"),
      "utf8",
    );
    assert.ok(llmsFull.includes("# Getting Started"));
    assert.ok(llmsFull.includes("# AirPLM Users API"));

    assert.ok(fs.existsSync(path.join(outWithBase, "index.md")));
    assert.ok(fs.existsSync(path.join(outWithBase, "en/v1/guide.md")));
    assert.ok(fs.existsSync(path.join(outWithBase, "en/faq/faq-1.md")));
    assert.ok(fs.existsSync(path.join(outWithBase, "en/v1/api-users.md")));

    const redirectsFile = fs.readFileSync(
      path.join(outWithBase, "_redirects"),
      "utf8",
    );
    assert.equal(redirectsFile.trim(), "/old-guide /en/v1/guide 301");

    // Without DOCFABRIC_SITE_BASE_URL: omit sitemap.xml and Sitemap: line
    await runExport(outNoBase);
    const robotsNoBase = fs.readFileSync(
      path.join(outNoBase, "robots.txt"),
      "utf8",
    );
    assert.ok(!robotsNoBase.includes("Sitemap:"));
    assert.equal(fs.existsSync(path.join(outNoBase, "sitemap.xml")), false);
    assert.ok(fs.existsSync(path.join(outNoBase, "llms.txt")));
    assert.ok(fs.existsSync(path.join(outNoBase, "llms-full.txt")));
    assert.ok(fs.existsSync(path.join(outNoBase, "index.md")));
    assert.ok(fs.existsSync(path.join(outNoBase, "_redirects")));
  } finally {
    fs.rmSync(outWithBase, { recursive: true, force: true });
    fs.rmSync(outNoBase, { recursive: true, force: true });
    fs.rmSync(
      path.join(os.tmpdir(), `docfabric-reader-${PUBLIC_SITE_ID}.json`),
      { force: true },
    );
    fs.rmSync(
      path.join(os.tmpdir(), `docfabric-reader-${PUBLIC_SITE_ID}-export.json`),
      { force: true },
    );
  }
});

test("browser verification: Copy as Markdown works on Document, FAQ, and API pages at 1440px and 390px in light/dark themes with zero overflow", async () => {
  const executablePath = chromium.executablePath();
  if (
    process.env.DOCFABRIC_SKIP_BROWSER_GUARDS === "1" ||
    !fs.existsSync(executablePath)
  ) {
    return;
  }

  const browser = await chromium.launch({
    args: [
      "--proxy-server=direct://",
      "--proxy-bypass-list=*",
      "--host-resolver-rules=MAP help.example.test 127.0.0.1",
    ],
  });
  try {
    const routes = [
      {
        path: "/s/help/en/v1/guide",
        expectedCopied: "Copied Markdown",
        expectedSnippet: "# Getting Started",
      },
      {
        path: "/s/help/zh-CN/v1/guide",
        expectedCopied: "已复制 Markdown",
        expectedSnippet: "# 快速开始",
      },
      {
        path: "/s/help/en/faq/faq-1",
        expectedCopied: "Copied Markdown",
        expectedSnippet: "# How to configure AI endpoints?",
      },
      {
        path: "/s/help/en/v1/api-users",
        expectedCopied: "Copied Markdown",
        expectedSnippet: "# AirPLM Users API",
      },
    ];

    for (const vp of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      for (const theme of ["light", "dark"] as const) {
        const context = await browser.newContext({
          viewport: vp,
          permissions: ["clipboard-read", "clipboard-write"],
        });
        await context.addInitScript((mode) => {
          window.localStorage.setItem(
            "docfabric:reader:color-mode:/s/help",
            mode,
          );
          if (!navigator.clipboard) {
            let buffer = "";
            Object.defineProperty(navigator, "clipboard", {
              configurable: true,
              value: {
                writeText: async (text: string) => {
                  buffer = text;
                },
                readText: async () => buffer,
              },
            });
          }
        }, theme);
        const page = await context.newPage();

        for (const item of routes) {
          await page.goto(
            `http://help.example.test:${rendererPort}${item.path}`,
            {
              waitUntil: "load",
            },
          );
          const overflow = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
          }));
          assert.ok(
            overflow.scrollWidth <= overflow.clientWidth,
            `${item.path} [${vp.width}x${vp.height} ${theme}] overflow: ${overflow.scrollWidth} > ${overflow.clientWidth}`,
          );

          const btn = page.locator('[data-test="copy-markdown-btn"]');
          await btn.waitFor({ state: "visible" });
          await btn.focus();
          await btn.press("Enter");
          await page.waitForFunction((expected) => {
            const status = document.querySelector(
              "[data-copy-markdown-status]",
            );
            return (status?.textContent ?? "").includes(expected);
          }, item.expectedCopied);
          const clipText = await page.evaluate(() =>
            navigator.clipboard.readText(),
          );
          assert.ok(
            clipText.includes(item.expectedSnippet),
            `clipboard for ${item.path} should include ${item.expectedSnippet}`,
          );
        }
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
});
