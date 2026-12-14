import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import type {
  ApiDefinitionContract,
  ApiTryItRequest,
  ApiTryItResult,
} from "./apiContractTypes.ts";
import { requestJson } from "./http.ts";

/**
 * P6-T003: API Definition 管理、概览、修订与设置/导入的服务层。
 * 契约面为 P6-T001/P6-T002 已交付的 8 个 API Definition 操作。
 * Definition 是 Project 级 identity：不归 Space、无 owner/team、无编校状态；
 * 导入只追加不可变 Revision，不发布、不构建、不改变当前激活 Publication。
 */
export type CoreApiDefinition = components["schemas"]["ApiDefinition"];
export type CoreApiDefinitionRevision =
  components["schemas"]["ApiDefinitionRevision"];
export type CoreApiDefinitionRevisionSummary =
  components["schemas"]["ApiDefinitionRevisionSummary"];
export type CoreApiDefinitionImportPreflight =
  components["schemas"]["ApiDefinitionImportPreflight"];
export type CoreApiDefinitionImportComparison =
  components["schemas"]["ApiDefinitionImportComparison"];
export type CoreApiDefinitionValidation =
  components["schemas"]["ApiDefinitionValidation"];
export type CoreApiDefinitionValidationDiagnostic =
  components["schemas"]["ApiDefinitionValidationDiagnostic"];
export type CoreCreateApiDefinition =
  components["schemas"]["CreateApiDefinition"];
export type CoreUpdateApiDefinition =
  components["schemas"]["UpdateApiDefinition"];

export type ApiDefinitionValidationState = CoreApiDefinitionValidation["state"];

export interface ApiDefinitionListOptions {
  cursor?: string;
  limit?: number;
  lifecycle?: "active" | "archived" | "all";
}

export interface ApiDefinitionService {
  readonly demo: boolean;
  listApiDefinitions(
    projectId: string,
    options?: ApiDefinitionListOptions,
    signal?: AbortSignal,
  ): Promise<{ items: CoreApiDefinition[]; nextCursor: string | null }>;
  getApiDefinition(
    apiDefinitionId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreApiDefinition>>;
  createApiDefinition(
    projectId: string,
    input: CoreCreateApiDefinition,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreApiDefinition>>;
  updateApiDefinition(
    apiDefinitionId: string,
    input: CoreUpdateApiDefinition,
    etag: string,
  ): Promise<Tagged<CoreApiDefinition>>;
  archiveApiDefinition(
    apiDefinitionId: string,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreApiDefinition>>;
  deleteApiDefinition(
    apiDefinitionId: string,
    options?: { etag?: string; force?: boolean },
  ): Promise<void>;
  listApiDefinitionRevisions(
    apiDefinitionId: string,
    options?: { limit?: number; cursor?: string },
    signal?: AbortSignal,
  ): Promise<{
    items: CoreApiDefinitionRevisionSummary[];
    nextCursor: string | null;
  }>;
  getApiDefinitionRevision(
    apiDefinitionId: string,
    revision: number,
    signal?: AbortSignal,
  ): Promise<CoreApiDefinitionRevision>;
  getApiDefinitionContract(
    apiDefinitionId: string,
    revision: number,
    signal?: AbortSignal,
  ): Promise<ApiDefinitionContract>;
  executeApiDefinitionTryIt(
    apiDefinitionId: string,
    revision: number,
    input: ApiTryItRequest,
    signal?: AbortSignal,
  ): Promise<ApiTryItResult>;
  preflightApiDefinitionRevision(
    apiDefinitionId: string,
    document: string,
  ): Promise<CoreApiDefinitionImportPreflight>;
  importApiDefinitionRevision(
    apiDefinitionId: string,
    document: string,
    idempotencyKey?: string,
  ): Promise<CoreApiDefinitionRevision>;
}

export function apiDefinitionIdempotencyKey(prefix: string): string {
  return `${prefix}-${randomId().replace(/-/g, "").slice(0, 24)}`;
}

interface ApiDefinitionProblemBody {
  code?: string;
  title?: string;
  detail?: string;
  bindings?: components["schemas"]["SiteDeletionBinding"][];
  canForceUnbindSites?: boolean;
  validation?: CoreApiDefinitionValidation;
  errors?: { pointer?: string; code?: string }[];
}

export interface ApiDefinitionError extends Error {
  status?: number;
  code?: string;
  bindings?: components["schemas"]["SiteDeletionBinding"][];
  canForceUnbindSites?: boolean;
  body?: unknown;
  url?: string;
}

/** 422 阻塞导入保留完整 validation 诊断，供界面展示真实行列。 */
export function apiDefinitionBlockedValidation(
  err: unknown,
): CoreApiDefinitionValidation | null {
  const body = (err as { body?: ApiDefinitionProblemBody } | null)?.body;
  return body?.validation ?? null;
}

export function apiDefinitionHttpError(
  status: number,
  body: unknown,
  url: string,
): ApiDefinitionError {
  const problem = (body ?? {}) as ApiDefinitionProblemBody;
  let message: string;
  switch (problem.code) {
    case "API_DEFINITION_IMPORT_BLOCKED": {
      const dialogue = problem.validation;
      const count = dialogue ? dialogue.errorCount + dialogue.warningCount : 0;
      message = `导入被阻塞（422）：预解析发现 ${count} 条问题，未写入任何修订。`;
      break;
    }
    case "API_DEFINITION_SLUG_EXISTS":
      message = "内部标识已在该项目内使用（409），请更换 slug。";
      break;
    case "API_DEFINITION_HAS_REVISIONS":
      message =
        "该定义已有修订（或已被站点 Publication 固定），不可物理删除（409）；请改用归档。";
      break;
    case "NODE_IN_USE": {
      const count = new Set((problem.bindings ?? []).map((b) => b.siteId)).size;
      message =
        count > 0
          ? `该 API 定义正被 ${count} 个活跃站点作为来源引用（409），需先解除绑定或勾选强制解绑。`
          : "该 API 定义正被活跃站点作为来源引用（409），默认禁止删除。";
      break;
    }
    case "ALREADY_IN_TRASH":
      message = "该 API 定义已在回收站中（409）。";
      break;
    case "NOT_IN_TRASH":
      message = "该 API 定义不在回收站中（409）。";
      break;
    case "ARCHIVED":
      message = "目标已归档冻结：归档的 Definition 或项目拒绝写入。";
      break;
    case "RESOURCE_CONFLICT":
      message = "Definition 已被并发修改（ETag 不一致，412），请重新加载。";
      break;
    case "PRECONDITION_REQUIRED":
      message = "缺少 If-Match 前置条件（428），无法安全提交。";
      break;
    case "IDEMPOTENCY_KEY_REUSED":
      message = "幂等键已被其他请求占用（409），请重试。";
      break;
    case "VALIDATION_FAILED":
      message = "输入校验失败（422）：请检查名称、slug 或描述。";
      break;
    case "FORBIDDEN":
      message = "服务器拒绝：当前身份不具备该 API Definition 操作权限（403）。";
      break;
    case "NOT_FOUND":
      message = "API Definition 不存在或不可见（同形 404）。";
      break;
    default:
      if (status === 400) message = "请求格式不正确（400）。";
      else if (status === 401) message = "登录已失效，请重新登录。";
      else if (status === 403) message = "当前账号无访问权限（403）。";
      else if (status === 404)
        message = "API Definition 不存在或不可见（404）。";
      else if (status === 409)
        message = "状态拒绝该操作（409），请核对后重试。";
      else if (status === 412)
        message = "并发前置条件失败（412），请重新加载。";
      else if (status === 422)
        message = "输入校验失败（422），请检查内容后重试。";
      else message = `请求失败（HTTP ${status}）。`;
  }
  const err = new Error(message) as ApiDefinitionError;
  err.status = status;
  err.code = problem.code;
  if (Array.isArray(problem.bindings)) err.bindings = problem.bindings;
  if (typeof problem.canForceUnbindSites === "boolean")
    err.canForceUnbindSites = problem.canForceUnbindSites;
  err.body = body;
  err.url = url;
  return err;
}

// --------------------------------------------------------------------------
// HTTP Core API client
// --------------------------------------------------------------------------

export class HttpApiDefinitionService implements ApiDefinitionService {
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
      errorFactory: apiDefinitionHttpError,
    });
    return { data, headers };
  }

  async listApiDefinitions(
    projectId: string,
    options: ApiDefinitionListOptions = {},
    signal?: AbortSignal,
  ): Promise<{ items: CoreApiDefinition[]; nextCursor: string | null }> {
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    if (options.lifecycle) query.set("lifecycle", options.lifecycle);
    const qs = query.toString() ? `?${query.toString()}` : "";
    const { data } = await this.request<{
      items: CoreApiDefinition[];
      nextCursor: string | null;
    }>(`/projects/${projectId}/api-definitions${qs}`, { signal });
    return { items: data.items, nextCursor: data.nextCursor };
  }

  async getApiDefinition(
    apiDefinitionId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreApiDefinition>> {
    const { data, headers } = await this.request<CoreApiDefinition>(
      `/api-definitions/${apiDefinitionId}`,
      { signal },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async createApiDefinition(
    projectId: string,
    input: CoreCreateApiDefinition,
    key?: string,
  ): Promise<Tagged<CoreApiDefinition>> {
    const { data, headers } = await this.request<CoreApiDefinition>(
      `/projects/${projectId}/api-definitions`,
      {
        method: "POST",
        headers: {
          "Idempotency-Key": key ?? apiDefinitionIdempotencyKey("apidefcreate"),
        },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async updateApiDefinition(
    apiDefinitionId: string,
    input: CoreUpdateApiDefinition,
    etag: string,
  ): Promise<Tagged<CoreApiDefinition>> {
    const { data, headers } = await this.request<CoreApiDefinition>(
      `/api-definitions/${apiDefinitionId}`,
      {
        method: "PATCH",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async archiveApiDefinition(
    apiDefinitionId: string,
    key?: string,
  ): Promise<Tagged<CoreApiDefinition>> {
    const { data, headers } = await this.request<CoreApiDefinition>(
      `/api-definitions/${apiDefinitionId}/archive`,
      {
        method: "POST",
        headers: {
          "Idempotency-Key":
            key ?? apiDefinitionIdempotencyKey("apidefarchive"),
        },
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async deleteApiDefinition(
    apiDefinitionId: string,
    options?: { etag?: string; force?: boolean },
  ): Promise<void> {
    const etag =
      options?.etag ?? (await this.getApiDefinition(apiDefinitionId)).etag;
    await this.request<components["schemas"]["DeleteApiDefinitionResult"]>(
      `/api-definitions/${apiDefinitionId}`,
      {
        method: "DELETE",
        headers: { "If-Match": etag },
        body: JSON.stringify({ force: Boolean(options?.force) }),
      },
    );
  }

  async listApiDefinitionRevisions(
    apiDefinitionId: string,
    options: { limit?: number; cursor?: string } = {},
    signal?: AbortSignal,
  ): Promise<{
    items: CoreApiDefinitionRevisionSummary[];
    nextCursor: string | null;
  }> {
    const query = new URLSearchParams();
    query.set("limit", String(options.limit ?? 100));
    if (options.cursor) query.set("cursor", options.cursor);
    const { data } = await this.request<{
      items: CoreApiDefinitionRevisionSummary[];
      nextCursor: string | null;
    }>(`/api-definitions/${apiDefinitionId}/revisions?${query.toString()}`, {
      signal,
    });
    return { items: data.items, nextCursor: data.nextCursor };
  }

  async getApiDefinitionRevision(
    apiDefinitionId: string,
    revision: number,
    signal?: AbortSignal,
  ): Promise<CoreApiDefinitionRevision> {
    const { data } = await this.request<CoreApiDefinitionRevision>(
      `/api-definitions/${apiDefinitionId}/revisions/${revision}`,
      { signal },
    );
    return data;
  }

  async getApiDefinitionContract(
    apiDefinitionId: string,
    revision: number,
    signal?: AbortSignal,
  ): Promise<ApiDefinitionContract> {
    const { data } = await this.request<ApiDefinitionContract>(
      `/api-definitions/${apiDefinitionId}/revisions/${revision}/contract`,
      { signal },
    );
    return data;
  }

  async executeApiDefinitionTryIt(
    apiDefinitionId: string,
    revision: number,
    input: ApiTryItRequest,
    signal?: AbortSignal,
  ): Promise<ApiTryItResult> {
    const { data } = await this.request<ApiTryItResult>(
      `/api-definitions/${apiDefinitionId}/revisions/${revision}/try-it`,
      {
        method: "POST",
        body: JSON.stringify(input),
        signal,
      },
    );
    return data;
  }

  async preflightApiDefinitionRevision(
    apiDefinitionId: string,
    document: string,
  ): Promise<CoreApiDefinitionImportPreflight> {
    const { data } = await this.request<CoreApiDefinitionImportPreflight>(
      `/api-definitions/${apiDefinitionId}/revisions/preflight`,
      { method: "POST", body: JSON.stringify({ document }) },
    );
    return data;
  }

  async importApiDefinitionRevision(
    apiDefinitionId: string,
    document: string,
    key?: string,
  ): Promise<CoreApiDefinitionRevision> {
    const { data } = await this.request<CoreApiDefinitionRevision>(
      `/api-definitions/${apiDefinitionId}/revisions`,
      {
        method: "POST",
        headers: {
          "Idempotency-Key": key ?? apiDefinitionIdempotencyKey("apidefimport"),
        },
        body: JSON.stringify({ document }),
      },
    );
    return data;
  }
}

export function validation(
  state: ApiDefinitionValidationState,
  diagnostics: CoreApiDefinitionValidationDiagnostic[],
): CoreApiDefinitionValidation {
  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.filter(
    (d) => d.severity === "warning",
  ).length;
  const suggestionCount = diagnostics.filter(
    (d) => d.severity === "suggestion",
  ).length;
  return { state, errorCount, warningCount, suggestionCount, diagnostics };
}

export const FIXTURE_IMPORT_SAMPLES = [
  {
    key: "valid",
    label: "有效示例",
    document: `openapi: 3.1.0
info:
  title: Fixture Demo API
  version: 3.3.0
servers:
  - url: https://example.com
paths:
  /pets:
    get:
      operationId: listPets
      responses:
        "200":
          description: OK
tags:
  - name: pets
components:
  schemas:
    Pet:
      type: object
`,
  },
  {
    key: "warning",
    label: "告警示例",
    document: `openapi: 3.0.3
info:
  title: Fixture Demo API
  version: 3.3.1
paths:
  /pets:
    get:
      responses:
        "200":
          description: OK
tags:
  - name: pets
`,
  },
  {
    key: "blocked",
    label: "阻塞示例",
    document: `swagger: "2.0"
info:
  title: Fixture Legacy API
  version: 1.0.0
paths: {}
`,
  },
] as const;

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureApiDefinitionService,
  CoreApiDefinitionStats,
  FixtureApiDefinitionRole,
  CoreApiDefinitionLatestRevision,
  FixtureApiDefinitionOptions,
  FixtureApiDefinitionScenario,
} from "../fixtures/services/apiDefinitionServiceFixture.ts";
