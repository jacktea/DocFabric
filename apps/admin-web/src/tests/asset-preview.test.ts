import test from "node:test";
import assert from "node:assert/strict";
import {
  base64ToBlob,
  createAssetPreviewStore,
  describeDimensionsDetailed,
  describeImagePreview,
  describeSourceDimensions,
  formatByteSize,
  formatDimensions,
  isDirectVectorPreview,
  isImageMediaType,
  previewBytes,
  previewKey,
  vectorPreviewKey,
} from "../components/assets/assetPreview.ts";
import type {
  CoreAssetImageInfo,
  CoreAssetPreviewResponse,
  CoreAssetVersionContent,
} from "../services/assetService.ts";

// fixture 种子字节：1×1 透明 PNG（assetService.ts 种子常量）。
const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function content(
  overrides: Partial<CoreAssetVersionContent> = {},
): CoreAssetVersionContent {
  return {
    assetId: "ast-1",
    version: 1,
    mediaType: "image/png",
    byteSize: 68,
    sha256: "sha-test",
    createdAt: "2026-10-23T00:00:00Z",
    content: PNG_1X1,
    ...overrides,
  };
}

function imageInfo(
  overrides: Partial<CoreAssetImageInfo> = {},
): CoreAssetImageInfo {
  return {
    inspection: {
      kind: "raster",
      contentStatus: "verified",
      canInsertImage: true,
      width: 1920,
      height: 1080,
    },
    previewState: "ready",
    ...overrides,
  };
}

test("AssetPreview: isImageMediaType routes image/* to real preview and other types to icon placeholder", () => {
  assert.equal(isImageMediaType("image/png"), true);
  assert.equal(isImageMediaType("image/svg+xml"), true);
  assert.equal(isImageMediaType("IMAGE/WebP"), true);
  assert.equal(isImageMediaType("application/pdf"), false);
  assert.equal(isImageMediaType("text/plain"), false);
  assert.equal(isImageMediaType(undefined), false);
  assert.equal(isImageMediaType(null), false);
  assert.equal(isImageMediaType(""), false);
});

test("AssetPreview: base64ToBlob preserves exact bytes and media type (shared with the download path)", async () => {
  const blob = base64ToBlob(PNG_1X1, "image/png");
  assert.equal(blob.type, "image/png");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  // PNG 魔数逐字节核对，且 base64 往返一致（无填充/换行漂移）。
  assert.deepEqual(
    [...bytes.slice(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  );
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  assert.equal(btoa(binary), PNG_1X1);
});

function fakeStore() {
  let next = 0;
  const revoked: string[] = [];
  const store = createAssetPreviewStore(
    () => `url-${++next}`,
    (url) => revoked.push(url),
  );
  return { store, revoked };
}

test("AssetPreview: store dedupes concurrent loads of one immutable version and revokes on the last release", async () => {
  const { store, revoked } = fakeStore();
  let fetches = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetchContent = () => {
    fetches += 1;
    return gate.then(() => content());
  };

  // 网格 / 检查器 / 选择器并发读取同一 (assetId, version)。
  const first = store.load("ast-1:1", fetchContent);
  const second = store.load("ast-1:1", fetchContent);
  assert.equal(fetches, 1, "concurrent loads must coalesce into one fetch");
  release();
  assert.deepEqual(await first, { mediaType: "image/png" });
  assert.deepEqual(await second, { mediaType: "image/png" });

  const one = store.acquire("ast-1:1");
  const two = store.acquire("ast-1:1");
  assert(one && two);
  assert.equal(one.url, two.url, "both consumers share one objectURL");
  assert.equal(store.size(), 1);

  store.release("ast-1:1");
  assert.equal(revoked.length, 0, "URL survives while a reference remains");
  store.release("ast-1:1");
  assert.deepEqual(revoked, [one.url], "last release revokes the URL");
  assert.equal(store.peek("ast-1:1"), undefined);

  // 字节缓存保留：重新挂载不重新请求，重新创建新的 objectURL。
  assert.deepEqual(await store.load("ast-1:1", fetchContent), {
    mediaType: "image/png",
  });
  assert.equal(fetches, 1, "cached bytes must not refetch");
  const three = store.acquire("ast-1:1");
  assert(three);
  assert.notEqual(three.url, one.url);
  store.release("ast-1:1");
  assert.deepEqual(revoked, [one.url, three.url]);
});

test("AssetPreview: release before acquire (unmount during load) never drops a live reference", async () => {
  const { store, revoked } = fakeStore();
  store.release("ast-2:1"); // 无槽位的提前释放必须是无操作
  await store.load("ast-2:1", () => Promise.resolve(content()));
  store.release("ast-2:1"); // load 期间卸载（尚未 acquire）
  const entry = store.acquire("ast-2:1");
  assert(entry);
  store.release("ast-2:1");
  assert.deepEqual(revoked, [entry.url], "exactly one live URL is revoked");
});

test("AssetPreview: aborts the shared fetch only after its last consumer leaves and immediately allows a new load", async () => {
  const { store } = fakeStore();
  const first = new AbortController();
  const second = new AbortController();
  let finishObsolete = () => {};
  const oldBytes = new Promise<ReturnType<typeof content>>((resolve) => {
    finishObsolete = () => resolve(content());
  });
  let fetchSignal: AbortSignal | undefined;
  const fetchContent = (signal: AbortSignal) => {
    assert.equal(fetchSignal, undefined, "the pending fetch is shared");
    fetchSignal = signal;
    return oldBytes;
  };
  const firstLoad = store.load("ast-1:1", fetchContent, first.signal);
  const secondLoad = store.load("ast-1:1", fetchContent, second.signal);
  first.abort();
  await assert.rejects(firstLoad, { name: "AbortError" });
  assert.equal(fetchSignal?.aborted, false);

  second.abort();
  await assert.rejects(secondLoad, { name: "AbortError" });
  assert.equal(fetchSignal?.aborted, true);
  const replacement = store.load("ast-1:1", () => Promise.resolve(content()));
  finishObsolete();
  await replacement;
  assert(
    store.acquire("ast-1:1"),
    "the obsolete completion cannot clear the new load",
  );
});

test("AssetPreview: failed loads (401/403/network) are not cached and the next load retries", async () => {
  const { store } = fakeStore();
  let fetches = 0;
  const failing = () => {
    fetches += 1;
    const err = new Error("当前账号无访问权限（403）。");
    (err as Error & { status: number }).status = 403;
    return Promise.reject(err);
  };
  await assert.rejects(store.load("ast-3:1", failing));
  assert.equal(store.size(), 0, "failure leaves no cached slot");
  await assert.rejects(store.load("ast-3:1", failing));
  assert.equal(fetches, 2, "retry must issue a real second fetch");
  assert.equal(store.peek("ast-3:1"), undefined);
});

test("AssetPreview: thumbnail and large bytes never share a derived cache slot", () => {
  assert.equal(previewKey("ast-1", 3, "thumbnail"), "ast-1:3:thumbnail");
  assert.equal(previewKey("ast-1", 3, "large"), "ast-1:3:large");
  assert.notEqual(
    previewKey("ast-1", 3, "thumbnail"),
    previewKey("ast-1", 3, "large"),
  );
  // 版本号变化必须换 key：替换后的新版本绝不复用旧版本预览。
  assert.notEqual(
    previewKey("ast-1", 3, "thumbnail"),
    previewKey("ast-1", 4, "thumbnail"),
  );
});

test("AssetPreview: previewBytes maps the derived response and rejects empty payloads", () => {
  const response: CoreAssetPreviewResponse = {
    assetId: "ast-1",
    version: 2,
    variant: "thumbnail",
    image: imageInfo(),
    preview: {
      mediaType: "image/png",
      width: 64,
      height: 36,
      byteSize: 151,
      sha256: "sha-preview",
      content: PNG_1X1,
    },
  };
  assert.deepEqual(previewBytes(response), {
    content: PNG_1X1,
    mediaType: "image/png",
  });
  assert.equal(previewBytes({ ...response, preview: undefined }), null);
});

test("AssetPreview: only previewState=ready requests bytes; every other state is a labelled placeholder", () => {
  assert.equal(describeImagePreview(imageInfo()).mode, "preview");

  const pending = describeImagePreview(imageInfo({ previewState: "pending" }));
  assert.equal(pending.mode, "placeholder");
  assert.equal(pending.reason, "pending");
  assert.equal(pending.icon, "hourglass");

  const retrying = describeImagePreview(
    imageInfo({ previewState: "retrying" }),
  );
  assert.equal(retrying.reason, "pending");
  assert.match(retrying.title, /重试/);

  const failed = describeImagePreview(
    imageInfo({ previewState: "failed", previewIssue: "generationFailed" }),
  );
  assert.equal(failed.reason, "failed");
  assert.equal(failed.icon, "broken_image");
  assert.match(failed.title, /generationFailed/);

  const pdf = describeImagePreview(
    imageInfo({
      previewState: "unavailable",
      inspection: {
        kind: "pdf",
        contentStatus: "verified",
        canInsertImage: false,
      },
    }),
  );
  assert.equal(pdf.reason, "pdf");
  assert.equal(pdf.icon, "picture_as_pdf");

  const vector = describeImagePreview(
    imageInfo({
      previewState: "unavailable",
      inspection: {
        kind: "vector",
        contentStatus: "verified",
        canInsertImage: false,
      },
    }),
  );
  assert.equal(vector.reason, "vector");
  assert.equal(vector.icon, "polyline");

  const unsafe = describeImagePreview(
    imageInfo({
      previewState: "unavailable",
      inspection: {
        kind: "unknown",
        contentStatus: "unsafe",
        canInsertImage: false,
      },
    }),
  );
  assert.equal(unsafe.reason, "unsupported");
  assert.match(unsafe.title, /unsafe/);

  const unknown = describeImagePreview(undefined);
  assert.equal(unknown.mode, "placeholder");
  assert.equal(unknown.reason, "unknown");
});

test("AssetPreview: byte sizes are never masked as 0 KB", () => {
  assert.equal(formatByteSize(151), "151 B");
  assert.equal(formatByteSize(2048), "2.0 KB");
  assert.equal(formatByteSize(20 * 1024), "20 KB");
  assert.equal(formatByteSize(2.5 * 1024 * 1024), "2.5 MB");
  assert.equal(formatByteSize(undefined), "大小未知");
});

test("AssetPreview: dimensions come from server inspection, never from decoding", () => {
  assert.equal(describeSourceDimensions(imageInfo()), "1920 × 1080");
  assert.equal(
    describeDimensionsDetailed(imageInfo()),
    "1920 × 1080 px (16:9)",
  );

  const vector = imageInfo({
    previewState: "unavailable",
    inspection: {
      kind: "vector",
      contentStatus: "verified",
      canInsertImage: true,
    },
  });
  assert.equal(describeSourceDimensions(vector), "矢量图");
  assert.match(describeDimensionsDetailed(vector), /无固定像素/);

  const pdf = imageInfo({
    previewState: "unavailable",
    inspection: {
      kind: "pdf",
      contentStatus: "verified",
      canInsertImage: false,
    },
  });
  assert.equal(describeDimensionsDetailed(pdf), "PDF 附件（无像素尺寸）");

  const pending = imageInfo({
    previewState: "pending",
    inspection: {
      kind: "pending",
      contentStatus: "pending",
      canInsertImage: false,
    },
  });
  assert.equal(describeSourceDimensions(pending), "未知尺寸");
  assert.equal(describeDimensionsDetailed(pending), "未知尺寸");
  assert.equal(describeSourceDimensions(undefined), "未知尺寸");
});

test("AssetPreview: formatDimensions computes exact dimensions and simplified aspect ratios", () => {
  // 16:9 standard
  const r16_9 = formatDimensions(1920, 1080);
  assert.equal(r16_9.dimensions, "1920 × 1080");
  assert.equal(r16_9.detailed, "1920 × 1080 px (16:9)");
  assert.equal(r16_9.ratio, "16:9");

  // 4:3 standard
  const r4_3 = formatDimensions(1024, 768);
  assert.equal(r4_3.dimensions, "1024 × 768");
  assert.equal(r4_3.detailed, "1024 × 768 px (4:3)");
  assert.equal(r4_3.ratio, "4:3");

  // 1:1 square
  const r1_1 = formatDimensions(500, 500);
  assert.equal(r1_1.dimensions, "500 × 500");
  assert.equal(r1_1.detailed, "500 × 500 px (1:1)");
  assert.equal(r1_1.ratio, "1:1");

  // 21:9 ultrawide (2560 x 1080 -> 64:27 -> fallback to float ratio)
  const rWide = formatDimensions(2560, 1080);
  assert.equal(rWide.dimensions, "2560 × 1080");
  assert(rWide.detailed.includes("2560 × 1080 px"));

  // Edge cases: non-positive dimensions
  const zero = formatDimensions(0, 0);
  assert.equal(zero.dimensions, "未知尺寸");
});

test("vectorPreviewKey 与 isDirectVectorPreview: SVG 原图直览判定边界", () => {
  assert.equal(vectorPreviewKey("ast-svg", 3), "ast-svg:3");

  // 矢量检查 verified / unsafe / pending（无论后端 PNG 预览是否可用）均可原图直览
  assert.equal(
    isDirectVectorPreview(
      imageInfo({
        inspection: {
          kind: "vector",
          contentStatus: "verified",
          canInsertImage: true,
        },
        previewState: "unavailable",
      }),
    ),
    true,
  );
  assert.equal(
    isDirectVectorPreview(
      imageInfo({
        inspection: {
          kind: "vector",
          contentStatus: "unsafe",
          canInsertImage: false,
        },
        previewState: "unavailable",
      }),
    ),
    true,
  );
  assert.equal(
    isDirectVectorPreview(
      imageInfo({
        inspection: {
          kind: "vector",
          contentStatus: "pending",
          canInsertImage: false,
        },
        previewState: "pending",
      }),
    ),
    true,
  );

  // image 信息尚未就绪或为空时，凭 image/svg+xml 也可直接预览
  assert.equal(isDirectVectorPreview(null, "image/svg+xml"), true);
  assert.equal(
    isDirectVectorPreview(undefined, "IMAGE/SVG+XML; charset=utf-8"),
    true,
  );

  // 内容损坏或 MIME 不匹配不触发直览
  assert.equal(
    isDirectVectorPreview(
      imageInfo({
        inspection: {
          kind: "vector",
          contentStatus: "corrupt",
          canInsertImage: false,
        },
      }),
      "image/svg+xml",
    ),
    false,
  );
  assert.equal(
    isDirectVectorPreview(
      imageInfo({
        inspection: {
          kind: "vector",
          contentStatus: "mimeMismatch",
          canInsertImage: false,
        },
      }),
      "image/svg+xml",
    ),
    false,
  );

  // 栅格图与非图片（如 PDF）返回 false
  assert.equal(isDirectVectorPreview(imageInfo(), "image/png"), false);
  assert.equal(isDirectVectorPreview(null, "application/pdf"), false);
  assert.equal(isDirectVectorPreview(null), false);
});
