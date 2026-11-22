import test from "node:test";
import assert from "node:assert/strict";
import {
  adaptCoreDocumentToItem,
  DefaultDocumentService,
} from "../services/documentService.ts";
import type {
  CoreDocument,
  CoreSpaceIdentity,
} from "../services/coreApiTypes.ts";

test("Document Management: Single row per Document Identity (no duplication by locale)", () => {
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

  // 1 篇拥有 3 种语言变体、位于单父级路径的文档
  const coreDoc: CoreDocument = {
    documentId: "doc-1001",
    projectId: "proj-1",
    spaceId: "space-1",
    ownerUserId: "user-1",
    parentNodeId: "f_quick_guide",
    position: 1,
    ancestorPath: [
      {
        nodeId: "f_quick_guide",
        kind: "folder",
        title: "快速指南",
        slug: "quick-guide",
      },
    ],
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

  const item = adaptCoreDocumentToItem(coreDoc, mockSpaces);

  // 不变量验证：单行一标识 + 单父级目录路径
  assert.equal(item.id, "doc-1001");
  assert.equal(item.spaceId, "space-1");
  assert.equal(item.spaceName, "用户空间");
  assert.equal(item.parentNodeId, "f_quick_guide");
  assert.equal(item.position, 1);
  assert.deepEqual(
    item.ancestorPath.map((a) => a.title),
    ["快速指南"],
  );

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

test("Document Management: Subtree filter strictly requires Space filter", async () => {
  const service = new DefaultDocumentService();

  // 1. 未指定 spaceId 却传入 subtreeRootNodeId：必须拒绝 (匹配 OpenAPI 422 与 ADR-056)
  await assert.rejects(
    async () => {
      await service.listDocuments("project-airplm", {
        spaceId: "all",
        subtreeRootNodeId: "f_admin_guide",
      });
    },
    /subtreeRootNodeId filter requires a specific spaceId/,
    "Should reject subtree filter when spaceId is 'all' or omitted",
  );

  // 2. 指定了合法 spaceId 后，传入 subtreeRootNodeId 成功过滤子树
  const res = await service.listDocuments("project-airplm", {
    spaceId: "space-user-guide",
    subtreeRootNodeId: "f_admin_guide",
  });
  assert.ok(res.documents.length > 0);
  for (const doc of res.documents) {
    assert.equal(doc.spaceId, "space-user-guide");
    assert.ok(
      doc.parentNodeId === "f_admin_guide" ||
        doc.ancestorPath.some((a) => a.nodeId === "f_admin_guide"),
      "Document must reside inside filtered subtree",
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

  // 4. Space 根节点文档存在性 (无父节点的文档)
  const rootDoc = allRes.documents.find((d) => d.id === "doc-8");
  assert.ok(rootDoc, "Root document without parentNodeId must exist");
  assert.equal(rootDoc?.parentNodeId, null);
  assert.equal(rootDoc?.ancestorPath.length, 0);
  assert.equal(rootDoc?.spaceName, "用户指南");
});

test("Document Management: Create document rules (owning space required, parentNodeId optional, draft only)", async () => {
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

  // 3. 成功创建位于 Space 根节点（未选父节点）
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
    rootCreated.parentNodeId,
    null,
    "No parentNodeId selected means Space root",
  );

  // 4. 成功创建并挂载到指定文件夹节点
  const nestedCreated = await service.createDocument({
    projectId: "project-airplm",
    spaceId: "space-user-guide",
    title: "文件夹下新文档",
    locale: "zh-CN",
    audience: "partner",
    parentNodeId: "f_admin_guide",
  });
  assert.equal(nestedCreated.parentNodeId, "f_admin_guide");
  assert.equal(nestedCreated.ancestorPath[0]?.nodeId, "f_admin_guide");
});
