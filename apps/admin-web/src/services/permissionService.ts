import type { components } from "@docfabric/core-client";
import type { SourceScope } from "../fixtures/services/permissionServiceFixture.ts";
import type { Tagged } from "./editorService.ts";
import { requestJson } from "./http.ts";

export type CorePermissionView = components["schemas"]["PermissionView"];
export type CorePermissionSource = components["schemas"]["PermissionSource"];
export type CorePermissionUpdate = components["schemas"]["PermissionUpdate"];
export type CoreEffectivePermissionExplanation =
  components["schemas"]["EffectivePermissionExplanation"];
export type CoreEffectivePermissionSource =
  components["schemas"]["EffectivePermissionSource"];
export type EffectivePermissionBlockedReason = NonNullable<
  CoreEffectivePermissionExplanation["blockedReason"]
>;
export type PermissionAction = components["schemas"]["PermissionAction"];
export type PermissionRole = components["schemas"]["PermissionRole"];
export type PermissionMode = CorePermissionView["mode"];

export const MATRIX_ROLES: PermissionRole[] = [
  "administrator",
  "reviewer",
  "editor",
  "viewer",
];

/** Mirrors SQL core_role_rank: reviewer outranks editor. */
export const ROLE_RANK: Record<PermissionRole, number> = {
  viewer: 1,
  editor: 2,
  reviewer: 3,
  administrator: 4,
};

export function higherRole(
  a: PermissionRole | null,
  b: PermissionRole | null,
): PermissionRole | null {
  if (!a) return b;
  if (!b) return a;
  return ROLE_RANK[a] >= ROLE_RANK[b] ? a : b;
}

export function roleLabel(role: PermissionRole): string {
  if (role === "administrator") return "项目管理员";
  if (role === "reviewer") return "审核者";
  if (role === "editor") return "编辑者";
  return "查看者";
}

export function actionLabel(action: PermissionAction): string {
  switch (action) {
    case "read":
      return "阅读";
    case "edit":
      return "编辑";
    case "submit_review":
      return "提审";
    case "approve":
      return "批准";
    case "manage_permissions":
      return "管理权限";
    case "manage_project":
      return "管理项目";
    case "build":
      return "构建";
    case "activate":
      return "激活";
    case "rollback":
      return "回滚";
  }
}

export function modeLabel(mode: PermissionMode): string {
  if (mode === "restricted") return "受限访问 (Restricted)";
  if (mode === "custom") return "自定义权限 (Custom)";
  return "继承 (Inherit)";
}

export function sourceExplanation(source: CorePermissionSource): string {
  if (source.teamId)
    return `团队授权（${source.teamName ?? source.teamId}）${
      source.inherited ? " · 继承" : ""
    }`;
  const kind =
    source.scope === "project"
      ? "项目角色"
      : source.scope === "space"
        ? "空间直接授权"
        : "文档直接授权";
  return source.inherited ? `${kind}（继承）` : `${kind}（直接）`;
}

export function explainSourceLabel(
  source: CoreEffectivePermissionSource,
): string {
  if (source.kind === "organization") return "组织准入";
  if (source.kind === "team")
    return `团队继承（${source.teamName ?? source.teamId ?? ""}）`;
  if (source.scope === "space") return "空间直接授予";
  if (source.scope === "document") return "文档直接授予";
  return "项目直接授予";
}

export function blockedReasonLabel(
  reason: EffectivePermissionBlockedReason,
): string {
  switch (reason) {
    case "NO_PROJECT_ACCESS":
      return "组织成员，但没有任何项目角色或团队授权。";
    case "SPACE_RESTRICTED":
      return "该空间为受限访问，项目角色不会自动进入；需要空间直接或团队授权。";
    case "DOCUMENT_CUSTOM":
      return "该文档为自定义权限，项目/空间角色不会自动进入；需要文档直接授权。";
    case "NOT_ORGANIZATION_MEMBER":
      return "该用户不是当前组织成员，没有任何准入。";
  }
}

// --------------------------------------------------------------------------
// problem+json mapping (status + code → operator-readable Chinese text)
// --------------------------------------------------------------------------

interface ProblemBody {
  code?: string;
  errors?: { pointer?: string; code?: string }[];
}

/** Attaches status/contract code/body so views can branch precisely. */
export function permissionHttpError(
  status: number,
  body: unknown,
  url: string,
  message?: string,
): Error {
  const problem = (body ?? {}) as ProblemBody;
  const err = new Error(message ?? describePermissionProblem(status, problem));
  (err as Error & { status: number }).status = status;
  (err as Error & { code?: string }).code = problem.code;
  (err as Error & { body: unknown }).body = body;
  (err as Error & { url?: string }).url = url;
  return err;
}

export function describePermissionProblem(
  status: number,
  problem: ProblemBody,
): string {
  const pointer = problem.errors?.[0]?.pointer ?? "";
  switch (problem.code) {
    case "LAST_ADMINISTRATOR":
      return "最后一名合资格项目管理员不可移除或降级：请先在其他成员身上授予管理员角色，再调整当前管理员。";
    case "ARCHIVED":
      return "目标已归档冻结：归档的项目/空间拒绝权限写操作，读取保持有效。";
    case "MEMBERSHIP_EXISTS":
      return "该身份已经是组织成员，无需重复添加；请直接调整角色。";
    case "RESOURCE_CONFLICT":
      return "权限表示已被并发修改（ETag 不一致），已加载最新数据，请核对后重试。";
    case "PRECONDITION_REQUIRED":
      return "缺少 If-Match 前置条件，无法安全提交。";
    case "FORBIDDEN":
      return "服务器拒绝：当前主体在该作用域不具备所需动作（403）。";
    case "NOT_FOUND":
      return "目标不存在或不可见（同形 404，不区分无权与缺失）。";
    case "VALIDATION_FAILED":
      if (pointer === "/userId")
        return "目标用户无效：必须是该作用域的准入成员（项目范围要求组织成员身份；空间/文档范围还要求项目成员身份）。";
      if (pointer === "/role")
        return "角色无效：必须是四类默认角色之一或 null（移除直接授权）。";
      if (pointer === "/mode")
        return "访问模式无效：项目范围不可更改；空间仅 inherit/restricted；文档仅 inherit/custom。";
      if (pointer === "/action") return "动作名称无效。";
      return "输入校验失败，请检查各字段。";
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

// --------------------------------------------------------------------------
// Service contract
// --------------------------------------------------------------------------

export interface PermissionScopeQuery {
  spaceId?: string;
  documentId?: string;
}

export interface PermissionService {
  readonly demo: boolean;
  getPermissions(
    projectId: string,
    query?: PermissionScopeQuery & { action?: string },
    signal?: AbortSignal,
  ): Promise<Tagged<CorePermissionView>>;
  updatePermissions(
    projectId: string,
    input: CorePermissionUpdate,
    etag: string,
    query?: PermissionScopeQuery,
    signal?: AbortSignal,
  ): Promise<Tagged<CorePermissionView>>;
  /**
   * Explain another member's effective permission sources. The response is
   * always server-derived; the UI must not synthesize or widen it.
   */
  explainPermissions(
    projectId: string,
    userId: string,
    query?: PermissionScopeQuery,
    signal?: AbortSignal,
  ): Promise<CoreEffectivePermissionExplanation>;
}

// --------------------------------------------------------------------------
// HTTP Implementation against the formal OpenAPI 0.11.0 contract
// --------------------------------------------------------------------------

export class HttpPermissionService implements PermissionService {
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
      errorFactory: permissionHttpError,
    });
    return { data, headers };
  }

  private queryString(
    query: PermissionScopeQuery & { action?: string },
  ): string {
    const params = new URLSearchParams();
    if (query.spaceId) params.set("spaceId", query.spaceId);
    if (query.documentId) params.set("documentId", query.documentId);
    if (query.action) params.set("action", query.action);
    const value = params.toString();
    return value ? `?${value}` : "";
  }

  async getPermissions(
    projectId: string,
    query: PermissionScopeQuery & { action?: string } = {},
    signal?: AbortSignal,
  ): Promise<Tagged<CorePermissionView>> {
    const { data, headers } = await this.request<CorePermissionView>(
      `/projects/${projectId}/permissions${this.queryString(query)}`,
      { signal },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async updatePermissions(
    projectId: string,
    input: CorePermissionUpdate,
    etag: string,
    query: PermissionScopeQuery = {},
    signal?: AbortSignal,
  ): Promise<Tagged<CorePermissionView>> {
    const { data, headers } = await this.request<CorePermissionView>(
      `/projects/${projectId}/permissions${this.queryString(query)}`,
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
        signal,
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async explainPermissions(
    projectId: string,
    userId: string,
    query: PermissionScopeQuery = {},
    signal?: AbortSignal,
  ): Promise<CoreEffectivePermissionExplanation> {
    const params = new URLSearchParams();
    params.set("userId", userId);
    if (query.spaceId) params.set("spaceId", query.spaceId);
    if (query.documentId) params.set("documentId", query.documentId);
    const { data } = await this.request<CoreEffectivePermissionExplanation>(
      `/projects/${projectId}/permissions/explain?${params.toString()}`,
      { signal },
    );
    return data;
  }
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixturePermissionService,
  SourceScope,
  FixtureDocument,
  FixtureSpace,
  FixturePermissionsOptions,
  FixtureTeam,
} from "../fixtures/services/permissionServiceFixture.ts";

// P8-T021: shared helper used by both the HTTP implementation and the demo
// fixture; exported so the dynamic fixture module can import it.
export function modeChoicesForScope(scope: SourceScope): PermissionMode[] {
  if (scope === "space") return ["inherit", "restricted"];
  if (scope === "document") return ["inherit", "custom"];
  return [];
}

export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function scopeKind(query: PermissionScopeQuery): SourceScope {
  if (query.documentId) return "document";
  if (query.spaceId) return "space";
  return "project";
}

export const MATRIX_ACTIONS: PermissionAction[] = [
  "read",
  "edit",
  "submit_review",
  "approve",
  "manage_permissions",
  "manage_project",
  "build",
  "activate",
  "rollback",
];

export const ADMIN_ONLY_ACTIONS: PermissionAction[] = [
  "manage_project",
  "build",
  "activate",
  "rollback",
];

export function actionsForRole(role: PermissionRole): PermissionAction[] {
  return role === "administrator"
    ? [...BASE_ACTIONS.administrator, ...ADMIN_ONLY_ACTIONS]
    : [...BASE_ACTIONS[role]];
}

// P8-T021: shared helper used by both the HTTP implementation and the demo
// fixture; exported so the dynamic fixture module can import it.
export const BASE_ACTIONS: Record<PermissionRole, PermissionAction[]> = {
  administrator: [
    "read",
    "edit",
    "submit_review",
    "approve",
    "manage_permissions",
  ],
  reviewer: ["read", "edit", "submit_review", "approve"],
  editor: ["read", "edit", "submit_review"],
  viewer: ["read"],
};
