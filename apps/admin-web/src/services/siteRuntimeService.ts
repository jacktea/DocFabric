import { randomId } from "../utils/randomId.ts";
import { createCoreClient, type components } from "@docfabric/core-client";
import { apiFetch, DEFAULT_API_BASE_URL } from "./http.ts";

/**
 * Organization-level SiteRuntime console service (P3-T023 / ADR-053).
 *
 * The formal OpenAPI 0.72.0 contract is the only write path: list/get/create/
 * update/health-check all go through `@docfabric/core-client`, the console
 * session cookie is the only credential, and the browser never talks to a
 * runtime's `internalUrl`. Health probes are executed by Core (SSRF checked),
 * so this service can only ask Core for a result.
 *
 * Strong ETags are mandatory for updates: the list representation carries no
 * ETag, so an editor must read one runtime through `get` first and send the
 * exact quoted digest as `If-Match`. A 412 keeps the caller's draft untouched;
 * the view layer decides how to disclose and reload. `internalUrl` is masked by
 * Core for non-administrators; the client masks it again defensively.
 */

export type SiteRuntime = components["schemas"]["SiteRuntime"];
export type SiteRuntimeList = components["schemas"]["SiteRuntimeList"];
export type CreateSiteRuntime = components["schemas"]["CreateSiteRuntime"];
export type UpdateSiteRuntime = components["schemas"]["UpdateSiteRuntime"];
export type SiteRuntimeHealthResult =
  components["schemas"]["SiteRuntimeHealthResult"];
export type SiteRuntimeKind = components["schemas"]["SiteRuntimeKind"];
export type SiteRuntimeRoutingMode =
  components["schemas"]["SiteRuntimeRoutingMode"];
export type SiteRuntimeState = components["schemas"]["SiteRuntimeState"];

type RuntimeProblem = components["schemas"]["Problem"] &
  Partial<Pick<components["schemas"]["InvalidProblem"], "errors">>;

export interface TaggedSiteRuntime {
  runtime: SiteRuntime;
  etag: string;
}

export class SiteRuntimeError extends Error {
  readonly status: number;
  readonly problem: RuntimeProblem | undefined;

  constructor(status: number, problem: RuntimeProblem | undefined) {
    super(`Site runtime request failed (${status})`);
    this.name = "SiteRuntimeError";
    this.status = status;
    this.problem = problem;
  }

  get code(): string | undefined {
    return this.problem?.code;
  }
}

const collectionRoute = "/organizations/{organizationId}/site-runtimes";
const itemRoute = "/organizations/{organizationId}/site-runtimes/{runtimeId}";
const healthRoute =
  "/organizations/{organizationId}/site-runtimes/{runtimeId}/health-check";

type CoreClient = ReturnType<typeof createCoreClient>;

/** One strong ETag: no weak tag, wildcard or ETag list. */
export function isStrongETag(value: string | null): value is string {
  return Boolean(value && /^"[^"]*"$/.test(value));
}

function httpProblem(error: unknown): RuntimeProblem | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as { code?: unknown };
  return typeof candidate.code === "string"
    ? (error as RuntimeProblem)
    : undefined;
}

function tagged(
  organizationId: string,
  runtime: SiteRuntime | undefined,
  error: unknown,
  response: Response,
): TaggedSiteRuntime {
  if (!response.ok)
    throw new SiteRuntimeError(response.status, httpProblem(error));
  const etag = response.headers.get("ETag");
  if (
    !runtime ||
    runtime.organizationId !== organizationId ||
    typeof runtime.runtimeId !== "string" ||
    !isStrongETag(etag)
  ) {
    throw new Error("Invalid SiteRuntime response");
  }
  return { runtime, etag };
}

export interface SiteRuntimeService {
  readonly demo: boolean;
  list(organizationId: string, signal?: AbortSignal): Promise<SiteRuntimeList>;
  get(
    organizationId: string,
    runtimeId: string,
    signal?: AbortSignal,
  ): Promise<TaggedSiteRuntime>;
  create(
    organizationId: string,
    input: CreateSiteRuntime,
    signal?: AbortSignal,
  ): Promise<TaggedSiteRuntime>;
  update(
    organizationId: string,
    runtimeId: string,
    etag: string,
    input: UpdateSiteRuntime,
    signal?: AbortSignal,
  ): Promise<TaggedSiteRuntime>;
  checkHealth(
    organizationId: string,
    runtimeId: string,
    signal?: AbortSignal,
  ): Promise<SiteRuntimeHealthResult>;
}

/** Real Core path: list/get/create/update/health-check against OpenAPI 0.72.0. */
export class HttpSiteRuntimeService implements SiteRuntimeService {
  readonly demo = false;
  private readonly client: CoreClient;

  constructor(baseUrl = DEFAULT_API_BASE_URL) {
    this.client = createCoreClient({
      baseUrl,
      fetch: (request) => apiFetch(request),
    });
  }

  async list(
    organizationId: string,
    signal?: AbortSignal,
  ): Promise<SiteRuntimeList> {
    const { data, error, response } = await this.client.GET(collectionRoute, {
      params: { path: { organizationId } },
      signal,
    });
    if (!response.ok)
      throw new SiteRuntimeError(response.status, httpProblem(error));
    if (!data || data.organizationId !== organizationId || !data.items)
      throw new Error("Invalid SiteRuntime list response");
    return data;
  }

  async get(
    organizationId: string,
    runtimeId: string,
    signal?: AbortSignal,
  ): Promise<TaggedSiteRuntime> {
    const { data, error, response } = await this.client.GET(itemRoute, {
      params: { path: { organizationId, runtimeId } },
      signal,
    });
    return tagged(organizationId, data, error, response);
  }

  async create(
    organizationId: string,
    input: CreateSiteRuntime,
    signal?: AbortSignal,
  ): Promise<TaggedSiteRuntime> {
    const { data, error, response } = await this.client.POST(collectionRoute, {
      params: {
        path: { organizationId },
        header: { "Idempotency-Key": idempotencyKey() },
      },
      body: input,
      signal,
    });
    return tagged(organizationId, data, error, response);
  }

  async update(
    organizationId: string,
    runtimeId: string,
    etag: string,
    input: UpdateSiteRuntime,
    signal?: AbortSignal,
  ): Promise<TaggedSiteRuntime> {
    const { data, error, response } = await this.client.PATCH(itemRoute, {
      params: {
        path: { organizationId, runtimeId },
        header: { "If-Match": etag },
      },
      body: input,
      signal,
    });
    return tagged(organizationId, data, error, response);
  }

  async checkHealth(
    organizationId: string,
    runtimeId: string,
    signal?: AbortSignal,
  ): Promise<SiteRuntimeHealthResult> {
    const { data, error, response } = await this.client.POST(healthRoute, {
      params: { path: { organizationId, runtimeId } },
      signal,
    });
    if (!response.ok)
      throw new SiteRuntimeError(response.status, httpProblem(error));
    if (!data || data.organizationId !== organizationId)
      throw new Error("Invalid SiteRuntime health response");
    return data;
  }
}

function idempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return randomId();
  }
  return `site-runtime-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Defensive mask: non-administrators never see the internal topology address. */
export function maskSiteRuntimeForViewer(
  runtime: SiteRuntime,
  canManage: boolean,
): SiteRuntime {
  return canManage ? { ...runtime } : { ...runtime, internalUrl: null };
}

export function visibleInternalUrl(
  runtime: SiteRuntime,
  canManage: boolean,
): string | null {
  return canManage ? (runtime.internalUrl ?? null) : null;
}

/* ------------------------------------------------------------------------- */
/* Draft validation and problem copy                                          */
/* ------------------------------------------------------------------------- */

export interface SiteRuntimeDraft {
  name: string;
  kind: SiteRuntimeKind;
  publicBaseUrl: string;
  routingMode: SiteRuntimeRoutingMode;
  internalUrl: string;
  isDefault: boolean;
  state: SiteRuntimeState;
}

export type SiteRuntimeDraftField = keyof SiteRuntimeDraft;
export type SiteRuntimeDraftErrors = Partial<
  Record<SiteRuntimeDraftField, string>
>;

export function runtimeDraftFrom(runtime: SiteRuntime): SiteRuntimeDraft {
  return {
    name: runtime.name,
    kind: runtime.kind,
    publicBaseUrl: runtime.publicBaseUrl,
    routingMode: runtime.routingMode,
    internalUrl: runtime.internalUrl ?? "",
    isDefault: runtime.isDefault,
    state: runtime.state,
  };
}

const HOST_PATTERN = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;
const BASE_PATH_PATTERN = /^(|(?:\/[A-Za-z0-9_-]+)+)$/;

// A pasted URL commonly carries an invisible tail: a plain space, an
// ideographic space from a CJK IME, a non-breaking space from a chat client, a
// zero-width space, or a BOM. `URL` parsing keeps those, and Core rejects them
// as "whitespace or control character", so the field looked valid on screen yet
// could never be submitted. Strip them at the edges before validating.
const URL_EDGE_INVISIBLE = /^[\s\u200b-\u200d]+|[\s\u200b-\u200d]+$/g;
// Interior invisible characters cannot be fixed by trimming; they are rejected
// with their own message so the user knows to retype the address.
const URL_INNER_INVISIBLE =
  /[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/;

/** Trim the invisible characters a copy/paste or IME leaves around a URL. */
export function canonicalizeRuntimeUrlInput(raw: string): string {
  return raw.replace(URL_EDGE_INVISIBLE, "");
}

/**
 * Mirror backend/internal/core/site_runtimes.go URL normalization so a client
 * mistake is caught before a write. The server remains authoritative.
 */
export function normalizeSiteRuntimeUrl(raw: string): string | null {
  const value = canonicalizeRuntimeUrlInput(raw);
  if (!value || value.length > 2048) return null;
  if (URL_INNER_INVISIBLE.test(value)) return null;
  if (value.includes("?") || value.includes("#")) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (!parsed.hostname) return null;
  if (parsed.port && (Number(parsed.port) < 1 || Number(parsed.port) > 65535))
    return null;
  return value.replace(/\/+$/, "");
}

/** Why a URL was rejected, in the words the user needs to fix it. */
function urlShapeProblem(raw: string, noun: string): string | null {
  const value = canonicalizeRuntimeUrlInput(raw);
  if (!value) return `请填写${noun}。`;
  if (value.length > 2048) return `${noun}过长（不超过 2048 个字符）。`;
  if (URL_INNER_INVISIBLE.test(value))
    return `${noun}中间不能包含空格或不可见字符，请重新输入。`;
  if (value.includes("?") || value.includes("#"))
    return `${noun}不能包含查询串（?）或片段（#）。`;
  if (!/^https?:\/\//i.test(value))
    return `${noun}必须以 http:// 或 https:// 开头。`;
  return null;
}

export function publicBaseUrlError(
  raw: string,
  routingMode: SiteRuntimeRoutingMode,
): string | null {
  const shapeProblem = urlShapeProblem(raw, "对外访问基址");
  if (shapeProblem) return shapeProblem;
  const normalized = normalizeSiteRuntimeUrl(raw);
  if (!normalized)
    return "对外访问基址不是合法的 http/https 地址（不得包含凭据、查询串或片段，端口须在 1–65535）。";
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return "对外访问基址不是合法的 http/https 地址。";
  }
  if (!HOST_PATTERN.test(parsed.host))
    return "基址主机名只能包含小写字母、数字、点和连字符。";
  const basePath = parsed.pathname.replace(/\/+$/, "");
  if (routingMode === "subdomain" && basePath !== "")
    return "子域名模式不允许对外基址包含路径前缀。";
  if (!BASE_PATH_PATTERN.test(basePath))
    return "基址路径只能是 /segment 形式，且仅含字母、数字、下划线和连字符。";
  return null;
}

export function internalUrlError(raw: string): string | null {
  const value = canonicalizeRuntimeUrlInput(raw);
  if (!value) return null;
  const shapeProblem = urlShapeProblem(value, "内网探活地址");
  if (shapeProblem) return shapeProblem;
  return normalizeSiteRuntimeUrl(value)
    ? null
    : "内网探活地址不是合法的 http/https 地址（不得包含凭据、查询串或片段）。";
}

export function runtimeDraftErrors(
  draft: SiteRuntimeDraft,
  mode: "create" | "edit",
): SiteRuntimeDraftErrors {
  const fields: SiteRuntimeDraftErrors = {};
  const name = draft.name.trim();
  if (!name || [...draft.name].length > 200 || draft.name.includes("\0"))
    fields.name = "请输入 1～200 个字符的运行时名称。";
  const baseUrlProblem = publicBaseUrlError(
    draft.publicBaseUrl,
    draft.routingMode,
  );
  if (baseUrlProblem) fields.publicBaseUrl = baseUrlProblem;
  if (draft.kind === "external_static") {
    if (canonicalizeRuntimeUrlInput(draft.internalUrl))
      fields.internalUrl = "外部静态运行时不使用内网地址，请留空。";
  } else {
    const internalProblem = internalUrlError(draft.internalUrl);
    if (internalProblem) fields.internalUrl = internalProblem;
  }
  if (draft.state === "disabled" && draft.isDefault)
    fields.isDefault = "停用的运行时不可是组织默认；请先取消默认设置。";
  if (mode === "create" && draft.isDefault && draft.state !== "active")
    fields.isDefault = "新建组织默认运行时必须处于活跃状态。";
  return fields;
}

export function createBodyFromDraft(
  draft: SiteRuntimeDraft,
): CreateSiteRuntime {
  const body: CreateSiteRuntime = {
    name: draft.name.trim(),
    kind: draft.kind,
    publicBaseUrl:
      normalizeSiteRuntimeUrl(draft.publicBaseUrl) ??
      canonicalizeRuntimeUrlInput(draft.publicBaseUrl),
    routingMode: draft.routingMode,
    isDefault: draft.isDefault,
  };
  const internal = canonicalizeRuntimeUrlInput(draft.internalUrl);
  if (draft.kind === "managed_multi_site" && internal)
    body.internalUrl = normalizeSiteRuntimeUrl(internal) ?? internal;
  return body;
}

/** UpdateSiteRuntime has no `kind` (a runtime cannot change type) and only sends changes. */
export function updateBodyFromDraft(
  draft: SiteRuntimeDraft,
  basis: SiteRuntime,
): UpdateSiteRuntime {
  const body: UpdateSiteRuntime = {};
  const publicBaseUrl =
    normalizeSiteRuntimeUrl(draft.publicBaseUrl) ??
    canonicalizeRuntimeUrlInput(draft.publicBaseUrl);
  if (draft.name.trim() !== basis.name) body.name = draft.name.trim();
  if (publicBaseUrl !== basis.publicBaseUrl) body.publicBaseUrl = publicBaseUrl;
  if (draft.routingMode !== basis.routingMode)
    body.routingMode = draft.routingMode;
  const internal =
    draft.kind === "external_static"
      ? ""
      : canonicalizeRuntimeUrlInput(draft.internalUrl);
  if (internal !== (basis.internalUrl ?? ""))
    body.internalUrl = (normalizeSiteRuntimeUrl(internal) ?? internal) || null;
  if (draft.isDefault !== basis.isDefault) body.isDefault = draft.isDefault;
  if (draft.state !== basis.state) body.state = draft.state;
  return body;
}

export function describeSiteRuntimeProblem(
  status: number,
  code?: string,
  pointer?: string,
): string {
  switch (code) {
    case "DEFAULT_RUNTIME_REQUIRED":
      return "仍有托管站点依赖此运行时。请先将其他运行时设为组织默认，或确认不再需要它，再停用或取消默认。";
    case "FORBIDDEN":
      return "服务器拒绝：只有组织管理员可以维护站点渲染器（403）。";
    case "UNAUTHENTICATED":
      return "登录已失效，请重新登录（401）。";
    case "NOT_FOUND":
      return "运行时或组织不可见（同形 404）。";
    case "RESOURCE_CONFLICT":
      return "运行时已被其他人修改。本地输入已保留，请核对最新版本后再重载。";
    case "PRECONDITION_REQUIRED":
      return "缺少运行时版本前置条件，无法安全提交。";
    case "VALIDATION_FAILED":
      if (pointer === "/publicBaseUrl")
        return "对外基址不合法：仅支持 http/https 原点，子域名模式不能带路径前缀。";
      if (pointer === "/internalUrl")
        return "内网地址未通过校验（协议、凭据、查询串与 SSRF 策略由 Core 判定）。";
      if (pointer === "/name") return "请输入 1～200 个字符的运行时名称。";
      if (pointer === "/routingMode")
        return "路由模式无效，请选择路径或子域名模式。";
      if (pointer === "/isDefault")
        return "默认运行时设置无效：停用或外部静态运行时不能作为组织默认。";
      if (pointer === "/state") return "状态无效，只能是活跃或停用。";
      return "输入校验失败，请检查各字段。";
    default:
      break;
  }
  switch (status) {
    case 401:
      return "登录已失效，请重新登录。";
    case 403:
      return "当前账号没有此操作权限。";
    case 404:
      return "运行时不可用。";
    case 409:
      return "运行时状态冲突，未执行任何修改。请查看最新列表后重试。";
    case 412:
      return "运行时已被其他人修改。本地输入已保留，请查看最新版本后重载。";
    case 422:
      return "服务器未接受这些输入，请检查标出的字段。";
    case 428:
      return "缺少运行时版本前置条件，无法安全提交。";
    default:
      return `请求失败（HTTP ${status}）。`;
  }
}

export function runtimeFieldErrorsFromProblem(
  problem: RuntimeProblem | undefined,
): SiteRuntimeDraftErrors {
  const fields: SiteRuntimeDraftErrors = {};
  for (const issue of problem?.errors ?? []) {
    const pointer = issue?.pointer ?? "";
    const message = describeSiteRuntimeProblem(422, problem?.code, pointer);
    if (pointer === "/name") fields.name = message;
    if (pointer === "/publicBaseUrl") fields.publicBaseUrl = message;
    if (pointer === "/routingMode") fields.routingMode = message;
    if (pointer === "/internalUrl") fields.internalUrl = message;
    if (pointer === "/isDefault") fields.isDefault = message;
    if (pointer === "/state") fields.state = message;
  }
  return fields;
}

/* ------------------------------------------------------------------------- */
/* Health summary (view-only, no browser networking)                          */
/* ------------------------------------------------------------------------- */

export type RuntimeHealthTone =
  "healthy" | "unhealthy" | "external" | "pending" | "unchecked";

export interface RuntimeHealthSummary {
  tone: RuntimeHealthTone;
  label: string;
  detail: string;
}

export function describeRuntimeHealth(
  result: SiteRuntimeHealthResult | "pending" | null | undefined,
): RuntimeHealthSummary {
  if (result === "pending")
    return {
      tone: "pending",
      label: "正在探活…",
      detail: "等待 Core 返回诊断结果。",
    };
  if (!result)
    return {
      tone: "unchecked",
      label: "尚未检测",
      detail: "运行「测试连通性」由 Core 服务端探活。",
    };
  switch (result.status) {
    case "healthy": {
      const latency =
        result.latencyMs === null ? "" : ` · ${result.latencyMs} ms`;
      const build = [result.rendererMode, result.version]
        .filter(Boolean)
        .join(" / ");
      return {
        tone: "healthy",
        label: `在线${latency}`,
        detail: build ? `渲染器 ${build}` : "Core 已完成 /_healthz 探活。",
      };
    }
    case "unhealthy":
      return {
        tone: "unhealthy",
        label: "不可达",
        detail: result.diagnosticCode
          ? `诊断码 ${result.diagnosticCode}`
          : "Core 未返回诊断码。",
      };
    case "external":
      return {
        tone: "external",
        label: "外部静态",
        detail: "外部静态运行时不需要 Core 探活。",
      };
    default:
      return {
        tone: "unhealthy",
        label: "不可达",
        detail: "Core 返回了未知的探活状态。",
      };
  }
}

/** Managed runtime deployment template; shared by every hosted Site. */
export const MANAGED_RENDERER_ENV = [
  "DOCFABRIC_CORE_URL=http://127.0.0.1:8080/api/v1",
  "DOCFABRIC_RENDERER_SECRET=<与 Core DOCFABRIC_RENDERER_SECRET 相同的共享密钥>",
].join("\n");

/* ------------------------------------------------------------------------- */
/* Offline fixture/demo service                                               */
/* ------------------------------------------------------------------------- */

/** Shared offline runtime rows: the runtime console, the slug preview and the
 * entrypoint fixture all read the same deployment shape in `?demo=fixture`. */
export const FIXTURE_SITE_RUNTIMES: SiteRuntime[] = [
  {
    runtimeId: "rt-fixture-default",
    organizationId: "org-1",
    name: "默认托管渲染器",
    kind: "managed_multi_site",
    publicBaseUrl: "http://localhost:4321",
    routingMode: "path",
    internalUrl: "http://127.0.0.1:4321",
    isDefault: true,
    state: "active",
    siteCount: 2,
    createdAt: "2026-11-19T08:00:00Z",
    updatedAt: "2026-11-20T02:30:00Z",
  },
  {
    runtimeId: "rt-fixture-static",
    organizationId: "org-1",
    name: "外部静态站点 CDN",
    kind: "external_static",
    publicBaseUrl: "https://docs.example.com",
    routingMode: "path",
    internalUrl: null,
    isDefault: false,
    state: "active",
    siteCount: 1,
    createdAt: "2026-11-20T03:00:00Z",
    updatedAt: "2026-11-20T03:00:00Z",
  },
];

interface FixtureRuntimeRow {
  runtime: SiteRuntime;
  version: number;
}

export interface FixtureSiteRuntimeOptions {
  organizationId?: string;
  runtimes?: SiteRuntime[];
  /** Demo the non-administrator read-only mask (403 writes, internalUrl null). */
  readOnly?: boolean;
}

/**
 * Offline mirror of backend/internal/core/site_runtimes.go for `?demo=fixture`.
 * It keeps the same authority boundaries (admin-only writes, internalUrl mask,
 * strong ETag 412, DEFAULT_RUNTIME_REQUIRED) so the UI can be exercised without
 * claiming a real Core integration. It is never the default service.
 */
export class FixtureSiteRuntimeService implements SiteRuntimeService {
  readonly demo = true;
  private organizationId: string;
  private readOnly: boolean;
  private rows: Map<string, FixtureRuntimeRow>;
  private sequence = 1;

  constructor(options: FixtureSiteRuntimeOptions = {}) {
    this.organizationId = options.organizationId ?? "org-1";
    this.readOnly = options.readOnly ?? false;
    this.rows = new Map(
      (options.runtimes ?? FIXTURE_SITE_RUNTIMES).map((runtime) => [
        runtime.runtimeId,
        { runtime: structuredClone(runtime), version: 1 },
      ]),
    );
  }

  private fail(status: number, problem?: RuntimeProblem): never {
    throw new SiteRuntimeError(status, problem);
  }

  private requireOrganization(organizationId: string) {
    if (organizationId !== this.organizationId)
      this.fail(404, {
        type: "urn:docfabric:problem:not-found",
        title: "Not found",
        status: 404,
        code: "NOT_FOUND",
        traceId: "fixture",
      });
  }

  private requireAdministrator() {
    if (this.readOnly)
      this.fail(403, {
        type: "urn:docfabric:problem:forbidden",
        title: "Forbidden",
        status: 403,
        code: "FORBIDDEN",
        traceId: "fixture",
      });
  }

  private etag(row: FixtureRuntimeRow): string {
    return `"rt-fixture-${row.runtime.runtimeId}-${row.version}"`;
  }

  private view(runtime: SiteRuntime): SiteRuntime {
    return maskSiteRuntimeForViewer(runtime, !this.readOnly);
  }

  private requireRow(runtimeId: string): FixtureRuntimeRow {
    const row = this.rows.get(runtimeId);
    if (!row) this.fail(404, undefined);
    return row;
  }

  private invalid(pointer: string): never {
    this.fail(422, {
      type: "urn:docfabric:problem:validation-failed",
      title: "Invalid input",
      status: 422,
      code: "VALIDATION_FAILED",
      traceId: "fixture",
      errors: [{ pointer, code: "invalid" }],
    });
  }

  async list(organizationId: string): Promise<SiteRuntimeList> {
    this.requireOrganization(organizationId);
    const items = [...this.rows.values()]
      .map((row) => row.runtime)
      .sort((a, b) =>
        a.isDefault === b.isDefault
          ? a.createdAt.localeCompare(b.createdAt)
          : a.isDefault
            ? -1
            : 1,
      )
      .map((runtime) => this.view(runtime));
    return { organizationId, items };
  }

  async get(
    organizationId: string,
    runtimeId: string,
  ): Promise<TaggedSiteRuntime> {
    this.requireOrganization(organizationId);
    const row = this.requireRow(runtimeId);
    return { runtime: this.view(row.runtime), etag: this.etag(row) };
  }

  async create(
    organizationId: string,
    input: CreateSiteRuntime,
  ): Promise<TaggedSiteRuntime> {
    this.requireAdministrator();
    this.requireOrganization(organizationId);
    const draft: SiteRuntimeDraft = {
      name: input.name,
      kind: input.kind,
      publicBaseUrl: input.publicBaseUrl,
      routingMode: input.routingMode ?? "path",
      internalUrl: input.internalUrl ?? "",
      isDefault: input.isDefault ?? false,
      state: "active",
    };
    const errors = runtimeDraftErrors(draft, "create");
    const first = Object.values(errors)[0];
    if (first) {
      const pointer =
        errors.name !== undefined
          ? "/name"
          : errors.publicBaseUrl !== undefined
            ? "/publicBaseUrl"
            : "/internalUrl";
      this.invalid(pointer);
    }
    if (draft.isDefault) {
      for (const row of this.rows.values()) {
        if (row.runtime.isDefault) {
          row.runtime.isDefault = false;
          row.runtime.updatedAt = new Date().toISOString();
          row.version += 1;
        }
      }
    }
    const runtime: SiteRuntime = {
      runtimeId: `rt-fixture-${this.sequence++}`,
      organizationId,
      name: draft.name.trim(),
      kind: draft.kind,
      publicBaseUrl: draft.publicBaseUrl.replace(/\/+$/, ""),
      routingMode: draft.routingMode,
      internalUrl:
        draft.kind === "managed_multi_site" && draft.internalUrl
          ? draft.internalUrl
          : null,
      isDefault: draft.isDefault,
      state: "active",
      siteCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const row: FixtureRuntimeRow = { runtime, version: 1 };
    this.rows.set(runtime.runtimeId, row);
    return { runtime: this.view(runtime), etag: this.etag(row) };
  }

  async update(
    organizationId: string,
    runtimeId: string,
    etag: string,
    input: UpdateSiteRuntime,
  ): Promise<TaggedSiteRuntime> {
    this.requireAdministrator();
    this.requireOrganization(organizationId);
    const row = this.requireRow(runtimeId);
    if (!etag)
      this.fail(428, {
        type: "urn:docfabric:problem:precondition-required",
        title: "Precondition required",
        status: 428,
        code: "PRECONDITION_REQUIRED",
        traceId: "fixture",
      });
    if (etag !== this.etag(row))
      this.fail(412, {
        type: "urn:docfabric:problem:resource-conflict",
        title: "Resource changed",
        status: 412,
        code: "RESOURCE_CONFLICT",
        traceId: "fixture",
      });

    const next = runtimeDraftFrom(row.runtime);
    if (input.name !== undefined) next.name = input.name;
    if (input.publicBaseUrl !== undefined)
      next.publicBaseUrl = input.publicBaseUrl;
    if (input.routingMode !== undefined) next.routingMode = input.routingMode;
    if (input.internalUrl !== undefined)
      next.internalUrl = input.internalUrl ?? "";
    if (input.isDefault !== undefined) next.isDefault = input.isDefault;
    if (input.state !== undefined) next.state = input.state;
    // Mirrors Core: disabling without an explicit isDefault clears the flag
    // before validation, then the DEFAULT_RUNTIME_REQUIRED guard decides.
    if (input.state === "disabled" && input.isDefault === undefined)
      next.isDefault = false;
    const errors = runtimeDraftErrors(next, "edit");
    const first = Object.values(errors)[0];
    if (first) {
      const pointer =
        errors.name !== undefined
          ? "/name"
          : errors.publicBaseUrl !== undefined
            ? "/publicBaseUrl"
            : errors.internalUrl !== undefined
              ? "/internalUrl"
              : errors.isDefault !== undefined
                ? "/isDefault"
                : "/state";
      this.invalid(pointer);
    }

    const current = row.runtime;
    if (
      current.isDefault &&
      current.state === "active" &&
      (!next.isDefault || next.state === "disabled") &&
      current.siteCount > 0
    ) {
      const otherDefault = [...this.rows.values()].some(
        (candidate) =>
          candidate.runtime.runtimeId !== runtimeId &&
          candidate.runtime.isDefault &&
          candidate.runtime.state === "active",
      );
      if (!otherDefault)
        this.fail(409, {
          type: "urn:docfabric:problem:default-runtime-required",
          title: "Default site runtime required",
          status: 409,
          code: "DEFAULT_RUNTIME_REQUIRED",
          traceId: "fixture",
        });
    }
    if (next.isDefault && !current.isDefault) {
      for (const candidate of this.rows.values()) {
        if (
          candidate.runtime.runtimeId !== runtimeId &&
          candidate.runtime.isDefault
        ) {
          candidate.runtime.isDefault = false;
          candidate.runtime.updatedAt = new Date().toISOString();
          candidate.version += 1;
        }
      }
    }

    const changed =
      next.name.trim() !== current.name ||
      next.publicBaseUrl !== current.publicBaseUrl ||
      next.routingMode !== current.routingMode ||
      next.internalUrl !== (current.internalUrl ?? "") ||
      next.isDefault !== current.isDefault ||
      next.state !== current.state;
    if (changed) {
      current.name = next.name.trim();
      current.publicBaseUrl = next.publicBaseUrl.replace(/\/+$/, "");
      current.routingMode = next.routingMode;
      current.internalUrl =
        next.kind === "managed_multi_site" && next.internalUrl
          ? next.internalUrl
          : null;
      current.isDefault = next.isDefault;
      current.state = next.state;
      current.updatedAt = new Date().toISOString();
      row.version += 1;
    }
    return { runtime: this.view(current), etag: this.etag(row) };
  }

  async checkHealth(
    organizationId: string,
    runtimeId: string,
  ): Promise<SiteRuntimeHealthResult> {
    this.requireAdministrator();
    this.requireOrganization(organizationId);
    const row = this.requireRow(runtimeId);
    const checkedAt = new Date().toISOString();
    const base = {
      runtimeId,
      organizationId,
      checkedAt,
      latencyMs: null,
      rendererMode: null,
      version: null,
      diagnosticCode: null,
    };
    if (row.runtime.kind === "external_static")
      return { ...base, status: "external" };
    if (row.runtime.state === "disabled")
      return {
        ...base,
        status: "unhealthy",
        diagnosticCode: "RUNTIME_DISABLED",
      };
    if (!row.runtime.internalUrl)
      return {
        ...base,
        status: "unhealthy",
        diagnosticCode: "INTERNAL_URL_UNCONFIGURED",
      };
    return {
      ...base,
      status: "healthy",
      latencyMs: 12,
      rendererMode: "multi-site",
      version: "0.72.0-fixture",
    };
  }
}
