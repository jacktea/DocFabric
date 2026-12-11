// P3-T053 tests: reader-side stateless MCP Server (`/{mountPrefix}/_mcp`),
// protocol compliance against `api/fixtures/mcp-protocol.json`, 6 read-only
// tools + 2 resources, restricted-site live auth-before-mcpEnabled zero-leakage
// fence, instant invalidation, zero internal ID/draft/annotation leakage, and
// `robots.txt` `Disallow: /_mcp`.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { PublicationManifestV3 } from "../types";
import {
  getFixtureDirectory,
  getRepositoryRoot,
  type ReaderSource,
} from "../lib/loader.ts";
import { DEFAULT_SITE_DISTRIBUTION } from "../lib/multiSiteCache.ts";
import {
  READER_MCP_MAX_BODY_BYTES,
  ReaderMcpHttpError,
  handleReaderMcpRequest,
} from "../lib/readerMcp.ts";
import { buildRobotsTxt } from "../lib/seo.ts";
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

const SECRET = "p3-t053-renderer-secret-0123456789";

const PUBLIC_SITE_ID = "site_mcp_public_secret_id";
const ROOT_SITE_ID = "site_mcp_root_secret_id";
const RESTRICTED_SITE_ID = "site_mcp_restricted_secret_id";
const PROJECT_ID = "prj_mcp_internal_secret_id";
const ORG_ID = "org_mcp_internal_secret_id";
const DOC_1_ID = "doc_mcp_internal_1";
const DOC_2_ID = "doc_mcp_internal_2";
const FAQ_1_ID = "faq_mcp_internal_1";
const API_DEF_ID = "airplm-users-api";
const SPACE_ID = "spc_mcp_internal_1";

const DRAFT_LEAK_CANARY = "CANARY_WORKING_COPY_DRAFT_NEVER_LEAK";
const ANNOTATION_LEAK_CANARY = "CANARY_ANNOTATION_COMMENT_NEVER_LEAK";

const API_BYTES = fs.readFileSync(
  path.join(getFixtureDirectory(), "api/airplm-users-r9-en.json"),
);
const API_SHA = crypto.createHash("sha256").update(API_BYTES).digest("hex");

const SVG_BYTES = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><text x="10" y="25">Architecture</text></svg>',
  "utf8",
);
const SVG_SHA = crypto.createHash("sha256").update(SVG_BYTES).digest("hex");

function makeFaqPayload(question: string, answerText: string) {
  const payload = {
    schema: "faq-payload",
    version: 3,
    projectId: PROJECT_ID,
    faqId: FAQ_1_ID,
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
          documentId: DOC_1_ID,
          targetLocale: "en",
        },
      ],
      apis: [],
    },
    categories: [
      {
        categoryId: "cat-internal-billing-1",
        name: "Billing & Plans",
        sortOrder: 1,
      },
    ],
  };
  const bytes = Buffer.from(JSON.stringify(payload), "utf8");
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  return { bytes, sha256 };
}

const FAQ_PAYLOAD = makeFaqPayload(
  "How does reader MCP authenticate restricted sites?",
  "Pass a valid Bearer API token or session cookie with Project read access.",
);

function makeRichManifest(options: {
  siteId: string;
  publicationId: string;
  name: string;
  mode: "public" | "restricted";
}): PublicationManifestV3 {
  return {
    schema: "publication",
    version: 3,
    publicationId: options.publicationId,
    site: {
      siteId: options.siteId,
      projectId: PROJECT_ID,
      name: options.name,
      access: { mode: options.mode },
    },
    theme: {
      name: "developer-portal",
      presetKey: "developer-portal",
      tokens: { brandPrimary: "#0F766E" },
      appearance: {
        colorMode: "light",
        homeMode: "portal",
        contentWidth: "wide",
        brandSubtitle: "Reader MCP Portal",
        hero: {
          title: options.name,
          subtitle: "Authoritative product documentation and API reference.",
        },
      },
    },
    locales: {
      default: "en",
      targets: ["en", "zh-CN"],
      missingTranslation: "fallback-to-default",
    },
    navigation: [
      {
        targetLocale: "en",
        items: [
          {
            kind: "group",
            id: "grp-start",
            label: "Getting Started",
            children: [
              {
                kind: "page",
                id: "pg-guide",
                label: "Quickstart Guide",
                target: { kind: "document", documentId: DOC_1_ID },
                children: [
                  {
                    kind: "page",
                    id: "pg-adv",
                    label: "Advanced Setup",
                    target: { kind: "document", documentId: DOC_2_ID },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    documents: [
      {
        documentId: DOC_1_ID,
        spaceId: SPACE_ID,
        revision: 4,
        locale: { target: "en", actual: "en", fallback: false },
        audience: options.mode === "public" ? "Public" : "Internal",
        title: "Quickstart Guide",
        route: "/en/v1/guide",
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "heading",
              id: "h-intro",
              attrs: { level: 2 },
              content: [{ type: "text", text: "Introduction" }],
            },
            {
              type: "paragraph",
              id: "p-intro",
              content: [
                { type: "text", text: "Welcome to DocFabric. See " },
                {
                  type: "text",
                  text: "Advanced Setup",
                  marks: [
                    {
                      type: "documentLink",
                      attrs: {
                        occurrenceId: "occ-1",
                        documentId: DOC_2_ID,
                        blockId: "h-arch",
                      },
                    },
                  ],
                },
                { type: "text", text: " for details." },
              ],
            },
            {
              type: "callout",
              id: "c-note",
              attrs: { tone: "info", title: "Tip" },
              content: [
                {
                  type: "paragraph",
                  id: "c-p1",
                  content: [
                    {
                      type: "text",
                      text: "Strictly read-only active snapshot.",
                    },
                  ],
                },
              ],
            },
            {
              type: "codeBlock",
              id: "cb-1",
              attrs: { language: "bash" },
              content: [
                {
                  type: "text",
                  text: "curl -X POST https://docs.example.test/_mcp",
                },
              ],
            },
            {
              type: "snippetRef",
              id: "snip-ref-1",
              attrs: { snippetId: "snip_1", revision: 1, locale: "en" },
            },
            {
              type: "drawingBlock",
              id: "draw-ref-1",
              attrs: {
                drawingId: "draw_1",
                version: 1,
                title: "System Diagram",
              },
            },
            {
              type: "documentRef",
              id: "doc-ref-1",
              attrs: { documentId: DOC_2_ID, blockId: "p-adv" },
            },
            {
              type: "apiRef",
              id: "api-ref-1",
              attrs: { apiDefinitionId: API_DEF_ID, operationId: "listUsers" },
            },
          ],
        },
        bindings: {
          assets: [],
          drawings: [
            {
              blockId: "draw-ref-1",
              drawingId: "draw_1",
              version: 1,
              title: "System Diagram",
            },
          ],
          snippets: [
            {
              blockId: "snip-ref-1",
              snippetId: "snip_1",
              revision: 1,
              locale: "en",
            },
          ],
          documents: [
            {
              blockId: "p-intro",
              occurrenceId: "occ-1",
              documentId: DOC_2_ID,
              targetLocale: "en",
            },
            { blockId: "doc-ref-1", documentId: DOC_2_ID, targetLocale: "en" },
          ],
          apis: [
            {
              blockId: "api-ref-1",
              apiDefinitionId: API_DEF_ID,
              definitionRevision: 9,
              targetLocale: "en",
            },
          ],
        },
      },
      {
        documentId: DOC_2_ID,
        spaceId: SPACE_ID,
        revision: 2,
        locale: { target: "en", actual: "en", fallback: false },
        audience: options.mode === "public" ? "Public" : "Internal",
        title: "Advanced Setup",
        route: "/en/v1/advanced",
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "heading",
              id: "h-arch",
              attrs: { level: 2 },
              content: [{ type: "text", text: "Architecture" }],
            },
            {
              type: "paragraph",
              id: "p-adv",
              content: [
                {
                  type: "text",
                  text: "Stateless multi-site runtime architecture.",
                },
              ],
            },
          ],
        },
        bindings: { assets: [], snippets: [], documents: [], apis: [] },
      },
    ],
    snippets: [
      {
        snippetId: "snip_1",
        revision: 1,
        locale: "en",
        title: "Shared Snippet",
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: "snip-p1",
              content: [
                { type: "text", text: "Reusable frozen snippet paragraph." },
              ],
            },
          ],
        },
        bindings: { assets: [], snippets: [], documents: [], apis: [] },
      },
    ],
    faqs: [
      {
        scope: "project",
        projectId: PROJECT_ID,
        faqId: FAQ_1_ID,
        revision: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: options.mode === "public" ? "Public" : "Internal",
        title: "How does reader MCP authenticate restricted sites?",
        route: "/en/faq/faq-1",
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
        apiDefinitionId: API_DEF_ID,
        definitionRevision: 9,
        apiVersion: "2026-01",
        locale: { target: "en", actual: "en", fallback: false },
        audience: options.mode === "public" ? "Public" : "Internal",
        title: "AirPLM Users API",
        route: "/en/v1/api-users",
        payload: {
          path: "api/airplm-users-r9-en.json",
          sha256: API_SHA,
          mediaType: "application/json",
        },
      },
    ],
    assets: [],
    drawings: [
      {
        drawingId: "draw_1",
        version: 1,
        resource: {
          path: "drawings/draw_1_v1.svg",
          sha256: SVG_SHA,
          mediaType: "image/svg+xml",
        },
      },
    ],
    excerpts: [
      {
        sourceBlockId: "doc-ref-1",
        sourceLocale: "en",
        available: true,
        target: {
          documentId: DOC_2_ID,
          revision: 2,
          locale: { target: "en", actual: "en", fallback: false },
          title: "Advanced Setup",
          blockId: "p-adv",
          content: [
            {
              type: "paragraph",
              id: "p-adv",
              content: [
                {
                  type: "text",
                  text: "Stateless multi-site runtime architecture.",
                },
              ],
            },
          ],
        },
      },
    ],
    resolution: { hidden: [], archivedSpaces: [] },
  };
}

function makeSource(options: {
  manifest: PublicationManifestV3;
  mountPrefix?: string;
  distribution?: Partial<typeof DEFAULT_SITE_DISTRIBUTION>;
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
    assetPrefix: options.mountPrefix
      ? `${options.mountPrefix}/_pub/bld_test/`
      : "/_pub/bld_test/",
    payloads,
    mountPrefix: options.mountPrefix ?? "",
    managed: true,
    canonicalBaseUrl: `https://docs.example.test${options.mountPrefix ?? ""}`,
    distribution: {
      ...DEFAULT_SITE_DISTRIBUTION,
      ...(options.distribution ?? {}),
    },
  };
}

function assertNoInternalLeakage(
  rawText: string,
  forbiddenExtras: string[] = [],
) {
  const forbidden = [
    PUBLIC_SITE_ID,
    ROOT_SITE_ID,
    RESTRICTED_SITE_ID,
    PROJECT_ID,
    ORG_ID,
    DOC_1_ID,
    DOC_2_ID,
    FAQ_1_ID,
    SPACE_ID,
    "cat-internal-billing-1",
    DRAFT_LEAK_CANARY,
    ANNOTATION_LEAK_CANARY,
    ...forbiddenExtras,
  ];
  for (const token of forbidden) {
    assert.equal(
      rawText.includes(token),
      false,
      `Response leaked forbidden internal/draft token: ${token}`,
    );
  }
}

interface ProtocolFixtureCase {
  id: string;
  surface: "both" | "reader" | "admin";
  request: {
    method: string;
    headers: Record<string, string>;
    rawBody?: string;
  };
  expect: {
    status: number;
    emptyBody?: boolean;
    headers?: Record<string, string>;
    jsonrpc?: {
      id: string | number | null;
      errorCode?: number;
      protocolVersion?: string;
      result?: unknown;
    };
  };
}

interface ProtocolFixture {
  supportedProtocolVersions: string[];
  preferredProtocolVersion: string;
  limits: {
    readerMaxBodyBytes: number;
  };
  surfaces: {
    reader: {
      endpoint: string;
      serverInfo: { name: string; version: string };
      capabilities: unknown;
      supportsResources: boolean;
    };
  };
  cases: ProtocolFixtureCase[];
  toolErrorEnvelopes: Array<{
    id: string;
    surface: "both" | "reader" | "admin";
    result: {
      isError: boolean;
      content: Array<{ type: string; text: string }>;
      structuredContent: unknown;
    };
  }>;
}

const PROTOCOL_FIXTURE: ProtocolFixture = JSON.parse(
  fs.readFileSync(
    path.join(getRepositoryRoot(), "api/fixtures/mcp-protocol.json"),
    "utf8",
  ),
);

async function runFixtureCase(
  testCase: ProtocolFixtureCase,
  send: (req: {
    method: string;
    headers: Record<string, string>;
    body?: string;
  }) => Promise<{ status: number; headers: Headers; text: string }>,
) {
  const res = await send({
    method: testCase.request.method,
    headers: testCase.request.headers,
    body: testCase.request.rawBody,
  });
  assert.equal(
    res.status,
    testCase.expect.status,
    `Fixture case ${testCase.id}: expected status ${testCase.expect.status}, got ${res.status}`,
  );
  if (testCase.expect.headers) {
    for (const [key, expected] of Object.entries(testCase.expect.headers)) {
      if (key === "cache-control-includes") {
        assert.ok(
          (res.headers.get("cache-control") ?? "").includes(expected),
          `Fixture case ${testCase.id}: cache-control missing ${expected}`,
        );
      } else {
        assert.equal(
          res.headers.get(key),
          expected,
          `Fixture case ${testCase.id}: header ${key}`,
        );
      }
    }
  }
  if (testCase.expect.emptyBody) {
    assert.equal(
      res.text,
      "",
      `Fixture case ${testCase.id}: expected empty body`,
    );
  }
  if (testCase.expect.jsonrpc) {
    const body = JSON.parse(res.text) as {
      jsonrpc: string;
      id: unknown;
      error?: { code: number };
      result?: {
        protocolVersion?: string;
        capabilities?: unknown;
        serverInfo?: unknown;
      };
    };
    assert.equal(body.jsonrpc, "2.0");
    assert.equal(
      body.id,
      testCase.expect.jsonrpc.id,
      `Fixture case ${testCase.id}: id`,
    );
    if (testCase.expect.jsonrpc.errorCode !== undefined) {
      assert.equal(
        body.error?.code,
        testCase.expect.jsonrpc.errorCode,
        `Fixture case ${testCase.id}: errorCode`,
      );
    }
    if (testCase.expect.jsonrpc.protocolVersion !== undefined) {
      assert.equal(
        body.result?.protocolVersion,
        testCase.expect.jsonrpc.protocolVersion,
        `Fixture case ${testCase.id}: protocolVersion`,
      );
      assert.deepEqual(
        body.result?.serverInfo,
        PROTOCOL_FIXTURE.surfaces.reader.serverInfo,
      );
      assert.deepEqual(
        body.result?.capabilities,
        PROTOCOL_FIXTURE.surfaces.reader.capabilities,
      );
    }
    if (testCase.expect.jsonrpc.result !== undefined) {
      assert.deepEqual(body.result, testCase.expect.jsonrpc.result);
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Unit tests against shared protocol fixture & pure reader MCP semantics

test("readerMcp unit handler satisfies all surface=both|reader cases in api/fixtures/mcp-protocol.json and 128 KiB limit", async () => {
  const manifest = makeRichManifest({
    siteId: PUBLIC_SITE_ID,
    publicationId: "pub_unit",
    name: "AirPLM Docs",
    mode: "public",
  });
  const source = makeSource({ manifest });

  const send = async (req: {
    method: string;
    headers: Record<string, string>;
    body?: string;
  }) => {
    const request = new Request("https://docs.example.test/_mcp", {
      method: req.method,
      headers: req.headers,
      body:
        req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
    });
    const response = await handleReaderMcpRequest(request, {
      accessMode: "public",
      mcpEnabled: true,
      loadSource: async () => source,
      searchSite: async () => ({ total: 0, searchMode: "hybrid", items: [] }),
    });
    return {
      status: response.status,
      headers: response.headers,
      text: await response.text(),
    };
  };

  const readerCases = PROTOCOL_FIXTURE.cases.filter(
    (c) => c.surface === "both" || c.surface === "reader",
  );
  assert.ok(readerCases.length >= 16);
  for (const testCase of readerCases) {
    await runFixtureCase(testCase, send);
  }

  // Exact 128 KiB limit boundary: 131072 bytes allowed, 131073 bytes rejected 413
  assert.equal(
    READER_MCP_MAX_BODY_BYTES,
    PROTOCOL_FIXTURE.limits.readerMaxBodyBytes,
  );
  const padSize =
    READER_MCP_MAX_BODY_BYTES -
    Buffer.byteLength(
      '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":""}}',
    );
  const exactLimitBody = `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"${"a".repeat(padSize)}"}}`;
  assert.equal(Buffer.byteLength(exactLimitBody), READER_MCP_MAX_BODY_BYTES);
  const exactRes = await send({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: exactLimitBody,
  });
  assert.equal(exactRes.status, 200);

  const overLimitBody = `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"${"a".repeat(padSize + 1)}"}}`;
  assert.equal(Buffer.byteLength(overLimitBody), READER_MCP_MAX_BODY_BYTES + 1);
  const overRes = await send({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: overLimitBody,
  });
  assert.equal(overRes.status, 413);
});

test("readerMcp unit handler executes all 6 tools, 2 resource types, and matches toolErrorEnvelopes without leaking IDs", async () => {
  const manifest = makeRichManifest({
    siteId: PUBLIC_SITE_ID,
    publicationId: "pub_unit",
    name: "AirPLM Docs",
    mode: "public",
  });
  const source = makeSource({ manifest, mountPrefix: "/s/help" });

  const callRpc = async (
    method: string,
    params?: unknown,
    id: string | number = 1,
  ) => {
    const request = new Request("https://docs.example.test/s/help/_mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const response = await handleReaderMcpRequest(request, {
      accessMode: "public",
      mcpEnabled: true,
      loadSource: async () => source,
      searchSite: async ({ query, kind }) => ({
        total: 2,
        searchMode: "hybrid",
        items: [
          {
            kind: kind ?? "document",
            title: "Quickstart Guide",
            route: "/en/v1/guide",
            locale: "en",
            bodySnippet: `Matched ${query}`,
          },
          {
            kind: "faq",
            title: "How does reader MCP authenticate restricted sites?",
            route: "/en/faq/faq-1",
            locale: "en",
            bodySnippet: "Pass a valid Bearer API token",
          },
        ],
      }),
    });
    const text = await response.text();
    assertNoInternalLeakage(text);
    return JSON.parse(text) as {
      result?: Record<string, unknown>;
      error?: { code: number; message: string; data?: Record<string, unknown> };
    };
  };

  // tools/list
  const toolsList = await callRpc("tools/list");
  const tools = toolsList.result?.tools as Array<{
    name: string;
    annotations: {
      readOnlyHint: boolean;
      destructiveHint: boolean;
      idempotentHint: boolean;
    };
  }>;
  assert.deepEqual(
    tools.map((t) => t.name),
    [
      "get_site_info",
      "list_navigation",
      "search_docs",
      "get_page",
      "list_faqs",
      "get_api_operation",
    ],
  );
  for (const t of tools) {
    assert.deepEqual(t.annotations, {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });
  }

  // get_site_info
  const siteInfo = await callRpc("tools/call", {
    name: "get_site_info",
    arguments: {},
  });
  assert.deepEqual(
    siteInfo.result?.structuredContent as Record<string, unknown>,
    {
      name: "AirPLM Docs",
      description: "Authoritative product documentation and API reference.",
      defaultLocale: "en",
      locales: ["en", "zh-CN"],
      templateId: "developer-portal",
      capabilities: { hasFaq: true, hasApi: true, searchEnabled: true },
      llmsTxtAvailable: true,
    },
  );

  // list_navigation (including fallbackApplied for missing locale)
  const navEn = await callRpc("tools/call", {
    name: "list_navigation",
    arguments: {},
  });
  const navEnData = navEn.result?.structuredContent as {
    locale: string;
    fallbackApplied: boolean;
    sections: Array<{
      title: string;
      items: Array<{
        title: string;
        route: string;
        kind: string;
        children?: unknown[];
      }>;
    }>;
  };
  assert.equal(navEnData.locale, "en");
  assert.equal(navEnData.fallbackApplied, false);
  assert.equal(navEnData.sections[0].title, "Getting Started");
  assert.equal(navEnData.sections[0].items[0].route, "/en/v1/guide");
  assert.equal(navEnData.sections[0].items[0].children?.length, 1);

  const navFallback = await callRpc("tools/call", {
    name: "list_navigation",
    arguments: { locale: "zh-CN" },
  });
  const navFallbackData = navFallback.result?.structuredContent as {
    locale: string;
    fallbackApplied: boolean;
  };
  assert.equal(navFallbackData.locale, "en");
  assert.equal(navFallbackData.fallbackApplied, true);

  // search_docs (api -> api_contract mapping, categoryName resolution)
  const searchRes = await callRpc("tools/call", {
    name: "search_docs",
    arguments: { query: "DocFabric", kind: "api", limit: 5 },
  });
  const searchData = searchRes.result?.structuredContent as {
    total: number;
    searchMode: string;
    items: Array<{ kind: string; route: string; categoryName?: string }>;
  };
  assert.equal(searchData.total, 2);
  assert.equal(searchData.searchMode, "hybrid");
  assert.equal(searchData.items[0].kind, "api");
  assert.equal(searchData.items[1].categoryName, "Billing & Plans");

  // get_page (rich blocks, .md & mountPrefix normalization, frontmatter toggle)
  const pagePlain = await callRpc("tools/call", {
    name: "get_page",
    arguments: { route: "/s/help/en/v1/guide.md" },
  });
  const pageData = pagePlain.result?.structuredContent as {
    kind: string;
    title: string;
    route: string;
    locale: string;
    markdown: string;
  };
  assert.equal(pageData.kind, "document");
  assert.equal(pageData.route, "/en/v1/guide");
  assert.equal(pageData.markdown.startsWith("# Quickstart Guide"), true);
  assert.ok(pageData.markdown.includes("Reusable frozen snippet paragraph."));
  assert.ok(pageData.markdown.includes("System Diagram"));
  assert.ok(
    pageData.markdown.includes("Stateless multi-site runtime architecture."),
  );
  assert.ok(pageData.markdown.includes("curl -X POST"));

  const pageFrontmatter = await callRpc("tools/call", {
    name: "get_page",
    arguments: { route: "/", includeFrontmatter: true },
  });
  const homeData = pageFrontmatter.result?.structuredContent as {
    kind: string;
    markdown: string;
  };
  assert.equal(homeData.kind, "index");
  assert.equal(homeData.markdown.startsWith("---\n"), true);

  // get_page NOT_FOUND matches mcp-protocol.json tool-error-not-found
  const notFound = await callRpc("tools/call", {
    name: "get_page",
    arguments: { route: "/en/v1/does-not-exist" },
  });
  const expectedNotFound = PROTOCOL_FIXTURE.toolErrorEnvelopes.find(
    (e) => e.id === "tool-error-not-found",
  );
  assert.ok(expectedNotFound);
  assert.deepEqual(notFound.result, expectedNotFound.result);

  // list_faqs (category filter & opaque keys)
  const faqsRes = await callRpc("tools/call", {
    name: "list_faqs",
    arguments: {
      locale: "en",
      category: "Billing & Plans",
      limit: 10,
      offset: 0,
    },
  });
  const faqsData = faqsRes.result?.structuredContent as {
    total: number;
    categories: Array<{ key: string; name: string; count: number }>;
    items: Array<{ title: string; route: string; summary: string }>;
  };
  assert.equal(faqsData.total, 1);
  assert.match(faqsData.categories[0].key, /^cat-[0-9a-f]{12}$/);
  assert.equal(faqsData.categories[0].name, "Billing & Plans");
  assert.equal(faqsData.items[0].route, "/en/faq/faq-1");

  // get_api_operation (operationId + method/path + validation)
  const apiOp = await callRpc("tools/call", {
    name: "get_api_operation",
    arguments: { operationId: "listUsers" },
  });
  const apiOpData = apiOp.result?.structuredContent as {
    apiTitle: string;
    method: string;
    path: string;
    operationId: string;
  };
  assert.equal(apiOpData.apiTitle, "AirPLM Users API");
  assert.equal(apiOpData.method, "GET");
  assert.equal(apiOpData.operationId, "listUsers");

  const apiBadArgs = await callRpc("tools/call", {
    name: "get_api_operation",
    arguments: { method: "GET" },
  });
  assert.equal(apiBadArgs.result?.isError, true);
  assert.equal(
    (apiBadArgs.result?.structuredContent as { code: string }).code,
    "VALIDATION_FAILED",
  );

  // resources/list & resources/read
  const resList = await callRpc("resources/list");
  const resources = resList.result?.resources as Array<{
    uri: string;
    mimeType: string;
  }>;
  assert.ok(resources.some((r) => r.uri === "docfabric://site/llms.txt"));
  assert.ok(resources.some((r) => r.uri === "docfabric://page/en/v1/guide"));

  const readLlms = await callRpc("resources/read", {
    uri: "docfabric://site/llms.txt",
  });
  const llmsContents = readLlms.result?.contents as Array<{
    mimeType: string;
    text: string;
  }>;
  assert.equal(llmsContents[0].mimeType, "text/plain");
  assert.ok(llmsContents[0].text.includes("# AirPLM Docs"));

  const readPage = await callRpc("resources/read", {
    uri: "docfabric://page/en/v1/guide",
  });
  const pageContents = readPage.result?.contents as Array<{
    mimeType: string;
    text: string;
  }>;
  assert.equal(pageContents[0].mimeType, "text/markdown");
  assert.equal(pageContents[0].text.startsWith("---\n"), true);

  // Disabled toggles in resources/read return NOT_FOUND
  const disabledSource = makeSource({
    manifest,
    distribution: { llmsTxtEnabled: false, markdownEndpointsEnabled: false },
  });
  const disabledLlmsRes = await handleReaderMcpRequest(
    new Request("https://docs.example.test/_mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "r1",
        method: "resources/read",
        params: { uri: "docfabric://site/llms.txt" },
      }),
    }),
    {
      accessMode: "public",
      mcpEnabled: true,
      loadSource: async () => disabledSource,
      searchSite: async () => ({ total: 0, items: [] }),
    },
  );
  const disabledLlmsJson = (await disabledLlmsRes.json()) as {
    error?: { data?: { code?: string } };
  };
  assert.equal(disabledLlmsJson.error?.data?.code, "NOT_FOUND");
});

test("buildRobotsTxt appends Disallow: /_mcp on public indexable sites and keeps Disallow: / on restricted/noindex sites", () => {
  const publicRobots = buildRobotsTxt({
    accessMode: "public",
    canonicalBaseUrl: "https://docs.example.test/s/help",
  });
  assert.ok(publicRobots.includes("Disallow: /_auth/"));
  assert.ok(publicRobots.includes("Disallow: /_gateway/"));
  assert.ok(publicRobots.includes("Disallow: /search"));
  assert.ok(publicRobots.includes("Disallow: /_mcp"));

  const restrictedRobots = buildRobotsTxt({
    accessMode: "restricted",
    canonicalBaseUrl: "https://secret.example.test/s/secret",
  });
  assert.equal(restrictedRobots, "User-agent: *\nDisallow: /\n");
});

// ---------------------------------------------------------------------------
// 2. Real multi-site server process tests (public root & prefix, restricted
//    zero-leakage fence, live search credential forwarding, invalidation, robots.txt)

function httpRequest(
  port: number,
  requestPath: string,
  options: {
    host: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string | Buffer;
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
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

let coreServer: http.Server | null = null;
let corePort = 0;
let rendererProcess: ChildProcess | null = null;
let rendererPort = 0;
let cacheDir = "";

const runtimeState = {
  publicMcpEnabled: true,
  rootMcpEnabled: true,
  restrictedMcpEnabled: true,
  restrictedValidToken: "Bearer valid-mcp-token",
  publicServingState: "serving",
  lastPublicSearchHeaders: null as http.IncomingHttpHeaders | null,
  lastRestrictedSearchHeaders: null as http.IncomingHttpHeaders | null,
};

before(async () => {
  const pubManifest = makeRichManifest({
    siteId: PUBLIC_SITE_ID,
    publicationId: "pub_mcp_pub",
    name: "Public Help MCP",
    mode: "public",
  });
  const rootManifest = makeRichManifest({
    siteId: ROOT_SITE_ID,
    publicationId: "pub_mcp_root",
    name: "Root Docs MCP",
    mode: "public",
  });
  const secManifest = makeRichManifest({
    siteId: RESTRICTED_SITE_ID,
    publicationId: "pub_mcp_sec",
    name: "Secret Restricted Portal",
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
            organizationId: ORG_ID,
            mountPrefix: "/s/help",
            servingState: runtimeState.publicServingState,
            accessMode: "public",
            activePublicationId: "pub_mcp_pub",
            activeBuildId: "bld_mcp_pub",
            canonicalBaseUrl: "http://help.example.test/s/help",
            readerQaEnabled: false,
            distribution: {
              ...DEFAULT_SITE_DISTRIBUTION,
              mcpEnabled: runtimeState.publicMcpEnabled,
            },
            // Even if a stale redirect existed on /_mcp, middleware must mount /_mcp before redirect.
            redirect:
              url.searchParams.get("path") === "/s/help/_mcp"
                ? { statusCode: 301, location: "/s/help/en/v1/guide" }
                : null,
          }),
        );
        return;
      }
      if (host === "root.example.test") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            matched: true,
            entrypointId: "ept_root",
            siteId: ROOT_SITE_ID,
            organizationId: ORG_ID,
            mountPrefix: "",
            servingState: "serving",
            accessMode: "public",
            activePublicationId: "pub_mcp_root",
            activeBuildId: "bld_mcp_root",
            canonicalBaseUrl: "http://root.example.test",
            readerQaEnabled: false,
            distribution: {
              ...DEFAULT_SITE_DISTRIBUTION,
              mcpEnabled: runtimeState.rootMcpEnabled,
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
            organizationId: ORG_ID,
            mountPrefix: "/s/secret",
            servingState: "serving",
            accessMode: "restricted",
            activePublicationId: "pub_mcp_sec",
            activeBuildId: "bld_mcp_sec",
            canonicalBaseUrl: "http://secret.example.test/s/secret",
            readerQaEnabled: false,
            distribution: {
              ...DEFAULT_SITE_DISTRIBUTION,
              mcpEnabled: runtimeState.restrictedMcpEnabled,
            },
            redirect: null,
          }),
        );
        return;
      }
      res.writeHead(404).end();
      return;
    }

    const pubMatch = /^\/api\/v1\/public\/sites\/([^/]+)\/publication$/.exec(
      url.pathname,
    );
    if (pubMatch) {
      const siteId = pubMatch[1];
      if (siteId === PUBLIC_SITE_ID) {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            siteId: PUBLIC_SITE_ID,
            publicationId: "pub_mcp_pub",
            buildId: "bld_mcp_pub",
            manifest: pubManifest,
            effectiveTheme: THEME,
          }),
        );
        return;
      }
      if (siteId === ROOT_SITE_ID) {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            siteId: ROOT_SITE_ID,
            publicationId: "pub_mcp_root",
            buildId: "bld_mcp_root",
            manifest: rootManifest,
            effectiveTheme: THEME,
          }),
        );
        return;
      }
      if (siteId === RESTRICTED_SITE_ID) {
        const auth = req.headers.authorization ?? "";
        const cookie = req.headers.cookie ?? "";
        if (!auth && !cookie) {
          res.writeHead(401, { "content-type": "application/json" }).end("{}");
          return;
        }
        if (auth === "Bearer denied-token" || auth === "Bearer revoked-token") {
          res.writeHead(403, { "content-type": "application/json" }).end("{}");
          return;
        }
        if (
          auth === runtimeState.restrictedValidToken ||
          cookie.includes("docfabric_session=valid")
        ) {
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({
              siteId: RESTRICTED_SITE_ID,
              publicationId: "pub_mcp_sec",
              buildId: "bld_mcp_sec",
              manifest: secManifest,
              effectiveTheme: THEME,
            }),
          );
          return;
        }
        res.writeHead(401, { "content-type": "application/json" }).end("{}");
        return;
      }
    }

    if (
      /^\/api\/v1\/public\/sites\/([^/]+)\/publication\/resources$/.test(
        url.pathname,
      )
    ) {
      if (url.pathname.includes(RESTRICTED_SITE_ID)) {
        const auth = req.headers.authorization ?? "";
        const cookie = req.headers.cookie ?? "";
        if (
          auth !== runtimeState.restrictedValidToken &&
          !cookie.includes("docfabric_session=valid")
        ) {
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
      if (resourcePath === "drawings/draw_1_v1.svg") {
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            sha256: SVG_SHA,
            content: SVG_BYTES.toString("base64"),
          }),
        );
        return;
      }
      res.writeHead(404).end();
      return;
    }

    const searchMatch = /^\/api\/v1\/public\/sites\/([^/]+)\/search$/.exec(
      url.pathname,
    );
    if (searchMatch) {
      const siteId = searchMatch[1];
      const q = url.searchParams.get("q") ?? "";
      if (siteId === RESTRICTED_SITE_ID) {
        runtimeState.lastRestrictedSearchHeaders = req.headers;
        const auth = req.headers.authorization ?? "";
        const cookie = req.headers.cookie ?? "";
        if (
          auth !== runtimeState.restrictedValidToken &&
          !cookie.includes("docfabric_session=valid")
        ) {
          res.writeHead(403, { "content-type": "application/json" }).end("{}");
          return;
        }
        res.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({
            total: 1,
            offset: 0,
            limit: 10,
            searchMode: "hybrid",
            items: [
              {
                documentId: DOC_1_ID,
                revision: 4,
                kind: "document",
                locale: "en",
                actualLocale: "en",
                localeFallback: false,
                title: "Quickstart Guide",
                bodySnippet: `Secret match for ${q}`,
                highlights: {},
                route: "/en/v1/guide",
                audience: "Internal",
              },
            ],
            facets: { kinds: { document: 1 }, locales: { en: 1 } },
          }),
        );
        return;
      }
      runtimeState.lastPublicSearchHeaders = req.headers;
      if (q === "trigger_unavailable") {
        res
          .writeHead(503, { "content-type": "application/problem+json" })
          .end(JSON.stringify({ code: "SEARCH_UNAVAILABLE", status: 503 }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          total: 2,
          offset: 0,
          limit: 10,
          searchMode: "hybrid",
          items: [
            {
              documentId: DOC_1_ID,
              revision: 4,
              kind: "document",
              locale: "en",
              actualLocale: "en",
              localeFallback: false,
              title: "Quickstart Guide",
              bodySnippet: `Matched ${q} in active snapshot`,
              highlights: {},
              route: "/en/v1/guide",
              audience: "Public",
            },
            {
              faqId: FAQ_1_ID,
              revision: 1,
              kind: "faq",
              locale: "en",
              actualLocale: "en",
              localeFallback: false,
              title: "How does reader MCP authenticate restricted sites?",
              bodySnippet: "Pass a valid Bearer API token",
              highlights: {},
              route: "/en/faq/faq-1",
              audience: "Public",
            },
          ],
          facets: { kinds: { document: 1, faq: 1 }, locales: { en: 2 } },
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
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-mcp-cache-"));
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

async function invalidateSite(siteId: string) {
  const res = await httpRequest(rendererPort, "/_internal/invalidate", {
    host: "127.0.0.1",
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-docfabric-renderer-token": SECRET,
    },
    body: JSON.stringify({ siteId }),
  });
  assert.equal(res.status, 204);
}

test("real renderer process serves /{mountPrefix}/_mcp and /_mcp per mcp-protocol.json, 6 tools, resources, and robots.txt", async () => {
  const send =
    (host: string, reqPath: string) =>
    async (req: {
      method: string;
      headers: Record<string, string>;
      body?: string;
    }) => {
      const res = await httpRequest(rendererPort, reqPath, {
        host,
        method: req.method,
        headers: req.headers,
        body: req.body,
      });
      const headers = new Headers();
      for (const [k, v] of Object.entries(res.headers)) {
        if (Array.isArray(v)) headers.set(k, v.join(", "));
        else if (typeof v === "string") headers.set(k, v);
      }
      return {
        status: res.status,
        headers,
        text: res.body.toString("utf8"),
      };
    };

  const readerCases = PROTOCOL_FIXTURE.cases.filter(
    (c) => c.surface === "both" || c.surface === "reader",
  );
  for (const testCase of readerCases) {
    await runFixtureCase(testCase, send("help.example.test", "/s/help/_mcp"));
    await runFixtureCase(testCase, send("root.example.test", "/_mcp"));
  }

  // Over 128 KiB rejected 413 by real HTTP server
  const oversized = JSON.stringify({
    jsonrpc: "2.0",
    id: "big",
    method: "ping",
    params: { pad: "x".repeat(READER_MCP_MAX_BODY_BYTES + 64) },
  });
  const overRes = await httpRequest(rendererPort, "/s/help/_mcp", {
    host: "help.example.test",
    method: "POST",
    headers: { "content-type": "application/json" },
    body: oversized,
  });
  assert.equal(overRes.status, 413);

  // Public site search_docs strips incoming credentials and returns zero internal IDs
  const searchRes = await httpRequest(rendererPort, "/s/help/_mcp", {
    host: "help.example.test",
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer should-be-stripped-on-public",
      cookie: "docfabric_session=should-be-stripped",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "s1",
      method: "tools/call",
      params: { name: "search_docs", arguments: { query: "DocFabric" } },
    }),
  });
  assert.equal(searchRes.status, 200);
  const searchText = searchRes.body.toString("utf8");
  assertNoInternalLeakage(searchText);
  assert.equal(runtimeState.lastPublicSearchHeaders?.authorization, undefined);
  assert.equal(runtimeState.lastPublicSearchHeaders?.cookie, undefined);
  const searchPayload = JSON.parse(searchText) as {
    result: {
      structuredContent: {
        total: number;
        items: Array<{ route: string; categoryName?: string }>;
      };
    };
  };
  assert.equal(searchPayload.result.structuredContent.total, 2);
  assert.equal(
    searchPayload.result.structuredContent.items[0].route,
    "/en/v1/guide",
  );
  assert.equal(
    searchPayload.result.structuredContent.items[1].categoryName,
    "Billing & Plans",
  );

  // Search unavailable (503 from Core) -> isError: true + SEARCH_UNAVAILABLE
  const searchErrRes = await httpRequest(rendererPort, "/s/help/_mcp", {
    host: "help.example.test",
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "s-err",
      method: "tools/call",
      params: {
        name: "search_docs",
        arguments: { query: "trigger_unavailable" },
      },
    }),
  });
  const searchErrJson = JSON.parse(searchErrRes.body.toString("utf8")) as {
    result: {
      isError: boolean;
      structuredContent: { code: string; retryable: boolean };
    };
  };
  assert.equal(searchErrJson.result.isError, true);
  assert.equal(
    searchErrJson.result.structuredContent.code,
    "SEARCH_UNAVAILABLE",
  );
  assert.equal(searchErrJson.result.structuredContent.retryable, true);

  // resources/read docfabric://site/llms.txt and docfabric://page/{route}
  const resRead = await httpRequest(rendererPort, "/_mcp", {
    host: "root.example.test",
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "rr-1",
      method: "resources/read",
      params: { uri: "docfabric://page/en/v1/guide" },
    }),
  });
  assert.equal(resRead.status, 200);
  const resReadText = resRead.body.toString("utf8");
  assertNoInternalLeakage(resReadText);
  const resReadJson = JSON.parse(resReadText) as {
    result: { contents: Array<{ mimeType: string; text: string }> };
  };
  assert.equal(resReadJson.result.contents[0].mimeType, "text/markdown");
  assert.ok(resReadJson.result.contents[0].text.includes("Quickstart Guide"));

  // Toggle mcpEnabled -> false and invalidate -> 404 on POST, still 405 on GET; toggle back -> 200
  runtimeState.publicMcpEnabled = false;
  await invalidateSite(PUBLIC_SITE_ID);
  const disabledPost = await httpRequest(rendererPort, "/s/help/_mcp", {
    host: "help.example.test",
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "off", method: "ping" }),
  });
  assert.equal(disabledPost.status, 404);
  const disabledGet = await httpRequest(rendererPort, "/s/help/_mcp", {
    host: "help.example.test",
    method: "GET",
  });
  assert.equal(disabledGet.status, 405);
  assert.equal(disabledGet.headers.allow, "POST");

  runtimeState.publicMcpEnabled = true;
  await invalidateSite(PUBLIC_SITE_ID);
  const reenabledPost = await httpRequest(rendererPort, "/s/help/_mcp", {
    host: "help.example.test",
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "on", method: "ping" }),
  });
  assert.equal(reenabledPost.status, 200);

  // Public robots.txt contains Disallow: /_mcp
  const robots = await httpRequest(rendererPort, "/s/help/robots.txt", {
    host: "help.example.test",
  });
  assert.equal(robots.status, 200);
  assert.ok(robots.body.toString("utf8").includes("Disallow: /_mcp"));

  // Deactivated site returns 404 on /_mcp
  runtimeState.publicServingState = "deactivated";
  await invalidateSite(PUBLIC_SITE_ID);
  const deactivatedPost = await httpRequest(rendererPort, "/s/help/_mcp", {
    host: "help.example.test",
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "deact", method: "ping" }),
  });
  assert.equal(deactivatedPost.status, 404);
  runtimeState.publicServingState = "serving";
  await invalidateSite(PUBLIC_SITE_ID);
});

test("restricted site enforces live 401 JSON/403 before mcpEnabled, no-store private + Vary + X-Robots-Tag, and zero leakage", async () => {
  const assertRestrictedHeaders = (headers: http.IncomingHttpHeaders) => {
    assert.equal(headers["cache-control"], "no-store, private");
    assert.equal(headers["vary"], "Cookie, Authorization");
    assert.equal(headers["x-robots-tag"], "noindex, nofollow");
    assert.equal(headers["x-content-type-options"], "nosniff");
  };

  // GET /_mcp -> 405 + Allow: POST + restricted headers
  const getRes = await httpRequest(rendererPort, "/s/secret/_mcp", {
    host: "secret.example.test",
    method: "GET",
  });
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.allow, "POST");
  assertRestrictedHeaders(getRes.headers);

  // Unauthenticated POST -> 401 JSON + WWW-Authenticate: Bearer, NOT HTML login page, regardless of mcpEnabled!
  for (const mcpEnabled of [true, false]) {
    runtimeState.restrictedMcpEnabled = mcpEnabled;
    await invalidateSite(RESTRICTED_SITE_ID);

    const unauth = await httpRequest(rendererPort, "/s/secret/_mcp", {
      host: "secret.example.test",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "u1", method: "tools/list" }),
    });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers["www-authenticate"], "Bearer");
    assert.match(unauth.headers["content-type"] ?? "", /application\/json/);
    assertRestrictedHeaders(unauth.headers);
    const unauthBody = unauth.body.toString("utf8");
    assert.equal(unauthBody.includes("<!doctype html"), false);
    assert.equal(unauthBody.includes("Secret Restricted Portal"), false);
    assertNoInternalLeakage(unauthBody);
    assert.deepEqual(JSON.parse(unauthBody), {
      code: "UNAUTHENTICATED",
      status: 401,
      title: "Authentication required",
    });

    // Unauthorized POST (403 from Core) -> 403 JSON, zero leakage, regardless of mcpEnabled!
    const denied = await httpRequest(rendererPort, "/s/secret/_mcp", {
      host: "secret.example.test",
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer denied-token",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: "d1", method: "tools/list" }),
    });
    assert.equal(denied.status, 403);
    assertRestrictedHeaders(denied.headers);
    const deniedBody = denied.body.toString("utf8");
    assert.equal(deniedBody.includes("Secret Restricted Portal"), false);
    assertNoInternalLeakage(deniedBody);
    assert.deepEqual(JSON.parse(deniedBody), {
      code: "FORBIDDEN",
      status: 403,
      title: "Forbidden",
    });
  }

  // Authorized POST when mcpEnabled=false -> 404 with restricted headers
  runtimeState.restrictedMcpEnabled = false;
  await invalidateSite(RESTRICTED_SITE_ID);
  const authDisabled = await httpRequest(rendererPort, "/s/secret/_mcp", {
    host: "secret.example.test",
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer valid-mcp-token",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: "ad1", method: "ping" }),
  });
  assert.equal(authDisabled.status, 404);
  assertRestrictedHeaders(authDisabled.headers);

  // Authorized POST when mcpEnabled=true -> 200, search_docs forwards credentials
  runtimeState.restrictedMcpEnabled = true;
  await invalidateSite(RESTRICTED_SITE_ID);
  const authSearch = await httpRequest(rendererPort, "/s/secret/_mcp", {
    host: "secret.example.test",
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer valid-mcp-token",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "as1",
      method: "tools/call",
      params: { name: "search_docs", arguments: { query: "Secret" } },
    }),
  });
  assert.equal(authSearch.status, 200);
  assertRestrictedHeaders(authSearch.headers);
  const authSearchText = authSearch.body.toString("utf8");
  assertNoInternalLeakage(authSearchText);
  assert.equal(
    runtimeState.lastRestrictedSearchHeaders?.authorization,
    "Bearer valid-mcp-token",
  );
  const parsedSearch = JSON.parse(authSearchText) as {
    result: { structuredContent: { items: Array<{ snippet: string }> } };
  };
  assert.ok(
    parsedSearch.result.structuredContent.items[0].snippet.includes(
      "Secret match",
    ),
  );

  // Token revocation takes effect on the very next request without restart
  const revoked = await httpRequest(rendererPort, "/s/secret/_mcp", {
    host: "secret.example.test",
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer revoked-token",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: "rev1", method: "ping" }),
  });
  assert.equal(revoked.status, 403);
  assertRestrictedHeaders(revoked.headers);

  // Restricted robots.txt stays Disallow: /
  const secRobots = await httpRequest(rendererPort, "/s/secret/robots.txt", {
    host: "secret.example.test",
  });
  assert.equal(secRobots.status, 200);
  assert.equal(secRobots.body.toString("utf8"), "User-agent: *\nDisallow: /\n");
});
