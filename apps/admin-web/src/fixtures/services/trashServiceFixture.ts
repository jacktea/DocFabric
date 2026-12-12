// P8-T021: ?demo=fixture implementation. Never statically imported by the
// production graph; loaded on demand by src/fixtures/demoServices.ts.
import type { Tagged } from "../../services/editorService.ts";
import type { CoreDocument } from "../../services/coreApiTypes.ts";
import type { CoreFaq } from "../../services/faqService.ts";
import type { CoreApiDefinition } from "../../services/apiDefinitionService.ts";
import type {
  TrashService,
  SpaceTrashList,
  ProjectFaqTrashList,
  ProjectApiDefinitionTrashList,
  ChildrenDeletionStrategy,
  DocumentDeletePreflight,
  DeleteDocumentRequest,
  DeleteDocumentResult,
  RestoreDocumentRequest,
  EmptySpaceTrashResult,
  DeleteFaqResult,
  EmptyProjectFaqTrashResult,
  ApiDefinitionDeletePreflight,
  DeleteApiDefinitionRequest,
  DeleteApiDefinitionResult,
  EmptyProjectApiDefinitionTrashResult,
} from "../../services/trashService.ts";
import { trashHttpError } from "../../services/trashService.ts";

export class FixtureTrashService implements TrashService {
  readonly demo = true;
  private readonly spaceTrash = new Map<string, SpaceTrashList>();
  private readonly faqTrash = new Map<string, ProjectFaqTrashList>();
  private readonly apiTrash = new Map<string, ProjectApiDefinitionTrashList>();

  seedSpaceTrash(list: SpaceTrashList) {
    this.spaceTrash.set(list.spaceId, structuredClone(list));
  }

  seedFaqTrash(list: ProjectFaqTrashList) {
    this.faqTrash.set(list.projectId, structuredClone(list));
  }

  seedApiTrash(list: ProjectApiDefinitionTrashList) {
    this.apiTrash.set(list.projectId, structuredClone(list));
  }

  async getDocumentDeletePreflight(
    documentId: string,
    childrenStrategy: ChildrenDeletionStrategy = "promote",
  ): Promise<DocumentDeletePreflight> {
    return {
      documentId,
      childrenStrategy,
      directChildCount: 0,
      descendantCount: 0,
      hasHiddenOrUnauthorizedDescendants: false,
      referencingDocumentCount: 0,
      activeSiteBindings: [],
      canForceUnbindSites: true,
    };
  }

  async deleteDocument(
    documentId: string,
    _etag: string,
    _request?: DeleteDocumentRequest,
  ): Promise<DeleteDocumentResult> {
    return {
      documentId,
      trashedCount: 1,
      promotedChildCount: 0,
      unboundSiteIds: [],
      deletedAt: new Date().toISOString(),
    };
  }

  async restoreDocument(
    documentId: string,
    _etag: string,
    request?: RestoreDocumentRequest,
  ): Promise<Tagged<CoreDocument>> {
    for (const trash of this.spaceTrash.values()) {
      const idx = trash.documents.findIndex((d) => d.documentId === documentId);
      if (idx >= 0) {
        const [item] = trash.documents.splice(idx, 1);
        return {
          etag: `"doc-${documentId}-restored"`,
          value: {
            documentId: item.documentId,
            projectId: item.projectId,
            spaceId: item.spaceId,
            slug: item.slug ?? "restored-doc",
            parentNodeId: request?.parentNodeId ?? item.deletedFromParentNodeId,
            position: 1,
            ancestorPath: [],
            variants: item.locales.map((locale) => ({
              locale,
              title: item.title,
              editorialState: "draft",
              approvedRevision: null,
              reviewRevision: null,
            })),
            authorization: item.authorization,
          },
        };
      }
    }
    throw trashHttpError(404, { code: "NOT_FOUND" });
  }

  async purgeDocument(documentId: string, _etag: string): Promise<void> {
    for (const trash of this.spaceTrash.values()) {
      const idx = trash.documents.findIndex((d) => d.documentId === documentId);
      if (idx >= 0) {
        trash.documents.splice(idx, 1);
        return;
      }
    }
  }

  async deleteDocumentVariant(
    documentId: string,
    _locale: string,
    _etag: string,
  ): Promise<Tagged<CoreDocument>> {
    throw trashHttpError(404, { code: "NOT_FOUND", target: documentId });
  }

  async restoreDocumentVariant(
    documentId: string,
    locale: string,
    _etag: string,
  ): Promise<Tagged<CoreDocument>> {
    for (const trash of this.spaceTrash.values()) {
      const idx = trash.variants.findIndex(
        (v) => v.documentId === documentId && v.locale === locale,
      );
      if (idx >= 0) {
        const [item] = trash.variants.splice(idx, 1);
        return {
          etag: `"doc-${documentId}-var-restored"`,
          value: {
            documentId: item.documentId,
            projectId: item.projectId,
            spaceId: item.spaceId,
            parentNodeId: null,
            position: 1,
            ancestorPath: [],
            variants: [
              {
                locale: item.locale,
                title: item.title,
                editorialState: "draft",
                approvedRevision: null,
                reviewRevision: null,
              },
            ],
            authorization: {
              principalId: "user-demo",
              organizationId: "org-1",
              projectId: item.projectId,
              spaceId: item.spaceId,
              role: "administrator",
            },
          },
        };
      }
    }
    throw trashHttpError(404, { code: "NOT_FOUND" });
  }

  async purgeDocumentVariant(
    documentId: string,
    locale: string,
    _etag: string,
  ): Promise<void> {
    for (const trash of this.spaceTrash.values()) {
      const idx = trash.variants.findIndex(
        (v) => v.documentId === documentId && v.locale === locale,
      );
      if (idx >= 0) {
        trash.variants.splice(idx, 1);
        return;
      }
    }
  }

  async listSpaceTrash(spaceId: string): Promise<SpaceTrashList> {
    const existing = this.spaceTrash.get(spaceId);
    if (existing) return structuredClone(existing);
    return {
      spaceId,
      projectId: "project-airplm",
      documents: [],
      variants: [],
    };
  }

  async emptySpaceTrash(spaceId: string): Promise<EmptySpaceTrashResult> {
    const existing = this.spaceTrash.get(spaceId);
    if (!existing) {
      return {
        spaceId,
        purgedDocuments: 0,
        purgedVariants: 0,
        skippedCount: 0,
      };
    }
    const purgedDocuments = existing.documents.length;
    const purgedVariants = existing.variants.length;
    existing.documents = [];
    existing.variants = [];
    return {
      spaceId,
      purgedDocuments,
      purgedVariants,
      skippedCount: 0,
    };
  }

  async deleteFaq(faqId: string, _etag: string): Promise<DeleteFaqResult> {
    return { faqId, deletedAt: new Date().toISOString() };
  }

  async restoreFaq(faqId: string, _etag: string): Promise<Tagged<CoreFaq>> {
    for (const trash of this.faqTrash.values()) {
      const idx = trash.faqs.findIndex((f) => f.faqId === faqId);
      if (idx >= 0) {
        const [item] = trash.faqs.splice(idx, 1);
        return {
          etag: `"faq-${faqId}-restored"`,
          value: {
            faqId: item.faqId,
            projectId: item.projectId,
            locales: item.locales,
            authorization: item.authorization,
          },
        };
      }
    }
    throw trashHttpError(404, { code: "NOT_FOUND" });
  }

  async purgeFaq(faqId: string, _etag: string): Promise<void> {
    for (const trash of this.faqTrash.values()) {
      const idx = trash.faqs.findIndex((f) => f.faqId === faqId);
      if (idx >= 0) {
        trash.faqs.splice(idx, 1);
        return;
      }
    }
  }

  async deleteFaqVariant(
    faqId: string,
    _locale: string,
    _etag: string,
  ): Promise<Tagged<CoreFaq>> {
    throw trashHttpError(404, { code: "NOT_FOUND", target: faqId });
  }

  async restoreFaqVariant(
    faqId: string,
    locale: string,
    _etag: string,
  ): Promise<Tagged<CoreFaq>> {
    for (const trash of this.faqTrash.values()) {
      const idx = trash.variants.findIndex(
        (v) => v.faqId === faqId && v.locale === locale,
      );
      if (idx >= 0) {
        const [item] = trash.variants.splice(idx, 1);
        return {
          etag: `"faq-${faqId}-var-restored"`,
          value: {
            faqId: item.faqId,
            projectId: item.projectId,
            locales: [item.locale],
            authorization: {
              principalId: "user-demo",
              organizationId: "org-1",
              projectId: item.projectId,
              spaceId: null,
              role: "administrator",
            },
          },
        };
      }
    }
    throw trashHttpError(404, { code: "NOT_FOUND" });
  }

  async purgeFaqVariant(
    faqId: string,
    locale: string,
    _etag: string,
  ): Promise<void> {
    for (const trash of this.faqTrash.values()) {
      const idx = trash.variants.findIndex(
        (v) => v.faqId === faqId && v.locale === locale,
      );
      if (idx >= 0) {
        trash.variants.splice(idx, 1);
        return;
      }
    }
  }

  async listProjectFaqTrash(projectId: string): Promise<ProjectFaqTrashList> {
    const existing = this.faqTrash.get(projectId);
    if (existing) return structuredClone(existing);
    return { projectId, faqs: [], variants: [] };
  }

  async emptyProjectFaqTrash(
    projectId: string,
  ): Promise<EmptyProjectFaqTrashResult> {
    const existing = this.faqTrash.get(projectId);
    if (!existing) return { projectId, purgedFaqs: 0, purgedVariants: 0 };
    const purgedFaqs = existing.faqs.length;
    const purgedVariants = existing.variants.length;
    existing.faqs = [];
    existing.variants = [];
    return { projectId, purgedFaqs, purgedVariants };
  }

  async getApiDefinitionDeletePreflight(
    apiDefinitionId: string,
  ): Promise<ApiDefinitionDeletePreflight> {
    return {
      apiDefinitionId,
      revisionCount: 0,
      referencingDocumentCount: 0,
      activeSiteBindings: [],
      canForceUnbindSites: true,
    };
  }

  async deleteApiDefinition(
    apiDefinitionId: string,
    _etag: string,
    _request?: DeleteApiDefinitionRequest,
  ): Promise<DeleteApiDefinitionResult> {
    return {
      apiDefinitionId,
      unboundSiteIds: [],
      deletedAt: new Date().toISOString(),
    };
  }

  async restoreApiDefinition(
    apiDefinitionId: string,
    _etag: string,
  ): Promise<Tagged<CoreApiDefinition>> {
    for (const trash of this.apiTrash.values()) {
      const idx = trash.items.findIndex(
        (item) => item.apiDefinitionId === apiDefinitionId,
      );
      if (idx >= 0) {
        const [item] = trash.items.splice(idx, 1);
        return {
          etag: `"api-${apiDefinitionId}-restored"`,
          value: {
            apiDefinitionId: item.apiDefinitionId,
            projectId: item.projectId,
            slug: item.slug ?? "restored-api",
            name: item.name,
            description: "",
            lifecycle: item.lifecycle,
            revisionCount: item.revisionCount,
            latestRevision: null,
            ownerUserId: null,
            ownerTeamId: null,
            authorization: item.authorization,
            createdAt: item.deletedAt,
            updatedAt: new Date().toISOString(),
          },
        };
      }
    }
    throw trashHttpError(404, { code: "NOT_FOUND" });
  }

  async purgeApiDefinition(
    apiDefinitionId: string,
    _etag: string,
  ): Promise<void> {
    for (const trash of this.apiTrash.values()) {
      const idx = trash.items.findIndex(
        (item) => item.apiDefinitionId === apiDefinitionId,
      );
      if (idx >= 0) {
        trash.items.splice(idx, 1);
        return;
      }
    }
  }

  async listProjectApiDefinitionTrash(
    projectId: string,
  ): Promise<ProjectApiDefinitionTrashList> {
    const existing = this.apiTrash.get(projectId);
    if (existing) return structuredClone(existing);
    return { projectId, items: [] };
  }

  async emptyProjectApiDefinitionTrash(
    projectId: string,
  ): Promise<EmptyProjectApiDefinitionTrashResult> {
    const existing = this.apiTrash.get(projectId);
    if (!existing) return { projectId, purgedCount: 0 };
    const purgedCount = existing.items.length;
    existing.items = [];
    return { projectId, purgedCount };
  }
}
