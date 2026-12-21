import type { components } from "@docfabric/core-client";
import {
  createManagedCoreClient,
  DEFAULT_API_BASE_URL,
  managedFetch,
  parseProblem,
  type HttpProblem,
  type ManagedCoreClient,
} from "./http.ts";
import { parseContentDispositionFilename } from "./transferService.ts";

export type AuditLogScope = components["schemas"]["AuditLogScope"];
export type AuditLogExportFormat =
  components["schemas"]["AuditLogExportFormat"];
export type AuditLogEntry = components["schemas"]["AuditLogEntry"];
export type AuditLogList = components["schemas"]["AuditLogList"];

export type AuditLogProblem = HttpProblem;

export type AuditLogTarget =
  | { kind: "organization"; organizationId: string }
  | { kind: "project"; organizationId: string; projectId: string };

export interface AuditLogFilter {
  scope?: AuditLogScope;
  projectId?: string;
  actorId?: string;
  operation?: string;
  targetKind?: string;
  targetId?: string;
  mutationId?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

export interface AuditLogExportResult {
  blob: Blob;
  filename: string;
  mediaType: string;
}

export class AuditLogError extends Error {
  readonly status: number;
  readonly problem: AuditLogProblem | undefined;

  constructor(status: number, problem: AuditLogProblem | undefined) {
    super(`Audit log request failed (${status})`);
    this.name = "AuditLogError";
    this.status = status;
    this.problem = problem;
  }

  get code(): string | undefined {
    return this.problem?.code;
  }
}

function problemOf(error: unknown): AuditLogProblem | undefined {
  if (!error || typeof error !== "object") return undefined;
  const parsed = parseProblem(error);
  return typeof parsed.code === "string" ? parsed : undefined;
}

export interface AuditLogService {
  readonly demo: boolean;
  list(
    target: AuditLogTarget,
    filter?: AuditLogFilter,
    signal?: AbortSignal,
  ): Promise<AuditLogList>;
  exportLogs(
    target: AuditLogTarget,
    filter: AuditLogFilter,
    format: AuditLogExportFormat,
    signal?: AbortSignal,
  ): Promise<AuditLogExportResult>;
}

const AUDIT_EXPORT_HARD_LIMIT = 10_000;

export const AUDIT_SCOPE_LABELS: Record<AuditLogEntry["scope"], string> = {
  organization: "组织级",
  project: "项目级",
};

export const AUDIT_CHANGE_LABELS: Record<
  NonNullable<AuditLogEntry["change"]>,
  string
> = {
  created: "创建",
  updated: "更新",
  deleted: "删除",
};

export const AUDIT_COVERAGE_NOTICE =
  "当前审计记录覆盖组织配置、站点渲染器、通知与运维操作，以及项目核心内容变更（文档、修订、空间、资产、站点等安全元数据）。组织成员增删、团队变更、OIDC 配置、API 令牌创建/撤销与登录事件将在 v1.2-B 统一补录；查询与导出绝不含文档正文、批注正文、密钥、Webhook 地址或令牌。";

const SAFE_VERSION_LABELS: Readonly<Record<string, string>> = {
  metadataVersion: "元数据版本",
  workingCopyVersion: "工作副本版本",
  sourceWorkingCopyVersion: "来源副本版本",
  editorialVersion: "编校版本",
  revision: "修订号",
  approvedRevision: "已批准修订号",
  reviewRevision: "待审修订号",
  assetVersion: "素材版本",
  sequence: "序号",
};

export interface AuditVersionItem {
  key: string;
  label: string;
  value: string;
}

export function extractSafeAuditVersions(
  versions: AuditLogEntry["versions"],
): AuditVersionItem[] {
  if (!versions || typeof versions !== "object") return [];
  const items: AuditVersionItem[] = [];
  for (const [key, raw] of Object.entries(versions)) {
    if (!(key in SAFE_VERSION_LABELS)) continue;
    if (
      raw === null ||
      typeof raw === "boolean" ||
      typeof raw === "number" ||
      typeof raw === "string"
    ) {
      items.push({
        key,
        label: SAFE_VERSION_LABELS[key] ?? key,
        value: raw === null ? "—" : String(raw),
      });
    }
  }
  return items;
}

/**
 * Convert local `YYYY-MM-DD` bounds into RFC3339 timestamps where `from` is
 * inclusive start-of-day and `to` is exclusive start-of-next-day.
 */
export function buildAuditDateBounds(
  fromDate: string,
  toDate: string,
): { from?: string; to?: string; error?: string } {
  const fromTrim = fromDate.trim();
  const toTrim = toDate.trim();
  if (fromTrim && toTrim && fromTrim > toTrim) {
    return { error: "开始日期不能晚于结束日期。" };
  }
  let from: string | undefined;
  let to: string | undefined;
  if (fromTrim) {
    const parsed = new Date(`${fromTrim}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) {
      return { error: "开始日期格式无效。" };
    }
    from = parsed.toISOString();
  }
  if (toTrim) {
    const parsed = new Date(`${toTrim}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) {
      return { error: "结束日期格式无效。" };
    }
    parsed.setDate(parsed.getDate() + 1);
    to = parsed.toISOString();
  }
  return { from, to };
}

export function buildAuditExportQuery(
  target: AuditLogTarget,
  filter: AuditLogFilter,
  format: AuditLogExportFormat,
): URLSearchParams {
  const params = new URLSearchParams();
  if (target.kind === "organization") {
    if (filter.scope) params.set("scope", filter.scope);
    if (filter.projectId) params.set("projectId", filter.projectId);
  }
  if (filter.actorId) params.set("actorId", filter.actorId);
  if (filter.operation) params.set("operation", filter.operation);
  if (filter.targetKind) params.set("targetKind", filter.targetKind);
  if (filter.targetId) params.set("targetId", filter.targetId);
  if (filter.mutationId) params.set("mutationId", filter.mutationId);
  if (filter.from) params.set("from", filter.from);
  if (filter.to) params.set("to", filter.to);
  params.set("format", format);
  return params;
}

export function describeAuditLogProblem(
  status: number,
  code?: string,
  pointer?: string,
): string {
  switch (code) {
    case "AUDIT_EXPORT_LIMIT_EXCEEDED":
      return `导出记录超过同步上限（${AUDIT_EXPORT_HARD_LIMIT.toLocaleString("zh-CN")} 条），未执行截断。请缩小时间范围或增加筛选条件后重新导出。`;
    case "INVALID_CURSOR":
      return "分页游标已失效或与当前筛选条件不匹配，请回到第一页重新查询。";
    case "MALFORMED_REQUEST":
      return "查询参数或导出格式不被接受（400）。";
    case "UNAUTHENTICATED":
      return "登录已失效，请重新登录（401）。";
    case "FORBIDDEN":
      return "当前账号无权查看或导出审计日志（403）。";
    case "NOT_FOUND":
      return "目标组织或项目不可见或不存在（同形 404）。";
    case "VALIDATION_FAILED":
      switch (pointer) {
        case "/projectId":
          return "项目 ID 格式无效，请检查后重试。";
        case "/actorId":
          return "操作者 ID 格式无效，请检查后重试。";
        case "/operation":
          return "操作类型长度需在 1–64 个字符之间。";
        case "/targetKind":
          return "目标类型长度需在 1–64 个字符之间。";
        case "/targetId":
          return "目标 ID 格式无效，请检查后重试。";
        case "/mutationId":
          return "追踪 ID（mutationId）长度需在 1–128 个字符之间。";
        case "/from":
        case "/to":
          return "时间范围参数格式无效，请重新选择日期。";
        default:
          return "筛选参数未通过校验，请检查输入后重试。";
      }
    default:
      break;
  }
  switch (status) {
    case 400:
      return "查询参数或格式不被接受（400）。";
    case 401:
      return "登录已失效，请重新登录。";
    case 403:
      return "当前账号没有查看或导出审计日志的权限。";
    case 404:
      return "目标组织或项目不可见。";
    case 422:
      return "查询或导出参数校验失败，请调整筛选条件后重试。";
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

export class HttpAuditLogService implements AuditLogService {
  readonly demo = false;
  private readonly baseUrl: string;
  private readonly client: ManagedCoreClient;

  constructor(baseUrl = DEFAULT_API_BASE_URL) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.client = createManagedCoreClient({ baseUrl: this.baseUrl });
  }

  private auditList(
    data: AuditLogList | undefined,
    error: unknown,
    response: Response,
  ): AuditLogList {
    if (!response.ok)
      throw new AuditLogError(response.status, problemOf(error));
    if (!data || !Array.isArray(data.items)) {
      throw new Error("Invalid AuditLog list response");
    }
    return data;
  }

  async list(
    target: AuditLogTarget,
    filter: AuditLogFilter = {},
    signal?: AbortSignal,
  ): Promise<AuditLogList> {
    if (target.kind === "organization") {
      const { data, error, response } = await this.client.GET(
        "/organizations/{organizationId}/audit-logs",
        {
          params: {
            path: { organizationId: target.organizationId },
            query: {
              scope: filter.scope,
              projectId: filter.projectId || undefined,
              actorId: filter.actorId || undefined,
              operation: filter.operation || undefined,
              targetKind: filter.targetKind || undefined,
              targetId: filter.targetId || undefined,
              mutationId: filter.mutationId || undefined,
              from: filter.from || undefined,
              to: filter.to || undefined,
              cursor: filter.cursor || undefined,
              limit: filter.limit,
            },
          },
          signal,
        },
      );
      return this.auditList(data, error, response);
    }

    const { data, error, response } = await this.client.GET(
      "/projects/{projectId}/audit-logs",
      {
        params: {
          path: { projectId: target.projectId },
          query: {
            actorId: filter.actorId || undefined,
            operation: filter.operation || undefined,
            targetKind: filter.targetKind || undefined,
            targetId: filter.targetId || undefined,
            mutationId: filter.mutationId || undefined,
            from: filter.from || undefined,
            to: filter.to || undefined,
            cursor: filter.cursor || undefined,
            limit: filter.limit,
          },
        },
        signal,
      },
    );
    return this.auditList(data, error, response);
  }

  async exportLogs(
    target: AuditLogTarget,
    filter: AuditLogFilter,
    format: AuditLogExportFormat,
    signal?: AbortSignal,
  ): Promise<AuditLogExportResult> {
    const query = buildAuditExportQuery(target, filter, format).toString();
    const path =
      target.kind === "organization"
        ? `/organizations/${encodeURIComponent(target.organizationId)}/audit-logs/export`
        : `/projects/${encodeURIComponent(target.projectId)}/audit-logs/export`;
    const url = `${this.baseUrl}${path}?${query}`;
    const response = await managedFetch(
      url,
      {
        method: "GET",
        headers: {
          Accept:
            format === "csv"
              ? "text/csv, application/problem+json"
              : "application/json, application/problem+json",
        },
        cache: "no-store",
        signal,
      },
      { timeoutMs: 0 },
    );
    if (!response.ok) {
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      throw new AuditLogError(response.status, parseProblem(body));
    }
    const blob = await response.blob();
    const scopeLabel =
      target.kind === "organization" ? "organization" : "project";
    const dateSlug = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const fallback = `docfabric-audit-${scopeLabel}-${dateSlug}.${format}`;
    const filename = parseContentDispositionFilename(
      response.headers.get("Content-Disposition"),
      fallback,
    );
    const mediaType =
      response.headers.get("Content-Type")?.split(";")[0]?.trim() ||
      (format === "csv" ? "text/csv" : "application/json");
    return { blob, filename, mediaType };
  }
}

export const httpAuditLogService = new HttpAuditLogService();
