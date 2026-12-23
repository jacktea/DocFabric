import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PDF_VIEWER_IGNORED_SHORTCUTS,
  buildPurePreviewPdfConfig,
  resolvePdfJsAssetPaths,
} from "../components/spaces/pdfPreviewConfig.ts";
import {
  MAX_TEXT_PREVIEW_BYTES,
  buildFileContentUrl,
  validateTextPreviewPayload,
} from "../components/spaces/fileDocumentModel.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function flattenToolbarKeys(
  items: ReadonlyArray<{
    key?: string;
    children?: ReadonlyArray<{ key?: string }>;
  }>,
): string[] {
  const keys: string[] = [];
  for (const item of items) {
    if (item.key) keys.push(item.key);
    if (item.children) {
      keys.push(...flattenToolbarKeys(item.children));
    }
  }
  return keys;
}

test("resolvePdfJsAssetPaths supports both root / and embedded /admin/ bases without double slashes or data URIs", () => {
  const rootAssets = resolvePdfJsAssetPaths("/");
  assert.deepEqual(rootAssets, {
    workerSrc: "/pdfjs/pdf.worker.min.mjs",
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    wasmUrl: "/pdfjs/wasm/",
  });

  const adminAssets = resolvePdfJsAssetPaths("/admin/");
  assert.deepEqual(adminAssets, {
    workerSrc: "/admin/pdfjs/pdf.worker.min.mjs",
    cMapUrl: "/admin/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/admin/pdfjs/standard_fonts/",
    wasmUrl: "/admin/pdfjs/wasm/",
  });

  const normalized = resolvePdfJsAssetPaths("admin");
  assert.equal(normalized.workerSrc, "/admin/pdfjs/pdf.worker.min.mjs");
  assert.equal(normalized.wasmUrl, "/admin/pdfjs/wasm/");
  for (const value of Object.values(normalized)) {
    if (typeof value === "string") {
      assert.ok(!value.startsWith("data:"), `unexpected data URI: ${value}`);
      assert.ok(!value.includes("//"), `unexpected double slash: ${value}`);
    }
  }
});

test("buildPurePreviewPdfConfig enforces read-only preview mode, disables persistence/collab, and forwards host shortcuts", () => {
  const seen: string[] = [];
  const config = buildPurePreviewPdfConfig({
    theme: "dark",
    locale: "zh-CN",
    onHostShortcut: (shortcut) => {
      seen.push(shortcut);
    },
  });

  assert.equal(config.initialMode, "preview");
  assert.equal(config.persistence, "none");
  assert.equal(config.collaboration?.enabled, false);
  assert.equal(config.theme, "dark");
  assert.equal(config.locale, "zh-CN");
  assert.deepEqual(
    [...(config.ignoredShortcuts ?? [])],
    [...PDF_VIEWER_IGNORED_SHORTCUTS],
  );
  for (const expectedShortcut of [
    "Mod-k",
    "Mod-Shift-k",
    "Mod-Shift-f",
    "Mod-\\",
    "Mod-s",
  ]) {
    assert.ok(
      config.ignoredShortcuts?.includes(expectedShortcut),
      `missing ignoredShortcut ${expectedShortcut}`,
    );
  }

  config.onHostShortcut?.("Mod-k", {} as KeyboardEvent);
  assert.deepEqual(seen, ["Mod-k"]);

  assert.equal(config.features?.annotations, false);
  assert.equal(config.features?.comments, false);
  assert.equal(config.features?.watermarks, false);
  assert.equal(config.features?.pageEditing, false);
  assert.equal(config.features?.dragAndDrop, false);

  assert.equal(config.layoutMode?.layout, "full");
  assert.equal(config.layoutMode?.header?.visible, false);
  assert.deepEqual(config.layoutMode?.header?.modes, ["preview"]);
  assert.deepEqual(config.layoutMode?.modes?.preview?.features, {
    annotation: false,
    pageEditing: false,
  });

  const keys = flattenToolbarKeys(
    config.layoutMode?.modes?.preview?.toolbar ?? [],
  );
  for (const forbidden of [
    "openLocal",
    "openRemote",
    "annotations",
    "watermark",
    "save",
    "toggleEdit",
    "undo",
    "redo",
    "annotationTools",
  ]) {
    assert.ok(!keys.includes(forbidden), `forbidden button ${forbidden} found`);
  }
  for (const required of [
    "sidebar",
    "select",
    "pan",
    "zoomControls",
    "rotate",
    "fullScreen",
    "download",
  ]) {
    assert.ok(keys.includes(required), `missing preview button ${required}`);
  }
});

test("buildFileContentUrl encodes inline/attachment disposition and validateTextPreviewPayload enforces 2 MiB UTF-8 safety", () => {
  assert.equal(
    buildFileContentUrl("df_123", { version: 2, disposition: "inline" }),
    "/api/v1/documents/df_123/file/content?version=2&disposition=inline",
  );
  assert.equal(
    buildFileContentUrl("df_123", {
      version: 2,
      download: true,
      disposition: "attachment",
    }),
    "/api/v1/documents/df_123/file/content?version=2&download=true&disposition=attachment",
  );

  assert.equal(MAX_TEXT_PREVIEW_BYTES, 2 * 1024 * 1024);
  const ok = validateTextPreviewPayload(
    new TextEncoder().encode("你好，DocFabric\nline 2\tOK"),
  );
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.match(ok.text, /你好，DocFabric/);
  }

  const tooBig = new Uint8Array(MAX_TEXT_PREVIEW_BYTES + 1);
  tooBig.fill(65);
  assert.equal(validateTextPreviewPayload(tooBig).ok, false);

  const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0x41]);
  assert.equal(validateTextPreviewPayload(invalidUtf8).ok, false);

  const withNul = new Uint8Array([0x61, 0x00, 0x62]);
  assert.equal(validateTextPreviewPayload(withNul).ok, false);
});

test("preview components enforce lazy loading, drag/drop blocking, SVG <img> isolation, and zero internal jargon", () => {
  const hostSource = fs.readFileSync(
    path.join(srcRoot, "components/spaces/PdfPreviewHost.tsx"),
    "utf8",
  );
  assert.match(hostSource, /import\("@jacktea\/pdf-viewer-component"\)/);
  assert.match(hostSource, /setPdfJsResources\(/);
  assert.match(hostSource, /addEventListener\("dragover"[\s\S]*?true\)/);
  assert.match(hostSource, /addEventListener\("drop"[\s\S]*?true\)/);

  const viewSource = fs.readFileSync(
    path.join(srcRoot, "components/spaces/FileDocumentView.tsx"),
    "utf8",
  );
  assert.doesNotMatch(
    viewSource,
    /from\s+["']@jacktea\/pdf-viewer-(component|core)["']/,
  );
  assert.match(viewSource, /React\.lazy\(|lazy\(/);

  const imageSource = fs.readFileSync(
    path.join(srcRoot, "components/spaces/FileImagePreview.tsx"),
    "utf8",
  );
  assert.match(imageSource, /<img\b/);
  for (const forbidden of [
    /dangerouslySetInnerHTML/,
    /<object\b/,
    /<embed\b/,
    /<iframe\b/,
  ]) {
    assert.doesNotMatch(imageSource, forbidden);
  }

  const textSource = fs.readFileSync(
    path.join(srcRoot, "components/spaces/FileTextPreview.tsx"),
    "utf8",
  );
  assert.doesNotMatch(textSource, /dangerouslySetInnerHTML/);

  for (const rel of [
    "components/spaces/PdfPreviewHost.tsx",
    "components/spaces/FileImagePreview.tsx",
    "components/spaces/FileTextPreview.tsx",
    "components/spaces/FileDocumentView.tsx",
  ]) {
    const content = fs.readFileSync(path.join(srcRoot, rel), "utf8");
    for (const forbidden of [
      /\bAST\b/,
      /\bS3\b/,
      /\bSchema\b/,
      /\bWorkingCopy\b/,
      /\bPresigned\b/,
    ]) {
      assert.doesNotMatch(
        content,
        forbidden,
        `${rel} leaked internal term ${forbidden}`,
      );
    }
  }
});

test("admin-web vite.config.ts pre-bundles pdf-viewer socket.io-client to avoid CJS debug default export error", () => {
  const viteConfig = fs.readFileSync(
    path.join(srcRoot, "../vite.config.ts"),
    "utf8",
  );
  assert.match(
    viteConfig,
    /"@jacktea\/pdf-viewer-core\s*>\s*socket\.io-client"/,
  );
});
