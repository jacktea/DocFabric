import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import type {
  CoreProject,
  CoreCreateProjectRequest,
  CoreProjectListResponse,
} from "./coreApiTypes.ts";
import type { Project, Organization } from "../types.ts";
import {
  DEFAULT_SHARED_CACHE_TTL_MS,
  invalidateHttpCache,
  requestJson,
} from "./http.ts";

export type CoreProjectCounts = components["schemas"]["ProjectCounts"];
export type CoreOrganizationCounts =
  components["schemas"]["OrganizationCounts"];

/**
 * 将 Core API 返回的领域实体 CoreProject 转换为前端视图模型 Project。
 * 遵循设计冻结决定：
 * - Project 内部以项目名称为主标识；
 * - 模板不作为永久类型字段持久化；
 * - 状态映射：lifecycle "active" | "archived" -> status。
 */
export function adaptCoreProject(
  core: CoreProject,
  extra?: Partial<Project>,
): Project {
  // 提取两字英文缩写作为代号
  const trimmed = core.name.trim();
  const words = trimmed.split(/\s+/);
  let code = "PR";
  if (words.length >= 2) {
    code = (words[0][0] + words[1][0]).toUpperCase();
  } else if (trimmed.length >= 2) {
    code = trimmed.slice(0, 2).toUpperCase();
  } else if (trimmed.length === 1) {
    code = trimmed.toUpperCase() + "P";
  }

  return {
    id: core.projectId,
    orgId: core.organizationId,
    code: extra?.code ?? code,
    name: core.name,
    description:
      extra?.description ??
      `${core.name} 知识库与多端发布渠道管理（默认语言：${core.defaultLocale}）`,
    // 正式契约只提供 Project 身份、生命周期、默认语言与授权上下文；
    // 团队、统计、最近访问/更新时间均无口径，如实标记为未提供而不是伪造。
    team: extra?.team ?? "未提供",
    contentCount: extra?.contentCount ?? 0,
    sitesCount: extra?.sitesCount ?? 0,
    sites: extra?.sites ?? [],
    risksCount: extra?.risksCount ?? 0,
    membersCount: extra?.membersCount ?? 0,
    lastVisited: extra?.lastVisited ?? "未提供",
    lastUpdated: extra?.lastUpdated ?? "未提供",
    starred: extra?.starred ?? false,
    status: core.lifecycle,
    role: core.authorization.role,
    defaultLocale: core.defaultLocale,
    metricsAvailable: extra?.metricsAvailable ?? false,
  };
}

interface ProjectProblemBody {
  code?: string;
  errors?: { pointer?: string; code?: string }[];
}

/** Attaches status/contract code/body so Hub states can branch precisely. */
export function projectHttpError(
  status: number,
  body: unknown,
  url: string,
): Error {
  const problem = (body ?? {}) as ProjectProblemBody;
  const err = new Error(describeProjectProblem(status, problem));
  (err as Error & { status: number }).status = status;
  (err as Error & { code?: string }).code = problem.code;
  (err as Error & { body: unknown }).body = body;
  (err as Error & { url?: string }).url = url;
  return err;
}

export function describeProjectProblem(
  status: number,
  problem: ProjectProblemBody,
): string {
  const pointer = problem.errors?.[0]?.pointer ?? "";
  switch (problem.code) {
    case "FORBIDDEN":
      return "当前身份无权访问该组织或项目（403）。";
    case "NOT_FOUND":
      return "项目不存在或不可见（同形 404，不区分无权与缺失）。";
    case "RESOURCE_CONFLICT":
      return "项目表示已被并发修改（ETag 不一致），请重新加载。";
    case "PRECONDITION_REQUIRED":
      return "缺少 If-Match 前置条件，无法安全提交。";
    case "IDEMPOTENCY_KEY_REUSED":
      return "幂等键已被不同请求使用，请重试（将生成新的幂等键）。";
    case "VALIDATION_FAILED":
      if (pointer === "/name") return "项目名称不能为空或超出 64 个字符。";
      if (pointer === "/defaultLocale")
        return "默认语言不符合契约 Locale 形状。";
      if (pointer === "/organizationId")
        return "Organization ID 不符合契约 Id 形状。";
      return "项目创建参数校验失败。";
    default:
      if (status === 409) return "该组织下已存在同名项目。";
      if (status === 401) return "未认证身份或登录凭证已失效（401）。";
      if (status === 403) return "无权在该组织下执行此操作（403）。";
      if (status === 404) return "项目不存在或不可见（404）。";
      if (status === 422) return "项目创建参数校验失败（422）。";
      return `请求失败（HTTP ${status}）。`;
  }
}

export interface ListProjectsOptions {
  searchTerm?: string;
  statusFilter?: string;
  teamFilter?: string;
  sortBy?: string;
}

export interface ProjectService {
  readonly demo: boolean;
  getOrganizations(): Promise<Organization[]>;
  listProjects(
    orgId: string,
    options?: ListProjectsOptions,
    signal?: AbortSignal,
  ): Promise<{
    projects: Project[];
    total: number;
    nextCursor: string | null;
  }>;
  createProject(
    request: CoreCreateProjectRequest,
    signal?: AbortSignal,
  ): Promise<Project>;
  getProject(projectId: string, signal?: AbortSignal): Promise<Project>;
  archiveProject(projectId: string, signal?: AbortSignal): Promise<Project>;
  /** Wave 1 aggregate: one permission-filtered request replaces N list reads. */
  getProjectCounts(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<CoreProjectCounts>;
  /** Organization sidebar badges (projects/teams/members/OIDC). */
  getOrganizationCounts(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<CoreOrganizationCounts>;
}

// --------------------------------------------------------------------------
// Real HTTP Core API implementation (OpenAPI 0.11.0 listProjects/createProject/
// getProject/archiveProject only). Organization enumeration has no contract
// operation: the caller supplies the explicit organizationId.
// --------------------------------------------------------------------------

export class HttpProjectService implements ProjectService {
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
    cacheTtlMs = 0,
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
      errorFactory: projectHttpError,
      cacheTtlMs,
    });
    return { data, headers };
  }

  async getOrganizations(): Promise<Organization[]> {
    throw new Error(
      "正式契约（OpenAPI 0.11.0）未提供组织枚举操作；请在连接配置中显式输入 Organization ID。",
    );
  }

  async listProjects(
    orgId: string,
    options: ListProjectsOptions = {},
    signal?: AbortSignal,
  ): Promise<{
    projects: Project[];
    total: number;
    nextCursor: string | null;
  }> {
    const fetched: CoreProject[] = [];
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const query = new URLSearchParams({
        organizationId: orgId,
        limit: "100",
      });
      if (cursor) query.set("cursor", cursor);
      const { data } = await this.request<CoreProjectListResponse>(
        `/projects?${query.toString()}`,
        { signal },
        DEFAULT_SHARED_CACHE_TTL_MS,
      );
      fetched.push(...data.items);
      cursor = data.nextCursor;
    } while (cursor);

    let projects = fetched.map((item) => adaptCoreProject(item));
    const {
      searchTerm = "",
      statusFilter = "all",
      sortBy = "updated",
    } = options;
    if (statusFilter !== "all") {
      projects = projects.filter((p) => p.status === statusFilter);
    }
    if (searchTerm.trim()) {
      const term = searchTerm.trim().toLowerCase();
      projects = projects.filter(
        (p) =>
          p.name.toLowerCase().includes(term) ||
          p.code.toLowerCase().includes(term) ||
          p.description.toLowerCase().includes(term),
      );
    }
    if (sortBy === "name") {
      projects = [...projects].sort((a, b) =>
        a.name.localeCompare(b.name, "zh-CN"),
      );
    }
    return { projects, total: projects.length, nextCursor: null };
  }

  async createProject(
    request: CoreCreateProjectRequest,
    signal?: AbortSignal,
  ): Promise<Project> {
    if (!request.name || !request.name.trim()) {
      throw new Error("项目名称不能为空");
    }
    if (request.name.trim().length > 64) {
      throw new Error("项目名称不能超过 64 个字符");
    }
    if (!request.organizationId) {
      throw new Error("必须指定所属组织");
    }
    if (!request.defaultLocale) {
      throw new Error("必须指定项目默认语言");
    }
    if (request.template && request.template !== "blank") {
      throw new Error(
        `不支持的模板类型 '${request.template}'。根据设计决议，当前仅支持 'blank'（空白模板）进行一次性初始化，且模板不作为永久项目类型`,
      );
    }
    const { data } = await this.request<CoreProject>("/projects", {
      method: "POST",
      headers: { "Idempotency-Key": randomId() },
      body: JSON.stringify({
        organizationId: request.organizationId,
        name: request.name.trim(),
        defaultLocale: request.defaultLocale,
        ...(request.template ? { template: request.template } : {}),
      }),
      signal,
    });
    // The Organization counts are a sibling scope of the new Project.
    invalidateHttpCache({ organizationId: request.organizationId });
    return adaptCoreProject(data);
  }

  async getProject(projectId: string, signal?: AbortSignal): Promise<Project> {
    const { data } = await this.request<CoreProject>(
      `/projects/${encodeURIComponent(projectId)}`,
      { signal },
      DEFAULT_SHARED_CACHE_TTL_MS,
    );
    return adaptCoreProject(data);
  }

  async archiveProject(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<Project> {
    const { data } = await this.request<CoreProject>(
      `/projects/${encodeURIComponent(projectId)}/archive`,
      {
        method: "POST",
        headers: { "Idempotency-Key": randomId() },
        signal,
      },
    );
    return adaptCoreProject(data);
  }

  async getProjectCounts(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<CoreProjectCounts> {
    const { data } = await this.request<CoreProjectCounts>(
      `/projects/${encodeURIComponent(projectId)}/counts`,
      { signal },
      DEFAULT_SHARED_CACHE_TTL_MS,
    );
    return data;
  }

  async getOrganizationCounts(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<CoreOrganizationCounts> {
    const { data } = await this.request<CoreOrganizationCounts>(
      `/organizations/${encodeURIComponent(organizationId)}/counts`,
      { signal },
      DEFAULT_SHARED_CACHE_TTL_MS,
    );
    return data;
  }
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type { DefaultProjectService } from "../fixtures/services/projectServiceFixture.ts";

// Production-safe default (P8-T021); demo uses demoServices().project().
export const defaultProjectService = new HttpProjectService();
