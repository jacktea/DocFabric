import type {
  CoreSpaceTreeResponse,
  CoreVariantSummary,
} from "./coreApiTypes.ts";
import type {
  DocumentItem,
  EditorialState,
  SpaceTreeNodeItem,
} from "../types.ts";

/**
 * Shared Core -> Admin Web domain adapters so document listings and unified
 * space tree views preserve identical variant metadata (including
 * `hasUnapprovedChanges`) without divergent inline copies.
 */
export function adaptCoreVariantSummary(
  variant: CoreVariantSummary,
): DocumentItem["variants"][number] {
  return {
    locale: variant.locale,
    title: variant.title,
    editorialState: variant.editorialState as EditorialState,
    approvedRevision: variant.approvedRevision,
    reviewRevision: variant.reviewRevision,
    audience: variant.audience,
    ...(variant.hasUnapprovedChanges !== undefined
      ? { hasUnapprovedChanges: variant.hasUnapprovedChanges }
      : {}),
    ...(variant.assignedReviewerUserId !== undefined
      ? { assignedReviewerUserId: variant.assignedReviewerUserId }
      : {}),
    ...(variant.assignedReviewerDisplayName !== undefined
      ? { assignedReviewerDisplayName: variant.assignedReviewerDisplayName }
      : {}),
    ...(variant.assignedAt !== undefined
      ? { assignedAt: variant.assignedAt }
      : {}),
    ...(variant.unresolvedAnnotationCount !== undefined
      ? { unresolvedAnnotationCount: variant.unresolvedAnnotationCount }
      : {}),
  };
}

export function adaptCoreSpaceTreeNode(
  node: CoreSpaceTreeResponse["nodes"][number],
): SpaceTreeNodeItem {
  return {
    nodeId: node.nodeId,
    kind: node.kind,
    ...(node.documentKind ? { documentKind: node.documentKind } : {}),
    ...(node.description !== undefined
      ? { description: node.description }
      : {}),
    ...(node.file ? { file: node.file } : {}),
    ...(node.board ? { board: node.board } : {}),
    parentNodeId: node.parentNodeId,
    position: node.position,
    etag: node.etag,
    name: node.name,
    labels: node.labels,
    slug: node.slug,
    documentId: node.documentId,
    ownerUserId: node.ownerUserId,
    displayTitle: node.displayTitle,
    missingRequestedLocale: node.missingRequestedLocale,
    editorialState: node.editorialState,
    variants: (node.variants ?? []).map(adaptCoreVariantSummary),
  };
}
