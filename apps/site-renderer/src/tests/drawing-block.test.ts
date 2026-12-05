// P2-T124：site-renderer Manifest V3 drawings[] 解析、公开/受限/SSG 路径映射、Lightbox 放大与零设计器依赖测试。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Window } from "happy-dom";
import { renderKdocHtml } from "@docfabric/kdoc-renderer";
import {
  publicationManifestProblem,
  readerAssetUrl,
  resolveDrawing,
  type ReaderSource,
} from "../lib/loader.ts";
import { pinnedResources } from "../lib/multiSiteCache.ts";
import { mountLightbox } from "../lib/readerInteractions.ts";
import { treePublication } from "./p3-t041-harness.ts";
import type { PublicationManifestV1, PublicationManifestV3 } from "../types.ts";

function makeBaseV3Manifest(
  drawings?: PublicationManifestV3["drawings"],
): PublicationManifestV3 {
  const base = treePublication({ siteId: "site_1" }).manifest;
  return {
    ...base,
    ...(drawings !== undefined ? { drawings } : {}),
  };
}

test("publicationManifestProblem validates V3 drawings[] and keeps V1/V2/omitted compatible", () => {
  const withDrawings = makeBaseV3Manifest([
    {
      drawingId: "drw_arch",
      version: 2,
      resource: {
        path: "assets/drawings/drw_arch-v2.svg",
        sha256: "a".repeat(64),
        mediaType: "image/svg+xml",
      },
    },
  ]);
  assert.equal(publicationManifestProblem(withDrawings), null);

  const withoutDrawings = makeBaseV3Manifest();
  assert.equal(publicationManifestProblem(withoutDrawings), null);

  const badMediaType = makeBaseV3Manifest([
    {
      drawingId: "drw_bad",
      version: 1,
      resource: {
        path: "assets/drawings/drw_bad-v1.html",
        sha256: "b".repeat(64),
        mediaType: "text/html",
      },
    },
  ]);
  assert.equal(
    publicationManifestProblem(badMediaType),
    "malformed drawing entry",
  );

  const v1 = {
    ...makeBaseV3Manifest(),
    version: 1,
    productVersion: null,
  } as unknown as PublicationManifestV1;
  assert.equal(publicationManifestProblem(v1), null);
});

test("resolveDrawing & readerAssetUrl map public, restricted, and SSG paths and degrade missing bindings cleanly", () => {
  const manifest = makeBaseV3Manifest([
    {
      drawingId: "drw_flow",
      version: 3,
      resource: {
        path: "assets/drawings/drw_flow-v3.svg",
        sha256: "c".repeat(64),
        mediaType: "image/svg+xml",
      },
    },
  ]);

  const resolved = resolveDrawing(manifest, {
    blockId: "blk-1",
    drawingId: "drw_flow",
    version: 3,
    title: "数据同步流程",
  });
  assert.ok(resolved);
  assert.equal(resolved.src, "/assets/drawings/drw_flow-v3.svg");

  const publicSource: ReaderSource = {
    mode: "remote",
    manifest,
    effectiveTheme: null,
    publicationId: "pub_1",
    buildId: "bld_9",
    assetPrefix: "/s/help/_pub/bld_9/",
    mountPrefix: "/s/help",
  };
  const restrictedSource: ReaderSource = {
    ...publicSource,
    mode: "private",
    assetPrefix: "/publication/",
    mountPrefix: "",
  };
  const ssgSource: ReaderSource = {
    ...publicSource,
    mode: "fixture",
    assetPrefix: "/",
    mountPrefix: "",
  };

  assert.equal(
    readerAssetUrl(publicSource, resolved.drawing.resource.path),
    "/s/help/_pub/bld_9/assets/drawings/drw_flow-v3.svg",
  );
  assert.equal(
    readerAssetUrl(restrictedSource, resolved.drawing.resource.path),
    "/publication/assets/drawings/drw_flow-v3.svg",
  );
  assert.equal(
    readerAssetUrl(ssgSource, resolved.drawing.resource.path),
    "/assets/drawings/drw_flow-v3.svg",
  );

  // Missing drawing degrades to null -> kdoc-renderer fallback copy
  assert.equal(
    resolveDrawing(manifest, {
      blockId: "blk-missing",
      drawingId: "drw_none",
      version: 1,
    }),
    null,
  );

  const html = renderKdocHtml(
    [
      {
        id: "blk-1",
        type: "drawingBlock",
        attrs: { drawingId: "drw_flow", version: 3, align: "center" },
      },
      {
        id: "blk-missing",
        type: "drawingBlock",
        attrs: { drawingId: "drw_none", version: 1 },
      },
    ],
    {
      context: {
        resolveDrawing(blockId) {
          if (blockId !== "blk-1") return null;
          return {
            src: readerAssetUrl(publicSource, resolved.drawing.resource.path),
            title: "数据同步流程",
          };
        },
      },
    },
  );
  assert.match(
    html,
    /\/s\/help\/_pub\/bld_9\/assets\/drawings\/drw_flow-v3\.svg/,
  );
  assert.match(html, /画板内容不可用/);

  // pinnedResources includes drawings[]
  const resources = pinnedResources(manifest);
  assert.ok(
    resources.some(
      (r) =>
        r.path === "assets/drawings/drw_flow-v3.svg" &&
        r.sha256 === "c".repeat(64),
    ),
  );
});

test("mountLightbox zooms figure.kdoc-drawing inside .kdoc-drawing-surface and restores focus on close", () => {
  const drawingHtml = renderKdocHtml(
    [
      {
        id: "blk-draw",
        type: "drawingBlock",
        attrs: { drawingId: "drw_flow", version: 1, align: "center" },
      },
    ],
    {
      context: {
        resolveDrawing() {
          return {
            src: "/_pub/bld_1/assets/drawings/drw_flow-v1.svg",
            title: "核心流程图",
          };
        },
      },
    },
  );

  const window = new Window({
    url: "https://docs.example.test/zh-CN/overview",
  });
  window.document.documentElement.setAttribute("data-reader-view", "document");
  window.document.body.innerHTML = `
    <main id="reader-main">
      <div class="kdoc-body">${drawingHtml}</div>
    </main>
    <dialog id="reader-lightbox" class="reader-lightbox" aria-labelledby="reader-lightbox-title">
      <div class="reader-lightbox-panel">
        <div class="reader-lightbox-bar">
          <span id="reader-lightbox-title" class="reader-lightbox-title">图片预览</span>
          <button type="button" data-lightbox-close>关闭</button>
        </div>
        <div class="reader-lightbox-stage" data-lightbox-stage></div>
        <p class="reader-lightbox-caption" data-lightbox-caption hidden></p>
      </div>
    </dialog>
  `;
  const doc = window.document as unknown as Document;
  mountLightbox(doc, "zh-CN");

  const trigger = doc.querySelector<HTMLElement>(
    "#blk-draw .kdoc-drawing-surface [data-lightbox-open]",
  );
  assert.ok(
    trigger,
    "lightbox trigger should mount inside .kdoc-drawing-surface",
  );
  assert.equal(
    trigger.getAttribute("aria-label"),
    "放大图片：核心流程图，点击放大",
  );
  assert.equal(
    doc.querySelector("#blk-draw .kdoc-drawing-caption")?.textContent,
    "核心流程图",
  );

  trigger.dispatchEvent(
    new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    }) as unknown as Event,
  );
  const dialog = doc.getElementById("reader-lightbox") as HTMLDialogElement;
  assert.equal(dialog.open, true);

  const enlarged = dialog.querySelector<HTMLImageElement>(
    "[data-lightbox-stage] img",
  );
  assert.ok(enlarged);
  assert.match(enlarged.className, /reader-lightbox-image--drawing/);
  assert.match(
    enlarged.src,
    /\/_pub\/bld_1\/assets\/drawings\/drw_flow-v1\.svg$/,
  );

  dialog.dispatchEvent(
    new window.Event("cancel", { cancelable: true }) as unknown as Event,
  );
  dialog.close();
  assert.equal(dialog.open, false);
  assert.ok(doc.activeElement === trigger);
});

test("site-renderer contains zero @drawing-board/designer dependency", () => {
  const pkgPath = path.resolve(import.meta.dirname, "../../package.json");
  const pkg = fs.readFileSync(pkgPath, "utf8");
  assert.doesNotMatch(pkg, /@drawing-board\/designer/);
});
