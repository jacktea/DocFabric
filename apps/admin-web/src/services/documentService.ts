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
 */

import type {
  CoreDocument,
  CoreSpace,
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
 * 将 CoreDocument 领域模型适配映射为前端 DocumentItem 视图模型
 */
export function adaptCoreDocumentToItem(
  core: CoreDocument,
  spaces: CoreSpace[],
  collections: CoreCollection[],
): DocumentItem {
  const space = spaces.find((s) => s.spaceId === core.spaceId);
  const spaceName = space ? space.name : "未知知识空间";

  // 聚合多 Collection membership
  const mappedCollections = core.membership.collectionIds.map((colId) => {
    const col = collections.find((c) => c.collectionId === colId);
    return {
      id: colId,
      name: col ? col.name : colId,
      isPrimary: colId === core.membership.primaryCollectionId,
    };
  });

  // 默认取首要 variant 或第一个 variant 作为主展示
  const primaryVariant = core.variants[0];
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

  // 收集版本与受众
  const applicableVersions = Array.from(
    new Set(
      core.variants.flatMap((v) => v.applicableProductVersionIds ?? ["v3.0"]),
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
    projectId: core.projectId,
    spaceId: core.spaceId,
    spaceName,
    title: primaryVariant?.title ?? "无标题文档",
    summary: "企业级统一知识与规范文档说明",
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
    applicableVersions:
      applicableVersions.length > 0 ? applicableVersions : ["v3.0"],
    audience: primaryVariant?.audience ?? "Customer",
    audiences: audiences.length > 0 ? audiences : ["Customer"],
    ownerUserId: core.ownerUserId ?? null,
    ownerName: core.ownerUserId ? "负责人" : "未分配",
    ownerTeam: "知识团队",
    lastUpdated: "刚刚",
    lastUpdatedBy: "当前用户",
    icon: "article",
  };
}

export interface CreateDocumentInput {
  projectId: string;
  spaceId: string;
  title: string;
  locale: string;
  audience: "public" | "customer" | "partner" | "internal" | "private";
  collectionIds?: string[];
  primaryCollectionId?: string | null;
  applicableProductVersionIds?: string[];
}

export interface DocumentListResult {
  documents: DocumentItem[];
  summary: DocumentSummaryCounts;
  nextCursor: string | null;
}

export interface DocumentService {
  listDocuments(
    projectId: string,
    params?: DocumentFilterParams,
  ): Promise<DocumentListResult>;
  listSpaces(projectId: string): Promise<SpaceItem[]>;
  listCollections(spaceId: string): Promise<CollectionItem[]>;
  createDocument(input: CreateDocumentInput): Promise<DocumentItem>;
}

export class DefaultDocumentService implements DocumentService {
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

  async listSpaces(projectId: string): Promise<SpaceItem[]> {
    return this.spaces.filter((s) => s.projectId === projectId);
  }

  async listCollections(spaceId: string): Promise<CollectionItem[]> {
    if (!spaceId || spaceId === "all") {
      return [];
    }
    return this.collections.filter((c) => c.spaceId === spaceId);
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

    let result = this.documents.filter((d) => d.projectId === projectId);

    // 计算项目全量的态势指标（不受当前临时筛选影响，用于态势条展示）
    const summary: DocumentSummaryCounts = {
      total: result.length,
      draft: result.filter((d) => d.editorialState === "draft").length,
      inReview: result.filter((d) => d.editorialState === "in_review").length,
      approved: result.filter((d) => d.editorialState === "approved").length,
      archived: result.filter((d) => d.editorialState === "archived").length,
    };

    // 1. 快捷视图过滤 (Saved Views)
    if (params?.view && params.view !== "all") {
      switch (params.view) {
        case "my":
          // 示例：李文华 / 当前用户负责的文档
          result = result.filter(
            (d) =>
              d.ownerName.includes("李文华") ||
              d.lastUpdatedBy.includes("李文华"),
          );
          break;
        case "pending_review":
          result = result.filter((d) => d.editorialState === "in_review");
          break;
        case "recent":
          result = result.filter(
            (d) =>
              d.lastUpdated.includes("分钟") ||
              d.lastUpdated.includes("小时") ||
              d.lastUpdated.includes("今天"),
          );
          break;
        case "stale_draft":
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
      if (
        !["draft", "in_review", "approved", "archived"].includes(targetState)
      ) {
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

    return {
      documents: result,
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

export const defaultDocumentService = new DefaultDocumentService();
