import type { SpaceNodeAncestor, SpaceTreeNodeItem } from "../../types.ts";

export const MAX_SPACE_TREE_DEPTH = 10;

export interface TreeBranchNode {
  node: SpaceTreeNodeItem;
  depth: number;
  children: TreeBranchNode[];
}

export interface FlattenedTreeRow {
  node: SpaceTreeNodeItem;
  depth: number;
  hasChildren: boolean;
}

export type DropPlacement = "before" | "inside" | "after";

export interface NodeMovePlan {
  allowed: boolean;
  reason?: string;
  parentNodeId: string | null;
  position: number;
}

export interface MoveParentOption {
  nodeId: string | null;
  label: string;
  kind: "root" | "folder" | "document";
  depth: number;
}

function sortNodes(a: SpaceTreeNodeItem, b: SpaceTreeNodeItem): number {
  if (a.position !== b.position) return a.position - b.position;
  return a.nodeId.localeCompare(b.nodeId);
}

export function buildSpaceTree(nodes: SpaceTreeNodeItem[]): TreeBranchNode[] {
  const byId = new Map<string, SpaceTreeNodeItem>();
  for (const node of nodes) {
    byId.set(node.nodeId, node);
  }

  const childrenMap = new Map<string | null, SpaceTreeNodeItem[]>();
  for (const node of nodes) {
    const effectiveParent =
      node.parentNodeId &&
      node.parentNodeId !== node.nodeId &&
      byId.has(node.parentNodeId)
        ? node.parentNodeId
        : null;
    const list = childrenMap.get(effectiveParent) ?? [];
    list.push(node);
    childrenMap.set(effectiveParent, list);
  }

  const visited = new Set<string>();
  const buildBranch = (
    parentId: string | null,
    depth: number,
  ): TreeBranchNode[] => {
    const items = [...(childrenMap.get(parentId) ?? [])].sort(sortNodes);
    const out: TreeBranchNode[] = [];
    for (const node of items) {
      if (visited.has(node.nodeId)) continue;
      visited.add(node.nodeId);
      out.push({
        node,
        depth,
        children: buildBranch(node.nodeId, depth + 1),
      });
    }
    return out;
  };

  return buildBranch(null, 1);
}

export function flattenVisibleSpaceTree(
  branches: TreeBranchNode[],
  expandedIds: ReadonlySet<string>,
): FlattenedTreeRow[] {
  const rows: FlattenedTreeRow[] = [];
  const walk = (list: TreeBranchNode[]) => {
    for (const branch of list) {
      const hasChildren = branch.children.length > 0;
      rows.push({
        node: branch.node,
        depth: branch.depth,
        hasChildren,
      });
      if (hasChildren && expandedIds.has(branch.node.nodeId)) {
        walk(branch.children);
      }
    }
  };
  walk(branches);
  return rows;
}

export function collectAncestorIds(
  nodes: SpaceTreeNodeItem[],
  nodeId: string | null,
): string[] {
  if (!nodeId) return [];
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const ancestors: string[] = [];
  let cursor = byId.get(nodeId)?.parentNodeId ?? null;
  const seen = new Set<string>([nodeId]);
  while (cursor && byId.has(cursor) && !seen.has(cursor)) {
    seen.add(cursor);
    ancestors.unshift(cursor);
    cursor = byId.get(cursor)?.parentNodeId ?? null;
  }
  return ancestors;
}

export function collectDescendantIds(
  nodes: SpaceTreeNodeItem[],
  nodeId: string,
): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const n of nodes) {
    if (n.parentNodeId) {
      const list = childrenByParent.get(n.parentNodeId) ?? [];
      list.push(n.nodeId);
      childrenByParent.set(n.parentNodeId, list);
    }
  }
  const descendants = new Set<string>();
  const queue = [...(childrenByParent.get(nodeId) ?? [])];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (descendants.has(id)) continue;
    descendants.add(id);
    for (const childId of childrenByParent.get(id) ?? []) {
      queue.push(childId);
    }
  }
  return descendants;
}

export function subtreeHeight(
  nodes: SpaceTreeNodeItem[],
  nodeId: string,
): number {
  const childrenByParent = new Map<string, string[]>();
  for (const n of nodes) {
    if (n.parentNodeId) {
      const list = childrenByParent.get(n.parentNodeId) ?? [];
      list.push(n.nodeId);
      childrenByParent.set(n.parentNodeId, list);
    }
  }
  const seen = new Set<string>();
  const measure = (id: string): number => {
    if (seen.has(id)) return 1;
    seen.add(id);
    const kids = childrenByParent.get(id) ?? [];
    if (kids.length === 0) return 1;
    return 1 + Math.max(...kids.map(measure));
  };
  return measure(nodeId);
}

export function nodeLabel(node: SpaceTreeNodeItem): string {
  if (node.kind === "folder") {
    return node.displayTitle ?? node.name ?? node.nodeId;
  }
  return (
    node.displayTitle ?? node.variants[0]?.title ?? node.slug ?? node.nodeId
  );
}

export function filterSpaceTree(
  nodes: SpaceTreeNodeItem[],
  query: string,
): {
  filteredNodes: SpaceTreeNodeItem[];
  autoExpandedIds: Set<string>;
} {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return { filteredNodes: nodes, autoExpandedIds: new Set() };
  }
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const visibleIds = new Set<string>();
  const autoExpandedIds = new Set<string>();

  for (const node of nodes) {
    const haystacks = [
      node.name,
      node.displayTitle,
      node.slug,
      ...Object.values(node.labels ?? {}),
      ...node.variants.map((v) => v.title),
    ]
      .filter((item): item is string => Boolean(item))
      .map((item) => item.toLowerCase());

    if (haystacks.some((text) => text.includes(trimmed))) {
      visibleIds.add(node.nodeId);
      let cursor = node.parentNodeId;
      const seen = new Set<string>([node.nodeId]);
      while (cursor && byId.has(cursor) && !seen.has(cursor)) {
        seen.add(cursor);
        visibleIds.add(cursor);
        autoExpandedIds.add(cursor);
        cursor = byId.get(cursor)?.parentNodeId ?? null;
      }
    }
  }

  return {
    filteredNodes: nodes.filter((n) => visibleIds.has(n.nodeId)),
    autoExpandedIds,
  };
}

function parentDepth(
  nodes: SpaceTreeNodeItem[],
  parentNodeId: string | null,
): number {
  if (parentNodeId === null) return 0;
  return collectAncestorIds(nodes, parentNodeId).length + 1;
}

export function isLeafDocumentNode(
  node: Pick<SpaceTreeNodeItem, "kind" | "documentKind">,
): boolean {
  return (
    node.kind === "document" &&
    (node.documentKind === "file" || node.documentKind === "board")
  );
}

export function computeDropMove(
  nodes: SpaceTreeNodeItem[],
  dragNodeId: string,
  targetNodeId: string,
  placement: DropPlacement,
): NodeMovePlan {
  if (dragNodeId === targetNodeId) {
    return {
      allowed: false,
      reason: "不能将节点移动到自身",
      parentNodeId: null,
      position: 1,
    };
  }
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const dragNode = byId.get(dragNodeId);
  const targetNode = byId.get(targetNodeId);
  if (!dragNode || !targetNode) {
    return {
      allowed: false,
      reason: "目标节点不存在",
      parentNodeId: null,
      position: 1,
    };
  }

  const descendants = collectDescendantIds(nodes, dragNodeId);
  if (descendants.has(targetNodeId)) {
    return {
      allowed: false,
      reason: "不能将节点移入其自身后代",
      parentNodeId: null,
      position: 1,
    };
  }

  const targetParentId =
    placement === "inside" ? targetNode.nodeId : targetNode.parentNodeId;
  const targetParentNode = targetParentId ? byId.get(targetParentId) : null;

  // 核心产品不变量：file / board 为严格叶子节点，禁止挂载任何子节点
  if (targetParentNode && isLeafDocumentNode(targetParentNode)) {
    return {
      allowed: false,
      reason:
        targetParentNode.documentKind === "board"
          ? "画板文档不能包含子节点"
          : "文件文档不能包含子节点",
      parentNodeId: null,
      position: 1,
    };
  }

  // 核心产品不变量：Folder 禁止放入 Document 之下
  if (dragNode.kind === "folder" && targetParentNode?.kind === "document") {
    return {
      allowed: false,
      reason: "文件夹不能放入文档之下",
      parentNodeId: null,
      position: 1,
    };
  }

  const height = subtreeHeight(nodes, dragNodeId);
  const nextDepth = parentDepth(nodes, targetParentId) + height;
  if (nextDepth > MAX_SPACE_TREE_DEPTH) {
    return {
      allowed: false,
      reason: `树形深度不能超过 ${MAX_SPACE_TREE_DEPTH} 层`,
      parentNodeId: null,
      position: 1,
    };
  }

  const siblings = nodes
    .filter(
      (n) =>
        (n.parentNodeId ?? null) === (targetParentId ?? null) &&
        n.nodeId !== dragNodeId,
    )
    .sort(sortNodes);

  if (placement === "inside") {
    return {
      allowed: true,
      parentNodeId: targetParentId,
      position: siblings.length + 1,
    };
  }

  const targetIdx = siblings.findIndex((s) => s.nodeId === targetNodeId);
  if (targetIdx === -1) {
    return {
      allowed: true,
      parentNodeId: targetParentId,
      position: siblings.length + 1,
    };
  }

  const slot = placement === "before" ? targetIdx + 1 : targetIdx + 2;
  return {
    allowed: true,
    parentNodeId: targetParentId,
    position: slot,
  };
}

export function computeKeyboardMove(
  nodes: SpaceTreeNodeItem[],
  nodeId: string,
  action: "up" | "down" | "indent" | "outdent",
): NodeMovePlan {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const node = byId.get(nodeId);
  if (!node) {
    return {
      allowed: false,
      reason: "节点不存在",
      parentNodeId: null,
      position: 1,
    };
  }

  const siblings = nodes
    .filter((n) => (n.parentNodeId ?? null) === (node.parentNodeId ?? null))
    .sort(sortNodes);
  const index = siblings.findIndex((s) => s.nodeId === nodeId);

  if (action === "up") {
    if (index <= 0) {
      return {
        allowed: false,
        reason: "已经是同级第一项",
        parentNodeId: node.parentNodeId,
        position: 1,
      };
    }
    return {
      allowed: true,
      parentNodeId: node.parentNodeId,
      position: index, // 1-based target slot = (index - 1) + 1
    };
  }

  if (action === "down") {
    if (index === -1 || index >= siblings.length - 1) {
      return {
        allowed: false,
        reason: "已经是同级最后一项",
        parentNodeId: node.parentNodeId,
        position: siblings.length,
      };
    }
    return {
      allowed: true,
      parentNodeId: node.parentNodeId,
      position: index + 2,
    };
  }

  if (action === "indent") {
    if (index <= 0) {
      return {
        allowed: false,
        reason: "同级首项无法缩进为子级",
        parentNodeId: node.parentNodeId,
        position: 1,
      };
    }
    const prevSibling = siblings[index - 1];
    if (isLeafDocumentNode(prevSibling)) {
      return {
        allowed: false,
        reason:
          prevSibling.documentKind === "board"
            ? "画板文档不能包含子节点"
            : "文件文档不能包含子节点",
        parentNodeId: node.parentNodeId,
        position: node.position,
      };
    }
    if (node.kind === "folder" && prevSibling.kind === "document") {
      return {
        allowed: false,
        reason: "文件夹不能放入文档之下",
        parentNodeId: node.parentNodeId,
        position: node.position,
      };
    }
    const nextDepth =
      parentDepth(nodes, prevSibling.nodeId) + subtreeHeight(nodes, nodeId);
    if (nextDepth > MAX_SPACE_TREE_DEPTH) {
      return {
        allowed: false,
        reason: `树形深度不能超过 ${MAX_SPACE_TREE_DEPTH} 层`,
        parentNodeId: node.parentNodeId,
        position: node.position,
      };
    }
    const targetSiblings = nodes.filter(
      (n) => n.parentNodeId === prevSibling.nodeId,
    );
    return {
      allowed: true,
      parentNodeId: prevSibling.nodeId,
      position: targetSiblings.length + 1,
    };
  }

  // outdent
  if (node.parentNodeId === null) {
    return {
      allowed: false,
      reason: "已在空间根目录，无法继续提升层级",
      parentNodeId: null,
      position: node.position,
    };
  }
  const currentParent = byId.get(node.parentNodeId);
  if (!currentParent) {
    return {
      allowed: true,
      parentNodeId: null,
      position: 1,
    };
  }
  const grandParentId = currentParent.parentNodeId ?? null;
  const grandParentNode = grandParentId ? byId.get(grandParentId) : null;
  if (node.kind === "folder" && grandParentNode?.kind === "document") {
    return {
      allowed: false,
      reason: "文件夹不能放入文档之下",
      parentNodeId: node.parentNodeId,
      position: node.position,
    };
  }
  const parentSiblings = nodes
    .filter((n) => (n.parentNodeId ?? null) === grandParentId)
    .sort(sortNodes);
  const parentIdx = parentSiblings.findIndex(
    (n) => n.nodeId === currentParent.nodeId,
  );
  return {
    allowed: true,
    parentNodeId: grandParentId,
    position: (parentIdx === -1 ? parentSiblings.length : parentIdx + 1) + 1,
  };
}

export function getValidMoveParents(
  nodes: SpaceTreeNodeItem[],
  nodeId: string,
): MoveParentOption[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const node = byId.get(nodeId);
  if (!node) return [];
  const excluded = collectDescendantIds(nodes, nodeId);
  excluded.add(nodeId);
  const height = subtreeHeight(nodes, nodeId);

  const options: MoveParentOption[] = [
    {
      nodeId: null,
      label: "空间根目录",
      kind: "root",
      depth: 0,
    },
  ];

  const branches = buildSpaceTree(nodes);
  const walk = (list: TreeBranchNode[]) => {
    for (const branch of list) {
      const candidate = branch.node;
      if (!excluded.has(candidate.nodeId)) {
        const allowKind =
          !isLeafDocumentNode(candidate) &&
          (node.kind === "document" || candidate.kind === "folder");
        const allowDepth = branch.depth + height <= MAX_SPACE_TREE_DEPTH;
        if (allowKind && allowDepth) {
          options.push({
            nodeId: candidate.nodeId,
            label: nodeLabel(candidate),
            kind: candidate.kind,
            depth: branch.depth,
          });
        }
      }
      walk(branch.children);
    }
  };
  walk(branches);
  return options;
}

export function buildAncestorBreadcrumbs(
  nodes: SpaceTreeNodeItem[],
  nodeId: string | null,
): SpaceNodeAncestor[] {
  if (!nodeId) return [];
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const target = byId.get(nodeId);
  if (!target) return [];
  const ancestorIds = collectAncestorIds(nodes, nodeId);
  return ancestorIds
    .map((id) => byId.get(id))
    .filter((n): n is SpaceTreeNodeItem => Boolean(n))
    .map((n) => ({
      nodeId: n.nodeId,
      kind: n.kind,
      title: nodeLabel(n),
      slug: n.slug,
    }));
}

/**
 * P8-T021: fixed-height windowing for the Space tree. Every tree row shares the
 * same 34px rhythm (`min-h-8` + `space-y-0.5`), so a pure arithmetic window is
 * enough; small trees keep the full list to preserve keyboard tab order.
 */
export const SPACE_TREE_ROW_HEIGHT = 34;
export const SPACE_TREE_VIRTUAL_THRESHOLD = 50;
export const SPACE_TREE_OVERSCAN = 8;

export interface SpaceTreeWindow {
  start: number;
  end: number;
  paddingTop: number;
  paddingBottom: number;
}

export function computeSpaceTreeWindow(
  rowCount: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight = SPACE_TREE_ROW_HEIGHT,
  overscan = SPACE_TREE_OVERSCAN,
  threshold = SPACE_TREE_VIRTUAL_THRESHOLD,
): SpaceTreeWindow {
  if (rowCount <= threshold) {
    return {
      start: 0,
      end: rowCount,
      paddingTop: 0,
      paddingBottom: 0,
    };
  }
  const safeScroll = Math.max(0, scrollTop);
  const first = Math.floor(safeScroll / rowHeight);
  const visible = Math.ceil(Math.max(0, viewportHeight) / rowHeight);
  const start = Math.max(0, first - overscan);
  const end = Math.min(rowCount, first + visible + overscan);
  return {
    start,
    end,
    paddingTop: start * rowHeight,
    paddingBottom: (rowCount - end) * rowHeight,
  };
}
