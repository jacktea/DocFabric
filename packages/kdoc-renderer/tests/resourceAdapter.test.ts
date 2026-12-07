import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createExternalUrlResourceAdapter,
  createHostUploadResourceAdapter,
  createInlineBase64ResourceAdapter,
  createResourceAdapterFromPreviewHost,
  DEFAULT_INLINE_BASE64_MAX_BYTES,
  MAX_HOST_UPLOAD_BYTES,
} from "../src/index.ts";

const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("createHostUploadResourceAdapter validates size/MIME, deduplicates concurrent fetches, handles AbortSignal and ref-counted release", async () => {
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let fetchCount = 0;
  let capturedSignal: AbortSignal | undefined;
  let resolvePendingFetch!: () => void;
  const fetchGate = new Promise<void>((resolve) => {
    resolvePendingFetch = resolve;
  });

  const adapter = createHostUploadResourceAdapter({
    createObjectUrl: (blob) => {
      const url = `blob:test/${createdUrls.length}:${blob.size}`;
      createdUrls.push(url);
      return url;
    },
    revokeObjectUrl: (url) => {
      revokedUrls.push(url);
    },
    async upload(file) {
      return {
        assetId: `ast_${file.name.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
        assetVersion: 1,
        mediaType: file.type,
      };
    },
    async resolveImageAsset(ref, signal) {
      fetchCount += 1;
      capturedSignal = signal;
      await fetchGate;
      if (signal?.aborted) {
        throw new Error("aborted");
      }
      if (ref.assetId === "ast_denied") {
        throw Object.assign(new Error("forbidden"), { status: 403 });
      }
      if (ref.assetId === "ast_missing") {
        throw Object.assign(new Error("not found"), { status: 404 });
      }
      if (ref.assetId === "ast_pdf") {
        return { content: PNG_1X1_BASE64, mediaType: "application/pdf" };
      }
      return {
        content: PNG_1X1_BASE64,
        mediaType: "image/png",
        altText: "Host Default Alt",
      };
    },
  });

  assert.equal(adapter.imageSourceMode, "asset-only");

  // Upload positive + negative
  const okFile = new File([new Uint8Array([1, 2, 3])], "photo.png", {
    type: "image/png",
  });
  const uploaded = await adapter.uploadImage!(okFile);
  assert.equal(uploaded.assetId, "ast_photo_png");

  const emptyFile = new File([], "empty.png", { type: "image/png" });
  await assert.rejects(() => adapter.uploadImage!(emptyFile), /empty/i);

  const hugeFile = new File(
    [new Uint8Array(MAX_HOST_UPLOAD_BYTES + 1)],
    "huge.png",
    { type: "image/png" },
  );
  await assert.rejects(() => adapter.uploadImage!(hugeFile), /maximum upload/i);

  const nonImageFile = new File([new Uint8Array([1, 2])], "doc.pdf", {
    type: "application/pdf",
  });
  await assert.rejects(() => adapter.uploadImage!(nonImageFile), /image type/i);

  // Concurrent deduplication + partial AbortSignal: caller 1 aborts, caller 2 succeeds
  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const p1 = adapter.resolveImage({ assetId: "ast_1" }, ac1.signal);
  const p2 = adapter.resolveImage({ assetId: "ast_1" }, ac2.signal);
  const p3 = adapter.resolveImage({ assetId: "ast_1" });
  ac1.abort(new Error("caller-1-cancelled"));
  assert.equal(capturedSignal?.aborted, false);
  resolvePendingFetch();

  await assert.rejects(() => p1, /caller-1-cancelled/);
  const r2 = await p2;
  const r3 = await p3;
  assert.equal(fetchCount, 1);
  assert.equal(r2.status, "ready");
  assert.equal(r3.status, "ready");
  assert.equal(r2.src, r3.src);
  assert.equal(r2.altText, "Host Default Alt");

  // Ref-counted release: double-release on r2 must not prematurely release r3
  r2.release?.();
  r2.release?.();
  assert.equal(revokedUrls.length, 0);
  r3.release?.();
  assert.equal(revokedUrls.length, 1);

  // Error statuses & asset-only rejection of pure src
  assert.equal(
    (await adapter.resolveImage({ assetId: "ast_denied" })).status,
    "denied",
  );
  assert.equal(
    (await adapter.resolveImage({ assetId: "ast_missing" })).status,
    "unavailable",
  );
  assert.equal(
    (await adapter.resolveImage({ assetId: "ast_pdf" })).status,
    "failed",
  );
  assert.equal(
    (await adapter.resolveImage({ src: "https://example.com/a.png" })).status,
    "unavailable",
  );
});

test("createHostUploadResourceAdapter aborts underlying fetch when all concurrent callers abort", async () => {
  let sharedSignal: AbortSignal | undefined;
  let resolveGate!: () => void;
  const gate = new Promise<void>((r) => {
    resolveGate = r;
  });

  const adapter = createHostUploadResourceAdapter({
    async upload() {
      return { assetId: "a1" };
    },
    async resolveImageAsset(_ref, signal) {
      sharedSignal = signal;
      await gate;
      return { src: "https://example.com/x.png" };
    },
  });

  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = adapter.resolveImage({ assetId: "ast_shared" }, c1.signal);
  const p2 = adapter.resolveImage({ assetId: "ast_shared" }, c2.signal);
  c1.abort();
  assert.equal(sharedSignal?.aborted, false);
  c2.abort();
  assert.equal(sharedSignal?.aborted, true);
  resolveGate();

  await assert.rejects(() => p1);
  await assert.rejects(() => p2);
});

test("createExternalUrlResourceAdapter enforces HTTPS allowlist and blocks dangerous protocols & SVG by default", async () => {
  const adapter = createExternalUrlResourceAdapter();
  assert.equal(adapter.imageSourceMode, "external-allowed");

  const ok = await adapter.resolveImage({
    src: "HTTPS://cdn.example.com/img/logo.png?v=1",
    altText: "Logo",
  });
  assert.equal(ok.status, "ready");
  assert.equal(ok.src, "https://cdn.example.com/img/logo.png?v=1");
  assert.equal(ok.altText, "Logo");

  const imported = await adapter.importExternalImage!({
    url: "https://cdn.example.com/a.webp",
    altText: "WebP",
  });
  assert.deepEqual(imported, {
    src: "https://cdn.example.com/a.webp",
    altText: "WebP",
  });

  for (const dangerous of [
    "javascript:alert(1)",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "data:text/html,<script>alert(1)</script>",
    "https://cdn.example.com/vector.svg",
    "http://insecure.example.com/a.png",
    "/relative/path.png",
  ]) {
    assert.equal(
      (await adapter.resolveImage({ src: dangerous })).status,
      "denied",
      `expected denied for ${dangerous}`,
    );
    assert.equal(
      await adapter.importExternalImage!({ url: dangerous }),
      null,
      `expected null import for ${dangerous}`,
    );
  }

  await assert.rejects(
    () =>
      adapter.uploadImage!(
        new File([new Uint8Array([1, 2])], "a.png", { type: "image/png" }),
      ),
    /local file upload is not supported/i,
  );

  // Opt-in relative + http + svg
  const relaxed = createExternalUrlResourceAdapter({
    allowHttp: true,
    allowRelative: true,
    allowSvg: true,
  });
  assert.equal(
    (await relaxed.resolveImage({ src: "/assets/diagram.svg" })).status,
    "ready",
  );
  assert.equal(
    (await relaxed.resolveImage({ src: "http://localhost:8080/a.png" })).status,
    "ready",
  );
});

test("createInlineBase64ResourceAdapter allows raster images up to 2 MiB and rejects SVG & oversized files", async () => {
  const adapter = createInlineBase64ResourceAdapter();
  assert.equal(adapter.imageSourceMode, "external-allowed");

  const pngBytes = Buffer.from(PNG_1X1_BASE64, "base64");
  const pngFile = new File([pngBytes], "dot.png", { type: "image/png" });
  const uploaded = await adapter.uploadImage!(pngFile);
  assert.equal(uploaded.mediaType, "image/png");
  assert.equal(uploaded.src, `data:image/png;base64,${PNG_1X1_BASE64}`);

  const resolved = await adapter.resolveImage({
    src: uploaded.src,
    altText: "Dot",
  });
  assert.equal(resolved.status, "ready");
  assert.equal(resolved.mediaType, "image/png");
  assert.equal(resolved.altText, "Dot");

  // Reject SVG file and SVG data URL by default
  const svgFile = new File(['<svg onload="alert(1)"/>'], "bad.svg", {
    type: "image/svg+xml",
  });
  await assert.rejects(() => adapter.uploadImage!(svgFile), /svg/i);
  const svgResolved = await adapter.resolveImage({
    src: "data:image/svg+xml;base64,PHN2Zy8+",
  });
  assert.equal(svgResolved.status, "denied");

  // Reject > 2 MiB file and oversized data URL
  const overLimitFile = new File(
    [new Uint8Array(DEFAULT_INLINE_BASE64_MAX_BYTES + 1)],
    "huge.webp",
    { type: "image/webp" },
  );
  await assert.rejects(
    () => adapter.uploadImage!(overLimitFile),
    /exceeds limit/i,
  );

  const hugePayload = Buffer.alloc(
    DEFAULT_INLINE_BASE64_MAX_BYTES + 4,
    1,
  ).toString("base64");
  const oversizedDataResolved = await adapter.resolveImage({
    src: `data:image/png;base64,${hugePayload}`,
  });
  assert.equal(oversizedDataResolved.status, "denied");

  // Non-raster MIME rejected
  const pdfFile = new File([new Uint8Array([1, 2, 3])], "x.pdf", {
    type: "application/pdf",
  });
  await assert.rejects(() => adapter.uploadImage!(pdfFile), /unsupported/i);
});

test("createResourceAdapterFromPreviewHost bridges DocFabric previewHost while enforcing asset-only mode", async () => {
  const revoked: string[] = [];
  const adapter = createResourceAdapterFromPreviewHost(
    {
      locale: "zh-CN",
      assetService: {
        async getAsset(assetId) {
          return {
            value: {
              name: `${assetId}.png`,
              defaultAltText: "Asset Alt",
              currentVersion: 2,
            },
          };
        },
        async getAssetVersionContent() {
          return {
            mediaType: "image/png",
            byteSize: 68,
            content: PNG_1X1_BASE64,
          };
        },
      },
      documentTitles: {
        async getDocumentTitle(docId) {
          return { title: `Doc ${docId}` };
        },
      },
      snippets: {
        async getSnippetRevision() {
          return {
            name: "Shared Note",
            body: {
              content: [{ type: "paragraph", id: "sn-p1", content: [] }],
            },
          };
        },
      },
      drawings: {
        getRevisionSvgUrl: (id, v) => `/api/drawings/${id}/v${v}.svg`,
      },
      apiRefs: {
        resolve: (apiDefinitionId, operationId) => ({
          apiDefinitionId,
          operationId,
          method: "GET",
          path: "/v1/items",
        }),
      },
    },
    {
      createObjectUrl: (blob) => `blob:preview/${blob.size}`,
      revokeObjectUrl: (url) => revoked.push(url),
      uploadService: {
        async createAsset() {
          return { assetId: "ast_created", assetVersion: 1 };
        },
      },
    },
  );

  assert.equal(adapter.imageSourceMode, "asset-only");
  assert.equal(
    (await adapter.resolveImage({ src: "https://example.com/ext.png" })).status,
    "unavailable",
  );

  const img = await adapter.resolveImage({ assetId: "ast_100" });
  assert.equal(img.status, "ready");
  assert.equal(img.altText, "Asset Alt");
  assert.ok(img.src?.startsWith("blob:preview/"));
  img.release?.();
  assert.equal(revoked.length, 1);

  const att = await adapter.resolveAttachment!({ assetId: "ast_100" });
  assert.equal(att?.name, "ast_100.png");
  assert.ok(att?.href?.startsWith("blob:preview/"));
  att?.release?.();

  const uploaded = await adapter.uploadImage!(
    new File([Buffer.from(PNG_1X1_BASE64, "base64")], "a.png", {
      type: "image/png",
    }),
  );
  assert.deepEqual(uploaded, {
    assetId: "ast_created",
    assetVersion: 1,
    mediaType: "image/png",
  });
  assert.deepEqual(await adapter.resolveDocumentTitle!("doc_1", "zh-CN"), {
    title: "Doc doc_1",
  });
  assert.equal(
    (await adapter.resolveDrawing!("drw_1", 3))?.src,
    "/api/drawings/drw_1/v3.svg",
  );
  assert.equal(
    (await adapter.resolveApiRef!("api_1", "listItems"))?.method,
    "GET",
  );
});
