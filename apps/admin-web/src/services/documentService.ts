import { contentSlugProblem } from "./contentSlug.ts";
/**
 * Document Service Implementation for Project-wide Document Management (P2-T003)
 *
 * 遵循 OpenAPI 0.11.0、ADR-010、ADR-014 与 2026-10-17 批准冻结设计决定：
 * 1. 单行一标识（Single Row per Document Identity）：绝不按 Collection 或 Locale 拆行；
 * 2. 多 Collection membership 聚合：Primary Collection 明确标记；
 * 3. 多语言聚合：同一 Document 下聚合展示所有 DocumentVariant；
 * 4. 编校状态：严格仅限 draft / in_review / approved / archived，禁止使用全局 published；
 * 5. 筛选约束：Collection Filter 必须依赖 Space Filter（未指定 Space 时拒绝或报错）；
 * 6. 权限隔离：遵循同形 404/403 掩码。
 *
 * P2-T015：补齐真实 Core HTTP 实现（`HttpDocumentService`），只消费既有 OpenAPI
 * 0.11.0 操作（listProjectDocuments / listSpaces / listCollections /
 * listProjectVersions / createDocument），不新增契约操作、领域模型或迁移。
 * Fixture 与 HTTP 两个实现共享同一套筛选/统计语义（`filterDocumentItems`），
 * 保证演示模式与真实模式的筛选口径一致；真实模式对契约没有口径的字段
 * （摘要、负责人显示名、更新时间戳）如实留空，不伪造数据。
 */

import { apiFetch } from "./http.ts";
import type {
  CoreDocument,
  CoreProject,
  CoreSpace,
  CoreSpaceIdentity,
  CoreCollection,
} from "./coreApiTypes.ts";
import type {
  DocumentItem,
  SpaceItem,
  CollectionItem,
  DocumentFilterParams,
  DocumentSummaryCounts,
  EditorialState,
} from "../types.ts";
import {
  FIXTURE_DOCUMENTS,
  FIXTURE_SPACES,
  FIXTURE_COLLECTIONS,
} from "../fixtures/mockData.ts";

/**
 * 将 CoreDocument 领域模型适配映射为前端 DocumentItem 视图模型。
 *
 * P2-T015 起该适配同时服务真实 Core 读取（HttpDocumentService），因此遵循
 * T014 确立的"不发明统计"纪律：正式契约没有口径的字段（文档摘要、负责人
 * 显示名/团队、更新时间戳）如实留空，由视图渲染显式的"未开放"状态，不伪造。
 *
 * 行内展示的"首要 variant"优先取 Project defaultLocale 对应语言，缺失时按
 * 契约的 locale 升序取首个；applicableProductVersionIds 通过项目版本注册表
 * 映射为展示 key（未登记的 id 原样保留，不猜测）。
 */
export function adaptCoreDocumentToItem(
  core: CoreDocument,
  spaces: CoreSpaceIdentity[],
  collections: CoreCollection[],
  versionKeys?: Map<string, string>,
  defaultLocale?: string | null,
): DocumentItem {
  const space = spaces.find((s) => s.spaceId === core.spaceId);
  const spaceName = space ? space.name : core.spaceId;

  // 聚合多 Collection membership；名称解析不到时如实展示集合 id
  const mappedCollections = core.membership.collectionIds.map((colId) => {
    const col = collections.find((c) => c.collectionId === colId);
    return {
      id: colId,
      name: col ? col.name : colId,
      isPrimary: colId === core.membership.primaryCollectionId,
    };
  });

  // 首要 variant：Project defaultLocale 优先，否则契约 locale 升序首个
  const primaryVariant =
    core.variants.find((v) => v.locale === defaultLocale) ?? core.variants[0];
  const editorialState = (primaryVariant?.editorialState ??
    "draft") as EditorialState;

  // 计算修订说明文本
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

  // 收集所有语言
  const locales = core.variants.map((v) => v.locale);

  // 收集版本（id → 展示 key）与受众；契约没有的字段留空，不伪造
  const applicableVersions = Array.from(
    new Set(
      core.variants.flatMap(
        (v) =>
          v.applicableProductVersionIds?.map(
            (id) => versionKeys?.get(id) ?? id,
          ) ?? [],
      ),
    ),
  );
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
    title: primaryVariant?.title ?? "无标题文档",
    summary: "",
    editorialState,
    revisionText,
    approvedRevision: primaryVariant?.approvedRevision ?? null,
    reviewRevision: primaryVariant?.reviewRevision ?? null,
    collections: mappedCollections,
    variants: core.variants.map((v) => ({
      locale: v.locale,
      title: v.title,
      editorialState: v.editorialState as EditorialState,
      approvedRevision: v.approvedRevision,
      reviewRevision: v.reviewRevision,
      audience: v.audience,
      applicableProductVersionIds: v.applicableProductVersionIds,
    })),
    locales,
    applicableVersions,
    audience: primaryVariant?.audience ?? "",
    audiences,
    ownerUserId: core.ownerUserId ?? null,
    ownerName: core.ownerUserId ?? "未分配",
    ownerTeam: "",
    lastUpdated: "",
    lastUpdatedBy: "",
    icon: "article",
  };
}

export interface CreateDocumentInput {
  slug?: string;
  projectId: string;
  spaceId: string;
  title: string;
  locale: string;
  audience: "public" | "customer" | "partner" | "internal" | "private";
  collectionIds?: string[];
  primaryCollectionId?: string | null;
  applicableProductVersionIds?: string[];
}

export interface DocumentCreationContext {
  audience: CreateDocumentInput["audience"];
  locale: string;
  collections: CollectionItem[];
}

export interface DocumentListResult {
  documents: DocumentItem[];
  summary: DocumentSummaryCounts;
  nextCursor: string | null;
}

/** 该服务实现真实可用的筛选口径（契约未提供的维度由视图显式标记不可用）。 */
export interface DocumentServiceCapabilities {
  /** 契约是否提供更新时间戳口径（"最近更新"/"长期草稿"快捷视图依赖）。 */
  timestamps: boolean;
  /** 契约是否提供成员名册/负责人显示名（"负责人"筛选依赖，Phase 7 前未开放）。 */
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
  listSpaces(projectId: string): Promise<SpaceItem[]>;
  listCollections(spaceId: string): Promise<CollectionItem[]>;
  /** 适用版本筛选选项（契约 ProjectVersion.key；fixture 模式为演示键位）。 */
  listVersions(projectId: string): Promise<string[]>;
  /** "我的文档"快捷视图判定：fixture 按演示负责人，HTTP 按 ownerUserId 与当前主体比对。 */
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
}

/**
 * 真实 Core 读取语义下的错误映射：只描述读取语义（401 未连接 / 403 无权 /
 * 404 同形掩码 / 409 归档冻结 / 422 非法筛选），消息不包含资源路径或名称。
 */
export function documentHttpError(
  status: number,
  body: unknown,
  url: string,
  intent: "read" | "create" = "read",
): Error & { status: number; code?: string; url?: string } {
  const problem = (body ?? {}) as { code?: string };
  const message =
    status === 401
      ? "登录凭证缺失或已过期，请重新登录"
      : status === 403
        ? intent === "create"
          ? "当前账号无权在该知识空间创建文档"
          : "当前账号无权读取该项目的文档列表"
        : status === 404
          ? "目标不存在或不可见（同形 404，不区分无权与缺失）"
          : status === 409
            ? intent === "create"
              ? "目标已归档冻结：创建被拒绝，请联系项目管理员"
              : "目标已归档冻结：读取保持有效，如持续失败请联系项目管理员"
            : status === 422
              ? intent === "create"
                ? (contentSlugProblem(body) ??
                  "创建请求未通过验证，请检查标题、语言和集合归属。")
                : "筛选条件不被正式契约接受：集合筛选必须先选定所属知识空间"
              : `请求失败（HTTP ${status}）`;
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

/**
 * 快捷视图与筛选的共享判定语义：Fixture 与 HTTP 两个实现复用同一份判定，
 * 保证演示模式与真实模式的筛选口径一致（单行一标识 / 严格四态 / 集合依赖空间）。
 *
 * 真实 Core 表示不提供更新时间戳与负责人显示名，故 `recent` / `stale_draft`
 * 两个依赖时间戳的视图在真实模式下如实不可用（由调用方显式禁用），不伪造数据。
 */
export interface DocumentViewSemantics {
  /** "我的文档"：真实模式按当前主体是否为负责人判定。 */
  isMine: (item: DocumentItem) => boolean;
  /** 是否提供更新时间戳口径（真实 Core 不提供）。 */
  hasTimestamps: boolean;
}

/**
 * 共享筛选管线：先按快捷视图，再依次应用搜索/空间/集合/状态/版本/受众/语言/负责人。
 * 集合筛选必须先选定空间（ADR-014 与 OpenAPI 422 规则），否则拒绝。
 */
export function filterDocumentItems(
  source: DocumentItem[],
  params: DocumentFilterParams | undefined,
  semantics: DocumentViewSemantics,
): DocumentItem[] {
  let result = source;

  // 1. 快捷视图过滤 (Saved Views)
  if (params?.view && params.view !== "all") {
    switch (params.view) {
      case "my":
        result = result.filter(semantics.isMine);
        break;
      case "pending_review":
        result = result.filter((d) => d.editorialState === "in_review");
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

  // 2. 搜索词过滤 (标题、摘要、负责人)
  if (params?.search && params.search.trim() !== "") {
    const q = params.search.toLowerCase().trim();
    result = result.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.summary.toLowerCase().includes(q) ||
        d.ownerName.toLowerCase().includes(q) ||
        d.spaceName.toLowerCase().includes(q),
    );
  }

  // 3. 知识空间过滤
  if (params?.spaceId && params.spaceId !== "all") {
    result = result.filter((d) => d.spaceId === params.spaceId);
  }

  // 4. 集合过滤
  if (params?.collectionId && params.collectionId !== "all") {
    result = result.filter((d) =>
      d.collections.some((col) => col.id === params.collectionId),
    );
  }

  // 5. 编校状态过滤 (严格禁止 published)
  if (params?.editorialState && params.editorialState !== "all") {
    const targetState = params.editorialState;
    if (!["draft", "in_review", "approved", "archived"].includes(targetState)) {
      throw new Error(
        `INVALID_EDITORIAL_STATE: '${targetState}' is not a valid editorial state. 'published' is strictly prohibited.`,
      );
    }
    result = result.filter((d) => d.editorialState === targetState);
  }

  // 6. 版本过滤
  if (params?.version && params.version !== "all") {
    result = result.filter(
      (d) =>
        d.applicableVersions.includes(params.version!) ||
        d.applicableVersions.includes("全版本"),
    );
  }

  // 7. 受众过滤
  if (params?.audience && params.audience !== "all") {
    result = result.filter(
      (d) =>
        d.audience.toLowerCase() === params.audience!.toLowerCase() ||
        d.audiences.some(
          (a) => a.toLowerCase() === params.audience!.toLowerCase(),
        ),
    );
  }

  // 8. 语言过滤
  if (params?.locale && params.locale !== "all") {
    result = result.filter((d) => d.locales.includes(params.locale!));
  }

  // 9. 负责人过滤
  if (params?.owner && params.owner !== "all") {
    result = result.filter((d) => d.ownerName.includes(params.owner!));
  }

  return result;
}

/** 态势统计：按项目全量（授权可见集合）计数，不受当前临时筛选影响。 */
export function summarizeDocuments(
  source: DocumentItem[],
): DocumentSummaryCounts {
  return {
    total: source.length,
    draft: source.filter((d) => d.editorialState === "draft").length,
    inReview: source.filter((d) => d.editorialState === "in_review").length,
    approved: source.filter((d) => d.editorialState === "approved").length,
    archived: source.filter((d) => d.editorialState === "archived").length,
  };
}

/** Fixture 演示语义：负责人判定沿用演示名册（李文华），演示数据自带时间戳口径。 */
const FIXTURE_DOCUMENT_SEMANTICS: DocumentViewSemantics = {
  isMine: (item) =>
    item.ownerName.includes("李文华") || item.lastUpdatedBy.includes("李文华"),
  hasTimestamps: true,
};

/** Fixture 演示键位（与 T003 冻结的工具栏选项一致）。 */
const FIXTURE_VERSION_OPTIONS = ["v3.0", "v2.1", "v1.x", "全版本"];

export class DefaultDocumentService implements DocumentService {
  readonly demo = true;
  readonly capabilities: DocumentServiceCapabilities = {
    timestamps: true,
    ownerDirectory: true,
  };
  private documents: DocumentItem[];
  private spaces: SpaceItem[];
  private collections: CollectionItem[];

  constructor(
    initialDocuments: DocumentItem[] = FIXTURE_DOCUMENTS,
    initialSpaces: SpaceItem[] = FIXTURE_SPACES,
    initialCollections: CollectionItem[] = FIXTURE_COLLECTIONS,
  ) {
    this.documents = [...initialDocuments];
    this.spaces = [...initialSpaces];
    this.collections = [...initialCollections];
  }

  isMine(item: DocumentItem): boolean {
    return FIXTURE_DOCUMENT_SEMANTICS.isMine(item);
  }

  async listSpaces(projectId: string): Promise<SpaceItem[]> {
    return this.spaces.filter((s) => s.projectId === projectId);
  }

  async listCollections(spaceId: string): Promise<CollectionItem[]> {
    if (!spaceId || spaceId === "all") {
      return [];
    }
    return this.collections.filter((c) => c.spaceId === spaceId);
  }

  async getCreationContext(
    projectId: string,
    spaceId: string,
  ): Promise<DocumentCreationContext> {
    const space = this.spaces.find(
      (item) => item.id === spaceId && item.projectId === projectId,
    );
    return {
      audience: space?.defaultAudience ?? "customer",
      locale: space?.defaultLocale ?? "zh-CN",
      collections: await this.listCollections(spaceId),
    };
  }

  async listVersions(): Promise<string[]> {
    return [...FIXTURE_VERSION_OPTIONS];
  }

  async listDocuments(
    projectId: string,
    params?: DocumentFilterParams,
  ): Promise<DocumentListResult> {
    // 关键领域约束与 OpenAPI/ADR-014 校验：
    // collectionId 筛选必须且只能在指定 spaceId 时有效；未指定 Space 却传入 Collection 时拒绝
    if (
      params?.collectionId &&
      params.collectionId !== "all" &&
      (!params?.spaceId || params.spaceId === "all")
    ) {
      throw new Error(
        "INVALID_FILTER: collectionId filter requires a specific spaceId",
      );
    }

    // 项目全量授权集合：态势统计的计数基数（不受当前临时筛选影响，T003 冻结口径）
    const universe = this.documents.filter((d) => d.projectId === projectId);
    const summary = summarizeDocuments(universe);
    // Fixture 与 HTTP 两个实现共享同一套筛选管线，保证口径一致
    const documents = filterDocumentItems(
      universe,
      params,
      FIXTURE_DOCUMENT_SEMANTICS,
    );

    return {
      documents,
      summary,
      nextCursor: null,
    };
  }

  async createDocument(input: CreateDocumentInput): Promise<DocumentItem> {
    if (!input.spaceId) {
      throw new Error(
        "VALIDATION_FAILED: spaceId is required to create a document",
      );
    }
    if (!input.title || input.title.trim() === "") {
      throw new Error("VALIDATION_FAILED: title cannot be empty");
    }

    const space = this.spaces.find((s) => s.id === input.spaceId);
    if (!space) {
      throw new Error("NOT_FOUND: owning Space does not exist");
    }

    const docId = `doc-${Date.now()}`;
    const selectedCols: { id: string; name: string; isPrimary: boolean }[] = [];

    if (input.collectionIds && input.collectionIds.length > 0) {
      for (const colId of input.collectionIds) {
        const col = this.collections.find(
          (c) => c.id === colId && c.spaceId === input.spaceId,
        );
        if (col) {
          selectedCols.push({
            id: col.id,
            name: col.name,
            isPrimary: col.id === input.primaryCollectionId,
          });
        }
      }
    }

    const newDoc: DocumentItem = {
      id: docId,
      slug: input.slug,
      projectId: input.projectId,
      spaceId: input.spaceId,
      spaceName: space.name,
      title: input.title.trim(),
      summary: "新创建的知识文档",
      editorialState: "draft",
      revisionText: "初稿草稿",
      approvedRevision: null,
      reviewRevision: null,
      collections: selectedCols,
      variants: [
        {
          locale: input.locale,
          title: input.title.trim(),
          editorialState: "draft",
          approvedRevision: null,
          reviewRevision: null,
          audience: input.audience,
          applicableProductVersionIds: input.applicableProductVersionIds ?? [
            "v3.0",
          ],
        },
      ],
      locales: [input.locale],
      applicableVersions: input.applicableProductVersionIds ?? ["v3.0"],
      audience: input.audience,
      audiences: [input.audience],
      ownerUserId: "user-current",
      ownerName: "李文华",
      ownerTeam: "知识架构主管 · Admin",
      lastUpdated: "刚刚",
      lastUpdatedBy: "李文华",
      icon: "article",
    };

    this.documents = [newDoc, ...this.documents];
    return newDoc;
  }
}

// ---------------------------------------------------------------------------
// HTTP implementation against the formal OpenAPI 0.11.0 contract (P2-T015)
// ---------------------------------------------------------------------------

/** 前端受众值 → 正式契约 Audience 枚举（契约只接受首字母大写形式）。 */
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

/** listProjectVersions 响应中本服务消费的最小字段（其余字段按契约存在）。 */
interface CoreProjectVersionRef {
  versionId: string;
  key: string;
}

/** 真实 Core 文档管理聚合列表（T003 列表的正式契约读取路径）。 */
export class HttpDocumentService implements DocumentService {
  readonly demo = false;
  readonly capabilities: DocumentServiceCapabilities = {
    // 正式契约的 Document 表示不含更新时间戳，也没有成员名册（Phase 7 未开放）
    timestamps: false,
    ownerDirectory: false,
  };
  private readonly baseUrl: string;
  private readonly getHeaders: () => Record<string, string>;
  /** 当前请求主体（来自契约 Project.authorization.principalId），用于"我的文档"判定。 */
  private principalId: string | null = null;
  /** 会话内引用数据缓存：Space/Collection/Version 在文档创建前后不变。 */
  private spacesPromise: Promise<CoreSpace[]> | null = null;
  private versionsPromise: Promise<CoreProjectVersionRef[]> | null = null;
  private collectionsPromises = new Map<string, Promise<CoreCollection[]>>();

  constructor(
    baseUrl = "/api/v1",
    getHeaders: () => Record<string, string> = () => ({}),
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.getHeaders = getHeaders;
  }

  private async request<T>(
    endpoint: string,
    init?: RequestInit & { intent?: "read" | "create" },
  ): Promise<T> {
    const url = `${this.baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    const { intent, ...fetchInit } = init ?? {};
    const res = await apiFetch(url, {
      ...fetchInit,
      headers: new Headers({
        Accept: "application/json",
        ...this.getHeaders(),
        ...init?.headers,
      }),
    });
    if (!res.ok) {
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        // problem+json parse failure keeps the status-only message
      }
      throw documentHttpError(res.status, body, url, init?.intent ?? "read");
    }
    return (await res.json()) as T;
  }

  /** 列表全量分页（limit=100 + cursor），计数覆盖授权可见全集。 */
  private async listAll<T>(
    endpoint: string,
    pick: (page: { items: T[]; nextCursor: string | null }) => T[],
    signal?: AbortSignal,
  ): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const page = await this.request<{
        items: T[];
        nextCursor: string | null;
      }>(`${endpoint}?${query.toString()}`, { signal });
      items.push(...pick(page));
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  }

  isMine(item: DocumentItem): boolean {
    return this.principalId !== null && item.ownerUserId === this.principalId;
  }

  async listSpaces(projectId: string): Promise<SpaceItem[]> {
    const spaces = await this.loadSpacesFor(projectId);
    return spaces.map((s) => ({
      id: s.spaceId,
      projectId: s.projectId,
      name: s.name,
      lifecycle: s.lifecycle,
      role: s.authorization.role,
    }));
  }

  async listCollections(spaceId: string): Promise<CollectionItem[]> {
    if (!spaceId || spaceId === "all") {
      return [];
    }
    const cols = await this.loadCollectionsFor(spaceId);
    return cols.map((c) => ({
      id: c.collectionId,
      spaceId: c.spaceId,
      projectId: c.projectId,
      parentId: c.parentId,
      name: c.name,
    }));
  }

  async listVersions(projectId: string): Promise<string[]> {
    const versions = await this.loadVersionsFor(projectId);
    return versions.map((v) => v.key);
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
    const [locale, collections] = await Promise.all([
      space.defaultLocale ??
        this.request<CoreProject>(
          `/projects/${encodeURIComponent(projectId)}`,
          { signal },
        ).then((project) => {
          if (project.lifecycle === "archived")
            throw new Error("项目已归档，无法创建文档。");
          return project.defaultLocale;
        }),
      this.listAll<CoreCollection>(
        `${endpoint}/collections`,
        (page) => page.items,
        signal,
      ),
    ]);
    if (!signal?.aborted)
      this.collectionsPromises.set(spaceId, Promise.resolve(collections));
    return {
      audience: audience as CreateDocumentInput["audience"],
      locale,
      collections: collections.map((collection) => ({
        id: collection.collectionId,
        spaceId: collection.spaceId,
        projectId: collection.projectId,
        parentId: collection.parentId,
        name: collection.name,
      })),
    };
  }

  private loadSpacesFor(projectId: string): Promise<CoreSpace[]> {
    const id = encodeURIComponent(projectId);
    this.spacesPromise ??= this.listAll<CoreSpace>(
      `/projects/${id}/spaces`,
      (p) => p.items,
    );
    return this.spacesPromise;
  }

  private loadVersionsFor(projectId: string): Promise<CoreProjectVersionRef[]> {
    const id = encodeURIComponent(projectId);
    this.versionsPromise ??= this.listAll<CoreProjectVersionRef>(
      `/projects/${id}/versions`,
      (p) => p.items,
    );
    return this.versionsPromise;
  }

  private loadCollectionsFor(spaceId: string): Promise<CoreCollection[]> {
    const cached = this.collectionsPromises.get(spaceId);
    if (cached) return cached;
    const promise = this.listAll<CoreCollection>(
      `/spaces/${encodeURIComponent(spaceId)}/collections`,
      (p) => p.items,
    );
    this.collectionsPromises.set(spaceId, promise);
    return promise;
  }

  private async adaptationContext(projectId: string): Promise<{
    spaces: CoreSpace[];
    collections: CoreCollection[];
    versionKeys: Map<string, string>;
    defaultLocale: string | null;
  }> {
    const id = encodeURIComponent(projectId);
    const project = await this.request<CoreProject>(`/projects/${id}`);
    this.principalId = project.authorization.principalId;
    const [spaces, versions] = await Promise.all([
      this.loadSpacesFor(projectId),
      this.loadVersionsFor(projectId),
    ]);
    const versionKeys = new Map(versions.map((v) => [v.versionId, v.key]));
    return {
      spaces,
      collections: [],
      versionKeys,
      defaultLocale: project.defaultLocale,
    };
  }

  async listDocuments(
    projectId: string,
    params?: DocumentFilterParams,
    signal?: AbortSignal,
  ): Promise<DocumentListResult> {
    // ADR-014 / OpenAPI 422：集合筛选必须且只能依附一个具体知识空间
    if (
      params?.collectionId &&
      params.collectionId !== "all" &&
      (!params?.spaceId || params.spaceId === "all")
    ) {
      throw new Error(
        "INVALID_FILTER: collectionId filter requires a specific spaceId",
      );
    }
    // 正式契约没有更新时间戳口径：依赖时间戳的快捷视图在发起读取前即拒绝，
    // 不伪造成"全部文档"或其他口径（视图层同时禁用入口）。
    if (
      !this.capabilities.timestamps &&
      (params?.view === "recent" || params?.view === "stale_draft")
    ) {
      throw new Error(
        "UNAVAILABLE_VIEW: 正式契约未提供文档更新时间戳口径，最近更新/长期草稿视图在真实模式下不可用",
      );
    }

    const id = encodeURIComponent(projectId);
    const project = await this.request<CoreProject>(`/projects/${id}`, {
      signal,
    });
    const [documents, spaces, versions] = await Promise.all([
      this.listAll<CoreDocument>(
        `/projects/${id}/documents`,
        (p) => p.items,
        signal,
      ),
      this.loadSpacesFor(projectId),
      this.loadVersionsFor(projectId),
    ]);
    // 集合归属名称：按文档出现的知识空间逐个读取（契约的 listCollections 为空间级）
    const spacesWithReadAccess = new Set(spaces.map((space) => space.spaceId));
    const referencedSpaces = [
      ...new Set(documents.map((d) => d.spaceId)),
    ].filter((spaceId) => spacesWithReadAccess.has(spaceId));
    const collectionsPerSpace = await Promise.all(
      referencedSpaces.map((sid) => this.loadCollectionsFor(sid)),
    );
    signal?.throwIfAborted();
    this.principalId = project.authorization.principalId;
    const collections = collectionsPerSpace.flat();
    const versionKeys = new Map(versions.map((v) => [v.versionId, v.key]));

    // 授权可见全集：Core 已按有效 Space/Document 权限过滤后才返回标题与计数
    const universe = documents.map((d) =>
      adaptCoreDocumentToItem(
        d,
        spaces,
        collections,
        versionKeys,
        project.defaultLocale,
      ),
    );
    // 态势统计与 T003 冻结口径一致：项目全量计数，不受临时筛选影响
    const summary = summarizeDocuments(universe);
    const filtered = filterDocumentItems(universe, params, {
      isMine: (item) => this.isMine(item),
      hasTimestamps: this.capabilities.timestamps,
    });

    return { documents: filtered, summary, nextCursor: null };
  }

  async createDocument(
    input: CreateDocumentInput,
    key: string = crypto.randomUUID(),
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

    // 创建初始 KDoc 草稿正文：一个以标题开头的段落（正式 KDoc V1，块 id 稳定）
    const title = input.title.trim();
    const response = await this.request<CoreDocument>(
      `/spaces/${encodeURIComponent(input.spaceId)}/documents`,
      {
        intent: "create",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // 契约要求所有 POST 携带幂等键（minLength 16, [A-Za-z0-9_-]+）
          "Idempotency-Key": key,
        },
        body: JSON.stringify({
          locale: input.locale,
          title,
          audience,
          slug: input.slug,
          // 适用产品版本：创建时省略即继承 Project 默认（AGENTS：默认产品版本只影响新建初始值）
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
          membership: {
            collectionIds: input.collectionIds ?? [],
            primaryCollectionId: input.primaryCollectionId ?? null,
          },
        }),
      },
    );
    const context = await this.adaptationContext(input.projectId);
    const spaceCollections = await this.loadCollectionsFor(input.spaceId);
    return adaptCoreDocumentToItem(
      response,
      context.spaces,
      spaceCollections,
      context.versionKeys,
      context.defaultLocale,
    );
  }
}

export const defaultDocumentService = new DefaultDocumentService();
