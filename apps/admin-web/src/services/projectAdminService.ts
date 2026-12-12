import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import { DEFAULT_SHARED_CACHE_TTL_MS, requestJson } from "./http.ts";

export type CoreProject = components["schemas"]["Project"];
export type CoreUpdateProject = components["schemas"]["UpdateProject"];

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
}

// --------------------------------------------------------------------------
// Fixture Implementation for Offline / Demo / Unit Tests
// --------------------------------------------------------------------------

export const FIXTURE_CORE_PROJECT: CoreProject = {
  projectId: "project-airplm",
  organizationId: "org-1",
  name: "AirPLM",
  lifecycle: "active",
  defaultLocale: "zh-CN",
  authorization: {
    principalId: "user-admin",
    organizationId: "org-1",
    projectId: "project-airplm",
    spaceId: null,
    role: "administrator",
  },
};

export class FixtureProjectAdminService implements ProjectAdminService {
  readonly demo = true;
  private project: CoreProject;
  private actorRole: CoreProject["authorization"]["role"];
  private projectEtag: string;
  private etagCounter = 0;

  constructor(project: CoreProject = structuredClone(FIXTURE_CORE_PROJECT)) {
    this.project = project;
    this.actorRole = project.authorization.role;
    this.projectEtag = this.rotateEtag();
  }

  /** Test seam: exercises the administrator-only governance boundary. */
  setActorRole(role: CoreProject["authorization"]["role"]) {
    this.actorRole = role;
    this.project.authorization = {
      ...this.project.authorization,
      role: this.actorRole,
    };
  }

  private rotateEtag(): string {
    this.etagCounter += 1;
    return `"admin-etag-${this.etagCounter}"`;
  }

  private assertGovernance() {
    if (this.actorRole !== "administrator") {
      throw adminHttpError(403, { code: "FORBIDDEN" }, "fixture");
    }
  }

  private assertProjectWritable() {
    if (this.project.lifecycle === "archived") {
      throw adminHttpError(409, { code: "ARCHIVED" }, "fixture");
    }
  }

  private requireIfMatch(etag: string, current: string) {
    if (!etag)
      throw adminHttpError(428, { code: "PRECONDITION_REQUIRED" }, "fixture");
    if (etag !== current)
      throw adminHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
  }

  async getProject(
    _projectId: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreProject>> {
    return { value: structuredClone(this.project), etag: this.projectEtag };
  }

  async updateProject(
    _projectId: string,
    input: CoreUpdateProject,
    etag: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreProject>> {
    this.assertGovernance();
    this.assertProjectWritable();
    this.requireIfMatch(etag, this.projectEtag);
    if (input.name !== undefined && !input.name.trim()) {
      throw adminHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/name" }] },
        "fixture",
      );
    }
    if (input.name !== undefined) this.project.name = input.name;
    if (input.defaultLocale !== undefined)
      this.project.defaultLocale = input.defaultLocale;
    this.projectEtag = this.rotateEtag();
    return { value: structuredClone(this.project), etag: this.projectEtag };
  }

  async archiveProject(
    projectId: string,
    idempotencyKey?: string,
    _signal?: AbortSignal,
  ): Promise<CoreProject> {
    this.assertGovernance();
    if (!idempotencyKey) {
      throw adminHttpError(428, { code: "PRECONDITION_REQUIRED" }, "fixture");
    }
    if (this.project.lifecycle === "archived") {
      // Authorized no-op returning the current representation.
      return structuredClone(this.project);
    }
    if (projectId !== this.project.projectId) {
      throw adminHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    this.project.lifecycle = "archived";
    this.projectEtag = this.rotateEtag();
    return structuredClone(this.project);
  }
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
}
