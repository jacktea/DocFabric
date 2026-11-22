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

import { apiFetch } from "./http.ts";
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
  SpaceNodeAncestor,
  SpaceTreeNodeItem,
} from "../types.ts";
import {
  FIXTURE_DOCUMENTS,
  FIXTURE_SPACES,
  FIXTURE_SPACE_FOLDERS,
} from "../fixtures/mockData.ts";

/**
 * 将 CoreDocument 领域模型适配映射为前端 DocumentItem 视图模型。
 *
 * 遵循不发明统计纪律：正式契约没有口径的字段（文档摘要、负责人
 * 显示名/团队、更新时间戳）如实留空，由视图渲染显式的"未开放"状态，不伪造。
 */
export function adaptCoreDocumentToItem(
  core: CoreDocument,
  spaces: CoreSpaceIdentity[],
  versionKeys?: Map<string, string>,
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
    parentNodeId: core.parentNodeId ?? null,
    position: core.position ?? 1,
    ancestorPath: (core.ancestorPath ?? []).map((ancestor) => ({
      nodeId: ancestor.nodeId,
      kind: ancestor.kind,
      title: ancestor.title,
      slug: ancestor.slug,
    })),
    title: primaryVariant?.title ?? "无标题文档",
    summary: "",
    editorialState,
    revisionText,
    approvedRevision: primaryVariant?.approvedRevision ?? null,
    reviewRevision: primaryVariant?.reviewRevision ?? null,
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
  parentNodeId?: string | null;
  position?: number;
  applicableProductVersionIds?: string[];
}

export interface DocumentCreationContext {
  audience: CreateDocumentInput["audience"];
  locale: string;
  treeNodes: SpaceTreeNodeItem[];
}

export interface DocumentListResult {
  documents: DocumentItem[];
  summary: DocumentSummaryCounts;
  nextCursor: string | null;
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
  listSpaces(projectId: string): Promise<SpaceItem[]>;
  listVersions(projectId: string): Promise<string[]>;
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
}

/**
 * 真实 Core 读写语义下的错误映射，消息不包含未授权资源的路径或名称。
 */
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
        "请求未通过验证，请检查标题、语言、位置或适用版本设置。";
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

  if (params?.version && params.version !== "all") {
    result = result.filter(
      (d) =>
        d.applicableVersions.includes(params.version!) ||
        d.applicableVersions.includes("全版本"),
    );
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
    result = result.filter((d) => d.ownerName.includes(params.owner!));
  }

  return result;
}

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

const FIXTURE_DOCUMENT_SEMANTICS: DocumentViewSemantics = {
  isMine: (item) =>
    item.ownerName.includes("李文华") || item.lastUpdatedBy.includes("李文华"),
  hasTimestamps: true,
};

const FIXTURE_VERSION_OPTIONS = ["v3.0", "v2.1", "v1.x", "全版本"];

export class DefaultDocumentService implements DocumentService {
  readonly demo = true;
  readonly capabilities: DocumentServiceCapabilities = {
    timestamps: true,
    ownerDirectory: true,
  };
  private documents: DocumentItem[];
  private spaces: SpaceItem[];
  private folders: Record<string, SpaceTreeNodeItem[]>;

  constructor(
    initialDocuments: DocumentItem[] = FIXTURE_DOCUMENTS,
    initialSpaces: SpaceItem[] = FIXTURE_SPACES,
    initialFolders: Record<string, SpaceTreeNodeItem[]> = FIXTURE_SPACE_FOLDERS,
  ) {
    this.documents = JSON.parse(JSON.stringify(initialDocuments));
    this.spaces = JSON.parse(JSON.stringify(initialSpaces));
    this.folders = JSON.parse(JSON.stringify(initialFolders));
  }

  isMine(item: DocumentItem): boolean {
    return FIXTURE_DOCUMENT_SEMANTICS.isMine(item);
  }

  async listSpaces(projectId: string): Promise<SpaceItem[]> {
    return this.spaces.filter((s) => s.projectId === projectId);
  }

  async getCreationContext(
    projectId: string,
    spaceId: string,
  ): Promise<DocumentCreationContext> {
    const space = this.spaces.find(
      (item) => item.id === spaceId && item.projectId === projectId,
    );
    const folders = this.folders[spaceId] ?? [];
    const docNodes: SpaceTreeNodeItem[] = this.documents
      .filter((d) => d.spaceId === spaceId)
      .map((d) => ({
        nodeId: d.id,
        kind: "document",
        parentNodeId: d.parentNodeId,
        position: d.position,
        etag: `"doc-${d.id}-v1"`,
        name: null,
        slug: d.slug,
        documentId: d.id,
        ownerUserId: d.ownerUserId,
        displayTitle: d.title,
        missingRequestedLocale: false,
        editorialState: d.editorialState,
        variants: d.variants,
      }));
    return {
      audience: space?.defaultAudience ?? "customer",
      locale: space?.defaultLocale ?? "zh-CN",
      treeNodes: [...folders, ...docNodes],
    };
  }

  async listVersions(): Promise<string[]> {
    return [...FIXTURE_VERSION_OPTIONS];
  }

  async listDocuments(
    projectId: string,
    params?: DocumentFilterParams,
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

    const universe = this.documents.filter((d) => d.projectId === projectId);
    const summary = summarizeDocuments(universe);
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

  private buildAncestorPath(
    spaceId: string,
    parentNodeId: string | null,
  ): SpaceNodeAncestor[] {
    if (!parentNodeId) return [];
    const folderList = this.folders[spaceId] ?? [];
    const folderById = new Map(folderList.map((f) => [f.nodeId, f]));
    const docById = new Map(
      this.documents.filter((d) => d.spaceId === spaceId).map((d) => [d.id, d]),
    );
    const path: SpaceNodeAncestor[] = [];
    let currentId: string | null = parentNodeId;
    const seen = new Set<string>();
    while (currentId && !seen.has(currentId)) {
      seen.add(currentId);
      const folder = folderById.get(currentId);
      if (folder) {
        path.unshift({
          nodeId: folder.nodeId,
          kind: "folder",
          title: folder.name ?? folder.nodeId,
          slug: folder.slug,
        });
        currentId = folder.parentNodeId;
        continue;
      }
      const doc = docById.get(currentId);
      if (doc) {
        path.unshift({
          nodeId: doc.id,
          kind: "document",
          title: doc.title,
          slug: doc.slug,
        });
        currentId = doc.parentNodeId;
        continue;
      }
      break;
    }
    return path;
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
    if (space.lifecycle === "archived") {
      throw new Error("409: 目标知识空间已归档");
    }

    const parentNodeId = input.parentNodeId ?? null;
    const siblingCount =
      (this.folders[input.spaceId] ?? []).filter(
        (f) => (f.parentNodeId ?? null) === parentNodeId,
      ).length +
      this.documents.filter(
        (d) =>
          d.spaceId === input.spaceId &&
          (d.parentNodeId ?? null) === parentNodeId,
      ).length;

    const docId = `d_${Date.now().toString(36)}`;
    const newDoc: DocumentItem = {
      id: docId,
      slug: input.slug,
      projectId: input.projectId,
      spaceId: input.spaceId,
      spaceName: space.name,
      parentNodeId,
      position: input.position ?? siblingCount + 1,
      ancestorPath: this.buildAncestorPath(input.spaceId, parentNodeId),
      title: input.title.trim(),
      summary: "新创建的知识文档",
      editorialState: "draft",
      revisionText: "初稿草稿",
      approvedRevision: null,
      reviewRevision: null,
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

  async duplicateDocument(
    documentId: string,
    input: CoreDuplicateDocumentRequest,
  ): Promise<DocumentItem> {
    const source = this.documents.find((d) => d.id === documentId);
    if (!source) throw new Error("404: 源文档不存在");
    const targetSpaceId = input.targetSpaceId ?? source.spaceId;
    const targetSpace = this.spaces.find((s) => s.id === targetSpaceId);
    if (!targetSpace) throw new Error("422: 目标知识空间无效");
    if (targetSpace.lifecycle === "archived") {
      throw new Error("409: 目标知识空间已归档");
    }

    const parentNodeId =
      input.parentNodeId !== undefined
        ? input.parentNodeId
        : targetSpaceId === source.spaceId
          ? source.parentNodeId
          : null;

    const selectedVariants =
      input.localeMode === "single"
        ? source.variants.filter(
            (v) => v.locale === (input.sourceLocale ?? source.locales[0]),
          )
        : source.variants;

    const baseVariants =
      selectedVariants.length > 0 ? selectedVariants : [source.variants[0]];
    const titleOverride = input.title?.trim();
    const clonedVariants = baseVariants.map((v, idx) => ({
      ...v,
      title:
        titleOverride && (idx === 0 || input.localeMode === "single")
          ? titleOverride
          : `${v.title}（副本）`,
      editorialState: "draft" as const,
      approvedRevision: null,
      reviewRevision: null,
    }));

    const newDoc: DocumentItem = {
      ...source,
      id: `d_${Date.now().toString(36)}`,
      slug: source.slug ? `${source.slug}-copy` : undefined,
      spaceId: targetSpaceId,
      spaceName: targetSpace.name,
      parentNodeId,
      position: input.position ?? source.position + 1,
      ancestorPath: this.buildAncestorPath(targetSpaceId, parentNodeId),
      title: clonedVariants[0]?.title ?? `${source.title}（副本）`,
      editorialState: "draft",
      revisionText: "初稿草稿",
      approvedRevision: null,
      reviewRevision: null,
      variants: clonedVariants,
      locales: clonedVariants.map((v) => v.locale),
      ownerUserId: input.copyGovernanceOwner ? source.ownerUserId : null,
      ownerName: input.copyGovernanceOwner ? source.ownerName : "未分配",
      lastUpdated: "刚刚",
      lastUpdatedBy: "李文华",
    };
    this.documents = [newDoc, ...this.documents];
    return newDoc;
  }

  async createDocumentVariant(
    documentId: string,
    input: CoreCreateDocumentVariantRequest,
  ): Promise<DocumentItem> {
    const doc = this.documents.find((d) => d.id === documentId);
    if (!doc) throw new Error("404: 文档不存在");
    if (
      doc.variants.some(
        (v) => v.locale.toLowerCase() === input.locale.toLowerCase(),
      )
    ) {
      throw documentHttpError(
        409,
        { code: "VARIANT_ALREADY_EXISTS" },
        `/documents/${documentId}/variants`,
        "variant",
      );
    }
    const sourceVariant = input.copyFromLocale
      ? doc.variants.find((v) => v.locale === input.copyFromLocale)
      : undefined;
    const title =
      input.title?.trim() ||
      sourceVariant?.title ||
      `${doc.title} (${input.locale})`;
    const newVariant = {
      locale: input.locale,
      title,
      editorialState: "draft" as const,
      approvedRevision: null,
      reviewRevision: null,
      audience: input.audience ?? sourceVariant?.audience ?? doc.audience,
      applicableProductVersionIds:
        input.applicableProductVersionIds ??
        sourceVariant?.applicableProductVersionIds ??
        doc.applicableVersions,
    };
    doc.variants = [...doc.variants, newVariant];
    doc.locales = doc.variants.map((v) => v.locale);
    return JSON.parse(JSON.stringify(doc));
  }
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

interface CoreProjectVersionRef {
  versionId: string;
  key: string;
}

function adaptTreeNode(
  node: CoreSpaceTreeResponse["nodes"][number],
): SpaceTreeNodeItem {
  return {
    nodeId: node.nodeId,
    kind: node.kind,
    parentNodeId: node.parentNodeId,
    position: node.position,
    etag: node.etag,
    name: node.name,
    slug: node.slug,
    documentId: node.documentId,
    ownerUserId: node.ownerUserId,
    displayTitle: node.displayTitle,
    missingRequestedLocale: node.missingRequestedLocale,
    editorialState: node.editorialState,
    variants: (node.variants ?? []).map((v) => ({
      locale: v.locale,
      title: v.title,
      editorialState: v.editorialState as EditorialState,
      approvedRevision: v.approvedRevision,
      reviewRevision: v.reviewRevision,
      audience: v.audience,
      applicableProductVersionIds: v.applicableProductVersionIds,
    })),
  };
}

export class HttpDocumentService implements DocumentService {
  readonly demo = false;
  readonly capabilities: DocumentServiceCapabilities = {
    timestamps: false,
    ownerDirectory: false,
  };
  private readonly baseUrl: string;
  private readonly getHeaders: () => Record<string, string>;
  private principalId: string | null = null;
  private spacesPromise: Promise<CoreSpace[]> | null = null;
  private versionsPromise: Promise<CoreProjectVersionRef[]> | null = null;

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
      throw documentHttpError(res.status, body, url, intent ?? "read");
    }
    return (await res.json()) as T;
  }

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
      treeNodes: (tree.nodes ?? []).map(adaptTreeNode),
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

  private async adaptationContext(projectId: string): Promise<{
    spaces: CoreSpace[];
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
      versionKeys,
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
    signal?.throwIfAborted();
    this.principalId = project.authorization.principalId;
    const versionKeys = new Map(versions.map((v) => [v.versionId, v.key]));

    const universe = documents.map((d) =>
      adaptCoreDocumentToItem(d, spaces, versionKeys, project.defaultLocale),
    );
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
    if (input.applicableProductVersionIds !== undefined) {
      payload.applicableProductVersionIds = input.applicableProductVersionIds;
    }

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
      context.versionKeys,
      context.defaultLocale,
    );
  }

  async duplicateDocument(
    documentId: string,
    input: CoreDuplicateDocumentRequest,
    key: string = crypto.randomUUID(),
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
      context.versionKeys,
      context.defaultLocale,
    );
  }

  async createDocumentVariant(
    documentId: string,
    input: CoreCreateDocumentVariantRequest,
    key: string = crypto.randomUUID(),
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
      context.versionKeys,
      context.defaultLocale,
    );
  }
}

export const defaultDocumentService = new DefaultDocumentService();
