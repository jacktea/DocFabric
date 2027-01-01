import type {
  ArchiveImportPreview,
  Audience,
  ImportBlockingError,
  ImportImageRef,
  ImportTreeNode,
  ImportWarning,
  NativePackageImportPreview,
  NativeSnippetFallbackMode,
  SpaceImportCommitInput,
} from "../../services/transferService.ts";
import { isContentSlug } from "../../services/contentSlug.ts";
import type { SpaceItem, SpaceTreeNodeItem } from "../../types.ts";
import {
  buildSpaceTree,
  nodeLabel,
  type TreeBranchNode,
} from "../spaces/spaceTreeModel.ts";

export interface ImportParentOption {
  nodeId: string;
  label: string;
  kind: "folder" | "document";
  depth: number;
}

export interface FlattenedImportTreeRow {
  node: ImportTreeNode;
  depth: number;
  hasChildren: boolean;
}

const VALID_AUDIENCES: readonly Audience[] = [
  "Customer",
  "Public",
  "Partner",
  "Internal",
  "Private",
];

const LOCALE_RE = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/;

/**
 * Normalizes a Space or Project audience string into the exact OpenAPI
 * `Audience` enum expected by `commitSpaceImport`.
 */
export function normalizeImportAudience(
  raw: string | null | undefined,
  fallback: Audience = "Customer",
): Audience {
  if (!raw) return fallback;
  const matched = VALID_AUDIENCES.find(
    (item) => item.toLowerCase() === raw.trim().toLowerCase(),
  );
  return matched ?? fallback;
}

export function isImportLocaleValid(locale: string): boolean {
  return LOCALE_RE.test(locale.trim());
}

export function isImportSlugValid(slug: string): boolean {
  const trimmed = slug.trim();
  if (!trimmed) return true;
  return isContentSlug(trimmed);
}

/**
 * Builds selectable parent node options from a Space tree.
 * Respects the 10-level maximum Space tree depth.
 */
export function buildImportParentOptions(
  nodes: SpaceTreeNodeItem[],
): ImportParentOption[] {
  const out: ImportParentOption[] = [];
  const branches = buildSpaceTree(nodes);
  const walk = (list: TreeBranchNode[]) => {
    for (const branch of list) {
      if (branch.depth < 10) {
        out.push({
          nodeId: branch.node.nodeId,
          label: nodeLabel(branch.node),
          kind: branch.node.kind,
          depth: branch.depth,
        });
        walk(branch.children);
      }
    }
  };
  walk(branches);
  return out;
}

/**
 * Flattens an `ArchiveImportPreview.tree` depth-first for accessible rendering.
 */
export function flattenImportPreviewTree(
  tree: readonly ImportTreeNode[],
): FlattenedImportTreeRow[] {
  const rows: FlattenedImportTreeRow[] = [];
  const walk = (nodes: readonly ImportTreeNode[], fallbackDepth: number) => {
    for (const node of nodes) {
      const depth = node.depth || fallbackDepth;
      const children = Array.isArray(node.children) ? node.children : [];
      rows.push({
        node,
        depth,
        hasChildren: children.length > 0,
      });
      if (children.length > 0) {
        walk(children, depth + 1);
      }
    }
  };
  walk(tree, 1);
  return rows;
}

/**
 * Computes maximum depth within an archive tree preview.
 */
export function maxArchiveTreeDepth(tree: readonly ImportTreeNode[]): number {
  let max = 0;
  for (const row of flattenImportPreviewTree(tree)) {
    if (row.depth > max) max = row.depth;
  }
  return max;
}

/**
 * Determines whether a staged archive preview is blocked from submission.
 */
export function isArchivePreviewBlocked(
  preview: Pick<
    ArchiveImportPreview,
    "state" | "blockingErrors" | "previewJobId"
  >,
): boolean {
  return (
    preview.state === "blocked" ||
    preview.blockingErrors.length > 0 ||
    !preview.previewJobId
  );
}

export function isNativePackagePreviewBlocked(
  preview: Pick<
    NativePackageImportPreview,
    "state" | "blockingErrors" | "previewJobId"
  >,
): boolean {
  return isArchivePreviewBlocked(preview);
}

export function isImportPreviewExpiredError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: number }).status;
  const code = (err as { code?: string }).code;
  return status === 410 || code === "IMPORT_PREVIEW_EXPIRED";
}

export function isDocumentConflictError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: number }).status;
  const code = (err as { code?: string }).code;
  return status === 412 || code === "DOCUMENT_CONFLICT";
}

/**
 * Summarizes image references from preview (deduplicated vs new vs external).
 */
export function summarizeImportImages(images: readonly ImportImageRef[]): {
  total: number;
  deduplicated: number;
  external: number;
  localOrEmbedded: number;
} {
  let deduplicated = 0;
  let external = 0;
  let localOrEmbedded = 0;
  for (const img of images) {
    if (img.resolvedAssetId) deduplicated++;
    if (img.kind === "external") external++;
    else localOrEmbedded++;
  }
  return {
    total: images.length,
    deduplicated,
    external,
    localOrEmbedded,
  };
}

/**
 * ADR-061 D6: Import is strictly limited to Space Editor / Administrator.
 * Viewer and Reviewer must not see import actions.
 */
export function canRoleImport(
  role: string | null | undefined,
  demo = false,
): boolean {
  if (demo) {
    return role !== "viewer" && role !== "reviewer";
  }
  return role === "editor" || role === "administrator";
}

/**
 * Derives import permission in DocumentEditor from PermissionView `actions[]`.
 * In `permissions.go`, `reviewer` has `approve` without `manage_permissions`,
 * whereas `editor` lacks `approve` and `administrator` has `manage_permissions`.
 */
export function canImportFromEditorActions(
  actions: readonly string[],
): boolean {
  return (
    actions.includes("edit") &&
    (!actions.includes("approve") || actions.includes("manage_permissions"))
  );
}

export function getSpaceImportDisabledReason(params: {
  projectArchived: boolean;
  spaceArchived: boolean;
}): string | null {
  if (params.projectArchived) {
    return "当前项目已归档，导入新建与覆盖操作已冻结（仅允许导出）。";
  }
  if (params.spaceArchived) {
    return "当前知识空间已归档，导入操作已冻结（仅允许导出）。";
  }
  return null;
}

export function filterImportableSpaces(
  spaces: readonly SpaceItem[],
  demo = false,
): SpaceItem[] {
  return spaces.filter(
    (space) => space.lifecycle === "active" && canRoleImport(space.role, demo),
  );
}

export function buildSingleCommitPayload(params: {
  file: File | Blob;
  fileName: string;
  sourceSha256: string;
  title: string;
  slug: string;
  locale: string;
  audience: Audience;
  parentNodeId: string | null;
  assetFolderId: string | null;
  importExternalImages: boolean;
}): SpaceImportCommitInput {
  return {
    source: "single_file",
    file: params.file,
    fileName: params.fileName,
    sourceSha256: params.sourceSha256,
    title: params.title.trim(),
    slug: params.slug.trim() || null,
    locale: params.locale.trim(),
    audience: params.audience,
    parentNodeId: params.parentNodeId,
    assetFolderId: params.assetFolderId,
    importExternalImages: params.importExternalImages,
  };
}

export function buildArchiveCommitPayload(params: {
  previewJobId: string;
  locale: string;
  audience: Audience;
  parentNodeId: string | null;
  assetFolderId: string | null;
  importExternalImages: boolean;
}): SpaceImportCommitInput {
  return {
    source: "archive_preview",
    previewJobId: params.previewJobId,
    locale: params.locale.trim(),
    audience: params.audience,
    parentNodeId: params.parentNodeId,
    assetFolderId: params.assetFolderId,
    importExternalImages: params.importExternalImages,
  };
}

export function buildNativeCommitPayload(params: {
  previewJobId: string;
  parentNodeId: string | null;
  assetFolderId: string | null;
  snippetFallbackMode: NativeSnippetFallbackMode;
}): SpaceImportCommitInput {
  return {
    source: "native_package_preview",
    previewJobId: params.previewJobId,
    parentNodeId: params.parentNodeId,
    assetFolderId: params.assetFolderId,
    snippetFallbackMode: params.snippetFallbackMode,
  };
}

export function hasUnresolvedImportImages(
  images: readonly ImportImageRef[] | undefined,
): boolean {
  return Boolean(
    images?.some(
      (img) => Boolean(img.placeholderAssetId) && !img.resolvedAssetId,
    ),
  );
}

export function resolvePreviewImageAssets(
  body: unknown,
  images: readonly ImportImageRef[] | undefined,
): unknown {
  if (!images || images.length === 0) return body;
  const resolvedMap = new Map<string, string>();
  for (const ref of images) {
    if (
      ref.placeholderAssetId &&
      typeof ref.resolvedAssetId === "string" &&
      ref.resolvedAssetId.length > 0
    ) {
      resolvedMap.set(ref.placeholderAssetId, ref.resolvedAssetId);
    }
  }
  if (resolvedMap.size === 0) return body;

  const cloneAndReplace = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(cloneAndReplace);
    }
    if (!value || typeof value !== "object") {
      return value;
    }
    const node = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = k === "content" ? cloneAndReplace(v) : v;
    }
    if (
      node.type === "image" &&
      node.attrs &&
      typeof node.attrs === "object" &&
      !Array.isArray(node.attrs)
    ) {
      const attrs = node.attrs as Record<string, unknown>;
      const assetId = attrs.assetId;
      if (typeof assetId === "string" && resolvedMap.has(assetId)) {
        out.attrs = { ...attrs, assetId: resolvedMap.get(assetId) };
      }
    }
    return out;
  };

  return cloneAndReplace(body);
}

export type { ImportBlockingError, ImportWarning };
