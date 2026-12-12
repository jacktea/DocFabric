import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import { FIXTURE_DOCUMENTS as FIXTURE_DOCUMENT_ITEMS } from "../fixtures/mockData.ts";
import {
  hasRetiredAssetIssue,
  requestJson,
  retiredAssetMessage,
} from "./http.ts";

/**
 * P5-T003: FAQ 管理与结构化编辑的服务层。契约面为 OpenAPI 0.33.0 的 17 个
 * FAQ 操作（P5-T001 editorial + P5-T002 classification + P5-T003 additive
 * variants 只读摘要）。FAQ 是 Project 级 identity：无 Space、无 Primary、
 * 无分类 ACL；批准不发布、不产生 Publication/索引写入。
 */
export type CoreFaq = components["schemas"]["Faq"];
export type CoreFaqVariantSummary = components["schemas"]["FaqVariantSummary"];
export type CoreFaqWorkingCopy = components["schemas"]["FaqWorkingCopy"];
export type CoreFaqSaveWorkingCopy =
  components["schemas"]["FaqSaveWorkingCopy"];
export type CoreFaqRevision = components["schemas"]["FaqRevision"];
export type CoreFaqEditorial = components["schemas"]["FaqEditorial"];
export type CoreEditorialDecision = components["schemas"]["EditorialDecision"];
export type CoreEditorialAction = components["schemas"]["EditorialAction"];
export type CoreFaqCategory = components["schemas"]["FaqCategory"];
export type CoreFaqCategorySummary =
  components["schemas"]["FaqCategorySummary"];
export type CoreFaqCategoryAssignments =
  components["schemas"]["FaqCategoryAssignments"];
export type CoreFaqRelatedDocument =
  components["schemas"]["FaqRelatedDocument"];
export type CoreCreateFaq = components["schemas"]["CreateFaq"];
export type CoreCreateFaqLocale = components["schemas"]["CreateFaqLocale"];
export type CoreCreateFaqVariant = components["schemas"]["CreateFaqVariant"];
export type CoreCreateRevision = components["schemas"]["CreateRevision"];
/** KDoc answer exactly as carried by the formal FAQ contracts. */
export type FaqAnswer = CoreFaqWorkingCopy["answer"];

export interface FaqQueryOptions {
  cursor?: string;
  limit?: number;
  categoryId?: string;
  uncategorized?: boolean;
  /** Server-side literal question/ID filter (`q`, ≤160 chars). */
  search?: string;
  editorialState?: "draft" | "in_review" | "approved";
  audience?: string;
  locale?: string;
  sort?: "id" | "updated_at" | "created_at";
  order?: "asc" | "desc";
}

/** Per-Locale editorial display state (mirror of Document VariantSummary). */
export type FaqVariantDisplayState = CoreFaqVariantSummary["editorialState"];

export type FaqRelatedDocumentState = CoreFaqRelatedDocument["state"];

export interface FaqConflictContext {
  faqId: string;
  locale: string;
  expectedApprovedRevision: number | null;
  latestWorkingCopy: CoreFaqWorkingCopy;
  latestETag: string;
  approvedBase: CoreFaqRevision | null;
  comparable: boolean;
}

export function idempotencyKey(prefix: string): string {
  return `${prefix}-${randomId().replace(/-/g, "").slice(0, 24)}`;
}

function httpError(status: number, message: string): Error {
  const err = new Error(message);
  (err as Error & { status: number }).status = status;
  return err;
}

interface FaqProblemBody {
  code?: string;
  errors?: { pointer?: string; code?: string }[];
  conflict?: FaqConflictContext;
  title?: string;
  detail?: string;
}

/** P5-T001 口径：409/412 的 FAQ 冲突体携带 conflict 上下文（FaqConflict/FaqPrecondition）。 */
export function faqHttpError(
  status: number,
  body: unknown,
  url: string,
): Error {
  const problem = (body ?? {}) as FaqProblemBody;
  let message: string;
  switch (problem.code) {
    case "ARCHIVED":
      message = "目标已归档冻结：FAQ 与归档项目拒绝写入。";
      break;
    case "LAST_ACTIVE_VARIANT":
      message =
        "至少需保留 1 个活跃语言变体（409）；如需移除整条 FAQ，请改用「删除 FAQ」。";
      break;
    case "ALREADY_IN_TRASH":
      message = "目标已在回收站中（409）。";
      break;
    case "NOT_IN_TRASH":
      message = "目标不在回收站中（409）。";
      break;
    case "VARIANT_ALREADY_EXISTS":
      message = "该语言变体已存在，请直接切换到该语言编辑。";
      break;
    case "EDITORIAL_CONFLICT":
      message = "编校状态或批准基线已变化（409），请重新加载后重试。";
      break;
    case "RESOURCE_CONFLICT":
      message = "表示已被并发修改（ETag 不一致），请重新加载。";
      break;
    case "PRECONDITION_REQUIRED":
      message = "缺少 If-Match 前置条件，无法安全提交。";
      break;
    case "FORBIDDEN":
      message = "服务器拒绝：当前身份不具备该 FAQ 操作权限（403）。";
      break;
    case "NOT_FOUND":
      message = "FAQ 不存在或不可见（同形 404，不区分无权与缺失）。";
      break;
    case "VALIDATION_FAILED":
      message = hasRetiredAssetIssue(problem)
        ? retiredAssetMessage
        : "FAQ 输入校验失败（422）：请检查问题、受众与答案中的关联文档引用。";
      break;
    case "IDEMPOTENCY_KEY_REUSED":
      message = "幂等键已被其他请求占用，请重试。";
      break;
    default:
      if (status === 401) message = "登录已失效，请重新登录。";
      else if (status === 403) message = "当前账号无访问权限（403）。";
      else if (status === 404) message = "FAQ 不存在或不可见（404）。";
      else if (status === 409)
        message = "状态拒绝该操作（409），请核对后重试。";
      else if (status === 412)
        message = "并发前置条件失败（412），请重新加载。";
      else if (status === 422)
        message = "输入校验失败（422），请检查问题、答案与关联文档。";
      else message = `请求失败（HTTP ${status}）。`;
  }
  const err = new Error(message);
  (err as Error & { status: number }).status = status;
  (err as Error & { code?: string }).code = problem.code;
  (err as Error & { body: unknown }).body = body;
  (err as Error & { url?: string }).url = url;
  return err;
}

/** 从错误中取出 FAQ 冲突上下文（仅 409/412 且服务器提供时存在）。 */
export function faqConflictOf(err: unknown): FaqConflictContext | null {
  const body = (err as { body?: unknown } | null)?.body;
  const conflict = (body as FaqProblemBody | null)?.conflict;
  if (
    conflict &&
    typeof conflict === "object" &&
    "latestWorkingCopy" in conflict &&
    "latestETag" in conflict
  ) {
    return conflict;
  }
  return null;
}

/** 四种编校状态的展示口径（与冻结状态矩阵一致；无“已发布”）。 */
export const FAQ_STATE_LABELS: Record<FaqVariantDisplayState, string> = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};

/** 按当前显示 Locale 取变体摘要；缺失时返回 null（语言缺失状态）。 */
export function faqVariantOf(
  faq: CoreFaq | null,
  locale: string,
): CoreFaqVariantSummary | null {
  return faq?.variants?.find((v) => v.locale === locale) ?? null;
}

export interface FaqService {
  readonly demo: boolean;
  listFaqs(
    projectId: string,
    options?: FaqQueryOptions,
    signal?: AbortSignal,
  ): Promise<{
    items: CoreFaq[];
    nextCursor: string | null;
    total?: number;
  }>;
  getFaq(faqId: string, signal?: AbortSignal): Promise<Tagged<CoreFaq>>;
  createFaq(
    projectId: string,
    input: CoreCreateFaq,
    idempotencyKey?: string,
  ): Promise<CoreFaq>;
  createFaqLocale(
    faqId: string,
    input: CoreCreateFaqLocale,
    idempotencyKey?: string,
  ): Promise<CoreFaq>;
  createFaqVariant?(
    faqId: string,
    input: CoreCreateFaqVariant,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreFaq>>;
  getFaqWorkingCopy(
    faqId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqWorkingCopy>>;
  saveFaqWorkingCopy(
    faqId: string,
    locale: string,
    input: CoreFaqSaveWorkingCopy,
    etag: string,
  ): Promise<Tagged<CoreFaqWorkingCopy>>;
  listFaqRevisions(
    faqId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<CoreFaqRevision[]>;
  createFaqRevision(
    faqId: string,
    locale: string,
    input: CoreCreateRevision,
    idempotencyKey?: string,
  ): Promise<CoreFaqRevision>;
  getFaqEditorial(
    faqId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqEditorial>>;
  applyFaqEditorialAction(
    faqId: string,
    locale: string,
    action: CoreEditorialAction,
    etag: string,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreFaqEditorial>>;
  listFaqCategories(
    projectId: string,
    options?: { includeArchived?: boolean },
    signal?: AbortSignal,
  ): Promise<CoreFaqCategory[]>;
  createFaqCategory(
    projectId: string,
    input: { name: string; sortOrder?: number },
    idempotencyKey?: string,
  ): Promise<Tagged<CoreFaqCategory>>;
  /** GET /faq-categories/{categoryId}：ETag 是 updateFaqCategory 的 If-Match 基准。 */
  getFaqCategory(
    categoryId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqCategory>>;
  updateFaqCategory(
    categoryId: string,
    input: { name?: string; sortOrder?: number },
    etag: string,
  ): Promise<Tagged<CoreFaqCategory>>;
  archiveFaqCategory(
    categoryId: string,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreFaqCategory>>;
  getFaqCategoryAssignments(
    faqId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqCategoryAssignments>>;
  replaceFaqCategoryAssignments(
    faqId: string,
    categoryIds: string[],
    etag: string,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreFaqCategoryAssignments>>;
  getFaqRelatedDocuments(
    faqId: string,
    locale: string,
    revision?: number,
    signal?: AbortSignal,
  ): Promise<CoreFaqRelatedDocument[]>;
}

// --------------------------------------------------------------------------
// Fixture Implementation for Offline / UI Prototype Testing (?demo=fixture)
// --------------------------------------------------------------------------

/** Fixture answer body is a formal KDoc V1 document (restricted FAQ blocks). */
const fixtureParagraph = (id: string, text: string) => ({
  type: "paragraph" as const,
  id,
  content: [{ type: "text" as const, text }],
});

const asAnswer = (value: unknown): FaqAnswer => value as FaqAnswer;

interface FixtureFaqEntry {
  faq: CoreFaq;
  drafts: Map<string, CoreFaqWorkingCopy>;
  draftEtags: Map<string, string>;
  editorial: Map<
    string,
    {
      state: FaqVariantDisplayState;
      approved: number | null;
      review: number | null;
      version: string;
      decisions: CoreEditorialDecision[];
    }
  >;
  revisions: CoreFaqRevision[];
}

interface FixtureCategoryEntry {
  category: CoreFaqCategory;
  etag: string;
}

interface FixtureDocumentEntry {
  documentId: string;
  title: string;
  summary: string;
  spaceId: string;
  lifecycle: "active" | "archived";
  /** Cross-Project or deleted targets resolve to the masked states. */
  foreign?: boolean;
}

const FIXTURE_PROJECT_ID = "project-airplm";

/**
 * 关联文档解析的 fixture 目标集合：与文档列表页共享同一份 mockData 种子，
 * 避免两套清单漂移（documentRef 的 documentId 来自 listProjectDocuments）。
 * editorialState=archived 的目标按 archived 呈现；未知 id 为 missing（掩码）。
 */
const FIXTURE_DOCUMENTS: FixtureDocumentEntry[] = FIXTURE_DOCUMENT_ITEMS.map(
  (item) => ({
    documentId: item.id,
    title: item.title,
    summary: item.summary,
    spaceId: item.spaceId,
    lifecycle:
      item.editorialState === "archived"
        ? ("archived" as const)
        : ("active" as const),
  }),
);
// cross-Project/已删除目标：missing 掩码演示条目（不显示任何目标信息）
FIXTURE_DOCUMENTS.push({
  documentId: "doc-missing-ref",
  title: "",
  summary: "",
  spaceId: "",
  lifecycle: "active",
  foreign: true,
});
// 已归档演示条目（mockData 无归档文档）：archived 显标题但不可打开。
FIXTURE_DOCUMENTS.push({
  documentId: "doc-archived-demo",
  title: "旧版数据导入说明",
  summary: "已随 Space 归档的历史说明。",
  spaceId: "space-legacy",
  lifecycle: "archived",
});
export class FixtureFaqService implements FaqService {
  readonly demo = true;
  private entries = new Map<string, FixtureFaqEntry>();
  private categories = new Map<string, FixtureCategoryEntry>();
  private assignments = new Map<string, { ids: string[]; etag: string }>();
  private versionCounter = 0;

  constructor() {
    this.seedDefault();
  }

  private static authorized(projectId: string): CoreFaq["authorization"] {
    return {
      principalId: "user-admin",
      organizationId: "org-demo",
      projectId,
      spaceId: null,
      role: "administrator",
    };
  }

  private categorySummaries(ids: string[]): CoreFaqCategorySummary[] {
    const items: CoreFaqCategorySummary[] = [];
    for (const id of ids) {
      const entry = this.categories.get(id);
      if (entry && entry.category.lifecycle === "active") {
        items.push({
          categoryId: entry.category.categoryId,
          name: entry.category.name,
          sortOrder: entry.category.sortOrder,
        });
      }
    }
    return items.sort(
      (a, b) =>
        a.sortOrder - b.sortOrder ||
        a.name.localeCompare(b.name) ||
        a.categoryId.localeCompare(b.categoryId),
    );
  }

  private refreshSummary(faqId: string) {
    const entry = this.entries.get(faqId);
    if (!entry) return;
    const assigned = this.assignments.get(faqId)?.ids ?? [];
    entry.faq.categories = this.categorySummaries(assigned);
  }

  private seedDefault() {
    const ssoAnswer = asAnswer({
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        fixtureParagraph(
          "faq-sso-p1",
          "AirPLM 支持通过组织级身份提供商接入企业单点登录。管理员可以根据现有企业统一身份体系选择 OIDC 或 SAML 2.0 协议标准。",
        ),
        fixtureParagraph(
          "faq-sso-p2",
          "配置完成后，全员即可使用企业账号免密直接登录。",
        ),
      ],
    });
    const ssoEntry: FixtureFaqEntry = {
      faq: {
        faqId: "faq-sso-config",
        projectId: FIXTURE_PROJECT_ID,
        locales: ["zh-CN", "en-US"],
        authorization: FixtureFaqService.authorized(FIXTURE_PROJECT_ID),
        categories: [],
        variants: [],
      },
      drafts: new Map([
        [
          "zh-CN",
          {
            faqId: "faq-sso-config",
            locale: "zh-CN",
            workingCopyVersion: "faqwc-sso-zh-7",
            approvedRevision: 4,
            question: "如何配置企业 SSO？",
            audience: "Customer",
            answer: ssoAnswer,
          },
        ],
        [
          "en-US",
          {
            faqId: "faq-sso-config",
            locale: "en-US",
            workingCopyVersion: "faqwc-sso-en-2",
            approvedRevision: 1,
            question: "How to configure enterprise SSO?",
            audience: "Customer",
            answer: asAnswer({
              schema: "kdoc",
              version: 1,
              type: "document",
              content: [
                fixtureParagraph(
                  "faq-sso-en-p1",
                  "Enterprise SSO accepts OIDC or SAML 2.0 identity providers configured at the organization level.",
                ),
              ],
            }),
          },
        ],
      ]),
      draftEtags: new Map([
        ["zh-CN", '"faqwc-sso-zh-7-etag"'],
        ["en-US", '"faqwc-sso-en-2-etag"'],
      ]),
      editorial: new Map([
        [
          "zh-CN",
          {
            state: "draft" as FaqVariantDisplayState,
            approved: 4,
            review: null,
            version: "faqed-sso-zh-1",
            decisions: [
              {
                sequence: 1,
                action: "submit",
                revision: 4,
                actorId: "user-editor-1",
                reason: null,
                createdAt: "2026-11-05T09:00:00Z",
              },
              {
                sequence: 2,
                action: "approve",
                revision: 4,
                actorId: "user-reviewer-1",
                reason: null,
                createdAt: "2026-11-05T10:00:00Z",
              },
            ],
          },
        ],
        [
          "en-US",
          {
            state: "approved" as FaqVariantDisplayState,
            approved: 1,
            review: null,
            version: "faqed-sso-en-1",
            decisions: [
              {
                sequence: 1,
                action: "submit",
                revision: 1,
                actorId: "user-editor-1",
                reason: null,
                createdAt: "2026-11-04T09:00:00Z",
              },
              {
                sequence: 2,
                action: "approve",
                revision: 1,
                actorId: "user-reviewer-2",
                reason: null,
                createdAt: "2026-11-04T11:00:00Z",
              },
            ],
          },
        ],
      ]),
      revisions: [
        {
          faqId: "faq-sso-config",
          locale: "zh-CN",
          revision: 4,
          sourceWorkingCopyVersion: "faqwc-sso-zh-6",
          question: "如何配置企业 SSO？",
          audience: "Customer",
          answer: ssoAnswer,
        },
        {
          faqId: "faq-sso-config",
          locale: "zh-CN",
          revision: 3,
          sourceWorkingCopyVersion: "faqwc-sso-zh-5",
          question: "如何配置企业 SSO（旧版）？",
          audience: "Customer",
          answer: asAnswer({
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              fixtureParagraph("faq-sso-r3", "配置入口：项目设置 → 身份认证。"),
            ],
          }),
        },
        {
          faqId: "faq-sso-config",
          locale: "en-US",
          revision: 1,
          sourceWorkingCopyVersion: "faqwc-sso-en-1",
          question: "How to configure enterprise SSO?",
          audience: "Customer",
          answer: asAnswer({
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              fixtureParagraph(
                "faq-sso-en-r1",
                "Enterprise SSO accepts OIDC or SAML 2.0 identity providers configured at the organization level.",
              ),
            ],
          }),
        },
      ],
    };
    this.entries.set("faq-sso-config", ssoEntry);

    const excelEntry: FixtureFaqEntry = {
      faq: {
        faqId: "faq-excel-import",
        projectId: FIXTURE_PROJECT_ID,
        locales: ["zh-CN"],
        authorization: FixtureFaqService.authorized(FIXTURE_PROJECT_ID),
        categories: [],
        variants: [],
      },
      drafts: new Map([
        [
          "zh-CN",
          {
            faqId: "faq-excel-import",
            locale: "zh-CN",
            workingCopyVersion: "faqwc-excel-zh-3",
            approvedRevision: null,
            question: "为什么导入 Excel 后部分字段为空？",
            audience: "Partner",
            answer: asAnswer({
              schema: "kdoc",
              version: 1,
              type: "document",
              content: [
                fixtureParagraph(
                  "faq-excel-p1",
                  "请检查 BOM 清单表头命名是否匹配系统标准字段映射字典，特殊字符可能导致列被跳过。",
                ),
              ],
            }),
          },
        ],
      ]),
      draftEtags: new Map([["zh-CN", '"faqwc-excel-zh-3-etag"']]),
      editorial: new Map([
        [
          "zh-CN",
          {
            state: "in_review" as FaqVariantDisplayState,
            approved: null,
            review: 2,
            version: "faqed-excel-zh-1",
            decisions: [
              {
                sequence: 1,
                action: "submit",
                revision: 2,
                actorId: "user-editor-1",
                reason: null,
                createdAt: "2026-11-06T14:00:00Z",
              },
            ],
          },
        ],
      ]),
      revisions: [
        {
          faqId: "faq-excel-import",
          locale: "zh-CN",
          revision: 2,
          sourceWorkingCopyVersion: "faqwc-excel-zh-2",
          question: "为什么导入 Excel 后部分字段为空？",
          audience: "Partner",
          answer: asAnswer({
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              fixtureParagraph(
                "faq-excel-r2",
                "请检查 BOM 清单表头命名是否匹配系统标准字段映射字典。",
              ),
            ],
          }),
        },
        {
          faqId: "faq-excel-import",
          locale: "zh-CN",
          revision: 1,
          sourceWorkingCopyVersion: "faqwc-excel-zh-1",
          question: "为什么导入 Excel 后部分字段为空？",
          audience: "Partner",
          answer: asAnswer({
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              fixtureParagraph(
                "faq-excel-r1",
                "导入模板请使用系统提供的标准 BOM 清单。",
              ),
            ],
          }),
        },
      ],
    };
    this.entries.set("faq-excel-import", excelEntry);

    const pdfEntry: FixtureFaqEntry = {
      faq: {
        faqId: "faq-pdf-watermark",
        projectId: FIXTURE_PROJECT_ID,
        locales: ["zh-CN"],
        authorization: FixtureFaqService.authorized(FIXTURE_PROJECT_ID),
        categories: [],
        variants: [],
      },
      drafts: new Map([
        [
          "zh-CN",
          {
            faqId: "faq-pdf-watermark",
            locale: "zh-CN",
            workingCopyVersion: "faqwc-pdf-zh-9",
            approvedRevision: 3,
            question: "如何导出带水印的 PDF 规格说明书？",
            audience: "Customer",
            answer: asAnswer({
              schema: "kdoc",
              version: 1,
              type: "document",
              content: [
                fixtureParagraph(
                  "faq-pdf-p1",
                  "进入「发布站点 > 下载中心」，选择带标准员工水印的预设模板导出。",
                ),
              ],
            }),
          },
        ],
      ]),
      draftEtags: new Map([["zh-CN", '"faqwc-pdf-zh-9-etag"']]),
      editorial: new Map([
        [
          "zh-CN",
          {
            state: "archived" as FaqVariantDisplayState,
            approved: 3,
            review: null,
            version: "faqed-pdf-zh-2",
            decisions: [
              {
                sequence: 1,
                action: "submit",
                revision: 3,
                actorId: "user-editor-2",
                reason: null,
                createdAt: "2026-11-02T08:00:00Z",
              },
              {
                sequence: 2,
                action: "archive",
                revision: null,
                actorId: "user-admin",
                reason: "导出流程迁移至新版下载中心",
                createdAt: "2026-11-06T09:30:00Z",
              },
            ],
          },
        ],
      ]),
      revisions: [
        {
          faqId: "faq-pdf-watermark",
          locale: "zh-CN",
          revision: 3,
          sourceWorkingCopyVersion: "faqwc-pdf-zh-8",
          question: "如何导出带水印的 PDF 规格说明书？",
          audience: "Customer",
          answer: asAnswer({
            schema: "kdoc",
            version: 1,
            type: "document",
            content: [
              fixtureParagraph(
                "faq-pdf-r3",
                "进入「发布站点 > 下载中心」，选择带标准员工水印的预设模板导出。",
              ),
            ],
          }),
        },
      ],
    };
    this.entries.set("faq-pdf-watermark", pdfEntry);

    // 初始分类（未命名空间树，仅普通 Project 元数据）。
    const login = {
      categoryId: "cat-login",
      projectId: FIXTURE_PROJECT_ID,
      name: "登录与认证",
      sortOrder: 10,
      lifecycle: "active" as const,
      authorization: FixtureFaqService.authorized(FIXTURE_PROJECT_ID),
    };
    const security = {
      categoryId: "cat-security",
      projectId: FIXTURE_PROJECT_ID,
      name: "安全与合规",
      sortOrder: 20,
      lifecycle: "active" as const,
      authorization: FixtureFaqService.authorized(FIXTURE_PROJECT_ID),
    };
    const dataImport = {
      categoryId: "cat-data",
      projectId: FIXTURE_PROJECT_ID,
      name: "数据导入导出",
      sortOrder: 30,
      lifecycle: "active" as const,
      authorization: FixtureFaqService.authorized(FIXTURE_PROJECT_ID),
    };
    this.categories.set("cat-login", {
      category: login,
      etag: '"cat-login-etag-1"',
    });
    this.categories.set("cat-security", {
      category: security,
      etag: '"cat-security-etag-1"',
    });
    this.categories.set("cat-data", {
      category: dataImport,
      etag: '"cat-data-etag-1"',
    });

    this.assignments.set("faq-sso-config", {
      ids: ["cat-login", "cat-security"],
      etag: '"assign-sso-etag-1"',
    });
    this.assignments.set("faq-excel-import", {
      ids: ["cat-data"],
      etag: '"assign-excel-etag-1"',
    });
    this.assignments.set("faq-pdf-watermark", {
      ids: [],
      etag: '"assign-pdf-etag-1"',
    });

    for (const id of this.entries.keys()) this.refreshSummary(id);
    this.rebuildVariants("faq-sso-config");
    this.rebuildVariants("faq-excel-import");
    this.rebuildVariants("faq-pdf-watermark");
  }

  /** variants 只读摘要按当前草稿/编校状态即时推导（P5-T003 additive 字段）。 */
  private rebuildVariants(faqId: string) {
    const entry = this.entries.get(faqId);
    if (!entry) return;
    const variants: CoreFaqVariantSummary[] = [];
    for (const [locale, draft] of [...entry.drafts.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const ed = entry.editorial.get(locale);
      variants.push({
        locale,
        question: draft.question,
        editorialState: ed?.state ?? "draft",
        approvedRevision: ed?.approved ?? null,
        reviewRevision: ed?.review ?? null,
        audience: draft.audience,
      });
    }
    entry.faq.variants = variants;
    entry.faq.locales = variants.map((v) => v.locale);
  }

  private entry(faqId: string): FixtureFaqEntry {
    const entry = this.entries.get(faqId);
    if (!entry) throw httpError(404, "NOT_FOUND: masked faq 404");
    return entry;
  }

  async listFaqs(
    projectId: string,
    options: FaqQueryOptions = {},
    _signal?: AbortSignal,
  ): Promise<{ items: CoreFaq[]; nextCursor: string | null; total: number }> {
    let items = [...this.entries.values()]
      .filter((e) => e.faq.projectId === projectId)
      .filter((e) => {
        if (options.categoryId) {
          return (e.faq.categories ?? []).some(
            (c) => c.categoryId === options.categoryId,
          );
        }
        if (options.uncategorized) {
          return (e.faq.categories ?? []).length === 0;
        }
        return true;
      })
      .filter((e) => {
        const variants = e.faq.variants ?? [];
        if (options.locale) {
          if (!variants.some((v) => v.locale === options.locale)) return false;
        }
        if (options.editorialState) {
          if (
            !variants.some((v) => v.editorialState === options.editorialState)
          )
            return false;
        }
        if (options.audience) {
          if (
            !variants.some(
              (v) =>
                v.audience?.toLowerCase() === options.audience!.toLowerCase(),
            )
          )
            return false;
        }
        if (options.search?.trim()) {
          const q = options.search.trim().toLowerCase();
          if (
            !e.faq.faqId.toLowerCase().includes(q) &&
            !variants.some((v) => v.question.toLowerCase().includes(q))
          )
            return false;
        }
        return true;
      })
      .map((e) => ({
        ...e.faq,
        categories: (e.faq.categories ?? []).map((c) => ({ ...c })),
        variants: (e.faq.variants ?? []).map((v) => ({ ...v })),
      }));
    items = items.sort((a, b) => a.faqId.localeCompare(b.faqId));
    if (options.order === "desc") items.reverse();
    const total = items.length;
    const limit = options.limit ?? 50;
    const offset = options.cursor ? parseInt(options.cursor, 10) || 0 : 0;
    const page = items.slice(offset, offset + limit);
    return {
      items: page,
      nextCursor: offset + limit < total ? String(offset + limit) : null,
      total,
    };
  }

  async getFaq(faqId: string): Promise<Tagged<CoreFaq>> {
    const entry = this.entry(faqId);
    return { value: structuredClone(entry.faq), etag: `"faq-etag-${faqId}"` };
  }

  async createFaq(
    projectId: string,
    input: CoreCreateFaq,
    key?: string,
  ): Promise<CoreFaq> {
    if (!key)
      throw httpError(400, "MALFORMED_REQUEST: Idempotency-Key required");
    const faqId = `faq-${randomId().slice(0, 8)}`;
    const locale = input.locale;
    const entry: FixtureFaqEntry = {
      faq: {
        faqId,
        projectId,
        locales: [locale],
        authorization: FixtureFaqService.authorized(projectId),
        categories: [],
        variants: [],
      },
      drafts: new Map([
        [
          locale,
          {
            faqId,
            locale,
            workingCopyVersion: `faqwc-${faqId}-1`,
            approvedRevision: null,
            question: input.question,
            audience: input.audience,
            answer: structuredClone(input.answer),
          },
        ],
      ]),
      draftEtags: new Map([[locale, `"faqwc-${faqId}-1-etag"`]]),
      editorial: new Map([
        [
          locale,
          {
            state: "draft",
            approved: null,
            review: null,
            version: `faqed-${faqId}-1`,
            decisions: [],
          },
        ],
      ]),
      revisions: [],
    };
    this.entries.set(faqId, entry);
    this.assignments.set(faqId, { ids: [], etag: `"assign-${faqId}-etag-1"` });
    this.rebuildVariants(faqId);
    return structuredClone(entry.faq);
  }

  async createFaqLocale(
    faqId: string,
    input: CoreCreateFaqLocale,
    key?: string,
  ): Promise<CoreFaq> {
    void key;
    const entry = this.entry(faqId);
    if (entry.drafts.has(input.locale)) {
      throw httpError(409, "EDITORIAL_CONFLICT: locale exists");
    }
    entry.drafts.set(input.locale, {
      faqId,
      locale: input.locale,
      workingCopyVersion: `faqwc-${faqId}-${input.locale}-1`,
      approvedRevision: null,
      question: input.question,
      audience: input.audience,
      answer: structuredClone(input.answer),
    });
    entry.draftEtags.set(
      input.locale,
      `"faqwc-${faqId}-${input.locale}-1-etag"`,
    );
    entry.editorial.set(input.locale, {
      state: "draft",
      approved: null,
      review: null,
      version: `faqed-${faqId}-${input.locale}-1`,
      decisions: [],
    });
    this.rebuildVariants(faqId);
    return structuredClone(entry.faq);
  }

  async createFaqVariant(
    faqId: string,
    input: CoreCreateFaqVariant,
    key?: string,
  ): Promise<Tagged<CoreFaq>> {
    const source = input.copyFromLocale
      ? this.entry(faqId).drafts.get(input.copyFromLocale)
      : undefined;
    const created = await this.createFaqLocale(
      faqId,
      {
        locale: input.locale,
        question: input.question ?? source?.question ?? "新语言问题",
        audience: input.audience ?? source?.audience ?? "Customer",
        answer: structuredClone(
          input.answer ??
            source?.answer ?? {
              schema: "kdoc",
              version: 1,
              type: "document",
              content: [fixtureParagraph("p1", "待补充")],
            },
        ),
      },
      key,
    );
    return {
      value: created,
      etag: `"faq-etag-${faqId}-${++this.versionCounter}"`,
    };
  }

  async getFaqWorkingCopy(
    faqId: string,
    locale: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqWorkingCopy>> {
    const entry = this.entry(faqId);
    const draft = entry.drafts.get(locale);
    if (!draft) throw httpError(404, "NOT_FOUND: masked locale 404");
    return {
      value: structuredClone(draft),
      etag: entry.draftEtags.get(locale) ?? "",
    };
  }

  async saveFaqWorkingCopy(
    faqId: string,
    locale: string,
    input: CoreFaqSaveWorkingCopy,
    etag: string,
  ): Promise<Tagged<CoreFaqWorkingCopy>> {
    const entry = this.entry(faqId);
    const draft = entry.drafts.get(locale);
    if (!draft) throw httpError(404, "NOT_FOUND: masked locale 404");
    const current = entry.draftEtags.get(locale) ?? "";
    const editorial = entry.editorial.get(locale)!;
    // 与真实 Core 同序：归档冻结先于并发比较（faq_working_copies.go 保存链）。
    if (editorial.state === "archived") {
      throw httpError(409, "ARCHIVED: faq variant archived");
    }
    const expectedApproved = input.expectedApprovedRevision;
    const basis = {
      faqId,
      locale,
      expectedApprovedRevision: expectedApproved,
      latestWorkingCopy: structuredClone(draft),
      latestETag: current,
      approvedBase:
        draft.approvedRevision !== null
          ? (entry.revisions.find(
              (r) =>
                r.locale === locale && r.revision === draft.approvedRevision,
            ) ?? null)
          : null,
      comparable: true,
    };
    if (!etag || etag !== current) {
      const err = httpError(
        etag === current ? 409 : 412,
        etag === current
          ? "FAQ_CONFLICT: approved basis changed"
          : "FAQ_CONFLICT: stale working copy",
      );
      (err as Error & { body: unknown }).body = {
        type: "urn:docfabric:problem:faq-conflict",
        title: "FAQ changed",
        status: etag === current ? 409 : 412,
        code: "FAQ_CONFLICT",
        traceId: "fixture-trace",
        conflict: basis,
      };
      throw err;
    }
    if (expectedApproved !== draft.approvedRevision) {
      const err = httpError(409, "FAQ_CONFLICT: approved basis changed");
      (err as Error & { body: unknown }).body = {
        type: "urn:docfabric:problem:faq-conflict",
        title: "FAQ changed",
        status: 409,
        code: "FAQ_CONFLICT",
        traceId: "fixture-trace",
        conflict: basis,
      };
      throw err;
    }
    if (editorial.state === "in_review") {
      // 审核中保存不移动审核目标：仅更新 WorkingCopy。
      draft.question = input.question;
      draft.audience = input.audience;
      draft.answer = structuredClone(input.answer);
      draft.workingCopyVersion = `faqwc-${faqId}-${locale}-rev-${++this.versionCounter}`;
      entry.draftEtags.set(locale, `"${draft.workingCopyVersion}-etag"`);
      this.rebuildVariants(faqId);
      return {
        value: structuredClone(draft),
        etag: entry.draftEtags.get(locale)!,
      };
    }
    draft.question = input.question;
    draft.audience = input.audience;
    draft.answer = structuredClone(input.answer);
    draft.workingCopyVersion = `faqwc-${faqId}-${locale}-rev-${++this.versionCounter}`;
    entry.draftEtags.set(locale, `"${draft.workingCopyVersion}-etag"`);
    this.rebuildVariants(faqId);
    return {
      value: structuredClone(draft),
      etag: entry.draftEtags.get(locale)!,
    };
  }

  async listFaqRevisions(
    faqId: string,
    locale: string,
  ): Promise<CoreFaqRevision[]> {
    const entry = this.entry(faqId);
    return entry.revisions
      .filter((r) => r.locale === locale)
      .sort((a, b) => b.revision - a.revision)
      .map((r) => structuredClone(r));
  }

  async createFaqRevision(
    faqId: string,
    locale: string,
    input: CoreCreateRevision,
    key?: string,
  ): Promise<CoreFaqRevision> {
    void key;
    const entry = this.entry(faqId);
    const draft = entry.drafts.get(locale);
    if (!draft) throw httpError(404, "NOT_FOUND: masked locale 404");
    const editorial = entry.editorial.get(locale)!;
    if (editorial.state === "archived")
      throw httpError(409, "ARCHIVED: faq variant archived");
    if (input.expectedWorkingCopyVersion !== draft.workingCopyVersion) {
      throw httpError(409, "EDITORIAL_CONFLICT: stale saved draft basis");
    }
    if (input.expectedApprovedRevision !== draft.approvedRevision) {
      throw httpError(409, "EDITORIAL_CONFLICT: approved basis changed");
    }
    const revision =
      entry.revisions.reduce((max, r) => Math.max(max, r.revision), 0) + 1;
    const created: CoreFaqRevision = {
      faqId,
      locale,
      revision,
      sourceWorkingCopyVersion: draft.workingCopyVersion,
      question: draft.question,
      audience: draft.audience,
      answer: structuredClone(draft.answer),
    };
    entry.revisions.push(created);
    return structuredClone(created);
  }

  async getFaqEditorial(
    faqId: string,
    locale: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqEditorial>> {
    const entry = this.entry(faqId);
    const editorial = entry.editorial.get(locale);
    if (!editorial) throw httpError(404, "NOT_FOUND: masked locale 404");
    const value: CoreFaqEditorial = {
      faqId,
      locale,
      editorialState: editorial.state,
      reviewRevision: editorial.review,
      approvedRevision: editorial.approved,
      decisions: structuredClone(editorial.decisions),
    };
    return { value, etag: `"${editorial.version}"` };
  }

  async applyFaqEditorialAction(
    faqId: string,
    locale: string,
    action: CoreEditorialAction,
    etag: string,
    key?: string,
  ): Promise<Tagged<CoreFaqEditorial>> {
    void key;
    const entry = this.entry(faqId);
    const editorial = entry.editorial.get(locale);
    if (!editorial) throw httpError(404, "NOT_FOUND: masked locale 404");
    if (etag !== `"${editorial.version}"`) {
      throw httpError(409, "RESOURCE_CONFLICT: stale editorial ETag");
    }
    if (action.expectedApprovedRevision !== editorial.approved) {
      throw httpError(409, "EDITORIAL_CONFLICT: approved basis changed");
    }
    if (action.action === "submit") {
      if (editorial.state !== "draft" && editorial.state !== "approved") {
        throw httpError(409, "EDITORIAL_CONFLICT: state refuses submit");
      }
      const target = action.revision;
      if (target === null) throw httpError(422, "VALIDATION_FAILED: /revision");
      const exists = entry.revisions.some(
        (r) => r.locale === locale && r.revision === target,
      );
      if (!exists) throw httpError(404, "NOT_FOUND: revision");
      editorial.state = "in_review";
      editorial.review = target;
    } else if (action.action === "approve" || action.action === "return") {
      if (
        editorial.state !== "in_review" ||
        action.revision !== editorial.review
      ) {
        throw httpError(
          409,
          "EDITORIAL_CONFLICT: state or review target changed",
        );
      }
      if (action.action === "approve") {
        editorial.state = "approved";
        editorial.approved = action.revision;
        editorial.review = null;
      } else {
        editorial.state = "draft";
        editorial.review = null;
      }
    } else {
      editorial.state = "archived";
      editorial.review = null;
    }
    editorial.decisions.push({
      sequence: editorial.decisions.length + 1,
      action: action.action,
      revision: action.revision,
      actorId: "user-admin",
      reason: action.reason ?? null,
      createdAt: new Date().toISOString(),
    });
    editorial.version = `faqed-${faqId}-${locale}-rev-${++this.versionCounter}`;
    this.rebuildVariants(faqId);
    const value: CoreFaqEditorial = {
      faqId,
      locale,
      editorialState: editorial.state,
      reviewRevision: editorial.review,
      approvedRevision: editorial.approved,
      decisions: structuredClone(editorial.decisions),
    };
    return { value, etag: `"${editorial.version}"` };
  }

  async listFaqCategories(
    projectId: string,
    options: { includeArchived?: boolean } = {},
    _signal?: AbortSignal,
  ): Promise<CoreFaqCategory[]> {
    const items = [...this.categories.values()]
      .filter((e) => e.category.projectId === projectId)
      .filter(
        (e) => options.includeArchived || e.category.lifecycle === "active",
      )
      .map((e) => structuredClone(e.category));
    // 契约口径：categoryId 升序返回；展示顺序由 UI 客户端按 sortOrder 排。
    items.sort((a, b) => a.categoryId.localeCompare(b.categoryId));
    return items;
  }

  async createFaqCategory(
    projectId: string,
    input: { name: string; sortOrder?: number },
    key?: string,
  ): Promise<Tagged<CoreFaqCategory>> {
    void key;
    const name = input.name.trim();
    if (!name || name.length > 200)
      throw httpError(422, "VALIDATION_FAILED: /name");
    for (const entry of this.categories.values()) {
      if (entry.category.name.toLowerCase() === name.toLowerCase()) {
        throw httpError(422, "VALIDATION_FAILED: duplicate category name");
      }
    }
    const sortOrder = input.sortOrder ?? 0;
    if (
      !Number.isInteger(sortOrder) ||
      sortOrder < 0 ||
      sortOrder > 2147483647
    ) {
      throw httpError(422, "VALIDATION_FAILED: /sortOrder");
    }
    const categoryId = `cat-${randomId().slice(0, 8)}`;
    const category: CoreFaqCategory = {
      categoryId,
      projectId,
      name,
      sortOrder,
      lifecycle: "active",
      authorization: FixtureFaqService.authorized(projectId),
    };
    this.categories.set(categoryId, {
      category,
      etag: `"cat-${categoryId}-etag-1"`,
    });
    return {
      value: structuredClone(category),
      etag: `"cat-${categoryId}-etag-1"`,
    };
  }

  async getFaqCategory(
    categoryId: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqCategory>> {
    const entry = this.categories.get(categoryId);
    if (!entry) throw httpError(404, "NOT_FOUND: masked category 404");
    return { value: structuredClone(entry.category), etag: entry.etag };
  }

  async updateFaqCategory(
    categoryId: string,
    input: { name?: string; sortOrder?: number },
    etag: string,
  ): Promise<Tagged<CoreFaqCategory>> {
    const entry = this.categories.get(categoryId);
    if (!entry) throw httpError(404, "NOT_FOUND: masked category 404");
    if (entry.category.lifecycle === "archived")
      throw httpError(409, "ARCHIVED: category archived");
    if (etag !== entry.etag)
      throw httpError(412, "RESOURCE_CONFLICT: stale category ETag");
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name || name.length > 200)
        throw httpError(422, "VALIDATION_FAILED: /name");
      for (const other of this.categories.values()) {
        if (
          other.category.categoryId !== categoryId &&
          other.category.name.toLowerCase() === name.toLowerCase()
        ) {
          throw httpError(422, "VALIDATION_FAILED: duplicate category name");
        }
      }
      entry.category.name = name;
    }
    if (input.sortOrder !== undefined) {
      if (
        !Number.isInteger(input.sortOrder) ||
        input.sortOrder < 0 ||
        input.sortOrder > 2147483647
      ) {
        throw httpError(422, "VALIDATION_FAILED: /sortOrder");
      }
      entry.category.sortOrder = input.sortOrder;
    }
    entry.etag = `"cat-${categoryId}-etag-${++this.versionCounter}"`;
    for (const faqId of this.entries.keys()) this.refreshSummary(faqId);
    return { value: structuredClone(entry.category), etag: entry.etag };
  }

  async archiveFaqCategory(
    categoryId: string,
    key?: string,
  ): Promise<Tagged<CoreFaqCategory>> {
    void key;
    const entry = this.categories.get(categoryId);
    if (!entry) throw httpError(404, "NOT_FOUND: masked category 404");
    if (entry.category.lifecycle !== "archived") {
      entry.category.lifecycle = "archived";
      entry.etag = `"cat-${categoryId}-archived-${++this.versionCounter}"`;
      // 归档解除全部 FAQ 关联（ADR-033 终态）。
      for (const [faqId, assignment] of this.assignments.entries()) {
        if (assignment.ids.includes(categoryId)) {
          assignment.ids = assignment.ids.filter((id) => id !== categoryId);
          assignment.etag = `"assign-${faqId}-etag-${++this.versionCounter}"`;
          this.refreshSummary(faqId);
        }
      }
    }
    return { value: structuredClone(entry.category), etag: entry.etag };
  }

  async getFaqCategoryAssignments(
    faqId: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqCategoryAssignments>> {
    this.entry(faqId);
    const assignment = this.assignments.get(faqId) ?? {
      ids: [],
      etag: '"assign-empty-etag"',
    };
    const value: CoreFaqCategoryAssignments = {
      faqId,
      categories: this.categorySummaries(assignment.ids),
      version: assignment.etag.replace(/"/g, ""),
    };
    return { value, etag: assignment.etag };
  }

  async replaceFaqCategoryAssignments(
    faqId: string,
    categoryIds: string[],
    etag: string,
    key?: string,
  ): Promise<Tagged<CoreFaqCategoryAssignments>> {
    void key;
    this.entry(faqId);
    const assignment = this.assignments.get(faqId)!;
    if (etag !== assignment.etag)
      throw httpError(412, "RESOURCE_CONFLICT: stale assignments ETag");
    const seen = new Set<string>();
    for (const id of categoryIds) {
      if (seen.has(id))
        throw httpError(422, "VALIDATION_FAILED: duplicate categoryId");
      seen.add(id);
      const entry = this.categories.get(id);
      if (
        !entry ||
        entry.category.projectId !== FIXTURE_PROJECT_ID ||
        entry.category.lifecycle !== "active"
      ) {
        throw httpError(
          422,
          "VALIDATION_FAILED: categoryId must be an active category of the same Project",
        );
      }
    }
    assignment.ids = [...categoryIds];
    assignment.etag = `"assign-${faqId}-etag-${++this.versionCounter}"`;
    this.refreshSummary(faqId);
    return this.getFaqCategoryAssignments(faqId);
  }

  async getFaqRelatedDocuments(
    faqId: string,
    locale: string,
    revision?: number,
    _signal?: AbortSignal,
  ): Promise<CoreFaqRelatedDocument[]> {
    const entry = this.entry(faqId);
    const draft = entry.drafts.get(locale);
    const source =
      revision !== undefined
        ? entry.revisions.find(
            (r) => r.locale === locale && r.revision === revision,
          )
        : draft;
    const items: CoreFaqRelatedDocument[] = [];
    const walk = (node: unknown) => {
      const value = node as {
        type?: string;
        attrs?: Record<string, unknown>;
        content?: unknown[];
      };
      if (
        value?.type === "documentRef" &&
        typeof value.attrs?.documentId === "string"
      ) {
        const documentId = value.attrs.documentId;
        const target = FIXTURE_DOCUMENTS.find(
          (d) => d.documentId === documentId,
        );
        const referenceId =
          typeof value.attrs.id === "string"
            ? value.attrs.id
            : `ref-${documentId}`;
        if (!target || target.foreign) {
          items.push({
            referenceId,
            documentId,
            targetBlockId: null,
            state: "missing",
          });
        } else if (target.lifecycle === "archived") {
          items.push({
            referenceId,
            documentId,
            targetBlockId: null,
            state: "archived",
            title: target.title,
            summary: target.summary,
            spaceId: target.spaceId,
          });
        } else {
          items.push({
            referenceId,
            documentId,
            targetBlockId: null,
            state: "available",
            title: target.title,
            summary: target.summary,
            spaceId: target.spaceId,
          });
        }
        return;
      }
      if (Array.isArray(value?.content)) value.content.forEach(walk);
    };
    if (source) walk((source as unknown as { answer: unknown }).answer);
    return items;
  }
}

// --------------------------------------------------------------------------
// Real HTTP Core API Client Implementation
// --------------------------------------------------------------------------

export class HttpFaqService implements FaqService {
  readonly demo = false;
  private readonly baseUrl: string;
  private readonly getHeaders: () => Record<string, string>;

  constructor(
    baseUrl = "/api/v1",
    getHeaders: () => Record<string, string> = () => ({}),
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.getHeaders = getHeaders;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<{ data: T; headers: Headers }> {
    const url = `${this.baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    const { data, headers } = await requestJson<T>(url, {
      method: options.method,
      headers: {
        ...this.getHeaders(),
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers as Record<string, string> | undefined),
      },
      body: options.body as BodyInit | null | undefined,
      signal: options.signal ?? undefined,
      errorFactory: faqHttpError,
    });
    return { data, headers };
  }

  async listFaqs(
    projectId: string,
    options: FaqQueryOptions = {},
    signal?: AbortSignal,
  ): Promise<{ items: CoreFaq[]; nextCursor: string | null; total?: number }> {
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    if (options.categoryId) query.set("categoryId", options.categoryId);
    if (options.uncategorized) query.set("uncategorized", "true");
    if (options.search?.trim()) query.set("q", options.search.trim());
    if (options.editorialState)
      query.set("editorialState", options.editorialState);
    if (options.audience) query.set("audience", options.audience);
    if (options.locale) query.set("locale", options.locale);
    if (options.sort) query.set("sort", options.sort);
    if (options.order) query.set("order", options.order);
    const qs = query.toString() ? `?${query.toString()}` : "";
    const { data } = await this.request<{
      items: CoreFaq[];
      nextCursor: string | null;
      total?: number;
    }>(`/projects/${projectId}/faqs${qs}`, { signal });
    return {
      items: data.items,
      nextCursor: data.nextCursor,
      total: data.total,
    };
  }

  async getFaq(faqId: string, signal?: AbortSignal): Promise<Tagged<CoreFaq>> {
    const { data, headers } = await this.request<CoreFaq>(`/faqs/${faqId}`, {
      signal,
    });
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async createFaq(
    projectId: string,
    input: CoreCreateFaq,
    key?: string,
  ): Promise<CoreFaq> {
    const { data } = await this.request<CoreFaq>(
      `/projects/${projectId}/faqs`,
      {
        method: "POST",
        headers: { "Idempotency-Key": key ?? idempotencyKey("faqcreate") },
        body: JSON.stringify(input),
      },
    );
    return data;
  }

  async createFaqLocale(
    faqId: string,
    input: CoreCreateFaqLocale,
    key?: string,
  ): Promise<CoreFaq> {
    const { data } = await this.request<CoreFaq>(`/faqs/${faqId}/locales`, {
      method: "POST",
      headers: { "Idempotency-Key": key ?? idempotencyKey("faqlocale") },
      body: JSON.stringify(input),
    });
    return data;
  }

  async createFaqVariant(
    faqId: string,
    input: CoreCreateFaqVariant,
    key?: string,
  ): Promise<Tagged<CoreFaq>> {
    const { data, headers } = await this.request<CoreFaq>(
      `/faqs/${faqId}/variants`,
      {
        method: "POST",
        headers: { "Idempotency-Key": key ?? idempotencyKey("faqvariant") },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async getFaqWorkingCopy(
    faqId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqWorkingCopy>> {
    const { data, headers } = await this.request<CoreFaqWorkingCopy>(
      `/faqs/${faqId}/draft?locale=${encodeURIComponent(locale)}`,
      { signal },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async saveFaqWorkingCopy(
    faqId: string,
    locale: string,
    input: CoreFaqSaveWorkingCopy,
    etag: string,
  ): Promise<Tagged<CoreFaqWorkingCopy>> {
    const { data, headers } = await this.request<CoreFaqWorkingCopy>(
      `/faqs/${faqId}/draft?locale=${encodeURIComponent(locale)}`,
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async listFaqRevisions(
    faqId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<CoreFaqRevision[]> {
    const items: CoreFaqRevision[] = [];
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const query = new URLSearchParams({ locale, limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const { data } = await this.request<{
        items: CoreFaqRevision[];
        nextCursor: string | null;
      }>(`/faqs/${faqId}/revisions?${query.toString()}`, { signal });
      items.push(...data.items);
      if (data.nextCursor === cursor) break;
      cursor = data.nextCursor;
    } while (cursor);
    return items;
  }

  async createFaqRevision(
    faqId: string,
    locale: string,
    input: CoreCreateRevision,
    key?: string,
  ): Promise<CoreFaqRevision> {
    const { data } = await this.request<CoreFaqRevision>(
      `/faqs/${faqId}/revisions?locale=${encodeURIComponent(locale)}`,
      {
        method: "POST",
        headers: { "Idempotency-Key": key ?? idempotencyKey("faqfreeze") },
        body: JSON.stringify(input),
      },
    );
    return data;
  }

  async getFaqEditorial(
    faqId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqEditorial>> {
    const { data, headers } = await this.request<CoreFaqEditorial>(
      `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
      { signal },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async applyFaqEditorialAction(
    faqId: string,
    locale: string,
    action: CoreEditorialAction,
    etag: string,
    key?: string,
  ): Promise<Tagged<CoreFaqEditorial>> {
    const { data, headers } = await this.request<CoreFaqEditorial>(
      `/faqs/${faqId}/editorial?locale=${encodeURIComponent(locale)}`,
      {
        method: "POST",
        headers: {
          "If-Match": etag,
          "Idempotency-Key": key ?? idempotencyKey("faqed"),
        },
        body: JSON.stringify(action),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async listFaqCategories(
    projectId: string,
    options: { includeArchived?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<CoreFaqCategory[]> {
    const items: CoreFaqCategory[] = [];
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const query = new URLSearchParams();
      if (options.includeArchived) query.set("includeArchived", "true");
      query.set("limit", "100");
      if (cursor) query.set("cursor", cursor);
      const { data } = await this.request<{
        items: CoreFaqCategory[];
        nextCursor: string | null;
      }>(`/projects/${projectId}/faq-categories?${query.toString()}`, {
        signal,
      });
      items.push(...data.items);
      if (data.nextCursor === cursor) break;
      cursor = data.nextCursor;
    } while (cursor);
    return items;
  }

  async createFaqCategory(
    projectId: string,
    input: { name: string; sortOrder?: number },
    key?: string,
  ): Promise<Tagged<CoreFaqCategory>> {
    const { data, headers } = await this.request<CoreFaqCategory>(
      `/projects/${projectId}/faq-categories`,
      {
        method: "POST",
        headers: { "Idempotency-Key": key ?? idempotencyKey("faqcat") },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async getFaqCategory(
    categoryId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqCategory>> {
    const { data, headers } = await this.request<CoreFaqCategory>(
      `/faq-categories/${categoryId}`,
      { signal },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async updateFaqCategory(
    categoryId: string,
    input: { name?: string; sortOrder?: number },
    etag: string,
  ): Promise<Tagged<CoreFaqCategory>> {
    const { data, headers } = await this.request<CoreFaqCategory>(
      `/faq-categories/${categoryId}`,
      {
        method: "PATCH",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async archiveFaqCategory(
    categoryId: string,
    key?: string,
  ): Promise<Tagged<CoreFaqCategory>> {
    const { data, headers } = await this.request<CoreFaqCategory>(
      `/faq-categories/${categoryId}/archive`,
      {
        method: "POST",
        headers: { "Idempotency-Key": key ?? idempotencyKey("faqcatarch") },
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async getFaqCategoryAssignments(
    faqId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreFaqCategoryAssignments>> {
    const { data, headers } = await this.request<CoreFaqCategoryAssignments>(
      `/faqs/${faqId}/categories`,
      { signal },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async replaceFaqCategoryAssignments(
    faqId: string,
    categoryIds: string[],
    etag: string,
    key?: string,
  ): Promise<Tagged<CoreFaqCategoryAssignments>> {
    const { data, headers } = await this.request<CoreFaqCategoryAssignments>(
      `/faqs/${faqId}/categories`,
      {
        method: "POST",
        headers: {
          "If-Match": etag,
          "Idempotency-Key": key ?? idempotencyKey("faqassign"),
        },
        body: JSON.stringify({ categoryIds }),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async getFaqRelatedDocuments(
    faqId: string,
    locale: string,
    revision?: number,
    signal?: AbortSignal,
  ): Promise<CoreFaqRelatedDocument[]> {
    const query = new URLSearchParams({ locale });
    if (revision !== undefined) query.set("revision", String(revision));
    const { data } = await this.request<{ items: CoreFaqRelatedDocument[] }>(
      `/faqs/${faqId}/related-documents?${query.toString()}`,
      { signal },
    );
    return data.items;
  }
}
