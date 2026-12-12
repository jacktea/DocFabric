// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { DocumentItem } from "../../types.ts";
import type { SpaceItem } from "../../types.ts";
import type { SpaceTreeNodeItem } from "../../types.ts";
import { FIXTURE_DOCUMENTS } from "../mockData.ts";
import { FIXTURE_SPACES } from "../mockData.ts";
import { FIXTURE_SPACE_FOLDERS } from "../mockData.ts";
import type { DocumentFilterParams } from "../../types.ts";
import type { DocumentSummaryCounts } from "../../types.ts";
import type { SpaceNodeAncestor } from "../../types.ts";
import type { CoreDuplicateDocumentRequest } from "../../services/coreApiTypes.ts";
import type { CoreCreateDocumentVariantRequest } from "../../services/coreApiTypes.ts";
import type {
  DocumentService,
  DocumentServiceCapabilities,
  DocumentCreationContext,
  DocumentListResult,
  DocumentPageParams,
  CreateDocumentInput,
  DocumentViewSemantics,
} from "../../services/documentService.ts";
import {
  summarizeDocuments,
  filterDocumentItems,
  documentHttpError,
} from "../../services/documentService.ts";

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

  async listSpaces(
    projectId: string,
    _signal?: AbortSignal,
  ): Promise<SpaceItem[]> {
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

  async listDocumentsPage(
    projectId: string,
    params: DocumentPageParams = {},
  ): Promise<DocumentListResult> {
    const universe = this.documents.filter((d) => d.projectId === projectId);
    const filtered = filterDocumentItems(universe, params, {
      isMine: (item) => this.isMine(item),
      hasTimestamps: true,
    });
    const limit = params.limit ?? 50;
    const offset = params.cursor ? parseInt(params.cursor, 10) || 0 : 0;
    const pageItems = applyDocumentSort(filtered, params).slice(
      offset,
      offset + limit,
    );
    return {
      documents: pageItems,
      summary: summarizeDocuments(universe),
      nextCursor:
        offset + limit < filtered.length ? String(offset + limit) : null,
      total: filtered.length,
    };
  }

  async getDocumentSummary(projectId: string): Promise<DocumentSummaryCounts> {
    return summarizeDocuments(
      this.documents.filter((d) => d.projectId === projectId),
    );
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
        },
      ],
      locales: [input.locale],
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
    };
    doc.variants = [...doc.variants, newVariant];
    doc.locales = doc.variants.map((v) => v.locale);
    return JSON.parse(JSON.stringify(doc));
  }
}

export function applyDocumentSort(
  source: DocumentItem[],
  params: { sort?: "id" | "updated_at" | "created_at"; order?: "asc" | "desc" },
): DocumentItem[] {
  const sorted = [...source];
  const order = params.order === "desc" ? -1 : 1;
  if (params.sort === "updated_at") {
    sorted.sort((a, b) => order * a.lastUpdated.localeCompare(b.lastUpdated));
  } else {
    sorted.sort((a, b) => order * a.id.localeCompare(b.id));
  }
  return sorted;
}

const FIXTURE_DOCUMENT_SEMANTICS: DocumentViewSemantics = {
  isMine: (item) =>
    item.ownerName.includes("李文华") || item.lastUpdatedBy.includes("李文华"),
  hasTimestamps: true,
};

export const defaultDocumentService = new DefaultDocumentService();
