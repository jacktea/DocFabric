// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { SpaceItem } from "../../types.ts";
import type { SpaceTreeNodeItem } from "../../types.ts";
import type { DocumentItem } from "../../types.ts";
import type { SpaceDirectGrant } from "../../types.ts";
import { FIXTURE_SPACES } from "../mockData.ts";
import { FIXTURE_SPACE_FOLDERS } from "../mockData.ts";
import { FIXTURE_DOCUMENTS } from "../mockData.ts";
import { FIXTURE_SPACE_DIRECT_GRANTS } from "../mockData.ts";
import type { SpaceNodeAncestor } from "../../types.ts";
import type { SpaceTreeData } from "../../types.ts";
import type { CoreCreateSpaceFolderRequest } from "../../services/coreApiTypes.ts";
import type { CoreUpdateSpaceNodeRequest } from "../../services/coreApiTypes.ts";
import type { SpaceStats } from "../../types.ts";
import type {
  SpaceService,
  SpaceFilterParams,
  SpaceListOptions,
  SpaceListResult,
  SpaceOwnerCandidate,
  CreateSpaceInput,
  UpdateSpaceInput,
  SpaceDeletePreflight,
  DeleteSpaceInput,
  DeleteSpaceResult,
  SpacePermissionsData,
} from "../../services/spaceService.ts";
import {
  filterAndSortSpaces,
  toSpaceAudience,
  computeSpaceStatsFromTree,
} from "../../services/spaceService.ts";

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
    const folders = (this.foldersBySpace.get(spaceId) ?? []).map((f) => {
      const labels = f.labels ? { ...f.labels } : undefined;
      const findLabel = (loc: string): string | undefined => {
        if (!labels) return undefined;
        if (labels[loc]) return labels[loc];
        const match = Object.entries(labels).find(
          ([k]) => k.toLowerCase() === loc.toLowerCase(),
        );
        return match?.[1];
      };
      const defaultDisplay = findLabel(defaultLocale) ?? f.name ?? f.nodeId;
      const requestedMatch = requestedLocale
        ? findLabel(requestedLocale)
        : undefined;
      const isDefaultRequested =
        Boolean(requestedLocale) &&
        requestedLocale!.toLowerCase() === defaultLocale.toLowerCase();
      return {
        ...f,
        labels,
        displayTitle:
          requestedMatch ??
          (isDefaultRequested ? (f.name ?? defaultDisplay) : defaultDisplay),
        missingRequestedLocale: Boolean(
          requestedLocale && !requestedMatch && !isDefaultRequested,
        ),
        variants: [],
      };
    });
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

  async getSpaceDeletePreflight(
    spaceId: string,
  ): Promise<SpaceDeletePreflight> {
    const space = this.spaces.find((s) => s.id === spaceId);
    if (!space) {
      throw makeProblemError(404, "NOT_FOUND", "404: 知识空间不存在");
    }
    const activeDocs = this.documents.filter(
      (d) => d.spaceId === spaceId,
    ).length;
    const folders = (this.foldersBySpace.get(spaceId) ?? []).filter(
      (n) => n.kind === "folder",
    ).length;
    const bindings = (space.sites ?? []).map((site) => ({
      siteId: site.id,
      siteName: site.name,
      bindingKind: "site_source_space" as const,
      nodeId: null,
      route: null,
      documentId: null,
      canUnbind: true,
    }));
    return {
      spaceId: space.id,
      documentCount: activeDocs,
      trashedDocumentCount: 0,
      folderCount: folders,
      referencingDocumentCount: 0,
      activeSiteBindings: bindings,
      canForceUnbindSites: true,
    };
  }

  async deleteSpace(
    spaceId: string,
    input: DeleteSpaceInput,
    ifMatch: string,
  ): Promise<DeleteSpaceResult> {
    const idx = this.spaces.findIndex((s) => s.id === spaceId);
    if (idx < 0) {
      throw makeProblemError(404, "NOT_FOUND", "404: 知识空间不存在");
    }
    const space = this.spaces[idx];
    if (!ifMatch) {
      throw makeProblemError(
        428,
        "PRECONDITION_REQUIRED",
        "428: 缺少 If-Match",
      );
    }
    if (space.etag && ifMatch !== space.etag) {
      throw makeProblemError(
        412,
        "RESOURCE_CONFLICT",
        "412: 空间已被其他人修改",
      );
    }
    if (input.confirm !== true) {
      throw makeProblemError(422, "VALIDATION_FAILED", "422: 必须确认删除");
    }
    const bindings = (space.sites ?? []).map((site) => ({
      siteId: site.id,
      siteName: site.name,
      bindingKind: "site_source_space" as const,
      nodeId: null,
      route: null,
      documentId: null,
      canUnbind: true,
    }));
    if (bindings.length > 0 && !input.force) {
      const err = makeProblemError(
        409,
        "NODE_IN_USE",
        "409: 知识空间仍被活跃站点引用",
      ) as Error & { bindings?: typeof bindings };
      err.bindings = bindings;
      throw err;
    }
    const deletedDocs = this.documents.filter((d) => d.spaceId === spaceId);
    const deletedFolders = (this.foldersBySpace.get(spaceId) ?? []).filter(
      (n) => n.kind === "folder",
    ).length;
    this.spaces.splice(idx, 1);
    this.foldersBySpace.delete(spaceId);
    this.grants.delete(spaceId);
    for (const doc of deletedDocs) {
      this.docEtags.delete(doc.id);
    }
    this.documents = this.documents.filter((d) => d.spaceId !== spaceId);
    return {
      spaceId,
      deletedDocumentCount: deletedDocs.length,
      deletedFolderCount: deletedFolders,
      unboundSiteIds: input.force ? bindings.map((b) => b.siteId) : [],
      cancelledTransferJobCount: 0,
      cancelledAiJobCount: 0,
      deletedAt: new Date().toISOString(),
    };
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

    const labels =
      input.labels && Object.keys(input.labels).length > 0
        ? { ...input.labels }
        : undefined;
    const nodeId = `f_${Date.now().toString(36)}_${this.etagSeq}`;
    const created: SpaceTreeNodeItem = {
      nodeId,
      kind: "folder",
      parentNodeId,
      position: targetPos,
      etag: this.nextEtag(nodeId),
      name,
      ...(labels ? { labels } : {}),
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
      (input.name !== undefined ||
        input.slug !== undefined ||
        input.labels !== undefined)
    ) {
      throw makeProblemError(
        422,
        "VALIDATION_FAILED",
        "422: 文档节点不支持通过目录节点接口修改名称、多语言或 Slug",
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
    if (input.labels !== undefined && folderTarget) {
      const cleaned: Record<string, string> = {};
      for (const [loc, val] of Object.entries(input.labels)) {
        const trimmed = val.trim();
        if (!trimmed) {
          throw makeProblemError(
            422,
            "VALIDATION_FAILED",
            "422: 文件夹多语言名称不能为空",
            "/labels",
          );
        }
        cleaned[loc] = trimmed;
      }
      if (Object.keys(cleaned).length > 0) {
        folderTarget.labels = cleaned;
      } else {
        delete folderTarget.labels;
      }
      folderTarget.etag = this.nextEtag(folderTarget.nodeId);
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

const MAX_SPACE_TREE_DEPTH = 10;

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
