import { test } from "node:test";
import assert from "node:assert/strict";
import { DefaultSpaceService } from "../services/spaceService.ts";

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

test("Space Management: Acceptance Criterion 1 — Single Document Identity across Multiple Collections (No Duplication)", async () => {
  const service = new DefaultSpaceService();

  // 获取用户指南空间内的文档
  const docs = await service.getSpaceDocuments("space-user-guide");
  const doc1 = docs.find((d) => d.id === "doc-1");
  assert.ok(doc1, "doc-1 must exist");

  // doc-1 同时属于 col-admin-guide 与 col-security-compliance
  assert.equal(doc1.collections.length, 2);
  const primary = doc1.collections.find((c) => c.isPrimary);
  const secondary = doc1.collections.find((c) => !c.isPrimary);

  assert.ok(primary, "Primary collection must exist");
  assert.equal(primary.id, "col-admin-guide");
  assert.equal(primary.name, "管理员指南");

  assert.ok(secondary, "Secondary collection must exist");
  assert.equal(secondary.id, "col-security-compliance");
  assert.equal(secondary.name, "安全与合规");

  // 跨集合展示时，doc-1 在两个集合内引用同一个文档 ID，不产生第二份文档实体
  const colAdminDocs = docs.filter((d) =>
    d.collections.some((c) => c.id === "col-admin-guide"),
  );
  const colSecDocs = docs.filter((d) =>
    d.collections.some((c) => c.id === "col-security-compliance"),
  );

  assert.ok(colAdminDocs.some((d) => d.id === "doc-1"));
  assert.ok(colSecDocs.some((d) => d.id === "doc-1"));

  // 切换主集合原子性：将 col-security-compliance 设为主集合
  const updatedDoc = await service.updateDocumentMembership("doc-1", {
    collectionIds: ["col-admin-guide", "col-security-compliance"],
    primaryCollectionId: "col-security-compliance",
  });

  assert.equal(
    updatedDoc.collections.find((c) => c.id === "col-security-compliance")
      ?.isPrimary,
    true,
  );
  assert.equal(
    updatedDoc.collections.find((c) => c.id === "col-admin-guide")?.isPrimary,
    false,
  );

  // 拒绝非法的 primaryCollectionId (不在 collectionIds 列表中的 ID)
  await assert.rejects(
    async () => {
      await service.updateDocumentMembership("doc-1", {
        collectionIds: ["col-admin-guide"],
        primaryCollectionId: "col-non-existent",
      });
    },
    { message: /422/ },
  );
});

test("Space Management: Acceptance Criterion 2 — Removing Membership vs Archiving Document semantic distinction", async () => {
  const service = new DefaultSpaceService();

  // 1. 移除 membership：解除集合归属关系，但保留文档实体
  const docBefore = await service.getSpaceDocuments("space-user-guide");
  const doc1 = docBefore.find((d) => d.id === "doc-1")!;
  assert.equal(doc1.collections.length, 2);

  // 从 col-security-compliance 移除 doc-1
  const afterRemoveCol = await service.updateDocumentMembership("doc-1", {
    collectionIds: ["col-admin-guide"],
    primaryCollectionId: "col-admin-guide",
  });

  assert.equal(afterRemoveCol.collections.length, 1);
  assert.equal(afterRemoveCol.collections[0].id, "col-admin-guide");
  // 文档依然处于草稿编校状态，并未被删除或归档
  assert.equal(afterRemoveCol.editorialState, "draft");

  // 清空所有 membership：文档成为 Space 根节点的直接文档，依然存在
  const rootDoc = await service.updateDocumentMembership("doc-1", {
    collectionIds: [],
    primaryCollectionId: null,
  });
  assert.equal(rootDoc.collections.length, 0);
  assert.equal(rootDoc.editorialState, "draft");

  const allDocs = await service.getSpaceDocuments("space-user-guide");
  assert.ok(
    allDocs.some((d) => d.id === "doc-1"),
    "Document must remain in space after removing all memberships",
  );

  // 2. 归档文档：明确冻结文档编校状态 (editorialState 变为 archived)
  const archivedDoc = await service.archiveDocument("doc-1");
  assert.equal(archivedDoc.editorialState, "archived");
  assert.ok(archivedDoc.revisionText.includes("已归档"));
});

test("Space Management: Acceptance Criterion 3 — Collection has no ACL, Space Archive write restrictions strictly enforced", async () => {
  const service = new DefaultSpaceService();

  // 1. Collection 无独立 ACL：权限属于 Space/Document，Collection 纯用于组织目录
  const spacePerms = await service.getSpacePermissions(
    "project-airplm",
    "space-user-guide",
  );
  assert.ok(spacePerms.mode === "inherit" || spacePerms.mode === "restricted");
  assert.ok(Array.isArray(spacePerms.grants));

  // 2. 空间归档行为与写入限制
  const spaceBefore = await service.getSpace("space-user-guide");
  assert.equal(spaceBefore?.lifecycle, "active");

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

  // 归档后：新建集合被 409 拒绝
  await assert.rejects(
    async () => {
      await service.createCollection("space-user-guide", {
        name: "新集合尝试",
      });
    },
    { message: /409: 已归档的知识空间禁止新建集合/ },
  );

  // 归档后：修改集合结构被 409 拒绝
  await assert.rejects(
    async () => {
      await service.updateCollection("col-admin-guide", {
        name: "集合改名尝试",
      });
    },
    { message: /409: 已归档的知识空间禁止修改集合结构/ },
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

  // 归档后：修改文档集合归属被 409 拒绝
  await assert.rejects(
    async () => {
      await service.updateDocumentMembership("doc-1", {
        collectionIds: [],
        primaryCollectionId: null,
      });
    },
    { message: /409: 已归档的知识空间禁止修改文档集合结构/ },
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

test("Space Management: Collection hierarchy invariants and cycle prevention", async () => {
  const service = new DefaultSpaceService();

  // 1. 集合不能将自身设为父级
  await assert.rejects(
    async () => {
      await service.updateCollection("col-admin-guide", {
        parentId: "col-admin-guide",
      });
    },
    { message: /422: 集合不能将自身设为父级/ },
  );

  // 2. 父级集合必须存在且同属于一个 Space
  await assert.rejects(
    async () => {
      await service.createCollection("space-user-guide", {
        name: "跨空间父级测试",
        parentId: "col-api-auth", // 属于 space-dev-knowledge
      });
    },
    { message: /422: 父级集合不存在或不属于同一知识空间/ },
  );

  // 3. 正常创建子集合并自动计算 1-based position
  const subCol = await service.createCollection("space-user-guide", {
    name: "新子集合",
    parentId: "col-admin-guide",
  });
  assert.equal(subCol.parentId, "col-admin-guide");
  assert.ok(subCol.position && subCol.position >= 1);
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
