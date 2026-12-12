import { FixtureAiCrossEntityService } from "../fixtures/services/aiCrossEntityServiceFixture.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  AiCrossEntityError,
  describeCrossEntityAiProblem,
  HttpAiCrossEntityService,
  parseApiGuideResultPayload,
  type CommitAiApiGuideResult,
} from "../services/aiCrossEntityService.ts";
import type { AiJob } from "../services/aiService.ts";
import type { ApiDefinitionContract } from "../services/apiContractTypes.ts";
import {
  buildCommitApiGuidePayload,
  buildGenerateApiGuidePayload,
  buildGuideParentOptions,
  canUseApiGuideGeneration,
  extractSelectableContractOperations,
  filterContractOperations,
  filterEditableActiveSpaces,
  isApiGuideJobApplied,
  isApiGuideJobReopenable,
  MAX_GUIDE_OPERATIONS,
  resolveApiRefFromContract,
  validateGuideCommitInput,
  validateGuideOperationSelection,
} from "../components/ai/apiGuideGenerationModel.ts";
import type { SpaceItem, SpaceTreeNodeItem } from "../types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

function makeContract(): ApiDefinitionContract {
  return {
    apiDefinitionId: "api-airplm-contract",
    revision: 2,
    apiVersion: "2.1.0",
    openapiVersion: "3.1.0",
    tags: [{ name: "pets", description: "宠物管理", operationCount: 2 }],
    operations: [
      {
        method: "get",
        path: "/pets",
        operationId: "listPets",
        summary: "列出宠物",
        description: null,
        deprecated: false,
        tags: ["pets"],
        parameters: [],
        requestBody: null,
        responses: [],
        security: null,
        securityExplicit: false,
      },
      {
        method: "post",
        path: "/pets",
        operationId: "createPet",
        summary: "创建宠物",
        description: null,
        deprecated: false,
        tags: ["pets", "admin"],
        parameters: [],
        requestBody: null,
        responses: [],
        security: null,
        securityExplicit: false,
      },
      {
        method: "get",
        path: "/admin",
        operationId: "adminInfo",
        summary: "管理信息",
        description: null,
        deprecated: true,
        tags: ["admin"],
        parameters: [],
        requestBody: null,
        responses: [],
        security: null,
        securityExplicit: false,
      },
      {
        method: "get",
        path: "/no-op-id",
        operationId: null,
        summary: "无 operationId 端点",
        description: null,
        deprecated: false,
        tags: [],
        parameters: [],
        requestBody: null,
        responses: [],
        security: null,
        securityExplicit: false,
      },
    ],
    schemas: [],
    securitySchemes: [],
    security: [],
    servers: [],
    unresolvedReferences: [],
  };
}

function makeStagedGuideJob(overrides: Partial<AiJob> = {}): AiJob {
  return {
    jobId: "aij_guide_1",
    organizationId: "org_1",
    projectId: "proj_1",
    createdByUserId: "u_1",
    jobType: "generate_api_guide",
    status: "succeeded",
    targetKind: "api_definition_revision",
    targetId: "api-airplm-contract",
    progressCurrent: 1,
    progressTotal: 1,
    attempts: 1,
    maxAttempts: 3,
    inputPayload: {
      revision: 2,
      targetSpaceId: "spc_dev",
      parentNodeId: null,
      locale: "zh-CN",
      operationIds: ["listPets", "createPet"],
      guideStyle: "quickstart",
    },
    resultPayload: {
      apiDefinitionId: "api-airplm-contract",
      sourceRevision: 2,
      targetSpaceId: "spc_dev",
      parentNodeId: null,
      locale: "zh-CN",
      guideStyle: "quickstart",
      title: "AirPLM Public API 快速入门",
      suggestedSlug: "airplm-public-api-quickstart",
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "heading",
            id: "h_1",
            attrs: { level: 2 },
            content: [{ type: "text", text: "快速开始" }],
          },
          {
            type: "apiRef",
            id: "api_1",
            attrs: {
              apiDefinitionId: "api-airplm-contract",
              operationId: "listPets",
            },
          },
        ],
      },
      warnings: [
        {
          code: "contract_truncated",
          message: "契约超出 48,000 字符总预算，已按操作边界截断。",
        },
        {
          code: "invalid_api_ref_stripped",
          message: "已剥离非法 apiRef 引用 inventedOp。",
        },
      ],
      referencedOperationIds: ["listPets"],
      model: "gpt-4o-mini",
    },
    errorCode: null,
    errorMessage: null,
    appliedAt: null,
    createdAt: "2026-12-02T10:00:00Z",
    updatedAt: "2026-12-02T10:00:05Z",
    ...overrides,
  };
}

test("P9-T015 gating requires valid Revision, org/project AI toggles, non-archived Project/API, non-viewer, and >=1 editable active Space", () => {
  const validRevision = {
    revision: 2,
    apiVersion: "2.1.0",
    openapiVersion: "3.1.0",
    sourceFormat: "yaml" as const,
    validationState: "valid" as const,
    importedBy: "u_1",
    createdAt: "2026-12-01T00:00:00Z",
  };

  for (const role of ["administrator", "editor", "reviewer"] as const) {
    assert.equal(
      canUseApiGuideGeneration({
        projectStatus: "active",
        projectRole: role,
        definitionLifecycle: "active",
        latestRevision: validRevision,
        organizationAiEnabled: true,
        authoringEnabled: true,
        editableSpaceCount: 1,
      }),
      true,
      `role=${role} should pass gating`,
    );
  }

  // viewer 隐藏
  assert.equal(
    canUseApiGuideGeneration({
      projectStatus: "active",
      projectRole: "viewer",
      definitionLifecycle: "active",
      latestRevision: validRevision,
      organizationAiEnabled: true,
      authoringEnabled: true,
      editableSpaceCount: 2,
      demo: true,
    }),
    false,
  );

  // 无有效 Revision 或 invalid Revision 隐藏
  assert.equal(
    canUseApiGuideGeneration({
      projectStatus: "active",
      projectRole: "administrator",
      definitionLifecycle: "active",
      latestRevision: null,
      organizationAiEnabled: true,
      authoringEnabled: true,
      editableSpaceCount: 1,
    }),
    false,
  );
  assert.equal(
    canUseApiGuideGeneration({
      projectStatus: "active",
      projectRole: "administrator",
      definitionLifecycle: "active",
      latestRevision: { ...validRevision, validationState: "invalid" },
      organizationAiEnabled: true,
      authoringEnabled: true,
      editableSpaceCount: 1,
    }),
    false,
  );

  // 项目归档 / API 归档 / AI 开关关闭 / 无可写未归档空间均隐藏
  assert.equal(
    canUseApiGuideGeneration({
      projectStatus: "archived",
      projectRole: "administrator",
      definitionLifecycle: "active",
      latestRevision: validRevision,
      organizationAiEnabled: true,
      authoringEnabled: true,
      editableSpaceCount: 1,
    }),
    false,
  );
  assert.equal(
    canUseApiGuideGeneration({
      projectStatus: "active",
      projectRole: "administrator",
      definitionLifecycle: "archived",
      latestRevision: validRevision,
      organizationAiEnabled: true,
      authoringEnabled: true,
      editableSpaceCount: 1,
    }),
    false,
  );
  assert.equal(
    canUseApiGuideGeneration({
      projectStatus: "active",
      projectRole: "administrator",
      definitionLifecycle: "active",
      latestRevision: validRevision,
      organizationAiEnabled: false,
      authoringEnabled: true,
      editableSpaceCount: 1,
    }),
    false,
  );
  assert.equal(
    canUseApiGuideGeneration({
      projectStatus: "active",
      projectRole: "administrator",
      definitionLifecycle: "active",
      latestRevision: validRevision,
      organizationAiEnabled: true,
      authoringEnabled: false,
      editableSpaceCount: 1,
    }),
    false,
  );
  assert.equal(
    canUseApiGuideGeneration({
      projectStatus: "active",
      projectRole: "administrator",
      definitionLifecycle: "active",
      latestRevision: validRevision,
      organizationAiEnabled: true,
      authoringEnabled: true,
      editableSpaceCount: 0,
    }),
    false,
  );

  // filterEditableActiveSpaces 只保留未归档且非 viewer 的 Space
  const spaces: SpaceItem[] = [
    {
      id: "spc_active_edit",
      projectId: "p1",
      name: "可写活跃空间",
      lifecycle: "active",
      role: "editor",
    },
    {
      id: "spc_active_viewer",
      projectId: "p1",
      name: "只读活跃空间",
      lifecycle: "active",
      role: "viewer",
    },
    {
      id: "spc_archived_admin",
      projectId: "p1",
      name: "已归档管理空间",
      lifecycle: "archived",
      role: "administrator",
    },
  ];
  const editable = filterEditableActiveSpaces(spaces);
  assert.deepEqual(
    editable.map((s) => s.id),
    ["spc_active_edit"],
  );
});

test("P9-T015 filters operations, enforces 1..30 operation limit, builds parent tree options, and resolves apiRef metadata", () => {
  assert.equal(MAX_GUIDE_OPERATIONS, 30);
  const contract = makeContract();
  const selectable = extractSelectableContractOperations(contract);
  assert.deepEqual(
    selectable.map((op) => op.operationId),
    ["listPets", "createPet", "adminInfo"],
  );

  assert.deepEqual(
    filterContractOperations(selectable, "post").map((o) => o.operationId),
    ["createPet"],
  );
  assert.deepEqual(
    filterContractOperations(selectable, "listpets").map((o) => o.operationId),
    ["listPets"],
  );
  assert.deepEqual(
    filterContractOperations(selectable, "/admin").map((o) => o.operationId),
    ["adminInfo"],
  );

  assert.equal(validateGuideOperationSelection([]).valid, true);
  assert.equal(validateGuideOperationSelection([]).mode, "auto");

  const thirty = Array.from({ length: 30 }, (_, i) => `op_${i + 1}`);
  assert.equal(validateGuideOperationSelection(thirty).valid, true);
  assert.equal(validateGuideOperationSelection(thirty).mode, "subset");

  const thirtyOne = [...thirty, "op_31"];
  const over = validateGuideOperationSelection(thirtyOne);
  assert.equal(over.valid, false);
  assert.match(over.error ?? "", /最多选择 30 个操作/);

  const enqueueBody = buildGenerateApiGuidePayload({
    targetSpaceId: "spc_dev",
    parentNodeId: null,
    locale: "zh-CN",
    operationIds: ["listPets", "listPets", "createPet"],
    guideStyle: "integration",
    guidance: "补充鉴权说明",
  });
  assert.deepEqual(enqueueBody.operationIds, ["listPets", "createPet"]);
  assert.equal(enqueueBody.guideStyle, "integration");

  const treeNodes: SpaceTreeNodeItem[] = [
    {
      nodeId: "fld_1",
      kind: "folder",
      parentNodeId: null,
      position: 1,
      etag: '"f1"',
      name: "入门教程",
      slug: "getting-started",
      documentId: null,
      ownerUserId: null,
      displayTitle: null,
      missingRequestedLocale: false,
      editorialState: null,
      variants: [],
    },
    {
      nodeId: "doc_1",
      kind: "document",
      parentNodeId: "fld_1",
      position: 1,
      etag: '"d1"',
      name: null,
      slug: "intro",
      documentId: "doc_1",
      ownerUserId: null,
      displayTitle: "概览",
      missingRequestedLocale: false,
      editorialState: "draft",
      variants: [],
    },
  ];
  const parentOptions = buildGuideParentOptions(treeNodes);
  assert.deepEqual(
    parentOptions.map((p) => ({
      nodeId: p.nodeId,
      depth: p.depth,
      kind: p.kind,
    })),
    [
      { nodeId: "fld_1", depth: 1, kind: "folder" },
      { nodeId: "doc_1", depth: 2, kind: "document" },
    ],
  );

  const resolvedApiRef = resolveApiRefFromContract(
    contract,
    "api-airplm-contract",
    "listPets",
    "AirPLM Public API",
  );
  assert.deepEqual(resolvedApiRef, {
    apiDefinitionId: "api-airplm-contract",
    operationId: "listPets",
    method: "get",
    path: "/pets",
    summary: "列出宠物",
    apiName: "AirPLM Public API",
  });
  assert.equal(
    resolveApiRefFromContract(contract, "api-airplm-contract", "invented"),
    null,
  );
});

test("P9-T015 parses staged guide payload with contract_truncated/invalid_api_ref_stripped warnings and builds commit payload", () => {
  const job = makeStagedGuideJob();
  const staged = parseApiGuideResultPayload(job.resultPayload);
  assert.ok(staged);
  assert.equal(staged.sourceRevision, 2);
  assert.equal(staged.warnings.length, 2);
  assert.equal(staged.warnings[0]?.code, "contract_truncated");
  assert.equal(staged.warnings[1]?.code, "invalid_api_ref_stripped");
  assert.equal(isApiGuideJobReopenable(job), true);
  assert.equal(isApiGuideJobApplied(job), false);

  assert.equal(
    validateGuideCommitInput({
      title: "   ",
      slug: "ok-slug",
      targetSpaceId: "spc_dev",
    }).valid,
    false,
  );
  assert.equal(
    validateGuideCommitInput({
      title: "有效标题",
      slug: "INVALID SLUG",
      targetSpaceId: "spc_dev",
    }).valid,
    false,
  );
  assert.equal(
    validateGuideCommitInput({
      title: "有效标题",
      slug: "",
      targetSpaceId: "spc_dev",
    }).valid,
    true,
  );

  const commitReq = buildCommitApiGuidePayload({
    title: "定制指南标题",
    slug: "custom-guide-slug",
    audience: "Partner",
    targetSpaceId: "spc_dev",
    parentNodeId: "fld_1",
    staged,
  });
  assert.equal(commitReq.title, "定制指南标题");
  assert.equal(commitReq.slug, "custom-guide-slug");
  assert.equal(commitReq.audience, "Partner");
  assert.equal(commitReq.targetSpaceId, "spc_dev");
  assert.equal(commitReq.parentNodeId, "fld_1");
  assert.ok(commitReq.body);

  const applied = makeStagedGuideJob({ appliedAt: "2026-12-02T10:10:00Z" });
  assert.equal(isApiGuideJobReopenable(applied), false);
  assert.equal(isApiGuideJobApplied(applied), true);
});

test("P9-T015 FixtureAiCrossEntityService simulates generate_api_guide lifecycle, slug_taken 422, 409 AI_JOB_ALREADY_APPLIED, and cancel", async () => {
  const svc = new FixtureAiCrossEntityService({ seedPendingJob: true });

  const listed = await svc.listProjectAiJobs("project-airplm", {
    jobType: "generate_api_guide",
  });
  assert.ok(
    listed.items.some((j) => j.jobId === "aij-fixture-guide-pending-1"),
  );

  svc.setNextGenerationOutcome("both_warnings");
  const queued = await svc.generateApiDefinitionGuide(
    "api-airplm-contract",
    2,
    {
      targetSpaceId: "space-dev-knowledge",
      parentNodeId: null,
      locale: "zh-CN",
      operationIds: ["listPets", "createPet"],
      guideStyle: "quickstart",
    },
    "idem-guide-enq-0001",
  );
  assert.equal(queued.status, "queued");
  assert.equal(queued.jobType, "generate_api_guide");

  const replayed = await svc.generateApiDefinitionGuide(
    "api-airplm-contract",
    2,
    {
      targetSpaceId: "space-dev-knowledge",
      parentNodeId: null,
      locale: "zh-CN",
      operationIds: ["listPets", "createPet"],
      guideStyle: "quickstart",
    },
    "idem-guide-enq-0001",
  );
  assert.equal(replayed.jobId, queued.jobId);

  const poll1 = await svc.getAiJob(queued.jobId);
  assert.equal(poll1.status, "running");
  const poll2 = await svc.getAiJob(queued.jobId);
  assert.equal(poll2.status, "succeeded");
  assert.equal(poll2.appliedAt, null);

  const staged = parseApiGuideResultPayload(poll2.resultPayload);
  assert.ok(staged);
  assert.equal(staged.warnings[0]?.code, "contract_truncated");
  assert.equal(staged.warnings[1]?.code, "invalid_api_ref_stripped");

  // slug_taken 422 冲突
  await assert.rejects(
    () =>
      svc.commitAiApiGuideJob(
        queued.jobId,
        {
          title: "快速入门指南",
          slug: "taken-slug",
          audience: "Public",
          targetSpaceId: "space-dev-knowledge",
          parentNodeId: null,
        },
        "idem-guide-slug-0001",
      ),
    (err: unknown) =>
      err instanceof AiCrossEntityError &&
      err.status === 422 &&
      err.code === "VALIDATION_FAILED" &&
      /slug_taken/.test(err.message),
  );

  // 正常提交创建文档草稿
  const committed = await svc.commitAiApiGuideJob(
    queued.jobId,
    {
      title: "快速入门指南",
      slug: "api-pets-quickstart",
      audience: "Public",
      targetSpaceId: "space-dev-knowledge",
      parentNodeId: null,
    },
    "idem-guide-commit-001",
  );
  assert.equal(committed.spaceId, "space-dev-knowledge");
  assert.equal(committed.slug, "api-pets-quickstart");
  assert.ok(committed.documentId.startsWith("doc-ai-guide-"));

  // 重复提交使用新 Idempotency-Key -> 409 AI_JOB_ALREADY_APPLIED
  await assert.rejects(
    () =>
      svc.commitAiApiGuideJob(
        queued.jobId,
        {
          title: "重复提交",
          audience: "Public",
          targetSpaceId: "space-dev-knowledge",
        },
        "idem-guide-commit-002",
      ),
    (err: unknown) =>
      err instanceof AiCrossEntityError &&
      err.status === 409 &&
      err.code === "AI_JOB_ALREADY_APPLIED" &&
      /已提交采纳/.test(err.message),
  );

  // 取消运行中任务
  const jobToCancel = await svc.generateApiDefinitionGuide(
    "api-airplm-contract",
    2,
    {
      targetSpaceId: "space-dev-knowledge",
      locale: "zh-CN",
      guideStyle: "integration",
    },
    "idem-guide-cancel-001",
  );
  const cancelled = await svc.cancelAiJob(jobToCancel.jobId);
  assert.equal(cancelled.status, "cancelled");
});

test("P9-T015 HttpAiCrossEntityService wires generateApiDefinitionGuide/commitAiApiGuideJob and 403/409/422(slug_taken)/503 mappings", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; method: string; idemKey?: string }> = [];
  let mode: "ok" | "403" | "409" | "slug_taken" | "503" = "ok";

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    requests.push({
      url: req.url,
      method: req.method,
      idemKey: req.headers.get("Idempotency-Key") ?? undefined,
    });

    if (mode === "403") {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:ai-feature-disabled",
          title: "Disabled",
          status: 403,
          code: "AI_FEATURE_DISABLED",
          traceId: "tr-403",
        }),
        {
          status: 403,
          headers: { "content-type": "application/problem+json" },
        },
      );
    }
    if (mode === "409") {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:ai-job-already-applied",
          title: "Already applied",
          status: 409,
          code: "AI_JOB_ALREADY_APPLIED",
          traceId: "tr-409",
        }),
        {
          status: 409,
          headers: { "content-type": "application/problem+json" },
        },
      );
    }
    if (mode === "slug_taken") {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:validation-failed",
          title: "Validation failed",
          status: 422,
          code: "VALIDATION_FAILED",
          traceId: "tr-422-slug",
          errors: [{ pointer: "/slug", code: "slug_taken" }],
        }),
        {
          status: 422,
          headers: { "content-type": "application/problem+json" },
        },
      );
    }
    if (mode === "503") {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:ai-unavailable",
          title: "Unavailable",
          status: 503,
          code: "AI_UNAVAILABLE",
          traceId: "tr-503",
        }),
        {
          status: 503,
          headers: { "content-type": "application/problem+json" },
        },
      );
    }

    if (
      req.url.endsWith("/api-definitions/api_1/revisions/2/ai/generate-guide")
    ) {
      return new Response(
        JSON.stringify(makeStagedGuideJob({ status: "queued" })),
        {
          status: 202,
          headers: { "content-type": "application/json" },
        },
      );
    }
    if (req.url.endsWith("/ai/jobs/aij_guide_1/commit-api-guide")) {
      const result: CommitAiApiGuideResult = {
        jobId: "aij_guide_1",
        documentId: "doc_new_guide_1",
        spaceId: "spc_dev",
        locale: "zh-CN",
        title: "快速入门",
        slug: "quickstart",
        audience: "Public",
        parentNodeId: null,
        nodeId: "doc_new_guide_1",
        position: 1,
        workingCopyVersion: "wc_guide_1",
      };
      return new Response(JSON.stringify(result), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify(makeStagedGuideJob()), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const svc = new HttpAiCrossEntityService("https://core.example/api/v1");
    const job = await svc.generateApiDefinitionGuide(
      "api_1",
      2,
      {
        targetSpaceId: "spc_dev",
        locale: "zh-CN",
        guideStyle: "quickstart",
        operationIds: ["listPets"],
      },
      "idem-http-guide-0001",
    );
    assert.equal(job.jobId, "aij_guide_1");
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].idemKey, "idem-http-guide-0001");

    const committed = await svc.commitAiApiGuideJob(
      "aij_guide_1",
      {
        title: "快速入门",
        slug: "quickstart",
        audience: "Public",
        targetSpaceId: "spc_dev",
      },
      "idem-http-guide-commit-001",
    );
    assert.equal(committed.documentId, "doc_new_guide_1");
    assert.equal(requests[1].idemKey, "idem-http-guide-commit-001");

    mode = "slug_taken";
    await assert.rejects(
      () =>
        svc.commitAiApiGuideJob(
          "aij_guide_1",
          { title: "快速入门", slug: "taken-slug" },
          "idem-http-guide-commit-002",
        ),
      (err: unknown) =>
        err instanceof AiCrossEntityError &&
        err.status === 422 &&
        err.code === "VALIDATION_FAILED" &&
        /slug_taken/.test(err.message),
    );

    mode = "409";
    await assert.rejects(
      () =>
        svc.commitAiApiGuideJob(
          "aij_guide_1",
          { title: "快速入门" },
          "idem-http-guide-commit-003",
        ),
      (err: unknown) =>
        err instanceof AiCrossEntityError &&
        err.status === 409 &&
        err.code === "AI_JOB_ALREADY_APPLIED",
    );

    mode = "403";
    await assert.rejects(
      () =>
        svc.generateApiDefinitionGuide(
          "api_1",
          2,
          {
            targetSpaceId: "spc_dev",
            locale: "zh-CN",
            guideStyle: "quickstart",
          },
          "idem-http-guide-0002",
        ),
      (err: unknown) =>
        err instanceof AiCrossEntityError &&
        err.status === 403 &&
        err.code === "AI_FEATURE_DISABLED",
    );

    mode = "503";
    await assert.rejects(
      () => svc.getAiJob("aij_guide_1"),
      (err: unknown) =>
        err instanceof AiCrossEntityError &&
        err.status === 503 &&
        err.code === "AI_UNAVAILABLE",
    );

    assert.match(
      describeCrossEntityAiProblem(422, {
        type: "urn:docfabric:problem:validation-failed",
        title: "Validation failed",
        status: 422,
        code: "VALIDATION_FAILED",
        traceId: "t-op",
        errors: [{ pointer: "/operationIds", code: "invalid" }],
      }),
      /1–30/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P9-T015 UI wiring, Esc focus restoration, warnings, KdocEditor preview, 409 guard, and zero auto-publish invariants", () => {
  const modalSrc = readAdminSrc("components/ai/GenerateApiGuideModal.tsx");
  const bannerSrc = readAdminSrc("components/ai/ApiGuideAiJobsBanner.tsx");
  const apiDetailSrc = readAdminSrc(
    "components/api/ApiDefinitionDetailView.tsx",
  );
  const projAiSettingsSrc = readAdminSrc(
    "components/settings/ProjectAiSettingsSection.tsx",
  );
  const modalDialogSrc = readAdminSrc("components/patterns/ModalDialog.tsx");
  const focusRestorerSrc = readAdminSrc(
    "components/patterns/OverlayFocusRestorer.tsx",
  );

  // Esc 关闭与焦点恢复
  assert.match(modalSrc, /<ModalDialog\b/);
  assert.match(modalSrc, /fallbackFocusRef=\{fallbackFocusRef\}/);
  assert.match(modalSrc, /fallbackFocusElement=\{fallbackFocusElement\}/);
  assert.match(modalSrc, /onClose=\{handleClose\}/);
  assert.match(modalDialogSrc, /onEscapeKeyDown/);
  assert.match(modalDialogSrc, /<OverlayFocusRestorer/);
  assert.match(focusRestorerSrc, /fallbackElement\s*\?\?\s*fallbackFocusRef/);

  // 三步流程、告警条、KdocEditor 预览（含 apiRef）、409 防护与 slug_taken
  assert.match(modalSrc, /guide-gen-step-configure/);
  assert.match(modalSrc, /guide-gen-step-progress/);
  assert.match(modalSrc, /guide-gen-step-preview/);
  assert.match(modalSrc, /guide-gen-max-ops-alert/);
  assert.match(modalSrc, /guide-gen-warnings-banner/);
  assert.match(modalSrc, /contract_truncated/);
  assert.match(modalSrc, /invalid_api_ref_stripped/);
  assert.match(modalSrc, /<KdocEditor\b/);
  assert.match(modalSrc, /apiRefs:\s*\{/);
  assert.match(modalSrc, /AI_JOB_ALREADY_APPLIED/);
  assert.match(modalSrc, /guide-gen-409-alert/);
  assert.match(modalSrc, /guide-gen-already-applied-badge/);
  assert.match(modalSrc, /slug_taken/);
  assert.match(modalSrc, /guide-gen-slug-error/);
  assert.match(modalSrc, /创建为文档草稿/);
  assert.doesNotMatch(modalSrc, /autoSubmit|autoPublish|submitForReview/i);

  // 任务列表重开（ApiGuideAiJobsBanner & ProjectAiSettingsSection & ApiDefinitionDetailView）
  assert.match(bannerSrc, /isApiGuideJobReopenable/);
  assert.match(bannerSrc, /isApiGuideJobApplied/);
  assert.match(bannerSrc, /继续预览并提交/);
  assert.match(bannerSrc, /已采纳/);

  assert.match(apiDetailSrc, /canUseApiGuideGeneration/);
  assert.match(apiDetailSrc, /api-detail-generate-guide-btn/);
  assert.match(apiDetailSrc, /generateGuideTriggerRef/);
  assert.match(apiDetailSrc, /<ApiGuideAiJobsBanner\b/);
  assert.match(apiDetailSrc, /<GenerateApiGuideModal\b/);
  assert.match(apiDetailSrc, /buildSpaceDocHash/);

  assert.match(projAiSettingsSrc, /<ApiGuideAiJobsBanner\b/);
  assert.match(projAiSettingsSrc, /<GenerateApiGuideModal\b/);
  assert.match(projAiSettingsSrc, /buildSpaceDocHash/);
});
