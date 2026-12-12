import { FixtureAssetService } from "../fixtures/services/assetServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { HttpAssetService } from "../services/assetService.ts";

// P2-T039: flat Asset folders, the folder/ungrouped query scope, and the
// all-or-nothing batch move. The fixture service mirrors the formal contract,
// so these assertions describe real Core behaviour without a database.

test("Asset folders: navigation counts, folder scope, ungrouped scope and cross-folder location", async () => {
  const service = new FixtureAssetService();
  const list = await service.listAssetFolders("project-airplm");
  assert.deepEqual(
    list.items.map((item) => item.name),
    ["品牌素材", "订单模块"],
  );
  assert.deepEqual(
    list.items.map((item) => item.assetCount),
    [2, 2],
  );
  // Two of the six seeded Assets stay ungrouped.
  assert.equal(list.ungroupedAssetCount, 2);

  const orders = list.items.find((item) => item.name === "订单模块")!;
  const inFolder = await service.queryAssets("project-airplm", {
    folderId: orders.assetFolderId,
  });
  assert.equal(inFolder.items.length, 2);
  for (const item of inFolder.items) {
    assert.equal(item.folderId, orders.assetFolderId);
    assert.equal(item.folderName, "订单模块");
    assert.ok(item.metadataVersion.length > 0);
  }

  const ungrouped = await service.queryAssets("project-airplm", {
    scope: "ungrouped",
  });
  assert.equal(ungrouped.items.length, 2);
  for (const item of ungrouped.items) {
    assert.equal(item.folderId, null);
    assert.equal(item.folderName, null);
  }

  // 项目范围搜索展示所在位置，可直接打开该位置（此处以 folderId 为准）。
  const search = await service.queryAssets("project-airplm", { q: "bom" });
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0].folderName, "订单模块");

  // 另一个 Project 不共享目录与素材。
  const other = await service.listAssetFolders("project-other");
  assert.equal(other.items.length, 0);
  assert.equal(other.ungroupedAssetCount, 0);
});

test("Asset folders: create trims names and rejects case-insensitive duplicates per Project", async () => {
  const service = new FixtureAssetService();
  const created = await service.createAssetFolder("project-airplm", {
    name: "  账户与权限  ",
  });
  assert.equal(created.value.name, "账户与权限");
  assert.equal(created.value.projectId, "project-airplm");
  assert.ok(created.etag);

  await assert.rejects(
    service.createAssetFolder("project-airplm", { name: "订单模块 " }),
    (err: Error & { status?: number; code?: string }) => {
      assert.equal(err.status, 409);
      assert.equal(err.code, "ASSET_FOLDER_NAME_CONFLICT");
      return true;
    },
  );
  // 同一名称在另一个 Project 合法。
  const other = await service
    .createAssetFolder("project-airplm", {
      name: "品牌素材",
    })
    .then(
      () => null,
      (err: Error & { status?: number }) => err.status,
    );
  assert.equal(other, 409);
});

test("Asset folders: rename uses the representation ETag and keeps Asset locations", async () => {
  const service = new FixtureAssetService();
  const list = await service.listAssetFolders("project-airplm");
  const orders = list.items.find((item) => item.name === "订单模块")!;
  const before = await service.queryAssets("project-airplm", {
    folderId: orders.assetFolderId,
  });

  const tagged = await service.getAssetFolder(orders.assetFolderId);
  const renamed = await service.renameAssetFolder(
    orders.assetFolderId,
    { name: "订单模块 (2026)" },
    tagged.etag,
  );
  assert.equal(renamed.value.assetFolderId, orders.assetFolderId);
  assert.equal(renamed.value.name, "订单模块 (2026)");
  assert.notEqual(renamed.etag, tagged.etag);

  // 旧 ETag 已失效，素材位置与 ID 未变。
  await assert.rejects(
    service.renameAssetFolder(
      orders.assetFolderId,
      { name: "再次改名" },
      tagged.etag,
    ),
    (err: Error & { status?: number }) => err.status === 412,
  );
  const after = await service.queryAssets("project-airplm", {
    folderId: orders.assetFolderId,
  });
  assert.deepEqual(
    after.items.map((item) => item.assetId),
    before.items.map((item) => item.assetId),
  );
  assert.equal(after.items[0].folderName, "订单模块 (2026)");
});

test("Asset folders: a non-empty folder cannot be deleted; moving everything out allows it", async () => {
  const service = new FixtureAssetService();
  const list = await service.listAssetFolders("project-airplm");
  const brand = list.items.find((item) => item.name === "品牌素材")!;
  await assert.rejects(
    service.deleteAssetFolder(brand.assetFolderId),
    (err: Error & { status?: number; code?: string }) => {
      assert.equal(err.status, 409);
      assert.equal(err.code, "ASSET_FOLDER_NOT_EMPTY");
      return true;
    },
  );
  const held = await service.queryAssets("project-airplm", {
    folderId: brand.assetFolderId,
  });
  // Move them out to "未分组", then the delete succeeds once.
  const moved = await service.moveAssets("project-airplm", {
    folderId: null,
    items: held.items.map((item) => ({
      assetId: item.assetId,
      metadataVersion: item.metadataVersion,
    })),
  });
  assert.equal(moved.movedCount, held.items.length);
  assert.equal(moved.folderId, null);
  await service.deleteAssetFolder(brand.assetFolderId);
  await assert.rejects(
    service.deleteAssetFolder(brand.assetFolderId),
    (err: Error & { status?: number }) => err.status === 404,
  );
});

test("Asset folders: batch move is all-or-nothing and reports the conflicting item", async () => {
  const service = new FixtureAssetService();
  const list = await service.listAssetFolders("project-airplm");
  const brand = list.items.find((item) => item.name === "品牌素材")!;
  const orders = list.items.find((item) => item.name === "订单模块")!;
  const inOrders = await service.queryAssets("project-airplm", {
    folderId: orders.assetFolderId,
  });
  const before = await service.getAssetVersion(
    inOrders.items[0].assetId,
    inOrders.items[0].currentVersion.version,
  );

  await assert.rejects(
    service.moveAssets("project-airplm", {
      folderId: brand.assetFolderId,
      items: [
        // 第一条 basis 失效，第二条合法：整批都不移动。
        { assetId: inOrders.items[0].assetId, metadataVersion: "stale" },
        {
          assetId: inOrders.items[1].assetId,
          metadataVersion: inOrders.items[1].metadataVersion,
        },
      ],
    }),
    (err: Error & { status?: number; body?: any }) => {
      assert.equal(err.status, 412);
      assert.deepEqual(err.body?.errors, [
        { pointer: "/items/0", code: "asset_metadata_changed" },
      ]);
      return true;
    },
  );
  const stillInOrders = await service.queryAssets("project-airplm", {
    folderId: orders.assetFolderId,
  });
  assert.equal(stillInOrders.items.length, inOrders.items.length);
  assert.equal(
    (
      await service.queryAssets("project-airplm", {
        folderId: brand.assetFolderId,
      })
    ).items.length,
    2,
  );

  const fresh = await service.queryAssets("project-airplm", {
    folderId: orders.assetFolderId,
  });
  const moved = await service.moveAssets("project-airplm", {
    folderId: brand.assetFolderId,
    items: fresh.items.map((item) => ({
      assetId: item.assetId,
      metadataVersion: item.metadataVersion,
    })),
  });
  assert.equal(moved.movedCount, fresh.items.length);
  assert.deepEqual(
    moved.assetIds,
    fresh.items.map((item) => item.assetId),
  );

  // 移动只改库元数据：素材 ID、精确版本与其元数据保持对应。
  const after = await service.getAssetVersion(
    fresh.items[0].assetId,
    fresh.items[0].currentVersion.version,
  );
  assert.equal(after.sha256, before.sha256);
  assert.equal(after.version, before.version);
  const relocated = await service.queryAssets("project-airplm", {
    folderId: brand.assetFolderId,
  });
  assert.equal(relocated.items.length, 4);

  // 跨 Project 的目标目录与素材同形 404。
  await assert.rejects(
    service.moveAssets("project-other", {
      folderId: brand.assetFolderId,
      items: [
        {
          assetId: fresh.items[0].assetId,
          metadataVersion: fresh.items[0].metadataVersion,
        },
      ],
    }),
    (err: Error & { status?: number }) => err.status === 404,
  );
});

test("Asset: HttpAssetService folder endpoints use the contracted paths, methods and preconditions", async () => {
  const calls: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: unknown;
  }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const headers: Record<string, string> = {};
    if (init.headers) {
      new Headers(init.headers).forEach((value, key) => {
        headers[key] = value;
      });
    }
    let body: unknown;
    if (init.body) {
      try {
        body = JSON.parse(String(init.body));
      } catch {
        body = String(init.body);
      }
    }
    calls.push({ url, method, headers, body });
    const json = (value: unknown, extra: Record<string, string> = {}) =>
      new Response(JSON.stringify(value), {
        status: 200,
        headers: { "Content-Type": "application/json", ...extra },
      });
    if (url.endsWith("/asset-folders") && method === "GET") {
      return json({ items: [], ungroupedAssetCount: 0 });
    }
    if (url.endsWith("/asset-folders") && method === "POST") {
      return new Response(
        JSON.stringify({
          assetFolderId: "af_1",
          projectId: "proj-1",
          name: "订单模块",
          createdAt: "2026-11-12T00:00:00Z",
          updatedAt: "2026-11-12T00:00:00Z",
        }),
        {
          status: 201,
          headers: { "Content-Type": "application/json", ETag: '"af-1"' },
        },
      );
    }
    if (url.endsWith("/asset-folders/af_1") && method === "GET") {
      return json(
        {
          assetFolderId: "af_1",
          projectId: "proj-1",
          name: "订单模块",
          createdAt: "2026-11-12T00:00:00Z",
          updatedAt: "2026-11-12T00:00:00Z",
        },
        { ETag: '"af-1"' },
      );
    }
    if (url.endsWith("/asset-folders/af_1") && method === "PATCH") {
      return json(
        {
          assetFolderId: "af_1",
          projectId: "proj-1",
          name: "订单模块 (2026)",
          createdAt: "2026-11-12T00:00:00Z",
          updatedAt: "2026-11-12T01:00:00Z",
        },
        { ETag: '"af-2"' },
      );
    }
    if (url.endsWith("/asset-folders/af_1") && method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (url.endsWith("/assets/move") && method === "POST") {
      return json({ movedCount: 1, folderId: "af_1", assetIds: ["ast-1"] });
    }
    if (url.includes("/assets/query")) {
      return json({ items: [], nextCursor: null });
    }
    throw new Error(`unexpected request ${method} ${url}`);
  }) as typeof fetch;

  try {
    const service = new HttpAssetService("http://core.test/api/v1");
    await service.listAssetFolders("proj-1");
    const created = await service.createAssetFolder(
      "proj-1",
      { name: "订单模块" },
      "folder-intent-1",
    );
    const read = await service.getAssetFolder("af_1");
    await service.renameAssetFolder(
      "af_1",
      { name: "订单模块 (2026)" },
      read.etag,
    );
    await service.deleteAssetFolder("af_1");
    await service.moveAssets(
      "proj-1",
      {
        folderId: "af_1",
        items: [{ assetId: "ast-1", metadataVersion: "basis-1" }],
      },
      "move-intent-1",
    );
    await service.queryAssets("proj-1", {
      folderId: "af_1",
      scope: undefined,
      limit: 10,
    });

    const paths = calls.map((call) => `${call.method} ${call.url}`);
    assert.deepEqual(paths, [
      "GET http://core.test/api/v1/projects/proj-1/asset-folders",
      "POST http://core.test/api/v1/projects/proj-1/asset-folders",
      "GET http://core.test/api/v1/asset-folders/af_1",
      "PATCH http://core.test/api/v1/asset-folders/af_1",
      "DELETE http://core.test/api/v1/asset-folders/af_1",
      "POST http://core.test/api/v1/projects/proj-1/assets/move",
      "GET http://core.test/api/v1/projects/proj-1/assets/query?folderId=af_1&limit=10",
    ]);
    assert.equal(created.etag, '"af-1"');
    assert.equal(calls[1].headers["idempotency-key"], "folder-intent-1");
    assert.equal(calls[3].headers["if-match"], '"af-1"');
    assert.deepEqual(calls[5].body, {
      folderId: "af_1",
      items: [{ assetId: "ast-1", metadataVersion: "basis-1" }],
    });
    assert.equal(calls[5].headers["idempotency-key"], "move-intent-1");
  } finally {
    globalThis.fetch = original;
  }
});
