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
  BulkDocumentOperation,
  BulkDocumentOperationItem,
  BulkDocumentOperationResult,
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
      isAssignedToMe: (item) =>
        item.variants.some(
          (v) =>
            v.assignedReviewerUserId === "demo-user" &&
            v.editorialState === "in_review",
        ),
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

  async bulkOperateDocuments(
    projectId: string,
    input: BulkDocumentOperation,
  ): Promise<BulkDocumentOperationResult> {
    const items: BulkDocumentOperationItem[] = [];
    const ownerNameFor = (userId: string) =>
      userId === "user-current" ? "李文华" : userId;
    for (const documentId of input.documentIds) {
      const doc = this.documents.find(
        (item) => item.id === documentId && item.projectId === projectId,
      );
      const fail = (
        status: number,
        code: string,
        detail: string,
        locale?: string,
      ) => {
        items.push({
          documentId,
          ...(locale ? { locale } : {}),
          ok: false,
          status,
          code,
          detail,
        });
      };
      if (!doc) {
        fail(404, "NOT_FOUND", "文档不存在或不可见");
        continue;
      }
      if (doc.editorialState === "archived") {
        fail(409, "ARCHIVED", "文档或其语言变体已归档");
        continue;
      }
      switch (input.action) {
        case "assign_owner": {
          const clear = input.clearFields?.includes("owner_user_id");
          const owner = clear ? null : (input.ownerUserId ?? null);
          if (!clear && !input.ownerUserId) {
            fail(422, "VALIDATION_FAILED", "请选择负责人");
            break;
          }
          doc.ownerUserId = owner;
          doc.ownerName = owner ? ownerNameFor(owner) : "未分配";
          items.push({ documentId, ok: true, status: 200 });
          break;
        }
        case "set_governance_dates": {
          const clears = new Set(input.clearFields ?? []);
          const touched =
            input.reviewDate !== undefined ||
            input.expirationDate !== undefined ||
            clears.has("review_date") ||
            clears.has("expiration_date");
          if (!touched) {
            fail(422, "VALIDATION_FAILED", "请至少设置一个治理日期");
            break;
          }
          items.push({ documentId, ok: true, status: 200 });
          break;
        }
        case "set_audience": {
          if (!input.audience) {
            fail(422, "VALIDATION_FAILED", "请选择目标受众");
            break;
          }
          if (input.applyAllVariants) {
            if (doc.variants.some((v) => v.editorialState === "archived")) {
              fail(409, "ARCHIVED", "文档包含已归档语种，整篇已跳过");
              break;
            }
            doc.variants = doc.variants.map((variant) => ({
              ...variant,
              audience: input.audience,
            }));
            doc.audience = input.audience;
            doc.audiences = [input.audience];
            items.push({ documentId, ok: true, status: 200 });
            break;
          }
          const locale = input.locale ?? "";
          const target = doc.variants.find(
            (v) => v.locale.toLowerCase() === locale.toLowerCase(),
          );
          if (!target) {
            fail(404, "NOT_FOUND", "目标语言不存在", locale || undefined);
            break;
          }
          if (target.editorialState === "archived") {
            fail(409, "ARCHIVED", "目标语言已归档", target.locale);
            break;
          }
          target.audience = input.audience;
          doc.audience = doc.variants[0]?.audience ?? input.audience;
          doc.audiences = Array.from(
            new Set(
              doc.variants
                .map((v) => v.audience)
                .filter((a): a is string => Boolean(a)),
            ),
          );
          items.push({
            documentId,
            locale: target.locale,
            ok: true,
            status: 200,
          });
          break;
        }
        case "move_to_node": {
          const target = input.targetParentNodeId ?? null;
          if (target) {
            const folder = (this.folders[doc.spaceId] ?? []).find(
              (node) => node.nodeId === target,
            );
            const parentDoc = this.documents.find(
              (item) => item.id === target && item.spaceId === doc.spaceId,
            );
            if (!folder && !parentDoc) {
              fail(422, "VALIDATION_FAILED", "目标目录不在同一知识空间内");
              break;
            }
            if (target === doc.id) {
              fail(422, "VALIDATION_FAILED", "不能将文档移动到自身下");
              break;
            }
          }
          doc.parentNodeId = target;
          doc.ancestorPath = this.buildAncestorPath(doc.spaceId, target);
          items.push({ documentId, ok: true, status: 200 });
          break;
        }
        case "submit_review": {
          const locale = input.locale ?? "";
          const target = doc.variants.find(
            (v) => v.locale.toLowerCase() === locale.toLowerCase(),
          );
          if (!target) {
            fail(404, "NOT_FOUND", "目标语言不存在", locale || undefined);
            break;
          }
          if (target.editorialState === "archived") {
            fail(409, "ARCHIVED", "目标语言已归档", target.locale);
            break;
          }
          if (target.editorialState === "in_review") {
            fail(409, "EDITORIAL_CONFLICT", "文档已处于审核中", target.locale);
            break;
          }
          const nextRevision = (target.approvedRevision ?? 0) + 1;
          target.editorialState = "in_review";
          target.reviewRevision = nextRevision;
          if (doc.editorialState !== "in_review") {
            doc.editorialState = "in_review";
            doc.reviewRevision = nextRevision;
            doc.revisionText = `修订 #${nextRevision}`;
          }
          items.push({
            documentId,
            locale: target.locale,
            ok: true,
            status: 200,
          });
          break;
        }
        case "move_to_trash": {
          this.documents = this.documents.filter((item) => item.id !== doc.id);
          items.push({ documentId, ok: true, status: 200 });
          break;
        }
        default:
          fail(422, "VALIDATION_FAILED", "不支持的批量动作");
      }
    }
    const succeeded = items.filter((item) => item.ok).length;
    return {
      action: input.action,
      total: items.length,
      succeeded,
      failed: items.length - succeeded,
      items,
    };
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
