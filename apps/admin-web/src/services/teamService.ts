import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import { requestJson } from "./http.ts";

export type CoreTeam = components["schemas"]["Team"];
export type CoreTeamSummary = components["schemas"]["TeamSummary"];
export type CoreTeamMember = components["schemas"]["TeamMember"];
export type CoreCreateTeam = components["schemas"]["CreateTeam"];
export type CoreUpdateTeam = components["schemas"]["UpdateTeam"];
export type CoreProjectMember = components["schemas"]["ProjectMember"];

export interface TeamListOptions {
  cursor?: string;
  limit?: number;
}

/**
 * P7-T001: Organization Team directory and Project member roster.
 * Teams are Organization-scoped identity; Project membership lists the
 * effective role with direct and team-derived sources kept apart.
 */
export interface TeamService {
  readonly demo: boolean;
  listTeams(
    organizationId: string,
    options?: TeamListOptions,
    signal?: AbortSignal,
  ): Promise<{ items: CoreTeamSummary[]; nextCursor: string | null }>;
  createTeam(
    organizationId: string,
    input: CoreCreateTeam,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreTeam>>;
  getTeam(teamId: string, signal?: AbortSignal): Promise<Tagged<CoreTeam>>;
  updateTeam(
    teamId: string,
    input: CoreUpdateTeam,
    etag: string,
  ): Promise<Tagged<CoreTeam>>;
  replaceTeamMembers(
    teamId: string,
    userIds: string[],
    etag: string,
  ): Promise<Tagged<CoreTeam>>;
  listProjectMembers(
    projectId: string,
    options?: TeamListOptions,
    signal?: AbortSignal,
  ): Promise<{ items: CoreProjectMember[]; nextCursor: string | null }>;
}

export interface TeamServiceError extends Error {
  status?: number;
  code?: string;
  url?: string;
}

export function teamHttpError(
  status: number,
  body: unknown,
  url: string,
): TeamServiceError {
  const problem = (body ?? {}) as { code?: string };
  let message: string;
  switch (problem.code) {
    case "LAST_ADMINISTRATOR":
      message = "团队及其直接授权移除后会使项目没有管理员（409），操作被拒绝。";
      break;
    case "RESOURCE_CONFLICT":
      message = "目标已被并发修改（412），请重新加载后再提交。";
      break;
    case "PRECONDITION_REQUIRED":
      message = "缺少 If-Match 前置条件（428），无法安全提交。";
      break;
    case "FORBIDDEN":
      message = "需要组织管理员权限（403）。";
      break;
    case "NOT_FOUND":
      message = "团队不存在或不可见（同形 404）。";
      break;
    case "VALIDATION_FAILED":
      message = "输入校验失败（422）：请检查名称、描述与成员。";
      break;
    default:
      message =
        status === 401
          ? "登录已失效，请重新登录。"
          : `请求失败（HTTP ${status}）。`;
  }
  const err = new Error(message) as TeamServiceError;
  err.status = status;
  err.code = problem.code;
  err.url = url;
  return err;
}

export function teamIdempotencyKey(prefix: string): string {
  return `${prefix}-${randomId().replace(/-/g, "").slice(0, 24)}`;
}

export class HttpTeamService implements TeamService {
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
      errorFactory: teamHttpError,
    });
    return { data, headers };
  }

  async listTeams(
    organizationId: string,
    options: TeamListOptions = {},
    signal?: AbortSignal,
  ): Promise<{ items: CoreTeamSummary[]; nextCursor: string | null }> {
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    const qs = query.toString() ? `?${query}` : "";
    const { data } = await this.request<{
      items: CoreTeamSummary[];
      nextCursor: string | null;
    }>(`/organizations/${organizationId}/teams${qs}`, { signal });
    return { items: data.items, nextCursor: data.nextCursor };
  }

  async createTeam(
    organizationId: string,
    input: CoreCreateTeam,
    key?: string,
  ): Promise<Tagged<CoreTeam>> {
    const { data, headers } = await this.request<CoreTeam>(
      `/organizations/${organizationId}/teams`,
      {
        method: "POST",
        headers: {
          "Idempotency-Key": key ?? teamIdempotencyKey("teamcreate"),
        },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async getTeam(
    teamId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreTeam>> {
    const { data, headers } = await this.request<CoreTeam>(`/teams/${teamId}`, {
      signal,
    });
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async updateTeam(
    teamId: string,
    input: CoreUpdateTeam,
    etag: string,
  ): Promise<Tagged<CoreTeam>> {
    const { data, headers } = await this.request<CoreTeam>(`/teams/${teamId}`, {
      method: "PUT",
      headers: { "If-Match": etag },
      body: JSON.stringify(input),
    });
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async replaceTeamMembers(
    teamId: string,
    userIds: string[],
    etag: string,
  ): Promise<Tagged<CoreTeam>> {
    const { data, headers } = await this.request<CoreTeam>(
      `/teams/${teamId}/members`,
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify({ userIds }),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async listProjectMembers(
    projectId: string,
    options: TeamListOptions = {},
    signal?: AbortSignal,
  ): Promise<{ items: CoreProjectMember[]; nextCursor: string | null }> {
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    const qs = query.toString() ? `?${query}` : "";
    const { data } = await this.request<{
      items: CoreProjectMember[];
      nextCursor: string | null;
    }>(`/projects/${projectId}/members${qs}`, { signal });
    return { items: data.items, nextCursor: data.nextCursor };
  }
}

// --------------------------------------------------------------------------
// Offline fixture implementation (?demo=fixture)
// --------------------------------------------------------------------------

export const FIXTURE_TEAM_ORGANIZATION = "org-1";

interface FixtureTeamEntry {
  team: CoreTeam;
  etag: string;
}

const FIXTURE_DIRECT_MEMBERS: CoreProjectMember[] = [
  {
    userId: "user-admin",
    displayName: "李文华",
    role: "administrator",
    sources: [
      { kind: "direct", role: "administrator", teamId: null, teamName: null },
    ],
  },
  {
    userId: "user-viewer",
    displayName: "赵晓",
    role: "viewer",
    sources: [{ kind: "direct", role: "viewer", teamId: null, teamName: null }],
  },
];

const FIXTURE_TEAM_ROLES: Record<string, { role: string; teamId: string }> = {
  "user-admin": { role: "administrator", teamId: "team-platform" },
  "user-editor-1": { role: "editor", teamId: "team-platform" },
  "user-reviewer": { role: "reviewer", teamId: "team-review" },
};

function fixtureDisplayName(userId: string): string {
  const names: Record<string, string> = {
    "user-admin": "李文华",
    "user-editor-1": "王敏",
    "user-reviewer": "陈静",
    "user-viewer": "赵晓",
  };
  return names[userId] ?? userId;
}

export class FixtureTeamService implements TeamService {
  readonly demo = true;
  private readonly entries = new Map<string, FixtureTeamEntry>();
  private counter = 0;

  constructor() {
    this.add(
      "team-platform",
      "平台工程",
      "负责开放平台与 API 定义的工程团队。",
      ["user-admin", "user-editor-1"],
    );
    this.add("team-review", "内容治理", "负责审核规范与术语一致性。", [
      "user-reviewer",
    ]);
  }

  private add(
    teamId: string,
    name: string,
    description: string,
    userIds: string[],
  ) {
    this.entries.set(teamId, {
      team: {
        teamId,
        organizationId: FIXTURE_TEAM_ORGANIZATION,
        name,
        description,
        members: userIds.map((userId) => ({
          userId,
          displayName: fixtureDisplayName(userId),
        })),
      },
      etag: `"team-${teamId}-${this.counter++}"`,
    });
  }

  private entry(teamId: string): FixtureTeamEntry {
    const found = this.entries.get(teamId);
    if (!found) throw teamHttpError(404, { code: "NOT_FOUND" }, "fixture");
    return found;
  }

  async listTeams(
    organizationId: string,
    options: TeamListOptions = {},
    _signal?: AbortSignal,
  ): Promise<{ items: CoreTeamSummary[]; nextCursor: string | null }> {
    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw teamHttpError(400, {}, "fixture");
    const offset = options.cursor ? Number(options.cursor.split(":")[1]) : 0;
    const all = [...this.entries.values()]
      .filter((e) => e.team.organizationId === organizationId)
      .sort((a, b) => a.team.teamId.localeCompare(b.team.teamId))
      .map((e) => ({
        teamId: e.team.teamId,
        organizationId: e.team.organizationId,
        name: e.team.name,
        description: e.team.description,
        memberCount: e.team.members.length,
      }));
    const page = all.slice(offset, offset + limit);
    const next = offset + page.length;
    return {
      items: structuredClone(page),
      nextCursor: next < all.length ? `teams:${next}` : null,
    };
  }

  async createTeam(
    organizationId: string,
    input: CoreCreateTeam,
    key?: string,
  ): Promise<Tagged<CoreTeam>> {
    void organizationId;
    if (!key) throw teamHttpError(400, {}, "fixture");
    if (!input.name.trim())
      throw teamHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");
    const teamId = `tm-${randomId().slice(0, 6)}`;
    this.add(
      teamId,
      input.name.trim(),
      input.description ?? "",
      input.memberIds ?? [],
    );
    return this.getTeam(teamId);
  }

  async getTeam(
    teamId: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreTeam>> {
    const entry = this.entry(teamId);
    return { value: structuredClone(entry.team), etag: entry.etag };
  }

  async updateTeam(
    teamId: string,
    input: CoreUpdateTeam,
    etag: string,
  ): Promise<Tagged<CoreTeam>> {
    const entry = this.entry(teamId);
    if (etag !== entry.etag)
      throw teamHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
    if (input.name !== undefined && !input.name.trim())
      throw teamHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");
    if (input.name !== undefined) entry.team.name = input.name.trim();
    if (input.description !== undefined)
      entry.team.description = input.description;
    entry.etag = `"team-${teamId}-${this.counter++}"`;
    return { value: structuredClone(entry.team), etag: entry.etag };
  }

  async replaceTeamMembers(
    teamId: string,
    userIds: string[],
    etag: string,
  ): Promise<Tagged<CoreTeam>> {
    const entry = this.entry(teamId);
    if (etag !== entry.etag)
      throw teamHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
    entry.team.members = [...new Set(userIds)].map((userId) => ({
      userId,
      displayName: fixtureDisplayName(userId),
    }));
    entry.etag = `"team-${teamId}-${this.counter++}"`;
    return { value: structuredClone(entry.team), etag: entry.etag };
  }

  async listProjectMembers(
    _projectId: string,
    _options: TeamListOptions = {},
    _signal?: AbortSignal,
  ): Promise<{ items: CoreProjectMember[]; nextCursor: string | null }> {
    const byUser = new Map<string, CoreProjectMember>();
    for (const member of FIXTURE_DIRECT_MEMBERS)
      byUser.set(member.userId, structuredClone(member));
    for (const [userId, grant] of Object.entries(FIXTURE_TEAM_ROLES)) {
      const team = this.entries.get(grant.teamId);
      if (!team || !team.team.members.some((m) => m.userId === userId))
        continue;
      const current = byUser.get(userId);
      const source = {
        kind: "team" as const,
        role: grant.role as CoreProjectMember["role"],
        teamId: grant.teamId,
        teamName: team.team.name,
      };
      if (current) current.sources.unshift(source);
      else
        byUser.set(userId, {
          userId,
          displayName: fixtureDisplayName(userId),
          role: grant.role as CoreProjectMember["role"],
          sources: [source],
        });
    }
    return {
      items: [...byUser.values()].sort((a, b) =>
        a.userId.localeCompare(b.userId),
      ),
      nextCursor: null,
    };
  }
}
