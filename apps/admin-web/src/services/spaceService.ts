import { randomId } from "../utils/randomId.ts";
import { contentSlugProblem } from "./contentSlug.ts";
/**
 * Space Service Implementation for Space Management & Unified Tree (ADR-056)
 *
 * 严格遵循 OpenAPI 0.79.0、ADR-010、ADR-011、ADR-056：
 * 1. 统一单父级空间树（space_nodes）：folder（纯容器）与 document（正文实体）混排，
 *    folder 仅允许位于空间根或其他 folder 下，document 可位于根、folder 或另一 document 下；
 * 2. 单 Space、单父级：每篇 Document 在其所属 Space 树中有且仅有一个节点位置；
 * 3. 强 ETag 并发控制：树节点移动/重排/重命名/删除空目录均携带强 If-Match；
 * 4. 删除空文件夹：非空返回 409 FOLDER_NOT_EMPTY，被站点引用返回 409 NODE_IN_USE；
 * 5. 空间归档（Archive）：单向冻结新建、编辑、树结构写操作与新发布构建。
 */

import type { components, operations } from "@docfabric/core-client";
import { adaptCoreSpaceTreeNode } from "./coreAdapters.ts";
import { DEFAULT_SHARED_CACHE_TTL_MS, requestJson } from "./http.ts";
import type {
  DocumentItem,
  EditorialState,
  SpaceDirectGrant,
  SpaceItem,
  SpaceStats,
  SpaceTreeData,
  SpaceTreeNodeItem,
} from "../types.ts";
import type {
  CoreCreateSpaceFolderRequest,
  CoreDocument,
  CorePermissionSource,
  CorePermissionView,
  CoreSpace,
  CoreSpaceIdentity,
  CoreSpaceNode,
  CoreSpaceTreeResponse,
  CoreUpdateSpaceNodeRequest,
} from "./coreApiTypes.ts";
import { adaptCoreDocumentToItem } from "./documentService.ts";

export interface SpaceFilterParams {
  search?: string;
  audience?: string;
  owner?: string;
  status?: "active" | "archived" | "all";
  sort?: "updated" | "name" | "docs" | "created";
}

export interface SpaceListResult {
  spaces: SpaceItem[];
  summary: {
    totalSpaces: number;
    activeSpaces: number;
    archivedSpaces: number;
    totalFolders: number;
    totalDocs: number;
    docsAvailable?: boolean;
    foldersAvailable?: boolean;
  };
}

export interface SpacePermissionsData {
  spaceId: string;
  mode: "inherit" | "restricted";
  grants: SpaceDirectGrant[];
  documentExceptionsCount: number | null;
  ownerTeam: string;
  ownerName: string;
  etag: string;
  sources?: CorePermissionSource[];
  principalId?: string;
  raw?: CorePermissionView;
}

export type CreateSpaceInput = components["schemas"]["CreateSpace"];
export type UpdateSpaceInput = components["schemas"]["UpdateSpace"];
export type SpaceDeletePreflight =
  components["schemas"]["SpaceDeletePreflight"];
export type DeleteSpaceInput = components["schemas"]["DeleteSpaceRequest"];
export type DeleteSpaceResult = components["schemas"]["DeleteSpaceResult"];
export type SpaceOwnerCandidate = components["schemas"]["SpaceOwnerCandidate"];
export type SpaceOwnerCandidateQuery =
  operations["listSpaceOwnerCandidates"]["parameters"]["query"];

export interface SpaceListOptions {
  /** Whether to fetch project-wide documents for `docCount` / `totalDocs`. Defaults to false. */
  includeCounts?: boolean;
  /** Whether to fetch every space's full `/tree` for `folderCount` / `totalFolders`. Defaults to false. */
  includeFolderCounts?: boolean;
}

export interface SpaceService {
  readonly demo: boolean;
  listSpaces(
    projectId: string,
    params?: SpaceFilterParams,
    options?: SpaceListOptions,
    signal?: AbortSignal,
  ): Promise<SpaceListResult>;
  getSpace(spaceId: string, signal?: AbortSignal): Promise<SpaceItem | null>;
  supportsMetadata(projectId: string, signal?: AbortSignal): Promise<boolean>;
  listOwnerCandidates(
    projectId: string,
    query: Omit<SpaceOwnerCandidateQuery, "limit" | "cursor">,
    signal?: AbortSignal,
  ): Promise<SpaceOwnerCandidate[]>;
  createSpace(
    projectId: string,
    input: CreateSpaceInput,
    idempotencyKey?: string,
  ): Promise<SpaceItem>;
  updateSpace(
    spaceId: string,
    input: UpdateSpaceInput,
    ifMatch?: string,
  ): Promise<SpaceItem>;
  archiveSpace(spaceId: string, idempotencyKey?: string): Promise<SpaceItem>;
  getSpaceDeletePreflight(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<SpaceDeletePreflight>;
  deleteSpace(
    spaceId: string,
    input: DeleteSpaceInput,
    ifMatch: string,
  ): Promise<DeleteSpaceResult>;
  getSpaceTree(
    spaceId: string,
    locale?: string,
    signal?: AbortSignal,
  ): Promise<SpaceTreeData>;
  createSpaceFolder(
    spaceId: string,
    input: CoreCreateSpaceFolderRequest,
    idempotencyKey?: string,
  ): Promise<SpaceTreeNodeItem>;
  updateSpaceNode(
    spaceId: string,
    nodeId: string,
    input: CoreUpdateSpaceNodeRequest,
    ifMatch: string,
  ): Promise<SpaceTreeNodeItem>;
  deleteSpaceFolder(
    spaceId: string,
    folderId: string,
    ifMatch: string,
  ): Promise<void>;
  getSpacePermissions(
    projectId: string,
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<SpacePermissionsData>;
  updateSpacePermissionMode(
    projectId: string,
    spaceId: string,
    mode: "inherit" | "restricted",
    ifMatch?: string,
  ): Promise<SpacePermissionsData>;
  addSpaceDirectGrant(
    projectId: string,
    spaceId: string,
    grant: Omit<SpaceDirectGrant, "id" | "grantedAt">,
  ): Promise<SpaceDirectGrant>;
  removeSpaceDirectGrant(
    projectId: string,
    spaceId: string,
    grantId: string,
  ): Promise<boolean>;
  getSpaceDocuments(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<DocumentItem[]>;
  archiveDocument(documentId: string): Promise<DocumentItem>;
  getSpaceStats(spaceId: string, signal?: AbortSignal): Promise<SpaceStats>;
}

export function computeSpaceStatsFromTree(
  nodes: SpaceTreeNodeItem[],
  docs: { editorialState: EditorialState; parentNodeId: string | null }[] = [],
): SpaceStats {
  const folderNodes = nodes.filter((n) => n.kind === "folder");
  const docNodes = nodes.filter((n) => n.kind === "document");
  const totalDocs = docNodes.length > 0 ? docNodes.length : docs.length;

  let draftDocs = 0;
  let inReviewDocs = 0;
  let approvedDocs = 0;
  if (docNodes.length > 0) {
    for (const node of docNodes) {
      const state = node.editorialState ?? node.variants[0]?.editorialState;
      if (state === "draft") draftDocs += 1;
      else if (state === "in_review") inReviewDocs += 1;
      else if (state === "approved") approvedDocs += 1;
    }
  } else {
    draftDocs = docs.filter((d) => d.editorialState === "draft").length;
    inReviewDocs = docs.filter((d) => d.editorialState === "in_review").length;
    approvedDocs = docs.filter((d) => d.editorialState === "approved").length;
  }

  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  let maxDepth = 0;
  for (const node of nodes) {
    let depth = 1;
    let parent = node.parentNodeId;
    const seen = new Set<string>([node.nodeId]);
    while (parent && byId.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      depth += 1;
      parent = byId.get(parent)?.parentNodeId ?? null;
    }
    maxDepth = Math.max(maxDepth, depth);
  }

  const rootNodesCount = nodes.filter((n) => n.parentNodeId === null).length;
  const rootDocsCount =
    docNodes.length > 0
      ? docNodes.filter((n) => n.parentNodeId === null).length
      : docs.filter((d) => d.parentNodeId === null).length;

  const approvedRate =
    totalDocs > 0 ? Math.round((approvedDocs / totalDocs) * 1000) / 10 : 0;

  return {
    totalDocs,
    draftDocs,
    inReviewDocs,
    approvedDocs,
    folderCount: folderNodes.length,
    maxDepth,
    rootNodesCount,
    rootDocsCount,
    approvedRate,
  };
}

export function filterAndSortSpaces(
  source: SpaceItem[],
  params: SpaceFilterParams = {},
  defaultSort: "updated" | "name" | "docs" | "created" = "updated",
): SpaceItem[] {
  let result = [...source];
  if (params.status && params.status !== "all") {
    result = result.filter((s) => s.lifecycle === params.status);
  }
  if (params.audience && params.audience !== "all") {
    result = result.filter(
      (s) =>
        s.defaultAudience?.toLowerCase() === params.audience?.toLowerCase(),
    );
  }
  if (params.owner && params.owner !== "all") {
    result = result.filter(
      (s) => s.ownerTeam === params.owner || s.ownerName === params.owner,
    );
  }
  if (params.search?.trim()) {
    const q = params.search.trim().toLowerCase();
    result = result.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description?.toLowerCase().includes(q) ||
        s.slug?.toLowerCase().includes(q),
    );
  }

  const sort = params.sort ?? defaultSort;
  result.sort((a, b) => {
    if (sort === "name") return a.name.localeCompare(b.name, "zh-CN");
    if (sort === "docs") return (b.docCount ?? 0) - (a.docCount ?? 0);
    if (sort === "created") return a.id.localeCompare(b.id);
    return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
  });
  return result;
}

// --------------------------------------------------------------------------
// Real HTTP Core API implementation (OpenAPI 0.79.0)
// --------------------------------------------------------------------------

interface SpaceProblemBody {
  code?: string;
  errors?: { pointer?: string; code?: string }[];
}

export function spaceHttpError(
  status: number,
  body: unknown,
  url: string,
): Error {
  const problem = (body ?? {}) as SpaceProblemBody;
  const pointer = problem.errors?.[0]?.pointer ?? "";
  let message: string;
  switch (problem.code) {
    case "ARCHIVED":
      message = "目标已归档冻结：归档的项目/空间拒绝新建与编辑，读取保持有效。";
      break;
    case "FOLDER_NOT_EMPTY":
      message = "该文件夹仍包含子文档或子文件夹，请先移出全部子项后再删除。";
      break;
    case "NODE_IN_USE":
      message =
        "该文件夹仍被站点内容来源或站点导航引用，请先在对应站点解除引用后再删除。";
      break;
    case "RESOURCE_CONFLICT":
      message =
        "目录树或配置已被其他操作并发修改（ETag 不一致），请刷新最新目录树后再重试。";
      break;
    case "PRECONDITION_REQUIRED":
      message = "缺少 If-Match 前置条件，无法安全提交。";
      break;
    case "FORBIDDEN":
      message = "服务器拒绝：当前身份在该作用域不具备所需动作（403）。";
      break;
    case "NOT_FOUND":
      message = "目标不存在或不可见（同形 404，不区分无权与缺失）。";
      break;
    case "VALIDATION_FAILED":
      if (pointer === "/slug")
        message = contentSlugProblem(body) ?? "Slug 不可用。";
      else if (pointer === "/name")
        message = "名称不能为空或不符合契约长度限制。";
      else if (pointer === "/parentNodeId")
        message =
          "目标父节点无效：文件夹不能置于文档之下，且不能移入自身或后代节点。";
      else if (pointer === "/position")
        message = "目标排序位置超出有效范围，请刷新目录树后重试。";
      else message = "输入校验失败，请检查各字段。";
      break;
    default:
      if (status === 401) message = "登录已失效，请重新登录。";
      else if (status === 403) message = "当前账号无访问权限（403）。";
      else if (status === 404) message = "目标不存在或不可见（404）。";
      else if (status === 409) message = "目标状态拒绝该操作（409）。";
      else if (status === 412)
        message = "并发前置条件失败（412），请刷新后重试。";
      else message = `请求失败（HTTP ${status}）。`;
  }
  const err = new Error(message);
  (err as Error & { status: number }).status = status;
  (err as Error & { code?: string }).code = problem.code;
  (err as Error & { body: unknown }).body = body;
  (err as Error & { url?: string }).url = url;
  return err;
}

export function toSpaceAudience(audience: CoreSpace["defaultAudience"]) {
  return audience?.toLowerCase() as SpaceItem["defaultAudience"];
}

function adaptCoreSpace(
  core: CoreSpace,
  extra: {
    etag?: string;
    docCount?: number;
    folderCount?: number;
  } = {},
): SpaceItem {
  return {
    id: core.spaceId,
    projectId: core.projectId,
    name: core.name,
    slug: core.slug,
    description: core.description,
    defaultAudience: toSpaceAudience(core.defaultAudience),
    defaultLocale: core.defaultLocale,
    ownerTeamId: core.ownerTeamId,
    ownerUserId: core.ownerUserId,
    ownerTeam: core.ownerTeamId ?? undefined,
    ownerName: core.ownerUserId ?? undefined,
    coverImageAssetId: core.coverImageAssetId ?? null,
    role: core.authorization.role,
    lifecycle: core.lifecycle,
    docCount: extra.docCount,
    folderCount: extra.folderCount,
    etag: extra.etag,
  };
}

function adaptSpaceNodeMutation(
  node: CoreSpaceNode,
  etag: string,
): SpaceTreeNodeItem {
  return {
    nodeId: node.nodeId,
    kind: node.kind,
    parentNodeId: node.parentNodeId,
    position: node.position,
    etag,
    name: node.name,
    labels: node.labels,
    slug: node.slug,
    documentId: node.documentId,
    ownerUserId: null,
    displayTitle: node.name,
    missingRequestedLocale: false,
    editorialState: null,
    variants: [],
  };
}

function permissionViewToSpace(
  view: CorePermissionView,
  etag: string,
): SpacePermissionsData {
  return {
    spaceId: view.spaceId ?? "",
    mode: view.mode === "restricted" ? "restricted" : "inherit",
    grants: [],
    documentExceptionsCount: null,
    ownerTeam: "",
    ownerName: "",
    etag,
    sources: view.sources,
    principalId: view.principalId,
  };
}

export class HttpSpaceService implements SpaceService {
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
    cacheTtlMs = 0,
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
      errorFactory: spaceHttpError,
      cacheTtlMs,
    });
    return { data, headers };
  }

  private async listAll<T>(
    endpoint: string,
    key: "items",
    signal?: AbortSignal,
    cacheTtlMs = 0,
    extraParams?: Record<string, string>,
    maxPages = 50,
  ): Promise<{ items: T[]; total?: number }> {
    const items: T[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    let total: number | undefined;
    for (let pages = 0; pages < maxPages; pages += 1) {
      signal?.throwIfAborted();
      const query = new URLSearchParams({ limit: "100", ...extraParams });
      if (cursor) query.set("cursor", cursor);
      const { data } = await this.request<Record<string, unknown>>(
        `${endpoint}?${query.toString()}`,
        { signal },
        cacheTtlMs,
      );
      items.push(...((data[key] as T[]) ?? []));
      if (typeof data.total === "number") total = data.total;
      const next = (data.nextCursor as string | null) ?? null;
      if (!next || next === cursor || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    }
    return { items, total };
  }

  async listSpaces(
    projectId: string,
    params: SpaceFilterParams = {},
    options: SpaceListOptions = {},
    signal?: AbortSignal,
  ): Promise<SpaceListResult> {
    const includeCounts = options.includeCounts ?? false;
    const { items: cores } = await this.listAll<CoreSpace>(
      `/projects/${encodeURIComponent(projectId)}/spaces`,
      "items",
      signal,
      DEFAULT_SHARED_CACHE_TTL_MS,
      includeCounts ? { includeCounts: "true" } : undefined,
    );

    // documentCount/folderCount are already aggregates of the authorized
    // Project on `/spaces?includeCounts=true`; no full document list or
    // per-Space tree fan-out is needed (P8-T017).
    const mapped = cores.map((core) =>
      adaptCoreSpace(core, {
        docCount: includeCounts ? (core.documentCount ?? 0) : undefined,
        folderCount: includeCounts ? (core.folderCount ?? 0) : undefined,
      }),
    );
    const spaces = filterAndSortSpaces(
      mapped,
      params,
      params.sort ?? "updated",
    );
    const totalDocs = cores.reduce(
      (acc, core) => acc + (core.documentCount ?? 0),
      0,
    );
    const totalFolders = cores.reduce(
      (acc, core) => acc + (core.folderCount ?? 0),
      0,
    );

    return {
      spaces,
      summary: {
        totalSpaces: cores.length,
        activeSpaces: cores.filter((s) => s.lifecycle === "active").length,
        archivedSpaces: cores.filter((s) => s.lifecycle === "archived").length,
        totalFolders,
        totalDocs,
        docsAvailable: includeCounts,
        foldersAvailable: includeCounts,
      },
    };
  }

  async getSpace(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<SpaceItem | null> {
    try {
      const { data, headers } = await this.request<CoreSpace>(
        `/spaces/${encodeURIComponent(spaceId)}`,
        { signal },
      );
      return adaptCoreSpace(data, { etag: headers.get("ETag") ?? "" });
    } catch (err) {
      if ((err as { status?: number }).status === 404) return null;
      throw err;
    }
  }

  async supportsMetadata(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    try {
      await this.request<components["schemas"]["SpaceOwnerCandidateList"]>(
        `/projects/${encodeURIComponent(projectId)}/space-owner-candidates?kind=team&limit=1`,
        { signal },
      );
      return true;
    } catch (error) {
      const problem = error as {
        status?: number;
        code?: string;
        body?: unknown;
      };
      if (problem.status === 404 && !problem.code && problem.body == null)
        return false;
      throw error;
    }
  }

  async listOwnerCandidates(
    projectId: string,
    query: Omit<SpaceOwnerCandidateQuery, "limit" | "cursor">,
    signal?: AbortSignal,
  ): Promise<SpaceOwnerCandidate[]> {
    const items: SpaceOwnerCandidate[] = [];
    const params = new URLSearchParams({ kind: query.kind, limit: "100" });
    if (query.spaceId) params.set("spaceId", query.spaceId);
    if (query.candidateId) params.set("candidateId", query.candidateId);
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    for (let pages = 0; pages < 50; pages += 1) {
      signal?.throwIfAborted();
      if (cursor) params.set("cursor", cursor);
      const { data } = await this.request<
        components["schemas"]["SpaceOwnerCandidateList"]
      >(
        `/projects/${encodeURIComponent(projectId)}/space-owner-candidates?${params}`,
        { signal },
      );
      items.push(...data.items);
      const next = data.nextCursor ?? null;
      if (!next || next === cursor || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    }
    return items;
  }

  async createSpace(
    projectId: string,
    input: CreateSpaceInput,
    idempotencyKey?: string,
  ): Promise<SpaceItem> {
    if (!input.name?.trim()) throw new Error("422: 空间名称不能为空");
    const { data, headers } = await this.request<CoreSpace>(
      `/projects/${encodeURIComponent(projectId)}/spaces`,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey ?? randomId() },
        body: JSON.stringify({ ...input, name: input.name.trim() }),
      },
    );
    return adaptCoreSpace(data, { etag: headers.get("ETag") ?? "" });
  }

  async updateSpace(
    spaceId: string,
    input: UpdateSpaceInput,
    ifMatch?: string,
  ): Promise<SpaceItem> {
    const { data, headers } = await this.request<CoreSpace>(
      `/spaces/${encodeURIComponent(spaceId)}`,
      {
        method: "PATCH",
        headers: ifMatch ? { "If-Match": ifMatch } : {},
        body: JSON.stringify({ ...input, name: input.name?.trim() }),
      },
    );
    return adaptCoreSpace(data, { etag: headers.get("ETag") ?? "" });
  }

  async archiveSpace(
    spaceId: string,
    idempotencyKey?: string,
  ): Promise<SpaceItem> {
    const { data, headers } = await this.request<CoreSpace>(
      `/spaces/${encodeURIComponent(spaceId)}/archive`,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey ?? randomId() },
      },
    );
    return adaptCoreSpace(data, { etag: headers.get("ETag") ?? "" });
  }

  async getSpaceDeletePreflight(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<SpaceDeletePreflight> {
    const { data } = await this.request<SpaceDeletePreflight>(
      `/spaces/${encodeURIComponent(spaceId)}/delete-preflight`,
      { signal, cache: "no-store" },
    );
    return data;
  }

  async deleteSpace(
    spaceId: string,
    input: DeleteSpaceInput,
    ifMatch: string,
  ): Promise<DeleteSpaceResult> {
    const { data } = await this.request<DeleteSpaceResult>(
      `/spaces/${encodeURIComponent(spaceId)}`,
      {
        method: "DELETE",
        headers: { "If-Match": ifMatch },
        body: JSON.stringify(input),
      },
    );
    return data;
  }

  async getSpaceTree(
    spaceId: string,
    locale?: string,
    signal?: AbortSignal,
  ): Promise<SpaceTreeData> {
    const query = locale ? `?locale=${encodeURIComponent(locale)}` : "";
    const { data } = await this.request<CoreSpaceTreeResponse>(
      `/spaces/${encodeURIComponent(spaceId)}/tree${query}`,
      { signal, cache: "no-store" },
    );
    return {
      spaceId: data.spaceId,
      projectId: data.projectId,
      defaultLocale: data.defaultLocale,
      requestedLocale: data.requestedLocale,
      nodes: (data.nodes ?? []).map(adaptCoreSpaceTreeNode),
      summary: data.summary,
      role: data.authorization.role,
    };
  }

  async createSpaceFolder(
    spaceId: string,
    input: CoreCreateSpaceFolderRequest,
    idempotencyKey?: string,
  ): Promise<SpaceTreeNodeItem> {
    if (!input.name?.trim()) throw new Error("422: 文件夹名称不能为空");
    const body: Record<string, unknown> = { name: input.name.trim() };
    if (input.labels !== undefined && Object.keys(input.labels).length > 0) {
      body.labels = input.labels;
    }
    if (input.slug !== undefined) body.slug = input.slug;
    if (input.parentNodeId !== undefined)
      body.parentNodeId = input.parentNodeId;
    if (input.position !== undefined) body.position = input.position;
    const { data, headers } = await this.request<CoreSpaceNode>(
      `/spaces/${encodeURIComponent(spaceId)}/folders`,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey ?? randomId() },
        body: JSON.stringify(body),
      },
    );
    return adaptSpaceNodeMutation(data, headers.get("ETag") ?? "");
  }

  async updateSpaceNode(
    spaceId: string,
    nodeId: string,
    input: CoreUpdateSpaceNodeRequest,
    ifMatch: string,
  ): Promise<SpaceTreeNodeItem> {
    const body: Record<string, unknown> = {};
    if (input.name !== undefined) body.name = input.name.trim();
    if (input.labels !== undefined) body.labels = input.labels;
    if (input.slug !== undefined) body.slug = input.slug;
    if (input.parentNodeId !== undefined)
      body.parentNodeId = input.parentNodeId;
    if (input.position !== undefined) body.position = input.position;
    const { data, headers } = await this.request<CoreSpaceNode>(
      `/spaces/${encodeURIComponent(spaceId)}/nodes/${encodeURIComponent(nodeId)}`,
      {
        method: "PATCH",
        headers: { "If-Match": ifMatch },
        body: JSON.stringify(body),
      },
    );
    return adaptSpaceNodeMutation(data, headers.get("ETag") ?? "");
  }

  async deleteSpaceFolder(
    spaceId: string,
    folderId: string,
    ifMatch: string,
  ): Promise<void> {
    await this.request<void>(
      `/spaces/${encodeURIComponent(spaceId)}/nodes/${encodeURIComponent(folderId)}`,
      {
        method: "DELETE",
        headers: { "If-Match": ifMatch },
      },
    );
  }

  private async permissionView(
    projectId: string,
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<{ view: CorePermissionView; etag: string }> {
    const { data, headers } = await this.request<CorePermissionView>(
      `/projects/${encodeURIComponent(projectId)}/permissions?spaceId=${encodeURIComponent(spaceId)}`,
      { signal },
    );
    return { view: data, etag: headers.get("ETag") ?? "" };
  }

  async getSpacePermissions(
    projectId: string,
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<SpacePermissionsData> {
    const { view, etag } = await this.permissionView(
      projectId,
      spaceId,
      signal,
    );
    return { ...permissionViewToSpace(view, etag), raw: view };
  }

  async updateSpacePermissionMode(
    projectId: string,
    spaceId: string,
    mode: "inherit" | "restricted",
    ifMatch?: string,
  ): Promise<SpacePermissionsData> {
    const etag =
      ifMatch || (await this.permissionView(projectId, spaceId)).etag;
    const { data, headers } = await this.request<CorePermissionView>(
      `/projects/${encodeURIComponent(projectId)}/permissions?spaceId=${encodeURIComponent(spaceId)}`,
      {
        method: "PUT",
        headers: { "If-Match": etag },
        body: JSON.stringify({ mode }),
      },
    );
    return {
      ...permissionViewToSpace(data, headers.get("ETag") ?? ""),
      raw: data,
    };
  }

  async addSpaceDirectGrant(
    projectId: string,
    spaceId: string,
    grant: Omit<SpaceDirectGrant, "id" | "grantedAt">,
  ): Promise<SpaceDirectGrant> {
    const current = await this.permissionView(projectId, spaceId);
    await this.request<CorePermissionView>(
      `/projects/${encodeURIComponent(projectId)}/permissions?spaceId=${encodeURIComponent(spaceId)}`,
      {
        method: "PUT",
        headers: { "If-Match": current.etag },
        body: JSON.stringify({ userId: grant.targetId, role: grant.role }),
      },
    );
    return {
      ...grant,
      id: grant.targetId,
      grantedAt: new Date().toISOString().slice(0, 10),
    };
  }

  async removeSpaceDirectGrant(
    _projectId: string,
    _spaceId: string,
    _grantId: string,
  ): Promise<boolean> {
    throw new Error(
      "正式契约按显式 userId 移除直接授权；本页不枚举成员名册，请在成员与权限页以显式用户 ID 操作。",
    );
  }

  async getSpaceDocuments(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<DocumentItem[]> {
    const [{ items: cores }, space] = await Promise.all([
      this.listAll<CoreDocument>(
        `/spaces/${encodeURIComponent(spaceId)}/documents`,
        "items",
        signal,
      ),
      this.getSpace(spaceId, signal),
    ]);
    if (!space) return [];
    const coreSpaces: CoreSpaceIdentity[] = [
      {
        spaceId: space.id,
        projectId: space.projectId,
        name: space.name,
        lifecycle: space.lifecycle,
        authorization: {
          principalId: "",
          organizationId: "",
          projectId: space.projectId,
          spaceId: space.id,
          role: "viewer",
        },
      },
    ];
    return cores.map((core) => adaptCoreDocumentToItem(core, coreSpaces));
  }

  async archiveDocument(_documentId: string): Promise<DocumentItem> {
    throw new Error(
      "文档归档按 Locale 在文档编辑器中执行（applyEditorialAction）；目录树不提供身份级永久删除或跨语言归档。",
    );
  }

  async getSpaceStats(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<SpaceStats> {
    const [tree, docs] = await Promise.all([
      this.getSpaceTree(spaceId, undefined, signal),
      this.getSpaceDocuments(spaceId, signal).catch(() => [] as DocumentItem[]),
    ]);
    return computeSpaceStatsFromTree(tree.nodes, docs);
  }
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type { DefaultSpaceService } from "../fixtures/services/spaceServiceFixture.ts";
