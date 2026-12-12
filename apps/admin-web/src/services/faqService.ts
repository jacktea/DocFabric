import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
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
export type CoreEditorialAction = components["schemas"]["EditorialAction"];
export type CoreFaqCategory = components["schemas"]["FaqCategory"];
export type CoreFaqCategoryAssignments =
  components["schemas"]["FaqCategoryAssignments"];
export type CoreFaqRelatedDocument =
  components["schemas"]["FaqRelatedDocument"];
export type CoreCreateFaq = components["schemas"]["CreateFaq"];
export type CoreCreateFaqLocale = components["schemas"]["CreateFaqLocale"];
export type CoreCreateFaqVariant = components["schemas"]["CreateFaqVariant"];
export type CoreCreateRevision = components["schemas"]["CreateRevision"];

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

/**
 * 关联文档解析的 fixture 目标集合：与文档列表页共享同一份 mockData 种子，
 * 避免两套清单漂移（documentRef 的 documentId 来自 listProjectDocuments）。
 * editorialState=archived 的目标按 archived 呈现；未知 id 为 missing（掩码）。
 */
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

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureDocumentEntry,
  FixtureFaqService,
  FaqAnswer,
  CoreFaqCategorySummary,
  CoreEditorialDecision,
} from "../fixtures/services/faqServiceFixture.ts";
