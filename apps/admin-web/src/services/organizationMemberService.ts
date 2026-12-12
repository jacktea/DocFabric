import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import { requestJson } from "./http.ts";
import {
  ID_PATTERN,
  MATRIX_ROLES,
  permissionHttpError,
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
    signal?: AbortSignal,
  ): Promise<CoreOrganizationMemberList>;
  createMember(
    organizationId: string,
    input: CoreCreateOrganizationMember,
    signal?: AbortSignal,
  ): Promise<{ value: CoreOrganizationMember; etag: string }>;
  updateMember(
    organizationId: string,
    userId: string,
    input: CoreUpdateOrganizationMember,
    etag: string,
    signal?: AbortSignal,
  ): Promise<{ value: CoreOrganizationMember; etag: string }>;
  resetPassword(
    organizationId: string,
    userId: string,
    password?: string,
    signal?: AbortSignal,
  ): Promise<{ temporaryPassword?: string; mustChangePassword: boolean }>;
  removeMember(
    organizationId: string,
    userId: string,
    signal?: AbortSignal,
  ): Promise<void>;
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
    userId: "user-admin",
    displayName: "组织管理员",
    username: "admin",
    role: "administrator",
    lastAdministrator: false,
    etag: '"orgmember-fixture-administrator"',
  },
  {
    userId: "user-reviewer",
    displayName: "内容审核",
    username: "reviewer",
    role: "reviewer",
    lastAdministrator: false,
    etag: '"orgmember-fixture-reviewer"',
  },
  {
    userId: "user-editor",
    displayName: "内容编辑",
    username: "editor",
    role: "editor",
    lastAdministrator: false,
    etag: '"orgmember-fixture-editor"',
  },
  {
    userId: "user-viewer",
    displayName: "只读成员",
    username: "viewer",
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

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$/;

function derivedUsername(email: string): string {
  const base = email
    .split("@")[0]
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 32)
    .replace(/[._-]+$/g, "");
  return base.length >= 3 ? base : "user";
}

/**
 * Offline mirror of backend/internal/core/org_members.go. The fixture keeps
 * the same server-side authority checks: a non-administrator cannot mutate,
 * and the last Organization administrator cannot be demoted or removed.
 */
export class FixtureOrganizationMemberService implements OrganizationMemberService {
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

  private etag(member: CoreOrganizationMember): string {
    return `"orgmember-fixture-${member.role}-${member.displayName}-${member.email ?? ""}-${member.username ?? ""}-${member.status ?? "active"}"`;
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

  private usernameTaken(username: string, exceptUserId?: string): boolean {
    for (const member of this.members.values()) {
      if (member.userId !== exceptUserId && member.username === username) {
        return true;
      }
    }
    return false;
  }

  private allocateUsername(base: string): string {
    for (let suffix = 1; suffix <= 1000; suffix += 1) {
      const tail = suffix === 1 ? "" : `-${suffix}`;
      const candidate = `${base.slice(0, Math.max(3, 32 - tail.length))}${tail}`;
      if (!this.usernameTaken(candidate)) {
        return candidate;
      }
    }
    return base;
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
    limit = 100,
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
    if (!MATRIX_ROLES.includes(input.role)) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/role" }],
      });
    }
    const byEmail = Boolean(input.email);
    const userId = byEmail
      ? `usr-${input.email!.replace(/[^a-zA-Z0-9]/g, "-")}`
      : (input.userId ?? "");
    const requestedUsername = input.username?.trim().toLowerCase() ?? "";
    if (
      byEmail &&
      requestedUsername &&
      !USERNAME_PATTERN.test(requestedUsername)
    ) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/username" }],
      });
    }
    if (!byEmail && requestedUsername) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/userId" }],
      });
    }
    if (!ID_PATTERN.test(userId)) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: byEmail ? "/email" : "/userId" }],
      });
    }
    if (byEmail && this.members.has(userId)) {
      this.fail(409, { code: "EMAIL_EXISTS" });
    }
    if (this.members.has(userId)) {
      this.fail(409, { code: "MEMBERSHIP_EXISTS" });
    }
    if (byEmail && (!input.displayName || !input.initialPassword)) {
      this.fail(422, {
        code: "VALIDATION_FAILED",
        errors: [{ pointer: "/displayName" }],
      });
    }
    let username: string | undefined;
    if (byEmail) {
      if (requestedUsername) {
        if (this.usernameTaken(requestedUsername)) {
          this.fail(409, { code: "USERNAME_EXISTS" });
        }
        username = requestedUsername;
      } else {
        username = this.allocateUsername(derivedUsername(input.email!));
      }
    }
    const member: CoreOrganizationMember = {
      userId,
      displayName: byEmail ? input.displayName! : userId,
      email: byEmail ? input.email : undefined,
      username,
      status: "active",
      hasPassword: byEmail,
      mustChangePassword: byEmail,
      role: input.role,
      lastAdministrator: false,
      etag: '"pending"',
    };
    member.etag = this.etag(member);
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
    if (input.role !== undefined && !MATRIX_ROLES.includes(input.role)) {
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
      input.role !== undefined &&
      input.role !== "administrator" &&
      member.lastAdministrator
    ) {
      this.fail(409, { code: "LAST_ADMINISTRATOR" });
    }
    if (input.role !== undefined) member.role = input.role;
    if (input.displayName !== undefined) member.displayName = input.displayName;
    if (input.email !== undefined) member.email = input.email;
    if (input.username !== undefined) {
      const next = input.username.trim().toLowerCase();
      if (!USERNAME_PATTERN.test(next)) {
        this.fail(422, {
          code: "VALIDATION_FAILED",
          errors: [{ pointer: "/username" }],
        });
      }
      if (this.usernameTaken(next, userId)) {
        this.fail(409, { code: "USERNAME_EXISTS" });
      }
      member.username = next;
    }
    if (input.status !== undefined) member.status = input.status;
    member.etag = this.etag(member);
    this.refreshLastAdministrator();
    return { value: structuredClone(member), etag: member.etag };
  }

  async resetPassword(
    organizationId: string,
    userId: string,
    password?: string,
  ): Promise<{ temporaryPassword?: string; mustChangePassword: boolean }> {
    this.requireAdministrator();
    if (organizationId !== this.organizationId) {
      this.fail(404, { code: "NOT_FOUND" });
    }
    const member = this.requireMember(userId);
    const temporaryPassword =
      password ??
      `Temp-${Math.random().toString(36).slice(2, 10)}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;
    member.mustChangePassword = true;
    member.hasPassword = true;
    return {
      temporaryPassword: password ? undefined : temporaryPassword,
      mustChangePassword: true,
    };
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
    case "EMAIL_EXISTS":
      return "该邮箱已存在账号；请使用“添加已有身份”或换一个邮箱。";
    case "USERNAME_EXISTS":
      return "该用户名已被占用，请换一个用户名。";
    case "USER_HAS_OTHER_ORGANIZATIONS":
      return "该账号还属于其他组织；资料、状态与密码只能由本人或平台运维处理。";
    case "CANNOT_DISABLE_SELF":
      return "不能停用当前登录账号。";
    case "SELF_PASSWORD_RESET":
      return "请在右上角用户菜单中修改自己的密码。";
    case "PASSWORD_CHANGE_REQUIRED":
      return "请先修改临时密码，再继续操作。";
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

export class HttpOrganizationMemberService implements OrganizationMemberService {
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
      errorFactory: (status, body, failedUrl) =>
        permissionHttpError(
          status,
          body,
          failedUrl,
          describeOrganizationMemberProblem(
            status,
            body as {
              code?: string;
              errors?: { pointer?: string }[];
            },
          ),
        ),
    });
    return { data, headers };
  }

  async listMembers(
    organizationId: string,
    cursor?: string,
    limit = 100,
    signal?: AbortSignal,
  ): Promise<CoreOrganizationMemberList> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    const { data } = await this.request<CoreOrganizationMemberList>(
      `/organizations/${organizationId}/members?${params.toString()}`,
      { signal },
    );
    return data;
  }

  async createMember(
    organizationId: string,
    input: CoreCreateOrganizationMember,
    signal?: AbortSignal,
  ): Promise<{ value: CoreOrganizationMember; etag: string }> {
    const { data, headers } = await this.request<CoreOrganizationMember>(
      `/organizations/${organizationId}/members`,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey() },
        body: JSON.stringify(input),
        signal,
      },
    );
    return { value: data, etag: headers.get("ETag") ?? data.etag };
  }

  async updateMember(
    organizationId: string,
    userId: string,
    input: CoreUpdateOrganizationMember,
    etag: string,
    signal?: AbortSignal,
  ): Promise<{ value: CoreOrganizationMember; etag: string }> {
    const { data, headers } = await this.request<CoreOrganizationMember>(
      `/organizations/${organizationId}/members/${userId}`,
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
        signal,
      },
    );
    return { value: data, etag: headers.get("ETag") ?? data.etag };
  }

  async resetPassword(
    organizationId: string,
    userId: string,
    password?: string,
    signal?: AbortSignal,
  ): Promise<{ temporaryPassword?: string; mustChangePassword: boolean }> {
    const { data } = await this.request<{
      temporaryPassword?: string;
      mustChangePassword: boolean;
    }>(`/organizations/${organizationId}/members/${userId}/password-reset`, {
      method: "POST",
      body: JSON.stringify(password ? { password } : {}),
      signal,
    });
    return data;
  }

  async removeMember(
    organizationId: string,
    userId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request<void>(
      `/organizations/${organizationId}/members/${userId}`,
      { method: "DELETE", signal },
    );
  }
}

function idempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return randomId();
  }
  return `org-member-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
