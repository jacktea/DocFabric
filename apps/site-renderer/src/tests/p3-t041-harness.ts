// P3-T041 shared test harness: a Publication with a deep document tree, an
// image, multi-level headings, a FAQ and an API, served by a behaviour-real
// local mock Core to a freshly built multi-site renderer process.
//
// The default AirPLM fixture is a flat list, so it cannot exercise a Folder, a
// parent document or the scrollspy. Everything here is built in memory: the
// mock Core speaks the four endpoints the runtime consumes (resolve, the
// publication envelope, pinned resources and the reader search).
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { ensureSiteRendererBuild } from "./_build-cache.ts";
import type {
  ApiPayload,
  FaqPayloadV3,
  KDocNode,
  PublicationManifestV3,
  SiteTemplateKey,
  ThemeTokens,
} from "../types.ts";
import { getRepositoryRoot } from "../lib/loader.ts";
import { SITE_TEMPLATE_PRESETS } from "../lib/site.ts";

export const RENDERER_SECRET = "t041-renderer-secret-value";
export const SESSION_COOKIE = "docfabric_session=valid";

export const PUBLIC_SITE = {
  host: "tree.example.test",
  siteId: "site_tree",
  mountPrefix: "/s/tree",
  publicationId: "pub_tree",
  buildId: "bld_tree",
};
export const RESTRICTED_SITE = {
  host: "private.example.test",
  siteId: "site_private",
  mountPrefix: "/s/private",
  publicationId: "pub_private",
  buildId: "bld_private",
};

/** The same tree under each remaining template (the public Site is the
 * help-center one), for the template × mode × viewport matrix of spec §6. */
export const TEMPLATE_SITES = (
  ["developer-portal", "internal-knowledge", "partner-portal", "blank"] as const
).map((template) => ({
  template,
  host: `${template}.example.test`,
  siteId: `site_${template}`,
  mountPrefix: `/s/${template}`,
  publicationId: `pub_${template}`,
  buildId: `bld_${template}`,
}));

const sha256 = (bytes: Buffer): string =>
  crypto.createHash("sha256").update(bytes).digest("hex");

/** Deterministic PNG, so no binary fixture has to live in the repository. */
export function pngBytes(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number],
): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    raw[offset] = 0;
    offset += 1;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      offset += 3;
    }
  }
  const chunk = (kind: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(kind, "ascii"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const clamp = (value: number): number => Math.max(0, Math.min(255, value));

/** An 800×450 "architecture diagram": gradient page, three boxes, a band. */
export const DIAGRAM_BYTES = pngBytes(800, 450, (x, y) => {
  const page: [number, number, number] = [
    236 + Math.floor((14 * y) / 450),
    242 + Math.floor((8 * x) / 800),
    247,
  ];
  const boxes: Array<
    [number, number, number, number, [number, number, number]]
  > = [
    [70, 90, 300, 170, [37, 99, 235]],
    [440, 90, 290, 170, [14, 165, 233]],
    [250, 290, 300, 110, [30, 41, 59]],
  ];
  for (const [bx, by, bw, bh, color] of boxes) {
    if (x >= bx && x < bx + bw && y >= by && y < by + bh) {
      const inner =
        x >= bx + 10 && x < bx + bw - 10 && y >= by + 10 && y < by + bh - 10;
      return inner
        ? [clamp(color[0] + 26), clamp(color[1] + 26), clamp(color[2] + 26)]
        : color;
    }
  }
  if (y >= 215 && y < 285 && x >= 120 && x < 680) {
    return (x + y) % 18 < 9 ? [203, 213, 225] : [148, 163, 184];
  }
  return [clamp(page[0]), clamp(page[1]), clamp(page[2])];
});

export const ICON_BYTES = pngBytes(24, 24, () => [37, 99, 235]);

/** A 640×360 companion image, so the lightbox gallery has two entries. */
export const PLAIN_BYTES = pngBytes(640, 360, (x, y) => {
  const left: [number, number, number] = [
    5,
    150 + Math.floor((40 * y) / 360),
    105,
  ];
  const right: [number, number, number] = [244, 114, 182];
  return x < 320 ? left : right;
});

const kdoc = (content: KDocNode[]) => ({
  schema: "kdoc" as const,
  version: 1 as const,
  type: "document" as const,
  content,
});

const text = (value: string): KDocNode => ({ type: "text", text: value });
const paragraph = (id: string, value: string): KDocNode => ({
  type: "paragraph",
  id,
  content: [text(value)],
});
const heading = (id: string, level: number, value: string): KDocNode => ({
  type: "heading",
  id,
  attrs: { level },
  content: [text(value)],
});

/** Filler prose, so the guide page scrolls and every section has body height. */
const filler = (prefix: string, count: number): KDocNode[] =>
  Array.from({ length: count }, (_, index) =>
    paragraph(
      `${prefix}-p${index + 1}`,
      `Paragraph ${index + 1}. The reader keeps the exact frozen bytes of the active publication; links, excerpts and images are resolved from that snapshot and never from a live draft. Read through the section at your own pace, the table of contents on the right follows the heading you are reading.`,
    ),
  );

const section = (
  id: string,
  level: number,
  title: string,
  count: number,
): KDocNode[] => [heading(id, level, title), ...filler(id, count)];

const GUIDE_BODY = kdoc([
  paragraph(
    "g-intro",
    "This guide walks through the collapsible tree, the quick search and the reading aids.",
  ),
  ...section("g-overview", 2, "Overview", 3),
  ...section("g-install", 2, "Install", 4),
  ...section("g-requirements", 3, "Requirements", 3),
  {
    type: "image",
    id: "g-diagram",
    attrs: { altText: "Three-tier deployment architecture", align: "center" },
  },
  {
    type: "image",
    id: "g-plain",
    attrs: { altText: "Published pipeline overview" },
  },
  ...section("g-deploy", 2, "Deploy", 4),
  ...section("g-verify", 3, "Verify", 4),
  ...section("g-checks", 4, "Health checks", 2),
  {
    type: "image",
    id: "g-icon",
    attrs: { width: 24, height: 24, altText: "" },
  },
  paragraph(
    "g-icon-note",
    "The tiny inline icon above is decoration: it is not a lightbox trigger.",
  ),
  ...section("g-troubleshoot", 2, "Troubleshoot", 4),
]);

const SHORT_BODY = kdoc([
  paragraph("intro-p1", "Welcome. Start here and then open the user guide."),
  heading("intro-next", 2, "Next steps"),
  paragraph("intro-p2", "Open the user guide when you are ready."),
]);

export interface PinnedResource {
  bytes: Buffer;
  sha256: string;
  mediaType: string;
}

const jsonResource = (value: unknown): PinnedResource => {
  const bytes = Buffer.from(JSON.stringify(value), "utf8");
  return { bytes, sha256: sha256(bytes), mediaType: "application/json" };
};

export function faqPayload(faqId: string, question: string): FaqPayloadV3 {
  return {
    schema: "faq-payload",
    version: 3,
    projectId: "prj_tree",
    faqId,
    revision: 3,
    locale: { target: "en", actual: "en", fallback: false },
    question,
    audience: "Public",
    answer: kdoc([
      paragraph(`${faqId}-a1`, `Answer for: ${question}`),
      heading(`${faqId}-h1`, 2, "How to reset"),
      paragraph(`${faqId}-a2`, "Open Settings, choose Session, then Reset."),
    ]),
    bindings: { assets: [], snippets: [], documents: [], apis: [] },
    categories: [
      { categoryId: "cat_accounts", name: "Accounts", sortOrder: 0 },
    ],
  };
}

export function apiPayload(): ApiPayload {
  const document =
    "openapi: 3.1.0\ninfo:\n  title: Platform API\n  version: 1.0.0\n";
  const documentBytes = Buffer.from(document, "utf8");
  const operation = (
    method: string,
    opPath: string,
    summary: string,
    responses: ApiPayload["contract"]["operations"][number]["responses"] = [],
  ) => ({
    method,
    path: opPath,
    operationId: null,
    summary,
    description: null,
    deprecated: false,
    tags: ["Sites"],
    parameters: [],
    requestBody: null,
    responses,
    security: null,
    securityExplicit: false,
  });
  return {
    schema: "api-payload",
    version: 1,
    projectId: "prj_tree",
    apiDefinitionId: "api_platform",
    definitionRevision: 2,
    apiVersion: "1.0.0",
    openapiVersion: "3.1.0",
    sourceFormat: "yaml",
    title: "Platform API",
    description: "Contract reference",
    locale: { target: "en", actual: "en", fallback: false },
    validationState: "valid",
    document,
    documentSha256: sha256(documentBytes),
    documentByteSize: documentBytes.length,
    contract: {
      apiVersion: "1.0.0",
      openapiVersion: "3.1.0",
      tags: [{ name: "Sites", description: null, operationCount: 2 }],
      operations: [
        operation(
          "GET",
          "/api/v1/sites/{siteId}/publications",
          "List publications",
          [
            {
              status: "200",
              description: "OK",
              contentTypes: ["application/json"],
              schema: {
                type: "object",
                format: null,
                nullable: false,
                ref: null,
                items: null,
              },
              headers: [
                {
                  name: "Cache-Control",
                  required: true,
                  deprecated: false,
                  description: "Cache policy",
                  schema: {
                    type: "string",
                    format: null,
                    nullable: false,
                    ref: null,
                    items: null,
                    constraints: {
                      minLength: null,
                      maxLength: null,
                      minimum: null,
                      maximum: null,
                      pattern: null,
                      default: null,
                      const: "no-store",
                    },
                  },
                },
              ],
            },
          ],
        ),
        operation(
          "POST",
          "/api/v1/sites/{siteId}/publications",
          "Trigger build",
        ),
      ],
      schemas: [],
      securitySchemes: [],
      security: [],
      servers: [],
      unresolvedReferences: [],
    },
  };
}

export interface TreePublication {
  manifest: PublicationManifestV3;
  resources: Map<string, PinnedResource>;
  effectiveTheme: ThemeTokens;
}

/** Build the whole Publication for one Site identity and access mode. */
export function treePublication(options: {
  siteId: string;
  accessMode?: "public" | "restricted";
  template?: SiteTemplateKey;
}): TreePublication {
  const template = options.template ?? "help-center";
  const accessMode = options.accessMode ?? "public";
  const resources = new Map<string, PinnedResource>();
  const pin = (resourcePath: string, resource: PinnedResource): string => {
    resources.set(resourcePath, resource);
    return resource.sha256;
  };
  const faq = faqPayload("faq_reset", "How do I reset a password?");
  const api = apiPayload();
  const diagramPath = "assets/diagram-v1.png";
  const iconPath = "assets/icon-v1.png";
  const plainPath = "assets/plain-v1.png";

  const document = (
    documentId: string,
    title: string,
    route: string,
    body: ReturnType<typeof kdoc>,
    assets: Array<{
      blockId: string;
      assetId: string;
      version: number;
      altText?: string;
    }> = [],
  ) => ({
    documentId,
    spaceId: "spc_tree",
    revision: 3,
    locale: { target: "en", actual: "en", fallback: false },
    audience: "Public",
    title,
    route,
    body,
    bindings: { assets, snippets: [], documents: [], apis: [] },
  });
  const documentZh = (
    documentId: string,
    title: string,
    route: string,
    titleHeading: string,
  ) => ({
    documentId,
    spaceId: "spc_tree",
    revision: 2,
    locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
    audience: "Public",
    title,
    route,
    body: kdoc([
      paragraph(`${documentId}-p1`, "这是已批准的中文修订。"),
      heading(`${documentId}-h1`, 2, titleHeading),
      paragraph(`${documentId}-p2`, "继续阅读下一节。"),
    ]),
    bindings: { assets: [], snippets: [], documents: [], apis: [] },
  });

  const manifest: PublicationManifestV3 = {
    schema: "publication",
    version: 3,
    publicationId: "pub_shared",
    site: {
      siteId: options.siteId,
      projectId: "prj_tree",
      name: "Tree Docs",
      access: { mode: accessMode },
    },
    theme: {
      name: template,
      presetKey: template,
      tokens: {
        primaryColor: SITE_TEMPLATE_PRESETS[template].lightTokens.brandPrimary,
        backgroundColor:
          SITE_TEMPLATE_PRESETS[template].lightTokens.pageBackground,
        textColor: SITE_TEMPLATE_PRESETS[template].lightTokens.bodyText,
        fontFamily: "system-sans",
      },
      darkTokens: SITE_TEMPLATE_PRESETS[template].darkTokens,
      appearance: {
        colorMode: "light",
        homeMode: "portal",
        contentWidth: "standard",
        brandSubtitle: "帮助中心",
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
            id: "start",
            label: "Get started",
            children: [
              {
                kind: "page",
                id: "intro",
                label: "Introduction",
                target: { kind: "document", documentId: "intro" },
              },
              {
                kind: "group",
                id: "concepts",
                label: "Core concepts",
                children: [
                  {
                    kind: "page",
                    id: "model",
                    label: "Data model",
                    target: { kind: "document", documentId: "model" },
                  },
                ],
              },
            ],
          },
          {
            kind: "group",
            id: "guides",
            label: "User Guide",
            children: [
              {
                kind: "page",
                id: "guide",
                label: "Guide",
                target: { kind: "document", documentId: "guide" },
                children: [
                  {
                    kind: "page",
                    id: "guide-child",
                    label: "Guide child",
                    target: { kind: "document", documentId: "child" },
                  },
                  {
                    kind: "group",
                    id: "adv",
                    label: "Advanced",
                    children: [
                      {
                        kind: "page",
                        id: "deep",
                        label: "Deep dive",
                        target: { kind: "document", documentId: "deep" },
                        children: [
                          {
                            kind: "page",
                            id: "deeper",
                            label: "Even deeper",
                            target: { kind: "document", documentId: "deeper" },
                          },
                        ],
                      },
                    ],
                  },
                  {
                    kind: "page",
                    id: "guide-retired",
                    label: "Retired page",
                    target: { kind: "document", documentId: "retired" },
                    children: [
                      {
                        kind: "page",
                        id: "guide-retired-child",
                        label: "Retired child",
                        target: { kind: "document", documentId: "child" },
                      },
                    ],
                  },
                  {
                    kind: "page",
                    id: "faq-entry",
                    label: "Reset password",
                    target: { kind: "faq", faqId: "faq_reset" },
                  },
                ],
              },
            ],
          },
          {
            kind: "page",
            id: "standalone",
            label: "Standalone",
            target: { kind: "document", documentId: "standalone" },
          },
          { kind: "group", id: "empty", label: "Empty folder", children: [] },
        ],
      },
      {
        targetLocale: "zh-CN",
        items: [
          {
            kind: "group",
            id: "start",
            label: "开始使用",
            children: [
              {
                kind: "page",
                id: "intro",
                label: "简介",
                target: { kind: "document", documentId: "intro" },
              },
            ],
          },
          {
            kind: "group",
            id: "guides",
            label: "用户指南",
            children: [
              {
                kind: "page",
                id: "guide",
                label: "指南",
                target: { kind: "document", documentId: "guide" },
                children: [
                  {
                    kind: "page",
                    id: "guide-child",
                    label: "指南子页",
                    target: { kind: "document", documentId: "child" },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    documents: [
      document("intro", "Introduction", "/en/intro", SHORT_BODY),
      document("model", "Data model", "/en/concepts/data-model", SHORT_BODY),
      document("guide", "Guide", "/en/guide", GUIDE_BODY, [
        { blockId: "g-diagram", assetId: "asset_diagram", version: 1 },
        { blockId: "g-plain", assetId: "asset_plain", version: 1 },
        { blockId: "g-icon", assetId: "asset_icon", version: 1, altText: "" },
      ]),
      document("child", "Guide child", "/en/guide/child", SHORT_BODY),
      document("deep", "Deep dive", "/en/guide/advanced/deep-dive", SHORT_BODY),
      document(
        "deeper",
        "Even deeper",
        "/en/guide/advanced/deep-dive/even-deeper",
        SHORT_BODY,
      ),
      document("standalone", "Standalone", "/en/standalone", SHORT_BODY),
      documentZh("intro", "简介", "/zh-CN/intro", "后续步骤"),
      documentZh("guide", "指南", "/zh-CN/guide", "后续步骤"),
      documentZh("child", "指南子页", "/zh-CN/guide/child", "后续步骤"),
    ],
    snippets: [],
    faqs: [
      {
        scope: "project",
        projectId: "prj_tree",
        faqId: "faq_reset",
        revision: 3,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "How do I reset a password?",
        route: "/en/faq/reset-password",
        payload: {
          path: "faqs/faq_reset-r3-en.json",
          sha256: pin("faqs/faq_reset-r3-en.json", jsonResource(faq)),
          mediaType: "application/json",
        },
      },
    ],
    apis: [
      {
        scope: "project",
        projectId: "prj_tree",
        apiDefinitionId: "api_platform",
        definitionRevision: 2,
        apiVersion: "1.0.0",
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "Platform API",
        route: "/en/api/platform",
        payload: {
          path: "apis/api_platform-r2-en.json",
          sha256: pin("apis/api_platform-r2-en.json", jsonResource(api)),
          mediaType: "application/json",
        },
      },
    ],
    assets: [
      {
        assetId: "asset_diagram",
        version: 1,
        resource: {
          path: diagramPath,
          sha256: pin(diagramPath, {
            bytes: DIAGRAM_BYTES,
            sha256: sha256(DIAGRAM_BYTES),
            mediaType: "image/png",
          }),
          mediaType: "image/png",
        },
        defaultAltText: "Architecture diagram",
      },
      {
        assetId: "asset_icon",
        version: 1,
        resource: {
          path: iconPath,
          sha256: pin(iconPath, {
            bytes: ICON_BYTES,
            sha256: sha256(ICON_BYTES),
            mediaType: "image/png",
          }),
          mediaType: "image/png",
        },
        defaultAltText: "Icon",
      },
      {
        assetId: "asset_plain",
        version: 1,
        resource: {
          path: plainPath,
          sha256: pin(plainPath, {
            bytes: PLAIN_BYTES,
            sha256: sha256(PLAIN_BYTES),
            mediaType: "image/png",
          }),
          mediaType: "image/png",
        },
        defaultAltText: "Pipeline",
      },
    ],
    excerpts: [],
    resolution: { hidden: [], archivedSpaces: [] },
  };
  // The publication id of the manifest must follow the Site the mock Core serves.
  return {
    manifest,
    resources,
    effectiveTheme: SITE_TEMPLATE_PRESETS[template].lightTokens,
  };
}

/** One reader-search answer of the mock Core. */
export function searchAnswer(options: {
  query: string;
  credential: string;
  restricted: boolean;
}): { status: number; body: unknown } {
  if (options.credential.includes("docfabric_session=forbidden")) {
    return { status: 403, body: { code: "FORBIDDEN" } };
  }
  if (options.restricted && !options.credential.includes(SESSION_COOKIE)) {
    return { status: 401, body: { code: "UNAUTHORIZED" } };
  }
  if (options.query.includes("boom")) {
    return { status: 503, body: { code: "UNAVAILABLE" } };
  }
  if (options.query.includes("empty")) {
    return {
      status: 200,
      body: {
        total: 0,
        offset: 0,
        limit: 24,
        items: [],
        facets: { kinds: {}, locales: {} },
      },
    };
  }
  const hit = (kind: string, title: string, route: string, locale: string) => ({
    kind,
    title,
    bodySnippet: `…${title} <mark>${options.query}</mark> explained in one paragraph…`,
    route,
    locale,
    actualLocale: locale,
    localeFallback: false,
    revision: 3,
    audience: "Public",
  });
  return {
    status: 200,
    body: {
      total: 5,
      offset: 0,
      limit: 24,
      items: [
        hit("document", "指南", "/zh-CN/guide", "zh-CN"),
        hit("document", "Guide", "/en/guide", "en"),
        hit(
          "faq",
          "How do I reset a password?",
          "/en/faq/reset-password",
          "en",
        ),
        hit("api_contract", "Platform API", "/en/api/platform", "en"),
        // Hostile rows: an unknown kind and a route off the Site origin.
        hit("attachment", "Evil attachment", "/en/guide", "en"),
        hit("document", "Evil document", "//evil.example/landing", "en"),
      ],
      facets: {
        kinds: { document: 2, faq: 1, api_contract: 1 },
        locales: { en: 3, "zh-CN": 1 },
      },
    },
  };
}

export interface Stack {
  rendererPort: number;
  corePort: number;
  /** Every search the mock Core answered, in order. */
  searches: Array<{
    host: string;
    siteId: string;
    query: string;
    credential: string;
  }>;
  stop(): Promise<void>;
}

export function httpJson(
  port: number,
  requestPath: string,
  host: string,
  headers: Record<string, string> = {},
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: "127.0.0.1",
        port,
        path: requestPath,
        method: "GET",
        headers: { host, ...headers },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    request.end();
  });
}

/**
 * Build the renderer in multi-site mode, then run it against the mock Core.
 * One process serves the public tree Site and the restricted twin Site.
 */
export async function startStack(): Promise<Stack> {
  const repoRoot = getRepositoryRoot();
  const siteRendererDir = path.join(repoRoot, "apps/site-renderer");
  const outDir = ensureSiteRendererBuild({ mode: "multi-site" });

  const sites = [
    {
      ...PUBLIC_SITE,
      publication: treePublication({ siteId: PUBLIC_SITE.siteId }),
      accessMode: "public" as const,
    },
    {
      ...RESTRICTED_SITE,
      publication: treePublication({
        siteId: RESTRICTED_SITE.siteId,
        accessMode: "restricted",
      }),
      accessMode: "restricted" as const,
    },
    ...TEMPLATE_SITES.map((site) => ({
      ...site,
      publication: treePublication({
        siteId: site.siteId,
        template: site.template,
      }),
      accessMode: "public" as const,
    })),
  ];
  const searches: Stack["searches"] = [];
  const core = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const json = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const credential = request.headers.cookie ?? "";
    if (url.pathname === "/api/v1/internal/runtime/resolve") {
      const host = (url.searchParams.get("host") ?? "").split(":")[0];
      const site = sites.find((candidate) => candidate.host === host);
      if (!site) return json(404, { code: "NOT_FOUND" });
      return json(200, {
        matched: true,
        entrypointId: `ep_${site.siteId}`,
        siteId: site.siteId,
        organizationId: "org_tree",
        mountPrefix: site.mountPrefix,
        servingState: "serving",
        accessMode: site.accessMode,
        activePublicationId: site.publicationId,
        activeBuildId: site.buildId,
        canonicalBaseUrl: `http://${host}${site.mountPrefix}`,
      });
    }
    const analytics = url.pathname.match(
      /^\/api\/v1\/public\/sites\/([^/]+)\/analytics\/(page-views|feedback)$/,
    );
    if (analytics) {
      if (analytics[2] === "feedback" && request.method === "GET") {
        return json(200, { helpfulVotes: 0, totalVotes: 0, helpfulRate: null });
      }
      response.writeHead(204);
      response.end();
      return;
    }
    const search = url.pathname.match(
      /^\/api\/v1\/public\/sites\/([^/]+)\/search$/,
    );
    if (search) {
      const site = sites.find((candidate) => candidate.siteId === search[1]);
      if (!site) return json(404, { code: "NOT_FOUND" });
      const query = url.searchParams.get("q") ?? "";
      searches.push({
        host: request.headers.host ?? "",
        siteId: site.siteId,
        query,
        credential,
      });
      const answer = searchAnswer({
        query,
        credential,
        restricted: site.accessMode === "restricted",
      });
      return json(answer.status, answer.body);
    }
    const publication = url.pathname.match(
      /^\/api\/v1\/public\/sites\/([^/]+)\/publication(\/resources)?$/,
    );
    if (publication) {
      const site = sites.find(
        (candidate) => candidate.siteId === publication[1],
      );
      if (!site) return json(404, { code: "NOT_FOUND" });
      if (
        site.accessMode === "restricted" &&
        credential.includes("docfabric_session=forbidden")
      ) {
        return json(403, { code: "FORBIDDEN" });
      }
      if (
        site.accessMode === "restricted" &&
        !credential.includes(SESSION_COOKIE)
      ) {
        return json(401, { code: "UNAUTHORIZED" });
      }
      const { manifest, resources, effectiveTheme } = site.publication;
      if (!publication[2]) {
        return json(200, {
          siteId: site.siteId,
          publicationId: site.publicationId,
          buildId: site.buildId,
          manifest: {
            ...manifest,
            publicationId: site.publicationId,
            site: { ...manifest.site, siteId: site.siteId },
          },
          effectiveTheme,
        });
      }
      const resource = resources.get(url.searchParams.get("path") ?? "");
      if (!resource) {
        response.writeHead(404);
        response.end();
        return;
      }
      return json(200, {
        sha256: resource.sha256,
        content: resource.bytes.toString("base64"),
      });
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => core.listen(0, "127.0.0.1", resolve));
  const corePort = (core.address() as { port: number }).port;

  const cacheRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "docfabric-t041-cache-"),
  );
  const portProbe = http.createServer();
  await new Promise<void>((resolve) =>
    portProbe.listen(0, "127.0.0.1", resolve),
  );
  const rendererPort = (portProbe.address() as { port: number }).port;
  await new Promise<void>((resolve) => portProbe.close(() => resolve()));

  const renderer: ChildProcess = spawn(
    process.execPath,
    [path.join(outDir, "server/entry.mjs")],
    {
      cwd: siteRendererDir,
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(rendererPort),
        DOCFABRIC_CORE_URL: `http://127.0.0.1:${corePort}/api/v1`,
        DOCFABRIC_RENDERER_SECRET: RENDERER_SECRET,
        DOCFABRIC_RENDERER_CACHE_DIR: cacheRoot,
        DOCFABRIC_RENDERER_RESOLVE_TTL_MS: "2000",
      },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const probe = await httpJson(rendererPort, "/_healthz", "localhost");
      if (probe.status === 200) break;
    } catch {
      // The renderer is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    rendererPort,
    corePort,
    searches,
    async stop() {
      renderer.kill("SIGTERM");
      await new Promise<void>((resolve) => core.close(() => resolve()));
      fs.rmSync(cacheRoot, { recursive: true, force: true });
    },
  };
}
