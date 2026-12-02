import { createCoreClient, type components } from "@docfabric/core-client";
import { FIXTURE_DOCUMENTS } from "../fixtures/mockData.ts";
import { canonicalJsonString } from "../utils/canonicalJson.ts";
import { isContentSlug } from "./contentSlug.ts";
import {
  AiServiceError,
  type AiJob,
  type AiJobList,
  type ListAiJobsQuery,
} from "./aiService.ts";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

type Schemas = components["schemas"];

export type GenerateFaqDraftsRequest = Schemas["GenerateFaqDraftsRequest"];
export type AiFaqDraftBasis = GenerateFaqDraftsRequest["basis"];
export type CommitAiFaqDraftItem = Schemas["CommitAiFaqDraftItem"];
export type CommitAiFaqDraftsRequest = Schemas["CommitAiFaqDraftsRequest"];
export type CommitAiFaqDraftResultItem = Schemas["CommitAiFaqDraftResultItem"];
export type CommitAiFaqDraftsResult = Schemas["CommitAiFaqDraftsResult"];
export type GenerateApiGuideRequest = Schemas["GenerateApiGuideRequest"];
export type AiGuideStyle = GenerateApiGuideRequest["guideStyle"];
export type CommitAiApiGuideRequest = Schemas["CommitAiApiGuideRequest"];
export type CommitAiApiGuideResult = Schemas["CommitAiApiGuideResult"];
export type AiFaqAudience = Schemas["Audience"];
export type EditorialKDoc = Schemas["EditorialKDoc"];

export interface CrossEntityWarning {
  code: string;
  documentId?: string;
  message: string;
}

export interface StagedFaqDraftItem {
  draftKey: string;
  question: string;
  answerKdoc: Record<string, unknown>;
  answerSummary: string;
  suggestedSourceDocumentIds: string[];
}

export interface StagedFaqDraftsPayload {
  items: StagedFaqDraftItem[];
  warnings: CrossEntityWarning[];
  sourceDocumentIds: string[];
  locale: string;
  basis: AiFaqDraftBasis;
  defaultCategoryIds: string[];
  model: string;
}

export interface StagedApiGuidePayload {
  apiDefinitionId: string;
  sourceRevision: number;
  targetSpaceId: string;
  parentNodeId: string | null;
  locale: string;
  guideStyle: AiGuideStyle;
  title: string;
  suggestedSlug: string;
  body: Record<string, unknown>;
  warnings: CrossEntityWarning[];
  referencedOperationIds: string[];
  model: string;
}

type CrossEntityProblemBody = Schemas["Problem"] &
  Partial<Pick<Schemas["InvalidProblem"], "errors">> & {
    message?: string;
    detail?: string;
  };

export function describeCrossEntityAiProblem(
  status: number,
  problem: CrossEntityProblemBody | undefined,
): string {
  const pointer = problem?.errors?.[0]?.pointer ?? "";
  const slugIssue = problem?.errors?.find(
    (entry) => entry.code === "slug_taken" || entry.pointer?.includes("slug"),
  );
  if (status === 429 || problem?.code === "AI_RATE_LIMITED") {
    return "AI 请求过于频繁（429 限流），请稍后再试。";
  }
  if (status === 503 || problem?.code === "AI_UNAVAILABLE") {
    return "AI 模型服务当前不可用（503），请稍后重试。";
  }
  switch (problem?.code) {
    case "UNAUTHENTICATED":
      return "登录已失效，请重新登录。";
    case "FORBIDDEN":
      return "当前账号没有此 AI 操作权限。";
    case "AI_FEATURE_DISABLED":
      return "当前组织或项目未开启 AI 写作功能开关。";
    case "NOT_FOUND":
      return "目标项目、API 定义或 AI 任务不可用。";
    case "ARCHIVED":
      return "项目、API 定义或目标知识空间已归档，AI 生成与提交操作已冻结。";
    case "AI_JOB_ALREADY_APPLIED":
      return "该 AI 任务已提交采纳，不可重复创建草稿，请刷新列表查看。";
    case "AI_JOB_NOT_APPLICABLE":
      return "该 AI 任务当前不可提交（尚未成功完成、任务类型不匹配或已处理），请刷新任务状态。";
    case "AI_JOB_NOT_CANCELLABLE":
      return "该 AI 任务已进入终态，无法取消。";
    case "IDEMPOTENCY_KEY_REUSED":
    case "IDEMPOTENCY_KEY_PENDING":
      return "幂等键冲突或任务正在排队处理中，请稍候或重试。";
    case "AI_SOURCE_SCOPE_INVALID":
      return "所选源范围不可用或无权访问（请确认源文档、API 修订、操作子集、目标知识空间与父节点均有效且未归档）。";
    case "VALIDATION_FAILED":
      if (slugIssue?.code === "slug_taken") {
        return "该 Slug 已在目标知识空间内使用（slug_taken），请更换 Slug 或留空由系统自动生成。";
      }
      if (slugIssue || pointer.includes("slug")) {
        return "Slug 格式无效：仅允许小写英文字母、数字与连字符（最多 64 字符）。";
      }
      if (pointer.includes("sourceDocumentIds")) {
        return "源文档选择无效：每次最多选择 1–5 篇去重后的有效文档。";
      }
      if (pointer.includes("operationIds")) {
        return "操作子集无效：每次最多选择 1–30 个当前修订内的唯一操作。";
      }
      if (pointer.includes("guideStyle")) {
        return "指南风格无效，请从快速入门、集成指南或接口概览中选择。";
      }
      if (pointer.includes("title")) {
        return "文档标题不能为空且长度须在 1–200 字符之间。";
      }
      if (
        pointer.includes("targetSpaceId") ||
        pointer.includes("parentNodeId")
      ) {
        return "目标知识空间或父节点无效，请重新选择。";
      }
      if (pointer.includes("body")) {
        return "生成正文未通过 KDoc V1 安全校验，请重新生成后重试。";
      }
      if (pointer.includes("guidance")) {
        return "补充指令长度不能超过 500 个字符。";
      }
      if (pointer.includes("maxItems")) {
        return "生成数量上限须为 1–15 的整数。";
      }
      if (pointer.includes("question")) {
        return "FAQ 问题不能为空且长度须在 1–300 字符之间。";
      }
      if (
        pointer.includes("answerParagraphs") ||
        pointer.includes("answerKdoc")
      ) {
        return "FAQ 答案内容不能为空（1–40 段，每段不超过 5000 字符）。";
      }
      if (pointer.includes("category")) {
        return "所选 FAQ 分类无效或已归档，请刷新分类列表后重试。";
      }
      return "输入参数未通过服务端校验，请检查标出字段。";
    default:
      if (status === 403) return "当前账号没有此 AI 操作权限（403）。";
      if (status === 409) return "当前状态与操作冲突（409），请刷新后重试。";
      if (status === 422) return "请求参数校验失败（422），请核对输入内容。";
      return `AI 跨实体生成请求失败（HTTP ${status}）。`;
  }
}

export class AiCrossEntityError extends AiServiceError {
  constructor(status: number, problem: CrossEntityProblemBody | undefined) {
    super(status, problem);
    this.name = "AiCrossEntityError";
    this.message = describeCrossEntityAiProblem(status, problem);
  }
}

function requireCrossEntityJson<T>(
  data: T | undefined,
  error: CrossEntityProblemBody | undefined,
  response: Response,
): T {
  if (!response.ok || data === undefined) {
    throw new AiCrossEntityError(response.status, error);
  }
  return data;
}

function extractInlineText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const record = node as Record<string, unknown>;
  if (record.type === "text" && typeof record.text === "string") {
    return record.text;
  }
  if (Array.isArray(record.content)) {
    return record.content.map(extractInlineText).join("");
  }
  return "";
}

/**
 * 从 Worker 暂存的 KDoc V1 正文中提取可编辑的纯文本段落数组。
 * 若 KDoc 为空或结构不可解析，回退到 answerSummary。
 */
export function extractPlainParagraphsFromKdoc(
  kdoc: unknown,
  fallbackSummary = "",
): string[] {
  if (kdoc && typeof kdoc === "object" && !Array.isArray(kdoc)) {
    const content = (kdoc as Record<string, unknown>).content;
    if (Array.isArray(content)) {
      const paragraphs: string[] = [];
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        const blockRecord = block as Record<string, unknown>;
        if (
          blockRecord.type === "bulletList" ||
          blockRecord.type === "orderedList"
        ) {
          if (Array.isArray(blockRecord.content)) {
            for (const item of blockRecord.content) {
              const text = extractInlineText(item).trim();
              if (text) paragraphs.push(text);
            }
          }
          continue;
        }
        const text = extractInlineText(blockRecord).trim();
        if (text) paragraphs.push(text);
      }
      if (paragraphs.length > 0) return paragraphs;
    }
  }
  const summary = fallbackSummary.trim();
  return summary ? [summary] : [];
}

/**
 * 解析 `AiJob.resultPayload`（针对 `generate_faq_drafts`）。
 */
export function parseFaqDraftsResultPayload(
  payload: unknown,
): StagedFaqDraftsPayload | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const obj = payload as Record<string, unknown>;
  if (!Array.isArray(obj.items)) return null;

  const items: StagedFaqDraftItem[] = [];
  for (const rawItem of obj.items) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const draftKey =
      typeof item.draftKey === "string" ? item.draftKey.trim() : "";
    const question =
      typeof item.question === "string" ? item.question.trim() : "";
    const answerKdoc =
      item.answerKdoc &&
      typeof item.answerKdoc === "object" &&
      !Array.isArray(item.answerKdoc)
        ? (item.answerKdoc as Record<string, unknown>)
        : null;
    if (!draftKey || !question || !answerKdoc) continue;
    const answerSummary =
      typeof item.answerSummary === "string"
        ? item.answerSummary
        : extractPlainParagraphsFromKdoc(answerKdoc).join(" ");
    const suggestedSourceDocumentIds = Array.isArray(
      item.suggestedSourceDocumentIds,
    )
      ? item.suggestedSourceDocumentIds.filter(
          (id): id is string => typeof id === "string" && id.trim() !== "",
        )
      : [];
    items.push({
      draftKey,
      question,
      answerKdoc,
      answerSummary,
      suggestedSourceDocumentIds,
    });
  }

  if (items.length === 0) return null;

  const warnings: CrossEntityWarning[] = Array.isArray(obj.warnings)
    ? obj.warnings
        .filter(
          (w): w is Record<string, unknown> =>
            Boolean(w) && typeof w === "object" && !Array.isArray(w),
        )
        .map((w) => ({
          code: typeof w.code === "string" ? w.code : "warning",
          documentId:
            typeof w.documentId === "string" ? w.documentId : undefined,
          message:
            typeof w.message === "string"
              ? w.message
              : "部分源内容已按长度预算截断处理。",
        }))
    : [];

  const sourceDocumentIds = Array.isArray(obj.sourceDocumentIds)
    ? obj.sourceDocumentIds.filter(
        (id): id is string => typeof id === "string" && id.trim() !== "",
      )
    : [];
  const defaultCategoryIds = Array.isArray(obj.defaultCategoryIds)
    ? obj.defaultCategoryIds.filter(
        (id): id is string => typeof id === "string" && id.trim() !== "",
      )
    : [];

  return {
    items,
    warnings,
    sourceDocumentIds,
    locale: typeof obj.locale === "string" ? obj.locale : "zh-CN",
    basis:
      obj.basis === "approved_revision" ? "approved_revision" : "working_copy",
    defaultCategoryIds,
    model: typeof obj.model === "string" ? obj.model : "",
  };
}

function parseCrossEntityWarnings(rawWarnings: unknown): CrossEntityWarning[] {
  if (!Array.isArray(rawWarnings)) return [];
  return rawWarnings
    .filter(
      (w): w is Record<string, unknown> =>
        Boolean(w) && typeof w === "object" && !Array.isArray(w),
    )
    .map((w) => ({
      code: typeof w.code === "string" ? w.code : "warning",
      documentId: typeof w.documentId === "string" ? w.documentId : undefined,
      message:
        typeof w.message === "string"
          ? w.message
          : "部分源内容已按长度预算截断处理。",
    }));
}

function normalizeGuideStyle(raw: unknown): AiGuideStyle {
  if (
    raw === "integration" ||
    raw === "reference_overview" ||
    raw === "quickstart"
  ) {
    return raw;
  }
  return "quickstart";
}

/**
 * 解析 `AiJob.resultPayload`（针对 `generate_api_guide`）。
 */
export function parseApiGuideResultPayload(
  payload: unknown,
): StagedApiGuidePayload | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const obj = payload as Record<string, unknown>;
  const body =
    obj.body && typeof obj.body === "object" && !Array.isArray(obj.body)
      ? (obj.body as Record<string, unknown>)
      : null;
  if (!body || !Array.isArray(body.content)) return null;

  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  if (!title) return null;

  const sourceRevision =
    typeof obj.sourceRevision === "number" &&
    Number.isInteger(obj.sourceRevision) &&
    obj.sourceRevision >= 1
      ? obj.sourceRevision
      : 1;

  const referencedOperationIds = Array.isArray(obj.referencedOperationIds)
    ? obj.referencedOperationIds.filter(
        (id): id is string => typeof id === "string" && id.trim() !== "",
      )
    : [];

  return {
    apiDefinitionId:
      typeof obj.apiDefinitionId === "string" ? obj.apiDefinitionId : "",
    sourceRevision,
    targetSpaceId:
      typeof obj.targetSpaceId === "string" ? obj.targetSpaceId : "",
    parentNodeId:
      typeof obj.parentNodeId === "string" && obj.parentNodeId.trim() !== ""
        ? obj.parentNodeId
        : null,
    locale: typeof obj.locale === "string" ? obj.locale : "zh-CN",
    guideStyle: normalizeGuideStyle(obj.guideStyle),
    title,
    suggestedSlug:
      typeof obj.suggestedSlug === "string" ? obj.suggestedSlug.trim() : "",
    body,
    warnings: parseCrossEntityWarnings(obj.warnings),
    referencedOperationIds,
    model: typeof obj.model === "string" ? obj.model : "",
  };
}

export interface AiCrossEntityService {
  readonly demo: boolean;
  generateProjectFaqDrafts(
    projectId: string,
    body: GenerateFaqDraftsRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<AiJob>;
  commitAiFaqDraftsJob(
    jobId: string,
    body: CommitAiFaqDraftsRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<CommitAiFaqDraftsResult>;
  generateApiDefinitionGuide(
    apiDefinitionId: string,
    revision: number,
    body: GenerateApiGuideRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<AiJob>;
  commitAiApiGuideJob(
    jobId: string,
    body: CommitAiApiGuideRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<CommitAiApiGuideResult>;
  getAiJob(jobId: string, signal?: AbortSignal): Promise<AiJob>;
  listProjectAiJobs(
    projectId: string,
    query?: ListAiJobsQuery,
    signal?: AbortSignal,
  ): Promise<AiJobList>;
  cancelAiJob(jobId: string, signal?: AbortSignal): Promise<AiJob>;
}

export class HttpAiCrossEntityService implements AiCrossEntityService {
  readonly demo = false;
  private readonly client: ReturnType<typeof createCoreClient>;
  private readonly getHeaders?: () => HeadersInit;

  constructor(
    baseUrl: string = DEFAULT_API_BASE_URL,
    getHeaders?: () => HeadersInit,
  ) {
    this.getHeaders = getHeaders;
    this.client = createCoreClient({
      baseUrl,
      fetch: (request) => {
        if (!this.getHeaders) return apiFetch(request);
        const merged = new Headers(this.getHeaders());
        request.headers.forEach((v, k) => merged.set(k, v));
        return apiFetch(new Request(request, { headers: merged }));
      },
    });
  }

  async generateProjectFaqDrafts(
    projectId: string,
    body: GenerateFaqDraftsRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<AiJob> {
    const { data, error, response } = await this.client.POST(
      "/projects/{projectId}/ai/generate-faq-drafts",
      {
        params: {
          path: { projectId },
          header: { "Idempotency-Key": idempotencyKey },
        },
        body,
        signal,
      },
    );
    return requireCrossEntityJson(
      data,
      error as CrossEntityProblemBody | undefined,
      response,
    );
  }

  async commitAiFaqDraftsJob(
    jobId: string,
    body: CommitAiFaqDraftsRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<CommitAiFaqDraftsResult> {
    const { data, error, response } = await this.client.POST(
      "/ai/jobs/{jobId}/commit-faq-drafts",
      {
        params: {
          path: { jobId },
          header: { "Idempotency-Key": idempotencyKey },
        },
        body,
        signal,
      },
    );
    return requireCrossEntityJson(
      data,
      error as CrossEntityProblemBody | undefined,
      response,
    );
  }

  async generateApiDefinitionGuide(
    apiDefinitionId: string,
    revision: number,
    body: GenerateApiGuideRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<AiJob> {
    const { data, error, response } = await this.client.POST(
      "/api-definitions/{apiDefinitionId}/revisions/{revision}/ai/generate-guide",
      {
        params: {
          path: { apiDefinitionId, revision },
          header: { "Idempotency-Key": idempotencyKey },
        },
        body,
        signal,
      },
    );
    return requireCrossEntityJson(
      data,
      error as CrossEntityProblemBody | undefined,
      response,
    );
  }

  async commitAiApiGuideJob(
    jobId: string,
    body: CommitAiApiGuideRequest,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<CommitAiApiGuideResult> {
    const { data, error, response } = await this.client.POST(
      "/ai/jobs/{jobId}/commit-api-guide",
      {
        params: {
          path: { jobId },
          header: { "Idempotency-Key": idempotencyKey },
        },
        body,
        signal,
      },
    );
    return requireCrossEntityJson(
      data,
      error as CrossEntityProblemBody | undefined,
      response,
    );
  }

  async getAiJob(jobId: string, signal?: AbortSignal): Promise<AiJob> {
    const { data, error, response } = await this.client.GET(
      "/ai/jobs/{jobId}",
      {
        params: { path: { jobId } },
        signal,
      },
    );
    return requireCrossEntityJson(
      data,
      error as CrossEntityProblemBody | undefined,
      response,
    );
  }

  async listProjectAiJobs(
    projectId: string,
    query?: ListAiJobsQuery,
    signal?: AbortSignal,
  ): Promise<AiJobList> {
    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/ai/jobs",
      {
        params: { path: { projectId }, query },
        signal,
      },
    );
    return requireCrossEntityJson(
      data,
      error as CrossEntityProblemBody | undefined,
      response,
    );
  }

  async cancelAiJob(jobId: string, signal?: AbortSignal): Promise<AiJob> {
    const { data, error, response } = await this.client.POST(
      "/ai/jobs/{jobId}/cancel",
      {
        params: { path: { jobId } },
        signal,
      },
    );
    return requireCrossEntityJson(
      data,
      error as CrossEntityProblemBody | undefined,
      response,
    );
  }
}

export const aiCrossEntityService = new HttpAiCrossEntityService();

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

function buildFixtureKdocFromParagraphs(
  prefix: string,
  paragraphs: string[],
): Record<string, unknown> {
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: paragraphs.map((text, idx) => ({
      type: "paragraph",
      id: `${prefix}_p${idx + 1}`,
      content: [{ type: "text", text }],
    })),
  };
}

function buildFixtureStagedPayload(
  input: GenerateFaqDraftsRequest,
  forceTruncated: boolean,
): StagedFaqDraftsPayload {
  const docTitles = input.sourceDocumentIds.map((docId) => {
    const matched = FIXTURE_DOCUMENTS.find((d) => d.id === docId);
    return {
      id: docId,
      title: matched?.title ?? `文档 ${docId}`,
    };
  });

  const primaryDoc = docTitles[0] ?? {
    id: input.sourceDocumentIds[0],
    title: "源文档",
  };
  const secondaryDoc = docTitles[1] ?? primaryDoc;

  const baseCandidates: StagedFaqDraftItem[] = [
    {
      draftKey: "faq_1",
      question: `如何基于「${primaryDoc.title}」完成初始权限与范围配置？`,
      answerKdoc: buildFixtureKdocFromParagraphs("fx_faq_1", [
        `请先在项目管理台确认当前成员所属空间角色，避免以只读（viewer）身份触发配置变更。`,
        `核对目标语言（${input.locale}）对应的工作副本或已批准修订后再进行发布前校验。`,
      ]),
      answerSummary:
        "在项目管理台确认成员所属空间角色与目标语言基线后再执行配置变更。",
      suggestedSourceDocumentIds: [primaryDoc.id],
    },
    {
      draftKey: "faq_2",
      question: `编辑「${secondaryDoc.title}」草稿是否会立即影响线上站点？`,
      answerKdoc: buildFixtureKdocFromParagraphs("fx_faq_2", [
        "不会。WorkingCopy 保存草稿不会自动生成不可变 Revision，也不会触发审核或更新线上 Publication。",
        "仅当通过审核批准并在站点执行发布构建与激活后，读者端内容才会更新。",
      ]),
      answerSummary:
        "保存草稿不会生成 Revision 或自动发布，需经审核批准并构建激活后生效。",
      suggestedSourceDocumentIds:
        secondaryDoc.id === primaryDoc.id
          ? [primaryDoc.id]
          : [primaryDoc.id, secondaryDoc.id],
    },
    {
      draftKey: "faq_3",
      question: `多文档批量整理时，如何确保「${primaryDoc.title}」等资料保持来源可追溯？`,
      answerKdoc: buildFixtureKdocFromParagraphs("fx_faq_3", [
        "在批量确认弹窗中保留「关联源文档」开关，系统会在每条 FAQ 答案末尾自动附加受控 documentLink 引用段落。",
        "若源文档后续被移入回收站或调整权限，校验机制会阻止失效引用进入已批准版本。",
      ]),
      answerSummary:
        "开启关联源文档可在答案末尾自动附加受控 documentLink 引用，保障来源可追溯。",
      suggestedSourceDocumentIds: docTitles.map((d) => d.id),
    },
  ];

  const count = Math.max(1, Math.min(input.maxItems || 6, 15));
  const items: StagedFaqDraftItem[] = [];
  for (let i = 0; i < Math.min(count, 6); i += 1) {
    if (i < baseCandidates.length) {
      items.push(baseCandidates[i]);
    } else {
      const refDoc = docTitles[i % docTitles.length] ?? primaryDoc;
      const key = `faq_${i + 1}`;
      items.push({
        draftKey: key,
        question: `补充常见问题 #${i + 1}：如何排查「${refDoc.title}」中的常见限制？`,
        answerKdoc: buildFixtureKdocFromParagraphs(`fx_${key}`, [
          `请参照「${refDoc.title}」确认前置依赖与权限边界（${input.guidance?.trim() ? `补充要求：${input.guidance.trim()}` : "默认标准口吻"}）。`,
        ]),
        answerSummary: `参照「${refDoc.title}」确认前置依赖与权限边界。`,
        suggestedSourceDocumentIds: [refDoc.id],
      });
    }
  }

  const warnings: CrossEntityWarning[] =
    forceTruncated || input.sourceDocumentIds.length > 2
      ? [
          {
            code: "source_truncated",
            documentId: primaryDoc.id,
            message: `「${primaryDoc.title}」等源文档正文超出 48,000 字符总输入预算，已按篇均分截断后生成候选 FAQ。`,
          },
        ]
      : [];

  return {
    items,
    warnings,
    sourceDocumentIds: [...input.sourceDocumentIds],
    locale: input.locale,
    basis: input.basis ?? "working_copy",
    defaultCategoryIds: [...(input.defaultCategoryIds ?? [])],
    model: "gpt-4o-mini (fixture)",
  };
}

function buildFixtureGuidePayload(
  apiDefinitionId: string,
  revision: number,
  input: GenerateApiGuideRequest,
  outcome: "succeed" | "fail" | "truncated" | "stripped" | "both_warnings",
): StagedApiGuidePayload {
  const ops =
    input.operationIds && input.operationIds.length > 0
      ? input.operationIds
      : apiDefinitionId === "api-airplm-contract"
        ? ["listPets", "createPet"]
        : ["listProjects", "listMembers"];
  const primaryOp = ops[0] ?? "listPets";
  const secondaryOp = ops[1];

  const styleTitleMap: Record<AiGuideStyle, string> = {
    quickstart: "API 快速入门指南",
    integration: "API 业务集成指南",
    reference_overview: "API 核心接口概览",
  };
  const title = `${styleTitleMap[input.guideStyle]}（修订 #${revision}）`;
  const suggestedSlug = `api-${input.guideStyle.replace(/_/g, "-")}-r${revision}`;

  const content: Array<Record<string, unknown>> = [
    {
      type: "heading",
      id: "fx_g_h1",
      attrs: { level: 2 },
      content: [{ type: "text", text: "1. 接入准备与认证说明" }],
    },
    {
      type: "paragraph",
      id: "fx_g_p1",
      content: [
        {
          type: "text",
          text: `本指南基于 API 定义 ${apiDefinitionId} 修订 #${revision} 生成（语言：${input.locale}，模式：${input.guideStyle}）。${input.guidance?.trim() ? `补充要求：${input.guidance.trim()}` : ""}`,
        },
      ],
    },
    {
      type: "callout",
      id: "fx_g_c1",
      attrs: { kind: "info" },
      content: [
        {
          type: "paragraph",
          id: "fx_g_cp1",
          content: [
            {
              type: "text",
              text: "请先在项目或个人凭证中申请访问令牌，并在请求头携带 Authorization: Bearer <token>。",
            },
          ],
        },
      ],
    },
    {
      type: "heading",
      id: "fx_g_h2",
      attrs: { level: 2 },
      content: [{ type: "text", text: "2. 核心接口调用" }],
    },
    {
      type: "apiRef",
      id: "fx_g_api1",
      attrs: {
        apiDefinitionId,
        operationId: primaryOp,
      },
    },
  ];

  if (secondaryOp) {
    content.push({
      type: "apiRef",
      id: "fx_g_api2",
      attrs: {
        apiDefinitionId,
        operationId: secondaryOp,
      },
    });
  }

  content.push({
    type: "codeBlock",
    id: "fx_g_code1",
    attrs: { language: "bash", wrap: false },
    content: [
      {
        type: "text",
        text: `curl -sS -H "Authorization: Bearer <TOKEN>" https://api.airplm.example.com/v1`,
      },
    ],
  });

  const warnings: CrossEntityWarning[] = [];
  if (
    outcome === "truncated" ||
    outcome === "both_warnings" ||
    (input.operationIds?.length ?? 0) > 10
  ) {
    warnings.push({
      code: "contract_truncated",
      message:
        "OpenAPI 契约摘要超出 48,000 字符总预算，已按操作边界截断后生成指南。",
    });
  }
  if (outcome === "stripped" || outcome === "both_warnings") {
    warnings.push({
      code: "invalid_api_ref_stripped",
      message:
        "模型输出包含 1 个不在当前修订操作白名单内的 apiRef 引用（inventedOperation），已安全降级剔除。",
    });
  }

  return {
    apiDefinitionId,
    sourceRevision: revision,
    targetSpaceId: input.targetSpaceId,
    parentNodeId: input.parentNodeId ?? null,
    locale: input.locale,
    guideStyle: input.guideStyle,
    title,
    suggestedSlug,
    body: {
      schema: "kdoc",
      version: 1,
      type: "document",
      content,
    },
    warnings,
    referencedOperationIds: ops.slice(0, 2),
    model: "gpt-4o-mini (fixture)",
  };
}

export interface FixtureAiCrossEntityOptions {
  seedPendingJob?: boolean;
}

/**
 * `?demo=fixture` 本地状态机：模拟入队 → queued → running → succeeded 轮询、
 * 取消、幂等回放、已提交 409 AI_JOB_ALREADY_APPLIED 冲突、slug_taken 422 与权限/归档校验。
 */
export class FixtureAiCrossEntityService implements AiCrossEntityService {
  readonly demo = true;
  private role: "administrator" | "editor" | "reviewer" | "viewer" =
    "administrator";
  private archived = false;
  private orgAiEnabled = true;
  private authoringEnabled = true;
  private spaceWritable = true;
  private nextOutcome:
    "succeed" | "fail" | "truncated" | "stripped" | "both_warnings" = "succeed";
  private jobSeq = 1;
  private faqSeq = 1;
  private docSeq = 1;
  private jobs: Map<string, AiJob> = new Map();
  private pollCounts: Map<string, number> = new Map();
  private takenSlugsBySpace: Map<string, Set<string>> = new Map([
    ["space-dev-knowledge", new Set(["taken-slug"])],
    ["space-user-guide", new Set(["taken-slug"])],
  ]);
  private enqueueReplay: Map<
    string,
    { scopeKey: string; fingerprint: string; jobId: string }
  > = new Map();
  private commitReplay: Map<
    string,
    { jobId: string; fingerprint: string; result: CommitAiFaqDraftsResult }
  > = new Map();
  private guideCommitReplay: Map<
    string,
    { jobId: string; fingerprint: string; result: CommitAiApiGuideResult }
  > = new Map();

  constructor(options: FixtureAiCrossEntityOptions = {}) {
    if (options.seedPendingJob) {
      this.seedDemoPendingJob();
    }
  }

  private seedDemoPendingJob() {
    const now = "2026-12-02T09:30:00Z";
    const staged = buildFixtureStagedPayload(
      {
        sourceDocumentIds: ["doc-1", "doc-2"],
        locale: "zh-CN",
        basis: "working_copy",
        maxItems: 3,
        defaultCategoryIds: [],
      },
      true,
    );
    const seededFaq: AiJob = {
      jobId: "aij-fixture-faq-pending-1",
      organizationId: "org-1",
      projectId: "project-airplm",
      createdByUserId: "user-fixture",
      jobType: "generate_faq_drafts",
      status: "succeeded",
      targetKind: "project",
      targetId: "project-airplm",
      progressCurrent: 1,
      progressTotal: 1,
      attempts: 1,
      maxAttempts: 3,
      inputPayload: {
        sourceDocumentIds: ["doc-1", "doc-2"],
        locale: "zh-CN",
        basis: "working_copy",
        maxItems: 3,
        defaultCategoryIds: [],
      },
      resultPayload: staged as unknown as Record<string, unknown>,
      errorCode: null,
      errorMessage: null,
      appliedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(seededFaq.jobId, seededFaq);

    const stagedGuide = buildFixtureGuidePayload(
      "api-airplm-contract",
      2,
      {
        targetSpaceId: "space-dev-knowledge",
        parentNodeId: null,
        locale: "zh-CN",
        operationIds: ["listPets", "createPet"],
        guideStyle: "quickstart",
      },
      "both_warnings",
    );
    const seededGuide: AiJob = {
      jobId: "aij-fixture-guide-pending-1",
      organizationId: "org-1",
      projectId: "project-airplm",
      createdByUserId: "user-fixture",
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
        targetSpaceId: "space-dev-knowledge",
        parentNodeId: null,
        locale: "zh-CN",
        operationIds: ["listPets", "createPet"],
        guideStyle: "quickstart",
      },
      resultPayload: stagedGuide as unknown as Record<string, unknown>,
      errorCode: null,
      errorMessage: null,
      appliedAt: null,
      createdAt: "2026-12-02T09:35:00Z",
      updatedAt: "2026-12-02T09:35:00Z",
    };
    this.jobs.set(seededGuide.jobId, seededGuide);
  }

  setRole(role: "administrator" | "editor" | "reviewer" | "viewer") {
    this.role = role;
  }

  setArchived(archived: boolean) {
    this.archived = archived;
  }

  setAiEnabled(orgAiEnabled: boolean, authoringEnabled: boolean) {
    this.orgAiEnabled = orgAiEnabled;
    this.authoringEnabled = authoringEnabled;
  }

  setSpaceWritable(writable: boolean) {
    this.spaceWritable = writable;
  }

  markSlugTaken(spaceId: string, slug: string) {
    const existing = this.takenSlugsBySpace.get(spaceId) ?? new Set<string>();
    existing.add(slug);
    this.takenSlugsBySpace.set(spaceId, existing);
  }

  setNextGenerationOutcome(
    outcome: "succeed" | "fail" | "truncated" | "stripped" | "both_warnings",
  ) {
    this.nextOutcome = outcome;
  }

  private problem(
    status: number,
    code: string,
    pointer?: string,
    errorCode: "invalid" | "slug_taken" = "invalid",
  ): never {
    throw new AiCrossEntityError(status, {
      type: `urn:docfabric:problem:${code.toLowerCase()}`,
      title: code,
      status,
      code,
      traceId: "fixture-cross-entity",
      ...(pointer ? { errors: [{ pointer, code: errorCode }] } : {}),
    });
  }

  private assertMutableAndEnabled() {
    if (this.role === "viewer") this.problem(403, "FORBIDDEN");
    if (this.archived) this.problem(409, "ARCHIVED");
    if (!this.orgAiEnabled || !this.authoringEnabled) {
      this.problem(403, "AI_FEATURE_DISABLED");
    }
  }

  async generateProjectFaqDrafts(
    projectId: string,
    body: GenerateFaqDraftsRequest,
    idempotencyKey: string,
  ): Promise<AiJob> {
    this.assertMutableAndEnabled();
    if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
      this.problem(422, "VALIDATION_FAILED", "/Idempotency-Key");
    }

    const dedupedDocs = Array.from(
      new Set(body.sourceDocumentIds.map((id) => id.trim()).filter(Boolean)),
    );
    if (dedupedDocs.length < 1 || dedupedDocs.length > 5) {
      this.problem(422, "VALIDATION_FAILED", "/sourceDocumentIds");
    }
    if (!body.locale.trim()) {
      this.problem(422, "VALIDATION_FAILED", "/locale");
    }
    if (
      !Number.isInteger(body.maxItems) ||
      body.maxItems < 1 ||
      body.maxItems > 15
    ) {
      this.problem(422, "VALIDATION_FAILED", "/maxItems");
    }
    if (body.guidance && body.guidance.length > 500) {
      this.problem(422, "VALIDATION_FAILED", "/guidance");
    }

    const normalizedBody: GenerateFaqDraftsRequest = {
      sourceDocumentIds: dedupedDocs,
      locale: body.locale.trim(),
      basis: body.basis ?? "working_copy",
      maxItems: body.maxItems ?? 6,
      defaultCategoryIds: body.defaultCategoryIds ?? [],
      ...(body.guidance ? { guidance: body.guidance } : {}),
    };

    const fingerprint = canonicalJsonString(normalizedBody);
    const replay = this.enqueueReplay.get(idempotencyKey);
    if (replay) {
      if (
        replay.scopeKey !== `faq:${projectId}` ||
        replay.fingerprint !== fingerprint
      ) {
        this.problem(409, "IDEMPOTENCY_KEY_REUSED");
      }
      const existing = this.jobs.get(replay.jobId);
      if (existing) return structuredClone(existing);
    }

    const jobId = `aij-fixture-faq-${this.jobSeq++}`;
    const now = new Date().toISOString();
    const job: AiJob = {
      jobId,
      organizationId: "org-1",
      projectId,
      createdByUserId: "user-fixture",
      jobType: "generate_faq_drafts",
      status: "queued",
      targetKind: "project",
      targetId: projectId,
      progressCurrent: 0,
      progressTotal: 1,
      attempts: 0,
      maxAttempts: 3,
      inputPayload: normalizedBody as unknown as Record<string, unknown>,
      resultPayload: null,
      errorCode: null,
      errorMessage: null,
      appliedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(jobId, job);
    this.pollCounts.set(jobId, 0);
    this.enqueueReplay.set(idempotencyKey, {
      scopeKey: `faq:${projectId}`,
      fingerprint,
      jobId,
    });
    return structuredClone(job);
  }

  async generateApiDefinitionGuide(
    apiDefinitionId: string,
    revision: number,
    body: GenerateApiGuideRequest,
    idempotencyKey: string,
  ): Promise<AiJob> {
    this.assertMutableAndEnabled();
    if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
      this.problem(422, "VALIDATION_FAILED", "/Idempotency-Key");
    }
    if (!apiDefinitionId.trim()) {
      this.problem(404, "NOT_FOUND");
    }
    if (!Number.isInteger(revision) || revision < 1) {
      this.problem(422, "AI_SOURCE_SCOPE_INVALID");
    }
    if (!body.targetSpaceId?.trim()) {
      this.problem(422, "VALIDATION_FAILED", "/targetSpaceId");
    }
    if (!body.locale?.trim()) {
      this.problem(422, "VALIDATION_FAILED", "/locale");
    }
    const style = normalizeGuideStyle(body.guideStyle);
    if (
      body.guideStyle !== "quickstart" &&
      body.guideStyle !== "integration" &&
      body.guideStyle !== "reference_overview"
    ) {
      this.problem(422, "VALIDATION_FAILED", "/guideStyle");
    }
    if (body.guidance && body.guidance.length > 500) {
      this.problem(422, "VALIDATION_FAILED", "/guidance");
    }
    let normalizedOps: string[] | undefined;
    if (body.operationIds !== undefined) {
      const uniqueOps = Array.from(
        new Set(body.operationIds.map((op) => op.trim()).filter(Boolean)),
      );
      if (
        uniqueOps.length < 1 ||
        uniqueOps.length > 30 ||
        uniqueOps.length !== body.operationIds.length
      ) {
        this.problem(422, "VALIDATION_FAILED", "/operationIds");
      }
      if (uniqueOps.includes("missingOp")) {
        this.problem(422, "AI_SOURCE_SCOPE_INVALID");
      }
      normalizedOps = uniqueOps;
    }
    if (!this.spaceWritable || body.targetSpaceId === "spc-archived") {
      this.problem(422, "AI_SOURCE_SCOPE_INVALID");
    }

    const normalizedBody: GenerateApiGuideRequest = {
      targetSpaceId: body.targetSpaceId.trim(),
      parentNodeId: body.parentNodeId ?? null,
      locale: body.locale.trim(),
      ...(normalizedOps ? { operationIds: normalizedOps } : {}),
      guideStyle: style,
      ...(body.guidance ? { guidance: body.guidance } : {}),
    };

    const scopeKey = `guide:${apiDefinitionId}:${revision}`;
    const fingerprint = canonicalJsonString(normalizedBody);
    const replay = this.enqueueReplay.get(idempotencyKey);
    if (replay) {
      if (replay.scopeKey !== scopeKey || replay.fingerprint !== fingerprint) {
        this.problem(409, "IDEMPOTENCY_KEY_REUSED");
      }
      const existing = this.jobs.get(replay.jobId);
      if (existing) return structuredClone(existing);
    }

    const jobId = `aij-fixture-guide-${this.jobSeq++}`;
    const now = new Date().toISOString();
    const job: AiJob = {
      jobId,
      organizationId: "org-1",
      projectId: "project-airplm",
      createdByUserId: "user-fixture",
      jobType: "generate_api_guide",
      status: "queued",
      targetKind: "api_definition_revision",
      targetId: apiDefinitionId,
      progressCurrent: 0,
      progressTotal: 1,
      attempts: 0,
      maxAttempts: 3,
      inputPayload: {
        revision,
        ...normalizedBody,
      },
      resultPayload: null,
      errorCode: null,
      errorMessage: null,
      appliedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(jobId, job);
    this.pollCounts.set(jobId, 0);
    this.enqueueReplay.set(idempotencyKey, {
      scopeKey,
      fingerprint,
      jobId,
    });
    return structuredClone(job);
  }

  async getAiJob(jobId: string): Promise<AiJob> {
    const job = this.jobs.get(jobId);
    if (!job) this.problem(404, "NOT_FOUND");
    if (job.status === "queued" || job.status === "running") {
      const count = (this.pollCounts.get(jobId) ?? 0) + 1;
      this.pollCounts.set(jobId, count);
      const now = new Date().toISOString();
      if (count === 1 && job.status === "queued") {
        const running: AiJob = {
          ...job,
          status: "running",
          attempts: 1,
          updatedAt: now,
        };
        this.jobs.set(jobId, running);
        return structuredClone(running);
      }
      if (this.nextOutcome === "fail") {
        const failed: AiJob = {
          ...job,
          status: "failed",
          attempts: 1,
          errorCode: "AI_UNAVAILABLE",
          errorMessage: "模拟模型服务暂时不可用，请重试。",
          updatedAt: now,
        };
        this.jobs.set(jobId, failed);
        return structuredClone(failed);
      }

      if (job.jobType === "generate_api_guide") {
        const input = (job.inputPayload ?? {}) as Record<string, unknown>;
        const revision =
          typeof input.revision === "number" && Number.isInteger(input.revision)
            ? input.revision
            : 1;
        const stagedGuide = buildFixtureGuidePayload(
          job.targetId,
          revision,
          {
            targetSpaceId:
              typeof input.targetSpaceId === "string"
                ? input.targetSpaceId
                : "space-dev-knowledge",
            parentNodeId:
              typeof input.parentNodeId === "string"
                ? input.parentNodeId
                : null,
            locale: typeof input.locale === "string" ? input.locale : "zh-CN",
            operationIds: Array.isArray(input.operationIds)
              ? (input.operationIds as string[])
              : undefined,
            guideStyle: normalizeGuideStyle(input.guideStyle),
            guidance:
              typeof input.guidance === "string" ? input.guidance : undefined,
          },
          this.nextOutcome,
        );
        const succeeded: AiJob = {
          ...job,
          status: "succeeded",
          progressCurrent: 1,
          progressTotal: 1,
          attempts: 1,
          resultPayload: stagedGuide as unknown as Record<string, unknown>,
          updatedAt: now,
        };
        this.jobs.set(jobId, succeeded);
        return structuredClone(succeeded);
      }

      const input = (job.inputPayload ??
        {}) as unknown as GenerateFaqDraftsRequest;
      const staged = buildFixtureStagedPayload(
        {
          sourceDocumentIds: input.sourceDocumentIds ?? ["doc-1"],
          locale: input.locale ?? "zh-CN",
          basis: input.basis ?? "working_copy",
          maxItems: input.maxItems ?? 6,
          defaultCategoryIds: input.defaultCategoryIds ?? [],
          guidance: input.guidance,
        },
        this.nextOutcome === "truncated",
      );
      const succeeded: AiJob = {
        ...job,
        status: "succeeded",
        progressCurrent: 1,
        progressTotal: 1,
        attempts: 1,
        resultPayload: staged as unknown as Record<string, unknown>,
        updatedAt: now,
      };
      this.jobs.set(jobId, succeeded);
      return structuredClone(succeeded);
    }
    return structuredClone(job);
  }

  async listProjectAiJobs(
    projectId: string,
    query?: ListAiJobsQuery,
  ): Promise<AiJobList> {
    let items = [...this.jobs.values()].filter(
      (j) => j.projectId === projectId,
    );
    if (query?.status) items = items.filter((j) => j.status === query.status);
    if (query?.jobType) {
      items = items.filter((j) => j.jobType === query.jobType);
    }
    items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return {
      projectId,
      items: structuredClone(items),
      nextCursor: null,
    };
  }

  async cancelAiJob(jobId: string): Promise<AiJob> {
    const job = this.jobs.get(jobId);
    if (!job) this.problem(404, "NOT_FOUND");
    if (job.status !== "queued" && job.status !== "running") {
      this.problem(409, "AI_JOB_NOT_CANCELLABLE");
    }
    const updated: AiJob = {
      ...job,
      status: "cancelled",
      updatedAt: new Date().toISOString(),
    };
    this.jobs.set(jobId, updated);
    return structuredClone(updated);
  }

  async commitAiFaqDraftsJob(
    jobId: string,
    body: CommitAiFaqDraftsRequest,
    idempotencyKey: string,
  ): Promise<CommitAiFaqDraftsResult> {
    this.assertMutableAndEnabled();
    if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
      this.problem(422, "VALIDATION_FAILED", "/Idempotency-Key");
    }
    const job = this.jobs.get(jobId);
    if (!job) this.problem(404, "NOT_FOUND");
    if (job.jobType !== "generate_faq_drafts" || job.status !== "succeeded") {
      this.problem(409, "AI_JOB_NOT_APPLICABLE");
    }

    const fingerprint = canonicalJsonString(body);
    if (job.appliedAt !== null) {
      const replay = this.commitReplay.get(idempotencyKey);
      if (
        replay &&
        replay.jobId === jobId &&
        replay.fingerprint === fingerprint
      ) {
        return structuredClone(replay.result);
      }
      this.problem(409, "AI_JOB_ALREADY_APPLIED");
    }

    if (!Array.isArray(body.items) || body.items.length < 1) {
      this.problem(422, "VALIDATION_FAILED", "/items");
    }

    const staged = parseFaqDraftsResultPayload(job.resultPayload);
    if (!staged) this.problem(409, "AI_JOB_NOT_APPLICABLE");
    const stagedKeys = new Set(staged.items.map((item) => item.draftKey));

    const resultItems: CommitAiFaqDraftResultItem[] = [];
    for (let idx = 0; idx < body.items.length; idx += 1) {
      const item = body.items[idx];
      if (!stagedKeys.has(item.draftKey)) {
        this.problem(422, "VALIDATION_FAILED", `/items/${idx}/draftKey`);
      }
      const q = item.question?.trim() ?? "";
      if (!q || q.length > 300) {
        this.problem(422, "VALIDATION_FAILED", `/items/${idx}/question`);
      }
      if (
        !item.answerKdoc &&
        (!Array.isArray(item.answerParagraphs) ||
          item.answerParagraphs.length === 0)
      ) {
        this.problem(
          422,
          "VALIDATION_FAILED",
          `/items/${idx}/answerParagraphs`,
        );
      }
      resultItems.push({
        faqId: `faq-ai-${this.faqSeq++}`,
        locale: staged.locale,
        question: q,
        audience: item.audience ?? "Public",
        editorialState: "draft",
        workingCopyVersion: `wc-ai-faq-${this.faqSeq}`,
      });
    }

    const now = new Date().toISOString();
    this.jobs.set(jobId, { ...job, appliedAt: now, updatedAt: now });
    const result: CommitAiFaqDraftsResult = {
      jobId,
      items: resultItems,
    };
    this.commitReplay.set(idempotencyKey, { jobId, fingerprint, result });
    return structuredClone(result);
  }

  async commitAiApiGuideJob(
    jobId: string,
    body: CommitAiApiGuideRequest,
    idempotencyKey: string,
  ): Promise<CommitAiApiGuideResult> {
    this.assertMutableAndEnabled();
    if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
      this.problem(422, "VALIDATION_FAILED", "/Idempotency-Key");
    }
    const job = this.jobs.get(jobId);
    if (!job) this.problem(404, "NOT_FOUND");
    if (job.jobType !== "generate_api_guide" || job.status !== "succeeded") {
      this.problem(409, "AI_JOB_NOT_APPLICABLE");
    }

    const fingerprint = canonicalJsonString(body);
    if (job.appliedAt !== null) {
      const replay = this.guideCommitReplay.get(idempotencyKey);
      if (
        replay &&
        replay.jobId === jobId &&
        replay.fingerprint === fingerprint
      ) {
        return structuredClone(replay.result);
      }
      this.problem(409, "AI_JOB_ALREADY_APPLIED");
    }

    const staged = parseApiGuideResultPayload(job.resultPayload);
    if (!staged) this.problem(409, "AI_JOB_NOT_APPLICABLE");

    const title = body.title?.trim() ?? "";
    if (!title || title.length > 200) {
      this.problem(422, "VALIDATION_FAILED", "/title");
    }
    const targetSpaceId = (body.targetSpaceId ?? staged.targetSpaceId).trim();
    if (
      !targetSpaceId ||
      !this.spaceWritable ||
      targetSpaceId === "spc-archived"
    ) {
      this.problem(422, "AI_SOURCE_SCOPE_INVALID");
    }

    let finalSlug = staged.suggestedSlug || `api-guide-${this.docSeq}`;
    if (body.slug !== undefined && body.slug.trim() !== "") {
      const candidate = body.slug.trim();
      if (!isContentSlug(candidate)) {
        this.problem(422, "VALIDATION_FAILED", "/slug");
      }
      const spaceTaken = this.takenSlugsBySpace.get(targetSpaceId);
      if (spaceTaken?.has(candidate)) {
        this.problem(422, "VALIDATION_FAILED", "/slug", "slug_taken");
      }
      finalSlug = candidate;
    }

    const taken =
      this.takenSlugsBySpace.get(targetSpaceId) ?? new Set<string>();
    taken.add(finalSlug);
    this.takenSlugsBySpace.set(targetSpaceId, taken);

    const docSeqNum = this.docSeq++;
    const documentId = `doc-ai-guide-${docSeqNum}`;
    const now = new Date().toISOString();
    this.jobs.set(jobId, { ...job, appliedAt: now, updatedAt: now });

    const result: CommitAiApiGuideResult = {
      jobId,
      documentId,
      spaceId: targetSpaceId,
      locale: staged.locale,
      title,
      slug: finalSlug,
      audience: body.audience ?? "Public",
      parentNodeId:
        body.parentNodeId !== undefined
          ? body.parentNodeId
          : staged.parentNodeId,
      nodeId: documentId,
      position: docSeqNum,
      workingCopyVersion: `wc-ai-guide-${docSeqNum}`,
    };
    this.guideCommitReplay.set(idempotencyKey, { jobId, fingerprint, result });
    return structuredClone(result);
  }
}

export const fixtureAiCrossEntityService = new FixtureAiCrossEntityService({
  seedPendingJob: true,
});

export function createAiCrossEntityService(
  demo: boolean,
): AiCrossEntityService {
  return demo ? fixtureAiCrossEntityService : aiCrossEntityService;
}
