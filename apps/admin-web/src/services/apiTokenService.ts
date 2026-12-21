import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import { DEFAULT_API_BASE_URL, requestJson } from "./http.ts";
import {
  buildMcpServerEntry,
  formatMcpServersJson,
  type McpClientTransport,
} from "./mcpClientConfig.ts";

export type ApiTokenAccessScope = components["schemas"]["ApiTokenAccessScope"];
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
  purge(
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
  API_TOKEN_NOT_REVOKED: "只有已撤销的令牌记录可以删除（409）。",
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

  async purge(
    organizationId: string,
    tokenId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request<void>(
      `/organizations/${organizationId}/api-tokens/${tokenId}/purge`,
      { method: "DELETE", signal },
    );
  }
}

function idempotencyKey(): string {
  return randomId();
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
 * Builds standard `mcpServers` JSON config for the admin-side `/mcp/v1`
 * endpoint: a direct HTTP connection (default) or the local `docfabric mcp`
 * stdio bridge to the same endpoint. Always emits a `<YOUR_API_TOKEN>`
 * placeholder and never embeds any raw secret.
 */
export function buildAdminMcpClientConfigJson(
  endpointUrl: string,
  transport: McpClientTransport = "http",
): string {
  return formatMcpServersJson(
    "docfabric-admin",
    buildMcpServerEntry(endpointUrl, transport, true),
  );
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureApiTokenService,
  OrganizationApiToken,
} from "../fixtures/services/apiTokenServiceFixture.ts";
