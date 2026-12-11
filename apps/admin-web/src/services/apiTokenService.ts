import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

export type OrganizationApiToken =
  components["schemas"]["OrganizationApiToken"];
export type OrganizationApiTokenList =
  components["schemas"]["OrganizationApiTokenList"];
export type CreateOrganizationApiToken =
  components["schemas"]["CreateOrganizationApiToken"];
export type OrganizationApiTokenSecret =
  components["schemas"]["OrganizationApiTokenSecret"];

export interface ApiTokenService {
  readonly demo: boolean;
  list(
    organizationId: string,
    cursor?: string,
    limit?: number,
  ): Promise<OrganizationApiTokenList>;
  create(
    organizationId: string,
    input: CreateOrganizationApiToken,
  ): Promise<OrganizationApiTokenSecret>;
  revoke(organizationId: string, tokenId: string): Promise<void>;
}

export class HttpApiTokenService implements ApiTokenService {
  readonly demo = false;
  private baseUrl: string;

  constructor(baseUrl = DEFAULT_API_BASE_URL) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<{ data: T; headers: Headers }> {
    const response = await apiFetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!response.ok) {
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        // status-only
      }
      const problem = (body ?? {}) as { code?: string };
      const messages: Record<string, string> = {
        FORBIDDEN: "只有组织管理员可以管理 API 令牌（403）。",
        UNAUTHENTICATED: "登录已失效，请重新登录（401）。",
        NOT_FOUND: "令牌或组织不可见（404）。",
        OWNER_NOT_MEMBER: "令牌所有者不是当前组织成员（409）。",
        VALIDATION_FAILED: "令牌名称、成员或有效期不合法（422）。",
      };
      const error = new Error(
        (problem.code && messages[problem.code]) ??
          `请求失败（HTTP ${response.status}）。`,
      ) as Error & { status?: number; code?: string };
      error.status = response.status;
      error.code = problem.code;
      throw error;
    }
    const data =
      response.status === 204
        ? (undefined as T)
        : ((await response.json()) as T);
    return { data, headers: response.headers };
  }

  async list(
    organizationId: string,
    cursor?: string,
    limit = 50,
  ): Promise<OrganizationApiTokenList> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    const { data } = await this.request<OrganizationApiTokenList>(
      `/organizations/${organizationId}/api-tokens?${params.toString()}`,
    );
    return data;
  }

  async create(
    organizationId: string,
    input: CreateOrganizationApiToken,
  ): Promise<OrganizationApiTokenSecret> {
    const { data } = await this.request<OrganizationApiTokenSecret>(
      `/organizations/${organizationId}/api-tokens`,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey() },
        body: JSON.stringify(input),
      },
    );
    return data;
  }

  async revoke(organizationId: string, tokenId: string): Promise<void> {
    await this.request<void>(
      `/organizations/${organizationId}/api-tokens/${tokenId}`,
      { method: "DELETE" },
    );
  }
}

export class FixtureApiTokenService implements ApiTokenService {
  readonly demo = true;
  private tokens: OrganizationApiToken[] = [];

  async list(
    _organizationId: string,
    _cursor?: string,
    _limit = 50,
  ): Promise<OrganizationApiTokenList> {
    return {
      items: this.tokens.map((token) => ({ ...token })),
      nextCursor: null,
    };
  }

  async create(
    organizationId: string,
    input: CreateOrganizationApiToken,
  ): Promise<OrganizationApiTokenSecret> {
    const tokenId = `tok-${Date.now()}`;
    const now = new Date();
    const apiToken: OrganizationApiToken = {
      tokenId,
      organizationId,
      userId: input.userId,
      userDisplayName: input.userId,
      name: input.name,
      prefix: "Fixture12",
      accessScope: input.accessScope ?? "read_write",
      createdAt: now.toISOString(),
      expiresAt: new Date(
        now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000,
      ).toISOString(),
      revokedAt: null,
    };
    this.tokens = [apiToken, ...this.tokens];
    return { token: `fixture-token-${tokenId}`, apiToken };
  }

  async revoke(_organizationId: string, tokenId: string): Promise<void> {
    this.tokens = this.tokens.map((token) =>
      token.tokenId === tokenId
        ? { ...token, revokedAt: new Date().toISOString() }
        : token,
    );
  }
}

function idempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return randomId();
  }
  return `api-token-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
