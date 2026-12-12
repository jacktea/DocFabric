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
import { requestJson } from "./http.ts";
import type {
  DocumentItem,
  EditorialState,
  SpaceDirectGrant,
  SpaceItem,
  SpaceNodeAncestor,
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
import {
  FIXTURE_DOCUMENTS,
  FIXTURE_SPACES,
  FIXTURE_SPACE_DIRECT_GRANTS,
  FIXTURE_SPACE_FOLDERS,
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
export type SpaceOwnerCandidate = components["schemas"]["SpaceOwnerCandidate"];
export type SpaceOwnerCandidateQuery =
  operations["listSpaceOwnerCandidates"]["parameters"]["query"];

const MAX_SPACE_TREE_DEPTH = 10;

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

function makeProblemError(
  status: number,
  code: string,
  message: string,
  pointer?: string,
): Error & { status: number; code: string; body: unknown } {
  const body = {
    code,
    message,
    ...(pointer ? { errors: [{ pointer, code }] } : {}),
  };
  const err = new Error(message) as Error & {
    status: number;
    code: string;
    body: unknown;
  };
  err.status = status;
  err.code = code;
  err.body = body;
  return err;
}

export class DefaultSpaceService implements SpaceService {
  readonly demo = true;
  private spaces: SpaceItem[];
  private foldersBySpace: Map<string, SpaceTreeNodeItem[]>;
  private documents: DocumentItem[];
  private docEtags: Map<string, string>;
  private grants: Map<string, SpaceDirectGrant[]>;
  private etagSeq = 1;

  constructor(
    initialSpaces = FIXTURE_SPACES,
    initialFolders: Record<string, SpaceTreeNodeItem[]> = FIXTURE_SPACE_FOLDERS,
    initialDocuments = FIXTURE_DOCUMENTS,
    initialGrants = FIXTURE_SPACE_DIRECT_GRANTS,
  ) {
    this.spaces = JSON.parse(JSON.stringify(initialSpaces));
    this.foldersBySpace = new Map();
    for (const space of this.spaces) {
      const list = initialFolders[space.id] ?? [];
      this.foldersBySpace.set(space.id, JSON.parse(JSON.stringify(list)));
    }
    for (const [sid, list] of Object.entries(initialFolders)) {
      if (!this.foldersBySpace.has(sid)) {
        this.foldersBySpace.set(sid, JSON.parse(JSON.stringify(list)));
      }
    }
    this.documents = JSON.parse(JSON.stringify(initialDocuments));
    this.docEtags = new Map(
      this.documents.map((d) => [d.id, `"doc-${d.id}-etag-1"`]),
    );
    this.grants = new Map();
    for (const space of this.spaces) {
      this.grants.set(space.id, JSON.parse(JSON.stringify(initialGrants)));
    }
  }

  private nextEtag(prefix: string): string {
    this.etagSeq += 1;
    return `"${prefix}-etag-${this.etagSeq}"`;
  }

  private allRawNodes(
    spaceId: string,
    requestedLocale?: string,
  ): SpaceTreeNodeItem[] {
    const space = this.spaces.find((s) => s.id === spaceId);
    const defaultLocale = space?.defaultLocale ?? "zh-CN";
    const targetLocale = requestedLocale ?? defaultLocale;
    const folders = (this.foldersBySpace.get(spaceId) ?? []).map((f) => ({
      ...f,
      variants: [],
    }));
    const docNodes: SpaceTreeNodeItem[] = this.documents
      .filter((d) => d.spaceId === spaceId)
      .map((d) => {
        const matched = d.variants.find((v) => v.locale === targetLocale);
        const fallback =
          d.variants.find((v) => v.locale === defaultLocale) ?? d.variants[0];
        const chosen = matched ?? fallback;
        return {
          nodeId: d.id,
          kind: "document",
          parentNodeId: d.parentNodeId,
          position: d.position,
          etag: this.docEtags.get(d.id) ?? `"doc-${d.id}-etag-1"`,
          name: null,
          slug: d.slug,
          documentId: d.id,
          ownerUserId: d.ownerUserId,
          displayTitle: chosen?.title ?? d.title,
          missingRequestedLocale: Boolean(requestedLocale && !matched),
          editorialState: chosen?.editorialState ?? d.editorialState,
          variants: JSON.parse(JSON.stringify(d.variants)),
        };
      });

    return [...folders, ...docNodes].sort((a, b) => {
      const pa = a.parentNodeId ?? "";
      const pb = b.parentNodeId ?? "";
      if (pa !== pb) {
        if (!a.parentNodeId) return -1;
        if (!b.parentNodeId) return 1;
        return pa.localeCompare(pb);
      }
      if (a.position !== b.position) return a.position - b.position;
      return a.nodeId.localeCompare(b.nodeId);
    });
  }

  private renumberGroup(spaceId: string, parentNodeId: string | null) {
    const folders = this.foldersBySpace.get(spaceId) ?? [];
    const docs = this.documents.filter((d) => d.spaceId === spaceId);
    const siblings: {
      kind: "folder" | "document";
      id: string;
      position: number;
    }[] = [
      ...folders
        .filter((f) => f.parentNodeId === parentNodeId)
        .map((f) => ({
          kind: "folder" as const,
          id: f.nodeId,
          position: f.position,
        })),
      ...docs
        .filter((d) => d.parentNodeId === parentNodeId)
        .map((d) => ({
          kind: "document" as const,
          id: d.id,
          position: d.position,
        })),
    ].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));

    siblings.forEach((item, index) => {
      const nextPos = index + 1;
      if (item.kind === "folder") {
        const folder = folders.find((f) => f.nodeId === item.id);
        if (folder && folder.position !== nextPos) {
          folder.position = nextPos;
          folder.etag = this.nextEtag(folder.nodeId);
        }
      } else {
        const doc = docs.find((d) => d.id === item.id);
        if (doc && doc.position !== nextPos) {
          doc.position = nextPos;
          this.docEtags.set(doc.id, this.nextEtag(doc.id));
        }
      }
    });
  }

  private refreshAncestorPaths(spaceId: string) {
    const folders = this.foldersBySpace.get(spaceId) ?? [];
    const docs = this.documents.filter((d) => d.spaceId === spaceId);
    const folderMap = new Map(folders.map((f) => [f.nodeId, f]));
    const docMap = new Map(docs.map((d) => [d.id, d]));

    for (const doc of docs) {
      const path: SpaceNodeAncestor[] = [];
      let current = doc.parentNodeId;
      const seen = new Set<string>([doc.id]);
      while (current && !seen.has(current)) {
        seen.add(current);
        const f = folderMap.get(current);
        if (f) {
          path.unshift({
            nodeId: f.nodeId,
            kind: "folder",
            title: f.name ?? f.nodeId,
            slug: f.slug,
          });
          current = f.parentNodeId;
          continue;
        }
        const p = docMap.get(current);
        if (p) {
          path.unshift({
            nodeId: p.id,
            kind: "document",
            title: p.title,
            slug: p.slug,
          });
          current = p.parentNodeId;
          continue;
        }
        break;
      }
      doc.ancestorPath = path;
    }
  }

  async listSpaces(
    projectId: string,
    params: SpaceFilterParams = {},
    _options?: SpaceListOptions,
    _signal?: AbortSignal,
  ): Promise<SpaceListResult> {
    const projectSpaces = this.spaces.filter((s) => s.projectId === projectId);
    const result = filterAndSortSpaces(projectSpaces, params, "updated");
    const activeSpaces = projectSpaces.filter(
      (s) => s.lifecycle === "active",
    ).length;
    const archivedSpaces = projectSpaces.filter(
      (s) => s.lifecycle === "archived",
    ).length;
    const totalFolders = projectSpaces.reduce(
      (acc, s) => acc + (this.foldersBySpace.get(s.id)?.length ?? 0),
      0,
    );
    const totalDocs = this.documents.filter(
      (d) => d.projectId === projectId,
    ).length;

    return {
      spaces: JSON.parse(JSON.stringify(result)),
      summary: {
        totalSpaces: projectSpaces.length,
        activeSpaces,
        archivedSpaces,
        totalFolders,
        totalDocs,
        docsAvailable: true,
        foldersAvailable: true,
      },
    };
  }

  async getSpace(spaceId: string): Promise<SpaceItem | null> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) return null;
    const folders = this.foldersBySpace.get(spaceId) ?? [];
    return JSON.parse(
      JSON.stringify({
        ...space,
        folderCount: folders.length,
      }),
    );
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
    const exists = this.spaces.find(
      (s) => s.projectId === projectId && s.name.trim() === input.name.trim(),
    );
    if (exists) {
      throw new Error(`422: 项目内已存在同名知识空间 "${input.name}"`);
    }

    const newId = `s_${Date.now().toString(36)}`;
    const newSpace: SpaceItem = {
      id: newId,
      projectId,
      name: input.name.trim(),
      slug: input.slug?.trim() || `space-${newId.slice(-6)}`,
      description: input.description ?? "",
      lifecycle: "active",
      docCount: 0,
      folderCount: 0,
      defaultLocale: input.defaultLocale ?? null,
      defaultAudience: toSpaceAudience(input.defaultAudience ?? "Customer"),
      ownerTeamId: input.ownerTeamId ?? null,
      ownerUserId: input.ownerUserId ?? null,
      coverImageAssetId: input.coverImageAssetId ?? null,
      sitesCount: 0,
      sites: [],
      updatedAt: "刚刚",
      permissionMode: "inherit",
      metadataVersion: `v-${newId}-01`,
      etag: `"${newId}-etag-1"`,
    };

    this.spaces.unshift(newSpace);
    this.foldersBySpace.set(newId, []);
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
    if (!space) throw new Error("404: 知识空间不存在");
    if (space.lifecycle === "archived") {
      throw new Error("409: 已归档的知识空间禁止修改设置");
    }
    if (ifMatch && space.etag && ifMatch !== space.etag) {
      throw new Error(
        "412: 前置条件失败，空间设置已被其他会话更新，请重新加载",
      );
    }

    if (input.name !== undefined) {
      if (!input.name.trim()) throw new Error("422: 空间名称不能为空");
      space.name = input.name.trim();
    }
    if (input.description !== undefined)
      space.description = input.description.trim();
    if (input.defaultLocale !== undefined)
      space.defaultLocale = input.defaultLocale;
    if (input.defaultAudience !== undefined)
      space.defaultAudience = toSpaceAudience(input.defaultAudience);
    if (input.ownerTeamId !== undefined) space.ownerTeamId = input.ownerTeamId;
    if (input.ownerUserId !== undefined) space.ownerUserId = input.ownerUserId;
    if (input.coverImageAssetId !== undefined)
      space.coverImageAssetId = input.coverImageAssetId;

    space.updatedAt = "刚刚";
    space.metadataVersion = `v-${spaceId}-${Date.now()}`;
    space.etag = this.nextEtag(spaceId);

    return JSON.parse(JSON.stringify(space));
  }

  async archiveSpace(
    spaceId: string,
    _idempotencyKey?: string,
  ): Promise<SpaceItem> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) throw new Error("404: 知识空间不存在");
    if (space.lifecycle === "archived") {
      return JSON.parse(JSON.stringify(space));
    }
    space.lifecycle = "archived";
    space.updatedAt = "刚刚";
    space.metadataVersion = `v-${spaceId}-archived-${Date.now()}`;
    space.etag = this.nextEtag(`${spaceId}-archived`);
    return JSON.parse(JSON.stringify(space));
  }

  async getSpaceTree(spaceId: string, locale?: string): Promise<SpaceTreeData> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) {
      throw makeProblemError(404, "NOT_FOUND", "404: 知识空间不存在");
    }
    const nodes = this.allRawNodes(spaceId, locale);
    const folderCount = nodes.filter((n) => n.kind === "folder").length;
    const documentCount = nodes.filter((n) => n.kind === "document").length;
    return {
      spaceId: space.id,
      projectId: space.projectId,
      defaultLocale: space.defaultLocale ?? "zh-CN",
      requestedLocale: locale ?? null,
      nodes,
      summary: {
        totalNodes: nodes.length,
        folderCount,
        documentCount,
      },
      role: space.role ?? "administrator",
    };
  }

  async createSpaceFolder(
    spaceId: string,
    input: CoreCreateSpaceFolderRequest,
    _idempotencyKey?: string,
  ): Promise<SpaceTreeNodeItem> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) {
      throw makeProblemError(404, "NOT_FOUND", "404: 知识空间不存在");
    }
    if (space.lifecycle === "archived") {
      throw makeProblemError(
        409,
        "ARCHIVED",
        "409: 已归档的知识空间禁止新建文件夹",
      );
    }
    const name = input.name?.trim();
    if (!name) {
      throw makeProblemError(
        422,
        "VALIDATION_FAILED",
        "422: 文件夹名称不能为空",
        "/name",
      );
    }

    const allNodes = this.allRawNodes(spaceId);
    const parentNodeId = input.parentNodeId ?? null;
    if (parentNodeId !== null) {
      const parent = allNodes.find((n) => n.nodeId === parentNodeId);
      if (!parent) {
        throw makeProblemError(
          422,
          "VALIDATION_FAILED",
          "422: 目标父级文件夹不存在或不属于同一知识空间",
          "/parentNodeId",
        );
      }
      if (parent.kind !== "folder") {
        throw makeProblemError(
          422,
          "VALIDATION_FAILED",
          "422: 文件夹仅允许放在空间根或其他文件夹下，禁止置于文档之下",
          "/parentNodeId",
        );
      }
      // 深度检查
      let depth = 2;
      let cursor = parent.parentNodeId;
      while (cursor) {
        depth += 1;
        cursor =
          allNodes.find((n) => n.nodeId === cursor)?.parentNodeId ?? null;
      }
      if (depth > MAX_SPACE_TREE_DEPTH) {
        throw makeProblemError(
          422,
          "VALIDATION_FAILED",
          `422: 空间目录树深度不得超过 ${MAX_SPACE_TREE_DEPTH} 层`,
          "/parentNodeId",
        );
      }
    }

    const folders = this.foldersBySpace.get(spaceId) ?? [];
    const slug = input.slug?.trim() || `folder-${Date.now().toString(36)}`;
    if (input.slug && folders.some((f) => f.slug === slug)) {
      throw makeProblemError(
        422,
        "VALIDATION_FAILED",
        "422: 该 Slug 已被同空间其他文件夹使用",
        "/slug",
      );
    }

    const siblings = allNodes.filter((n) => n.parentNodeId === parentNodeId);
    const targetPos =
      input.position !== undefined
        ? Math.max(1, Math.min(siblings.length + 1, input.position))
        : siblings.length + 1;

    // 腾出位置
    for (const sib of siblings) {
      if (sib.position >= targetPos) {
        if (sib.kind === "folder") {
          const f = folders.find((item) => item.nodeId === sib.nodeId);
          if (f) f.position += 1;
        } else {
          const d = this.documents.find((item) => item.id === sib.nodeId);
          if (d) d.position += 1;
        }
      }
    }

    const nodeId = `f_${Date.now().toString(36)}_${this.etagSeq}`;
    const created: SpaceTreeNodeItem = {
      nodeId,
      kind: "folder",
      parentNodeId,
      position: targetPos,
      etag: this.nextEtag(nodeId),
      name,
      slug,
      documentId: null,
      ownerUserId: null,
      displayTitle: name,
      missingRequestedLocale: false,
      editorialState: null,
      variants: [],
    };
    folders.push(created);
    this.foldersBySpace.set(spaceId, folders);
    this.renumberGroup(spaceId, parentNodeId);
    this.refreshAncestorPaths(spaceId);
    space.folderCount = folders.length;
    return JSON.parse(JSON.stringify(created));
  }

  async updateSpaceNode(
    spaceId: string,
    nodeId: string,
    input: CoreUpdateSpaceNodeRequest,
    ifMatch: string,
  ): Promise<SpaceTreeNodeItem> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) throw makeProblemError(404, "NOT_FOUND", "404: 知识空间不存在");
    if (space.lifecycle === "archived") {
      throw makeProblemError(
        409,
        "ARCHIVED",
        "409: 已归档的知识空间禁止修改目录树结构",
      );
    }
    if (!ifMatch) {
      throw makeProblemError(
        428,
        "PRECONDITION_REQUIRED",
        "428: 缺少 If-Match 前置条件",
      );
    }

    const allNodes = this.allRawNodes(spaceId);
    const target = allNodes.find((n) => n.nodeId === nodeId);
    if (!target) {
      throw makeProblemError(404, "NOT_FOUND", "404: 节点不存在");
    }
    if (target.etag !== ifMatch) {
      throw makeProblemError(
        412,
        "RESOURCE_CONFLICT",
        "412: 目录节点已被并发修改，请刷新最新目录树后重试",
      );
    }

    if (
      target.kind === "document" &&
      (input.name !== undefined || input.slug !== undefined)
    ) {
      throw makeProblemError(
        422,
        "VALIDATION_FAILED",
        "422: 文档节点不支持通过目录节点接口修改名称或 Slug",
      );
    }

    const folders = this.foldersBySpace.get(spaceId) ?? [];
    const folderTarget =
      target.kind === "folder"
        ? folders.find((f) => f.nodeId === nodeId)
        : undefined;
    const docTarget =
      target.kind === "document"
        ? this.documents.find((d) => d.id === nodeId && d.spaceId === spaceId)
        : undefined;

    if (input.name !== undefined && folderTarget) {
      if (!input.name.trim()) {
        throw makeProblemError(
          422,
          "VALIDATION_FAILED",
          "422: 文件夹名称不能为空",
          "/name",
        );
      }
      folderTarget.name = input.name.trim();
      folderTarget.displayTitle = folderTarget.name;
    }
    if (input.slug !== undefined && folderTarget) {
      const slug = input.slug.trim();
      if (folders.some((f) => f.nodeId !== nodeId && f.slug === slug)) {
        throw makeProblemError(
          422,
          "VALIDATION_FAILED",
          "422: 该 Slug 已被占用",
          "/slug",
        );
      }
      folderTarget.slug = slug;
    }

    const oldParent = target.parentNodeId;
    const nextParent =
      input.parentNodeId !== undefined ? input.parentNodeId : oldParent;

    if (input.parentNodeId !== undefined) {
      if (nextParent === nodeId) {
        throw makeProblemError(
          422,
          "VALIDATION_FAILED",
          "422: 节点不能将自身设为父级",
          "/parentNodeId",
        );
      }
      if (nextParent !== null) {
        const parentNode = allNodes.find((n) => n.nodeId === nextParent);
        if (!parentNode) {
          throw makeProblemError(
            422,
            "VALIDATION_FAILED",
            "422: 目标父节点不存在",
            "/parentNodeId",
          );
        }
        if (target.kind === "folder" && parentNode.kind !== "folder") {
          throw makeProblemError(
            422,
            "VALIDATION_FAILED",
            "422: 文件夹禁止放入文档之下",
            "/parentNodeId",
          );
        }
        // 成环检查
        let cur: string | null = nextParent;
        while (cur) {
          if (cur === nodeId) {
            throw makeProblemError(
              422,
              "VALIDATION_FAILED",
              "422: 移动目标不能为当前节点的子孙节点",
              "/parentNodeId",
            );
          }
          cur = allNodes.find((n) => n.nodeId === cur)?.parentNodeId ?? null;
        }
      }
    }

    if (input.parentNodeId !== undefined || input.position !== undefined) {
      const siblings = allNodes
        .filter((n) => n.parentNodeId === nextParent && n.nodeId !== nodeId)
        .sort((a, b) => a.position - b.position);
      const nextPos =
        input.position !== undefined
          ? Math.max(1, Math.min(siblings.length + 1, input.position))
          : siblings.length + 1;

      if (folderTarget) {
        folderTarget.parentNodeId = nextParent;
        folderTarget.position = nextPos;
      } else if (docTarget) {
        docTarget.parentNodeId = nextParent;
        docTarget.position = nextPos;
      }

      // 将目标插入新位置
      siblings.forEach((sib, idx) => {
        const slot = idx + 1 >= nextPos ? idx + 2 : idx + 1;
        if (sib.kind === "folder") {
          const f = folders.find((item) => item.nodeId === sib.nodeId);
          if (f) f.position = slot;
        } else {
          const d = this.documents.find((item) => item.id === sib.nodeId);
          if (d) d.position = slot;
        }
      });

      this.renumberGroup(spaceId, nextParent);
      if (oldParent !== nextParent) {
        this.renumberGroup(spaceId, oldParent);
      }
    }

    const updatedEtag = this.nextEtag(nodeId);
    if (folderTarget) folderTarget.etag = updatedEtag;
    else this.docEtags.set(nodeId, updatedEtag);

    this.refreshAncestorPaths(spaceId);
    const updated = this.allRawNodes(spaceId).find((n) => n.nodeId === nodeId)!;
    return JSON.parse(JSON.stringify(updated));
  }

  async deleteSpaceFolder(
    spaceId: string,
    folderId: string,
    ifMatch: string,
  ): Promise<void> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) throw makeProblemError(404, "NOT_FOUND", "404: 知识空间不存在");
    if (space.lifecycle === "archived") {
      throw makeProblemError(
        409,
        "ARCHIVED",
        "409: 已归档的知识空间禁止删除文件夹",
      );
    }
    if (!ifMatch) {
      throw makeProblemError(
        428,
        "PRECONDITION_REQUIRED",
        "428: 缺少 If-Match 前置条件",
      );
    }
    const folders = this.foldersBySpace.get(spaceId) ?? [];
    const target = folders.find((f) => f.nodeId === folderId);
    if (!target) {
      if (
        this.documents.some((d) => d.id === folderId && d.spaceId === spaceId)
      ) {
        throw makeProblemError(
          422,
          "VALIDATION_FAILED",
          "422: 不允许删除文档节点，请使用归档流程",
          "/nodeId",
        );
      }
      throw makeProblemError(404, "NOT_FOUND", "404: 文件夹不存在");
    }
    if (target.etag !== ifMatch) {
      throw makeProblemError(
        412,
        "RESOURCE_CONFLICT",
        "412: 文件夹已被并发修改，请刷新目录树后重试",
      );
    }
    const hasChildren =
      folders.some((f) => f.parentNodeId === folderId) ||
      this.documents.some(
        (d) => d.spaceId === spaceId && d.parentNodeId === folderId,
      );
    if (hasChildren) {
      throw makeProblemError(
        409,
        "FOLDER_NOT_EMPTY",
        "409: 该文件夹非空，请先移出全部子文档和子文件夹后再删除",
      );
    }

    const parentId = target.parentNodeId;
    const nextFolders = folders.filter((f) => f.nodeId !== folderId);
    this.foldersBySpace.set(spaceId, nextFolders);
    this.renumberGroup(spaceId, parentId);
    space.folderCount = nextFolders.length;
  }

  async getSpacePermissions(
    projectId: string,
    spaceId: string,
  ): Promise<SpacePermissionsData> {
    const space = this.spaces.find(
      (s) => s.id === spaceId && s.projectId === projectId,
    );
    if (!space) throw new Error("404: 知识空间不存在");
    const grants = this.grants.get(spaceId) ?? [];
    return {
      spaceId,
      mode: space.permissionMode ?? "inherit",
      grants: JSON.parse(JSON.stringify(grants)),
      documentExceptionsCount: 2,
      ownerTeam: space.ownerTeam ?? "产品知识团队",
      ownerName: space.ownerName ?? "刘芳",
      etag: space.etag ?? '"perm-etag-1"',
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
    if (!space) throw new Error("404: 知识空间不存在");
    if (space.lifecycle === "archived") {
      throw new Error("409: 已归档的知识空间禁止修改权限访问策略");
    }
    if (ifMatch && space.etag && ifMatch !== space.etag) {
      throw new Error("412: 前置条件失败，权限策略已被其他会话更新");
    }
    space.permissionMode = mode;
    space.etag = this.nextEtag(`perm-${spaceId}`);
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
    if (!space) throw new Error("404: 知识空间不存在");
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
    if (!space) throw new Error("404: 知识空间不存在");
    if (space.lifecycle === "archived") {
      throw new Error("409: 已归档的知识空间禁止修改权限授予");
    }
    const currentGrants = this.grants.get(spaceId) ?? [];
    const idx = currentGrants.findIndex((g) => g.id === grantId);
    if (idx === -1) throw new Error("404: 指定的直接授权记录不存在");
    currentGrants.splice(idx, 1);
    this.grants.set(spaceId, currentGrants);
    return true;
  }

  async getSpaceDocuments(spaceId: string): Promise<DocumentItem[]> {
    return JSON.parse(
      JSON.stringify(this.documents.filter((d) => d.spaceId === spaceId)),
    );
  }

  async archiveDocument(documentId: string): Promise<DocumentItem> {
    const doc = this.documents.find((d) => d.id === documentId);
    if (!doc) throw new Error("404: 文档不存在");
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
    if (!space) throw new Error("404: 知识空间不存在");
    const nodes = this.allRawNodes(spaceId);
    const docs = this.documents.filter((d) => d.spaceId === spaceId);
    return computeSpaceStatsFromTree(nodes, docs);
  }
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

function toSpaceAudience(audience: CoreSpace["defaultAudience"]) {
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
    coverImageAssetId: core.coverImageAssetId ?? null,
    role: core.authorization.role,
    lifecycle: core.lifecycle,
    docCount: extra.docCount,
    folderCount: extra.folderCount,
    etag: extra.etag,
  };
}

function adaptSpaceTreeNode(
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
    })),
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
  ): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const { data } = await this.request<Record<string, unknown>>(
        `${endpoint}?${query.toString()}`,
        { signal },
        cacheTtlMs,
      );
      items.push(...((data[key] as T[]) ?? []));
      cursor = (data.nextCursor as string | null) ?? null;
    } while (cursor);
    return items;
  }

  async listSpaces(
    projectId: string,
    params: SpaceFilterParams = {},
    options: SpaceListOptions = {},
    signal?: AbortSignal,
  ): Promise<SpaceListResult> {
    const cores = await this.listAll<CoreSpace>(
      `/projects/${encodeURIComponent(projectId)}/spaces`,
      "items",
      signal,
    );

    const includeCounts = options.includeCounts ?? false;
    const includeFolderCounts =
      includeCounts && (options.includeFolderCounts ?? false);

    let docsAvailable = includeCounts;
    let foldersAvailable = includeFolderCounts;
    const [docs, treeSummaries] = await Promise.all([
      includeCounts
        ? this.listAll<CoreDocument>(
            `/projects/${encodeURIComponent(projectId)}/documents`,
            "items",
            signal,
          ).catch(() => {
            docsAvailable = false;
            return [] as CoreDocument[];
          })
        : Promise.resolve([] as CoreDocument[]),
      includeFolderCounts
        ? Promise.all(
            cores.map((s) =>
              this.getSpaceTree(s.spaceId)
                .then((tree) => [s.spaceId, tree.summary.folderCount] as const)
                .catch(() => {
                  foldersAvailable = false;
                  return [s.spaceId, null] as const;
                }),
            ),
          )
        : Promise.resolve([] as readonly (readonly [string, number | null])[]),
    ]);
    const folderCounts = new Map(treeSummaries);

    const mapped = cores.map((core) => {
      const folderCount = folderCounts.get(core.spaceId);
      return adaptCoreSpace(core, {
        docCount: docsAvailable
          ? docs.filter((d) => d.spaceId === core.spaceId).length
          : undefined,
        folderCount: folderCount ?? undefined,
      });
    });
    const spaces = filterAndSortSpaces(
      mapped,
      params,
      params.sort ?? "updated",
    );

    return {
      spaces,
      summary: {
        totalSpaces: cores.length,
        activeSpaces: cores.filter((s) => s.lifecycle === "active").length,
        archivedSpaces: cores.filter((s) => s.lifecycle === "archived").length,
        totalFolders: Array.from(folderCounts.values()).reduce<number>(
          (acc, count) => acc + (count ?? 0),
          0,
        ),
        totalDocs: docs.length,
        docsAvailable,
        foldersAvailable,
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
      nodes: (data.nodes ?? []).map(adaptSpaceTreeNode),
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
    const [cores, space] = await Promise.all([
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
