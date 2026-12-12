import { demoServices } from "./demoServices.ts";
import type {
  AiGuideStyle,
  AiFaqDraftBasis,
} from "../fixtures/services/aiCrossEntityServiceFixture.ts";
import { createCoreClient, type components } from "@docfabric/core-client";
import {
  AiServiceError,
  type AiJob,
  type AiJobList,
  type ListAiJobsQuery,
} from "./aiService.ts";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

export type Schemas = components["schemas"];

export type GenerateFaqDraftsRequest = Schemas["GenerateFaqDraftsRequest"];
export type CommitAiFaqDraftItem = Schemas["CommitAiFaqDraftItem"];
export type CommitAiFaqDraftsRequest = Schemas["CommitAiFaqDraftsRequest"];
export type CommitAiFaqDraftsResult = Schemas["CommitAiFaqDraftsResult"];
export type GenerateApiGuideRequest = Schemas["GenerateApiGuideRequest"];
export type CommitAiApiGuideRequest = Schemas["CommitAiApiGuideRequest"];
export type CommitAiApiGuideResult = Schemas["CommitAiApiGuideResult"];
export type AiFaqAudience = Schemas["Audience"];
export type EditorialKDoc = Schemas["EditorialKDoc"];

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

export function createAiCrossEntityService(
  demo: boolean,
): AiCrossEntityService {
  return demo ? demoServices().aiCrossEntity() : aiCrossEntityService;
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureAiCrossEntityService,
  AiGuideStyle,
  CommitAiFaqDraftResultItem,
  AiFaqDraftBasis,
  FixtureAiCrossEntityOptions,
} from "../fixtures/services/aiCrossEntityServiceFixture.ts";

// P8-T021: shared helper used by both the HTTP implementation and the demo
// fixture; exported so the dynamic fixture module can import it.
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

// P8-T021: shared helper used by both the HTTP implementation and the demo
// fixture; exported so the dynamic fixture module can import it.
export function parseCrossEntityWarnings(
  rawWarnings: unknown,
): CrossEntityWarning[] {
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

export interface CrossEntityWarning {
  code: string;
  documentId?: string;
  message: string;
}

export function normalizeGuideStyle(raw: unknown): AiGuideStyle {
  if (
    raw === "integration" ||
    raw === "reference_overview" ||
    raw === "quickstart"
  ) {
    return raw;
  }
  return "quickstart";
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

export function extractInlineText(node: unknown): string {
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
