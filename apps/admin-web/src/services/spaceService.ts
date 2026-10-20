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

import type {
  SpaceItem,
  CollectionItem,
  DocumentItem,
  SpaceDirectGrant,
  SpaceStats,
} from "../types.ts";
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
  };
}

export interface SpacePermissionsData {
  spaceId: string;
  mode: "inherit" | "restricted";
  grants: SpaceDirectGrant[];
  documentExceptionsCount: number;
  ownerTeam: string;
  ownerName: string;
  etag: string;
}

export interface CreateSpaceInput {
  name: string;
  slug?: string;
  description?: string;
  defaultLocale?: string;
  defaultAudience?: "public" | "customer" | "partner" | "internal" | "private";
  defaultVersion?: string;
  ownerTeam?: string;
  ownerName?: string;
}

export interface UpdateSpaceInput {
  name?: string;
  description?: string;
  defaultLocale?: string;
  defaultAudience?: "public" | "customer" | "partner" | "internal" | "private";
  defaultVersion?: string;
  ownerTeam?: string;
  ownerName?: string;
}

export interface SpaceService {
  listSpaces(
    projectId: string,
    params?: SpaceFilterParams,
  ): Promise<SpaceListResult>;
  getSpace(spaceId: string): Promise<SpaceItem | null>;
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
  createCollection(
    spaceId: string,
    input: { name: string; parentId?: string | null },
    idempotencyKey?: string,
  ): Promise<CollectionItem>;
  updateCollection(
    collectionId: string,
    input: { name?: string; parentId?: string | null; position?: number },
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
      },
    };
  }

  async getSpace(spaceId: string): Promise<SpaceItem | null> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) return null;
    return JSON.parse(JSON.stringify(space));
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
      description: input.description?.trim() || "新创建的知识空间",
      lifecycle: "active",
      docCount: 0,
      collectionCount: 0,
      defaultLocale: input.defaultLocale || "zh-CN",
      defaultAudience: input.defaultAudience || "customer",
      defaultVersion: input.defaultVersion || "v3.0",
      ownerTeam: input.ownerTeam || "产品知识团队",
      ownerName: input.ownerName || "当前管理员",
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
      space.defaultAudience = input.defaultAudience;
    }
    if (input.defaultVersion !== undefined) {
      space.defaultVersion = input.defaultVersion;
    }
    if (input.ownerTeam !== undefined) {
      space.ownerTeam = input.ownerTeam;
    }
    if (input.ownerName !== undefined) {
      space.ownerName = input.ownerName;
    }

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

  async createCollection(
    spaceId: string,
    input: { name: string; parentId?: string | null },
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
    input: { name?: string; parentId?: string | null; position?: number },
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
