import { FixtureAssetService } from "../fixtures/services/assetServiceFixture.ts";
import { FixtureDrawingService } from "../fixtures/services/drawingServiceFixture.ts";
import { FixtureSnippetService } from "../fixtures/services/snippetServiceFixture.ts";
// P2-T124：管理端画板工作台、DrawingService、编辑器与站内预览全链路测试。
import test from "node:test";
import { loadDemoServices } from "../services/demoServices.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderKdocHtml } from "@docfabric/kdoc-renderer";

import {
  DrawingServiceError,
  HttpDrawingService,
  createDrawingService,
  createKdocDrawingService,
} from "../services/drawingService.ts";

import { createPreviewHost } from "../editor/previewHost.ts";
import {
  DESIGNER_CUSTOM_CHROME_CSS,
  buildDesignerConfig,
  computePngExportScale,
  parseSvgDimensions,
} from "../components/editor/drawingModalModel.ts";
import {
  svgTextToDataUrl,
  type PreviewBindings,
  type PreviewManifest,
} from "../components/sites/sitePreview.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(srcRoot, "../../..");

function readSrc(relPath: string): string {
  return documentEditorSource(path.join(srcRoot, relPath));
}

test("drawingModalModel: dynamic PNG scale clamping, SVG dimension parsing, and theme config", () => {
  assert.equal(computePngExportScale(800, 600), 2);
  assert.equal(computePngExportScale(1200, 900), 2);
  assert.equal(computePngExportScale(4800, 1200), 0.5);
  assert.equal(computePngExportScale(24000, 2000), 0.1);

  assert.deepEqual(
    parseSvgDimensions(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="100%" height="100%"></svg>',
    ),
    { widthPx: 1280, heightPx: 720 },
  );
  assert.deepEqual(
    parseSvgDimensions(
      '<svg xmlns="http://www.w3.org/2000/svg" width="960.6" height="540.2"></svg>',
    ),
    { widthPx: 961, heightPx: 540 },
  );
  assert.deepEqual(
    parseSvgDimensions(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50000 0"></svg>',
    ),
    { widthPx: 800, heightPx: 600 },
  );
  assert.deepEqual(
    parseSvgDimensions(
      '<svg xmlns="http://www.w3.org/2000/svg" width="99999" height="400"></svg>',
    ),
    { widthPx: 16384, heightPx: 400 },
  );

  const darkConfig = buildDesignerConfig("dark");
  // 100% 下内容完整可见时保持 100%（仅居中），超出可视区才缩放适配。
  assert.deepEqual(darkConfig.initialViewport, {
    fit: "content",
    maxScale: 1,
  });
  assert.equal(darkConfig.theme.mode, "dark");
  assert.equal(darkConfig.commandBar.density, "compact");
  assert.equal(darkConfig.features.saveCommand, false);
  assert.equal(darkConfig.features.modeSwitch, false);
  assert.equal(darkConfig.features.themeToggle, false);
  assert.equal(darkConfig.features.svgExport, false);
  assert.equal(darkConfig.features.pngExport, false);
  assert.equal(darkConfig.features.schemaExport, false);
  assert.equal(darkConfig.features.undoRedo, true);
  assert.match(DESIGNER_CUSTOM_CHROME_CSS, /History commands/);
  assert.match(DESIGNER_CUSTOM_CHROME_CSS, /\.command-title/);
  assert.match(DESIGNER_CUSTOM_CHROME_CSS, /save-template/);
  assert.match(DESIGNER_CUSTOM_CHROME_CSS, /command-download/);
});

test("FixtureDrawingService & createKdocDrawingService preserve immutable revisions", async () => {
  await loadDemoServices();
  const service = createDrawingService(true);
  assert.ok(service instanceof FixtureDrawingService);

  const created = await service.createDrawing("proj-1", {
    title: "系统架构图",
    schemaJson: JSON.stringify({ version: 1, title: "系统架构图", nodes: [] }),
    svgContent:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><text>架构</text></svg>',
    widthPx: 640,
    heightPx: 360,
  });
  assert.equal(created.version, 1);
  assert.equal(created.title, "系统架构图");

  const rev2 = await service.createRevision("proj-1", created.drawingId, {
    title: "系统架构图 v2",
    schemaJson: JSON.stringify({
      version: 2,
      title: "系统架构图 v2",
      nodes: [],
    }),
    svgContent:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><text>新版</text></svg>',
    widthPx: 800,
    heightPx: 450,
  });
  assert.equal(rev2.version, 2);

  const kdocDrawings = createKdocDrawingService(service, "proj-1");
  const preview1 = await kdocDrawings.getDrawingPreview?.(created.drawingId, 1);
  const preview2 = await kdocDrawings.getDrawingPreview?.(created.drawingId, 2);
  assert.ok(preview1 && preview2);
  assert.match(preview1.src, /^data:image\/svg\+xml|^blob:/);
  assert.notEqual(preview1.src, preview2.src);

  const svg1 = await service.getRevisionSvgText("proj-1", created.drawingId, 1);
  assert.match(svg1, /架构/);
  await assert.rejects(
    () => service.getRevision("proj-other", created.drawingId, 1),
    (err: unknown) => err instanceof DrawingServiceError && err.status === 404,
  );
});

test("HttpDrawingService targets OpenAPI 0.95.0 drawing endpoints and maps problem codes", async () => {
  const prevFetch = globalThis.fetch;
  const calls: { url: string; method: string; headers: Headers }[] = [];

  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const headers = new Headers(init.headers);
    calls.push({ url, method: init.method ?? "GET", headers });

    if (url.endsWith("/revisions/99")) {
      return new Response(
        JSON.stringify({ code: "NOT_FOUND", message: "missing" }),
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      );
    }
    if (url.endsWith("/revisions") && init.method === "POST") {
      return new Response(JSON.stringify({ code: "DRAWING_SVG_UNSAFE" }), {
        status: 422,
        headers: { "content-type": "application/problem+json" },
      });
    }
    if (url.endsWith("/svg")) {
      return new Response(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>',
        { status: 200, headers: { "content-type": "image/svg+xml" } },
      );
    }
    return new Response(
      JSON.stringify({
        drawingId: "drw_01J",
        projectId: "proj_01J",
        version: 1,
        title: "图1",
        widthPx: 640,
        heightPx: 480,
        svgSha256: "abc",
        createdAt: "2026-12-04T00:00:00Z",
      }),
      { status: 201, headers: { "content-type": "application/json" } },
    );
  };

  try {
    const http = new HttpDrawingService("/api/v1");
    await http.createDrawing("proj_01J", {
      title: "图1",
      schemaJson: "{}",
      svgContent: "<svg/>",
      widthPx: 640,
      heightPx: 480,
    });
    assert.equal(calls[0]!.url, "/api/v1/projects/proj_01J/drawings");
    assert.equal(calls[0]!.method, "POST");
    assert.ok(calls[0]!.headers.get("Idempotency-Key"));

    await assert.rejects(
      () =>
        http.createRevision("proj_01J", "drw_01J", {
          schemaJson: "{}",
          svgContent: "<svg><script/></svg>",
          widthPx: 640,
          heightPx: 480,
        }),
      (err: unknown) =>
        err instanceof DrawingServiceError &&
        err.code === "DRAWING_SVG_UNSAFE" &&
        /安全扫描/.test(err.message),
    );

    const svg = await http.getRevisionSvgText("proj_01J", "drw_01J", 1);
    assert.match(svg, /^<svg/);

    await assert.rejects(
      () => http.getRevision("proj_01J", "drw_01J", 99),
      (err: unknown) =>
        err instanceof DrawingServiceError && err.status === 404,
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("previewHost & SitePreview/PreviewReader pipeline resolve drawings and handle missing fallback", () => {
  const host = createPreviewHost({
    locale: "zh-CN",
    projectId: "proj-1",
    assetService: new FixtureAssetService(),
    snippetService: new FixtureSnippetService(),
  });
  assert.ok(
    host.drawings,
    "createPreviewHost should attach drawings service when projectId is set",
  );

  const dataUrl = svgTextToDataUrl(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><text>中文画板</text></svg>',
  );
  assert.match(dataUrl, /^data:image\/svg\+xml;base64,/);

  const manifest: PreviewManifest = {
    site: { name: "Demo" },
    schema: "publication",
    version: 3,
    locales: { targets: ["zh-CN"], default: "zh-CN" },
    documents: [],
    snippets: [],
    assets: [],
    drawings: [
      {
        drawingId: "drw_1",
        version: 2,
        resource: {
          path: "assets/drawings/drw_1-v2.svg",
          mediaType: "image/svg+xml",
          sha256: "deadbeef",
        },
      },
    ],
    navigation: [],
  };
  const bindings: PreviewBindings = {
    assets: [],
    drawings: [
      { blockId: "blk-ok", drawingId: "drw_1", version: 2, title: "流程总览" },
      { blockId: "blk-miss", drawingId: "drw_missing", version: 1 },
    ],
    snippets: [],
    documents: [],
  };
  const resources: Record<string, string> = {
    "drawing:drw_1:2": dataUrl,
  };

  const rendered = renderKdocHtml(
    [
      {
        id: "blk-ok",
        type: "drawingBlock",
        attrs: { drawingId: "drw_1", version: 2, align: "center" },
      },
      {
        id: "blk-miss",
        type: "drawingBlock",
        attrs: { drawingId: "drw_missing", version: 1 },
      },
    ],
    {
      context: {
        resolveDrawing(blockId: string) {
          const pin = bindings.drawings?.find((b) => b.blockId === blockId);
          if (!pin) return null;
          const entry = manifest.drawings?.find(
            (d) => d.drawingId === pin.drawingId && d.version === pin.version,
          );
          const src = resources[`drawing:${pin.drawingId}:${pin.version}`];
          if (!entry || !src) return null;
          return { src, ...(pin.title ? { title: pin.title } : {}) };
        },
      },
    },
  );
  assert.match(rendered, /<figure[^>]*class="kdoc-drawing"/);
  assert.match(rendered, /data:image\/svg\+xml;base64,/);
  assert.match(rendered, /画板内容不可用/);
});

test("DrawingBoardModal lazy-loads designer, saves on close, restores focus, and wires all three editors", () => {
  const modalSrc = readSrc("components/editor/DrawingBoardModal.tsx");
  assert.doesNotMatch(
    modalSrc,
    /import\s+(?!type\b)[^;\n]*from\s+["']@drawing-board\/designer["']/,
    "DrawingBoardModal must only type-import or dynamically import @drawing-board/designer",
  );
  assert.match(modalSrc, /import\("@drawing-board\/designer"\)/);
  assert.match(modalSrc, /<OverlayFocusRestorer/);
  assert.match(modalSrc, /<ConfirmAction/);
  assert.match(modalSrc, /onEscapeKeyDown/);
  assert.match(modalSrc, /h-dvh max-h-dvh w-screen max-w-screen/);
  assert.doesNotMatch(modalSrc, /输入画板标题/);
  assert.match(
    modalSrc,
    /data-testid = "drawing-close-btn"|dataset\.testid = "drawing-close-btn"/,
  );
  // 关闭即提交：单一「关闭」动作，有未保存改动时先保存再关闭。
  assert.doesNotMatch(modalSrc, /drawing-save-apply/);
  assert.match(
    modalSrc,
    /const requestClose = useCallback\(\(\) => \{[\s\S]*?canvasDirty[\s\S]*?void handleSave\(\)/,
  );
  // 无实际改动时不追加空修订、不插入空画板块。
  assert.match(modalSrc, /initialSchemaJsonRef\.current/);

  // P2-T126: after the workbench closes, the hover-only toolbar button is not
  // focusable, so the host must fall back to the focusable drawing card.
  const hostSrc = readSrc("components/editor/useDrawingEditorHost.tsx");
  assert.match(hostSrc, /\.closest\(/);
  assert.match(hostSrc, /figure\[data-node="drawingBlock"\]/);
  const drawingNodeViewSrc = fs.readFileSync(
    path.join(repoRoot, "packages/kdoc-editor/src/core/drawingNodeView.ts"),
    "utf8",
  );
  assert.match(drawingNodeViewSrc, /this\.dom\.tabIndex = -1/);

  for (const rel of [
    "components/editor/DocumentEditor.tsx",
    "components/snippets/SnippetEditorView.tsx",
    "components/faqs/FaqEditorView.tsx",
  ]) {
    const src = readSrc(rel);
    assert.match(
      src,
      /useDrawingEditorHost/,
      `${rel} must call useDrawingEditorHost`,
    );
    assert.match(
      src,
      /drawingHost\.drawingModal/,
      `${rel} must mount drawingHost.drawingModal`,
    );
    assert.match(
      src,
      /drawings:\s*drawingHost\.kdocDrawingService/,
      `${rel} must wire previewHost drawings`,
    );
  }

  const faqSrc = readSrc("components/faqs/FaqEditorView.tsx");
  assert.match(faqSrc, /\["drawingBlock",\s*"画板"\]/);

  const kdocEditorPkg = fs.readFileSync(
    path.join(repoRoot, "packages/kdoc-editor/package.json"),
    "utf8",
  );
  assert.doesNotMatch(kdocEditorPkg, /@drawing-board\/designer/);
});
