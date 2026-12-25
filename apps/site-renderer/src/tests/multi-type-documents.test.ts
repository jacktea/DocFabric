import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  PublicationManifestV3,
  RuntimeSiteDistribution,
} from "../types.ts";
import {
  buildAiDistribution,
  buildLlmsFullTxt,
  renderMarkdownPage,
} from "../lib/aiDistribution.ts";
import {
  attachmentContentDisposition,
  buildResourceSecurityHeaders,
  formatFileByteSize,
  parseSingleByteRangeHeader,
} from "../lib/fileResources.ts";
import {
  loadFileTextPreview,
  publicationManifestProblem,
  resolveDocumentRef,
  type ReaderSource,
} from "../lib/loader.ts";
import {
  PublicationMaterializer,
  pinnedResources,
  servePublicResource,
} from "../lib/multiSiteCache.ts";
import { privatePayloadPlan } from "../lib/private.ts";
import {
  READER_PDF_IGNORED_SHORTCUTS,
  buildReaderPdfViewerConfig,
  resolveReaderPdfJsPaths,
} from "../lib/readerPdfViewer.ts";
import { readerRouteProps, readerRoutes } from "../lib/routes.ts";
import { buildSitemapXml } from "../lib/seo.ts";
import {
  groupQuickItems,
  itemsFromSearchResponse,
  parseQuickSearchIndex,
  searchQuickIndex,
} from "../lib/quickSearch.ts";
import { buildQuickSearchIndex } from "../lib/quickSearchServer.ts";

const sha = (buf: Buffer | string) =>
  crypto.createHash("sha256").update(buf).digest("hex");

function makeMultiTypeManifest(
  pdfBytes: Buffer,
  htmlBytes: Buffer,
  txtBytes: Buffer,
  svgBytes: Buffer,
  pngBytes: Buffer,
): PublicationManifestV3 {
  return {
    schema: "publication",
    version: 3,
    publicationId: "pub_mt_1",
    site: {
      siteId: "site_mt_1",
      projectId: "proj_mt_1",
      name: "Multi-Type Docs",
      access: { mode: "public" },
    },
    theme: {
      name: "help-center",
      tokens: {
        primaryColor: "#1A5E48",
        backgroundColor: "#FFFFFF",
        textColor: "#1A2821",
        fontFamily: "system-sans",
      },
    },
    locales: {
      default: "en",
      targets: ["en"],
      missingTranslation: "hide",
    },
    navigation: [
      {
        targetLocale: "en",
        items: [
          {
            kind: "page",
            id: "nav_doc",
            label: "Overview",
            target: { kind: "document", documentId: "doc_1" },
          },
          {
            kind: "page",
            id: "nav_pdf",
            label: "Manual PDF",
            target: { kind: "file", documentId: "file_pdf" },
          },
          {
            kind: "page",
            id: "nav_board",
            label: "Arch Board",
            target: { kind: "board", documentId: "board_1" },
          },
        ],
      },
    ],
    documents: [
      {
        documentId: "doc_1",
        spaceId: "sp_1",
        revision: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "Overview",
        route: "/en/overview",
        body: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [
            {
              type: "paragraph",
              id: "p1",
              content: [{ type: "text", text: "Hello KDoc." }],
            },
          ],
        },
        bindings: {
          assets: [],
          snippets: [],
          documents: [],
          apis: [],
        },
      },
    ],
    files: [
      {
        documentId: "file_pdf",
        spaceId: "sp_1",
        version: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "Manual PDF",
        description: "Operator guide",
        route: "/en/manual-pdf",
        originalFilename: "manual.pdf",
        extension: ".pdf",
        mediaType: "application/pdf",
        byteSize: pdfBytes.length,
        previewKind: "pdf",
        resource: {
          path: "files/file_pdf/v1.pdf",
          sha256: sha(pdfBytes),
          mediaType: "application/pdf",
        },
      },
      {
        documentId: "file_html",
        spaceId: "sp_1",
        version: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "Legacy Page",
        description: "Unsafe HTML download",
        route: "/en/legacy-page",
        originalFilename: "legacy.html",
        extension: ".html",
        mediaType: "application/octet-stream",
        byteSize: htmlBytes.length,
        previewKind: "download",
        resource: {
          path: "files/file_html/v1.html",
          sha256: sha(htmlBytes),
          mediaType: "application/octet-stream",
        },
      },
      {
        documentId: "file_txt",
        spaceId: "sp_1",
        version: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "Notes",
        description: "Plain text notes",
        route: "/en/notes",
        originalFilename: "notes.txt",
        extension: ".txt",
        mediaType: "text/plain; charset=utf-8",
        byteSize: txtBytes.length,
        previewKind: "text",
        resource: {
          path: "files/file_txt/v1.txt",
          sha256: sha(txtBytes),
          mediaType: "text/plain",
        },
      },
    ],
    boards: [
      {
        documentId: "board_1",
        spaceId: "sp_1",
        version: 1,
        drawingId: "drw_1",
        drawingVersion: 1,
        locale: { target: "en", actual: "en", fallback: false },
        audience: "Public",
        title: "Arch Board",
        description: "Topology diagram",
        route: "/en/arch-board",
        extractedText: "Gateway Billing DB",
        svg: {
          path: "assets/drawings/drw_1-v1.svg",
          sha256: sha(svgBytes),
          mediaType: "image/svg+xml",
        },
        png: {
          path: "assets/drawings/drw_1-v1.png",
          sha256: sha(pngBytes),
          mediaType: "image/png",
        },
      },
    ],
    snippets: [],
    faqs: [],
    apis: [],
    assets: [],
    resolution: { hidden: [], archivedSpaces: [] },
    excerpts: [],
  };
}

test("manifest validation, routes, navTree, documentLink resolution, sitemap & AI endpoints", () => {
  const pdf = Buffer.from("%PDF-1.4\nhello world binary payload\n%%EOF\n");
  const html = Buffer.from("<!doctype html><script>alert(1)</script>");
  const txt = Buffer.from("alpha\nbeta\ngamma\n", "utf8");
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg"><text>Gateway</text></svg>`,
  );
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const manifest = makeMultiTypeManifest(pdf, html, txt, svg, png);

  assert.equal(publicationManifestProblem(manifest), null);
  assert.equal(pinnedResources(manifest).length, 5);

  const payloads = new Map<string, Buffer>([["files/file_txt/v1.txt", txt]]);
  const dist: RuntimeSiteDistribution = {
    robotsDisallowAll: false,
    robotsExtraRules: "",
    llmsTxtEnabled: true,
    llmsFullTxtEnabled: true,
    llmsFullMaxBytes: 2_097_152,
    markdownEndpointsEnabled: true,
    mcpEnabled: true,
  };
  const source: ReaderSource = {
    mode: "remote",
    manifest,
    effectiveTheme: null,
    publicationId: manifest.publicationId,
    buildId: "bld_mt_1",
    assetPrefix: "/_pub/bld_mt_1/",
    payloads,
    canonicalBaseUrl: "https://docs.example.com",
    distribution: dist,
  };

  // Routes include doc, 3 files, 1 board.
  const routes = readerRoutes(source);
  assert.equal(routes.length, 5);
  assert.equal(
    readerRouteProps(source, "en/manual-pdf")?.file?.documentId,
    "file_pdf",
  );
  assert.equal(
    readerRouteProps(source, "en/arch-board")?.board?.documentId,
    "board_1",
  );

  // documentLink resolution resolves file and board targets cleanly.
  assert.deepEqual(
    resolveDocumentRef(manifest, {
      blockId: "p1",
      occurrenceId: "o1",
      documentId: "file_pdf",
      targetLocale: "en",
    }),
    { route: "/en/manual-pdf", title: "Manual PDF" },
  );
  assert.deepEqual(
    resolveDocumentRef(manifest, {
      blockId: "p1",
      occurrenceId: "o2",
      documentId: "board_1",
      targetLocale: "en",
    }),
    { route: "/en/arch-board", title: "Arch Board" },
  );
  assert.equal(
    resolveDocumentRef(manifest, {
      blockId: "p1",
      occurrenceId: "o3",
      documentId: "missing",
      targetLocale: "en",
    }),
    null,
  );

  // Safe text preview works; PDF/download return null.
  assert.equal(
    loadFileTextPreview(source, manifest.files![2]),
    "alpha\nbeta\ngamma\n",
  );
  assert.equal(loadFileTextPreview(source, manifest.files![0]), null);

  // Restricted payload plan fetches <=2 MiB text file previews only (never PDF/HTML binaries).
  assert.deepEqual(privatePayloadPlan(manifest, "/en/notes").apiPins, [
    { path: "files/file_txt/v1.txt", sha256: sha(txt) },
  ]);
  assert.deepEqual(privatePayloadPlan(manifest, "/en/manual-pdf").apiPins, []);

  // sitemap.xml includes file & board landing pages.
  const sitemap = buildSitemapXml({
    manifest,
    canonicalBaseUrl: "https://docs.example.com",
    distribution: dist,
  });
  assert.ok(
    sitemap?.includes("<loc>https://docs.example.com/en/manual-pdf</loc>"),
  );
  assert.ok(
    sitemap?.includes("<loc>https://docs.example.com/en/arch-board</loc>"),
  );

  // /llms-full.txt and single-page *.md skip binary payloads cleanly.
  const llmsFull = buildLlmsFullTxt(source);
  assert.equal(llmsFull.body.includes("%PDF-1.4"), false);
  assert.equal(llmsFull.body.includes("Hello KDoc."), true);
  assert.equal(renderMarkdownPage(source, "/en/manual-pdf.md"), null);
  assert.equal(renderMarkdownPage(source, "/en/arch-board.md"), null);
  assert.equal(buildAiDistribution(source, "/en/manual-pdf.md").status, 404);
});

test("servePublicResource supports HTTP Range 206/416 and sandbox attachment headers", async () => {
  const pdf = Buffer.from("%PDF-1.4\n0123456789abcdef\n%%EOF\n");
  const html = Buffer.from("<!doctype html><script>alert(1)</script>");
  const txt = Buffer.from("hello utf8", "utf8");
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const manifest = makeMultiTypeManifest(pdf, html, txt, svg, png);

  const cacheRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "docfabric-mt-cache-"),
  );
  const buildDir = path.join(cacheRoot, "bld_mt_1");
  try {
    const contents = new Map<string, Buffer>([
      ["files/file_pdf/v1.pdf", pdf],
      ["files/file_html/v1.html", html],
      ["files/file_txt/v1.txt", txt],
      ["assets/drawings/drw_1-v1.svg", svg],
      ["assets/drawings/drw_1-v1.png", png],
    ]);
    for (const [rel, buf] of contents) {
      const full = path.join(buildDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, buf);
    }
    fs.writeFileSync(
      path.join(buildDir, "envelope.json"),
      JSON.stringify({
        siteId: "site_mt_1",
        publicationId: "pub_mt_1",
        buildId: "bld_mt_1",
        manifest,
        effectiveTheme: {
          brandPrimary: "#1A5E48",
          pageBackground: "#FFFFFF",
          bodyText: "#1A2821",
          bodyLink: "#1A5E48",
          sidebarBackground: "#EAEFEC",
          mutedText: "#516459",
          borderDivider: "#DBE2DD",
          containerBackground: "#F4F6F4",
        },
      }),
    );
    fs.writeFileSync(
      path.join(buildDir, ".verified"),
      JSON.stringify({
        siteId: "site_mt_1",
        publicationId: "pub_mt_1",
        buildId: "bld_mt_1",
        verifiedAt: new Date().toISOString(),
        resources: pinnedResources(manifest),
      }),
    );

    const materializer = new PublicationMaterializer({
      coreBaseUrl: "http://127.0.0.1:9/api/v1",
      cacheRoot,
    });
    const entrypoint = {
      entrypointId: "ept_1",
      siteId: "site_mt_1",
      organizationId: "org_1",
      mountPrefix: "",
      servingState: "serving",
      accessMode: "public" as const,
      activePublicationId: "pub_mt_1",
      activeBuildId: "bld_mt_1",
      canonicalBaseUrl: "https://docs.example.com",
      readerQaEnabled: false,
    };

    const rangeRes = await servePublicResource({
      materializer,
      entrypoint,
      requestedBuildId: "bld_mt_1",
      resourcePath: "files/file_pdf/v1.pdf",
      range: "bytes=0-7",
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
    assert.equal(
      rangeRes.headers.get("content-range"),
      `bytes 0-7/${pdf.length}`,
    );
    assert.equal(await rangeRes.text(), "%PDF-1.4");

    const badRangeRes = await servePublicResource({
      materializer,
      entrypoint,
      requestedBuildId: "bld_mt_1",
      resourcePath: "files/file_pdf/v1.pdf",
      range: "bytes=9999-",
    });
    assert.equal(badRangeRes.status, 416);
    assert.equal(
      badRangeRes.headers.get("content-range"),
      `bytes */${pdf.length}`,
    );

    const htmlRes = await servePublicResource({
      materializer,
      entrypoint,
      requestedBuildId: "bld_mt_1",
      resourcePath: "files/file_html/v1.html",
    });
    assert.equal(htmlRes.status, 200);
    assert.ok(
      htmlRes.headers.get("content-disposition")?.startsWith("attachment;"),
    );
    assert.equal(htmlRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(htmlRes.headers.get("content-security-policy"), "sandbox");

    const forcedDl = await servePublicResource({
      materializer,
      entrypoint,
      requestedBuildId: "bld_mt_1",
      resourcePath: "files/file_pdf/v1.pdf",
      download: true,
    });
    assert.equal(forcedDl.status, 200);
    assert.ok(
      forcedDl.headers.get("content-disposition")?.startsWith("attachment;"),
    );
    assert.equal(forcedDl.headers.get("content-security-policy"), "sandbox");
  } finally {
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  }
});

test("readerPdfViewer pure preview config and file resource helpers", () => {
  const cfg = buildReaderPdfViewerConfig({ theme: "dark", locale: "zh-CN" });
  assert.equal(cfg.initialMode, "preview");
  assert.equal(cfg.persistence, "none");
  assert.deepEqual(cfg.collaboration, { enabled: false });
  assert.equal(cfg.layoutMode?.layout, "full");
  assert.equal(cfg.layoutMode?.header?.visible, false);
  assert.deepEqual(cfg.ignoredShortcuts, READER_PDF_IGNORED_SHORTCUTS);
  const toolbar = cfg.layoutMode?.modes?.preview?.toolbar ?? [];
  const flatKeys = toolbar.flatMap((item) =>
    item.children ? item.children.map((c) => c.key) : [item.key],
  );
  assert.deepEqual(flatKeys, [
    "sidebar",
    "select",
    "pan",
    "zoomControls",
    "fitPage",
    "fitWidth",
    "fitActual",
    "rotate",
    "fullScreen",
    "info",
  ]);
  assert.equal(cfg.features?.annotations, false);
  assert.equal(cfg.features?.watermarks, false);
  assert.equal(cfg.features?.pageEditing, false);
  assert.equal(cfg.features?.dragAndDrop, false);
  assert.equal(cfg.features?.export, false);

  assert.deepEqual(resolveReaderPdfJsPaths("/"), {
    workerSrc: "/pdfjs/pdf.worker.min.mjs",
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    wasmUrl: "/pdfjs/wasm/",
  });
  assert.deepEqual(parseSingleByteRangeHeader("bytes=-4", 10), {
    kind: "range",
    range: { start: 6, end: 9 },
  });
  assert.deepEqual(parseSingleByteRangeHeader("bytes=0-1, 2-3", 10), {
    kind: "unsatisfiable",
  });
  assert.equal(formatFileByteSize(1536), "1.5 KB");
  const jsHeaders = buildResourceSecurityHeaders({
    mediaType: "application/javascript",
    filename: "app.js",
    extension: ".js",
    isFile: true,
    previewKind: "text",
  });
  assert.ok(jsHeaders["content-disposition"]?.startsWith("attachment;"));
  assert.equal(jsHeaders["content-security-policy"], "sandbox");
});

test("static search index and managed quick search surface file and board hits with distinct badges", () => {
  const pdf = Buffer.from("%PDF-1.4\n%%EOF\n");
  const html = Buffer.from("<!doctype html>");
  const txt = Buffer.from("alpha\nbeta\ngamma\n");
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const manifest = makeMultiTypeManifest(pdf, html, txt, svg, png);
  const source: ReaderSource = {
    mode: "fixture",
    manifest,
    effectiveTheme: null,
    publicationId: manifest.publicationId,
    buildId: "bld_mt_1",
    assetPrefix: "/_pub/bld_mt_1/",
    payloads: new Map(),
  };

  const rawIndex = buildQuickSearchIndex(source);
  const parsed = parseQuickSearchIndex(rawIndex);

  const pdfHits = searchQuickIndex(parsed, "manual.pdf", "en");
  assert.equal(pdfHits.length, 1);
  assert.equal(pdfHits[0].kind, "file");
  assert.equal(pdfHits[0].route, "/en/manual-pdf");

  const boardHits = searchQuickIndex(parsed, "gateway", "en");
  assert.equal(boardHits.length, 1);
  assert.equal(boardHits[0].kind, "board");
  assert.equal(boardHits[0].route, "/en/arch-board");

  const grouped = groupQuickItems([...pdfHits, ...boardHits], "zh-CN");
  assert.deepEqual(
    grouped.map((g) => ({ kind: g.kind, label: g.label })),
    [
      { kind: "file", label: "文件" },
      { kind: "board", label: "画板" },
    ],
  );

  const gatewayHits = itemsFromSearchResponse({
    items: [
      {
        kind: "document",
        documentKind: "file",
        fileExtension: ".pdf",
        originalFilename: "manual.pdf",
        title: "Manual PDF",
        bodySnippet: "Operations manual pdf",
        route: "/en/manual-pdf",
        locale: "en",
      },
      {
        kind: "document",
        documentKind: "board",
        title: "Arch Board",
        bodySnippet: "Ingress Gateway Worker",
        route: "/en/arch-board",
        locale: "en",
      },
      {
        kind: "document",
        title: "KDoc Page",
        bodySnippet: "Normal doc",
        route: "/en/doc-1",
        locale: "en",
      },
    ],
  });
  assert.deepEqual(
    gatewayHits.map((h) => [h.kind, h.route]),
    [
      ["file", "/en/manual-pdf"],
      ["board", "/en/arch-board"],
      ["document", "/en/doc-1"],
    ],
  );
});

test("attachmentContentDisposition preserves safe extension on fallback filename", () => {
  assert.match(
    attachmentContentDisposition("中文报告.pdf"),
    /^attachment; filename="download\.pdf"; filename\*=UTF-8''/,
  );
  assert.match(
    attachmentContentDisposition("中文"),
    /^attachment; filename="download"; filename\*=UTF-8''/,
  );
  assert.match(
    attachmentContentDisposition("中文.___"),
    /^attachment; filename="download"; filename\*=UTF-8''/,
  );
  assert.match(
    attachmentContentDisposition("report.pdf"),
    /^attachment; filename="report\.pdf"; filename\*=UTF-8''report\.pdf$/,
  );
});
