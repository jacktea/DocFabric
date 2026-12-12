import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import type { ApiDefinitionContract } from "./apiContractTypes.ts";
import { fixtureApiContract } from "./apiContractFixture.ts";
import { requestJson } from "./http.ts";

/**
 * P6-T003: API Definition 管理、概览、修订与设置/导入的服务层。
 * 契约面为 P6-T001/P6-T002 已交付的 8 个 API Definition 操作。
 * Definition 是 Project 级 identity：不归 Space、无 owner/team、无编校状态；
 * 导入只追加不可变 Revision，不发布、不构建、不改变当前激活 Publication。
 */
export type CoreApiDefinition = components["schemas"]["ApiDefinition"];
export type CoreApiDefinitionLatestRevision =
  components["schemas"]["ApiDefinitionLatestRevision"];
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
export type CoreApiDefinitionStats =
  components["schemas"]["ApiDefinitionStats"];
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

// --------------------------------------------------------------------------
// Offline fixture implementation (?demo=fixture)
// --------------------------------------------------------------------------

const FIXTURE_PROJECT_ID = "project-airplm";
const FIXTURE_ORG_ID = "org-1";

function fixtureAuthorization(
  projectId: string,
  role: FixtureApiDefinitionRole = "administrator",
): CoreApiDefinition["authorization"] {
  return {
    principalId: role === "administrator" ? "user-admin" : "user-demo",
    organizationId: FIXTURE_ORG_ID,
    projectId,
    spaceId: null,
    role,
  };
}

function emptyStats(): CoreApiDefinitionStats {
  return { operations: 0, tags: 0, schemas: 0 };
}

function validation(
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

interface FixtureDefinitionEntry {
  definition: CoreApiDefinition;
  etag: string;
  revisions: CoreApiDefinitionRevision[];
}

interface IdempotentImport {
  apiDefinitionId: string;
  revision: number;
  response: CoreApiDefinitionRevision;
}

interface FixtureDocumentAssessment {
  sourceFormat: "yaml" | "json";
  byteSize: number;
  sha256: string;
  apiVersion: string | null;
  openapiVersion: string | null;
  stats: CoreApiDefinitionStats;
  validation: CoreApiDefinitionValidation;
  blocking: number;
  canImport: boolean;
}

function lineOf(document: string, index: number): number {
  return document.slice(0, index).split("\n").length;
}

function columnOf(document: string, index: number): number {
  const lastNewline = document.lastIndexOf("\n", index - 1);
  return index - lastNewline;
}

function scanSchemas(lines: string[]): number {
  let count = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^(\s*)schemas:\s*$/.exec(lines[i]);
    if (!match) continue;
    const baseIndent = match[1].length;
    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j];
      if (!line.trim()) continue;
      const indent = line.length - line.trimStart().length;
      if (indent <= baseIndent) break;
      if (
        indent === baseIndent + 2 &&
        /^[A-Za-z0-9_.-]+:\s*$/.test(line.trim())
      )
        count += 1;
    }
    break;
  }
  return count;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

interface JsonRecord {
  [key: string]: unknown;
}

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

/** JSON branch of the fixture assessment; keeps demo documents self-consistent. */
async function assessFixtureJsonDocument(
  document: string,
): Promise<FixtureDocumentAssessment> {
  let parsed: JsonRecord | null = null;
  let parseError: unknown = null;
  try {
    parsed = asRecord(JSON.parse(document));
  } catch (err) {
    parseError = err;
  }
  if (!parsed) {
    const message =
      (parseError as Error | null)?.message ?? "JSON 文档无法解析。";
    const position = Number(/position (\d+)/.exec(message)?.[1] ?? 0);
    const diagnostics: CoreApiDefinitionValidationDiagnostic[] = [
      {
        severity: "error",
        path: "/document",
        message: `JSON 语法错误：${message}`,
        blocking: true,
        line: lineOf(document, Math.max(0, position)),
        column: columnOf(document, Math.max(0, position)),
      },
    ];
    return {
      sourceFormat: "json",
      byteSize: new TextEncoder().encode(document).length,
      sha256: await sha256Hex(document),
      apiVersion: null,
      openapiVersion: null,
      stats: emptyStats(),
      validation: validation("invalid", diagnostics),
      blocking: 1,
      canImport: false,
    };
  }

  const diagnostics: CoreApiDefinitionValidationDiagnostic[] = [];
  const openapiVersion =
    typeof parsed.openapi === "string" ? parsed.openapi : null;
  const info = asRecord(parsed.info);
  const apiVersion = typeof info?.version === "string" ? info.version : null;
  if (!openapiVersion) {
    diagnostics.push({
      severity: "error",
      path: "/openapi",
      message: "缺少 openapi 版本字段（应为 3.0.x 或 3.1.x）。",
      blocking: true,
    });
  } else if (!/^3\.(0|1)(\.\d+)?$/.test(openapiVersion)) {
    diagnostics.push({
      severity: "error",
      path: "/openapi",
      message: `openapi 版本不受支持：${openapiVersion}。`,
      blocking: true,
    });
  }
  if (!apiVersion) {
    diagnostics.push({
      severity: "error",
      path: "/info/version",
      message: "缺少 info.version（API 版本必须来自文档）。",
      blocking: true,
    });
  }

  const paths = asRecord(parsed.paths);
  const webhooks = asRecord(parsed.webhooks);
  const components = asRecord(parsed.components);
  const is31 = Boolean(openapiVersion && /^3\.1/.test(openapiVersion));
  if (openapiVersion && !is31 && !paths) {
    diagnostics.push({
      severity: "error",
      path: "/paths",
      message: "OpenAPI 3.0 文档缺少 paths。",
      blocking: true,
    });
  }
  if (openapiVersion && is31 && !paths && !webhooks && !components) {
    diagnostics.push({
      severity: "error",
      path: "/paths",
      message: "OpenAPI 3.1 文档缺少 paths、webhooks 与 components。",
      blocking: true,
    });
  }

  const methods = new Set([
    "get",
    "put",
    "post",
    "delete",
    "options",
    "head",
    "patch",
    "trace",
  ]);
  let operations = 0;
  let missingOperationIds = 0;
  for (const [path, value] of Object.entries(paths ?? {})) {
    const item = asRecord(value);
    if (!item) continue;
    for (const method of methods) {
      const operation = asRecord(item[method]);
      if (!operation) continue;
      operations += 1;
      if (!operation.responses) {
        diagnostics.push({
          severity: "error",
          path: `/paths/${path}/${method}/responses`,
          message: "操作缺少 responses；文档可保留但不具备发布资格。",
          blocking: false,
        });
      }
      if (typeof operation.operationId !== "string") missingOperationIds += 1;
    }
  }
  if (missingOperationIds > 0) {
    diagnostics.push({
      severity: "warning",
      path: "/paths",
      message: `${missingOperationIds} 个操作缺少 operationId。`,
      blocking: false,
    });
  }
  if (!parsed.servers) {
    diagnostics.push({
      severity: "suggestion",
      path: "/servers",
      message: "建议补充根级 servers。",
      blocking: false,
    });
  }
  const tags = Array.isArray(parsed.tags) ? parsed.tags.length : 0;
  const schemas = Object.keys(asRecord(components?.schemas) ?? {}).length;
  const blockingCount = diagnostics.filter((d) => d.blocking).length;
  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.filter(
    (d) => d.severity === "warning",
  ).length;
  const state: ApiDefinitionValidationState =
    errorCount > 0 ? "invalid" : warningCount > 0 ? "warning" : "valid";

  return {
    sourceFormat: "json",
    byteSize: new TextEncoder().encode(document).length,
    sha256: await sha256Hex(document),
    apiVersion,
    openapiVersion,
    stats: { operations, tags, schemas },
    validation: validation(state, diagnostics),
    blocking: blockingCount,
    canImport: blockingCount === 0,
  };
}

/**
 * Fixture 端的轻量预解析：只用于离线旅程与单测，不复刻 P6-T002 的完整
 * OpenAPI 解析器。判定顺序与契约一致：阻塞错误阻止导入，非阻塞错误保留
 * 不可变 invalid Revision。
 */
async function assessFixtureDocument(
  document: string,
): Promise<FixtureDocumentAssessment> {
  const trimmed = document.trim();
  if (trimmed.startsWith("{")) return assessFixtureJsonDocument(document);
  const sourceFormat = "yaml" as const;
  const lines = document.split("\n");
  const diagnostics: CoreApiDefinitionValidationDiagnostic[] = [];

  const find = (pattern: RegExp) => pattern.exec(document);
  const openapi = find(/^\s*openapi:\s*"?([^"\n]+)"?\s*$/m);
  const swagger = find(/^\s*swagger:\s*"?([^"\n]+)"?\s*$/m);
  const version = find(/^\s*version:\s*"?([^"\n]+)"?\s*$/m);
  const hasPaths = /^\s*paths:\s*$/m.test(document);
  const hasWebhooks = /^\s*webhooks:\s*$/m.test(document);
  const hasComponents = /^\s*components:\s*$/m.test(document);
  const operations = (
    document.match(
      /^\s+(get|put|post|delete|options|head|patch|trace):\s*$/gm,
    ) ?? []
  ).length;
  const operationIds = (document.match(/^\s*operationId:\s*\S+/gm) ?? [])
    .length;

  const blockingDiagnostic = (
    pointer: string,
    message: string,
    index: number,
  ) =>
    diagnostics.push({
      severity: "error",
      path: pointer,
      message,
      blocking: true,
      line: lineOf(document, index),
      column: columnOf(document, index),
    });

  if (!trimmed) {
    blockingDiagnostic("/document", "文档为空，无法预解析。", 0);
  }
  if (swagger) {
    blockingDiagnostic(
      "/swagger",
      "不支持 OpenAPI 2.0 (swagger)；只接受 3.0.x/3.1.x。",
      swagger.index,
    );
  }
  if (!openapi) {
    blockingDiagnostic(
      "/openapi",
      "缺少 openapi 版本字段（应为 3.0.x 或 3.1.x）。",
      0,
    );
  } else if (!/^3\.(0|1)(\.\d+)?$/.test(openapi[1].trim())) {
    blockingDiagnostic(
      "/openapi",
      `openapi 版本不受支持：${openapi[1].trim()}。`,
      openapi.index,
    );
  }
  if (!version) {
    blockingDiagnostic(
      "/info/version",
      "缺少 info.version（API 版本必须来自文档）。",
      0,
    );
  }
  const is31 = Boolean(openapi && /^3\.1/.test(openapi[1].trim()));
  if (openapi && !is31 && !hasPaths) {
    blockingDiagnostic("/paths", "OpenAPI 3.0 文档缺少 paths。", openapi.index);
  }
  if (openapi && is31 && !hasPaths && !hasWebhooks && !hasComponents) {
    blockingDiagnostic(
      "/paths",
      "OpenAPI 3.1 文档缺少 paths、webhooks 与 components。",
      openapi.index,
    );
  }

  const blocking = diagnostics.filter((d) => d.blocking).length;

  if (blocking === 0) {
    if (operations > 0 && !/^\s*responses:\s*$/m.test(document)) {
      diagnostics.push({
        severity: "error",
        path: "/paths",
        message: "操作缺少 responses；文档可保留但不具备发布资格。",
        blocking: false,
      });
    }
    if (operations > operationIds) {
      diagnostics.push({
        severity: "warning",
        path: "/paths",
        message: `${operations - operationIds} 个操作缺少 operationId。`,
        blocking: false,
      });
    }
    if (!/^\s*servers:\s*$/m.test(document)) {
      diagnostics.push({
        severity: "suggestion",
        path: "/servers",
        message: "建议补充根级 servers。",
        blocking: false,
      });
    }
  }

  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.filter(
    (d) => d.severity === "warning",
  ).length;
  const state: ApiDefinitionValidationState =
    errorCount > 0 ? "invalid" : warningCount > 0 ? "warning" : "valid";

  const tagNames = new Set(
    (document.match(/^\s*- name:\s*([^\n#]+)/gm) ?? []).map((line) =>
      line.replace(/^\s*- name:\s*/, "").trim(),
    ),
  );

  return {
    sourceFormat,
    byteSize: new TextEncoder().encode(document).length,
    sha256: await sha256Hex(document),
    apiVersion: version ? version[1].trim() : null,
    openapiVersion: openapi ? openapi[1].trim() : null,
    stats: {
      operations,
      tags: tagNames.size,
      schemas: scanSchemas(lines),
    },
    validation: validation(state, diagnostics),
    blocking,
    canImport: blocking === 0,
  };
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

const DOC_V1 = `openapi: 3.0.3
info:
  title: AirPLM Platform API
  version: 1.0.0
  description: 平台级项目管理接口。
servers:
  - url: https://api.airplm.example.com/v1
tags:
  - name: projects
  - name: members
paths:
  /projects:
    get:
      operationId: listProjects
      tags:
        - projects
      summary: 列出项目
      responses:
        "200":
          description: OK
  /projects/{projectId}/members:
    get:
      operationId: listMembers
      tags:
        - members
      summary: 列出成员
      responses:
        "200":
          description: OK
components:
  schemas:
    Project:
      type: object
    Member:
      type: object
`;

const DOC_V2 = `openapi: 3.0.3
info:
  title: AirPLM Platform API
  version: 1.1.0
  description: 平台级项目管理接口（新增审计端点）。
servers:
  - url: https://api.airplm.example.com/v1
tags:
  - name: projects
  - name: members
  - name: audit
paths:
  /projects:
    get:
      operationId: listProjects
      tags:
        - projects
      summary: 列出项目
      responses:
        "200":
          description: OK
  /projects/{projectId}/members:
    get:
      operationId: listMembers
      tags:
        - members
      summary: 列出成员
      responses:
        "200":
          description: OK
  /projects/{projectId}/audit-events:
    get:
      operationId: listAuditEvents
      tags:
        - audit
      summary: 列出审计事件
      responses:
        "200":
          description: OK
components:
  schemas:
    Project:
      type: object
    Member:
      type: object
    AuditEvent:
      type: object
`;

const DOC_BOM_WARNING = `openapi: 3.1.0
info:
  title: AirPLM BOM API
  version: 2.0.0
tags:
  - name: bom
paths:
  /bom/{bomId}:
    get:
      tags:
        - bom
      summary: 读取 BOM
      responses:
        "200":
          description: OK
`;

const DOC_BOM_INVALID = `openapi: 3.0.3
info:
  title: AirPLM BOM API
  version: 2.1.0
paths:
  /bom/{bomId}:
    get:
      summary: 读取 BOM
`;

const DOC_LEGACY = `openapi: 3.0.3
info:
  title: AirPLM Legacy Export API
  version: 1.4.0
paths:
  /legacy/export:
    post:
      operationId: legacyExport
      summary: 旧版导出
`;

const DOC_ARCHIVED = `openapi: 3.0.3
info:
  title: AirPLM Deprecated Reports API
  version: 0.9.0
servers:
  - url: https://api.airplm.example.com/v1
tags:
  - name: reports
paths:
  /reports:
    get:
      operationId: listReports
      tags:
        - reports
      summary: 列出报表
      responses:
        "200":
          description: OK
`;

const DOC_CONTRACT = `openapi: 3.1.0
info:
  title: AirPLM Public API
  version: 2.1.0
  description: 对外公开的宠物与管理接口。
servers:
  - url: https://api.airplm.example.com/v1
    description: 演示环境
tags:
  - name: pets
    description: 宠物资源接口。
  - name: admin
security:
  - bearerAuth: []
  - oauth2:
      - read
paths:
  /pets:
    get:
      operationId: listPets
      tags: [pets]
      summary: 列出宠物
      description: 支持按名称过滤。
      parameters:
        - name: limit
          in: query
          description: 可选；OpenAPI 3.1 可空整数。
          schema:
            type: [integer, "null"]
            format: int32
      responses:
        "200":
          description: 宠物列表
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: "#/components/schemas/Pet"
    post:
      operationId: createPet
      tags: [pets, admin]
      summary: 创建宠物
      deprecated: true
      security: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/Pet"
      responses:
        "201":
          description: 已创建
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Pet"
  /admin:
    get:
      operationId: adminInfo
      summary: 管理信息
      responses:
        "200":
          description: OK
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      bearerFormat: JWT
      description: 标准 Bearer 令牌。
    oauth2:
      type: oauth2
      description: 授权码流程。
      flows:
        authorizationCode:
          authorizationUrl: https://auth.example.com/authorize
          tokenUrl: https://auth.example.com/token
          scopes:
            read: 读取宠物
            write: 写入宠物
  schemas:
    Pet:
      type: object
      description: 宠物实体。
      required: [id]
      properties:
        id:
          type: integer
          format: int64
          readOnly: true
        name:
          type: [string, "null"]
          maxLength: 120
          description: 显示名称。
          enum: [dog, cat]
        owner:
          $ref: "#/components/schemas/Owner"
    Owner:
      type: object
      description: 归属人；与 Pet 形成循环引用。
      properties:
        pet:
          $ref: "#/components/schemas/Pet"
    AuditEvent:
      type: object
      deprecated: true
      description: 已弃用的审计事件。
      properties:
        kind:
          type: [string, "null"]
          deprecated: true
          description: 旧字段。
`;

const DOC_CONTRACT_LEGACY = `openapi: 3.1.0
info:
  title: AirPLM Public API
  version: 2.0.0
tags:
  - name: legacy
paths:
  /legacy/export:
    get:
      operationId: legacyExport
      tags: [legacy]
      summary: 旧版导出
      deprecated: true
      responses:
        "200":
          description: OK
components:
  schemas:
    ExportJob:
      type: object
      description: 导出任务。
      properties:
        result:
          $ref: "#/components/schemas/Missing"
`;

const FIXTURE_TIMESTAMP = "2026-11-01T08:00:00Z";

function fixtureRevision(
  apiDefinitionId: string,
  revision: number,
  apiVersion: string,
  openapiVersion: string,
  document: string,
  stats: CoreApiDefinitionStats,
  validationResult: CoreApiDefinitionValidation,
  createdAt: string,
): CoreApiDefinitionRevision {
  return {
    apiDefinitionId,
    revision,
    apiVersion,
    openapiVersion,
    sourceFormat: "yaml",
    document,
    byteSize: new TextEncoder().encode(document).length,
    sha256: `fixture-sha256-${apiDefinitionId}-${revision}`,
    stats,
    validation: validationResult,
    importedBy: "user-editor-1",
    createdAt,
  };
}

function revisionSummary(
  revision: CoreApiDefinitionRevision,
): CoreApiDefinitionRevisionSummary {
  return {
    apiDefinitionId: revision.apiDefinitionId,
    revision: revision.revision,
    apiVersion: revision.apiVersion,
    openapiVersion: revision.openapiVersion,
    sourceFormat: revision.sourceFormat,
    stats: revision.stats,
    validationState: revision.validation.state,
    byteSize: revision.byteSize,
    sha256: revision.sha256,
    importedBy: revision.importedBy,
    createdAt: revision.createdAt,
  };
}

function latestRevision(
  revision: CoreApiDefinitionRevision,
): CoreApiDefinitionLatestRevision {
  return {
    revision: revision.revision,
    apiVersion: revision.apiVersion,
    openapiVersion: revision.openapiVersion,
    sourceFormat: revision.sourceFormat,
    validationState: revision.validation.state,
    importedBy: revision.importedBy,
    createdAt: revision.createdAt,
  };
}

function fixtureLimit(value: number | undefined): number {
  const limit = value ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw apiDefinitionHttpError(400, {}, "fixture");
  return limit;
}

function fixtureCursor(value: string | undefined, scope: string): number {
  if (!value) return 0;
  const prefix = `${scope}:`;
  if (!value.startsWith(prefix))
    throw apiDefinitionHttpError(400, {}, "fixture");
  const offset = Number(value.slice(prefix.length));
  if (!Number.isInteger(offset) || offset < 0)
    throw apiDefinitionHttpError(400, {}, "fixture");
  return offset;
}

function fixtureCursorToken(scope: string, offset: number): string {
  return `${scope}:${offset}`;
}

export type FixtureApiDefinitionRole =
  CoreApiDefinition["authorization"]["role"];
export type FixtureApiDefinitionScenario =
  "" | "auth" | "forbidden" | "empty" | "conflict";

export interface FixtureApiDefinitionOptions {
  /** Demo-only role switch so the read-only degradation can be exercised. */
  role?: FixtureApiDefinitionRole;
  /** Demo-only failure switch for the shared 401/403/empty states. */
  scenario?: FixtureApiDefinitionScenario;
}

export class FixtureApiDefinitionService implements ApiDefinitionService {
  readonly demo = true;
  private readonly entries = new Map<string, FixtureDefinitionEntry>();
  private readonly idempotentImports = new Map<string, IdempotentImport>();
  private readonly scenario: FixtureApiDefinitionScenario;
  private role: FixtureApiDefinitionRole;
  private versionCounter = 0;

  constructor(options: FixtureApiDefinitionOptions = {}) {
    this.scenario = options.scenario ?? "";
    this.role = options.role ?? "administrator";
    this.seed();
  }

  /** Demo/test seam: keeps Definition authorization aligned with the active role. */
  setActorRole(role: FixtureApiDefinitionRole) {
    this.role = role;
    for (const entry of this.entries.values()) {
      entry.definition.authorization = {
        ...entry.definition.authorization,
        role,
      };
    }
  }

  private guardRead() {
    if (this.scenario === "auth")
      throw apiDefinitionHttpError(401, {}, "fixture");
    if (this.scenario === "forbidden")
      throw apiDefinitionHttpError(403, { code: "FORBIDDEN" }, "fixture");
  }

  private guardWrite() {
    this.guardRead();
    if (this.scenario === "empty")
      throw apiDefinitionHttpError(404, { code: "NOT_FOUND" }, "fixture");
    if (this.role === "viewer")
      throw apiDefinitionHttpError(403, { code: "FORBIDDEN" }, "fixture");
  }

  private seed() {
    this.addDefinition(
      "api-airplm-platform",
      "airplm-platform",
      "AirPLM 平台 API",
      "平台级项目、成员与审计接口。",
      "active",
      [
        fixtureRevision(
          "api-airplm-platform",
          1,
          "1.0.0",
          "3.0.3",
          DOC_V1,
          { operations: 2, tags: 2, schemas: 2 },
          validation("valid", []),
          "2026-10-20T08:00:00Z",
        ),
        fixtureRevision(
          "api-airplm-platform",
          2,
          "1.1.0",
          "3.0.3",
          DOC_V2,
          { operations: 3, tags: 3, schemas: 3 },
          validation("valid", []),
          "2026-11-01T08:00:00Z",
        ),
      ],
    );
    this.addDefinition(
      "api-airplm-contract",
      "airplm-public-api",
      "AirPLM Public API",
      "P6-T004 只读契约阅读的演示定义：接口、数据模型与安全方案。",
      "active",
      [
        fixtureRevision(
          "api-airplm-contract",
          1,
          "2.0.0",
          "3.1.0",
          DOC_CONTRACT_LEGACY,
          { operations: 1, tags: 1, schemas: 1 },
          validation("invalid", [
            {
              severity: "error",
              path: "/components/schemas/ExportJob/properties/result",
              message: "存在未解析引用，修订不可导入；仍可查看只读契约。",
              blocking: true,
            },
          ]),
          "2026-10-28T08:00:00Z",
        ),
        fixtureRevision(
          "api-airplm-contract",
          2,
          "2.1.0",
          "3.1.0",
          DOC_CONTRACT,
          { operations: 3, tags: 2, schemas: 3 },
          validation("valid", []),
          "2026-11-05T08:00:00Z",
        ),
      ],
    );
    this.addDefinition(
      "api-airplm-bom",
      "airplm-bom",
      "AirPLM BOM API",
      "物料清单读取接口。",
      "active",
      [
        fixtureRevision(
          "api-airplm-bom",
          1,
          "1.0.0",
          "3.0.3",
          DOC_BOM_INVALID.replace("2.1.0", "1.0.0"),
          { operations: 1, tags: 1, schemas: 0 },
          validation("invalid", [
            {
              severity: "error",
              path: "/paths/~1bom~1{bomId}/get/responses",
              message: "操作缺少 responses；可保留但不可发布。",
              blocking: false,
            },
          ]),
          "2026-10-15T08:00:00Z",
        ),
        fixtureRevision(
          "api-airplm-bom",
          2,
          "2.0.0",
          "3.1.0",
          DOC_BOM_WARNING,
          { operations: 1, tags: 1, schemas: 1 },
          validation("warning", [
            {
              severity: "warning",
              path: "/paths/~1bom~1{bomId}/get/operationId",
              message: "操作缺少 operationId。",
              blocking: false,
            },
          ]),
          "2026-11-02T08:00:00Z",
        ),
      ],
    );
    this.addDefinition(
      "api-airplm-legacy",
      "airplm-legacy",
      "AirPLM 旧版导出 API",
      "过渡期导出接口，仍缺席 responses 与 operationId。",
      "active",
      [
        fixtureRevision(
          "api-airplm-legacy",
          1,
          "1.4.0",
          "3.0.3",
          DOC_LEGACY,
          { operations: 1, tags: 0, schemas: 0 },
          validation("invalid", [
            {
              severity: "error",
              path: "/paths/~1legacy~1export/post/responses",
              message: "操作缺少 responses；不可发布。",
              blocking: false,
              line: 10,
              column: 5,
            },
            {
              severity: "warning",
              path: "/tags",
              message: "操作缺少 tags。",
              blocking: false,
              line: 10,
              column: 5,
            },
          ]),
          "2026-11-03T08:00:00Z",
        ),
      ],
    );
    this.addDefinition(
      "api-airplm-billing-draft",
      "airplm-billing-draft",
      "AirPLM 计费 API（草稿）",
      "已创建但尚未导入任何 OpenAPI 文档。",
      "active",
      [],
    );
    this.addDefinition(
      "api-airplm-deprecated",
      "airplm-deprecated-reports",
      "AirPLM 报表 API（已归档）",
      "已归档的历史报表接口，保留只读修订。",
      "archived",
      [
        fixtureRevision(
          "api-airplm-deprecated",
          1,
          "0.9.0",
          "3.0.3",
          DOC_ARCHIVED,
          { operations: 1, tags: 1, schemas: 0 },
          validation("valid", []),
          "2026-09-10T08:00:00Z",
        ),
      ],
    );
    const platform = this.entries.get("api-airplm-platform");
    if (platform) platform.definition.ownerTeamId = "team-platform";
    const contract = this.entries.get("api-airplm-contract");
    if (contract) contract.definition.ownerUserId = "user-admin";
  }

  private addDefinition(
    id: string,
    slug: string,
    name: string,
    description: string,
    lifecycle: "active" | "archived",
    revisions: CoreApiDefinitionRevision[],
  ) {
    const entry: FixtureDefinitionEntry = {
      definition: {
        apiDefinitionId: id,
        projectId: FIXTURE_PROJECT_ID,
        slug,
        name,
        description,
        lifecycle,
        ownerUserId: null,
        ownerTeamId: null,
        revisionCount: revisions.length,
        latestRevision: revisions.length
          ? latestRevision(revisions[revisions.length - 1])
          : null,
        authorization: fixtureAuthorization(FIXTURE_PROJECT_ID, this.role),
        createdAt: revisions.length
          ? revisions[0].createdAt
          : FIXTURE_TIMESTAMP,
        updatedAt: revisions.length
          ? revisions[revisions.length - 1].createdAt
          : FIXTURE_TIMESTAMP,
      },
      etag: `"apidef-${id}-v-${this.versionCounter++}"`,
      revisions,
    };
    this.entries.set(id, entry);
  }

  private entry(apiDefinitionId: string): FixtureDefinitionEntry {
    const entry = this.entries.get(apiDefinitionId);
    if (!entry)
      throw apiDefinitionHttpError(404, { code: "NOT_FOUND" }, apiDefinitionId);
    return entry;
  }

  private touch(
    entry: FixtureDefinitionEntry,
    patch: Partial<CoreApiDefinition>,
  ) {
    const latest = entry.revisions[entry.revisions.length - 1];
    entry.definition = {
      ...entry.definition,
      ...patch,
      revisionCount: entry.revisions.length,
      latestRevision: latest ? latestRevision(latest) : null,
      updatedAt: new Date().toISOString(),
    };
    entry.etag = `"apidef-${entry.definition.apiDefinitionId}-v-${this.versionCounter++}"`;
  }

  async listApiDefinitions(
    projectId: string,
    options: ApiDefinitionListOptions = {},
  ): Promise<{ items: CoreApiDefinition[]; nextCursor: string | null }> {
    this.guardRead();
    if (this.scenario === "empty") return { items: [], nextCursor: null };
    const lifecycle = options.lifecycle ?? "active";
    const limit = fixtureLimit(options.limit);
    const offset = fixtureCursor(options.cursor, "definitions");
    const all = [...this.entries.values()]
      .filter((e) => e.definition.projectId === projectId)
      .filter((e) =>
        lifecycle === "all" ? true : e.definition.lifecycle === lifecycle,
      )
      .map((e) => structuredClone(e.definition));
    const page = all.slice(offset, offset + limit);
    const nextOffset = offset + page.length;
    return {
      items: page,
      nextCursor:
        nextOffset < all.length
          ? fixtureCursorToken("definitions", nextOffset)
          : null,
    };
  }

  async getApiDefinition(
    apiDefinitionId: string,
  ): Promise<Tagged<CoreApiDefinition>> {
    this.guardRead();
    const entry = this.entry(apiDefinitionId);
    return { value: structuredClone(entry.definition), etag: entry.etag };
  }

  async createApiDefinition(
    projectId: string,
    input: CoreCreateApiDefinition,
    key?: string,
  ): Promise<Tagged<CoreApiDefinition>> {
    this.guardWrite();
    if (!key) throw apiDefinitionHttpError(400, {}, "create");
    for (const entry of this.entries.values()) {
      if (
        entry.definition.projectId === projectId &&
        entry.definition.slug === input.slug
      ) {
        throw apiDefinitionHttpError(
          409,
          { code: "API_DEFINITION_SLUG_EXISTS" },
          "create",
        );
      }
    }
    const id = `api-${randomId().slice(0, 8)}`;
    this.addDefinition(
      id,
      input.slug,
      input.name,
      input.description,
      "active",
      [],
    );
    const entry = this.entry(id);
    entry.definition.ownerUserId = input.ownerUserId ?? null;
    entry.definition.ownerTeamId = input.ownerTeamId ?? null;
    return { value: structuredClone(entry.definition), etag: entry.etag };
  }

  async updateApiDefinition(
    apiDefinitionId: string,
    input: CoreUpdateApiDefinition,
    etag: string,
  ): Promise<Tagged<CoreApiDefinition>> {
    this.guardWrite();
    const entry = this.entry(apiDefinitionId);
    if (entry.definition.lifecycle === "archived") {
      throw apiDefinitionHttpError(409, { code: "ARCHIVED" }, "update");
    }
    if (this.scenario === "conflict") {
      throw apiDefinitionHttpError(
        412,
        { code: "RESOURCE_CONFLICT" },
        "update",
      );
    }
    if (!etag) {
      throw apiDefinitionHttpError(
        428,
        { code: "PRECONDITION_REQUIRED" },
        "update",
      );
    }
    if (etag !== entry.etag) {
      throw apiDefinitionHttpError(
        412,
        { code: "RESOURCE_CONFLICT" },
        "update",
      );
    }
    const patch: Partial<CoreApiDefinition> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description;
    if (input.ownerUserId !== undefined) patch.ownerUserId = input.ownerUserId;
    if (input.ownerTeamId !== undefined) patch.ownerTeamId = input.ownerTeamId;
    this.touch(entry, patch);
    return { value: structuredClone(entry.definition), etag: entry.etag };
  }

  async archiveApiDefinition(
    apiDefinitionId: string,
    key?: string,
  ): Promise<Tagged<CoreApiDefinition>> {
    this.guardWrite();
    if (!key) throw apiDefinitionHttpError(400, {}, "archive");
    const entry = this.entry(apiDefinitionId);
    if (entry.definition.lifecycle !== "archived") {
      this.touch(entry, { lifecycle: "archived" });
    }
    return { value: structuredClone(entry.definition), etag: entry.etag };
  }

  async deleteApiDefinition(
    apiDefinitionId: string,
    options?: { etag?: string; force?: boolean },
  ): Promise<void> {
    this.guardWrite();
    const entry = this.entry(apiDefinitionId);
    if (options?.etag && options.etag !== entry.etag) {
      throw apiDefinitionHttpError(
        412,
        { code: "RESOURCE_CONFLICT" },
        "delete",
      );
    }
    this.entries.delete(apiDefinitionId);
    for (const [key, replay] of this.idempotentImports) {
      if (replay.apiDefinitionId === apiDefinitionId)
        this.idempotentImports.delete(key);
    }
  }

  async listApiDefinitionRevisions(
    apiDefinitionId: string,
    options: { limit?: number; cursor?: string } = {},
  ): Promise<{
    items: CoreApiDefinitionRevisionSummary[];
    nextCursor: string | null;
  }> {
    this.guardRead();
    const entry = this.entry(apiDefinitionId);
    const limit = fixtureLimit(options.limit);
    const offset = fixtureCursor(options.cursor, "revisions");
    const all = entry.revisions
      .slice()
      .sort((a, b) => b.revision - a.revision)
      .map(revisionSummary);
    const page = all.slice(offset, offset + limit);
    const nextOffset = offset + page.length;
    return {
      items: page,
      nextCursor:
        nextOffset < all.length
          ? fixtureCursorToken("revisions", nextOffset)
          : null,
    };
  }

  async getApiDefinitionRevision(
    apiDefinitionId: string,
    revision: number,
  ): Promise<CoreApiDefinitionRevision> {
    this.guardRead();
    const entry = this.entry(apiDefinitionId);
    const found = entry.revisions.find((r) => r.revision === revision);
    if (!found)
      throw apiDefinitionHttpError(404, { code: "NOT_FOUND" }, "revision");
    return structuredClone(found);
  }

  async getApiDefinitionContract(
    apiDefinitionId: string,
    revision: number,
  ): Promise<ApiDefinitionContract> {
    this.guardRead();
    const found = this.entry(apiDefinitionId).revisions.find(
      (r) => r.revision === revision,
    );
    if (!found)
      throw apiDefinitionHttpError(404, { code: "NOT_FOUND" }, "revision");
    return structuredClone(fixtureApiContract(found));
  }

  async preflightApiDefinitionRevision(
    apiDefinitionId: string,
    document: string,
  ): Promise<CoreApiDefinitionImportPreflight> {
    this.guardWrite();
    const entry = this.entry(apiDefinitionId);
    const assessment = await assessFixtureDocument(document);
    const latest = entry.revisions[entry.revisions.length - 1] ?? null;
    return {
      sourceFormat: assessment.sourceFormat,
      byteSize: assessment.byteSize,
      sha256: assessment.sha256,
      apiVersion: assessment.apiVersion,
      openapiVersion: assessment.openapiVersion,
      stats: assessment.stats,
      validation: assessment.validation,
      blocking: assessment.blocking,
      canImport: assessment.canImport,
      nextRevision: (latest ? latest.revision : 0) + 1,
      comparison: {
        baseRevision: latest ? latest.revision : null,
        baseApiVersion: latest ? latest.apiVersion : null,
        baseStats: latest ? structuredClone(latest.stats) : null,
        statsDelta:
          latest && assessment.stats
            ? {
                operations:
                  assessment.stats.operations - latest.stats.operations,
                tags: assessment.stats.tags - latest.stats.tags,
                schemas: assessment.stats.schemas - latest.stats.schemas,
              }
            : null,
      },
    };
  }

  async importApiDefinitionRevision(
    apiDefinitionId: string,
    document: string,
    key?: string,
  ): Promise<CoreApiDefinitionRevision> {
    this.guardWrite();
    if (!key) throw apiDefinitionHttpError(400, {}, "import");
    const replay = this.idempotentImports.get(key);
    if (replay) {
      if (replay.apiDefinitionId !== apiDefinitionId) {
        throw apiDefinitionHttpError(
          409,
          { code: "IDEMPOTENCY_KEY_REUSED" },
          "import",
        );
      }
      return structuredClone(replay.response);
    }
    const entry = this.entry(apiDefinitionId);
    if (entry.definition.lifecycle === "archived") {
      throw apiDefinitionHttpError(409, { code: "ARCHIVED" }, "import");
    }
    const assessment = await assessFixtureDocument(document);
    if (!assessment.canImport) {
      throw apiDefinitionHttpError(
        422,
        {
          code: "API_DEFINITION_IMPORT_BLOCKED",
          validation: assessment.validation,
        },
        "import",
      );
    }
    const revision =
      entry.revisions.reduce((max, r) => Math.max(max, r.revision), 0) + 1;
    const created = fixtureRevision(
      apiDefinitionId,
      revision,
      assessment.apiVersion ?? "0.0.0",
      assessment.openapiVersion ?? "3.0.0",
      document,
      assessment.stats,
      assessment.validation,
      new Date().toISOString(),
    );
    entry.revisions.push(created);
    this.touch(entry, {});
    const response = structuredClone(created);
    this.idempotentImports.set(key, {
      apiDefinitionId,
      revision,
      response,
    });
    return response;
  }
}
