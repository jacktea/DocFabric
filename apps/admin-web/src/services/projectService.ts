import type {
  CoreProject,
  CoreCreateProjectRequest,
  CoreProjectListResponse,
} from "./coreApiTypes.ts";
import type { Project, Organization } from "../types.ts";
import { FIXTURE_PROJECTS, FIXTURE_ORGS } from "../fixtures/mockData.ts";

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
    version:
      extra?.version ??
      (core.defaultProductVersionId ? "v1.0.0" : "初始版本 (无默认版本)"),
    description:
      extra?.description ??
      `${core.name} 知识库与多端发布渠道管理（默认语言：${core.defaultLocale}）`,
    team: extra?.team ?? "核心产品知识团队",
    contentCount: extra?.contentCount ?? 0,
    sitesCount: extra?.sitesCount ?? 0,
    sites: extra?.sites ?? [],
    risksCount: extra?.risksCount ?? 0,
    membersCount: extra?.membersCount ?? 1,
    lastVisited: extra?.lastVisited ?? "刚刚访问",
    lastUpdated: extra?.lastUpdated ?? "刚刚更新",
    starred: extra?.starred ?? false,
    status: core.lifecycle,
  };
}

export interface ListProjectsOptions {
  searchTerm?: string;
  statusFilter?: string;
  teamFilter?: string;
  sortBy?: string;
}

export interface ProjectService {
  getOrganizations(): Promise<Organization[]>;
  listProjects(
    orgId: string,
    options?: ListProjectsOptions,
  ): Promise<{
    projects: Project[];
    total: number;
    nextCursor: string | null;
  }>;
  createProject(request: CoreCreateProjectRequest): Promise<Project>;
  getProject(projectId: string): Promise<Project>;
  archiveProject(projectId: string): Promise<Project>;
}

/**
 * 内存适配与可插拔 HTTP 服务实现。
 * 支持真实 Core API 端点接入，同时在离线或本地测试环境下保证完备的功能交互与契约不变性。
 */
export class DefaultProjectService implements ProjectService {
  private inMemoryProjects: Project[];
  private inMemoryOrgs: Organization[];
  private apiBaseUrl: string | null;
  private bearerToken: string | null;

  constructor(
    initialProjects: Project[] = FIXTURE_PROJECTS,
    initialOrgs: Organization[] = FIXTURE_ORGS,
    apiBaseUrl: string | null = null,
    bearerToken: string | null = null,
  ) {
    this.inMemoryProjects = [...initialProjects];
    this.inMemoryOrgs = [...initialOrgs];
    this.apiBaseUrl = apiBaseUrl;
    this.bearerToken = bearerToken;
  }

  setCredentials(baseUrl: string | null, token: string | null) {
    this.apiBaseUrl = baseUrl;
    this.bearerToken = token;
  }

  async getOrganizations(): Promise<Organization[]> {
    return [...this.inMemoryOrgs];
  }

  async listProjects(
    orgId: string,
    options: ListProjectsOptions = {},
  ): Promise<{
    projects: Project[];
    total: number;
    nextCursor: string | null;
  }> {
    // 若配置了真实后端 API，则请求 GET /projects?organizationId=...
    if (this.apiBaseUrl && this.bearerToken) {
      const url = new URL("/projects", this.apiBaseUrl);
      url.searchParams.set("organizationId", orgId);
      const res = await fetch(url.toString(), {
        headers: {
          Authorization: `Bearer ${this.bearerToken}`,
          Accept: "application/json",
        },
      });

      if (!res.ok) {
        if (res.status === 401) {
          throw new Error("401: 未认证身份或登录凭证已失效");
        }
        if (res.status === 403) {
          throw new Error("403: 无权访问该组织项目列表");
        }
        if (res.status === 404) {
          throw new Error("404: 组织不存在或不可见");
        }
        throw new Error(`HTTP Error: ${res.status}`);
      }

      const data: CoreProjectListResponse = await res.json();
      const mapped = data.items.map((item) => adaptCoreProject(item));
      return {
        projects: mapped,
        total: mapped.length,
        nextCursor: data.nextCursor,
      };
    }

    // 本地/离线模式过滤逻辑
    let list = this.inMemoryProjects.filter(
      (p) => p.orgId === orgId || orgId === "org-1",
    );

    const {
      searchTerm = "",
      statusFilter = "all",
      teamFilter = "all",
      sortBy = "updated",
    } = options;

    if (statusFilter !== "all") {
      list = list.filter((p) => p.status === statusFilter);
    }

    if (teamFilter !== "all") {
      list = list.filter((p) => p.team === teamFilter);
    }

    if (searchTerm.trim()) {
      const term = searchTerm.toLowerCase().trim();
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(term) ||
          p.code.toLowerCase().includes(term) ||
          p.version.toLowerCase().includes(term) ||
          p.team.toLowerCase().includes(term) ||
          p.description.toLowerCase().includes(term),
      );
    }

    list = [...list].sort((a, b) => {
      if (sortBy === "name") return a.name.localeCompare(b.name, "zh-CN");
      if (sortBy === "content") return b.contentCount - a.contentCount;
      if (sortBy === "sites") return b.sitesCount - a.sitesCount;
      return 0;
    });

    return {
      projects: list,
      total: list.length,
      nextCursor: null,
    };
  }

  async createProject(request: CoreCreateProjectRequest): Promise<Project> {
    // 契约验证（遵循 OpenAPI 0.11.0 与 ADR-009）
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
    // 核心不变量：Template 仅用于一次性初始化 blank，不形成永久 Project Type
    if (request.template && request.template !== "blank") {
      throw new Error(
        `不支持的模板类型 '${request.template}'。根据设计决议，当前仅支持 'blank'（空白模板）进行一次性初始化，且模板不作为永久项目类型`,
      );
    }

    // 若配置了真实后端 API，则请求 POST /projects
    if (this.apiBaseUrl && this.bearerToken) {
      const url = new URL("/projects", this.apiBaseUrl);
      const res = await fetch(url.toString(), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.bearerToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          organizationId: request.organizationId,
          name: request.name.trim(),
          defaultLocale: request.defaultLocale,
          template: request.template ?? "blank",
        }),
      });

      if (!res.ok) {
        if (res.status === 409) {
          throw new Error("该组织下已存在同名项目");
        }
        if (res.status === 403) {
          throw new Error("无权在该组织下创建项目（需要组织管理员角色）");
        }
        if (res.status === 422) {
          throw new Error("项目创建参数校验失败");
        }
        throw new Error(`创建失败 (HTTP ${res.status})`);
      }

      const createdCore: CoreProject = await res.json();
      const mapped = adaptCoreProject(createdCore);
      this.inMemoryProjects.unshift(mapped);
      return mapped;
    }

    // 本地重名检查
    const duplicate = this.inMemoryProjects.some(
      (p) =>
        p.orgId === request.organizationId &&
        p.name.toLowerCase() === request.name.trim().toLowerCase(),
    );
    if (duplicate) {
      throw new Error("该组织下已存在同名项目");
    }

    const newId = `project-${Date.now().toString(36)}`;
    const syntheticCore: CoreProject = {
      projectId: newId,
      organizationId: request.organizationId,
      name: request.name.trim(),
      lifecycle: "active",
      defaultLocale: request.defaultLocale,
      defaultProductVersionId: null,
      authorization: {
        principalId: "user-admin",
        organizationId: request.organizationId,
        projectId: newId,
        spaceId: null,
        role: "administrator",
      },
    };

    const newProject = adaptCoreProject(syntheticCore);
    this.inMemoryProjects.unshift(newProject);
    return newProject;
  }

  async getProject(projectId: string): Promise<Project> {
    const found = this.inMemoryProjects.find((p) => p.id === projectId);
    if (!found) {
      throw new Error("404: 项目不存在或无权访问");
    }
    return found;
  }

  async archiveProject(projectId: string): Promise<Project> {
    const proj = await this.getProject(projectId);
    proj.status = "archived";
    return proj;
  }
}

// 导出单例服务
export const defaultProjectService = new DefaultProjectService();
