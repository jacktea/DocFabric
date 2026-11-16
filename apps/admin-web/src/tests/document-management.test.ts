import test from "node:test";
import assert from "node:assert/strict";
import {
  adaptCoreDocumentToItem,
  DefaultDocumentService,
} from "../services/documentService.ts";
import type {
  CoreDocument,
  CoreSpaceIdentity,
  CoreCollection,
} from "../services/coreApiTypes.ts";

test("Document Management: Single row per Document Identity (no duplication by locale or collection)", () => {
  const mockSpaces: CoreSpaceIdentity[] = [
    {
      spaceId: "space-1",
      projectId: "proj-1",
      name: "用户空间",
      lifecycle: "active",
      authorization: {
        principalId: "user-1",
        organizationId: "org-1",
        projectId: "proj-1",
        spaceId: "space-1",
        role: "administrator",
      },
    },
  ];

  const mockCollections: CoreCollection[] = [
    {
      collectionId: "col-1",
      spaceId: "space-1",
      projectId: "proj-1",
      parentId: null,
      name: "快速指南",
    },
    {
      collectionId: "col-2",
      spaceId: "space-1",
      projectId: "proj-1",
      parentId: null,
      name: "高级进阶",
    },
  ];

  // 1 篇拥有 3 种语言变体、归属于 2 个 Collection 的文档
  const coreDoc: CoreDocument = {
    documentId: "doc-1001",
    projectId: "proj-1",
    spaceId: "space-1",
    ownerUserId: "user-1",
    membership: {
      collectionIds: ["col-1", "col-2"],
      primaryCollectionId: "col-1",
    },
    variants: [
      {
        locale: "zh-CN",
        title: "身份与权限配置",
        editorialState: "approved",
        approvedRevision: 10,
        reviewRevision: null,
        audience: "Customer",
        applicableProductVersionIds: ["v3.0"],
      },
      {
        locale: "en-US",
        title: "Identity & RBAC Configuration",
        editorialState: "approved",
        approvedRevision: 10,
        reviewRevision: null,
        audience: "Customer",
        applicableProductVersionIds: ["v3.0"],
      },
      {
        locale: "ja-JP",
        title: "認証と権限設定",
        editorialState: "draft",
        approvedRevision: null,
        reviewRevision: null,
        audience: "Customer",
        applicableProductVersionIds: ["v3.0"],
      },
    ],
    authorization: {
      principalId: "user-1",
      organizationId: "org-1",
      projectId: "proj-1",
      spaceId: "space-1",
      role: "administrator",
    },
  };

  const item = adaptCoreDocumentToItem(coreDoc, mockSpaces, mockCollections);

  // 不变量验证：单行一标识
  assert.equal(item.id, "doc-1001");
  assert.equal(item.spaceId, "space-1");
  assert.equal(item.spaceName, "用户空间");

  // 多 Collection membership 聚合验证与 Primary 标识
  assert.equal(item.collections.length, 2);
  const primaryCol = item.collections.find((c) => c.isPrimary);
  assert.ok(primaryCol, "Must have exactly one primary collection");
  assert.equal(primaryCol?.id, "col-1");
  assert.equal(primaryCol?.name, "快速指南");
  const secondaryCol = item.collections.find((c) => !c.isPrimary);
  assert.equal(secondaryCol?.id, "col-2");
  assert.equal(secondaryCol?.name, "高级进阶");

  // 多语言变体聚合验证 (同一行包含多 locale，不拆分行)
  assert.deepEqual(item.locales, ["zh-CN", "en-US", "ja-JP"]);
  assert.equal(item.variants.length, 3);
});

test("Document Management: Strict editorial states and 'published' prohibition", async () => {
  const service = new DefaultDocumentService();

  // 1. 合法的四种编校状态筛选
  for (const validState of [
    "draft",
    "in_review",
    "approved",
    "archived",
  ] as const) {
    const res = await service.listDocuments("project-airplm", {
      editorialState: validState,
    });
    assert.ok(Array.isArray(res.documents));
    for (const d of res.documents) {
      assert.equal(
        d.editorialState,
        validState,
        `Document state must match filtered state ${validState}`,
      );
    }
  }

  // 2. 严格禁止全局 published 状态
  await assert.rejects(
    async () => {
      await service.listDocuments("project-airplm", {
        editorialState: "published" as any,
      });
    },
    /published.*prohibited|INVALID_EDITORIAL_STATE/,
    "Must strictly reject 'published' as editorial state",
  );
});

test("Document Management: Collection filter strictly requires Space filter", async () => {
  const service = new DefaultDocumentService();

  // 1. 未指定 spaceId 却传入 collectionId：必须拒绝 (匹配 OpenAPI 422 与 ADR-014)
  await assert.rejects(
    async () => {
      await service.listDocuments("project-airplm", {
        spaceId: "all",
        collectionId: "col-admin-guide",
      });
    },
    /collectionId filter requires a specific spaceId/,
    "Should reject collection filter when spaceId is 'all' or omitted",
  );

  // 2. 指定了合法 spaceId 后，传入 collectionId 成功过滤
  const res = await service.listDocuments("project-airplm", {
    spaceId: "space-user-guide",
    collectionId: "col-admin-guide",
  });
  assert.ok(res.documents.length > 0);
  for (const doc of res.documents) {
    assert.equal(doc.spaceId, "space-user-guide");
    assert.ok(
      doc.collections.some((c) => c.id === "col-admin-guide"),
      "Document must belong to the filtered collection",
    );
  }
});

test("Document Management: Multi-dimensional search, filter and state matrix counts", async () => {
  const service = new DefaultDocumentService();

  // 1. 态势统计计数
  const allRes = await service.listDocuments("project-airplm");
  assert.equal(allRes.summary.total, 8);
  assert.equal(allRes.summary.draft, 2); // doc-1, doc-6
  assert.equal(allRes.summary.inReview, 1); // doc-3
  assert.equal(allRes.summary.approved, 4); // doc-2, doc-4, doc-5, doc-8
  assert.equal(allRes.summary.archived, 1); // doc-7

  // 2. 搜索词匹配 (标题/摘要/负责人)
  const searchRes = await service.listDocuments("project-airplm", {
    search: "SAML",
  });
  assert.equal(searchRes.documents.length, 1);
  assert.equal(searchRes.documents[0].id, "doc-2");

  // 3. 搜索无结果 (空结果状态机覆盖)
  const emptyRes = await service.listDocuments("project-airplm", {
    search: "Non_Existent_Document_Title_12345",
  });
  assert.equal(emptyRes.documents.length, 0);
  // 全局总览指标不受临时搜索过滤影响
  assert.equal(emptyRes.summary.total, 8);

  // 4. Space 根节点文档存在性 (无 Collection 的文档)
  const rootDoc = allRes.documents.find((d) => d.id === "doc-8");
  assert.ok(rootDoc, "Root document without collections must exist");
  assert.equal(rootDoc?.collections.length, 0);
  assert.equal(rootDoc?.spaceName, "用户指南");
});

test("Document Management: Create document rules (owning space required, collection optional, draft only)", async () => {
  const service = new DefaultDocumentService();

  // 1. 缺少 spaceId 校验失败
  await assert.rejects(
    async () => {
      await service.createDocument({
        projectId: "project-airplm",
        spaceId: "",
        title: "新文档",
        locale: "zh-CN",
        audience: "customer",
      });
    },
    /spaceId is required/,
    "Should reject document creation without owning spaceId",
  );

  // 2. 缺少标题校验失败
  await assert.rejects(
    async () => {
      await service.createDocument({
        projectId: "project-airplm",
        spaceId: "space-user-guide",
        title: "   ",
        locale: "zh-CN",
        audience: "customer",
      });
    },
    /title cannot be empty/,
    "Should reject document creation with blank title",
  );

  // 3. 成功创建位于 Space 根节点（未选集合）
  const rootCreated = await service.createDocument({
    projectId: "project-airplm",
    spaceId: "space-user-guide",
    title: "根节点新文档",
    locale: "zh-CN",
    audience: "customer",
  });
  assert.equal(rootCreated.title, "根节点新文档");
  assert.equal(rootCreated.spaceId, "space-user-guide");
  assert.equal(rootCreated.editorialState, "draft");
  assert.equal(
    rootCreated.approvedRevision,
    null,
    "Creation does not create an approved Revision",
  );
  assert.equal(
    rootCreated.collections.length,
    0,
    "No collection selected means Space root",
  );

  // 4. 成功创建并挂载到 Collection
  const colCreated = await service.createDocument({
    projectId: "project-airplm",
    spaceId: "space-user-guide",
    title: "集合挂载文档",
    locale: "zh-CN",
    audience: "partner",
    collectionIds: ["col-admin-guide"],
    primaryCollectionId: "col-admin-guide",
  });
  assert.equal(colCreated.collections.length, 1);
  assert.equal(colCreated.collections[0].id, "col-admin-guide");
  assert.equal(colCreated.collections[0].isPrimary, true);
});
