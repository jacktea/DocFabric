import type { components } from "@docfabric/core-client";
import { randomId } from "../utils/randomId.ts";
import type { Tagged } from "./editorService.ts";
import { managedFetch, requestJson } from "./http.ts";
import {
  parseContentDispositionFilename,
  triggerBrowserDownload,
} from "./transferService.ts";

type Schemas = components["schemas"];

export type DocumentTemplateCategory = Schemas["DocumentTemplateCategory"];
export type DocumentTemplateCategorySource =
  Schemas["DocumentTemplateCategorySource"];
export type DocumentTemplateCategoryItem =
  Schemas["DocumentTemplateCategoryItem"];
export type CreateDocumentTemplateCategoryInput =
  Schemas["CreateDocumentTemplateCategory"];
export type UpdateDocumentTemplateCategoryInput =
  Schemas["UpdateDocumentTemplateCategory"];
export type DocumentTemplateScope = Schemas["DocumentTemplateScope"];
export type DocumentTemplateSource = Schemas["DocumentTemplateSource"];
export type DocumentTemplateSummary = Schemas["DocumentTemplateSummary"];
export type DocumentTemplate = Schemas["DocumentTemplate"];
export type DocumentTemplateWarning = Schemas["DocumentTemplateWarning"];
export type CreateDocumentTemplateInput = Schemas["CreateDocumentTemplate"];
export type ReplaceDocumentTemplateInput = Schemas["ReplaceDocumentTemplate"];
export type CreateDocumentFromTemplateInput =
  Schemas["CreateDocumentFromTemplate"];
export type SaveDocumentAsTemplateInput = Schemas["SaveDocumentAsTemplate"];

export interface DocumentTemplateListQuery {
  spaceId?: string;
  category?: DocumentTemplateCategory;
  scope?: DocumentTemplateScope;
  q?: string;
  includeBuiltins?: boolean;
  cursor?: string;
  limit?: number;
}

export interface ImportDocumentTemplateInput {
  file: File | Blob;
  fileName: string;
  locale?: string;
  spaceId?: string;
  name?: string;
  description?: string;
  category?: DocumentTemplateCategory;
  defaultAudience?: string;
  titlePattern?: string;
  inlineMissingSnippets?: boolean;
}

export interface ExportDocumentTemplateResult {
  blob: Blob;
  filename: string;
  mediaType: string;
}

export interface DocumentTemplateService {
  readonly demo: boolean;
  listCategories(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<DocumentTemplateCategoryItem[]>;
  getCategory(
    projectId: string,
    categoryId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<DocumentTemplateCategoryItem>>;
  createCategory(
    projectId: string,
    input: CreateDocumentTemplateCategoryInput,
  ): Promise<Tagged<DocumentTemplateCategoryItem>>;
  updateCategory(
    projectId: string,
    categoryId: string,
    input: UpdateDocumentTemplateCategoryInput,
    etag: string,
  ): Promise<Tagged<DocumentTemplateCategoryItem>>;
  deleteCategory(
    projectId: string,
    categoryId: string,
    etag: string,
  ): Promise<void>;
  listTemplates(
    projectId: string,
    query?: DocumentTemplateListQuery,
    signal?: AbortSignal,
  ): Promise<{
    items: DocumentTemplateSummary[];
    nextCursor: string | null;
    total?: number;
  }>;
  createTemplate(
    projectId: string,
    input: CreateDocumentTemplateInput,
  ): Promise<Tagged<DocumentTemplate>>;
  getTemplate(
    projectId: string,
    templateId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<DocumentTemplate>>;
  updateTemplate(
    projectId: string,
    templateId: string,
    input: ReplaceDocumentTemplateInput,
    etag: string,
  ): Promise<Tagged<DocumentTemplate>>;
  deleteTemplate(
    projectId: string,
    templateId: string,
    etag: string,
  ): Promise<void>;
  createDocumentFromTemplate(
    projectId: string,
    templateId: string,
    input: CreateDocumentFromTemplateInput,
    idempotencyKey?: string,
  ): Promise<{ document: Schemas["Document"]; etag: string }>;
  saveDocumentAsTemplate(
    documentId: string,
    input: SaveDocumentAsTemplateInput,
  ): Promise<Tagged<DocumentTemplate>>;
  exportTemplatePackage(
    projectId: string,
    templateId: string,
    signal?: AbortSignal,
  ): Promise<ExportDocumentTemplateResult>;
  importTemplatePackage(
    projectId: string,
    input: ImportDocumentTemplateInput,
  ): Promise<Tagged<DocumentTemplate>>;
}

export class DocumentTemplateServiceError extends Error {
  status: number;
  code?: string;
  problem?: unknown;
  url?: string;
  constructor(status: number, problem: unknown, url: string) {
    super(describeTemplateProblem(status, problem));
    this.name = "DocumentTemplateServiceError";
    this.status = status;
    this.problem = problem;
    this.url = url;
    if (
      problem &&
      typeof problem === "object" &&
      "code" in problem &&
      typeof (problem as { code?: unknown }).code === "string"
    ) {
      this.code = (problem as { code?: string }).code;
    }
  }
}

function problemPointer(problem: unknown): string {
  if (!problem || typeof problem !== "object" || !("errors" in problem)) {
    return "";
  }
  const errors = (problem as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return "";
  const first = errors[0] as { pointer?: unknown } | undefined;
  return typeof first?.pointer === "string" ? first.pointer : "";
}

export function templateWarningLabel(
  warning: Pick<DocumentTemplateWarning, "code">,
): string {
  switch (warning.code) {
    case "document_link_unavailable":
      return "部分跨文档引用不可用或无权访问，已降级为纯文本";
    case "missing_snippet_inlined":
      return "缺失的复用内容片段已展开为普通正文块";
    case "template_meta_fallback":
      return "包内模板元数据不完整，已按标题回退补全";
  }
}

export function describeTemplateProblem(
  status: number,
  problem: unknown,
): string {
  const code =
    problem &&
    typeof problem === "object" &&
    "code" in problem &&
    typeof (problem as { code?: unknown }).code === "string"
      ? (problem as { code: string }).code
      : undefined;
  const pointer = problemPointer(problem);
  switch (code) {
    case "TEMPLATE_CATEGORY_NAME_CONFLICT":
      return "该项目已存在同名模板分类（或与内置分类重名），请更换名称。";
    case "BUILTIN_TEMPLATE_CATEGORY_READ_ONLY":
      return "内置模板分类为只读，无法修改或删除。";
    case "TEMPLATE_NAME_CONFLICT":
      return "同一作用域内已存在同名模板（不区分大小写），请更换模板名称。";
    case "BUILTIN_TEMPLATE_READ_ONLY":
      return "内置模板为只读，可克隆为自定义模板后再编辑或删除。";
    case "ARCHIVED":
      return "所属项目或知识空间已归档，模板写入已冻结。";
    case "PRECONDITION_REQUIRED":
      return "缺少资源版本前置条件，请重新加载模板后再试。";
    case "RESOURCE_CONFLICT":
      return "模板已被并发修改，请重新加载最新内容；当前输入已保留。";
    case "IDEMPOTENCY_KEY_REUSED":
      return "该请求标识已被不同内容使用，请重新提交。";
    case "PACKAGE_INTEGRITY_FAILED":
      return "导入文件完整性校验未通过，请重新导出或选择未损坏的原生包。";
    case "INVALID_PACKAGE_STRUCTURE":
      return "原生包目录或文件结构不合法，无法导入为模板。";
    case "UNSUPPORTED_PACKAGE_VERSION":
      return "原生包版本高于当前系统支持范围，请先升级系统。";
    case "INVALID_PACKAGE_KIND":
      return "所选原生包不是单篇文档类型，无法导入为文档模板。";
    case "IMPORT_PAYLOAD_TOO_LARGE":
      return "导入文件过大，超出允许上限。";
    case "IMPORT_UNSUPPORTED_FORMAT":
      return "仅支持导入 DocFabric 原生包（.dfpkg）作为模板。";
    case "STORAGE_UNAVAILABLE":
      return "对象存储暂不可用，请稍后重试导入。";
    case "VALIDATION_FAILED":
      if (pointer === "/locale") {
        return "包含多个语种的原生包必须显式选择要导入的语种；单语种包可留空自动识别。";
      }
      if (pointer === "/name")
        return "模板名称不能为空且长度不能超过 120 个字符。";
      if (pointer === "/description")
        return "模板说明长度不能超过 500 个字符。";
      if (pointer === "/titlePattern")
        return "标题模式长度不能超过 200 个字符。";
      if (pointer === "/body")
        return "模板正文结构未通过校验，请检查是否包含不支持的嵌套块。";
      if (pointer === "/templateId") return "模板标识不合法或不存在。";
      if (pointer === "/fileName" || pointer === "/file") {
        return "文件内容无法解析为文档模板，或缺少可用的复用内容片段处理方式；可尝试勾选「内联展开缺失片段」后重试。";
      }
      if (pointer === "/spaceId") return "所选知识空间无效或不可写。";
      if (pointer === "/targetSpaceId")
        return "目标知识空间无效、已归档或不可写。";
      if (pointer === "/title")
        return "文档标题不能为空且长度不能超过 200 个字符。";
      if (pointer === "/reviewerUserId")
        return "所选审阅人不具备该文档的审阅资格（受限文档将单篇报告失败）。";
      if (pointer === "/ownerUserId")
        return "所选负责人不是当前项目成员（含团队派生成员）。";
      return "请求未通过校验，请检查输入后重试。";
    case "FORBIDDEN":
      return "当前账号无权执行该模板或建文操作。";
    case "NOT_FOUND":
      return "目标不存在或不可见（同形 404，不区分无权与缺失）。";
    default:
      if (status === 401) return "登录已失效，请重新登录。";
      if (status === 403) return "当前账号无权执行该模板操作。";
      if (status === 404) return "目标不存在或不可见（同形 404）。";
      if (status === 409) {
        return "模板作用域已归档或存在并发/名称冲突，请刷新后重试。";
      }
      if (status === 412) {
        return "模板已被并发修改，请重新加载最新内容；当前输入已保留。";
      }
      if (status === 413) return "导入文件过大，超出允许上限。";
      if (status === 422) return "请求参数校验失败，请检查输入后重试。";
      if (status === 428) return "缺少资源版本前置条件，请重新加载后重试。";
      return `请求失败（HTTP ${status}）。`;
  }
}

export function templateHttpError(
  status: number,
  body: unknown,
  url: string,
): DocumentTemplateServiceError {
  return new DocumentTemplateServiceError(status, body, url);
}

export function templateIdempotencyKey(prefix = "tplcreate"): string {
  return `${prefix}-${randomId()}`;
}

export function templateWarningSummary(
  warnings: readonly DocumentTemplateWarning[] | undefined,
): string[] {
  return (warnings ?? []).map(
    (warning) =>
      `${templateWarningLabel(warning)}${warning.targetId ? `（${warning.targetId}）` : ""}`,
  );
}

export class HttpDocumentTemplateService implements DocumentTemplateService {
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

  private url(endpoint: string): string {
    return `${this.baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<{ data: T; headers: Headers }> {
    const url = this.url(endpoint);
    const { data, headers } = await requestJson<T>(url, {
      method: options.method,
      headers: {
        ...this.getHeaders(),
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers as Record<string, string> | undefined),
      },
      body: options.body as BodyInit | null | undefined,
      signal: options.signal ?? undefined,
      errorFactory: templateHttpError,
    });
    return { data, headers };
  }

  async listCategories(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<DocumentTemplateCategoryItem[]> {
    const { data } = await this.request<
      Schemas["DocumentTemplateCategoryList"]
    >(
      `/projects/${encodeURIComponent(projectId)}/document-template-categories`,
      { signal },
    );
    return data.items;
  }

  async getCategory(
    projectId: string,
    categoryId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<DocumentTemplateCategoryItem>> {
    const { data, headers } = await this.request<DocumentTemplateCategoryItem>(
      `/projects/${encodeURIComponent(projectId)}/document-template-categories/${encodeURIComponent(categoryId)}`,
      { signal },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async createCategory(
    projectId: string,
    input: CreateDocumentTemplateCategoryInput,
  ): Promise<Tagged<DocumentTemplateCategoryItem>> {
    const { data, headers } = await this.request<DocumentTemplateCategoryItem>(
      `/projects/${encodeURIComponent(projectId)}/document-template-categories`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async updateCategory(
    projectId: string,
    categoryId: string,
    input: UpdateDocumentTemplateCategoryInput,
    etag: string,
  ): Promise<Tagged<DocumentTemplateCategoryItem>> {
    const { data, headers } = await this.request<DocumentTemplateCategoryItem>(
      `/projects/${encodeURIComponent(projectId)}/document-template-categories/${encodeURIComponent(categoryId)}`,
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async deleteCategory(
    projectId: string,
    categoryId: string,
    etag: string,
  ): Promise<void> {
    await this.request<void>(
      `/projects/${encodeURIComponent(projectId)}/document-template-categories/${encodeURIComponent(categoryId)}`,
      { method: "DELETE", headers: { "If-Match": etag } },
    );
  }

  async listTemplates(
    projectId: string,
    query: DocumentTemplateListQuery = {},
    signal?: AbortSignal,
  ): Promise<{
    items: DocumentTemplateSummary[];
    nextCursor: string | null;
    total?: number;
  }> {
    const params = new URLSearchParams();
    if (query.spaceId) params.set("spaceId", query.spaceId);
    if (query.category) params.set("category", query.category);
    if (query.scope) params.set("scope", query.scope);
    if (query.q?.trim()) params.set("q", query.q.trim());
    if (query.includeBuiltins !== undefined) {
      params.set("includeBuiltins", String(query.includeBuiltins));
    }
    if (query.cursor) params.set("cursor", query.cursor);
    if (query.limit) params.set("limit", String(query.limit));
    const qs = params.toString();
    const { data } = await this.request<Schemas["DocumentTemplateList"]>(
      `/projects/${encodeURIComponent(projectId)}/document-templates${qs ? `?${qs}` : ""}`,
      { signal },
    );
    return {
      items: data.items,
      nextCursor: data.nextCursor ?? null,
      ...(data.total !== undefined ? { total: data.total } : {}),
    };
  }

  async createTemplate(
    projectId: string,
    input: CreateDocumentTemplateInput,
  ): Promise<Tagged<DocumentTemplate>> {
    const { data, headers } = await this.request<DocumentTemplate>(
      `/projects/${encodeURIComponent(projectId)}/document-templates`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async getTemplate(
    projectId: string,
    templateId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<DocumentTemplate>> {
    const { data, headers } = await this.request<DocumentTemplate>(
      `/projects/${encodeURIComponent(projectId)}/document-templates/${encodeURIComponent(templateId)}`,
      { signal },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async updateTemplate(
    projectId: string,
    templateId: string,
    input: ReplaceDocumentTemplateInput,
    etag: string,
  ): Promise<Tagged<DocumentTemplate>> {
    const { data, headers } = await this.request<DocumentTemplate>(
      `/projects/${encodeURIComponent(projectId)}/document-templates/${encodeURIComponent(templateId)}`,
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async deleteTemplate(
    projectId: string,
    templateId: string,
    etag: string,
  ): Promise<void> {
    await this.request<void>(
      `/projects/${encodeURIComponent(projectId)}/document-templates/${encodeURIComponent(templateId)}`,
      { method: "DELETE", headers: { "If-Match": etag } },
    );
  }

  async createDocumentFromTemplate(
    projectId: string,
    templateId: string,
    input: CreateDocumentFromTemplateInput,
    idempotencyKey: string = templateIdempotencyKey("tplcreate"),
  ): Promise<{ document: Schemas["Document"]; etag: string }> {
    const { data, headers } = await this.request<Schemas["Document"]>(
      `/projects/${encodeURIComponent(projectId)}/document-templates/${encodeURIComponent(templateId)}/create-document`,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(input),
      },
    );
    return { document: data, etag: headers.get("ETag") ?? "" };
  }

  async saveDocumentAsTemplate(
    documentId: string,
    input: SaveDocumentAsTemplateInput,
  ): Promise<Tagged<DocumentTemplate>> {
    const { data, headers } = await this.request<DocumentTemplate>(
      `/documents/${encodeURIComponent(documentId)}/save-as-template`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async exportTemplatePackage(
    projectId: string,
    templateId: string,
    signal?: AbortSignal,
  ): Promise<ExportDocumentTemplateResult> {
    const url = this.url(
      `/projects/${encodeURIComponent(projectId)}/document-templates/${encodeURIComponent(templateId)}/export`,
    );
    const response = await managedFetch(
      url,
      {
        headers: {
          ...this.getHeaders(),
          Accept: "application/vnd.docfabric.package+zip",
        },
        signal,
      },
      { dedupeGet: false, timeoutMs: 0 },
    );
    if (!response.ok) {
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      throw templateHttpError(response.status, body, url);
    }
    const filename = parseContentDispositionFilename(
      response.headers.get("Content-Disposition"),
      `${templateId}.dfpkg`,
    );
    return {
      blob: await response.blob(),
      filename,
      mediaType:
        response.headers.get("Content-Type") ??
        "application/vnd.docfabric.package+zip",
    };
  }

  async importTemplatePackage(
    projectId: string,
    input: ImportDocumentTemplateInput,
  ): Promise<Tagged<DocumentTemplate>> {
    const url = this.url(
      `/projects/${encodeURIComponent(projectId)}/document-templates/import`,
    );
    const form = new FormData();
    form.append("file", input.file, input.fileName);
    form.append("fileName", input.fileName);
    if (input.locale?.trim()) form.append("locale", input.locale.trim());
    if (input.spaceId) form.append("spaceId", input.spaceId);
    if (input.name?.trim()) form.append("name", input.name.trim());
    if (input.description !== undefined) {
      form.append("description", input.description);
    }
    if (input.category) form.append("category", input.category);
    if (input.defaultAudience) {
      form.append("defaultAudience", input.defaultAudience);
    }
    if (input.titlePattern !== undefined) {
      form.append("titlePattern", input.titlePattern);
    }
    form.append(
      "inlineMissingSnippets",
      String(Boolean(input.inlineMissingSnippets)),
    );
    const response = await managedFetch(
      url,
      {
        method: "POST",
        headers: {
          ...this.getHeaders(),
          Accept: "application/json",
        },
        body: form,
      },
      { dedupeGet: false, timeoutMs: 0 },
    );
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      throw templateHttpError(response.status, body, url);
    }
    return {
      value: body as DocumentTemplate,
      etag: response.headers.get("ETag") ?? "",
    };
  }
}

export function downloadTemplatePackage(result: ExportDocumentTemplateResult) {
  triggerBrowserDownload(result.blob, result.filename);
}

export const httpDocumentTemplateService = new HttpDocumentTemplateService();
