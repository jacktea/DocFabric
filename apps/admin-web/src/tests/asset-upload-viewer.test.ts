import { FixtureAssetService } from "../fixtures/services/assetServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { HttpAssetService, assetHttpError } from "../services/assetService.ts";

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("Asset upload: strict adminMedia validation is forwarded and progress reaches 100%", async () => {
  const service = new FixtureAssetService();
  const progress: number[] = [];
  const created = await service.createAsset(
    "project-airplm",
    {
      name: "strict-upload.png",
      mediaType: "image/png",
      content: PNG_1X1,
      validation: "adminMedia",
    },
    "idem-strict-1",
    (fraction) => progress.push(fraction),
  );
  assert.equal(created.name, "strict-upload.png");
  assert.equal(progress.at(0), 0.35);
  assert.equal(progress.at(-1), 1);
});

test("Asset upload: failure retry can reuse the same idempotency key without a new identity", async () => {
  const calls: { key: string; body: any }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    _input: RequestInfo | URL,
    init: RequestInit = {},
  ) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({
      key: new Headers(init.headers).get("Idempotency-Key") ?? "",
      body,
    });
    return new Response(
      JSON.stringify({
        assetId: "ast-replayed",
        projectId: "proj-1",
        name: "retry.png",
        defaultAltText: "",
        currentVersion: 1,
        authorization: {
          principalId: "u",
          organizationId: "o",
          projectId: "proj-1",
          spaceId: null,
          role: "administrator",
        },
      }),
      { status: 201, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const service = new HttpAssetService("http://core.test/api/v1");
    const input = {
      name: "retry.png",
      mediaType: "image/png" as const,
      content: PNG_1X1,
      validation: "adminMedia" as const,
    };
    await service.createAsset("proj-1", input, "idem-retry-1");
    await service.createAsset("proj-1", input, "idem-retry-1");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls.length, 2);
  assert.equal(calls[0].key, "idem-retry-1");
  assert.equal(calls[1].key, "idem-retry-1");
  assert.equal(calls[0].body.validation, "adminMedia");
  assert.equal(calls[1].body.validation, "adminMedia");
});

test("Asset upload: strict-mode server errors map to actionable failure reasons", () => {
  const errorFor = (code: string) =>
    assetHttpError(
      422,
      { code: "VALIDATION_FAILED", errors: [{ pointer: "/content", code }] },
      "http://core.test/api/v1/projects/p/assets",
    ).message;
  assert.match(
    errorFor("unsupported_media_type"),
    /仅支持 PNG、JPEG、WebP、SVG 与 PDF/,
  );
  assert.match(errorFor("media_type_mismatch"), /媒体类型不符/);
  assert.match(errorFor("content_corrupt"), /无法解码或已损坏/);
  assert.match(errorFor("invalid"), /校验失败/);
});

test("Asset upload: replace preserves the exact bound asset id and appends a version", async () => {
  const service = new FixtureAssetService();
  const before = await service.getAsset("ast-arch-diagram");
  const replaced = await service.replaceAsset(
    before.value.assetId,
    {
      mediaType: "image/png",
      content: PNG_1X1,
      validation: "adminMedia",
    },
    "idem-replace-1",
  );
  assert.equal(replaced.assetId, before.value.assetId);
  assert.equal(replaced.version, before.value.currentVersion + 1);
});

test("Asset viewer: only the explicit large preview / original paths are used by the service", async () => {
  const service = new FixtureAssetService();
  const item = (await service.queryAssets("project-airplm", { limit: 1 }))
    .items[0];
  const preview = await service.getAssetVersionPreview(
    item.assetId,
    item.currentVersion.version,
    "large",
  );
  assert(preview.preview?.content);
  const original = await service.getAssetVersionContent(
    item.assetId,
    item.currentVersion.version,
  );
  assert.equal(original.version, item.currentVersion.version);
  assert.equal(original.content.length > 0, true);
});
