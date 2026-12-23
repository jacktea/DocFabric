import { randomId } from "../utils/randomId.ts";
import { contentSlugProblem } from "./contentSlug.ts";
/**
 * Document Service Implementation for Project-wide Document Management & Authoring
 *
 * 遵循 OpenAPI 0.79.0、ADR-010、ADR-014、ADR-056：
 * 1. 单行一标识（Single Row per Document Identity）：绝不按 Locale 拆行；
 * 2. 单 Space、单父级统一树位置：携带 parentNodeId / position / ancestorPath；
 * 3. 多语言聚合：同一 Document 下聚合展示所有 DocumentVariant；
 * 4. 编校状态：严格仅限 draft / in_review / approved / archived，禁止使用全局 published；
 * 5. 筛选约束：subtreeRootNodeId 筛选必须先选定所属知识空间；
 * 6. 权限隔离：遵循同形 404/403 掩码。
 */

import {
  adaptCoreSpaceTreeNode,
  adaptCoreVariantSummary,
} from "./coreAdapters.ts";
import { resolveFileIconName } from "../components/spaces/fileDocumentModel.ts";
import type { components } from "@docfabric/core-client";
import { requestJson, requestPaginated } from "./http.ts";

type Schemas = components["schemas"];
export type BulkDocumentAction = Schemas["BulkDocumentAction"];
export type BulkClearField = Schemas["BulkClearField"];
export type BulkDocumentOperation = Schemas["BulkDocumentOperation"];
export type BulkDocumentOperationItem = Schemas["BulkDocumentOperationItem"];
export type BulkDocumentOperationResult =
  Schemas["BulkDocumentOperationResult"];
import type {
  CoreCreateDocumentVariantRequest,
  CoreDocument,
  CoreDuplicateDocumentRequest,
  CoreProject,
  CoreSpace,
  CoreSpaceIdentity,
  CoreSpaceTreeResponse,
} from "./coreApiTypes.ts";
import type {
  DocumentFilterParams,
  DocumentItem,
  DocumentSummaryCounts,
  EditorialState,
  SpaceItem,
  SpaceTreeNodeItem,
} from "../types.ts";

/**
 * 将 CoreDocument 领域模型适配映射为前端 DocumentItem 视图模型。
 *
 * 遵循不发明统计纪律：正式契约没有口径的字段（文档摘要、负责人
 * 显示名/团队、更新时间戳）如实留空，由视图渲染显式的"未开放"状态，不伪造。
 */
export function adaptCoreDocumentToItem(
  core: CoreDocument,
  spaces: Pick<CoreSpaceIdentity, "spaceId" | "name">[],
  defaultLocale?: string | null,
): DocumentItem {
  const space = spaces.find((s) => s.spaceId === core.spaceId);
  const spaceName = space ? space.name : core.spaceId;

  // 首要 variant：Project defaultLocale 优先，否则契约 locale 升序首个
  const primaryVariant =
    core.variants.find((v) => v.locale === defaultLocale) ?? core.variants[0];
  const editorialState = (primaryVariant?.editorialState ??
    "draft") as EditorialState;

  let revisionText = "";
  if (editorialState === "draft") {
    revisionText = primaryVariant?.approvedRevision
      ? `基于修订 #${primaryVariant.approvedRevision}`
      : "初稿草稿";
  } else if (editorialState === "in_review") {
    revisionText = primaryVariant?.reviewRevision
      ? `修订 #${primaryVariant.reviewRevision}`
      : "审核中";
  } else if (editorialState === "approved") {
    revisionText = primaryVariant?.approvedRevision
      ? `修订 #${primaryVariant.approvedRevision}`
      : "已批准";
  } else if (editorialState === "archived") {
    revisionText = primaryVariant?.approvedRevision
      ? `修订 #${primaryVariant.approvedRevision}`
      : "已归档";
  }

  const locales = core.variants.map((v) => v.locale);
  const audiences = Array.from(
    new Set(
      core.variants
        .map((v) => v.audience)
        .filter((a): a is NonNullable<typeof a> => Boolean(a)),
    ),
  );

  return {
    id: core.documentId,
    slug: core.slug,
    ...(core.documentKind ? { documentKind: core.documentKind } : {}),
    ...(core.description !== undefined
      ? { description: core.description }
      : {}),
    ...(core.file ? { file: core.file } : {}),
    spaceLifecycle: core.spaceLifecycle,
    authorization: core.authorization && {
      canEdit: core.authorization.role !== "viewer",
      canReview: ["administrator", "reviewer"].includes(
        core.authorization.role,
      ),
    },
    projectId: core.projectId,
    spaceId: core.spaceId,
    spaceName,
    parentNodeId: core.parentNodeId ?? null,
    position: core.position ?? 1,
    ancestorPath: (core.ancestorPath ?? []).map((ancestor) => ({
      nodeId: ancestor.nodeId,
      kind: ancestor.kind,
      title: ancestor.title,
      slug: ancestor.slug,
    })),
    title:
      core.documentKind === "file" || core.documentKind === "board"
        ? (core.title ??
          core.file?.originalFilename ??
          core.slug ??
          core.documentId)
        : (primaryVariant?.title ?? "无标题文档"),
    summary: core.description ?? "",
    editorialState:
      core.documentKind === "file" && core.file
        ? (core.file.editorialState as EditorialState)
        : editorialState,
    revisionText:
      core.documentKind === "file" && core.file
        ? `v${core.file.currentVersion}`
        : revisionText,
    approvedRevision: primaryVariant?.approvedRevision ?? null,
    reviewRevision: primaryVariant?.reviewRevision ?? null,
    variants: core.variants.map(adaptCoreVariantSummary),
    ...(core.totalUnresolvedAnnotationCount !== undefined
      ? {
          totalUnresolvedAnnotationCount: core.totalUnresolvedAnnotationCount,
        }
      : {}),
    locales,
    audience: primaryVariant?.audience ?? "",
    audiences,
    ownerUserId: core.ownerUserId ?? null,
    ownerName: core.ownerUserId ?? "未分配",
    ownerTeam: "",
    lastUpdated: "",
    lastUpdatedBy: "",
    icon:
      core.documentKind === "board"
        ? "drawing"
        : core.documentKind === "file"
          ? resolveFileIconName(core.file?.extension ?? "")
          : "article",
  };
}

export interface CreateDocumentInput {
  slug?: string;
  projectId: string;
  spaceId: string;
  title: string;
  locale: string;
  audience: "public" | "customer" | "partner" | "internal" | "private";
  parentNodeId?: string | null;
  position?: number;
}

export interface DocumentCreationContext {
  audience: CreateDocumentInput["audience"];
  locale: string;
  treeNodes: SpaceTreeNodeItem[];
}

function hasInReviewVariant(d: DocumentItem): boolean {
  return d.variants && d.variants.length > 0
    ? d.variants.some((v) => v.editorialState === "in_review")
    : d.editorialState === "in_review";
}

export interface DocumentListResult {
  documents: DocumentItem[];
  summary: DocumentSummaryCounts;
  nextCursor: string | null;
  /** Exact server `total` for the current filter (paged reads only). */
  total?: number;
}

export interface DocumentPageParams extends DocumentFilterParams {
  cursor?: string;
  limit?: number;
  sort?: "id" | "updated_at" | "created_at";
  order?: "asc" | "desc";
}

export interface DocumentServiceCapabilities {
  timestamps: boolean;
  ownerDirectory: boolean;
}

export interface DocumentService {
  readonly demo: boolean;
  readonly capabilities: DocumentServiceCapabilities;
  listDocuments(
    projectId: string,
    params?: DocumentFilterParams,
    signal?: AbortSignal,
  ): Promise<DocumentListResult>;
  /** One server cursor page for management lists (no full-universe read). */
  listDocumentsPage(
    projectId: string,
    params?: DocumentPageParams,
    signal?: AbortSignal,
  ): Promise<DocumentListResult>;
  /** Project-wide editorial-state totals, independent of list filters. */
  getDocumentSummary(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<DocumentSummaryCounts>;
  listSpaces(projectId: string, signal?: AbortSignal): Promise<SpaceItem[]>;
  isMine(item: DocumentItem): boolean;
  getCreationContext(
    projectId: string,
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<DocumentCreationContext>;
  createDocument(
    input: CreateDocumentInput,
    key?: string,
  ): Promise<DocumentItem>;
  duplicateDocument(
    documentId: string,
    input: CoreDuplicateDocumentRequest,
    key?: string,
  ): Promise<DocumentItem>;
  createDocumentVariant(
    documentId: string,
    input: CoreCreateDocumentVariantRequest,
    key?: string,
  ): Promise<DocumentItem>;
  bulkOperateDocuments(
    projectId: string,
    input: BulkDocumentOperation,
    idempotencyKey?: string,
  ): Promise<BulkDocumentOperationResult>;
}

/**
 * 真实 Core 读写语义下的错误映射，消息不包含未授权资源的路径或名称。
 */
export function bulkDocumentHttpError(
  status: number,
  body: unknown,
  url: string,
): Error & {
  status: number;
  code?: string;
  url?: string;
  problem?: unknown;
} {
  const problem = (body ?? {}) as {
    code?: string;
    title?: string;
    errors?: { pointer?: string; code?: string }[];
  };
  const pointer = problem.errors?.[0]?.pointer ?? "";
  let message: string;
  switch (problem.code) {
    case "ARCHIVED":
      message = "所属项目或知识空间已归档，批量操作不可用。";
      break;
    case "FORBIDDEN":
      message = "当前账号无权执行该批量操作。";
      break;
    case "IDEMPOTENCY_KEY_REUSED":
      message = "该请求标识已被不同内容使用，请重新提交批量操作。";
      break;
    case "IDEMPOTENCY_IN_PROGRESS":
      message = "同一批量请求正在处理中，请稍候查看结果。";
      break;
    case "NODE_IN_USE":
      message = "部分文档正被活跃站点引用，需先解除绑定后才能移入回收站。";
      break;
    case "VALIDATION_FAILED":
      if (pointer === "/documentIds")
        message = "请选择 1 至 50 篇不重复的文档后再执行批量操作。";
      else if (pointer === "/action")
        message = "暂不支持该批量动作；批量批准与批量发布不可用。";
      else if (pointer === "/locale")
        message = "请为所选批量动作指定有效的目标语言。";
      else if (pointer === "/ownerUserId")
        message = "所选负责人不是当前项目成员（含团队派生成员）。";
      else if (pointer === "/targetParentNodeId")
        message = "目标目录无效或不在同一知识空间内。";
      else if (pointer === "/audience") message = "请选择有效的目标受众。";
      else if (
        pointer.startsWith("/reviewDate") ||
        pointer.startsWith("/expirationDate")
      )
        message = "治理日期格式无效，请选择有效日期。";
      else message = "请求未通过校验，请检查批量操作设置后重试。";
      break;
    default:
      if (status === 401) message = "登录已失效，请重新登录。";
      else if (status === 403) message = "当前账号无权执行该批量操作。";
      else if (status === 404) message = "目标不存在或不可见（同形 404）。";
      else if (status === 409)
        message = "目标项目或知识空间已归档，或存在并发/幂等冲突。";
      else if (status === 422) message = "请求参数校验失败，请检查输入后重试。";
      else message = `批量操作请求失败（HTTP ${status}）。`;
  }
  const err = new Error(message) as Error & {
    status: number;
    code?: string;
    url?: string;
    problem?: unknown;
  };
  err.status = status;
  err.code = problem.code;
  err.url = url;
  err.problem = problem;
  return err;
}

export function documentHttpError(
  status: number,
  body: unknown,
  url: string,
  intent: "read" | "create" | "duplicate" | "variant" = "read",
): Error & { status: number; code?: string; url?: string } {
  const problem = (body ?? {}) as {
    code?: string;
    errors?: { pointer?: string; code?: string }[];
  };
  const pointer = problem.errors?.[0]?.pointer ?? "";
  let message: string;
  if (problem.code === "VARIANT_ALREADY_EXISTS") {
    message = "该语言变体已存在，请直接切换到该语言编辑。";
  } else if (status === 401) {
    message = "登录凭证缺失或已过期，请重新登录";
  } else if (status === 403) {
    message =
      intent === "create" || intent === "duplicate"
        ? "当前账号无权在目标知识空间创建或复制文档"
        : intent === "variant"
          ? "当前账号无权为该文档新增语言变体"
          : "当前账号无权读取该项目的文档列表";
  } else if (status === 404) {
    message = "目标不存在或不可见（同形 404，不区分无权与缺失）";
  } else if (status === 409) {
    message =
      intent === "read"
        ? "目标已归档冻结：读取保持有效，如持续失败请联系项目管理员"
        : "目标项目或知识空间已归档冻结，或存在并发/幂等冲突";
  } else if (status === 422) {
    if (intent === "read") {
      message = "筛选条件不被正式契约接受：子树筛选必须先选定所属知识空间";
    } else if (pointer === "/parentNodeId") {
      message = "所选父节点无效或不可用，请刷新目录树后重试。";
    } else if (pointer === "/targetSpaceId") {
      message = "目标知识空间无效、不可写或不属于当前项目。";
    } else {
      message =
        contentSlugProblem(body) ??
        "请求未通过验证，请检查标题、语言或位置设置。";
    }
  } else {
    message = `请求失败（HTTP ${status}）`;
  }
  const err = new Error(message) as Error & {
    status: number;
    code?: string;
    url?: string;
  };
  err.status = status;
  err.code = problem.code;
  err.url = url;
  return err;
}

export interface DocumentViewSemantics {
  isMine: (item: DocumentItem) => boolean;
  isAssignedToMe?: (item: DocumentItem) => boolean;
  hasTimestamps: boolean;
}

export function filterDocumentItems(
  source: DocumentItem[],
  params: DocumentFilterParams | undefined,
  semantics: DocumentViewSemantics,
): DocumentItem[] {
  let result = source;

  if (params?.view && params.view !== "all") {
    switch (params.view) {
      case "my":
        result = result.filter(semantics.isMine);
        break;
      case "owned_by_me":
        result = result.filter(semantics.isMine);
        break;
      case "assigned_to_me":
        result = result.filter((d) =>
          semantics.isAssignedToMe
            ? semantics.isAssignedToMe(d)
            : d.variants.some(
                (v) =>
                  v.assignedReviewerUserId !== undefined &&
                  v.assignedReviewerUserId !== null,
              ),
        );
        break;
      case "pending_review":
      case "in_review":
        result = result.filter(hasInReviewVariant);
        break;
      case "recent":
        if (!semantics.hasTimestamps) {
          throw new Error(
            "UNAVAILABLE_VIEW: recent view requires the timestamp caliber, which the Core contract does not provide",
          );
        }
        result = result.filter(
          (d) =>
            d.lastUpdated.includes("分钟") ||
            d.lastUpdated.includes("小时") ||
            d.lastUpdated.includes("今天"),
        );
        break;
      case "stale_draft":
        if (!semantics.hasTimestamps) {
          throw new Error(
            "UNAVAILABLE_VIEW: stale_draft view requires the timestamp caliber, which the Core contract does not provide",
          );
        }
        result = result.filter(
          (d) =>
            d.editorialState === "draft" &&
            (d.lastUpdated.includes("天前") || d.lastUpdated.includes("-")),
        );
        break;
    }
  }

  if (
    params?.assignedReviewerUserId &&
    params.assignedReviewerUserId !== "all"
  ) {
    const wanted = params.assignedReviewerUserId;
    result = result.filter((d) =>
      d.variants.some((v) => {
        if (wanted === "me") return v.assignedReviewerUserId === "demo-user";
        if (wanted === "unassigned") {
          return (
            v.editorialState === "in_review" &&
            (v.assignedReviewerUserId === null ||
              v.assignedReviewerUserId === undefined)
          );
        }
        return v.assignedReviewerUserId === wanted;
      }),
    );
  }

  if (params?.hasOpenAnnotations !== undefined) {
    const wantOpen = params.hasOpenAnnotations;
    result = result.filter((d) =>
      d.variants.some((v) => {
        const open = (v.unresolvedAnnotationCount ?? 0) > 0;
        return wantOpen ? open : !open;
      }),
    );
  }

  if (params?.search && params.search.trim() !== "") {
    const q = params.search.toLowerCase().trim();
    result = result.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.summary.toLowerCase().includes(q) ||
        d.ownerName.toLowerCase().includes(q) ||
        d.spaceName.toLowerCase().includes(q) ||
        d.ancestorPath.some((a) => a.title.toLowerCase().includes(q)),
    );
  }

  if (params?.spaceId && params.spaceId !== "all") {
    result = result.filter((d) => d.spaceId === params.spaceId);
  }

  if (params?.subtreeRootNodeId && params.subtreeRootNodeId !== "all") {
    const root = params.subtreeRootNodeId;
    result = result.filter(
      (d) =>
        d.id === root ||
        d.parentNodeId === root ||
        d.ancestorPath.some((ancestor) => ancestor.nodeId === root),
    );
  }

  if (params?.editorialState && params.editorialState !== "all") {
    const targetState = params.editorialState;
    if (!["draft", "in_review", "approved", "archived"].includes(targetState)) {
      throw new Error(
        `INVALID_EDITORIAL_STATE: '${targetState}' is not a valid editorial state. 'published' is strictly prohibited.`,
      );
    }
    result = result.filter((d) => d.editorialState === targetState);
  }

  if (params?.audience && params.audience !== "all") {
    result = result.filter(
      (d) =>
        d.audience.toLowerCase() === params.audience!.toLowerCase() ||
        d.audiences.some(
          (a) => a.toLowerCase() === params.audience!.toLowerCase(),
        ),
    );
  }

  if (params?.locale && params.locale !== "all") {
    result = result.filter((d) => d.locales.includes(params.locale!));
  }

  if (params?.owner && params.owner !== "all") {
    result = result.filter(
      (d) =>
        d.ownerUserId === params.owner || d.ownerName.includes(params.owner!),
    );
  }

  return result;
}

export function summarizeDocuments(
  source: DocumentItem[],
): DocumentSummaryCounts {
  return {
    total: source.length,
    draft: source.filter((d) => d.editorialState === "draft").length,
    inReview: source.filter(hasInReviewVariant).length,
    approved: source.filter((d) => d.editorialState === "approved").length,
    archived: source.filter((d) => d.editorialState === "archived").length,
  };
}

// ---------------------------------------------------------------------------
// HTTP implementation against OpenAPI 0.79.0
// ---------------------------------------------------------------------------

const AUDIENCE_CONTRACT_ENUM: Record<string, string> = {
  public: "Public",
  customer: "Customer",
  partner: "Partner",
  internal: "Internal",
  private: "Private",
  Public: "Public",
  Customer: "Customer",
  Partner: "Partner",
  Internal: "Internal",
  Private: "Private",
};

export class HttpDocumentService implements DocumentService {
  readonly demo = false;
  readonly capabilities: DocumentServiceCapabilities = {
    timestamps: false,
    ownerDirectory: false,
  };
  private readonly baseUrl: string;
  private readonly getHeaders: () => Record<string, string>;
  private principalId: string | null = null;
  private readonly spacesPromises = new Map<string, Promise<CoreSpace[]>>();

  constructor(
    baseUrl = "/api/v1",
    getHeaders: () => Record<string, string> = () => ({}),
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.getHeaders = getHeaders;
  }

  private async request<T>(
    endpoint: string,
    init?: RequestInit & {
      intent?: "read" | "create" | "duplicate" | "variant";
    },
  ): Promise<T> {
    const url = `${this.baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    const { intent, ...fetchInit } = init ?? {};
    const { data } = await requestJson<T>(url, {
      method: fetchInit.method,
      headers: {
        ...this.getHeaders(),
        ...(fetchInit.body ? { "Content-Type": "application/json" } : {}),
        ...(fetchInit.headers as Record<string, string> | undefined),
      },
      body: fetchInit.body as BodyInit | null | undefined,
      signal: fetchInit.signal ?? undefined,
      errorFactory: (status, body, failedUrl) =>
        documentHttpError(status, body, failedUrl, intent ?? "read"),
    });
    return data;
  }

  private async listAll<T>(
    endpoint: string,
    pick: (page: { items: T[]; nextCursor: string | null }) => T[],
    signal?: AbortSignal,
    extraParams?: Record<string, string>,
    maxPages = 50,
  ): Promise<T[]> {
    const items: T[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    for (let pages = 0; pages < maxPages; pages += 1) {
      signal?.throwIfAborted();
      const query = new URLSearchParams({ limit: "100", ...extraParams });
      if (cursor) query.set("cursor", cursor);
      const page = await this.request<{
        items: T[];
        nextCursor: string | null;
      }>(`${endpoint}?${query.toString()}`, { signal });
      items.push(...pick(page));
      const next = page.nextCursor ?? null;
      if (!next || next === cursor || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    }
    return items;
  }

  isMine(item: DocumentItem): boolean {
    return this.principalId !== null && item.ownerUserId === this.principalId;
  }

  async listSpaces(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<SpaceItem[]> {
    const spaces = await this.loadSpacesFor(projectId, signal);
    return spaces.map((s) => ({
      id: s.spaceId,
      projectId: s.projectId,
      name: s.name,
      lifecycle: s.lifecycle,
      role: s.authorization.role,
    }));
  }

  async getCreationContext(
    projectId: string,
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<DocumentCreationContext> {
    const endpoint = `/spaces/${encodeURIComponent(spaceId)}`;
    const space = await this.request<CoreSpace>(endpoint, { signal });
    if (space.projectId !== projectId)
      throw new Error("知识空间不存在或不可访问。");
    if (space.lifecycle === "archived")
      throw new Error("知识空间已归档，请选择其他空间。");
    if (space.authorization.role === "viewer")
      throw new Error("当前账号无法在此空间创建文档。");
    const audience = space.defaultAudience?.toLowerCase();
    if (
      !audience ||
      !(audience in AUDIENCE_CONTRACT_ENUM) ||
      space.defaultLocale === undefined
    ) {
      throw new Error("当前无法获取空间默认值。请确认服务版本后重试。");
    }
    const [locale, tree] = await Promise.all([
      space.defaultLocale ??
        this.request<CoreProject>(
          `/projects/${encodeURIComponent(projectId)}`,
          { signal },
        ).then((project) => {
          if (project.lifecycle === "archived")
            throw new Error("项目已归档，无法创建文档。");
          return project.defaultLocale;
        }),
      this.request<CoreSpaceTreeResponse>(`${endpoint}/tree`, { signal }),
    ]);
    return {
      audience: audience as CreateDocumentInput["audience"],
      locale,
      treeNodes: (tree.nodes ?? []).map(adaptCoreSpaceTreeNode),
    };
  }

  /**
   * P8-T016: the cache is keyed by Project ID (never by "the last project") and a
   * failed read is removed immediately, so one transient 401/500 cannot poison
   * every later Create/List call for the rest of the session. Callers get a
   * per-caller AbortSignal race while the underlying shared read continues for
   * the other consumers.
   */
  private loadSpacesFor(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<CoreSpace[]> {
    signal?.throwIfAborted();
    let pending = this.spacesPromises.get(projectId);
    if (!pending) {
      const id = encodeURIComponent(projectId);
      const shared: Promise<CoreSpace[]> = requestPaginated<CoreSpace>(
        `${this.baseUrl}/projects/${id}/spaces`,
        {
          limit: 100,
          errorFactory: (status, body, url) =>
            documentHttpError(status, body, url, "read"),
        },
      )
        .then((page) =>
          // Defence in depth: never serve a Space of another Project.
          page.items.filter((space) => space.projectId === projectId),
        )
        .catch((err) => {
          if (this.spacesPromises.get(projectId) === shared) {
            this.spacesPromises.delete(projectId);
          }
          throw err;
        });
      pending = shared;
      this.spacesPromises.set(projectId, pending);
    }
    if (!signal) return pending;
    return new Promise<CoreSpace[]>((resolve, reject) => {
      let finished = false;
      const onAbort = () => {
        if (finished) return;
        finished = true;
        reject(
          Object.assign(new Error("请求已取消"), {
            name: "AbortError",
            status: 0,
          }),
        );
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      pending.then(
        (spaces) => {
          if (finished) return;
          finished = true;
          signal.removeEventListener("abort", onAbort);
          resolve(spaces);
        },
        (error) => {
          if (finished) return;
          finished = true;
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  private async adaptationContext(projectId: string): Promise<{
    spaces: CoreSpace[];
    defaultLocale: string | null;
  }> {
    const id = encodeURIComponent(projectId);
    const project = await this.request<CoreProject>(`/projects/${id}`);
    this.principalId = project.authorization.principalId;
    const spaces = await this.loadSpacesFor(projectId);
    return {
      spaces,
      defaultLocale: project.defaultLocale,
    };
  }

  async listDocuments(
    projectId: string,
    params?: DocumentFilterParams,
    signal?: AbortSignal,
  ): Promise<DocumentListResult> {
    if (
      params?.subtreeRootNodeId &&
      params.subtreeRootNodeId !== "all" &&
      (!params?.spaceId || params.spaceId === "all")
    ) {
      throw new Error(
        "INVALID_FILTER: subtreeRootNodeId filter requires a specific spaceId",
      );
    }
    if (
      !this.capabilities.timestamps &&
      (params?.view === "recent" || params?.view === "stale_draft")
    ) {
      throw new Error(
        "UNAVAILABLE_VIEW: 正式契约未提供文档更新时间戳口径，最近更新/长期草稿视图在真实模式下不可用",
      );
    }

    const id = encodeURIComponent(projectId);
    const serverParams: Record<string, string> = {};
    if (params?.spaceId && params.spaceId !== "all") {
      serverParams.spaceId = params.spaceId;
      if (params.subtreeRootNodeId && params.subtreeRootNodeId !== "all") {
        serverParams.subtreeRootNodeId = params.subtreeRootNodeId;
      }
    }
    const [project, documents, spaces] = await Promise.all([
      this.request<CoreProject>(`/projects/${id}`, { signal }),
      this.listAll<CoreDocument>(
        `/projects/${id}/documents`,
        (p) => p.items,
        signal,
        serverParams,
      ),
      this.loadSpacesFor(projectId, signal),
    ]);
    signal?.throwIfAborted();
    this.principalId = project.authorization.principalId;

    const universe = documents.map((d) =>
      adaptCoreDocumentToItem(d, spaces, project.defaultLocale),
    );
    const summary = summarizeDocuments(universe);
    const filtered = filterDocumentItems(universe, params, {
      isMine: (item) => this.isMine(item),
      hasTimestamps: this.capabilities.timestamps,
    });

    return { documents: filtered, summary, nextCursor: null };
  }

  private documentPageQuery(
    params: DocumentPageParams,
    principalId?: string | null,
  ): Record<string, string> {
    const query: Record<string, string> = {};
    if (params.search?.trim()) query.q = params.search.trim();
    if (params.spaceId && params.spaceId !== "all") {
      query.spaceId = params.spaceId;
      if (params.subtreeRootNodeId && params.subtreeRootNodeId !== "all") {
        query.subtreeRootNodeId = params.subtreeRootNodeId;
      }
    }
    // The formal list contract accepts draft/in_review/approved only;
    // archived remains a client-side projection over the returned page.
    if (
      params.editorialState &&
      params.editorialState !== "all" &&
      params.editorialState !== "archived"
    ) {
      query.editorialState = params.editorialState;
    }
    if (params.audience && params.audience !== "all") {
      query.audience =
        AUDIENCE_CONTRACT_ENUM[params.audience] ?? params.audience;
    }
    if (params.locale && params.locale !== "all") query.locale = params.locale;
    if (params.owner && params.owner !== "all")
      query.ownerUserId = params.owner;
    if (
      params.assignedReviewerUserId &&
      params.assignedReviewerUserId !== "all"
    ) {
      query.assignedReviewerUserId = params.assignedReviewerUserId;
    } else if (params.view === "assigned_to_me") {
      query.assignedReviewerUserId = "me";
    }
    if (params.hasOpenAnnotations !== undefined) {
      query.hasOpenAnnotations = String(params.hasOpenAnnotations);
    }
    if (params.view === "owned_by_me") {
      if (principalId) query.ownerUserId = principalId;
    } else if (params.view === "in_review") {
      query.editorialState = "in_review";
    } else if (params.view === "pending_review") {
      query.editorialState = "in_review";
    }
    if (params.sort) query.sort = params.sort;
    if (params.order) query.order = params.order;
    if (params.limit) query.limit = String(params.limit);
    if (params.cursor) query.cursor = params.cursor;
    return query;
  }

  async listDocumentsPage(
    projectId: string,
    params: DocumentPageParams = {},
    signal?: AbortSignal,
  ): Promise<DocumentListResult> {
    if (
      params.subtreeRootNodeId &&
      params.subtreeRootNodeId !== "all" &&
      (!params.spaceId || params.spaceId === "all")
    ) {
      throw new Error(
        "INVALID_FILTER: subtreeRootNodeId filter requires a specific spaceId",
      );
    }
    const id = encodeURIComponent(projectId);
    const project = await this.request<CoreProject>(`/projects/${id}`, {
      signal,
    });
    signal?.throwIfAborted();
    this.principalId = project.authorization.principalId;
    const query = this.documentPageQuery(
      params,
      project.authorization.principalId,
    );
    const qs = new URLSearchParams(query).toString();
    const [page, spaces] = await Promise.all([
      this.request<{
        items: CoreDocument[];
        nextCursor: string | null;
        total?: number;
      }>(`/projects/${id}/documents${qs ? `?${qs}` : ""}`, { signal }),
      this.loadSpacesFor(projectId, signal),
    ]);
    signal?.throwIfAborted();
    let documents = page.items.map((d) =>
      adaptCoreDocumentToItem(d, spaces, project.defaultLocale),
    );
    if (params.view === "my" || params.view === "owned_by_me") {
      documents = documents.filter((d) => this.isMine(d));
    } else if (
      params.view === "pending_review" ||
      params.view === "in_review"
    ) {
      documents = documents.filter(hasInReviewVariant);
    } else if (params.editorialState === "archived") {
      documents = documents.filter((d) => d.editorialState === "archived");
    }
    if (params.owner && params.owner !== "all") {
      documents = documents.filter((d) => d.ownerUserId === params.owner);
    }
    return {
      documents,
      // Page-local projection only; DocumentManagementView renders the
      // Project-wide summary from its separate `getDocumentSummary` read.
      summary: summarizeDocuments(documents),
      nextCursor: page.nextCursor,
      total: page.total ?? documents.length,
    };
  }

  async getDocumentSummary(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<DocumentSummaryCounts> {
    const id = encodeURIComponent(projectId);
    const count = async (editorialState?: string) => {
      const query = new URLSearchParams({ limit: "1" });
      if (editorialState) query.set("editorialState", editorialState);
      const data = await this.request<{ total?: number }>(
        `/projects/${id}/documents?${query.toString()}`,
        { signal },
      );
      return data.total ?? 0;
    };
    const [total, draft, inReview, approved] = await Promise.all([
      count(),
      count("draft"),
      count("in_review"),
      count("approved"),
    ]);
    return {
      total,
      draft,
      inReview,
      approved,
      archived: Math.max(0, total - draft - inReview - approved),
    };
  }

  async createDocument(
    input: CreateDocumentInput,
    key: string = randomId(),
  ): Promise<DocumentItem> {
    if (!input.spaceId) {
      throw new Error(
        "VALIDATION_FAILED: spaceId is required to create a document",
      );
    }
    if (!input.title || input.title.trim() === "") {
      throw new Error("VALIDATION_FAILED: title cannot be empty");
    }
    const audience = AUDIENCE_CONTRACT_ENUM[input.audience];
    if (!audience) {
      throw new Error(
        `VALIDATION_FAILED: audience '${input.audience}' is not part of the formal contract enum`,
      );
    }

    const title = input.title.trim();
    const payload: Record<string, unknown> = {
      locale: input.locale,
      title,
      audience,
      body: {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: "intro",
            content: [{ type: "text", text: title }],
          },
        ],
      },
    };
    if (input.slug !== undefined) payload.slug = input.slug;
    if (input.parentNodeId !== undefined)
      payload.parentNodeId = input.parentNodeId;
    if (input.position !== undefined) payload.position = input.position;

    const response = await this.request<CoreDocument>(
      `/spaces/${encodeURIComponent(input.spaceId)}/documents`,
      {
        intent: "create",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify(payload),
      },
    );
    const context = await this.adaptationContext(input.projectId);
    return adaptCoreDocumentToItem(
      response,
      context.spaces,
      context.defaultLocale,
    );
  }

  async duplicateDocument(
    documentId: string,
    input: CoreDuplicateDocumentRequest,
    key: string = randomId(),
  ): Promise<DocumentItem> {
    const response = await this.request<CoreDocument>(
      `/documents/${encodeURIComponent(documentId)}/duplicate`,
      {
        intent: "duplicate",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify(input),
      },
    );
    const context = await this.adaptationContext(response.projectId);
    return adaptCoreDocumentToItem(
      response,
      context.spaces,
      context.defaultLocale,
    );
  }

  async createDocumentVariant(
    documentId: string,
    input: CoreCreateDocumentVariantRequest,
    key: string = randomId(),
  ): Promise<DocumentItem> {
    const response = await this.request<CoreDocument>(
      `/documents/${encodeURIComponent(documentId)}/variants`,
      {
        intent: "variant",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify(input),
      },
    );
    const context = await this.adaptationContext(response.projectId);
    return adaptCoreDocumentToItem(
      response,
      context.spaces,
      context.defaultLocale,
    );
  }

  async bulkOperateDocuments(
    projectId: string,
    input: BulkDocumentOperation,
    idempotencyKey?: string,
  ): Promise<BulkDocumentOperationResult> {
    const id = encodeURIComponent(projectId);
    const key =
      idempotencyKey ??
      (input.action === "submit_review" ? randomId() : undefined);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (key) headers["Idempotency-Key"] = key;
    const url = `${this.baseUrl}/projects/${id}/documents/bulk`;
    const { data } = await requestJson<BulkDocumentOperationResult>(url, {
      method: "POST",
      headers: { ...this.getHeaders(), ...headers },
      body: JSON.stringify(input),
      errorFactory: (status, body, failedUrl) =>
        bulkDocumentHttpError(status, body, failedUrl),
    });
    return data;
  }
}

// P8-T021: type-only compatibility re-exports for callers that still import
// these types from the service module. Erased at compile time, no runtime bytes.
export type { DefaultDocumentService } from "../fixtures/services/documentServiceFixture.ts";

// Production-safe default (P8-T021): the fixture default now lives in
// fixtures/services/documentServiceFixture.ts and is loaded only in demo mode.
export const defaultDocumentService = new HttpDocumentService();
