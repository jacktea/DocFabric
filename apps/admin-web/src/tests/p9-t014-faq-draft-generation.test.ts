import { FixtureAiCrossEntityService } from "../fixtures/services/aiCrossEntityServiceFixture.ts";
import assert from "node:assert/strict";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  AiCrossEntityError,
  describeCrossEntityAiProblem,
  extractPlainParagraphsFromKdoc,
  HttpAiCrossEntityService,
  parseFaqDraftsResultPayload,
  type CommitAiFaqDraftsResult,
} from "../services/aiCrossEntityService.ts";
import {
  buildCommitFaqDraftsPayload,
  canUseFaqDraftGeneration,
  isFaqDraftJobApplied,
  isFaqDraftJobReopenable,
  MAX_FAQ_SOURCE_DOCUMENTS,
  parseAnswerParagraphs,
  toEditableFaqDraftItems,
  validateEditableFaqDraftItem,
  validateSourceDocumentSelection,
} from "../components/ai/faqDraftGenerationModel.ts";
import type { AiJob } from "../services/aiService.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");

function readAdminSrc(relPath: string): string {
  return documentEditorSource(path.join(adminSrcRoot, relPath));
}

function makeStagedJob(overrides: Partial<AiJob> = {}): AiJob {
  return {
    jobId: "aij_faq_1",
    organizationId: "org_1",
    projectId: "proj_1",
    createdByUserId: "u_1",
    jobType: "generate_faq_drafts",
    status: "succeeded",
    targetKind: "project",
    targetId: "proj_1",
    progressCurrent: 1,
    progressTotal: 1,
    attempts: 1,
    maxAttempts: 3,
    inputPayload: {
      sourceDocumentIds: ["doc_1", "doc_2"],
      locale: "zh-CN",
      basis: "working_copy",
      maxItems: 6,
      defaultCategoryIds: ["fcat_1"],
    },
    resultPayload: {
      items: [
        {
          draftKey: "faq_1",
          question: "如何初始化空间权限？",
          answerKdoc: {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              {
                type: "paragraph",
                id: "p1",
                content: [
                  { type: "text", text: "请先在空间设置中分配编辑者。" },
                ],
              },
            ],
          },
          answerSummary: "请先在空间设置中分配编辑者。",
          suggestedSourceDocumentIds: ["doc_1"],
        },
        {
          draftKey: "faq_2",
          question: "保存草稿会触发发布吗？",
          answerKdoc: {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              {
                type: "paragraph",
                id: "p2",
                content: [{ type: "text", text: "不会自动提审或发布。" }],
              },
            ],
          },
          answerSummary: "不会自动提审或发布。",
          suggestedSourceDocumentIds: ["doc_2"],
        },
      ],
      warnings: [
        {
          code: "source_truncated",
          documentId: "doc_1",
          message: "源文档超出 48,000 字符预算，已截断处理。",
        },
      ],
      sourceDocumentIds: ["doc_1", "doc_2"],
      locale: "zh-CN",
      basis: "working_copy",
      defaultCategoryIds: ["fcat_1"],
      model: "gpt-4o-mini",
    },
    errorCode: null,
    errorMessage: null,
    appliedAt: null,
    createdAt: "2026-12-02T09:00:00Z",
    updatedAt: "2026-12-02T09:00:05Z",
    ...overrides,
  };
}

test("P9-T014 gating hides Document→FAQ generation for viewer, archived project, or disabled AI toggles", () => {
  for (const role of ["administrator", "editor", "reviewer"] as const) {
    assert.equal(
      canUseFaqDraftGeneration({
        projectStatus: "active",
        projectRole: role,
        organizationAiEnabled: true,
        authoringEnabled: true,
      }),
      true,
      `role=${role} should be allowed`,
    );
  }

  assert.equal(
    canUseFaqDraftGeneration({
      projectStatus: "active",
      projectRole: "viewer",
      organizationAiEnabled: true,
      authoringEnabled: true,
      demo: true,
    }),
    false,
  );

  assert.equal(
    canUseFaqDraftGeneration({
      projectStatus: "archived",
      projectRole: "administrator",
      organizationAiEnabled: true,
      authoringEnabled: true,
      demo: true,
    }),
    false,
  );

  assert.equal(
    canUseFaqDraftGeneration({
      projectStatus: "active",
      projectRole: "administrator",
      organizationAiEnabled: false,
      authoringEnabled: true,
    }),
    false,
  );

  assert.equal(
    canUseFaqDraftGeneration({
      projectStatus: "active",
      projectRole: "administrator",
      organizationAiEnabled: true,
      authoringEnabled: false,
    }),
    false,
  );

  assert.equal(
    canUseFaqDraftGeneration({
      projectStatus: "active",
      projectRole: "editor",
      organizationAiEnabled: true,
      authoringEnabled: true,
      writable: false,
    }),
    false,
  );

  assert.equal(
    canUseFaqDraftGeneration({
      projectStatus: "active",
      projectRole: undefined,
      organizationAiEnabled: true,
      authoringEnabled: true,
      demo: false,
    }),
    false,
  );
});

test("P9-T014 enforces 1..5 source document limit in model and DocumentBulkActionBar / modal", () => {
  assert.equal(MAX_FAQ_SOURCE_DOCUMENTS, 5);
  assert.equal(validateSourceDocumentSelection([]).valid, false);
  assert.equal(
    validateSourceDocumentSelection(["d1", "d1", "d2", "d3", "d4", "d5"]).valid,
    true,
  );
  const overLimit = validateSourceDocumentSelection([
    "d1",
    "d2",
    "d3",
    "d4",
    "d5",
    "d6",
  ]);
  assert.equal(overLimit.valid, false);
  assert.match(overLimit.error ?? "", /最多选择 5 篇/);

  const bulkBarSrc = readAdminSrc(
    "components/documents/DocumentBulkActionBar.tsx",
  );
  assert.match(bulkBarSrc, /canGenerateFaq && onGenerateFaq/);
  assert.match(bulkBarSrc, /documents\.length > MAX_FAQ_SOURCE_DOCUMENTS/);
  assert.match(bulkBarSrc, /data-testid="bulk-ai-generate-faq-btn"/);
  assert.match(bulkBarSrc, /data-testid="bulk-ai-faq-limit-hint"/);
  assert.match(bulkBarSrc, /单次最多选择 \{MAX_FAQ_SOURCE_DOCUMENTS\} 篇文档/);

  const modalSrc = readAdminSrc("components/ai/GenerateFaqDraftsModal.tsx");
  assert.match(modalSrc, /selectedDocIds\.length >= MAX_FAQ_SOURCE_DOCUMENTS/);
  assert.match(modalSrc, /data-testid="faq-gen-max-docs-alert"/);
});

test("P9-T014 preview editing, category/audience adjustment, linkSourceDocuments switch & validation", () => {
  const job = makeStagedJob();
  const staged = parseFaqDraftsResultPayload(job.resultPayload);
  assert.ok(staged);
  assert.equal(staged.items.length, 2);
  assert.equal(staged.warnings[0]?.code, "source_truncated");
  assert.equal(isFaqDraftJobReopenable(job), true);
  assert.equal(isFaqDraftJobApplied(job), false);

  const editable = toEditableFaqDraftItems(
    staged,
    ["fcat_fallback"],
    new Set(["fcat_1", "fcat_2"]),
  );
  assert.equal(editable.length, 2);
  assert.deepEqual(editable[0].categoryIds, ["fcat_1"]);
  assert.equal(editable[0].audience, "Public");
  assert.equal(editable[0].selected, true);

  editable[0].question = "如何在空间内初始化编辑者权限？";
  editable[0].answerText =
    "第一段：进入空间权限页。\n\n第二段：添加成员为编辑者。";
  editable[0].answerEdited = true;
  editable[0].audience = "Internal";
  editable[0].categoryIds = ["fcat_1", "fcat_2"];
  editable[1].selected = false;

  assert.equal(validateEditableFaqDraftItem(editable[0]).valid, true);
  assert.deepEqual(parseAnswerParagraphs(editable[0].answerText), [
    "第一段：进入空间权限页。",
    "第二段：添加成员为编辑者。",
  ]);

  const invalidItem = { ...editable[0], question: "   " };
  assert.equal(validateEditableFaqDraftItem(invalidItem).valid, false);
  assert.match(
    validateEditableFaqDraftItem(invalidItem).questionError ?? "",
    /不能为空/,
  );

  const commitTrue = buildCommitFaqDraftsPayload(editable, true);
  assert.equal(commitTrue.linkSourceDocuments, true);
  assert.equal(commitTrue.items.length, 1);
  assert.equal(commitTrue.items[0].draftKey, "faq_1");
  assert.equal(commitTrue.items[0].question, "如何在空间内初始化编辑者权限？");
  assert.deepEqual(commitTrue.items[0].answerParagraphs, [
    "第一段：进入空间权限页。",
    "第二段：添加成员为编辑者。",
  ]);
  assert.equal(commitTrue.items[0].answerKdoc, undefined);
  assert.equal(commitTrue.items[0].audience, "Internal");
  assert.deepEqual(commitTrue.items[0].categoryIds, ["fcat_1", "fcat_2"]);

  editable[1].selected = true;
  const commitFalse = buildCommitFaqDraftsPayload(editable, false);
  assert.equal(commitFalse.linkSourceDocuments, false);
  assert.equal(commitFalse.items.length, 2);
  assert.ok(commitFalse.items[1].answerKdoc);
  assert.equal(commitFalse.items[1].answerParagraphs, undefined);

  const appliedJob = makeStagedJob({ appliedAt: "2026-12-02T09:05:00Z" });
  assert.equal(isFaqDraftJobReopenable(appliedJob), false);
  assert.equal(isFaqDraftJobApplied(appliedJob), true);
});

test("P9-T014 FixtureAiCrossEntityService simulates queued → running → succeeded, cancel, and 409 AI_JOB_ALREADY_APPLIED", async () => {
  const svc = new FixtureAiCrossEntityService({ seedPendingJob: false });

  svc.setRole("viewer");
  await assert.rejects(
    () =>
      svc.generateProjectFaqDrafts(
        "project-airplm",
        {
          sourceDocumentIds: ["doc-1"],
          locale: "zh-CN",
          basis: "working_copy",
          maxItems: 4,
        },
        "idem-key-viewer-0001",
      ),
    (err: unknown) =>
      err instanceof AiCrossEntityError &&
      err.status === 403 &&
      err.code === "FORBIDDEN",
  );

  svc.setRole("editor");
  svc.setAiEnabled(false, true);
  await assert.rejects(
    () =>
      svc.generateProjectFaqDrafts(
        "project-airplm",
        {
          sourceDocumentIds: ["doc-1"],
          locale: "zh-CN",
          basis: "working_copy",
          maxItems: 4,
        },
        "idem-key-disabled-001",
      ),
    (err: unknown) =>
      err instanceof AiCrossEntityError &&
      err.status === 403 &&
      err.code === "AI_FEATURE_DISABLED",
  );

  svc.setAiEnabled(true, true);
  svc.setArchived(true);
  await assert.rejects(
    () =>
      svc.generateProjectFaqDrafts(
        "project-airplm",
        {
          sourceDocumentIds: ["doc-1"],
          locale: "zh-CN",
          basis: "working_copy",
          maxItems: 4,
        },
        "idem-key-archived-001",
      ),
    (err: unknown) =>
      err instanceof AiCrossEntityError &&
      err.status === 409 &&
      err.code === "ARCHIVED",
  );

  svc.setArchived(false);

  const queued = await svc.generateProjectFaqDrafts(
    "project-airplm",
    {
      sourceDocumentIds: ["doc-1", "doc-2", "doc-3"],
      locale: "zh-CN",
      basis: "working_copy",
      maxItems: 4,
    },
    "idem-key-enqueue-0001",
  );
  assert.equal(queued.status, "queued");

  const replayed = await svc.generateProjectFaqDrafts(
    "project-airplm",
    {
      sourceDocumentIds: ["doc-1", "doc-2", "doc-3"],
      locale: "zh-CN",
      basis: "working_copy",
      maxItems: 4,
    },
    "idem-key-enqueue-0001",
  );
  assert.equal(replayed.jobId, queued.jobId);

  await assert.rejects(
    () =>
      svc.generateProjectFaqDrafts(
        "project-airplm",
        {
          sourceDocumentIds: ["doc-1"],
          locale: "zh-CN",
          basis: "working_copy",
          maxItems: 4,
        },
        "idem-key-enqueue-0001",
      ),
    (err: unknown) =>
      err instanceof AiCrossEntityError &&
      err.status === 409 &&
      err.code === "IDEMPOTENCY_KEY_REUSED",
  );

  const poll1 = await svc.getAiJob(queued.jobId);
  assert.equal(poll1.status, "running");
  const poll2 = await svc.getAiJob(queued.jobId);
  assert.equal(poll2.status, "succeeded");
  assert.equal(poll2.appliedAt, null);

  const staged = parseFaqDraftsResultPayload(poll2.resultPayload);
  assert.ok(staged);
  assert.equal(staged.warnings.length, 1);
  assert.equal(staged.warnings[0]?.code, "source_truncated");
  assert.ok(
    extractPlainParagraphsFromKdoc(staged.items[0].answerKdoc).length > 0,
  );

  const committed = await svc.commitAiFaqDraftsJob(
    queued.jobId,
    {
      items: [
        {
          draftKey: staged.items[0].draftKey,
          question: "编辑后的 FAQ 问题",
          answerParagraphs: ["编辑后的第一段回答。"],
          audience: "Internal",
          categoryIds: ["cat-1"],
        },
      ],
      linkSourceDocuments: true,
    },
    "idem-key-commit-00001",
  );
  assert.equal(committed.items.length, 1);
  assert.equal(committed.items[0].editorialState, "draft");

  await assert.rejects(
    () =>
      svc.commitAiFaqDraftsJob(
        queued.jobId,
        {
          items: [
            {
              draftKey: staged.items[0].draftKey,
              question: "再次提交",
              answerParagraphs: ["再次提交"],
            },
          ],
          linkSourceDocuments: true,
        },
        "idem-key-commit-00002",
      ),
    (err: unknown) =>
      err instanceof AiCrossEntityError &&
      err.status === 409 &&
      err.code === "AI_JOB_ALREADY_APPLIED" &&
      /已提交采纳/.test(err.message),
  );

  const jobToCancel = await svc.generateProjectFaqDrafts(
    "project-airplm",
    {
      sourceDocumentIds: ["doc-1"],
      locale: "zh-CN",
      basis: "working_copy",
      maxItems: 2,
    },
    "idem-key-enqueue-0002",
  );
  const cancelled = await svc.cancelAiJob(jobToCancel.jobId);
  assert.equal(cancelled.status, "cancelled");
});

test("P9-T014 HttpAiCrossEntityService wires endpoints, headers, and 403/409/422/503 problem mapping", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; method: string; idemKey?: string }> = [];
  let mode: "ok" | "409" | "422" | "503" = "ok";

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    requests.push({
      url: req.url,
      method: req.method,
      idemKey: req.headers.get("Idempotency-Key") ?? undefined,
    });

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
    if (mode === "422") {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:ai-source-scope-invalid",
          title: "Scope invalid",
          status: 422,
          code: "AI_SOURCE_SCOPE_INVALID",
          traceId: "tr-422",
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

    if (req.url.endsWith("/projects/prj_1/ai/generate-faq-drafts")) {
      return new Response(JSON.stringify(makeStagedJob({ status: "queued" })), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    }
    if (req.url.endsWith("/ai/jobs/aij_faq_1/commit-faq-drafts")) {
      const result: CommitAiFaqDraftsResult = {
        jobId: "aij_faq_1",
        items: [
          {
            faqId: "faq_new_1",
            locale: "zh-CN",
            question: "Q1",
            audience: "Public",
            editorialState: "draft",
            workingCopyVersion: "wc_1",
          },
        ],
      };
      return new Response(JSON.stringify(result), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify(makeStagedJob()), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const svc = new HttpAiCrossEntityService("https://core.example/api/v1");
    const job = await svc.generateProjectFaqDrafts(
      "prj_1",
      {
        sourceDocumentIds: ["d1"],
        locale: "zh-CN",
        basis: "working_copy",
        maxItems: 6,
      },
      "idem-http-test-0001",
    );
    assert.equal(job.jobId, "aij_faq_1");
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].idemKey, "idem-http-test-0001");

    const committed = await svc.commitAiFaqDraftsJob(
      "aij_faq_1",
      {
        items: [
          {
            draftKey: "faq_1",
            question: "Q1",
            answerParagraphs: ["A1"],
          },
        ],
        linkSourceDocuments: true,
      },
      "idem-http-commit-001",
    );
    assert.equal(committed.items[0].faqId, "faq_new_1");
    assert.equal(requests[1].idemKey, "idem-http-commit-001");

    mode = "409";
    await assert.rejects(
      () =>
        svc.commitAiFaqDraftsJob(
          "aij_faq_1",
          { items: [], linkSourceDocuments: true },
          "idem-http-commit-002",
        ),
      (err: unknown) =>
        err instanceof AiCrossEntityError &&
        err.status === 409 &&
        err.code === "AI_JOB_ALREADY_APPLIED",
    );

    mode = "422";
    await assert.rejects(
      () =>
        svc.generateProjectFaqDrafts(
          "prj_1",
          {
            sourceDocumentIds: ["d_invalid"],
            locale: "zh-CN",
            basis: "working_copy",
            maxItems: 6,
          },
          "idem-http-test-0002",
        ),
      (err: unknown) =>
        err instanceof AiCrossEntityError &&
        err.status === 422 &&
        err.code === "AI_SOURCE_SCOPE_INVALID" &&
        /不可用或无权访问/.test(err.message),
    );

    mode = "503";
    await assert.rejects(
      () => svc.getAiJob("aij_faq_1"),
      (err: unknown) =>
        err instanceof AiCrossEntityError &&
        err.status === 503 &&
        err.code === "AI_UNAVAILABLE",
    );

    assert.match(
      describeCrossEntityAiProblem(403, {
        type: "urn:docfabric:problem:ai-feature-disabled",
        title: "Disabled",
        status: 403,
        code: "AI_FEATURE_DISABLED",
        traceId: "t1",
      }),
      /未开启 AI 写作功能开关/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P9-T014 UI entry points, GenerateFaqDraftsModal Esc/focus restoration, and 409 handling invariants", () => {
  const modalSrc = readAdminSrc("components/ai/GenerateFaqDraftsModal.tsx");
  const bannerSrc = readAdminSrc("components/ai/FaqAiJobsBanner.tsx");
  const docEditorSrc = readAdminSrc("components/editor/DocumentEditor.tsx");
  const docMgmtSrc = readAdminSrc(
    "components/documents/DocumentManagementView.tsx",
  );
  const bulkBarSrc = readAdminSrc(
    "components/documents/DocumentBulkActionBar.tsx",
  );
  const faqMgmtSrc = readAdminSrc("components/faqs/FaqManagementView.tsx");
  const projSettingsAiSrc = readAdminSrc(
    "components/settings/ProjectAiSettingsSection.tsx",
  );
  const modalDialogSrc = readAdminSrc("components/patterns/ModalDialog.tsx");
  const focusRestorerSrc = readAdminSrc(
    "components/patterns/OverlayFocusRestorer.tsx",
  );

  assert.match(modalSrc, /<ModalDialog\b/);
  assert.match(modalSrc, /fallbackFocusRef=\{fallbackFocusRef\}/);
  assert.match(modalSrc, /fallbackFocusElement=\{fallbackFocusElement\}/);
  assert.match(modalSrc, /onClose=\{onClose\}/);
  assert.match(modalDialogSrc, /onEscapeKeyDown/);
  assert.match(modalDialogSrc, /<OverlayFocusRestorer/);
  assert.match(focusRestorerSrc, /fallbackElement\s*\?\?\s*fallbackFocusRef/);

  assert.match(modalSrc, /AI_JOB_ALREADY_APPLIED/);
  assert.match(modalSrc, /faq-gen-409-alert/);
  assert.match(modalSrc, /data-testid="faq-gen-link-sources-switch"/);
  assert.match(modalSrc, /data-testid="faq-gen-already-applied-badge"/);
  assert.doesNotMatch(modalSrc, /autoSubmit|autoPublish|submitForReview/i);

  assert.match(bannerSrc, /isFaqDraftJobReopenable/);
  assert.match(bannerSrc, /isFaqDraftJobApplied/);
  assert.match(bannerSrc, /继续预览并提交/);
  assert.match(bannerSrc, /已采纳/);

  assert.match(docEditorSrc, /ai-generate-faq-btn/);
  assert.match(docEditorSrc, /editor-more-generate-faq-item/);
  assert.match(docEditorSrc, /aiMenuTriggerRef/);
  assert.match(docEditorSrc, /moreMenuTriggerRef/);
  assert.match(docEditorSrc, /<GenerateFaqDraftsModal\b/);

  assert.match(docMgmtSrc, /canUseFaqDraftGeneration/);
  assert.match(docMgmtSrc, /faqGenTriggerRef/);
  assert.match(docMgmtSrc, /<GenerateFaqDraftsModal\b/);
  assert.match(bulkBarSrc, /bulk-ai-generate-faq-btn/);
  assert.match(bulkBarSrc, /bulk-ai-faq-limit-hint/);

  assert.match(faqMgmtSrc, /canUseFaqDraftGeneration/);
  assert.match(faqMgmtSrc, /faq-ai-generate-btn/);
  assert.match(faqMgmtSrc, /FaqAiJobsBanner/);
  assert.match(faqMgmtSrc, /<GenerateFaqDraftsModal\b/);
  assert.match(projSettingsAiSrc, /FaqAiJobsBanner/);
  assert.match(projSettingsAiSrc, /<GenerateFaqDraftsModal\b/);
});
