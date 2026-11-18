import { contentSlugProblem } from "./contentSlug.ts";
/**
 * Space Service Implementation for Space Management and Structure (P2-T004)
 *
 * 严格遵循 OpenAPI 0.11.0、ADR-010、ADR-011、ADR-012 及 2026-10-17 批准冻结设计决定：
 * 1. 同文档多 occurrence 不复制内容：同一 Document identity 属于唯一 Space，
 *    可在同一 Space 下 0..N 个 Collection 中被引用，Primary 最多一个且可空；
 * 2. 移除 membership 与归档文档明确区分：移除 membership 仅解除集合关联，不删除文档；
 *    归档文档则将其 editorialState 变为 archived 并冻结编辑；
 * 3. Collection 无 ACL：Collection 纯用于组织文档目录，不形成权限边界，不决定发布路由；
 * 4. 空间归档（Archive）：单向冻结新建、编辑与新发布构建，保留不可变 Revision、Publication 与线上站点；
 *    已归档空间禁止新建/编辑/添加集合/修改权限；
 * 5. 权限继承模式：inherit 模式继承项目角色，restricted 模式仅保留项目管理员并依赖空间直接授权。
 */

import type { components, operations } from "@docfabric/core-client";
import { apiFetch } from "./http.ts";
import type {
  SpaceItem,
  CollectionItem,
  DocumentItem,
  SpaceDirectGrant,
  SpaceStats,
} from "../types.ts";
import type {
  CoreSpace,
  CoreSpaceIdentity,
  CoreCollection,
  CoreDocument,
  CorePermissionSource,
  CorePermissionView,
} from "./coreApiTypes.ts";
import { adaptCoreDocumentToItem } from "./documentService.ts";
import {
  FIXTURE_SPACES,
  FIXTURE_COLLECTIONS,
  FIXTURE_DOCUMENTS,
  FIXTURE_SPACE_DIRECT_GRANTS,
} from "../fixtures/mockData.ts";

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
    totalCollections: number;
    totalDocs: number;
    /** false when the contract-side count read failed; the view renders 未提供. */
    docsAvailable?: boolean;
    collectionsAvailable?: boolean;
  };
}

export interface SpacePermissionsData {
  spaceId: string;
  mode: "inherit" | "restricted";
  grants: SpaceDirectGrant[];
  /**
   * null = the contract has no operation to enumerate document-level
   * exceptions for a Space; the view renders an unavailable state.
   */
  documentExceptionsCount: number | null;
  ownerTeam: string;
  ownerName: string;
  etag: string;
  /** Contract-backed effective sources for the current principal. */
  sources?: CorePermissionSource[];
  principalId?: string;
}

export type CreateSpaceInput = components["schemas"]["CreateSpace"];
export type UpdateSpaceInput = components["schemas"]["UpdateSpace"];
export type SpaceOwnerCandidate = components["schemas"]["SpaceOwnerCandidate"];
export type SpaceOwnerCandidateQuery =
  operations["listSpaceOwnerCandidates"]["parameters"]["query"];

export interface SpaceService {
  /** true for the offline fixture demo (the HTTP implementation is false). */
  readonly demo: boolean;
  listSpaces(
    projectId: string,
    params?: SpaceFilterParams,
  ): Promise<SpaceListResult>;
  getSpace(spaceId: string): Promise<SpaceItem | null>;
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
  listCollections(spaceId: string): Promise<CollectionItem[]>;
  getCollection(collectionId: string): Promise<CollectionItem>;
  createCollection(
    spaceId: string,
    input: components["schemas"]["CreateCollection"],
    idempotencyKey?: string,
  ): Promise<CollectionItem>;
  updateCollection(
    collectionId: string,
    input: components["schemas"]["UpdateCollection"],
    ifMatch?: string,
  ): Promise<CollectionItem>;
  getSpacePermissions(
    projectId: string,
    spaceId: string,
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
  getSpaceDocuments(spaceId: string): Promise<DocumentItem[]>;
  updateDocumentMembership(
    documentId: string,
    membership: { collectionIds: string[]; primaryCollectionId: string | null },
    ifMatch?: string,
  ): Promise<DocumentItem>;
  archiveDocument(documentId: string): Promise<DocumentItem>;
  getSpaceStats(spaceId: string): Promise<SpaceStats>;
}

export class DefaultSpaceService implements SpaceService {
  readonly demo = true;
  private spaces: SpaceItem[];
  private collections: CollectionItem[];
  private documents: DocumentItem[];
  private grants: Map<string, SpaceDirectGrant[]>;

  constructor(
    initialSpaces = FIXTURE_SPACES,
    initialCollections = FIXTURE_COLLECTIONS,
    initialDocuments = FIXTURE_DOCUMENTS,
    initialGrants = FIXTURE_SPACE_DIRECT_GRANTS,
  ) {
    // 深拷贝以支持本地状态突变和模拟真实调用
    this.spaces = JSON.parse(JSON.stringify(initialSpaces));
    this.collections = JSON.parse(JSON.stringify(initialCollections));
    this.documents = JSON.parse(JSON.stringify(initialDocuments));
    this.grants = new Map();
    // 默认给各 space 初始化授权
    for (const space of this.spaces) {
      this.grants.set(space.id, JSON.parse(JSON.stringify(initialGrants)));
    }
  }

  async listSpaces(
    projectId: string,
    params: SpaceFilterParams = {},
  ): Promise<SpaceListResult> {
    let result = this.spaces.filter((s) => s.projectId === projectId);

    // 1. 状态过滤 (全部/正常/已归档)
    if (params.status && params.status !== "all") {
      result = result.filter((s) => s.lifecycle === params.status);
    }

    // 2. 默认受众过滤
    if (params.audience && params.audience !== "all") {
      result = result.filter(
        (s) =>
          s.defaultAudience?.toLowerCase() === params.audience?.toLowerCase(),
      );
    }

    // 3. 负责人过滤
    if (params.owner && params.owner !== "all") {
      result = result.filter(
        (s) => s.ownerTeam === params.owner || s.ownerName === params.owner,
      );
    }

    // 4. 搜索框文本匹配 (名称 / 描述 / 标识符)
    if (params.search?.trim()) {
      const q = params.search.trim().toLowerCase();
      result = result.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.description?.toLowerCase().includes(q) ||
          s.slug?.toLowerCase().includes(q),
      );
    }

    // 5. 排序逻辑
    const sort = params.sort ?? "updated";
    result.sort((a, b) => {
      if (sort === "name") {
        return a.name.localeCompare(b.name, "zh-CN");
      }
      if (sort === "docs") {
        return (b.docCount ?? 0) - (a.docCount ?? 0);
      }
      if (sort === "created") {
        return a.id.localeCompare(b.id);
      }
      // default: updated
      return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
    });

    // 计算全局指标（不受临时搜索条件影响）
    const projectSpaces = this.spaces.filter((s) => s.projectId === projectId);
    const activeSpaces = projectSpaces.filter(
      (s) => s.lifecycle === "active",
    ).length;
    const archivedSpaces = projectSpaces.filter(
      (s) => s.lifecycle === "archived",
    ).length;
    const totalCollections = this.collections.filter(
      (c) => c.projectId === projectId,
    ).length;
    const totalDocs = this.documents.filter(
      (d) => d.projectId === projectId,
    ).length;

    return {
      spaces: result,
      summary: {
        totalSpaces: projectSpaces.length,
        activeSpaces,
        archivedSpaces,
        totalCollections,
        totalDocs,
        docsAvailable: true,
        collectionsAvailable: true,
      },
    };
  }

  async getSpace(spaceId: string): Promise<SpaceItem | null> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) return null;
    return JSON.parse(JSON.stringify(space));
  }

  async supportsMetadata(): Promise<boolean> {
    return true;
  }

  async listOwnerCandidates(): Promise<SpaceOwnerCandidate[]> {
    return [];
  }

  async createSpace(
    projectId: string,
    input: CreateSpaceInput,
    _idempotencyKey?: string,
  ): Promise<SpaceItem> {
    if (!input.name?.trim()) {
      throw new Error("422: 空间名称不能为空");
    }

    // 重名检查同项目内
    const exists = this.spaces.find(
      (s) => s.projectId === projectId && s.name.trim() === input.name.trim(),
    );
    if (exists) {
      throw new Error(`422: 项目内已存在同名知识空间 "${input.name}"`);
    }

    const newId = `space-${Date.now()}`;
    const newSpace: SpaceItem = {
      id: newId,
      projectId,
      name: input.name.trim(),
      slug: input.slug?.trim() || `space-${newId.slice(-6)}`,
      description: input.description ?? "",
      lifecycle: "active",
      docCount: 0,
      collectionCount: 0,
      defaultLocale: input.defaultLocale ?? null,
      defaultAudience: toSpaceAudience(input.defaultAudience ?? "Customer"),
      ownerTeamId: input.ownerTeamId ?? null,
      ownerUserId: input.ownerUserId ?? null,
      sitesCount: 0,
      sites: [],
      updatedAt: "刚刚",
      permissionMode: "inherit",
      metadataVersion: `v-${newId}-01`,
      etag: `W/"${newId}-etag-1"`,
    };

    this.spaces.unshift(newSpace);
    this.grants.set(
      newId,
      JSON.parse(JSON.stringify(FIXTURE_SPACE_DIRECT_GRANTS)),
    );
    return JSON.parse(JSON.stringify(newSpace));
  }

  async updateSpace(
    spaceId: string,
    input: UpdateSpaceInput,
    ifMatch?: string,
  ): Promise<SpaceItem> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) {
      throw new Error("404: 知识空间不存在");
    }

    // 归档约束检查
    if (space.lifecycle === "archived") {
      throw new Error("409: 已归档的知识空间禁止修改设置");
    }

    // If-Match 条件并发检查 (ADR-011)
    if (ifMatch && space.etag && ifMatch !== space.etag) {
      throw new Error(
        "412: 前置条件失败，空间设置已被其他会话更新，请重新加载",
      );
    }

    if (input.name !== undefined) {
      if (!input.name.trim()) {
        throw new Error("422: 空间名称不能为空");
      }
      space.name = input.name.trim();
    }
    if (input.description !== undefined) {
      space.description = input.description.trim();
    }
    if (input.defaultLocale !== undefined) {
      space.defaultLocale = input.defaultLocale;
    }
    if (input.defaultAudience !== undefined) {
      space.defaultAudience = toSpaceAudience(input.defaultAudience);
    }
    if (input.ownerTeamId !== undefined) space.ownerTeamId = input.ownerTeamId;
    if (input.ownerUserId !== undefined) space.ownerUserId = input.ownerUserId;

    // 轮换 ETag 和版本
    space.updatedAt = "刚刚";
    space.metadataVersion = `v-${spaceId}-${Date.now()}`;
    space.etag = `W/"${spaceId}-etag-${Date.now()}"`;

    return JSON.parse(JSON.stringify(space));
  }

  async archiveSpace(
    spaceId: string,
    _idempotencyKey?: string,
  ): Promise<SpaceItem> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) {
      throw new Error("404: 知识空间不存在");
    }

    // 幂等归档：如果已归档，直接返回当前表示
    if (space.lifecycle === "archived") {
      return JSON.parse(JSON.stringify(space));
    }

    // 执行归档
    space.lifecycle = "archived";
    space.updatedAt = "刚刚";
    space.metadataVersion = `v-${spaceId}-archived-${Date.now()}`;
    space.etag = `W/"${spaceId}-etag-archived-${Date.now()}"`;

    return JSON.parse(JSON.stringify(space));
  }

  async listCollections(spaceId: string): Promise<CollectionItem[]> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) {
      throw new Error("404: 知识空间不存在");
    }
    return JSON.parse(
      JSON.stringify(
        this.collections
          .filter((c) => c.spaceId === spaceId)
          .sort((a, b) => (a.position ?? 1) - (b.position ?? 1)),
      ),
    );
  }

  async getCollection(collectionId: string): Promise<CollectionItem> {
    const collection = this.collections.find(
      (item) => item.id === collectionId,
    );
    if (!collection) throw new Error("404: 集合不存在");
    return { ...collection };
  }

  async createCollection(
    spaceId: string,
    input: components["schemas"]["CreateCollection"],
    _idempotencyKey?: string,
  ): Promise<CollectionItem> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) {
      throw new Error("404: 知识空间不存在");
    }

    // 归档约束检查
    if (space.lifecycle === "archived") {
      throw new Error("409: 已归档的知识空间禁止新建集合");
    }

    if (!input.name?.trim()) {
      throw new Error("422: 集合名称不能为空");
    }

    // 检查 parentId 是否合法
    if (input.parentId) {
      const parent = this.collections.find(
        (c) => c.id === input.parentId && c.spaceId === spaceId,
      );
      if (!parent) {
        throw new Error("422: 父级集合不存在或不属于同一知识空间");
      }
    }

    // 计算 position (密集 1 基 slot)
    const siblings = this.collections.filter(
      (c) =>
        c.spaceId === spaceId &&
        (c.parentId ?? null) === (input.parentId ?? null),
    );
    const position = siblings.length + 1;

    const newId = `col-${Date.now()}`;
    const newCollection: CollectionItem = {
      id: newId,
      spaceId,
      projectId: space.projectId,
      parentId: input.parentId ?? null,
      name: input.name.trim(),
      slug: input.slug,
      position,
      docCount: 0,
      metadataVersion: `v-${newId}-01`,
      etag: `W/"${newId}-etag-1"`,
    };

    this.collections.push(newCollection);
    space.collectionCount = (space.collectionCount ?? 0) + 1;

    return JSON.parse(JSON.stringify(newCollection));
  }

  async updateCollection(
    collectionId: string,
    input: components["schemas"]["UpdateCollection"],
    ifMatch?: string,
  ): Promise<CollectionItem> {
    const col = this.collections.find((c) => c.id === collectionId);
    if (!col) {
      throw new Error("404: 集合不存在");
    }

    const space = this.spaces.find((s) => s.id === col.spaceId);
    if (space?.lifecycle === "archived") {
      throw new Error("409: 已归档的知识空间禁止修改集合结构");
    }

    if (ifMatch && col.etag && ifMatch !== col.etag) {
      throw new Error("412: 前置条件失败，集合结构已被并发修改");
    }

    if (input.name !== undefined) {
      if (!input.name.trim()) {
        throw new Error("422: 集合名称不能为空");
      }
      col.name = input.name.trim();
    }

    // 移动集合与防止环
    if (input.parentId !== undefined) {
      if (input.parentId === collectionId) {
        throw new Error("422: 集合不能将自身设为父级");
      }
      if (input.parentId) {
        const parent = this.collections.find(
          (c) => c.id === input.parentId && c.spaceId === col.spaceId,
        );
        if (!parent) {
          throw new Error("422: 目标父级集合不存在或不属于同一知识空间");
        }
      }
      col.parentId = input.parentId;
    }

    if (input.position !== undefined) {
      col.position = Math.max(1, input.position);
    }

    if (input.slug !== undefined) col.slug = input.slug;
    col.metadataVersion = `v-${collectionId}-${Date.now()}`;
    col.etag = `W/"${collectionId}-etag-${Date.now()}"`;

    return JSON.parse(JSON.stringify(col));
  }

  async getSpacePermissions(
    projectId: string,
    spaceId: string,
  ): Promise<SpacePermissionsData> {
    const space = this.spaces.find(
      (s) => s.id === spaceId && s.projectId === projectId,
    );
    if (!space) {
      throw new Error("404: 知识空间不存在");
    }

    const grants = this.grants.get(spaceId) ?? [];
    return {
      spaceId,
      mode: space.permissionMode ?? "inherit",
      grants: JSON.parse(JSON.stringify(grants)),
      documentExceptionsCount: 2, // 2 篇文档有独立授权例外
      ownerTeam: space.ownerTeam ?? "产品知识团队",
      ownerName: space.ownerName ?? "刘芳",
      etag: space.etag ?? 'W/"perm-etag-1"',
    };
  }

  async updateSpacePermissionMode(
    projectId: string,
    spaceId: string,
    mode: "inherit" | "restricted",
    ifMatch?: string,
  ): Promise<SpacePermissionsData> {
    const space = this.spaces.find(
      (s) => s.id === spaceId && s.projectId === projectId,
    );
    if (!space) {
      throw new Error("404: 知识空间不存在");
    }

    if (space.lifecycle === "archived") {
      throw new Error("409: 已归档的知识空间禁止修改权限访问策略");
    }

    if (ifMatch && space.etag && ifMatch !== space.etag) {
      throw new Error("412: 前置条件失败，权限策略已被其他会话更新");
    }

    space.permissionMode = mode;
    space.etag = `W/"perm-etag-${Date.now()}"`;

    return this.getSpacePermissions(projectId, spaceId);
  }

  async addSpaceDirectGrant(
    projectId: string,
    spaceId: string,
    grant: Omit<SpaceDirectGrant, "id" | "grantedAt">,
  ): Promise<SpaceDirectGrant> {
    const space = this.spaces.find(
      (s) => s.id === spaceId && s.projectId === projectId,
    );
    if (!space) {
      throw new Error("404: 知识空间不存在");
    }
    if (space.lifecycle === "archived") {
      throw new Error("409: 已归档的知识空间禁止修改权限授予");
    }

    const currentGrants = this.grants.get(spaceId) ?? [];
    const newGrant: SpaceDirectGrant = {
      ...grant,
      id: `grant-${Date.now()}`,
      grantedAt: new Date().toISOString().slice(0, 10),
    };

    currentGrants.push(newGrant);
    this.grants.set(spaceId, currentGrants);
    return newGrant;
  }

  async removeSpaceDirectGrant(
    projectId: string,
    spaceId: string,
    grantId: string,
  ): Promise<boolean> {
    const space = this.spaces.find(
      (s) => s.id === spaceId && s.projectId === projectId,
    );
    if (!space) {
      throw new Error("404: 知识空间不存在");
    }
    if (space.lifecycle === "archived") {
      throw new Error("409: 已归档的知识空间禁止修改权限授予");
    }

    const currentGrants = this.grants.get(spaceId) ?? [];
    const idx = currentGrants.findIndex((g) => g.id === grantId);
    if (idx === -1) {
      throw new Error("404: 指定的直接授权记录不存在");
    }

    currentGrants.splice(idx, 1);
    this.grants.set(spaceId, currentGrants);
    return true;
  }

  async getSpaceDocuments(spaceId: string): Promise<DocumentItem[]> {
    return JSON.parse(
      JSON.stringify(this.documents.filter((d) => d.spaceId === spaceId)),
    );
  }

  async updateDocumentMembership(
    documentId: string,
    membership: { collectionIds: string[]; primaryCollectionId: string | null },
    _ifMatch?: string,
  ): Promise<DocumentItem> {
    const doc = this.documents.find((d) => d.id === documentId);
    if (!doc) {
      throw new Error("404: 文档不存在");
    }

    const space = this.spaces.find((s) => s.id === doc.spaceId);
    if (space?.lifecycle === "archived") {
      throw new Error("409: 已归档的知识空间禁止修改文档集合结构");
    }

    // 验证 Primary 必须在 collectionIds 中或为 null
    if (
      membership.primaryCollectionId &&
      !membership.collectionIds.includes(membership.primaryCollectionId)
    ) {
      throw new Error(
        "422: 主集合 (Primary Collection) 必须属于文档所分配的集合列表",
      );
    }

    // 验证所有 collectionIds 必须属于同一 Space
    for (const colId of membership.collectionIds) {
      const col = this.collections.find((c) => c.id === colId);
      if (!col || col.spaceId !== doc.spaceId) {
        throw new Error(`422: 集合 ${colId} 不存在或不属于文档所属的知识空间`);
      }
    }

    // 原子更新 membership
    doc.collections = membership.collectionIds.map((colId) => {
      const col = this.collections.find((c) => c.id === colId);
      return {
        id: colId,
        name: col ? col.name : colId,
        isPrimary: colId === membership.primaryCollectionId,
      };
    });

    return JSON.parse(JSON.stringify(doc));
  }

  async archiveDocument(documentId: string): Promise<DocumentItem> {
    const doc = this.documents.find((d) => d.id === documentId);
    if (!doc) {
      throw new Error("404: 文档不存在");
    }

    // 归档文档：更新 editorialState 为 archived
    doc.editorialState = "archived";
    doc.revisionText = doc.approvedRevision
      ? `修订 #${doc.approvedRevision} (已归档)`
      : "已归档";
    for (const v of doc.variants) {
      v.editorialState = "archived";
    }

    return JSON.parse(JSON.stringify(doc));
  }

  async getSpaceStats(spaceId: string): Promise<SpaceStats> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) {
      throw new Error("404: 知识空间不存在");
    }

    const docs = this.documents.filter((d) => d.spaceId === spaceId);
    const collections = this.collections.filter((c) => c.spaceId === spaceId);

    const totalDocs = docs.length;
    const draftDocs = docs.filter((d) => d.editorialState === "draft").length;
    const inReviewDocs = docs.filter(
      (d) => d.editorialState === "in_review",
    ).length;
    const approvedDocs = docs.filter(
      (d) => d.editorialState === "approved",
    ).length;
    const rootDocsCount = docs.filter((d) => d.collections.length === 0).length;
    const multiCollectionDocsCount = docs.filter(
      (d) => d.collections.length > 1,
    ).length;

    // 计算最大深度
    let maxDepth = 1;
    const hasChildren = collections.some((c) => c.parentId !== null);
    if (hasChildren) maxDepth = 2;

    const approvedRate =
      totalDocs > 0 ? Math.round((approvedDocs / totalDocs) * 1000) / 10 : 0;

    return {
      totalDocs,
      draftDocs,
      inReviewDocs,
      approvedDocs,
      collectionCount: collections.length,
      maxDepth,
      rootDocsCount,
      multiCollectionDocsCount,
      approvedRate,
    };
  }
}

// --------------------------------------------------------------------------
// Real HTTP Core API implementation (P2-EXIT S2)
//
// Core Space reads and writes use the generated OpenAPI representation.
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
    case "RESOURCE_CONFLICT":
      message = "表示已被并发修改（ETag 不一致），请重新加载后再提交。";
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
      else if (pointer === "/parentId")
        message = "父级集合不存在或不属于同一知识空间。";
      else message = "输入校验失败，请检查各字段。";
      break;
    default:
      if (status === 401) message = "登录已失效，请重新登录。";
      else if (status === 403) message = "当前账号无访问权限（403）。";
      else if (status === 404) message = "目标不存在或不可见（404）。";
      else if (status === 409) message = "目标状态拒绝该操作（409）。";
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

function toSpaceAudience(audience: CoreSpace["defaultAudience"]) {
  return audience?.toLowerCase() as SpaceItem["defaultAudience"];
}

function adaptCoreSpace(
  core: CoreSpace,
  extra: {
    etag?: string;
    docCount?: number;
    collectionCount?: number;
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
    role: core.authorization.role,
    lifecycle: core.lifecycle,
    docCount: extra.docCount,
    collectionCount: extra.collectionCount,
    etag: extra.etag,
  };
}

function adaptCoreCollection(
  core: CoreCollection,
  etag?: string,
): CollectionItem {
  return {
    id: core.collectionId,
    spaceId: core.spaceId,
    projectId: core.projectId,
    parentId: core.parentId,
    name: core.name,
    slug: core.slug,
    position: core.position,
    etag,
  };
}

function permissionViewToSpace(
  view: CorePermissionView,
  etag: string,
): SpacePermissionsData {
  return {
    spaceId: view.spaceId ?? "",
    mode: view.mode === "restricted" ? "restricted" : "inherit",
    // The contract exposes the current principal's effective sources, not a
    // member roster or an enumerable direct-grant list (Phase 7).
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
  ): Promise<{ data: T; headers: Headers }> {
    const url = `${this.baseUrl}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
    const headers = new Headers({
      Accept: "application/json",
      ...this.getHeaders(),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers as Record<string, string>),
    });
    const res = await apiFetch(url, { ...options, headers });
    if (!res.ok) {
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        // status-only error remains visible
      }
      throw spaceHttpError(res.status, body, url);
    }
    const data = (await res.json()) as T;
    return { data, headers: res.headers };
  }

  private async listAll<T>(endpoint: string, key: "items"): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const { data } = await this.request<Record<string, unknown>>(
        `${endpoint}?${query.toString()}`,
      );
      items.push(...((data[key] as T[]) ?? []));
      cursor = (data.nextCursor as string | null) ?? null;
    } while (cursor);
    return items;
  }

  async listSpaces(
    projectId: string,
    params: SpaceFilterParams = {},
  ): Promise<SpaceListResult> {
    const cores = await this.listAll<CoreSpace>(
      `/projects/${encodeURIComponent(projectId)}/spaces`,
      "items",
    );

    // Honest counts from existing contract reads. Secondary reads never turn a
    // visible Space list into a failure: an unreadable scope stays unavailable.
    let docsAvailable = true;
    let collectionsAvailable = true;
    const [docs, collectionsBySpace] = await Promise.all([
      this.listAll<CoreDocument>(
        `/projects/${encodeURIComponent(projectId)}/documents`,
        "items",
      ).catch(() => {
        docsAvailable = false;
        return [] as CoreDocument[];
      }),
      Promise.all(
        cores.map((s) =>
          this.listAll<CoreCollection>(
            `/spaces/${encodeURIComponent(s.spaceId)}/collections`,
            "items",
          )
            .then((cols) => [s.spaceId, cols] as const)
            .catch(() => {
              collectionsAvailable = false;
              return [s.spaceId, null] as const;
            }),
        ),
      ),
    ]);
    const collections = new Map(collectionsBySpace);

    let spaces = cores.map((core) => {
      const cols = collections.get(core.spaceId);
      return adaptCoreSpace(core, {
        docCount: docs.filter((d) => d.spaceId === core.spaceId).length,
        collectionCount: cols ? cols.length : undefined,
      });
    });

    if (params.status && params.status !== "all") {
      spaces = spaces.filter((s) => s.lifecycle === params.status);
    }
    if (params.search?.trim()) {
      const q = params.search.trim().toLowerCase();
      spaces = spaces.filter((s) => s.name.toLowerCase().includes(q));
    }
    // Audience/owner filters and updated/docs/created sorts have no contract
    // caliber; the view disables them and the contract order is preserved.
    if (params.sort === "name") {
      spaces = [...spaces].sort((a, b) =>
        a.name.localeCompare(b.name, "zh-CN"),
      );
    }

    return {
      spaces,
      summary: {
        totalSpaces: cores.length,
        activeSpaces: cores.filter((s) => s.lifecycle === "active").length,
        archivedSpaces: cores.filter((s) => s.lifecycle === "archived").length,
        totalCollections: Array.from(collections.values()).reduce(
          (acc, cols) => acc + (cols?.length ?? 0),
          0,
        ),
        totalDocs: docs.length,
        docsAvailable,
        collectionsAvailable,
      },
    };
  }

  async getSpace(spaceId: string): Promise<SpaceItem | null> {
    try {
      const { data, headers } = await this.request<CoreSpace>(
        `/spaces/${encodeURIComponent(spaceId)}`,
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
      // An older router has no candidate operation and returns a plain 404.
      // A masked Core NOT_FOUND must not be interpreted as a version signal.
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
    let cursor: string | null = null;
    do {
      if (cursor) params.set("cursor", cursor);
      const { data } = await this.request<
        components["schemas"]["SpaceOwnerCandidateList"]
      >(
        `/projects/${encodeURIComponent(projectId)}/space-owner-candidates?${params}`,
        { signal },
      );
      items.push(...data.items);
      cursor = data.nextCursor;
    } while (cursor);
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
        headers: { "Idempotency-Key": idempotencyKey ?? crypto.randomUUID() },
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
        headers: { "Idempotency-Key": idempotencyKey ?? crypto.randomUUID() },
      },
    );
    return adaptCoreSpace(data, { etag: headers.get("ETag") ?? "" });
  }

  async listCollections(spaceId: string): Promise<CollectionItem[]> {
    const cores = await this.listAll<CoreCollection>(
      `/spaces/${encodeURIComponent(spaceId)}/collections`,
      "items",
    );
    return cores
      .map((core) => adaptCoreCollection(core))
      .sort((a, b) => (a.position ?? 1) - (b.position ?? 1));
  }

  async createCollection(
    spaceId: string,
    input: components["schemas"]["CreateCollection"],
    idempotencyKey?: string,
  ): Promise<CollectionItem> {
    if (!input.name?.trim()) throw new Error("422: 集合名称不能为空");
    const { data, headers } = await this.request<CoreCollection>(
      `/spaces/${encodeURIComponent(spaceId)}/collections`,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey ?? crypto.randomUUID() },
        body: JSON.stringify({
          name: input.name.trim(),
          slug: input.slug,
          ...(input.parentId ? { parentId: input.parentId } : {}),
        }),
      },
    );
    return adaptCoreCollection(data, headers.get("ETag") ?? "");
  }

  async getCollection(collectionId: string): Promise<CollectionItem> {
    const { data, headers } = await this.request<CoreCollection>(
      `/collections/${encodeURIComponent(collectionId)}`,
    );
    return adaptCoreCollection(data, headers.get("ETag") ?? "");
  }

  async updateCollection(
    collectionId: string,
    input: components["schemas"]["UpdateCollection"],
    ifMatch?: string,
  ): Promise<CollectionItem> {
    const etag = ifMatch || (await this.getCollection(collectionId)).etag;
    const body: Record<string, unknown> = {};
    if (input.name !== undefined) body.name = input.name.trim();
    if (input.parentId !== undefined) body.parentId = input.parentId;
    if (input.position !== undefined) body.position = input.position;
    if (input.slug !== undefined) body.slug = input.slug;
    const { data, headers } = await this.request<CoreCollection>(
      `/collections/${encodeURIComponent(collectionId)}`,
      {
        method: "PATCH",
        headers: { "If-Match": etag ?? "" },
        body: JSON.stringify(body),
      },
    );
    return adaptCoreCollection(data, headers.get("ETag") ?? "");
  }

  private async permissionView(
    projectId: string,
    spaceId: string,
  ): Promise<{ view: CorePermissionView; etag: string }> {
    const { data, headers } = await this.request<CorePermissionView>(
      `/projects/${encodeURIComponent(projectId)}/permissions?spaceId=${encodeURIComponent(spaceId)}`,
    );
    return { view: data, etag: headers.get("ETag") ?? "" };
  }

  async getSpacePermissions(
    projectId: string,
    spaceId: string,
  ): Promise<SpacePermissionsData> {
    const { view, etag } = await this.permissionView(projectId, spaceId);
    return permissionViewToSpace(view, etag);
  }

  async updateSpacePermissionMode(
    projectId: string,
    spaceId: string,
    mode: "inherit" | "restricted",
    ifMatch?: string,
  ): Promise<SpacePermissionsData> {
    // PermissionUpdate requires [userId, role]; the contract has no member
    // roster to pick a target from, and creating a direct grant for the actor
    // just to change the mode would change effective semantics. The explicit
    // user-id path lives on the Members & Permissions page (T012).
    void projectId;
    void spaceId;
    void mode;
    void ifMatch;
    throw new Error(
      "空间访问策略切换需要显式的目标 userId + role（PermissionUpdate 必填）；请在「成员与权限」页以显式用户 ID 提交，本页不伪造目标成员。",
    );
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
    // The contract removes a direct grant by exact userId (PermissionUpdate
    // role:null); the contract exposes no grant-id → userId enumeration.
    throw new Error(
      "正式契约按显式 userId 移除直接授权；本页不枚举成员名册，请在成员与权限页以显式用户 ID 操作。",
    );
  }

  async getSpaceDocuments(spaceId: string): Promise<DocumentItem[]> {
    const [cores, space, collections] = await Promise.all([
      this.listAll<CoreDocument>(
        `/spaces/${encodeURIComponent(spaceId)}/documents`,
        "items",
      ),
      this.getSpace(spaceId),
      this.listCollections(spaceId),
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
    const coreCollections: CoreCollection[] = collections.map((c) => ({
      collectionId: c.id,
      spaceId: c.spaceId,
      projectId: c.projectId,
      parentId: c.parentId,
      name: c.name,
      position: c.position ?? 1,
    }));
    return cores.map((core) =>
      adaptCoreDocumentToItem(core, coreSpaces, coreCollections),
    );
  }

  async updateDocumentMembership(
    documentId: string,
    membership: { collectionIds: string[]; primaryCollectionId: string | null },
    ifMatch?: string,
  ): Promise<DocumentItem> {
    const current = await this.request<CoreDocument>(
      `/documents/${encodeURIComponent(documentId)}`,
    );
    const etag = ifMatch || current.headers.get("ETag") || "";
    const { data } = await this.request<CoreDocument>(
      `/documents/${encodeURIComponent(documentId)}`,
      {
        method: "PATCH",
        headers: { "If-Match": etag },
        body: JSON.stringify({
          collectionIds: membership.collectionIds,
          primaryCollectionId: membership.primaryCollectionId,
        }),
      },
    );
    const [space, collections] = await Promise.all([
      this.getSpace(data.spaceId),
      this.listCollections(data.spaceId),
    ]);
    const coreSpaces = space
      ? [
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
              role: "viewer" as const,
            },
          },
        ]
      : [];
    const coreCollections = collections.map((c) => ({
      collectionId: c.id,
      spaceId: c.spaceId,
      projectId: c.projectId,
      parentId: c.parentId,
      name: c.name,
      position: c.position ?? 1,
    }));
    return adaptCoreDocumentToItem(data, coreSpaces, coreCollections);
  }

  async archiveDocument(_documentId: string): Promise<DocumentItem> {
    // Document archival is per-Locale editorial state (applyEditorialAction);
    // an identity-wide archive would silently freeze only one Locale.
    throw new Error(
      "文档归档按 Locale 在文档编辑器中执行（applyEditorialAction）；内容结构页不提供身份级归档。移除 membership 与归档是不同操作。",
    );
  }

  async getSpaceStats(spaceId: string): Promise<SpaceStats> {
    const [docs, collections] = await Promise.all([
      this.getSpaceDocuments(spaceId),
      this.listCollections(spaceId),
    ]);
    const totalDocs = docs.length;
    const draftDocs = docs.filter((d) => d.editorialState === "draft").length;
    const inReviewDocs = docs.filter(
      (d) => d.editorialState === "in_review",
    ).length;
    const approvedDocs = docs.filter(
      (d) => d.editorialState === "approved",
    ).length;
    const rootDocsCount = docs.filter((d) => d.collections.length === 0).length;
    const multiCollectionDocsCount = docs.filter(
      (d) => d.collections.length > 1,
    ).length;
    const byId = new Map(collections.map((c) => [c.id, c]));
    let maxDepth = collections.length > 0 ? 1 : 0;
    for (const col of collections) {
      let depth = 1;
      let parent = col.parentId;
      const seen = new Set<string>();
      while (parent && byId.has(parent) && !seen.has(parent)) {
        seen.add(parent);
        depth += 1;
        parent = byId.get(parent)?.parentId ?? null;
      }
      maxDepth = Math.max(maxDepth, depth);
    }
    return {
      totalDocs,
      draftDocs,
      inReviewDocs,
      approvedDocs,
      collectionCount: collections.length,
      maxDepth,
      rootDocsCount,
      multiCollectionDocsCount,
      approvedRate:
        totalDocs > 0 ? Math.round((approvedDocs / totalDocs) * 1000) / 10 : 0,
    };
  }
}
