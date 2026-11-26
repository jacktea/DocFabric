import type { SpaceTreeNodeItem } from "../../types.ts";
import type { CoreApiDefinition } from "../../services/apiDefinitionService.ts";
import type { CoreDocument } from "../../services/coreApiTypes.ts";
import type {
  ProjectApiDefinitionTrashList,
  ProjectFaqTrashList,
  SpaceTrashList,
  TrashedDocumentItem,
} from "../../services/trashService.ts";

export function formatTrashDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function spaceTrashCount(list: SpaceTrashList | null): number {
  if (!list) return 0;
  return list.documents.length + list.variants.length;
}

export function faqTrashCount(list: ProjectFaqTrashList | null): number {
  if (!list) return 0;
  return list.faqs.length + list.variants.length;
}

export function apiTrashCount(
  list: ProjectApiDefinitionTrashList | null,
): number {
  if (!list) return 0;
  return list.items.length;
}

export function pickFallbackLocaleAfterDelete(
  remainingLocales: readonly string[],
  defaultLocale?: string | null,
): string | null {
  if (remainingLocales.length === 0) return null;
  if (defaultLocale && remainingLocales.includes(defaultLocale)) {
    return defaultLocale;
  }
  return remainingLocales[0] ?? null;
}

export function collectDescendantDocumentIds(
  nodes: readonly SpaceTreeNodeItem[],
  rootNodeId: string,
): Set<string> {
  const childrenByParent = new Map<string, SpaceTreeNodeItem[]>();
  for (const node of nodes) {
    if (!node.parentNodeId) continue;
    const list = childrenByParent.get(node.parentNodeId);
    if (list) list.push(node);
    else childrenByParent.set(node.parentNodeId, [node]);
  }
  const removedNodeIds = new Set<string>([rootNodeId]);
  const removedDocIds = new Set<string>();
  const rootNode = nodes.find((n) => n.nodeId === rootNodeId);
  if (rootNode?.documentId) removedDocIds.add(rootNode.documentId);

  const queue = [rootNodeId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const child of childrenByParent.get(current) ?? []) {
      if (!removedNodeIds.has(child.nodeId)) {
        removedNodeIds.add(child.nodeId);
        if (child.documentId) removedDocIds.add(child.documentId);
        queue.push(child.nodeId);
      }
    }
  }
  return removedDocIds;
}

export function computeNextDocumentAfterDelete(
  nodes: readonly SpaceTreeNodeItem[],
  deletedDocumentId: string,
  strategy: "promote" | "cascade",
): { documentId: string; locale?: string } | null {
  const deletedNode = nodes.find(
    (n) =>
      n.kind === "document" &&
      (n.documentId === deletedDocumentId || n.nodeId === deletedDocumentId),
  );
  const excludedDocIds =
    strategy === "cascade" && deletedNode
      ? collectDescendantDocumentIds(nodes, deletedNode.nodeId)
      : new Set<string>([deletedDocumentId]);

  const docNodes = nodes.filter(
    (n) =>
      n.kind === "document" &&
      n.documentId &&
      !excludedDocIds.has(n.documentId),
  );
  if (docNodes.length === 0) return null;

  // Prefer a sibling after the deleted node, then before, then any remaining doc.
  if (deletedNode) {
    const siblings = nodes
      .filter(
        (n) =>
          n.kind === "document" &&
          n.documentId &&
          !excludedDocIds.has(n.documentId) &&
          n.parentNodeId === deletedNode.parentNodeId,
      )
      .sort((a, b) => a.position - b.position);
    const nextSibling =
      siblings.find((n) => n.position > deletedNode.position) ??
      siblings[siblings.length - 1];
    if (nextSibling?.documentId) {
      return {
        documentId: nextSibling.documentId,
        locale: nextSibling.variants[0]?.locale,
      };
    }
  }

  const first = docNodes[0];
  return first?.documentId
    ? { documentId: first.documentId, locale: first.variants[0]?.locale }
    : null;
}

export function restoreDocumentFeedbackMessage(
  restored: CoreDocument,
  item: Pick<TrashedDocumentItem, "title" | "deletedFromParentNodeId">,
): string {
  const notes: string[] = [];
  if (restored.slugReallocated && restored.slug) {
    notes.push(`原 slug 已被占用，已自动分配新 slug「${restored.slug}」`);
  }
  if (
    item.deletedFromParentNodeId !== null &&
    restored.restoredParentNodeId === null
  ) {
    notes.push("原父节点已不存在，已还原至空间根目录");
  }
  return notes.length > 0
    ? `已还原文档「${item.title}」（${notes.join("；")}）`
    : `已还原文档「${item.title}」`;
}

export function restoreApiFeedbackMessage(restored: CoreApiDefinition): string {
  if (restored.slugReallocated) {
    return `已还原 API 定义「${restored.name}」；原 slug 已被占用，已自动重新分配为「${restored.slug}」。`;
  }
  return `已还原 API 定义「${restored.name}」。`;
}
