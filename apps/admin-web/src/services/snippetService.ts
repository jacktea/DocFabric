import { randomId } from "../utils/randomId.ts";
import type { components } from "@docfabric/core-client";
import type { Tagged } from "./editorService.ts";
import {
  hasRetiredAssetIssue,
  requestJson,
  retiredAssetMessage,
} from "./http.ts";

export type CoreSnippet = components["schemas"]["Snippet"];
export type CoreSnippetDraft = components["schemas"]["SnippetDraft"];
export type CoreSnippetRevision = components["schemas"]["SnippetRevision"];
export type CoreSnippetReference = components["schemas"]["SnippetReference"];
export type CoreCreateSnippet = components["schemas"]["CreateSnippet"];
export type CoreSaveSnippetDraft = components["schemas"]["SaveSnippetDraft"];
export type CoreApproveSnippetRevision =
  components["schemas"]["ApproveSnippetRevision"];
export type CoreCreateSnippetRevision = components["schemas"]["CreateRevision"];

export interface SnippetQueryOptions {
  cursor?: string;
  limit?: number;
  /** Server-side literal substring of Snippet ID/name (`q`). */
  search?: string;
  lifecycle?: "active" | "archived" | "all";
  sort?: "id" | "name";
  order?: "asc" | "desc";
  /** Ask Core for referenceCount/latestRevision/approvedRevision/locales. */
  includeCounts?: boolean;
  status?: "all" | "approved" | "draft" | "archived";
  usage?: "all" | "referenced" | "unreferenced";
}

/** Per-Locale display state derived from the approved pointer (ADR-018). */
export interface SnippetDisplayState {
  lifecycle: CoreSnippet["lifecycle"];
  /** Current per-Locale approved pointer; null = no approved revision yet. */
  approvedRevision: number | null;
  /** Highest approved revision number across the Snippet (per-Locale). */
  latestApprovedRevision: number | null;
  /** WorkingCopy body differs from the approved pointer body. */
  draftDirty: boolean;
  /**
   * Display-only derivation: block kinds present in the body, in order of
   * first appearance. Not a stored or selectable classification.
   */
  contentKinds: string[];
  /** true when the per-Locale draft/revision read was refused or unavailable. */
  stateUnavailable?: boolean;
}

export type SnippetUpgradeState =
  | { state: "upgradable"; fromRevision: number; toRevision: number }
  | { state: "current"; revision: number }
  | { state: "frozen"; revision: number; source: "revision" }
  | { state: "unpublished" };

/**
 * Explicit-upgrade classification for one reference occurrence.
 * Frozen (source=revision) occurrences are immutable history and never
 * upgrade; only consumer WorkingCopy occurrences track the latest approved
 * revision. There is no floating "latest" reference: every occurrence pins
 * an exact snippetRevision.
 */
export function snippetUpgradeState(
  reference: CoreSnippetReference,
  display: Pick<SnippetDisplayState, "latestApprovedRevision">,
): SnippetUpgradeState {
  if (reference.source === "revision")
    return {
      state: "frozen",
      revision: reference.snippetRevision,
      source: "revision",
    };
  const latest = display.latestApprovedRevision;
  if (latest === null) return { state: "unpublished" };
  if (reference.snippetRevision >= latest)
    return { state: "current", revision: reference.snippetRevision };
  return {
    state: "upgradable",
    fromRevision: reference.snippetRevision,
    toRevision: latest,
  };
}

export interface SnippetService {
  readonly demo: boolean;
  /**
   * The contract list has no total count and no status/usage query params;
   * false means the view derives filters over the loaded authorized page only.
   */
  readonly capabilities: {
    totalCount: boolean;
    queryFilters: boolean;
    /** `includeCounts=true` returns status/referenceCount/locales in the list. */
    includeCounts: boolean;
  };
  listSnippets(
    projectId: string,
    options?: SnippetQueryOptions,
    signal?: AbortSignal,
  ): Promise<{
    items: CoreSnippet[];
    nextCursor: string | null;
    totalCount: number;
  }>;
  getSnippet(
    snippetId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreSnippet>>;
  /**
   * P8-T017: one lightweight list read (`q=<snippetId>&includeCounts=true`)
   * returning the summary row (locales/approved pointer/reference count)
   * without probing every candidate locale with blind 404 requests.
   */
  getSnippetSummary(
    projectId: string,
    snippetId: string,
    signal?: AbortSignal,
  ): Promise<CoreSnippet | null>;
  createSnippet(
    projectId: string,
    input: CoreCreateSnippet,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<CoreSnippet>;
  getSnippetDraft(
    snippetId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreSnippetDraft>>;
  saveSnippetDraft(
    snippetId: string,
    locale: string,
    input: CoreSaveSnippetDraft,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreSnippetDraft>>;
  listSnippetRevisions(
    snippetId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<CoreSnippetRevision[]>;
  getSnippetRevision(
    snippetId: string,
    locale: string,
    revision: number,
    signal?: AbortSignal,
  ): Promise<CoreSnippetRevision | null>;
  createSnippetRevision(
    snippetId: string,
    locale: string,
    input: CoreCreateSnippetRevision,
    idempotencyKey?: string,
  ): Promise<CoreSnippetRevision>;
  approveSnippetRevision(
    snippetId: string,
    locale: string,
    revision: number,
    input: CoreApproveSnippetRevision,
    etag: string,
    idempotencyKey?: string,
  ): Promise<CoreSnippetRevision>;
  archiveSnippet(
    snippetId: string,
    etag: string,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreSnippet>>;
  listSnippetReferences(
    snippetId: string,
    signal?: AbortSignal,
  ): Promise<CoreSnippetReference[]>;
  getSnippetDisplayState(
    snippetId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<SnippetDisplayState>;
}

/** 正文块类型的展示名；未登记的块类型不参与「内容构成」推导。 */
const BLOCK_KIND_LABELS: Record<string, string> = {
  heading: "标题",
  paragraph: "段落",
  bulletList: "无序列表",
  orderedList: "有序列表",
  taskList: "任务列表",
  blockquote: "引用",
  callout: "提示块",
  codeBlock: "代码块",
  table: "表格",
  image: "图片",
  attachment: "附件",
  steps: "步骤",
  // 2026-11-23：共享插入目录补齐 Steps/Tabs 后，复用内容也可含标签页。
  tabs: "标签页",
  details: "折叠详情",
  divider: "分隔线",
  snippetRef: "复用片段引用",
  documentRef: "文档摘录引用",
};

/**
 * 正文包含的块类型（按首次出现顺序去重）。纯展示推导，不写入合同：
 * 列表「内容构成」列与编辑器属性面板共用。段落与标题只在顶层计数——
 * 列表项、表格单元格、提示块内部的段落是容器的组成部分。
 */
export function snippetContentKinds(body: unknown): string[] {
  const content = (body as { content?: unknown } | null | undefined)?.content;
  const kinds: string[] = [];
  const walk = (nodes: unknown, topLevel: boolean) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      const { type, content: children } = node as {
        type?: unknown;
        content?: unknown;
      };
      if (typeof type !== "string") continue;
      const label = BLOCK_KIND_LABELS[type];
      const textual = type === "paragraph" || type === "heading";
      if (label && (!textual || topLevel) && !kinds.includes(label))
        kinds.push(label);
      walk(children, false);
    }
  };
  walk(content, true);
  return kinds;
}

/**
 * P8-T017: derive the per-Locale display state from the identity/draft/revision
 * reads a caller already has, instead of `getSnippetDisplayState` issuing the
 * same three reads a second time.
 */
export function snippetDisplayStateFrom(
  snippet: Pick<CoreSnippet, "lifecycle">,
  draft: CoreSnippetDraft,
  revisions: readonly CoreSnippetRevision[],
): SnippetDisplayState {
  const approved = revisions
    .filter((r) => r.approvedAt !== null)
    .map((r) => r.revision);
  const latestApprovedRevision = approved.length ? Math.max(...approved) : null;
  const approvedBody =
    draft.approvedRevision !== null
      ? revisions.find(
          (r) => r.revision === draft.approvedRevision && r.approvedAt !== null,
        )?.body
      : undefined;
  const draftDirty =
    draft.approvedRevision === null ||
    approvedBody === undefined ||
    JSON.stringify(approvedBody) !== JSON.stringify(draft.body);
  return {
    lifecycle: snippet.lifecycle,
    approvedRevision: draft.approvedRevision,
    latestApprovedRevision,
    draftDirty,
    contentKinds: snippetContentKinds(draft.body),
  };
}

interface SnippetProblemBody {
  code?: string;
  errors?: { pointer?: string; code?: string }[];
}

export function snippetHttpError(
  status: number,
  body: unknown,
  url: string,
): Error {
  const problem = (body ?? {}) as SnippetProblemBody;
  let message: string;
  switch (problem.code) {
    case "ARCHIVED":
      message = "目标已归档冻结：Snippet 与归档项目拒绝写入。";
      break;
    case "RESOURCE_CONFLICT":
      message = "表示已被并发修改（ETag 不一致），请重新加载。";
      break;
    case "PRECONDITION_REQUIRED":
      message = "缺少 If-Match 前置条件，无法安全提交。";
      break;
    case "FORBIDDEN":
      message = "服务器拒绝：当前身份不具备该 Snippet 操作权限（403）。";
      break;
    case "NOT_FOUND":
      message = "Snippet 不存在或不可见（同形 404，不区分无权与缺失）。";
      break;
    case "VALIDATION_FAILED":
      message = hasRetiredAssetIssue(problem)
        ? retiredAssetMessage
        : "Snippet 输入或精确修订引用校验失败（422）。";
      break;
    default:
      if (status === 401) message = "登录已失效，请重新登录。";
      else if (status === 403) message = "当前账号无访问权限（403）。";
      else if (status === 404) message = "Snippet 不存在或不可见（404）。";
      else if (status === 409)
        message = "表示已变化或状态拒绝该操作（409），请核对后重试。";
      else if (status === 412)
        message = "并发前置条件失败（412），请重新加载。";
      else message = `请求失败（HTTP ${status}）。`;
  }
  const err = new Error(message);
  (err as Error & { status: number }).status = status;
  (err as Error & { code?: string }).code = problem.code;
  (err as Error & { body: unknown }).body = body;
  (err as Error & { url?: string }).url = url;
  return err;
}

// --------------------------------------------------------------------------
// Real HTTP Core API Client Implementation
// --------------------------------------------------------------------------

export class HttpSnippetService implements SnippetService {
  readonly demo = false;
  readonly capabilities = {
    totalCount: true,
    queryFilters: false,
    includeCounts: true,
  };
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
      errorFactory: snippetHttpError,
    });
    return { data, headers };
  }

  async listSnippets(
    projectId: string,
    options: SnippetQueryOptions = {},
    signal?: AbortSignal,
  ): Promise<{
    items: CoreSnippet[];
    nextCursor: string | null;
    totalCount: number;
  }> {
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    if (options.search?.trim()) query.set("q", options.search.trim());
    if (options.lifecycle && options.lifecycle !== "all")
      query.set("lifecycle", options.lifecycle);
    if (options.includeCounts) query.set("includeCounts", "true");
    if (options.sort) query.set("sort", options.sort);
    if (options.order) query.set("order", options.order);
    const qs = query.toString() ? `?${query.toString()}` : "";
    const { data } = await this.request<{
      items: CoreSnippet[];
      nextCursor: string | null;
      total?: number;
    }>(`/projects/${projectId}/snippets${qs}`, { signal });
    // The server already applied q/lifecycle; status/usage are derived from the
    // includeCounts summary of this page by the caller (no extra per-Snippet
    // requests). Keeping a client-side name/ID safety filter preserves the old
    // behavior for callers that pass `search` without including q themselves.
    let items = data.items;
    if (options.search) {
      const s = options.search.toLowerCase();
      items = items.filter(
        (i) =>
          i.name.toLowerCase().includes(s) ||
          i.snippetId.toLowerCase().includes(s),
      );
    }
    return {
      items,
      nextCursor: data.nextCursor,
      totalCount: typeof data.total === "number" ? data.total : items.length,
    };
  }

  async getSnippetSummary(
    projectId: string,
    snippetId: string,
    signal?: AbortSignal,
  ): Promise<CoreSnippet | null> {
    const { data } = await this.request<{
      items: CoreSnippet[];
      nextCursor: string | null;
    }>(
      `/projects/${encodeURIComponent(projectId)}/snippets?q=${encodeURIComponent(snippetId)}&includeCounts=true&limit=20`,
      { signal },
    );
    return data.items.find((item) => item.snippetId === snippetId) ?? null;
  }

  async getSnippet(
    snippetId: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreSnippet>> {
    const { data, headers } = await this.request<CoreSnippet>(
      `/snippets/${snippetId}`,
      { signal },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async createSnippet(
    projectId: string,
    input: CoreCreateSnippet,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ): Promise<CoreSnippet> {
    const headers: Record<string, string> = {
      "Idempotency-Key": idempotencyKey ?? randomId(),
    };
    const { data } = await this.request<CoreSnippet>(
      `/projects/${projectId}/snippets`,
      { method: "POST", headers, body: JSON.stringify(input), signal },
    );
    return data;
  }

  async getSnippetDraft(
    snippetId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreSnippetDraft>> {
    const { data, headers } = await this.request<CoreSnippetDraft>(
      `/snippets/${snippetId}/draft?locale=${encodeURIComponent(locale)}`,
      { signal },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async saveSnippetDraft(
    snippetId: string,
    locale: string,
    input: CoreSaveSnippetDraft,
    etag: string,
    signal?: AbortSignal,
  ): Promise<Tagged<CoreSnippetDraft>> {
    const { data, headers } = await this.request<CoreSnippetDraft>(
      `/snippets/${snippetId}/draft?locale=${encodeURIComponent(locale)}`,
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify(input),
        signal,
      },
    );
    return { value: data, etag: headers.get("ETag") ?? "" };
  }

  async listSnippetRevisions(
    snippetId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<CoreSnippetRevision[]> {
    // P8-T017: revision history is append-only; walk the signed cursor so a
    // Snippet with >100 revisions never silently loses older entries.
    const items: CoreSnippetRevision[] = [];
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const query = new URLSearchParams({ locale, limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const { data } = await this.request<{
        items: CoreSnippetRevision[];
        nextCursor: string | null;
      }>(`/snippets/${snippetId}/revisions?${query.toString()}`, { signal });
      items.push(...data.items);
      if (data.nextCursor === cursor) break;
      cursor = data.nextCursor;
    } while (cursor);
    return items;
  }

  async getSnippetRevision(
    snippetId: string,
    locale: string,
    revision: number,
    signal?: AbortSignal,
  ): Promise<CoreSnippetRevision | null> {
    const { data } = await this.request<{
      items: CoreSnippetRevision[];
      nextCursor: string | null;
    }>(
      `/snippets/${snippetId}/revisions?locale=${encodeURIComponent(locale)}&revision=${revision}`,
      { signal },
    );
    return data.items?.[0] ?? null;
  }

  async createSnippetRevision(
    snippetId: string,
    locale: string,
    input: CoreCreateSnippetRevision,
    idempotencyKey?: string,
  ): Promise<CoreSnippetRevision> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const { data } = await this.request<CoreSnippetRevision>(
      `/snippets/${snippetId}/revisions?locale=${encodeURIComponent(locale)}`,
      { method: "POST", headers, body: JSON.stringify(input) },
    );
    return data;
  }

  async approveSnippetRevision(
    snippetId: string,
    locale: string,
    revision: number,
    input: CoreApproveSnippetRevision,
    etag: string,
    idempotencyKey?: string,
  ): Promise<CoreSnippetRevision> {
    const headers: Record<string, string> = { "If-Match": etag };
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const { data } = await this.request<CoreSnippetRevision>(
      `/snippets/${snippetId}/revisions/${revision}/approve?locale=${encodeURIComponent(locale)}`,
      { method: "POST", headers, body: JSON.stringify(input) },
    );
    return data;
  }

  async archiveSnippet(
    snippetId: string,
    etag: string,
    idempotencyKey?: string,
  ): Promise<Tagged<CoreSnippet>> {
    const headers: Record<string, string> = { "If-Match": etag };
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const { data, headers: resHeaders } = await this.request<CoreSnippet>(
      `/snippets/${snippetId}/archive`,
      { method: "POST", headers },
    );
    return { value: data, etag: resHeaders.get("ETag") ?? "" };
  }

  async listSnippetReferences(
    snippetId: string,
    signal?: AbortSignal,
  ): Promise<CoreSnippetReference[]> {
    const items: CoreSnippetReference[] = [];
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const { data } = await this.request<{
        items: CoreSnippetReference[];
        nextCursor: string | null;
      }>(`/snippets/${snippetId}/references?${query.toString()}`, { signal });
      items.push(...data.items);
      if (data.nextCursor === cursor) break;
      cursor = data.nextCursor;
    } while (cursor);
    return items;
  }

  async getSnippetDisplayState(
    snippetId: string,
    locale: string,
    signal?: AbortSignal,
  ): Promise<SnippetDisplayState> {
    const [snippet, draftTagged, revisions] = await Promise.all([
      this.getSnippet(snippetId, signal),
      this.getSnippetDraft(snippetId, locale, signal),
      this.listSnippetRevisions(snippetId, locale, signal),
    ]);
    return snippetDisplayStateFrom(snippet.value, draftTagged.value, revisions);
  }
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type {
  FixtureSnippetService,
  SnippetBody,
} from "../fixtures/services/snippetServiceFixture.ts";
