import test from "node:test";
import assert from "node:assert/strict";
import {
  base64ToBlob,
  createAssetPreviewStore,
  isImageMediaType,
} from "../components/assets/assetPreview.ts";
import type { CoreAssetVersionContent } from "../services/assetService.ts";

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

test("AssetPreview: store exposes mediaType so non-image versions keep the icon placeholder", async () => {
  const { store } = fakeStore();
  const { mediaType } = await store.load("ast-4:1", () =>
    Promise.resolve(
      content({
        assetId: "ast-4",
        mediaType: "application/pdf",
        content: "JVBERi0xLjQK",
      }),
    ),
  );
  assert.equal(mediaType, "application/pdf");
  assert.equal(
    isImageMediaType(mediaType),
    false,
    "view must render the placeholder for this media type",
  );
});
