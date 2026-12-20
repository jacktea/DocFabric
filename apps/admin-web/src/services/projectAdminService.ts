import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import { DEFAULT_SHARED_CACHE_TTL_MS, requestJson } from "./http.ts";

export type CoreProject = components["schemas"]["Project"];
export type CoreUpdateProject = components["schemas"]["UpdateProject"];
export type ProjectEditorialSettings =
  components["schemas"]["ProjectEditorialSettings"];
export type ReplaceProjectEditorialSettings =
  components["schemas"]["ReplaceProjectEditorialSettings"];
export type UnresolvedAnnotationPolicy =
  components["schemas"]["UnresolvedAnnotationPolicy"];
export type RejectionTemplate = components["schemas"]["RejectionTemplate"];

// --------------------------------------------------------------------------
// Project settings form derivation (dirty/diff is the single save basis)
// --------------------------------------------------------------------------

export interface ProjectSettingsForm {
  name: string;
  defaultLocale: string;
}

export function projectSettingsForm(project: CoreProject): ProjectSettingsForm {
  return {
    name: project.name,
    defaultLocale: project.defaultLocale,
  };
}

/**
 * Wire payload restricted to actually changed fields (UpdateProject has
 * minProperties 1). Changing the default only initializes future Document/FAQ
 * objects.
 */
export function projectSettingsDiff(
  project: CoreProject,
  form: ProjectSettingsForm,
): CoreUpdateProject {
  const diff: CoreUpdateProject = {};
  if (form.name !== project.name) diff.name = form.name;
  if (form.defaultLocale !== project.defaultLocale)
    diff.defaultLocale = form.defaultLocale;
  return diff;
}

export function isProjectSettingsDirty(
  project: CoreProject,
  form: ProjectSettingsForm,
): boolean {
  return Object.keys(projectSettingsDiff(project, form)).length > 0;
}

// --------------------------------------------------------------------------
// Problem-code mapping (problem+json → operator-readable Chinese text)
// --------------------------------------------------------------------------

interface ProblemBody {
  code?: string;
  errors?: { pointer?: string; code?: string }[];
}

/** Attaches status/contract code/body so views can branch precisely. */
export function adminHttpError(
  status: number,
  body: unknown,
  url: string,
): Error {
  const problem = (body ?? {}) as ProblemBody;
  const err = new Error(describeProjectAdminProblem(status, problem));
  (err as Error & { status: number }).status = status;
  (err as Error & { code?: string }).code = problem.code;
  (err as Error & { body: unknown }).body = body;
  (err as Error & { url?: string }).url = url;
  return err;
}

export function describeProjectAdminProblem(
  status: number,
  problem: ProblemBody,
): string {
  const pointer = problem.errors?.[0]?.pointer ?? "";
  switch (problem.code) {
    case "ARCHIVED":
      return "目标已归档冻结：已归档项目拒绝一切写操作，读取保持有效。";
    case "RESOURCE_CONFLICT":
      return "表示已被并发修改（ETag 不一致），已加载最新数据，请核对后重试。";
    case "PRECONDITION_REQUIRED":
      return "缺少 If-Match 前置条件，无法安全提交。";
    case "FORBIDDEN":
      return "需要项目管理员权限（manage_project 语义）。";
    case "NOT_FOUND":
      return "目标不存在或不可见（同形 404，不区分无权与缺失）。";
    case "IDEMPOTENCY_KEY_REUSED":
      return "幂等键已被不同请求使用，请重试（将生成新的幂等键）。";
    case "VALIDATION_FAILED":
      if (pointer === "/name") return "显示名称不能为空。";
      if (pointer === "/unresolvedAnnotationPolicy") {
        return "未解决批注处理策略取值无效。";
      }
      if (pointer.startsWith("/rejectionTemplates")) {
        return "驳回意见模板最多 20 条，且每条标识唯一、标题 1~60 字、正文 1~1000 字。";
      }
      return "输入校验失败，请检查各字段。";
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

// --------------------------------------------------------------------------
// Service contract
// --------------------------------------------------------------------------

export interface ProjectAdminService {
  readonly demo: boolean;
  getProject(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreProject>>;
  updateProject(
    projectId: string,
    input: CoreUpdateProject,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreProject>>;
  archiveProject(
    projectId: string,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<CoreProject>;
  getProjectEditorialSettings(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<ProjectEditorialSettings>>;
  updateProjectEditorialSettings(
    projectId: string,
    input: ReplaceProjectEditorialSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<ProjectEditorialSettings>>;
}

// --------------------------------------------------------------------------
// HTTP Implementation against the formal OpenAPI contract
// --------------------------------------------------------------------------

export class HttpProjectAdminService implements ProjectAdminService {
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
    cacheTtlMs = 0,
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
      errorFactory: adminHttpError,
      cacheTtlMs,
    });
    return { data, headers };
  }

  async getProject(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreProject>> {
    const { data, headers } = await this.request<CoreProject>(
      `/projects/${projectId}`,
      { signal },
      DEFAULT_SHARED_CACHE_TTL_MS,
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async updateProject(
    projectId: string,
    input: CoreUpdateProject,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreProject>> {
    const { data, headers } = await this.request<CoreProject>(
      `/projects/${projectId}`,
      {
        method: "PATCH",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
        signal,
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async archiveProject(
    projectId: string,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<CoreProject> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const { data } = await this.request<CoreProject>(
      `/projects/${projectId}/archive`,
      { method: "POST", headers, signal },
    );
    return data;
  }

  async getProjectEditorialSettings(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<ProjectEditorialSettings>> {
    const { data, headers } = await this.request<ProjectEditorialSettings>(
      `/projects/${encodeURIComponent(projectId)}/editorial-settings`,
      { signal },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async updateProjectEditorialSettings(
    projectId: string,
    input: ReplaceProjectEditorialSettings,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<ProjectEditorialSettings>> {
    const { data, headers } = await this.request<ProjectEditorialSettings>(
      `/projects/${encodeURIComponent(projectId)}/editorial-settings`,
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
        signal,
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type { FixtureProjectAdminService } from "../fixtures/services/projectAdminServiceFixture.ts";
