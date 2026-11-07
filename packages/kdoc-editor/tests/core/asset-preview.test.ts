import { test } from "node:test";
import assert from "node:assert/strict";
import {
  base64ToBlob,
  createAssetPreviewStore,
  isImageMediaType,
} from "../../src/core/assetPreviewStore.ts";

test("image media detection covers image/* only", () => {
  assert.equal(isImageMediaType("image/png"), true);
  assert.equal(isImageMediaType("IMAGE/SVG+XML"), true);
  assert.equal(isImageMediaType("application/pdf"), false);
  assert.equal(isImageMediaType(undefined), false);
});

test("base64 content converts to exact bytes", async () => {
  const blob = base64ToBlob("aGVsbG8=", "text/plain");
  assert.equal(await blob.text(), "hello");
});

test("preview store deduplicates reads and counts references", async () => {
  const created: string[] = [];
  const revoked: string[] = [];
  const store = createAssetPreviewStore(
    (blob) => {
      const url = `blob:${created.length}:${blob.size}`;
      created.push(url);
      return url;
    },
    (url) => revoked.push(url),
  );
  let reads = 0;
  const load = () =>
    store.load("asset:1", async () => {
      reads += 1;
      return { mediaType: "image/png", content: "aGVsbG8=" };
    });
  await Promise.all([load(), load()]);
  assert.equal(reads, 1);
  const first = store.acquire("asset:1");
  const second = store.acquire("asset:1");
  assert.equal(first?.url, second?.url);
  assert.equal(store.size(), 1);
  store.release("asset:1");
  assert.equal(revoked.length, 0);
  store.release("asset:1");
  assert.equal(revoked.length, 1);
  assert.equal(store.peek("asset:1"), undefined);
});
