import type { DocumentItem, SpaceTreeNodeItem } from "../../types.ts";
import {
  buildSpaceTree,
  nodeLabel,
  type TreeBranchNode,
} from "./spaceTreeModel.ts";

export type SpaceDocumentTreeRow =
  | {
      kind: "folder";
      nodeId: string;
      depth: number;
      hasChildren: boolean;
      expanded: boolean;
      title: string;
      matchedDocCount: number;
      editableDescendantDocIds: string[];
      selectionState: "all" | "some" | "none";
    }
  | {
      kind: "document";
      nodeId: string;
      depth: number;
      hasChildren: boolean;
      expanded: boolean;
      document: DocumentItem;
      editable: boolean;
      selected: boolean;
    }
  | {
      kind: "ancestor_document";
      nodeId: string;
      depth: number;
      hasChildren: boolean;
      expanded: boolean;
      title: string;
      documentId: string;
      matchedDescendantCount: number;
    };

export interface BuildSpaceDocumentTreeInput {
  treeNodes: readonly SpaceTreeNodeItem[];
  documents: readonly DocumentItem[];
  filtered: boolean;
  showEmptyFolders: boolean;
  expandedIds: ReadonlySet<string>;
  canEdit: (doc: DocumentItem) => boolean;
  selectedDocIds: ReadonlySet<string>;
  subtreeRootNodeId?: string;
}

interface AnnotatedBranch {
  branch: TreeBranchNode;
  matchedDoc: DocumentItem | null;
  children: AnnotatedBranch[];
  matchedDocCount: number;
  editableDescendantDocIds: string[];
  keep: boolean;
}

function findBranch(
  branches: readonly TreeBranchNode[],
  targetNodeId: string,
): TreeBranchNode | null {
  for (const branch of branches) {
    if (branch.node.nodeId === targetNodeId) return branch;
    const nested = findBranch(branch.children, targetNodeId);
    if (nested) return nested;
  }
  return null;
}

function computeSelectionState(
  editableIds: readonly string[],
  selectedDocIds: ReadonlySet<string>,
): "all" | "some" | "none" {
  if (editableIds.length === 0) return "none";
  let count = 0;
  for (const id of editableIds) {
    if (selectedDocIds.has(id)) count += 1;
  }
  if (count === 0) return "none";
  if (count === editableIds.length) return "all";
  return "some";
}

export function collectExpandableTreeNodeIds(
  branchesOrRows: readonly {
    node?: SpaceTreeNodeItem;
    children?: readonly unknown[];
    nodeId?: string;
    hasChildren?: boolean;
  }[],
): string[] {
  const ids: string[] = [];
  const walk = (list: readonly unknown[]) => {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const entry = item as {
        node?: SpaceTreeNodeItem;
        children?: readonly unknown[];
        nodeId?: string;
        hasChildren?: boolean;
      };
      if (entry.node && Array.isArray(entry.children)) {
        if (entry.children.length > 0) {
          ids.push(entry.node.nodeId);
          walk(entry.children);
        }
      } else if (entry.nodeId && entry.hasChildren) {
        ids.push(entry.nodeId);
      }
    }
  };
  walk(branchesOrRows);
  return ids;
}

export function buildSpaceDocumentTreeRows(
  input: BuildSpaceDocumentTreeInput,
): {
  rows: SpaceDocumentTreeRow[];
  expandableNodeIds: string[];
} {
  const allBranches = buildSpaceTree([...input.treeNodes]);
  const rootBranches = (() => {
    if (!input.subtreeRootNodeId) return allBranches;
    const found = findBranch(allBranches, input.subtreeRootNodeId);
    return found ? [found] : allBranches;
  })();

  const docById = new Map<string, DocumentItem>();
  for (const doc of input.documents) {
    docById.set(doc.id, doc);
  }
  const placedDocIds = new Set<string>();

  const annotate = (branch: TreeBranchNode): AnnotatedBranch => {
    const children = branch.children
      .map(annotate)
      .filter((child) => child.keep);
    const matchedDoc =
      branch.node.kind === "document" && branch.node.documentId
        ? (docById.get(branch.node.documentId) ?? null)
        : null;

    let matchedDocCount = matchedDoc ? 1 : 0;
    const editableDescendantDocIds: string[] = [];
    if (matchedDoc && input.canEdit(matchedDoc)) {
      editableDescendantDocIds.push(matchedDoc.id);
    }
    for (const child of children) {
      matchedDocCount += child.matchedDocCount;
      editableDescendantDocIds.push(...child.editableDescendantDocIds);
    }
    const keep =
      Boolean(matchedDoc) ||
      children.length > 0 ||
      (!input.filtered &&
        input.showEmptyFolders &&
        branch.node.kind === "folder");

    return {
      branch,
      matchedDoc,
      children,
      matchedDocCount,
      editableDescendantDocIds,
      keep,
    };
  };

  const annotatedRoots = rootBranches.map(annotate).filter((node) => node.keep);
  const rows: SpaceDocumentTreeRow[] = [];
  const expandableNodeIds: string[] = [];

  const flatten = (list: readonly AnnotatedBranch[], depth: number) => {
    for (const entry of list) {
      const nodeId = entry.branch.node.nodeId;
      const hasChildren = entry.children.length > 0;
      if (hasChildren) expandableNodeIds.push(nodeId);
      const expanded = !hasChildren || input.expandedIds.has(nodeId);

      if (entry.branch.node.kind === "folder") {
        rows.push({
          kind: "folder",
          nodeId,
          depth,
          hasChildren,
          expanded,
          title: nodeLabel(entry.branch.node),
          matchedDocCount: entry.matchedDocCount,
          editableDescendantDocIds: entry.editableDescendantDocIds,
          selectionState: computeSelectionState(
            entry.editableDescendantDocIds,
            input.selectedDocIds,
          ),
        });
      } else if (entry.matchedDoc) {
        placedDocIds.add(entry.matchedDoc.id);
        rows.push({
          kind: "document",
          nodeId,
          depth,
          hasChildren,
          expanded,
          document: entry.matchedDoc,
          editable: input.canEdit(entry.matchedDoc),
          selected: input.selectedDocIds.has(entry.matchedDoc.id),
        });
      } else {
        rows.push({
          kind: "ancestor_document",
          nodeId,
          depth,
          hasChildren,
          expanded,
          title: nodeLabel(entry.branch.node),
          documentId: entry.branch.node.documentId ?? nodeId,
          matchedDescendantCount: entry.matchedDocCount,
        });
      }

      if (hasChildren && expanded) {
        flatten(entry.children, depth + 1);
      }
    }
  };

  flatten(annotatedRoots, 1);

  // Defensive fallback: never silently drop documents that are not yet in the
  // space tree snapshot (e.g., race right after create/import).
  for (const doc of input.documents) {
    if (placedDocIds.has(doc.id)) continue;
    rows.push({
      kind: "document",
      nodeId: `doc-fallback-${doc.id}`,
      depth: 1,
      hasChildren: false,
      expanded: false,
      document: doc,
      editable: input.canEdit(doc),
      selected: input.selectedDocIds.has(doc.id),
    });
  }

  return { rows, expandableNodeIds };
}
