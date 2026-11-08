import type { components } from "@docfabric/core-client";
import {
  ID_PATTERN,
  MATRIX_ROLES,
  permissionHttpError,
  type PermissionRole,
} from "./permissionService.ts";

export type CoreOrganizationMember =
  components["schemas"]["OrganizationMember"];
export type CoreOrganizationMemberList =
  components["schemas"]["OrganizationMemberList"];
export type CoreCreateOrganizationMember =
  components["schemas"]["CreateOrganizationMember"];
export type CoreUpdateOrganizationMember =
  components["schemas"]["UpdateOrganizationMember"];

export const LAST_ORGANIZATION_ADMINISTRATOR =
  "这是最后一名组织管理员。服务端拒绝降级或移除；请先任命其他组织管理员。";

export const NO_INVITATION_NOTE =
  "本仓库的身份契约不含邀请邮件或待激活邀请（ADR-040 非目标）。“添加成员”是对已有身份的准入授予，不会创建邀请记录。";

export interface OrganizationMemberService {
  readonly demo: boolean;
  listMembers(
    organizationId: string,
    cursor?: string,
    limit?: number,
  ): Promise<CoreOrganizationMemberList>;
  createMember(
    organizationId: string,
    input: CoreCreateOrganizationMember,
  ): Promise<{ value: CoreOrganizationMember; etag: string }>;
  updateMember(
    organizationId: string,
    userId: string,
    input: CoreUpdateOrganizationMember,
    etag: string,
  ): Promise<{ value: CoreOrganizationMember; etag: string }>;
  removeMember(organizationId: string, userId: string): Promise<void>;
}

const DEFAULT_MEMBERS: CoreOrganizationMember[] = [
  {
    userId: "user-admin",
    displayName: "组织管理员",
    role: "administrator",
    lastAdministrator: false,
    etag: '"orgmember-fixture-administrator"',
  },
  {
    userId: "user-reviewer",
    displayName: "内容审核",
    role: "reviewer",
    lastAdministrator: false,
    etag: '"orgmember-fixture-reviewer"',
  },
  {
    userId: "user-editor",
    displayName: "内容编辑",
    role: "editor",
    lastAdministrator: false,
    etag: '"orgmember-fixture-editor"',
  },
  {
    userId: "user-viewer",
    displayName: "只读成员",
    role: "viewer",
    lastAdministrator: false,
    etag: '"orgmember-fixture-viewer"',
  },
];

export interface FixtureOrganizationMemberOptions {
  organizationId?: string;
  members?: CoreOrganizationMember[];
  /** Demo the 403 path without changing the visible roster. */
  readOnly?: boolean;
}

/**
 * Offline mirror of backend/internal/core/org_members.go. The fixture keeps
 * the same server-side authority checks: a non-administrator cannot mutate,
 * and the last Organization administrator cannot be demoted or removed.
 */
export class FixtureOrganizationMemberService
  implements OrganizationMemberService
{
  readonly demo = true;
  private organizationId: string;
  private members: Map<string, CoreOrganizationMember>;
  private readOnly: boolean;

  constructor(options: FixtureOrganizationMemberOptions = {}) {
    this.organizationId = options.organizationId ?? "org-1";
    this.readOnly = options.readOnly ?? false;
    this.members = new Map(
      (
        options.members ??
        DEFAULT_MEMBERS.map((member) => ({
          ...member,
          lastAdministrator: false,
        }))
      ).map((member) => [member.userId, { ...member }]),
    );
    this.refreshLastAdministrator();
  }

  private refreshLastAdministrator() {
    const administrators = [...this.members.values()].filter(
      (member) => member.role === "administrator",
    );
    for (const member of this.members.values()) {
      member.lastAdministrator =
        member.role === "administrator" && administrators.length === 1;
    }
  }

  private etag(role: PermissionRole): string {
    return `"orgmember-fixture-${role}"`;
  }

  private fail(
    status: number,
    body: { code?: string; errors?: { pointer?: string }[] },
  ): never {
    throw permissionHttpError(
      status,
      body,
      "fixture",
      describeOrganizationMemberProblem(status, body),
    );
  }

  private requireAdministrator() {
    if (this.readOnly) {
      this.fail(403, { code: "FORBIDDEN" });
    }
  }

  private requireMember(userId: string): CoreOrganizationMember {
    const member = this.members.get(userId);
    if (!member) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    return member;
  }

  async listMembers(
    organizationId: string,
    cursor?: string,
    limit = 50,
  ): Promise<CoreOrganizationMemberList> {
    if (organizationId !== this.organizationId) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/limit" }],
      });
    }
    const sorted = [...this.members.values()]
      .sort((a, b) => a.userId.localeCompare(b.userId))
      .filter((member) => !cursor || member.userId > cursor)
      .slice(0, limit + 1);
    const page = sorted.slice(0, limit).map((member) => ({ ...member }));
    return {
      items: page,
      nextCursor:
        sorted.length > limit ? (page[page.length - 1]?.userId ?? null) : null,
    };
  }

  async createMember(
    organizationId: string,
    input: CoreCreateOrganizationMember,
  ): Promise<{ value: CoreOrganizationMember; etag: string }> {
    this.requireAdministrator();
    if (organizationId !== this.organizationId) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    const userId = input.userId;
    if (!ID_PATTERN.test(userId)) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/userId" }],
      });
    }
    if (!MATRIX_ROLES.includes(input.role)) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/role" }],
      });
    }
    if (this.members.has(userId)) {
      this.fail(409, { code: "MEMBERSHIP_EXISTS" });
    }
    const member: CoreOrganizationMember = {
      userId,
      displayName: userId,
      role: input.role,
      lastAdministrator: false,
      etag: this.etag(input.role),
    };
    this.members.set(userId, member);
    this.refreshLastAdministrator();
    return { value: structuredClone(member), etag: member.etag };
  }

  async updateMember(
    organizationId: string,
    userId: string,
    input: CoreUpdateOrganizationMember,
    etag: string,
  ): Promise<{ value: CoreOrganizationMember; etag: string }> {
    this.requireAdministrator();
    if (organizationId !== this.organizationId) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    const member = this.requireMember(userId);
    if (!MATRIX_ROLES.includes(input.role)) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/role" }],
      });
    }
    if (!etag) {
      this.fail(428, { code: "PRECONDITION_REQUIRED" });
    }
    if (etag !== member.etag) {
      this.fail(412, { code: "RESOURCE_CONFLICT" });
    }
    if (
      member.role === "administrator" &&
      input.role !== "administrator" &&
      member.lastAdministrator
    ) {
      this.fail(409, { code: "LAST_ADMINISTRATOR" });
    }
    member.role = input.role;
    member.etag = this.etag(input.role);
    this.refreshLastAdministrator();
    return { value: structuredClone(member), etag: member.etag };
  }

  async removeMember(organizationId: string, userId: string): Promise<void> {
    this.requireAdministrator();
    if (organizationId !== this.organizationId) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    const member = this.requireMember(userId);
    if (member.lastAdministrator) {
      this.fail(409, { code: "LAST_ADMINISTRATOR" });
    }
    this.members.delete(userId);
    this.refreshLastAdministrator();
  }
}

export function describeOrganizationMemberProblem(
  status: number,
  problem: { code?: string; errors?: { pointer?: string }[] },
): string {
  const pointer = problem.errors?.[0]?.pointer ?? "";
  switch (problem.code) {
    case "LAST_ADMINISTRATOR":
      return LAST_ORGANIZATION_ADMINISTRATOR;
    case "MEMBERSHIP_EXISTS":
      return "该身份已经是组织成员，请直接调整角色。";
    case "FORBIDDEN":
      return "服务器拒绝：只有组织管理员可以管理成员（403）。";
    case "UNAUTHENTICATED":
      return "登录已失效，请重新登录（401）。";
    case "NOT_FOUND":
      return "成员或组织不可见（同形 404）。";
    case "RESOURCE_CONFLICT":
      return "成员角色已被并发修改，已重新加载，请核对后重试。";
    case "PRECONDITION_REQUIRED":
      return "缺少成员版本前置条件，无法安全提交。";
    case "VALIDATION_FAILED":
      if (pointer === "/userId")
        return "身份无效：请输入已存在的身份 ID（本仓库不创建邀请或新身份）。";
      if (pointer === "/role")
        return "组织角色无效：必须是四类默认角色之一；组织角色不会产生项目权限。";
      return "输入校验失败，请检查各字段。";
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

export class HttpOrganizationMemberService
  implements OrganizationMemberService
{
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
    const res = await fetch(url, { ...options, headers });
    if (!res.ok) {
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        // keep status-only text when problem+json is unreadable
      }
      const problem = (body ?? {}) as {
        code?: string;
        errors?: { pointer?: string }[];
      };
      throw permissionHttpError(
        res.status,
        body,
        url,
        describeOrganizationMemberProblem(res.status, problem),
      );
    }
    if (res.status === 204)
      return { data: undefined as T, headers: res.headers };
    return { data: (await res.json()) as T, headers: res.headers };
  }

  async listMembers(
    organizationId: string,
    cursor?: string,
    limit = 50,
  ): Promise<CoreOrganizationMemberList> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    const { data } = await this.request<CoreOrganizationMemberList>(
      `/organizations/${organizationId}/members?${params.toString()}`,
    );
    return data;
  }

  async createMember(
    organizationId: string,
    input: CoreCreateOrganizationMember,
  ): Promise<{ value: CoreOrganizationMember; etag: string }> {
    const { data, headers } = await this.request<CoreOrganizationMember>(
      `/organizations/${organizationId}/members`,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey() },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? data.etag };
  }

  async updateMember(
    organizationId: string,
    userId: string,
    input: CoreUpdateOrganizationMember,
    etag: string,
  ): Promise<{ value: CoreOrganizationMember; etag: string }> {
    const { data, headers } = await this.request<CoreOrganizationMember>(
      `/organizations/${organizationId}/members/${userId}`,
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? data.etag };
  }

  async removeMember(organizationId: string, userId: string): Promise<void> {
    await this.request<void>(
      `/organizations/${organizationId}/members/${userId}`,
      { method: "DELETE" },
    );
  }
}

function idempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `org-member-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
