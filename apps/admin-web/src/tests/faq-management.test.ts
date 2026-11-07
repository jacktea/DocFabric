// P5-T003 FAQ 管理与结构化编辑的纯逻辑/服务行为测试（无 DOM）。
// 覆盖：列表派生（faqRows/stats/filters/分类排序）、受限块集合 schema、
// fixture 服务的保存冲突与编校状态机、分类归档解除关联、关联文档掩码。

import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import {
  faqRows,
  faqStatusStats,
  filterFaqRows,
  sortCategoriesForDisplay,
  splitCategoriesByLifecycle,
} from "../components/faqs/faqList.ts";
import {
  FAQ_STATE_LABELS,
  FixtureFaqService,
  faqConflictOf,
  faqHttpError,
  faqVariantOf,
  idempotencyKey,
  type CoreFaq,
} from "../services/faqService.ts";
import { createFaqEditorExtensions } from "@docfabric/kdoc-editor/core";

const authorization = {
  principalId: "user-admin",
  organizationId: "org-demo",
  projectId: "project-airplm",
  spaceId: null,
  role: "administrator" as const,
};

const paragraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  id,
  content: [{ type: "text" as const, text }],
});

const makeFaq = (overrides: Partial<CoreFaq> = {}): CoreFaq => ({
  faqId: "faq-1",
  projectId: "project-airplm",
  locales: ["zh-CN"],
  authorization,
  ...overrides,
});

test("faqRows: 按显示语言取变体摘要；缺失语言诚实降级为 null", () => {
  const faq = makeFaq({
    locales: ["zh-CN", "en-US"],
    categories: [{ categoryId: "cat-1", name: "登录与认证", sortOrder: 10 }],
    variants: [
      {
        locale: "zh-CN",
        question: "如何配置企业 SSO？",
        editorialState: "approved",
        approvedRevision: 3,
        reviewRevision: null,
        audience: "Customer",
        applicableProductVersionIds: ["ver-1"],
      },
      {
        locale: "en-US",
        question: "How to configure SSO?",
        editorialState: "in_review",
        approvedRevision: 1,
        reviewRevision: 2,
      },
    ],
  });
  const zhRows = faqRows([faq], "zh-CN");
  assert.equal(zhRows.length, 1);
  assert.equal(zhRows[0].variant?.question, "如何配置企业 SSO？");
  assert.equal(zhRows[0].variant?.editorialState, "approved");
  assert.deepEqual(zhRows[0].otherLocales, ["en-US"]);
  const enRows = faqRows([faq], "en-US");
  assert.equal(enRows[0].variant?.editorialState, "in_review");
  assert.equal(enRows[0].variant?.reviewRevision, 2);
  // variants 未提供（旧续页快照）→ 行降级为 null，不伪造问题文案
  const legacy = makeFaq({ locales: ["zh-CN"] });
  const legacyRows = faqRows([legacy], "zh-CN");
  assert.equal(legacyRows[0].variant, null);
});

test("faqStatusStats: 四态计数 + 未分类 + 状态未提供", () => {
  const rows = faqRows(
    [
      makeFaq({
        faqId: "a",
        categories: [],
        variants: [
          {
            locale: "zh-CN",
            question: "q1",
            editorialState: "draft",
            approvedRevision: null,
            reviewRevision: null,
          },
        ],
      }),
      makeFaq({
        faqId: "b",
        categories: [{ categoryId: "cat-1", name: "c", sortOrder: 0 }],
        variants: [
          {
            locale: "zh-CN",
            question: "q2",
            editorialState: "in_review",
            approvedRevision: null,
            reviewRevision: 2,
          },
        ],
      }),
      makeFaq({
        faqId: "c",
        variants: [
          {
            locale: "zh-CN",
            question: "q3",
            editorialState: "approved",
            approvedRevision: 1,
            reviewRevision: null,
          },
        ],
      }),
      makeFaq({ faqId: "d" }),
    ],
    "zh-CN",
  );
  const stats = faqStatusStats(rows);
  assert.equal(stats.total, 4);
  assert.equal(stats.draft, 1);
  assert.equal(stats.in_review, 1);
  assert.equal(stats.approved, 1);
  assert.equal(stats.archived, 0);
  // a（显式空分类）+ c/d（旧快照无 categories 字段）都视为未分类
  assert.equal(stats.uncategorized, 3);
  assert.equal(stats.stateUnavailable, 1);
});

test("filterFaqRows: 搜索/状态/受众/语言客户端派生", () => {
  const faqs = [
    makeFaq({
      faqId: "faq-sso",
      locales: ["zh-CN", "en-US"],
      variants: [
        {
          locale: "zh-CN",
          question: "如何配置企业 SSO？",
          editorialState: "approved",
          approvedRevision: 3,
          reviewRevision: null,
          audience: "Customer",
        },
      ],
    }),
    makeFaq({
      faqId: "faq-pdf",
      locales: ["zh-CN"],
      variants: [
        {
          locale: "zh-CN",
          question: "如何导出 PDF？",
          editorialState: "archived",
          approvedRevision: 2,
          reviewRevision: null,
          audience: "Partner",
        },
      ],
    }),
  ];
  const rows = faqRows(faqs, "zh-CN");
  assert.equal(filterFaqRows(rows, { search: "sso" }).length, 1);
  assert.equal(
    filterFaqRows(rows, { status: "archived" })[0]?.faqId,
    "faq-pdf",
  );
  assert.equal(
    filterFaqRows(rows, { audience: "Customer" })[0]?.faqId,
    "faq-sso",
  );
  assert.equal(filterFaqRows(rows, { locale: "en-US" })[0]?.faqId, "faq-sso");
  assert.equal(filterFaqRows(rows, { status: "draft" }).length, 0);
});

test("分类展示顺序：客户端按 (sortOrder, name, categoryId) 排（契约按 categoryId 升序返回）", () => {
  const categories = sortCategoriesForDisplay([
    {
      categoryId: "cat-c",
      projectId: "p",
      name: "Security",
      sortOrder: 20,
      lifecycle: "active",
      authorization,
    },
    {
      categoryId: "cat-a",
      projectId: "p",
      name: "Unsorted",
      sortOrder: 30,
      lifecycle: "active",
      authorization,
    },
    {
      categoryId: "cat-b",
      projectId: "p",
      name: "Import",
      sortOrder: 20,
      lifecycle: "active",
      authorization,
    },
  ]);
  assert.deepEqual(
    categories.map((c) => c.categoryId),
    ["cat-b", "cat-c", "cat-a"],
  );
  const { active, archived } = splitCategoriesByLifecycle([
    ...categories,
    {
      categoryId: "cat-z",
      projectId: "p",
      name: "旧分类",
      sortOrder: 0,
      lifecycle: "archived",
      authorization,
    },
  ]);
  assert.equal(active.length, 3);
  assert.equal(archived.length, 1);
});

test("FAQ 受限块集合：无表格/标题/任务/steps/tabs/details/horizontalRule/mention，含 callout/documentRef/代码块", () => {
  const schema = getSchema(createFaqEditorExtensions());
  const forbidden = [
    "heading",
    "table",
    "tableRow",
    "tableCell",
    "tableHeader",
    "taskList",
    "taskItem",
    "steps",
    "step",
    "tabs",
    "tab",
    "details",
    "horizontalRule",
    "mention",
    "snippetRef",
    "attachment",
    "apiRef",
    "embed",
  ];
  for (const name of forbidden) {
    assert.equal(schema.nodes[name], undefined, `FAQ 答案不应有 ${name} 节点`);
  }
  for (const name of [
    "paragraph",
    "blockquote",
    "bulletList",
    "orderedList",
    "listItem",
    "callout",
    "codeBlock",
    "image",
    "documentRef",
    "hardBreak",
  ]) {
    assert.ok(schema.nodes[name], `FAQ 答案应有 ${name} 节点`);
  }
  for (const name of [
    "bold",
    "italic",
    "underline",
    "strike",
    "code",
    "link",
    "highlight",
    "textStyle",
  ]) {
    assert.ok(schema.marks[name], `FAQ 答案应保留 ${name} mark`);
  }
});

test("fixture 保存冲突：陈旧 If-Match → 412 + FaqConflict 上下文；批准基线漂移 → 409", async () => {
  const service = new FixtureFaqService();
  const draft = await service.getFaqWorkingCopy("faq-sso-config", "zh-CN");
  // 陈旧 ETag → 412 且携带冲突上下文（保留本地输入的出路）
  const stale = await service
    .saveFaqWorkingCopy(
      "faq-sso-config",
      "zh-CN",
      {
        expectedApprovedRevision: draft.value.approvedRevision,
        question: "本地问题",
        audience: "Customer",
        applicableProductVersionIds: [],
        answer: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [paragraph("p-local", "本地")],
        },
      },
      '"stale-etag"',
    )
    .catch((e) => e);
  assert.equal(stale.status, 412);
  const conflict = faqConflictOf(stale);
  assert.ok(conflict, "冲突体必须携带 latestWorkingCopy/latestETag");
  assert.equal(conflict!.latestWorkingCopy.faqId, "faq-sso-config");
  assert.equal(conflict!.comparable, true);
  // 正确 ETag 但批准基线漂移 → 409 冲突
  const basisDrift = await service
    .saveFaqWorkingCopy(
      "faq-sso-config",
      "zh-CN",
      {
        expectedApprovedRevision: 99,
        question: "本地问题",
        audience: "Customer",
        applicableProductVersionIds: [],
        answer: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [paragraph("p-local", "本地")],
        },
      },
      draft.etag,
    )
    .catch((e) => e);
  assert.equal(basisDrift.status, 409);
  assert.ok(faqConflictOf(basisDrift));
  // 成功保存轮转 ETag 且不生成修订
  const saved = await service.saveFaqWorkingCopy(
    "faq-sso-config",
    "zh-CN",
    {
      expectedApprovedRevision: draft.value.approvedRevision,
      question: "如何配置企业 SSO（更新）？",
      audience: "Customer",
      applicableProductVersionIds: [],
      answer: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [paragraph("p-new", "更新")],
      },
    },
    draft.etag,
  );
  assert.notEqual(saved.etag, draft.etag);
  assert.equal(saved.value.approvedRevision, 4);
  const revisions = await service.listFaqRevisions("faq-sso-config", "zh-CN");
  assert.equal(revisions.length, 2, "普通保存零 Revision");
});

test("fixture 编校状态机：冻结→审核绑定精确修订→批准/退回→归档终态", async () => {
  const service = new FixtureFaqService();
  const draft = await service.getFaqWorkingCopy("faq-sso-config", "zh-CN");
  // 冻结：期望 workingCopyVersion 精确
  await assert.rejects(
    () =>
      service.createFaqRevision("faq-sso-config", "zh-CN", {
        expectedWorkingCopyVersion: "wrong-token",
        expectedApprovedRevision: draft.value.approvedRevision,
      }),
    /409|EDITORIAL/,
  );
  const revision = await service.createFaqRevision(
    "faq-sso-config",
    "zh-CN",
    {
      expectedWorkingCopyVersion: draft.value.workingCopyVersion,
      expectedApprovedRevision: draft.value.approvedRevision,
    },
    idempotencyKey("faqfreeze"),
  );
  assert.equal(revision.revision, 5);
  // submit → in_review，审核目标 = #5
  await service.applyFaqEditorialAction(
    "faq-sso-config",
    "zh-CN",
    {
      action: "submit",
      revision: revision.revision,
      expectedApprovedRevision: 4,
    },
    (await service.getFaqEditorial("faq-sso-config", "zh-CN")).etag,
  );
  const inReview = await service.getFaqEditorial("faq-sso-config", "zh-CN");
  assert.equal(inReview.value.editorialState, "in_review");
  assert.equal(inReview.value.reviewRevision, 5);
  // 审核中保存不移动审核目标
  const duringReview = await service.saveFaqWorkingCopy(
    "faq-sso-config",
    "zh-CN",
    {
      expectedApprovedRevision: 4,
      question: "审核中继续编辑",
      audience: "Customer",
      applicableProductVersionIds: [],
      answer: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [paragraph("p-during", "审核中")],
      },
    },
    (await service.getFaqWorkingCopy("faq-sso-config", "zh-CN")).etag,
  );
  assert.notEqual(duringReview.etag, "");
  const stillReview = await service.getFaqEditorial("faq-sso-config", "zh-CN");
  assert.equal(stillReview.value.editorialState, "in_review");
  assert.equal(stillReview.value.reviewRevision, 5);
  // 批准绑定精确审核目标（错目标 → 409）
  await assert.rejects(
    () =>
      service.applyFaqEditorialAction(
        "faq-sso-config",
        "zh-CN",
        { action: "approve", revision: 4, expectedApprovedRevision: 4 },
        stillReview.etag,
      ),
    /409|EDITORIAL/,
  );
  await service.applyFaqEditorialAction(
    "faq-sso-config",
    "zh-CN",
    { action: "approve", revision: 5, expectedApprovedRevision: 4 },
    stillReview.etag,
  );
  const approved = await service.getFaqEditorial("faq-sso-config", "zh-CN");
  assert.equal(approved.value.editorialState, "approved");
  assert.equal(approved.value.approvedRevision, 5);
  assert.equal(approved.value.reviewRevision, null);
  // 归档终态
  await service.applyFaqEditorialAction(
    "faq-sso-config",
    "zh-CN",
    { action: "archive", revision: null, expectedApprovedRevision: 5 },
    approved.etag,
  );
  const archived = await service.getFaqEditorial("faq-sso-config", "zh-CN");
  assert.equal(archived.value.editorialState, "archived");
  const archivedDraft = await service.getFaqWorkingCopy(
    "faq-sso-config",
    "zh-CN",
  );
  await assert.rejects(
    () =>
      service.saveFaqWorkingCopy(
        "faq-sso-config",
        "zh-CN",
        {
          expectedApprovedRevision: 5,
          question: "x",
          audience: "Customer",
          applicableProductVersionIds: [],
          answer: {
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [paragraph("p-x", "x")],
          },
        },
        archivedDraft.etag,
      ),
    /ARCHIVED|409/,
  );
});

test("fixture 分类：重命名查重 / 归档解除全部关联 / 已归档拒绝 membership", async () => {
  const service = new FixtureFaqService();
  const assignments = await service.getFaqCategoryAssignments("faq-sso-config");
  assert.equal(assignments.value.categories.length, 2);
  // 归档 cat-login 解除关联
  await service.archiveFaqCategory("cat-login", idempotencyKey("faqcatarch"));
  const after = await service.getFaqCategoryAssignments("faq-sso-config");
  assert.equal(after.value.categories.length, 1);
  assert.equal(after.value.categories[0].categoryId, "cat-security");
  const list = await service.listFaqCategories("project-airplm", {
    includeArchived: true,
  });
  const archived = list.find((c) => c.categoryId === "cat-login");
  assert.equal(archived?.lifecycle, "archived");
  // 已归档分类不得接收 membership
  await assert.rejects(
    () =>
      service.replaceFaqCategoryAssignments(
        "faq-sso-config",
        ["cat-login"],
        after.etag,
      ),
    /422|VALIDATION/,
  );
  // 重复名 422
  await assert.rejects(
    () => service.createFaqCategory("project-airplm", { name: "登录与认证" }),
    /422|duplicate/,
  );
  await assert.rejects(
    () => service.createFaqCategory("project-airplm", { name: "登录与认证 " }),
    /422|duplicate/,
  );
});

test("fixture 关联文档：available/archived 显标题；missing 掩码无标题", async () => {
  const service = new FixtureFaqService();
  // 在答案中植入 documentRef 引用
  const draft = await service.getFaqWorkingCopy("faq-sso-config", "zh-CN");
  await service.saveFaqWorkingCopy(
    "faq-sso-config",
    "zh-CN",
    {
      expectedApprovedRevision: draft.value.approvedRevision,
      question: draft.value.question,
      audience: draft.value.audience,
      applicableProductVersionIds: [],
      answer: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          paragraph("p-ref", "参见指南"),
          {
            type: "documentRef",
            id: "ref-1",
            attrs: { documentId: "doc-2" },
          },
          {
            type: "documentRef",
            id: "ref-2",
            attrs: { documentId: "doc-archived-demo" },
          },
          {
            type: "documentRef",
            id: "ref-3",
            attrs: { documentId: "doc-missing-ref" },
          },
        ],
      },
    },
    draft.etag,
  );
  const related = await service.getFaqRelatedDocuments(
    "faq-sso-config",
    "zh-CN",
  );
  const states = Object.fromEntries(related.map((r) => [r.documentId, r]));
  assert.equal(states["doc-2"].state, "available");
  assert.equal(states["doc-2"].title, "SSO 统一身份认证集成与 SAML 规范");
  assert.equal(states["doc-archived-demo"].state, "archived");
  assert.equal(states["doc-archived-demo"].title, "旧版数据导入说明");
  assert.equal(states["doc-missing-ref"].state, "missing");
  assert.equal(states["doc-missing-ref"].title, undefined);
  assert.equal(states["doc-missing-ref"].summary, undefined);
});

test("faqVariantOf 与状态标签：语言缺失 null；四态标签无“已发布”", () => {
  const faq = makeFaq({
    locales: ["zh-CN"],
    variants: [
      {
        locale: "zh-CN",
        question: "q",
        editorialState: "approved",
        approvedRevision: 1,
        reviewRevision: null,
      },
    ],
  });
  assert.equal(faqVariantOf(faq, "zh-CN")?.editorialState, "approved");
  assert.equal(faqVariantOf(faq, "en-US"), null);
  const labels = Object.values(FAQ_STATE_LABELS).join("|");
  assert.ok(!labels.includes("已发布"));
  assert.ok(!labels.includes("已索引"));
});

test("faqHttpError: 携带 code/body/url；422 消息含关联文档提示", () => {
  const err = faqHttpError(
    422,
    { code: "VALIDATION_FAILED", errors: [{ pointer: "/answer" }] },
    "/faqs/faq-1/draft",
  );
  assert.equal((err as { status?: number }).status, 422);
  assert.equal((err as { code?: string }).code, "VALIDATION_FAILED");
  assert.ok((err as { body?: unknown }).body);
  assert.ok(err.message.includes("关联文档"));
});

test("createFaqLocale: 新语言获得独立 WorkingCopy；重复 locale 409", async () => {
  const service = new FixtureFaqService();
  const created = await service.createFaq(
    "project-airplm",
    {
      locale: "zh-CN",
      question: "新 FAQ？",
      audience: "Internal",
      answer: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [paragraph("p-new-faq", "首段")],
      },
    },
    idempotencyKey("faqcreate"),
  );
  const draft = await service.getFaqWorkingCopy(created.faqId, "zh-CN");
  assert.equal(draft.value.approvedRevision, null);
  await service.createFaqLocale(
    created.faqId,
    {
      locale: "en-US",
      question: "New FAQ?",
      audience: "Internal",
      answer: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [paragraph("p-en", "First")],
      },
      applicableProductVersionIds: [],
    },
    idempotencyKey("faqlocale"),
  );
  const identity = await service.getFaq(created.faqId);
  // 与真实 Core 同序：locale 按 C 排（"en-US" < "zh-CN"）。
  assert.deepEqual(identity.value.locales, ["en-US", "zh-CN"]);
  const enDraft = await service.getFaqWorkingCopy(created.faqId, "en-US");
  assert.equal(enDraft.value.question, "New FAQ?");
  assert.equal(enDraft.value.approvedRevision, null);
  await assert.rejects(
    () =>
      service.createFaqLocale(created.faqId, {
        locale: "en-US",
        question: "dup",
        audience: "Internal",
        answer: {
          schema: "kdoc",
          version: 1,
          type: "document",
          content: [paragraph("p-dup", "dup")],
        },
        applicableProductVersionIds: [],
      }),
    /409|EDITORIAL/,
  );
});
