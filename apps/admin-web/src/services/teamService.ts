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

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type { FixtureTeamService } from "../fixtures/services/teamServiceFixture.ts";
