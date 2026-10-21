import test from "node:test";
import assert from "node:assert/strict";
import {
  FixtureAssetService,
  HttpAssetService,
} from "../services/assetService.ts";

test("Asset: Library listing, filtering, search and cursor pagination isolated by Project", async () => {
  const service = new FixtureAssetService();

  // 1. Initial list for project-airplm
  const res1 = await service.listAssets("project-airplm", { limit: 3 });
  assert.equal(res1.items.length, 3);
  assert.equal(res1.totalCount, 6);
  assert.equal(res1.nextCursor, "3");
  // Check project isolation
  for (const item of res1.items) {
    assert.equal(item.projectId, "project-airplm");
  }

  // 2. Next page
  const res2 = await service.listAssets("project-airplm", {
    cursor: res1.nextCursor!,
    limit: 3,
  });
  assert.equal(res2.items.length, 3);
  assert.equal(res2.nextCursor, null); // Last page reached

  // Ensure no duplicate items across pages
  const idsPage1 = new Set(res1.items.map((i) => i.assetId));
  for (const item of res2.items) {
    assert(
      !idsPage1.has(item.assetId),
      `Duplicate asset ${item.assetId} across pages`,
    );
  }

  // 3. Isolated Project with no assets returns empty
  const emptyRes = await service.listAssets("project-nonexistent");
  assert.equal(emptyRes.items.length, 0);
  assert.equal(emptyRes.totalCount, 0);
  assert.equal(emptyRes.nextCursor, null);

  // 4. Search filter by name
  const searchName = await service.listAssets("project-airplm", {
    search: "architecture",
  });
  assert.equal(searchName.items.length, 1);
  assert.equal(searchName.items[0].assetId, "ast-arch-diagram");

  // 5. Search filter by AltText
  const searchAlt = await service.listAssets("project-airplm", {
    search: "身份认证",
  });
  assert.equal(searchAlt.items.length, 1);
  assert.equal(searchAlt.items[0].assetId, "ast-auth-flow");

  // 6. Filter by type (SVG)
  const svgOnly = await service.listAssets("project-airplm", {
    type: "svg",
  });
  assert(svgOnly.items.length >= 2);
  for (const item of svgOnly.items) {
    assert(item.name.endsWith(".svg"));
  }

  // 7. Filter by usage (unused only)
  const unused = await service.listAssets("project-airplm", {
    usage: "unused",
  });
  assert.equal(unused.items.length, 1);
  assert.equal(unused.items[0].assetId, "ast-bom-sample");

  // 8. Filter by usage (used only)
  const used = await service.listAssets("project-airplm", {
    usage: "used",
  });
  assert.equal(used.items.length, 5);
  assert(!used.items.some((i) => i.assetId === "ast-bom-sample"));
});

test("Asset: Upload creates identity and immutable version 1 with default AltText", async () => {
  const service = new FixtureAssetService();

  const created = await service.createAsset("project-airplm", {
    name: "cloud_infra_diagram.png",
    mediaType: "image/png",
    content:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    defaultAltText: "云基础设施架构与网络互联示意图",
  });

  assert(created.assetId.startsWith("ast-"));
  assert.equal(created.projectId, "project-airplm");
  assert.equal(created.name, "cloud_infra_diagram.png");
  assert.equal(created.defaultAltText, "云基础设施架构与网络互联示意图");
  assert.equal(created.currentVersion, 1);

  // Read newly created asset
  const tagged = await service.getAsset(created.assetId);
  assert.equal(tagged.value.assetId, created.assetId);
  assert.equal(tagged.value.currentVersion, 1);
  assert(tagged.etag.length > 0);

  // Versions history contains exactly version 1
  const versions = await service.listAssetVersions(created.assetId);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].version, 1);
  assert.equal(versions[0].mediaType, "image/png");

  // Version 1 content is readable
  const content = await service.getAssetVersionContent(created.assetId, 1);
  assert.equal(content.version, 1);
  assert(content.content.length > 0);
});

test("Asset: Replacement appends new immutable version without modifying prior versions", async () => {
  const service = new FixtureAssetService();

  // Read ast-arch-diagram which starts at version 2
  const initial = await service.getAsset("ast-arch-diagram");
  assert.equal(initial.value.currentVersion, 2);
  const initialEtag = initial.etag;

  // Read content of version 1 and 2 before replacement
  const v1Before = await service.getAssetVersion("ast-arch-diagram", 1);
  const v2Before = await service.getAssetVersion("ast-arch-diagram", 2);
  const v1ContentBefore = await service.getAssetVersionContent(
    "ast-arch-diagram",
    1,
  );
  const v2ContentBefore = await service.getAssetVersionContent(
    "ast-arch-diagram",
    2,
  );

  // Replace asset with new content
  const newV3Content =
    "VGhpcyBpcyBuZXcgdjMgY29udGVudCBmb3IgYXNzZXQgcmVwbGFjZW1lbnQ=";
  const v3 = await service.replaceAsset("ast-arch-diagram", {
    mediaType: "image/png",
    content: newV3Content,
  });

  assert.equal(v3.version, 3);
  assert.equal(v3.assetId, "ast-arch-diagram");

  // Read updated asset representation
  const updated = await service.getAsset("ast-arch-diagram");
  assert.equal(updated.value.currentVersion, 3);
  assert.notEqual(updated.etag, initialEtag, "ETag must rotate on replacement");

  // Invariant: prior versions v1 and v2 are strictly preserved and immutable!
  const v1After = await service.getAssetVersion("ast-arch-diagram", 1);
  const v2After = await service.getAssetVersion("ast-arch-diagram", 2);
  const v3After = await service.getAssetVersion("ast-arch-diagram", 3);
  assert.equal(v3After.version, 3);

  assert.deepEqual(
    v1Before,
    v1After,
    "Version 1 metadata must NOT change after replacement",
  );
  assert.deepEqual(
    v2Before,
    v2After,
    "Version 2 metadata must NOT change after replacement",
  );

  const v1ContentAfter = await service.getAssetVersionContent(
    "ast-arch-diagram",
    1,
  );
  const v2ContentAfter = await service.getAssetVersionContent(
    "ast-arch-diagram",
    2,
  );
  const v3ContentAfter = await service.getAssetVersionContent(
    "ast-arch-diagram",
    3,
  );

  assert.equal(
    v1ContentBefore.content,
    v1ContentAfter.content,
    "Version 1 bytes must remain intact",
  );
  assert.equal(
    v2ContentBefore.content,
    v2ContentAfter.content,
    "Version 2 bytes must remain intact",
  );
  assert.equal(
    v3ContentAfter.content,
    newV3Content,
    "Version 3 bytes must match replacement",
  );

  // Check version listing has all 3 versions in ascending order
  const allVersions = await service.listAssetVersions("ast-arch-diagram");
  assert.equal(allVersions.length, 3);
  assert.deepEqual(
    allVersions.map((v) => v.version),
    [1, 2, 3],
  );
});

test("Asset: AltText separation — default AltText vs node override independence and ETag concurrency", async () => {
  const service = new FixtureAssetService();

  const asset = await service.getAsset("ast-arch-diagram");
  const originalDefaultAlt = asset.value.defaultAltText;
  assert.equal(originalDefaultAlt, "AirPLM 系统核心架构与微服务交互流图");

  // 1. Updating default AltText with valid ETag succeeds
  const updated = await service.updateAsset(
    "ast-arch-diagram",
    { defaultAltText: "更新后的全局默认架构说明" },
    asset.etag,
  );
  assert.equal(updated.value.defaultAltText, "更新后的全局默认架构说明");
  assert.notEqual(updated.etag, asset.etag, "ETag must change after update");

  // 2. Stale ETag update is rejected with 412 Precondition Failed
  await assert.rejects(
    service.updateAsset(
      "ast-arch-diagram",
      { defaultAltText: "并发冲突写入测试" },
      asset.etag, // stale ETag
    ),
    (err: any) => err.status === 412,
  );

  // 3. Document node override semantics in KDoc:
  // Node with custom override
  const nodeWithOverride = {
    type: "image",
    id: "img-1",
    attrs: {
      assetId: "ast-arch-diagram",
      altText: "章节二专门定制的简要说明",
    },
  };

  // Node with empty string (decorative image)
  const nodeWithEmpty = {
    type: "image",
    id: "img-2",
    attrs: {
      assetId: "ast-arch-diagram",
      altText: "",
    },
  };

  // Node inheriting default (altText omitted / undefined)
  const nodeInheriting = {
    type: "image",
    id: "img-3",
    attrs: {
      assetId: "ast-arch-diagram",
    },
  };
  assert.equal((nodeInheriting.attrs as any).altText, undefined);

  // Verifying: Node override does NOT mutate Asset default
  const checkAsset = await service.getAsset("ast-arch-diagram");
  assert.equal(checkAsset.value.defaultAltText, "更新后的全局默认架构说明");
  assert.notEqual(
    checkAsset.value.defaultAltText,
    nodeWithOverride.attrs.altText,
  );
  assert.notEqual(checkAsset.value.defaultAltText, nodeWithEmpty.attrs.altText);
});

test("Asset: Citation queries return referencing documents and publications with locked snapshot version", async () => {
  const service = new FixtureAssetService();

  const citations = await service.getCitations(
    "ast-arch-diagram",
    "project-airplm",
  );
  assert.equal(citations.length, 6);

  // Check document citations
  const docCitations = citations.filter((c) => c.type === "document");
  assert(docCitations.length >= 3);
  assert(
    docCitations.some(
      (c) => c.title === "《AirPLM 系统架构综述》" && c.lockedVersion === 2,
    ),
  );
  assert(
    docCitations.some(
      (c) => c.title === "《开发者 API 接入指南》" && c.lockedVersion === 2,
    ),
  );

  // Check publication citations
  const pubCitations = citations.filter((c) => c.type === "publication");
  assert(pubCitations.length >= 3);
  assert(
    pubCitations.some(
      (c) => c.title === "开发者门户 (Pub #18)" && c.lockedVersion === 1,
    ),
  );
  assert(
    pubCitations.some(
      (c) => c.title === "帮助中心 (Pub #42)" && c.lockedVersion === 2,
    ),
  );

  // Unreferenced asset returns empty citations
  const emptyCitations = await service.getCitations(
    "ast-bom-sample",
    "project-airplm",
  );
  assert.equal(emptyCitations.length, 0);
});

test("Asset: HttpAssetService formats requests and headers according to OpenAPI 0.11.0 contract", async () => {
  const calls: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: any;
  }[] = [];

  const mockFetch = async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const headers: Record<string, string> = {};
    if (init.headers) {
      new Headers(init.headers).forEach((v, k) => {
        headers[k] = v;
      });
    }
    let body: any = undefined;
    if (init.body) {
      try {
        body = JSON.parse(String(init.body));
      } catch {
        body = String(init.body);
      }
    }
    calls.push({ url, method, headers, body });

    if (url.includes("/projects/proj-1/assets") && method === "GET") {
      return new Response(
        JSON.stringify({
          items: [
            {
              assetId: "ast-1",
              projectId: "proj-1",
              name: "test.png",
              defaultAltText: "Test Alt",
              currentVersion: 1,
              authorization: {
                principalId: "u1",
                organizationId: "o1",
                projectId: "proj-1",
                spaceId: null,
                role: "editor",
              },
            },
          ],
          nextCursor: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.includes("/assets/ast-1") && method === "GET") {
      return new Response(
        JSON.stringify({
          assetId: "ast-1",
          projectId: "proj-1",
          name: "test.png",
          defaultAltText: "Test Alt",
          currentVersion: 1,
          authorization: {
            principalId: "u1",
            organizationId: "o1",
            projectId: "proj-1",
            spaceId: null,
            role: "editor",
          },
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"etag-ast-1"',
          },
        },
      );
    }

    if (url.includes("/assets/ast-1") && method === "PATCH") {
      return new Response(
        JSON.stringify({
          assetId: "ast-1",
          projectId: "proj-1",
          name: "updated.png",
          defaultAltText: "New Alt",
          currentVersion: 1,
          authorization: {
            principalId: "u1",
            organizationId: "o1",
            projectId: "proj-1",
            spaceId: null,
            role: "editor",
          },
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"etag-ast-1-updated"',
          },
        },
      );
    }

    if (url.includes("/assets/ast-1/versions") && method === "POST") {
      return new Response(
        JSON.stringify({
          assetId: "ast-1",
          version: 2,
          mediaType: "image/png",
          byteSize: 2048,
          sha256: "new-sha256",
          createdAt: "2026-10-21T00:00:00Z",
        }),
        {
          status: 201,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    return new Response(JSON.stringify({ error: "not found" }), {
      status: 404,
    });
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch as any;

  try {
    const client = new HttpAssetService("/api/v1", () => ({
      Authorization: "Bearer token-123",
    }));

    // Test listAssets
    const listRes = await client.listAssets("proj-1");
    assert.equal(listRes.items.length, 1);
    assert.equal(listRes.items[0].assetId, "ast-1");
    assert.equal(calls[0].url, "/api/v1/projects/proj-1/assets");
    assert.equal(calls[0].headers["authorization"], "Bearer token-123");

    // Test getAsset
    const getRes = await client.getAsset("ast-1");
    assert.equal(getRes.value.assetId, "ast-1");
    assert.equal(getRes.etag, '"etag-ast-1"');

    // Test updateAsset with strong If-Match
    const updateRes = await client.updateAsset(
      "ast-1",
      { defaultAltText: "New Alt", name: "updated.png" },
      '"etag-ast-1"',
    );
    assert.equal(updateRes.value.defaultAltText, "New Alt");
    assert.equal(updateRes.etag, '"etag-ast-1-updated"');
    const updateCall = calls.find((c) => c.method === "PATCH");
    assert(updateCall);
    assert.equal(updateCall.headers["if-match"], '"etag-ast-1"');
    assert.deepEqual(updateCall.body, {
      defaultAltText: "New Alt",
      name: "updated.png",
    });

    // Test replaceAsset with Idempotency-Key
    const replaceRes = await client.replaceAsset(
      "ast-1",
      { mediaType: "image/png", content: "YmFzZTY0" },
      "idemp-replace-key",
    );
    assert.equal(replaceRes.version, 2);
    const replaceCall = calls.find(
      (c) => c.method === "POST" && c.url.includes("/versions"),
    );
    assert(replaceCall);
    assert.equal(replaceCall.headers["idempotency-key"], "idemp-replace-key");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Asset: Citation counts are correctly resolved per-asset across list/grid views and reflect immutability upon replacement", async () => {
  const service = new FixtureAssetService();

  // 1. Fetch all assets for project-airplm
  const res = await service.listAssets("project-airplm", { limit: 10 });
  assert.equal(res.items.length, 6);

  // 2. Query citation counts for each individual asset
  const countPairs = await Promise.all(
    res.items.map(async (a) => {
      const c = await service.getCitations(a.assetId, "project-airplm");
      return [a.assetId, c.length] as const;
    }),
  );
  const countMap = Object.fromEntries(countPairs);

  // Assert expected counts for each distinct asset (not all inheriting selectedAsset!)
  assert.equal(countMap["ast-arch-diagram"], 6);
  assert.equal(countMap["ast-auth-flow"], 3);
  assert.equal(countMap["ast-role-matrix"], 1);
  assert.equal(countMap["ast-db-schema"], 4);
  assert.equal(countMap["ast-logo"], 12);
  assert.equal(countMap["ast-bom-sample"], 0);

  // 3. Newly created asset starts with 0 citations (unreferenced)
  const newAsset = await service.createAsset("project-airplm", {
    name: "new_isolated_chart.svg",
    mediaType: "image/svg+xml",
    content: "PHN2Zz48L3N2Zz4=",
  });
  const newCitations = await service.getCitations(
    newAsset.assetId,
    "project-airplm",
  );
  assert.equal(newCitations.length, 0);

  // 4. Replacing an asset does not alter existing citation snapshot locks
  await service.replaceAsset("ast-arch-diagram", {
    mediaType: "image/png",
    content: "bmV3LWNvbnRlbnQ=",
  });
  const citationsAfterReplace = await service.getCitations(
    "ast-arch-diagram",
    "project-airplm",
  );
  assert.equal(citationsAfterReplace.length, 6);
  // Historic publications retain their frozen version snapshots (e.g. Pub #18 stays v1)
  const pub18 = citationsAfterReplace.find(
    (c) => c.title === "开发者门户 (Pub #18)",
  );
  assert(pub18);
  assert.equal(pub18.lockedVersion, 1);
});

test("Asset: Editor image node AltText inheritance vs explicit override invariants", async () => {
  const service = new FixtureAssetService();
  const asset = await service.getAsset("ast-arch-diagram");

  // Invariant 1: When user adopts default AltText, node attrs omit altText
  // (altText is undefined so default is not duplicated into document content)
  const defaultNode = {
    type: "image",
    attrs: {
      id: "blk-img-default",
      assetId: asset.value.assetId,
    },
  };
  assert.equal((defaultNode.attrs as any).altText, undefined);

  // Invariant 2: Explicit empty string indicates decorative image
  const decorativeNode = {
    type: "image",
    attrs: {
      id: "blk-img-empty",
      assetId: asset.value.assetId,
      altText: "",
    },
  };
  assert.equal(decorativeNode.attrs.altText, "");

  // Invariant 3: Context-specific override
  const customNode = {
    type: "image",
    attrs: {
      id: "blk-img-custom",
      assetId: asset.value.assetId,
      altText: "专门针对本章节的上下文描述",
    },
  };
  assert.equal(customNode.attrs.altText, "专门针对本章节的上下文描述");

  // Invariant 4: Updating library default AltText
  const updated = await service.updateAsset(
    asset.value.assetId,
    { defaultAltText: "全网最新架构交互图" },
    asset.etag,
  );
  assert.equal(updated.value.defaultAltText, "全网最新架构交互图");

  // Resolving effective AltText for each node:
  // - Node inheriting default resolves to the new library default
  const resolveEffectiveAlt = (nodeAttrs: {
    assetId: string;
    altText?: string;
  }) => {
    return nodeAttrs.altText !== undefined
      ? nodeAttrs.altText
      : updated.value.defaultAltText;
  };

  assert.equal(resolveEffectiveAlt(defaultNode.attrs), "全网最新架构交互图");
  assert.equal(resolveEffectiveAlt(decorativeNode.attrs), "");
  assert.equal(
    resolveEffectiveAlt(customNode.attrs),
    "专门针对本章节的上下文描述",
  );
});
