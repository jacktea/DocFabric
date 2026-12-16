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
  };
}

export function adaptCoreSpaceTreeNode(
  node: CoreSpaceTreeResponse["nodes"][number],
): SpaceTreeNodeItem {
  return {
    nodeId: node.nodeId,
    kind: node.kind,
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
