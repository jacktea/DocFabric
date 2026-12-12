import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import { requestJson } from "./http.ts";
import { permissionHttpError } from "./permissionService.ts";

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

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureOrganizationMemberService,
  FixtureOrganizationMemberOptions,
} from "../fixtures/services/organizationMemberServiceFixture.ts";
