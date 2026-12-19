import { DefaultSpaceService } from "../fixtures/services/spaceServiceFixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readComponent = (rel: string) =>
  fs.readFileSync(path.resolve(__dirname, "../components", rel), "utf8");

test("Space Management: Space list filtering, search and sorting", async () => {
  const service = new DefaultSpaceService();

  // 1. 默认列出 AirPLM 的全部空间
  const allRes = await service.listSpaces("project-airplm");
  assert.equal(allRes.spaces.length, 4);
  assert.equal(allRes.summary.totalSpaces, 4);
  assert.equal(allRes.summary.activeSpaces, 4);
  assert.equal(allRes.summary.archivedSpaces, 0);

  // 2. 按状态过滤 (正常 vs 已归档)
  const activeRes = await service.listSpaces("project-airplm", {
    status: "active",
  });
  assert.equal(activeRes.spaces.length, 4);

  const archivedRes = await service.listSpaces("project-airplm", {
    status: "archived",
  });
  assert.equal(archivedRes.spaces.length, 0);

  // 3. 按受众过滤 (Customer vs Public vs Internal)
  const customerRes = await service.listSpaces("project-airplm", {
    audience: "customer",
  });
  assert.equal(customerRes.spaces.length, 1);
  assert.equal(customerRes.spaces[0].id, "space-user-guide");

  const publicRes = await service.listSpaces("project-airplm", {
    audience: "public",
  });
  assert.equal(publicRes.spaces.length, 1);
  assert.equal(publicRes.spaces[0].id, "space-dev-knowledge");

  // 4. 按搜索词模糊匹配
  const searchRes = await service.listSpaces("project-airplm", {
    search: "运维",
  });
  assert.equal(searchRes.spaces.length, 1);
  assert.equal(searchRes.spaces[0].id, "space-ops-delivery");

  // 5. 排序：按文档规模降序 (128 -> 76 -> 68 -> 52)
  const sortedRes = await service.listSpaces("project-airplm", {
    sort: "docs",
  });
  assert.equal(sortedRes.spaces[0].id, "space-user-guide");
  assert.equal(sortedRes.spaces[1].id, "space-dev-knowledge");
  assert.equal(sortedRes.spaces[2].id, "space-internal-rd");
  assert.equal(sortedRes.spaces[3].id, "space-ops-delivery");
});

test("Space Management: Single-parent unified tree (folders and nested documents without duplication)", async () => {
  const service = new DefaultSpaceService();

  const tree = await service.getSpaceTree("space-user-guide");
  const doc1Node = tree.nodes.find((n) => n.documentId === "doc-1");
  const doc6Node = tree.nodes.find((n) => n.documentId === "doc-6");
  assert.ok(doc1Node, "doc-1 must appear once in tree");
  assert.equal(doc1Node.parentNodeId, "f_identity_perms");
  assert.ok(doc6Node, "doc-6 can live directly under doc-1");
  assert.equal(doc6Node.parentNodeId, "doc-1");

  // Moving doc-1 under f_empty_guide preserves single identity and uses If-Match ETag
  const moved = await service.updateSpaceNode(
    "space-user-guide",
    doc1Node.nodeId,
    { parentNodeId: "f_empty_guide", position: 1 },
    doc1Node.etag,
  );
  assert.equal(moved.parentNodeId, "f_empty_guide");
  assert.notEqual(moved.etag, doc1Node.etag);
});

test("Space Management: Moving node to root vs archiving Document semantic distinction", async () => {
  const service = new DefaultSpaceService();

  const treeBefore = await service.getSpaceTree("space-user-guide");
  const doc1Node = treeBefore.nodes.find((n) => n.documentId === "doc-1")!;

  // Moving doc-1 to space root keeps it as draft without deleting or archiving
  const movedRoot = await service.updateSpaceNode(
    "space-user-guide",
    doc1Node.nodeId,
    { parentNodeId: null },
    doc1Node.etag,
  );
  assert.equal(movedRoot.parentNodeId, null);
  assert.equal(movedRoot.editorialState, "draft");

  // Archiving doc-1 freezes editorialState to archived
  const archivedDoc = await service.archiveDocument("doc-1");
  assert.equal(archivedDoc.editorialState, "archived");
  assert.ok(archivedDoc.revisionText.includes("已归档"));
});

test("Space Management: Tree folders have no ACL, Space Archive write restrictions strictly enforced", async () => {
  const service = new DefaultSpaceService();

  // 1. Folders have no independent ACL: permissions belong to Space/Document
  const spacePerms = await service.getSpacePermissions(
    "project-airplm",
    "space-user-guide",
  );
  assert.ok(spacePerms.mode === "inherit" || spacePerms.mode === "restricted");
  assert.ok(Array.isArray(spacePerms.grants));

  // 2. 空间归档行为与写入限制
  const spaceBefore = await service.getSpace("space-user-guide");
  assert.equal(spaceBefore?.lifecycle, "active");

  const treeBefore = await service.getSpaceTree("space-user-guide");
  const emptyFolder = treeBefore.nodes.find(
    (n) => n.nodeId === "f_empty_guide",
  )!;

  // 归档 space-user-guide
  const archivedSpace = await service.archiveSpace("space-user-guide");
  assert.equal(archivedSpace.lifecycle, "archived");

  // 归档后：修改设置被 409 拒绝
  await assert.rejects(
    async () => {
      await service.updateSpace("space-user-guide", { name: "新名称尝试" });
    },
    { message: /409: 已归档的知识空间禁止修改设置/ },
  );

  // 归档后：新建文件夹被 409 拒绝
  await assert.rejects(
    async () => {
      await service.createSpaceFolder("space-user-guide", {
        name: "新文件夹尝试",
      });
    },
    { message: /409: 已归档的知识空间禁止新建文件夹/ },
  );

  // 归档后：修改目录树结构被 409 拒绝
  await assert.rejects(
    async () => {
      await service.updateSpaceNode(
        "space-user-guide",
        emptyFolder.nodeId,
        { name: "文件夹改名尝试" },
        emptyFolder.etag,
      );
    },
    { message: /409: 已归档的知识空间禁止修改目录树结构/ },
  );

  // 归档后：删除文件夹被 409 拒绝
  await assert.rejects(
    async () => {
      await service.deleteSpaceFolder(
        "space-user-guide",
        emptyFolder.nodeId,
        emptyFolder.etag,
      );
    },
    { message: /409: 已归档的知识空间禁止删除文件夹/ },
  );

  // 归档后：修改权限模式被 409 拒绝
  await assert.rejects(
    async () => {
      await service.updateSpacePermissionMode(
        "project-airplm",
        "space-user-guide",
        "restricted",
      );
    },
    { message: /409: 已归档的知识空间禁止修改权限访问策略/ },
  );

  // 归档后读取仍然保持正常 (不可变历史保留)
  const readableSpace = await service.getSpace("space-user-guide");
  assert.ok(readableSpace);
  assert.equal(readableSpace.lifecycle, "archived");
});

test("Space Management: If-Match ETag concurrency precondition protection", async () => {
  const service = new DefaultSpaceService();

  const space = await service.getSpace("space-dev-knowledge");
  assert.ok(space);
  const currentEtag = space.etag!;

  // 1. 使用不匹配的 ETag 更新空间设置，触发 412
  await assert.rejects(
    async () => {
      await service.updateSpace(
        "space-dev-knowledge",
        { name: "并发冲突改名" },
        'W/"stale-etag-999"',
      );
    },
    { message: /412: 前置条件失败/ },
  );

  // 2. 使用正确的当前 ETag 更新，成功并轮换 ETag
  const updated = await service.updateSpace(
    "space-dev-knowledge",
    { name: "开发者知识中心" },
    currentEtag,
  );
  assert.equal(updated.name, "开发者知识中心");
  assert.notEqual(updated.etag, currentEtag);
});

test("Space Management: Unified tree hierarchy invariants, Folder-under-Document blocking, and empty folder deletion", async () => {
  const service = new DefaultSpaceService();
  const tree = await service.getSpaceTree("space-user-guide");
  const adminFolder = tree.nodes.find((n) => n.nodeId === "f_admin_guide")!;
  const emptyFolder = tree.nodes.find((n) => n.nodeId === "f_empty_guide")!;

  // 1. 节点不能将自身设为父级
  await assert.rejects(async () => {
    await service.updateSpaceNode(
      "space-user-guide",
      adminFolder.nodeId,
      { parentNodeId: adminFolder.nodeId },
      adminFolder.etag,
    );
  }, /422/);

  // 2. 文件夹禁止放入文档节点之下
  await assert.rejects(async () => {
    await service.createSpaceFolder("space-user-guide", {
      name: "非法文件夹",
      parentNodeId: "doc-1",
    });
  }, /422/);

  // 3. 父节点必须同属于一个 Space
  await assert.rejects(async () => {
    await service.createSpaceFolder("space-user-guide", {
      name: "跨空间父级测试",
      parentNodeId: "f_api_auth",
    });
  }, /422/);

  // 4. 正常创建子文件夹并自动计算 1-based position
  const subFolder = await service.createSpaceFolder("space-user-guide", {
    name: "新子文件夹",
    parentNodeId: "f_admin_guide",
  });
  assert.equal(subFolder.parentNodeId, "f_admin_guide");
  assert.ok(subFolder.position >= 1);

  // 5. 非空文件夹禁止删除，空文件夹可删除
  await assert.rejects(async () => {
    await service.deleteSpaceFolder(
      "space-user-guide",
      adminFolder.nodeId,
      adminFolder.etag,
    );
  }, /409/);
  await service.deleteSpaceFolder(
    "space-user-guide",
    emptyFolder.nodeId,
    emptyFolder.etag,
  );
});

test("Space Management: Space permissions mode and direct grants management", async () => {
  const service = new DefaultSpaceService();

  // 1. 切换访问策略模式 (inherit -> restricted)
  const permRes = await service.updateSpacePermissionMode(
    "project-airplm",
    "space-ops-delivery",
    "restricted",
  );
  assert.equal(permRes.mode, "restricted");

  // 2. 添加直接授权
  const newGrant = await service.addSpaceDirectGrant(
    "project-airplm",
    "space-ops-delivery",
    {
      targetId: "user-new",
      targetName: "新运维工程师",
      targetType: "user",
      role: "editor",
      source: "直接授权",
      grantedBy: "李文华",
    },
  );
  assert.ok(newGrant.id);
  assert.equal(newGrant.targetName, "新运维工程师");

  // 3. 移除直接授权
  const perms = await service.getSpacePermissions(
    "project-airplm",
    "space-ops-delivery",
  );
  const found = perms.grants.find((g) => g.id === newGrant.id);
  assert.ok(found);

  const removed = await service.removeSpaceDirectGrant(
    "project-airplm",
    "space-ops-delivery",
    newGrant.id,
  );
  assert.equal(removed, true);

  const permsAfter = await service.getSpacePermissions(
    "project-airplm",
    "space-ops-delivery",
  );
  assert.equal(
    permsAfter.grants.some((g) => g.id === newGrant.id),
    false,
  );
});

test("Space Management: Space coverImageAssetId CRUD and Grid Mode UI wiring", async () => {
  const service = new DefaultSpaceService();

  const created = await service.createSpace("project-airplm", {
    name: "封面测试空间",
    coverImageAssetId: "ast-arch-diagram",
  });
  assert.equal(created.coverImageAssetId, "ast-arch-diagram");

  const updated = await service.updateSpace(
    created.id,
    { coverImageAssetId: "ast-logo" },
    created.etag,
  );
  assert.equal(updated.coverImageAssetId, "ast-logo");

  const cleared = await service.updateSpace(
    created.id,
    { coverImageAssetId: null },
    updated.etag,
  );
  assert.equal(cleared.coverImageAssetId, null);

  const listSrc = readComponent("spaces/SpaceListView.tsx");
  const settingsSrc = readComponent("spaces/SpaceSettingsTab.tsx");
  const createSrc = readComponent("spaces/CreateSpaceModal.tsx");
  const fieldsSrc = readComponent("spaces/SpaceMetadataFields.tsx");

  assert.match(listSrc, /spaces-view-grid-btn/);
  assert.match(listSrc, /spaces-view-list-btn/);
  assert.match(listSrc, /spaces-grid-view/);
  assert.match(listSrc, /aspect-\[210\/297\]/);
  assert.match(listSrc, /<BoundAssetPreview\b/);
  assert.match(listSrc, /s\.coverImageAssetId/);

  assert.match(fieldsSrc, /export function SpaceCoverField/);
  assert.match(fieldsSrc, /space-cover-pick-btn/);
  assert.match(fieldsSrc, /space-cover-clear-btn/);
  assert.match(settingsSrc, /<SpaceCoverField\b/);
  assert.match(createSrc, /<SpaceCoverField\b/);
});

test("Space Management: Space deletion preflight, conflict guard, force unbind, archived deletion, and UI wiring", async () => {
  const service = new DefaultSpaceService();

  // 1. Space bound to active sites blocks non-forced deletion with 409 NODE_IN_USE
  const created = await service.createSpace("project-airplm", {
    name: "可删除测试空间",
    slug: "deletable-space",
    description: "test",
    defaultAudience: "Internal",
  });
  const preflight = await service.getSpaceDeletePreflight(created.id);
  assert.equal(preflight.spaceId, created.id);
  assert.equal(preflight.canForceUnbindSites, true);

  // Stale ETag rejected with 412
  await assert.rejects(
    () =>
      service.deleteSpace(
        created.id,
        { confirm: true, force: false },
        '"stale"',
      ),
    /412/,
  );

  // Missing confirm rejected with 422
  await assert.rejects(
    () =>
      service.deleteSpace(
        created.id,
        { confirm: false as unknown as true, force: false },
        created.etag ?? "",
      ),
    /422/,
  );

  // Archived space can still be deleted
  const archived = await service.archiveSpace(created.id);
  const deleted = await service.deleteSpace(
    archived.id,
    { confirm: true, force: false },
    archived.etag ?? "",
  );
  assert.equal(deleted.spaceId, archived.id);
  assert.equal(await service.getSpace(archived.id), null);

  // Fixture space with active site bindings rejects without force and succeeds with force
  const list = await service.listSpaces("project-airplm");
  const boundSpace = list.spaces.find((s) => (s.sites?.length ?? 0) > 0);
  if (boundSpace) {
    const boundPreflight = await service.getSpaceDeletePreflight(boundSpace.id);
    assert.ok(boundPreflight.activeSiteBindings.length > 0);
    assert.equal(
      boundPreflight.activeSiteBindings[0].bindingKind,
      "site_source_space",
    );
    await assert.rejects(
      () =>
        service.deleteSpace(
          boundSpace.id,
          { confirm: true, force: false },
          boundSpace.etag ?? "",
        ),
      /409/,
    );
    const forced = await service.deleteSpace(
      boundSpace.id,
      { confirm: true, force: true },
      boundSpace.etag ?? "",
    );
    assert.ok(forced.unboundSiteIds.length > 0);
    assert.equal(await service.getSpace(boundSpace.id), null);
  }

  // Component wiring checks
  const listSrc = readComponent("spaces/SpaceListView.tsx");
  const settingsSrc = readComponent("spaces/SpaceSettingsTab.tsx");
  const workspaceSrc = readComponent("spaces/SpaceWorkspaceView.tsx");
  const deleteModalSrc = readComponent("spaces/DeleteSpaceModal.tsx");

  assert.match(deleteModalSrc, /getSpaceDeletePreflight/);
  assert.match(deleteModalSrc, /deleteSpace/);
  assert.match(deleteModalSrc, /delete-space-confirm-input/);
  assert.match(deleteModalSrc, /delete-space-force-unbind/);
  assert.match(deleteModalSrc, /site_source_space/);
  assert.match(settingsSrc, /<DeleteSpaceModal\b/);
  assert.match(settingsSrc, /open-delete-space-btn/);
  assert.match(workspaceSrc, /onSpaceDeleted=/);
  assert.match(listSrc, /<DeleteSpaceModal\b/);
  assert.match(listSrc, /grid-delete-space-/);
  assert.match(listSrc, /list-delete-space-/);
});
