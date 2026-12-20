// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { Project } from "../../types.ts";
import type { Organization } from "../../types.ts";
import { FIXTURE_PROJECTS } from "../mockData.ts";
import { FIXTURE_ORGS } from "../mockData.ts";
import { apiFetch } from "../../services/http.ts";
import type { CoreProjectListResponse } from "../../services/coreApiTypes.ts";
import type { CoreCreateProjectRequest } from "../../services/coreApiTypes.ts";
import type { CoreProject } from "../../services/coreApiTypes.ts";
import { FIXTURE_DOCUMENTS, FIXTURE_SPACES } from "../mockData.ts";
import type {
  ProjectService,
  ListProjectsOptions,
  CoreProjectCounts,
  CoreOrganizationCounts,
} from "../../services/projectService.ts";
import { adaptCoreProject } from "../../services/projectService.ts";

export class DefaultProjectService implements ProjectService {
  readonly demo = true;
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
    signal?: AbortSignal,
  ): Promise<{
    projects: Project[];
    total: number;
    nextCursor: string | null;
  }> {
    signal?.throwIfAborted();
    // 若配置了真实后端 API，则请求 GET /projects?organizationId=...
    if (this.apiBaseUrl && this.bearerToken) {
      const url = new URL("/projects", this.apiBaseUrl);
      url.searchParams.set("organizationId", orgId);
      const res = await apiFetch(url.toString(), {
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

  async createProject(
    request: CoreCreateProjectRequest,
    signal?: AbortSignal,
  ): Promise<Project> {
    signal?.throwIfAborted();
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
      const res = await apiFetch(url.toString(), {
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

  async getProject(projectId: string, signal?: AbortSignal): Promise<Project> {
    signal?.throwIfAborted();
    const found = this.inMemoryProjects.find((p) => p.id === projectId);
    if (!found) {
      throw new Error("404: 项目不存在或无权访问");
    }
    return found;
  }

  async archiveProject(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<Project> {
    const proj = await this.getProject(projectId, signal);
    proj.status = "archived";
    return proj;
  }

  async getProjectCounts(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<CoreProjectCounts> {
    signal?.throwIfAborted();
    const project = this.inMemoryProjects.find((p) => p.id === projectId);
    if (!project) throw new Error("404: 项目不存在或无权访问");
    const sites = project.sites?.length ?? 0;
    const projectDocuments = FIXTURE_DOCUMENTS.filter(
      (d) => d.projectId === projectId,
    );
    const pendingReviewDocuments = projectDocuments.filter((d) =>
      d.variants.some((v) => v.editorialState === "in_review"),
    ).length;
    const assignedToMeDocuments = projectDocuments.filter((d) =>
      d.variants.some(
        (v) =>
          v.assignedReviewerUserId === "demo-user" &&
          v.editorialState === "in_review",
      ),
    ).length;
    const ownedByMeDocuments = projectDocuments.filter(
      (d) =>
        d.ownerName.includes("李文华") ||
        d.lastUpdatedBy.includes("李文华") ||
        d.ownerUserId === "demo-user",
    ).length;
    return {
      projectId,
      spaces: FIXTURE_SPACES.filter((s) => s.projectId === projectId).length,
      documents: projectDocuments.length,
      pendingReviewDocuments,
      faqs: 0,
      snippets: 0,
      assets: 0,
      apiDefinitions: 0,
      sites,
      members: 0,
      assignedToMeDocuments,
      ownedByMeDocuments,
    };
  }

  async getOrganizationCounts(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<CoreOrganizationCounts> {
    signal?.throwIfAborted();
    return {
      organizationId,
      projects: this.inMemoryProjects.filter(
        (p) => p.orgId === organizationId || organizationId === "org-1",
      ).length,
      teams: 2,
      members: 4,
      oidcConfigured: true,
      oidcEnabled: true,
    };
  }
}

export const defaultProjectService = new DefaultProjectService();
