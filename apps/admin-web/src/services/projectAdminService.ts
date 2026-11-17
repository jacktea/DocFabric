import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import { apiFetch } from "./http.ts";

export type CoreProject = components["schemas"]["Project"];
export type CoreProjectVersion = components["schemas"]["ProjectVersion"];
export type CoreCreateProjectVersion =
  components["schemas"]["CreateProjectVersion"];
export type CoreUpdateProjectVersion =
  components["schemas"]["UpdateProjectVersion"];
export type CoreUpdateProject = components["schemas"]["UpdateProject"];
export type VersionStatus = CoreProjectVersion["status"];

/** Immutable per-Project version key shape (ADR-013, OpenAPI 0.11.0). */
export const VERSION_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * One-way status machine (ADR-013): active→maintenance, maintenance→archived
 * and direct active→archived. A same-status write is a value-preserving
 * no-op; every reverse move is 422 invalid input; archived is a frozen
 * terminal where any PATCH is 409 ARCHIVED.
 */
export function allowedStatusAdvance(
  from: VersionStatus,
  to: VersionStatus,
): boolean {
  if (from === to) return true;
  if (from === "active" && to === "maintenance") return true;
  if (from === "active" && to === "archived") return true;
  if (from === "maintenance" && to === "archived") return true;
  return false;
}

/** Forward-only targets offered by the UI (the same-status no-op is implicit). */
export function nextVersionStatuses(status: VersionStatus): VersionStatus[] {
  if (status === "active") return ["maintenance", "archived"];
  if (status === "maintenance") return ["archived"];
  return [];
}

/**
 * Default-pointer eligibility (ADR-013): archived versions can never become
 * the Project default; clearing the default (null) is always allowed.
 */
export function canBecomeDefault(status: VersionStatus): boolean {
  return status !== "archived";
}

export function defaultVersionCandidates(
  versions: CoreProjectVersion[],
): CoreProjectVersion[] {
  return versions.filter((v) => canBecomeDefault(v.status));
}

export function versionStatusLabel(status: VersionStatus): string {
  if (status === "active") return "活跃支持";
  if (status === "maintenance") return "维护中";
  return "已归档";
}

// --------------------------------------------------------------------------
// Project settings form derivation (dirty/diff is the single save basis)
// --------------------------------------------------------------------------

export interface ProjectSettingsForm {
  name: string;
  defaultLocale: string;
  /** Select value; null is the explicit "无默认版本" choice. */
  defaultProductVersionId: string | null;
}

export function projectSettingsForm(project: CoreProject): ProjectSettingsForm {
  return {
    name: project.name,
    defaultLocale: project.defaultLocale,
    defaultProductVersionId: project.defaultProductVersionId,
  };
}

/**
 * Wire payload restricted to actually changed fields (UpdateProject has
 * minProperties 1). Changing the default only initializes future
 * Document/FAQ/Site objects — it never rewrites existing applicability, so
 * the save path cannot send anything else.
 */
export function projectSettingsDiff(
  project: CoreProject,
  form: ProjectSettingsForm,
): CoreUpdateProject {
  const diff: CoreUpdateProject = {};
  if (form.name !== project.name) diff.name = form.name;
  if (form.defaultLocale !== project.defaultLocale)
    diff.defaultLocale = form.defaultLocale;
  if (form.defaultProductVersionId !== project.defaultProductVersionId)
    diff.defaultProductVersionId = form.defaultProductVersionId;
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
  const err = new Error(describeVersionProblem(status, problem));
  (err as Error & { status: number }).status = status;
  (err as Error & { code?: string }).code = problem.code;
  (err as Error & { body: unknown }).body = body;
  (err as Error & { url?: string }).url = url;
  return err;
}

export function describeVersionProblem(
  status: number,
  problem: ProblemBody,
): string {
  const pointer = problem.errors?.[0]?.pointer ?? "";
  switch (problem.code) {
    case "VERSION_KEY_EXISTS":
      return "版本标识已存在：同一项目内 key 唯一（跨项目允许重名）。请更换标识。";
    case "ARCHIVED":
      return "目标已归档冻结：已归档版本/项目拒绝一切写操作，读取保持有效。";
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
      if (pointer === "/status")
        return "状态流转无效：仅允许 active→maintenance→archived（或直接归档）；归档当前默认版本需先在项目设置中清除或切换默认。";
      if (pointer === "/defaultProductVersionId")
        return "默认版本无效：必须指向本项目 active/maintenance 状态的版本，已归档版本不可成为默认。";
      if (pointer === "/name") return "显示名称不能为空。";
      if (pointer === "/key")
        return "版本标识形状不符合规范（1-64 位字母数字与 . _ -）。";
      return "输入校验失败，请检查各字段。";
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

// --------------------------------------------------------------------------
// Service contract
// --------------------------------------------------------------------------

export interface ListVersionsOptions {
  cursor?: string | null;
  limit?: number;
}

export interface ProjectAdminService {
  readonly demo: boolean;
  getProject(projectId: string): Promise<Tagged<CoreProject>>;
  updateProject(
    projectId: string,
    input: CoreUpdateProject,
    etag: string,
  ): Promise<Tagged<CoreProject>>;
  archiveProject(
    projectId: string,
    idempotencyKey?: string,
  ): Promise<CoreProject>;
  listVersions(
    projectId: string,
    options?: ListVersionsOptions,
  ): Promise<{
    items: CoreProjectVersion[];
    nextCursor: string | null;
  }>;
  createVersion(
    projectId: string,
    input: CoreCreateProjectVersion,
    idempotencyKey?: string,
  ): Promise<CoreProjectVersion>;
  getVersion(versionId: string): Promise<Tagged<CoreProjectVersion>>;
  updateVersion(
    versionId: string,
    input: CoreUpdateProjectVersion,
    etag: string,
  ): Promise<Tagged<CoreProjectVersion>>;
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
  defaultProductVersionId: "version-airplm-v30",
  authorization: {
    principalId: "user-admin",
    organizationId: "org-1",
    projectId: "project-airplm",
    spaceId: null,
    role: "administrator",
  },
};

const FIXTURE_VERSIONS: CoreProjectVersion[] = [
  {
    versionId: "version-airplm-v30",
    projectId: "project-airplm",
    key: "v3.0",
    name: "AirPLM 3.0 企业增强版",
    status: "active",
    authorization: FIXTURE_CORE_PROJECT.authorization,
  },
  {
    versionId: "version-airplm-v21",
    projectId: "project-airplm",
    key: "v2.1",
    name: "AirPLM 2.1 稳定演进版",
    status: "maintenance",
    authorization: FIXTURE_CORE_PROJECT.authorization,
  },
  {
    versionId: "version-airplm-v20",
    projectId: "project-airplm",
    key: "v2.0",
    name: "AirPLM 2.0 初始发布版",
    status: "archived",
    authorization: FIXTURE_CORE_PROJECT.authorization,
  },
];

export class FixtureProjectAdminService implements ProjectAdminService {
  readonly demo = true;
  private project: CoreProject;
  private versions: CoreProjectVersion[];
  private actorRole: CoreProject["authorization"]["role"];
  private projectEtag: string;
  private versionEtags = new Map<string, string>();
  private etagCounter = 0;
  private createRequests = new Map<
    string,
    { input: string; version: CoreProjectVersion }
  >();

  constructor(
    project: CoreProject = structuredClone(FIXTURE_CORE_PROJECT),
    versions: CoreProjectVersion[] = structuredClone(FIXTURE_VERSIONS),
  ) {
    this.project = project;
    this.versions = versions;
    this.actorRole = project.authorization.role;
    this.projectEtag = this.rotateEtag();
    for (const v of versions)
      this.versionEtags.set(v.versionId, this.rotateEtag());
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

  private versionEtag(version: CoreProjectVersion): string {
    return this.versionEtags.get(version.versionId) ?? "";
  }

  private requireIfMatch(etag: string, current: string) {
    if (!etag)
      throw adminHttpError(428, { code: "PRECONDITION_REQUIRED" }, "fixture");
    if (etag !== current)
      throw adminHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
  }

  async getProject(_projectId: string): Promise<Tagged<CoreProject>> {
    return { value: structuredClone(this.project), etag: this.projectEtag };
  }

  async updateProject(
    _projectId: string,
    input: CoreUpdateProject,
    etag: string,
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
    if (input.defaultProductVersionId != null) {
      const target = this.versions.find(
        (v) => v.versionId === input.defaultProductVersionId,
      );
      if (!target || target.status === "archived") {
        throw adminHttpError(
          422,
          {
            code: "VALIDATION_FAILED",
            errors: [{ pointer: "/defaultProductVersionId" }],
          },
          "fixture",
        );
      }
    }
    // Default switches never rotate version tokens and never rewrite
    // existing applicability (ADR-013); only the Project representation
    // moves and its own ETag rotates.
    if (input.name !== undefined) this.project.name = input.name;
    if (input.defaultLocale !== undefined)
      this.project.defaultLocale = input.defaultLocale;
    if (input.defaultProductVersionId !== undefined)
      this.project.defaultProductVersionId = input.defaultProductVersionId;
    this.projectEtag = this.rotateEtag();
    return { value: structuredClone(this.project), etag: this.projectEtag };
  }

  async archiveProject(
    projectId: string,
    idempotencyKey?: string,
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

  async listVersions(
    _projectId: string,
    options?: ListVersionsOptions,
  ): Promise<{
    items: CoreProjectVersion[];
    nextCursor: string | null;
  }> {
    // Registry reads stay open for archived Projects and archived versions.
    if (!options) {
      return {
        items: structuredClone(this.versions),
        nextCursor: null,
      };
    }
    const ordered = [...this.versions].sort((a, b) =>
      a.versionId.localeCompare(b.versionId),
    );
    const limit = Math.max(1, options.limit ?? 20);
    const startIdx = options.cursor
      ? Math.max(
          0,
          ordered.findIndex((v) => v.versionId === options.cursor) + 1,
        )
      : 0;
    const slice = ordered.slice(startIdx, startIdx + limit);
    const hasMore = startIdx + limit < ordered.length;
    const last = slice.at(-1);
    return {
      items: structuredClone(slice),
      nextCursor: hasMore && last ? last.versionId : null,
    };
  }

  async createVersion(
    projectId: string,
    input: CoreCreateProjectVersion,
    idempotencyKey?: string,
  ): Promise<CoreProjectVersion> {
    this.assertGovernance();
    this.assertProjectWritable();
    if (projectId !== this.project.projectId) {
      throw adminHttpError(404, { code: "NOT_FOUND" }, "fixture");
    }
    if (idempotencyKey) {
      const prior = this.createRequests.get(idempotencyKey);
      if (prior) {
        if (prior.input !== JSON.stringify(input)) {
          throw adminHttpError(
            409,
            { code: "IDEMPOTENCY_KEY_REUSED" },
            "fixture",
          );
        }
        return structuredClone(prior.version);
      }
    }
    if (!VERSION_KEY_PATTERN.test(input.key)) {
      throw adminHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/key" }] },
        "fixture",
      );
    }
    if (!input.name.trim()) {
      throw adminHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/name" }] },
        "fixture",
      );
    }
    if (this.versions.some((v) => v.key === input.key)) {
      throw adminHttpError(409, { code: "VERSION_KEY_EXISTS" }, "fixture");
    }
    const created: CoreProjectVersion = {
      versionId: `version-${input.key.replace(/[^A-Za-z0-9]/g, "")}-${this.etagCounter + 1}`,
      projectId: this.project.projectId,
      key: input.key,
      name: input.name,
      status: "active",
      authorization: { ...this.project.authorization },
    };
    this.versions.push(created);
    this.versionEtags.set(created.versionId, this.rotateEtag());
    if (idempotencyKey) {
      this.createRequests.set(idempotencyKey, {
        input: JSON.stringify(input),
        version: structuredClone(created),
      });
    }
    return structuredClone(created);
  }

  async getVersion(versionId: string): Promise<Tagged<CoreProjectVersion>> {
    const found = this.versions.find((v) => v.versionId === versionId);
    if (!found) throw adminHttpError(404, { code: "NOT_FOUND" }, "fixture");
    return { value: structuredClone(found), etag: this.versionEtag(found) };
  }

  async updateVersion(
    versionId: string,
    input: CoreUpdateProjectVersion,
    etag: string,
  ): Promise<Tagged<CoreProjectVersion>> {
    this.assertGovernance();
    this.assertProjectWritable();
    const found = this.versions.find((v) => v.versionId === versionId);
    if (!found) throw adminHttpError(404, { code: "NOT_FOUND" }, "fixture");
    if (found.status === "archived") {
      throw adminHttpError(409, { code: "ARCHIVED" }, "fixture");
    }
    if (input.name !== undefined && !input.name.trim()) {
      throw adminHttpError(
        422,
        { code: "VALIDATION_FAILED", errors: [{ pointer: "/name" }] },
        "fixture",
      );
    }
    if (input.status !== undefined) {
      if (!allowedStatusAdvance(found.status, input.status)) {
        throw adminHttpError(
          422,
          { code: "VALIDATION_FAILED", errors: [{ pointer: "/status" }] },
          "fixture",
        );
      }
      if (
        input.status === "archived" &&
        this.project.defaultProductVersionId === versionId
      ) {
        throw adminHttpError(
          422,
          { code: "VALIDATION_FAILED", errors: [{ pointer: "/status" }] },
          "fixture",
        );
      }
    }
    this.requireIfMatch(etag, this.versionEtag(found));
    if (input.name !== undefined) found.name = input.name;
    if (input.status !== undefined) found.status = input.status;
    this.versionEtags.set(found.versionId, this.rotateEtag());
    return { value: structuredClone(found), etag: this.versionEtag(found) };
  }
}

// --------------------------------------------------------------------------
// HTTP Implementation against the formal OpenAPI 0.11.0 contract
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
  ): Promise<{ data: T; headers: Headers }> {
    const url = `${this.baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    const headers = new Headers({
      Accept: "application/json",
      ...this.getHeaders(),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers as Record<string, string>),
    });
    const res = await apiFetch(url, { ...options, headers });
    if (!res.ok) {
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        // problem+json parse failure keeps the status-only message
      }
      throw adminHttpError(res.status, body, url);
    }
    const data = (await res.json()) as T;
    return { data, headers: res.headers };
  }

  async getProject(projectId: string): Promise<Tagged<CoreProject>> {
    const { data, headers } = await this.request<CoreProject>(
      `/projects/${projectId}`,
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async updateProject(
    projectId: string,
    input: CoreUpdateProject,
    etag: string,
  ): Promise<Tagged<CoreProject>> {
    const { data, headers } = await this.request<CoreProject>(
      `/projects/${projectId}`,
      {
        method: "PATCH",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async archiveProject(
    projectId: string,
    idempotencyKey?: string,
  ): Promise<CoreProject> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const { data } = await this.request<CoreProject>(
      `/projects/${projectId}/archive`,
      { method: "POST", headers },
    );
    return data;
  }

  async listVersions(
    projectId: string,
    options?: ListVersionsOptions,
  ): Promise<{
    items: CoreProjectVersion[];
    nextCursor: string | null;
  }> {
    if (options) {
      const query = new URLSearchParams({
        limit: String(options.limit ?? 20),
      });
      if (options.cursor) query.set("cursor", options.cursor);
      const { data } = await this.request<{
        items: CoreProjectVersion[];
        nextCursor: string | null;
      }>(`/projects/${projectId}/versions?${query.toString()}`);
      return { items: data.items, nextCursor: data.nextCursor };
    }
    const items: CoreProjectVersion[] = [];
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const { data } = await this.request<{
        items: CoreProjectVersion[];
        nextCursor: string | null;
      }>(`/projects/${projectId}/versions?${query.toString()}`);
      items.push(...data.items);
      cursor = data.nextCursor;
    } while (cursor);
    return { items, nextCursor: null };
  }

  async createVersion(
    projectId: string,
    input: CoreCreateProjectVersion,
    idempotencyKey?: string,
  ): Promise<CoreProjectVersion> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const { data } = await this.request<CoreProjectVersion>(
      `/projects/${projectId}/versions`,
      { method: "POST", headers, body: JSON.stringify(input) },
    );
    return data;
  }

  async getVersion(versionId: string): Promise<Tagged<CoreProjectVersion>> {
    const { data, headers } = await this.request<CoreProjectVersion>(
      `/versions/${versionId}`,
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async updateVersion(
    versionId: string,
    input: CoreUpdateProjectVersion,
    etag: string,
  ): Promise<Tagged<CoreProjectVersion>> {
    const { data, headers } = await this.request<CoreProjectVersion>(
      `/versions/${versionId}`,
      {
        method: "PATCH",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }
}
