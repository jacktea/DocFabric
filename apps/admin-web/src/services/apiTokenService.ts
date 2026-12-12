import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import { DEFAULT_API_BASE_URL, requestJson } from "./http.ts";

export type ApiTokenAccessScope = components["schemas"]["ApiTokenAccessScope"];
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
    signal?: AbortSignal,
  ): Promise<OrganizationApiTokenList>;
  create(
    organizationId: string,
    input: CreateOrganizationApiToken,
    signal?: AbortSignal,
  ): Promise<OrganizationApiTokenSecret>;
  revoke(
    organizationId: string,
    tokenId: string,
    signal?: AbortSignal,
  ): Promise<void>;
}

const API_TOKEN_MESSAGES: Record<string, string> = {
  FORBIDDEN: "只有组织管理员可以管理 API 令牌（403）。",
  UNAUTHENTICATED: "登录已失效，请重新登录（401）。",
  NOT_FOUND: "令牌或组织不可见（404）。",
  OWNER_NOT_MEMBER: "令牌所有者不是当前组织成员（409）。",
  VALIDATION_FAILED: "令牌名称、成员、权限范围或有效期不合法（422）。",
};

function apiTokenHttpError(
  status: number,
  body: unknown,
  url: string,
): Error & { status?: number; code?: string } {
  const problem = (body ?? {}) as { code?: string };
  const error = new Error(
    (problem.code && API_TOKEN_MESSAGES[problem.code]) ??
      `请求失败（HTTP ${status}）。`,
  ) as Error & { status?: number; code?: string; url?: string };
  error.status = status;
  error.code = problem.code;
  error.url = url;
  return error;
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
    const { data, headers } = await requestJson<T>(`${this.baseUrl}${path}`, {
      method: init.method,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
      body: init.body as BodyInit | null | undefined,
      signal: init.signal ?? undefined,
      errorFactory: apiTokenHttpError,
    });
    return { data, headers };
  }

  async list(
    organizationId: string,
    cursor?: string,
    limit = 100,
    signal?: AbortSignal,
  ): Promise<OrganizationApiTokenList> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    const { data } = await this.request<OrganizationApiTokenList>(
      `/organizations/${organizationId}/api-tokens?${params.toString()}`,
      { signal },
    );
    return data;
  }

  async create(
    organizationId: string,
    input: CreateOrganizationApiToken,
    signal?: AbortSignal,
  ): Promise<OrganizationApiTokenSecret> {
    const { data } = await this.request<OrganizationApiTokenSecret>(
      `/organizations/${organizationId}/api-tokens`,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey() },
        body: JSON.stringify(input),
        signal,
      },
    );
    return data;
  }

  async revoke(
    organizationId: string,
    tokenId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request<void>(
      `/organizations/${organizationId}/api-tokens/${tokenId}`,
      { method: "DELETE", signal },
    );
  }
}

export class FixtureApiTokenService implements ApiTokenService {
  readonly demo = true;
  private tokens: OrganizationApiToken[] = [];

  async list(
    _organizationId: string,
    _cursor?: string,
    _limit = 100,
    _signal?: AbortSignal,
  ): Promise<OrganizationApiTokenList> {
    return {
      items: this.tokens.map((token) => ({ ...token })),
      nextCursor: null,
    };
  }

  async create(
    organizationId: string,
    input: CreateOrganizationApiToken,
    _signal?: AbortSignal,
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

  async revoke(
    _organizationId: string,
    tokenId: string,
    _signal?: AbortSignal,
  ): Promise<void> {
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

/**
 * Resolves the admin-side stateless MCP endpoint (`<origin>/mcp/v1`) from an
 * explicit origin or the browser's current origin.
 */
export function resolveAdminMcpEndpoint(origin?: string): string {
  const explicit = origin?.trim().replace(/\/+$/, "");
  if (explicit) return `${explicit}/mcp/v1`;
  if (
    typeof window !== "undefined" &&
    window.location?.origin &&
    window.location.origin !== "null"
  ) {
    return `${window.location.origin.replace(/\/+$/, "")}/mcp/v1`;
  }
  return "<origin>/mcp/v1";
}

/**
 * Builds standard `mcpServers` JSON config for the admin-side `/mcp/v1` endpoint.
 * Always emits a `<YOUR_API_TOKEN>` placeholder and never embeds any raw secret.
 */
export function buildAdminMcpClientConfigJson(endpointUrl: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        "docfabric-admin": {
          url: endpointUrl,
          headers: {
            Authorization: "Bearer <YOUR_API_TOKEN>",
          },
        },
      },
    },
    null,
    2,
  );
}
