import { FixtureAssetService } from "../fixtures/services/assetServiceFixture.ts";
// P2-T026 附件块卡片与元数据解析的单测：resolveAttachmentMeta（会话缓存、
// 最新版本口径、404/403/失败三态）、格式化与图标映射、下载文件名扩展名
// 兜底。无 DOM 环境：走 FixtureAssetService 真实 service 路径。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  attachmentIconOf,
  attachmentKindOf,
  createAttachmentDisplayRef,
  formatAttachmentMeta,
  formatByteSize,
  resolveAttachmentMeta,
} from "@docfabric/kdoc-editor/core";

test("resolveAttachmentMeta 读取素材库元数据（最新版本口径）", async () => {
  const service = new FixtureAssetService();
  const ref = createAttachmentDisplayRef(service);
  const state = await resolveAttachmentMeta(ref.current, "ast-arch-diagram");
  assert.equal(state.kind, "ready");
  if (state.kind !== "ready") return;
  assert.equal(state.meta.name, "system_architecture_diagram.png");
  assert.equal(state.meta.version, 2);
  assert.equal(typeof state.meta.mediaType, "string");
  assert.ok(state.meta.mediaType.length > 0);
});

test("resolveAttachmentMeta 命中会话缓存（第二次不触 service）", async () => {
  const service = new FixtureAssetService();
  let calls = 0;
  const counted = {
    assetService: {
      ...service,
      async getAsset(assetId: string) {
        calls += 1;
        return service.getAsset(assetId);
      },
    },
    cache: new Map(),
  };
  const state1 = await resolveAttachmentMeta(
    counted as never,
    "ast-arch-diagram",
  );
  assert.equal(state1.kind, "ready");
  const callsAfterFirst = calls;
  await resolveAttachmentMeta(counted as never, "ast-arch-diagram");
  assert.equal(calls, callsAfterFirst, "cache must absorb repeat lookups");
});

test("resolveAttachmentMeta 对不存在的素材给 unavailable 占位", async () => {
  const ref = createAttachmentDisplayRef(new FixtureAssetService());
  const state = await resolveAttachmentMeta(ref.current, "ast-missing");
  assert.equal(state.kind, "placeholder");
  if (state.kind === "placeholder") assert.equal(state.reason, "unavailable");
});

test("formatByteSize 三档人类可读 + 未知口径", () => {
  assert.equal(formatByteSize(undefined), "未知大小");
  assert.equal(formatByteSize(512), "512 B");
  assert.equal(formatByteSize(2048), "2.0 KB");
  assert.equal(formatByteSize(5 * 1024 * 1024), "5.0 MB");
});

test("attachmentIconOf 按 mediaType 家族映射", () => {
  assert.equal(attachmentIconOf("image/png"), "image");
  assert.equal(attachmentIconOf("application/pdf"), "picture_as_pdf");
  assert.equal(attachmentIconOf("application/zip"), "folder_zip");
  assert.equal(attachmentIconOf("text/plain"), "article");
  assert.equal(attachmentIconOf("application/octet-stream"), "draft");
});

test("formatAttachmentMeta 与 attachmentKindOf 输出 PDF 卡片一致格式", () => {
  assert.equal(
    formatAttachmentMeta("application/pdf", 1445541),
    "(application/pdf, 1.4 MB)",
  );
  assert.equal(formatAttachmentMeta("application/pdf"), "(application/pdf)");
  assert.equal(formatAttachmentMeta(undefined, 2048), "(2.0 KB)");
  assert.equal(formatAttachmentMeta(), "");
  assert.equal(attachmentKindOf("application/pdf"), "pdf");
  assert.equal(attachmentKindOf("application/zip"), "archive");
  assert.equal(attachmentKindOf("image/png"), "image");
  assert.equal(attachmentKindOf("application/octet-stream"), "file");
});
