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

// --------------------------------------------------------------------------
// Offline fixture implementation (?demo=fixture)
// --------------------------------------------------------------------------

export const FIXTURE_IDENTITY_ORGANIZATION = "org-1";

const FIXTURE_MEMBERS: Record<string, string> = {
  "user-admin": "李文华",
  "user-editor-1": "王敏",
  "user-reviewer": "陈静",
  "user-viewer": "赵晓",
};

interface FixtureIdentityState {
  provider: CoreIdentityProvider;
  etag: string;
  subject: string;
  accounts: CoreIdentityAccount[];
}

export class FixtureIdentityService implements IdentityService {
  readonly demo = true;
  private state: FixtureIdentityState | null = null;
  private counter = 0;

  constructor() {
    this.state = {
      provider: {
        organizationId: FIXTURE_IDENTITY_ORGANIZATION,
        issuer: "https://idp.example.com",
        clientId: "docfabric-admin",
        hasClientSecret: true,
        callbackUrl: "https://docs.example.com/auth/oidc/callback",
        allowedReturnUrls: [
          "https://docs.example.com/admin",
          "https://docs.example.com/teams",
        ],
        enabled: true,
      },
      etag: '"identity-idp-0"',
      subject: "00u-fixture-admin",
      accounts: [
        {
          userId: "user-admin",
          displayName: FIXTURE_MEMBERS["user-admin"],
          subject: "00u-fixture-admin",
          linkedAt: "2026-11-01T09:00:00Z",
        },
      ],
    };
  }

  private nextEtag(): string {
    return `"identity-idp-${this.counter++}"`;
  }

  authorizeUrl(organizationId: string, returnTo: string): string {
    return `/api/v1/auth/oidc/${organizationId}/authorize?returnTo=${encodeURIComponent(returnTo)}`;
  }

  async logout(_signal?: AbortSignal): Promise<void> {
    // The fixture has no real browser session; logout is a no-op.
  }

  async getProvider(
    organizationId: string,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreIdentityProvider> | null> {
    if (
      !this.state ||
      this.state.provider.organizationId !== organizationId ||
      organizationId !== FIXTURE_IDENTITY_ORGANIZATION
    )
      return null;
    return {
      value: structuredClone(this.state.provider),
      etag: this.state.etag,
    };
  }

  async saveProvider(
    organizationId: string,
    input: CoreIdentityProviderWrite,
    etag: string | null,
    _signal?: AbortSignal,
  ): Promise<Tagged<CoreIdentityProvider>> {
    if (organizationId !== FIXTURE_IDENTITY_ORGANIZATION)
      throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
    if (!input.issuer.startsWith("https://"))
      throw identityHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");
    if (input.allowedReturnUrls.some((url) => !url.startsWith("https://")))
      throw identityHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");

    if (!this.state) {
      if (etag !== null)
        throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
      this.state = {
        provider: {
          organizationId,
          issuer: input.issuer,
          clientId: input.clientId,
          hasClientSecret: Boolean(input.clientSecret?.trim()),
          callbackUrl: input.callbackUrl,
          allowedReturnUrls: [...input.allowedReturnUrls],
          enabled: input.enabled,
        },
        etag: this.nextEtag(),
        subject: "",
        accounts: [],
      };
      return {
        value: structuredClone(this.state.provider),
        etag: this.state.etag,
      };
    }
    if (etag === null)
      throw identityHttpError(
        409,
        { code: "IDENTITY_PROVIDER_EXISTS" },
        "fixture",
      );
    if (etag !== this.state.etag)
      throw identityHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
    this.state.provider = {
      ...this.state.provider,
      issuer: input.issuer,
      clientId: input.clientId,
      callbackUrl: input.callbackUrl,
      allowedReturnUrls: [...input.allowedReturnUrls],
      enabled: input.enabled,
      hasClientSecret:
        this.state.provider.hasClientSecret ||
        Boolean(input.clientSecret?.trim()),
    };
    this.state.etag = this.nextEtag();
    return {
      value: structuredClone(this.state.provider),
      etag: this.state.etag,
    };
  }

  async deleteProvider(
    organizationId: string,
    etag: string,
    _signal?: AbortSignal,
  ): Promise<void> {
    if (!this.state || this.state.provider.organizationId !== organizationId)
      throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
    if (etag !== this.state.etag)
      throw identityHttpError(412, { code: "RESOURCE_CONFLICT" }, "fixture");
    if (this.state.accounts.length > 0)
      throw identityHttpError(
        409,
        { code: "IDENTITY_PROVIDER_HAS_ACCOUNTS" },
        "fixture",
      );
    this.state = null;
  }

  async listAccounts(
    organizationId: string,
    _options: { cursor?: string; limit?: number } = {},
    _signal?: AbortSignal,
  ): Promise<IdentityAccountPage> {
    if (!this.state || this.state.provider.organizationId !== organizationId)
      return { items: [], nextCursor: null };
    return {
      items: structuredClone(
        [...this.state.accounts].sort((a, b) =>
          a.userId.localeCompare(b.userId),
        ),
      ),
      nextCursor: null,
    };
  }

  async bindAccount(
    organizationId: string,
    userId: string,
    subject: string,
    _signal?: AbortSignal,
  ): Promise<CoreIdentityAccount> {
    if (!this.state || this.state.provider.organizationId !== organizationId)
      throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
    const trimmed = subject.trim();
    if (!userId.trim() || !trimmed)
      throw identityHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");
    const displayName = FIXTURE_MEMBERS[userId];
    if (!displayName)
      throw identityHttpError(422, { code: "VALIDATION_FAILED" }, "fixture");
    if (
      this.state.accounts.some(
        (account) => account.subject === trimmed && account.userId !== userId,
      )
    )
      throw identityHttpError(
        409,
        { code: "SUBJECT_ALREADY_LINKED" },
        "fixture",
      );
    const account: CoreIdentityAccount = {
      userId,
      displayName,
      subject: trimmed,
      linkedAt: new Date().toISOString(),
    };
    this.state.accounts = [
      ...this.state.accounts.filter((entry) => entry.userId !== userId),
      account,
    ];
    return structuredClone(account);
  }

  async unbindAccount(
    organizationId: string,
    userId: string,
    _signal?: AbortSignal,
  ): Promise<void> {
    if (!this.state || this.state.provider.organizationId !== organizationId)
      throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
    if (!this.state.accounts.some((account) => account.userId === userId))
      throw identityHttpError(404, { code: "NOT_FOUND" }, "fixture");
    this.state.accounts = this.state.accounts.filter(
      (account) => account.userId !== userId,
    );
  }
}
