import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import { requestJson } from "./http.ts";

export type CoreIdentityProvider =
  components["schemas"]["OrganizationIdentityProvider"];
export type CoreIdentityProviderWrite =
  components["schemas"]["IdentityProviderWrite"];
export type CoreIdentityAccount =
  components["schemas"]["IdentityProviderAccount"];

export interface IdentityAccountPage {
  items: CoreIdentityAccount[];
  nextCursor: string | null;
}

/**
 * P7-T003: one Organization OIDC identity provider plus explicit account
 * bindings. The client secret is write-only: reads expose only
 * `hasClientSecret`, never the stored value. Login itself is a browser
 * redirect outside the admin app; this service only administers configuration.
 */
export interface IdentityService {
  readonly demo: boolean;
  /** Browser entry point; `returnTo` must be one of the saved whitelist entries. */
  authorizeUrl(organizationId: string, returnTo: string): string;
  logout(signal?: AbortSignal): Promise<void>;
  getProvider(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreIdentityProvider> | null>;
  saveProvider(
    organizationId: string,
    input: CoreIdentityProviderWrite,
    etag: string | null,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreIdentityProvider>>;
  deleteProvider(
    organizationId: string,
    etag: string,
    signal?: AbortSignal,
  ): Promise<void>;
  listAccounts(
    organizationId: string,
    options?: { cursor?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<IdentityAccountPage>;
  bindAccount(
    organizationId: string,
    userId: string,
    subject: string,
    signal?: AbortSignal,
  ): Promise<CoreIdentityAccount>;
  unbindAccount(
    organizationId: string,
    userId: string,
    signal?: AbortSignal,
  ): Promise<void>;
}

export interface IdentityServiceError extends Error {
  status?: number;
  code?: string;
  url?: string;
}

const PROBLEM_MESSAGES: Record<string, string> = {
  IDENTITY_PROVIDER_EXISTS:
    "该组织已经配置了身份提供方（409）；请刷新后编辑既有配置。",
  IDENTITY_PROVIDER_HAS_ACCOUNTS:
    "仍有账号绑定到该身份提供方（409）；请先解绑全部账号再删除。",
  IDENTITY_PROVIDER_DISABLED: "身份提供方已停用（409）；请先启用再发起登录。",
  SUBJECT_ALREADY_LINKED:
    "该 OIDC subject 已绑定到其他账号（409），不能重复绑定。",
  ACCOUNT_NOT_LINKED:
    "当前登录的 OIDC 账号尚未绑定到组织成员（403）；请先由管理员完成绑定。",
  ORGANIZATION_ACCESS_DENIED:
    "该账号不属于当前组织（403）；登录不会创建成员身份，也不会授予任何 Project。",
  OIDC_TOKEN_INVALID:
    "ID Token 校验失败（403）：iss/aud/exp/nonce 或签名不匹配。",
  REDIRECT_URI_NOT_ALLOWED:
    "返回地址不在显式白名单内（400）；开放重定向已被拒绝。",
  OIDC_STATE_INVALID:
    "登录 state 无效、已过期或已使用（400）；请从组织登录入口重新发起。",
  RESOURCE_CONFLICT: "配置已被并发修改（412）；请重新加载后再提交。",
  PRECONDITION_REQUIRED:
    "缺少 If-Match / If-None-Match 前置条件（428），无法安全提交。",
  FORBIDDEN: "需要该组织的管理员权限（403）。",
  NOT_FOUND: "资源不存在或不可见（同形 404）。",
  VALIDATION_FAILED:
    "输入校验失败（422）：issuer、client ID、回调地址或返回地址不合法。",
};

export function identityHttpError(
  status: number,
  body: unknown,
  url: string,
): IdentityServiceError {
  const problem = (body ?? {}) as { code?: string };
  const message =
    (problem.code && PROBLEM_MESSAGES[problem.code]) ||
    (status === 401
      ? "登录已失效，请重新登录。"
      : `请求失败（HTTP ${status}）。`);
  const err = new Error(message) as IdentityServiceError;
  err.status = status;
  err.code = problem.code;
  err.url = url;
  return err;
}

export class HttpIdentityService implements IdentityService {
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
      errorFactory: identityHttpError,
    });
    return { data, headers };
  }

  authorizeUrl(organizationId: string, returnTo: string): string {
    return `${this.baseUrl}/auth/oidc/${organizationId}/authorize?returnTo=${encodeURIComponent(returnTo)}`;
  }

  async logout(signal?: AbortSignal): Promise<void> {
    await this.request<void>("/auth/logout", { method: "POST", signal });
  }

  async getProvider(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreIdentityProvider> | null> {
    try {
      const { data, headers } = await this.request<CoreIdentityProvider>(
        `/organizations/${organizationId}/identity-provider`,
        { signal },
      );
      return { value: data, etag: headers.get("ETag") ?? "" };
    } catch (err) {
      if ((err as IdentityServiceError).status === 404) return null;
      throw err;
    }
  }

  async saveProvider(
    organizationId: string,
    input: CoreIdentityProviderWrite,
    etag: string | null,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreIdentityProvider>> {
    const { data, headers } = await this.request<CoreIdentityProvider>(
      `/organizations/${organizationId}/identity-provider`,
      {
        method: "PUT",
        headers: etag ? { "If-Match": etag } : { "If-None-Match": "*" },
        body: JSON.stringify(input),
        signal,
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async deleteProvider(
    organizationId: string,
    etag: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request<void>(
      `/organizations/${organizationId}/identity-provider`,
      { method: "DELETE", headers: { "If-Match": etag }, signal },
    );
  }

  async listAccounts(
    organizationId: string,
    options: { cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<IdentityAccountPage> {
    const query = new URLSearchParams({ limit: String(options.limit ?? 100) });
    if (options.cursor) query.set("cursor", options.cursor);
    const { data } = await this.request<{
      items: CoreIdentityAccount[];
      nextCursor: string | null;
    }>(
      `/organizations/${organizationId}/identity-provider/accounts?${query.toString()}`,
      { signal },
    );
    return { items: data.items, nextCursor: data.nextCursor };
  }

  async bindAccount(
    organizationId: string,
    userId: string,
    subject: string,
    signal?: AbortSignal,
  ): Promise<CoreIdentityAccount> {
    const { data } = await this.request<CoreIdentityAccount>(
      `/organizations/${organizationId}/identity-provider/accounts/${userId}`,
      {
        method: "PUT",
        body: JSON.stringify({ subject }),
        signal,
      },
    );
    return data;
  }

  async unbindAccount(
    organizationId: string,
    userId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request<void>(
      `/organizations/${organizationId}/identity-provider/accounts/${userId}`,
      { method: "DELETE", signal },
    );
  }
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type { FixtureIdentityService } from "../fixtures/services/identityServiceFixture.ts";
