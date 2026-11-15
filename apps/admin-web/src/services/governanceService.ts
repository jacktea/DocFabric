/**
 * P8-T003 project governance reads.
 *
 * HTTP mode consumes only the formal `listProjectGovernance` and
 * `getDocumentHealth` operations. The fixture mode mirrors the same shapes and
 * filter vocabulary for the demo console and UI evidence; it never substitutes
 * for a real Core integration.
 */
import { apiFetch } from "./http.ts";
import type { DocumentHealth } from "./editorService.ts";
import {
  type CoreProjectGovernance,
  type GovernanceQuery,
  type GovernanceService,
} from "./governanceModel.ts";
import {
  fixtureGovernance,
  fixtureGovernanceHealth,
} from "../fixtures/governanceFixture.ts";

export interface GovernanceServiceError extends Error {
  status?: number;
  code?: string;
  url?: string;
}

export function governanceHttpError(
  status: number,
  body: unknown,
  url: string,
): GovernanceServiceError {
  const problem = (body ?? {}) as { code?: string };
  const message =
    status === 401
      ? "登录凭证缺失或已过期，请重新登录"
      : status === 403
        ? "当前账号无权读取该项目的治理清单"
        : status === 404
          ? "目标不存在或不可见（同形 404，不区分无权与缺失）"
          : status === 400
            ? "列表游标已失效或请求参数不合法，请重新加载。"
            : status === 422
              ? "治理筛选参数不合法，请调整筛选条件。"
              : `治理清单读取失败（HTTP ${status}）`;
  const error = new Error(message) as GovernanceServiceError;
  error.status = status;
  error.code = problem.code;
  error.url = url;
  return error;
}

function governanceQueryString(query: GovernanceQuery): string {
  const params = new URLSearchParams();
  if (query.issueType && query.issueType.length > 0) {
    params.set("issueType", [...new Set(query.issueType)].sort().join(","));
  }
  if (query.spaceId) params.set("spaceId", query.spaceId);
  if (query.ownerUserId) params.set("ownerUserId", query.ownerUserId);
  if (query.editorialState) params.set("editorialState", query.editorialState);
  if (query.sort) params.set("sort", query.sort);
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.limit) params.set("limit", String(query.limit));
  const value = params.toString();
  return value ? `?${value}` : "";
}

export class HttpGovernanceService implements GovernanceService {
  readonly demo = false;
  private readonly baseUrl: string;
  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  async list(
    projectId: string,
    query: GovernanceQuery = {},
  ): Promise<CoreProjectGovernance> {
    const url = `${this.baseUrl}/projects/${encodeURIComponent(projectId)}/governance${governanceQueryString(query)}`;
    const response = await apiFetch(url, {
      headers: { Accept: "application/json" },
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      throw governanceHttpError(response.status, body, url);
    }
    return body as CoreProjectGovernance;
  }

  async getHealth(documentId: string): Promise<DocumentHealth> {
    const url = `${this.baseUrl}/documents/${encodeURIComponent(documentId)}/health`;
    const response = await apiFetch(url, {
      headers: { Accept: "application/json" },
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      throw governanceHttpError(response.status, body, url);
    }
    return body as DocumentHealth;
  }
}

export class FixtureGovernanceService implements GovernanceService {
  readonly demo = true;
  private readonly scenario: string;
  constructor(scenario = "") {
    this.scenario = scenario;
  }

  async list(
    projectId: string,
    query: GovernanceQuery = {},
  ): Promise<CoreProjectGovernance> {
    if (this.scenario === "loading") return new Promise(() => {});
    if (this.scenario === "error") {
      throw governanceHttpError(
        503,
        { code: "SERVICE_UNAVAILABLE" },
        "fixture",
      );
    }
    return fixtureGovernance(projectId, query, this.scenario);
  }

  async getHealth(documentId: string): Promise<DocumentHealth> {
    if (this.scenario === "health-loading") return new Promise(() => {});
    return fixtureGovernanceHealth(documentId, this.scenario);
  }
}
