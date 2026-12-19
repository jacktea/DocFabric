import type { components } from "@docfabric/core-client";
import { randomId } from "../../utils/randomId.ts";
import { transliterateToAsciiSlug } from "./chinesePinyin.ts";

type Schemas = components["schemas"];
export type SiteNavigationNode = Schemas["SiteNavigationNode"];
export type ResolvedNavigationNode = Schemas["ResolvedNavigationNode"];
export type SiteNavigationResolution = Schemas["SiteNavigationResolution"];
export type NavigationLostSource = Schemas["NavigationLostSource"];
export type NavigationAvailableEntry = Schemas["NavigationAvailableEntry"];
export type NavigationUnusableReason = Schemas["NavigationUnusableReason"];

/** Contract bounds for the stored draft tree (ADR-021 vocabulary extended by
 * P3-T003). Generated children never count. */
export const MAX_NAVIGATION_NODES = 10000;
export const MAX_NAVIGATION_DEPTH = 4;
/** Same pattern as the Publication V1 route and the Site base path. */
export const ROUTE_PATTERN = /^\/([A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*$/;
/** The home route is generated at build time and is never a stored node. */
export const HOME_ROUTE = "/";

export type NodeKind = SiteNavigationNode["kind"];

export const KIND_LABELS: Record<NodeKind, string> = {
  group: "分组",
  page: "文档链接",
  subtree: "子树引用（动态）",
};

export const STATE_LABELS: Record<ResolvedNavigationNode["state"], string> = {
  ok: "来源有效",
  archived_space: "来源空间已归档 · 已从解析排除",
  outside_sources: "来源已不在站点内容来源范围 · 来源丢失",
  missing_node: "引用的节点不存在 · 来源丢失",
};

export const LOST_REASON_LABELS: Record<
  NavigationLostSource["reason"],
  string
> = {
  archived_space: "空间已归档",
  outside_sources: "不在内容来源范围",
  missing_node: "节点不存在",
};

export const UNUSABLE_LABELS: Record<NavigationUnusableReason, string> = {
  missing_approved_translation: "目标语言缺少已批准翻译",
  no_approved_revision: "尚无已批准修订",
  archived_variant: "变体已归档",
};

export function kindLabel(kind: NodeKind): string {
  return KIND_LABELS[kind];
}

/** Generate a collision-free navigation node ID, safe in non-HTTPS LAN
 * contexts where crypto.randomUUID() is unavailable. */
export function nextNavigationNodeId(): string {
  return `nav-${randomId().slice(0, 13)}`;
}

export function makeGroup(
  nodeId: string,
  label: string,
  route: string,
  children: SiteNavigationNode[] = [],
  labels?: Record<string, string>,
): SiteNavigationNode {
  return {
    kind: "group",
    nodeId,
    label,
    ...(labels && Object.keys(labels).length > 0 ? { labels } : {}),
    route,
    children,
    documentId: null,
    spaceId: null,
    rootNodeId: null,
  };
}

export function makePage(
  nodeId: string,
  label: string,
  route: string,
  documentId: string,
  children: SiteNavigationNode[] = [],
  labels?: Record<string, string>,
): SiteNavigationNode {
  return {
    kind: "page",
    nodeId,
    label,
    ...(labels && Object.keys(labels).length > 0 ? { labels } : {}),
    route,
    children: children.length > 0 ? children : null,
    documentId,
    spaceId: null,
    rootNodeId: null,
  };
}

export function makeSubtree(
  nodeId: string,
  label: string,
  route: string,
  spaceId: string,
  rootNodeId: string,
  labels?: Record<string, string>,
): SiteNavigationNode {
  return {
    kind: "subtree",
    nodeId,
    label,
    ...(labels && Object.keys(labels).length > 0 ? { labels } : {}),
    route,
    children: null,
    documentId: null,
    spaceId,
    rootNodeId,
  };
}

export type FlatNode = {
  node: SiteNavigationNode;
  depth: number;
  parentId: string | null;
  index: number;
  siblings: number;
};

/** Depth-first flattening of the stored tree for rendering and keyboard order. */
export function flattenNodes(
  nodes: SiteNavigationNode[],
  depth = 1,
  parentId: string | null = null,
): FlatNode[] {
  const out: FlatNode[] = [];
  nodes.forEach((node, index) => {
    out.push({ node, depth, parentId, index, siblings: nodes.length });
    // Groups and manual pages both carry authored children; Subtrees carry
    // generated children read from the resolution, never from the draft.
    if (node.kind !== "subtree" && node.children)
      out.push(...flattenNodes(node.children, depth + 1, node.nodeId));
  });
  return out;
}

export function countNodes(nodes: SiteNavigationNode[]): number {
  return flattenNodes(nodes).length;
}

export function treeDepth(nodes: SiteNavigationNode[]): number {
  return flattenNodes(nodes).reduce((max, f) => Math.max(max, f.depth), 0);
}

export function findNode(
  nodes: SiteNavigationNode[],
  nodeId: string,
): SiteNavigationNode | null {
  return (
    flattenNodes(nodes).find((f) => f.node.nodeId === nodeId)?.node ?? null
  );
}

/** Immutable node replacement anywhere in the tree. */
export function updateNode(
  nodes: SiteNavigationNode[],
  nodeId: string,
  update: (node: SiteNavigationNode) => SiteNavigationNode,
): SiteNavigationNode[] {
  return nodes.map((node) => {
    if (node.nodeId === nodeId) return update(node);
    if (node.kind !== "subtree" && node.children)
      return { ...node, children: updateNode(node.children, nodeId, update) };
    return node;
  });
}

export function removeNode(
  nodes: SiteNavigationNode[],
  nodeId: string,
): SiteNavigationNode[] {
  return nodes
    .filter((node) => node.nodeId !== nodeId)
    .map((node) =>
      node.kind !== "subtree" && node.children
        ? { ...node, children: removeNode(node.children, nodeId) }
        : node,
    );
}

/** Insert a node as the last child of parentId (root when null). */
export function insertNode(
  nodes: SiteNavigationNode[],
  parentId: string | null,
  child: SiteNavigationNode,
): SiteNavigationNode[] {
  if (parentId === null) return [...nodes, child];
  return updateNode(nodes, parentId, (parent) =>
    parent.kind === "subtree"
      ? parent
      : { ...parent, children: [...(parent.children ?? []), child] },
  );
}

export type MoveDirection = "up" | "down" | "outdent" | "indent";

/** Keyboard-reachable reorder/re-parent. Returns the same array when the move
 * is not possible so callers can disable controls from a dry run. */
export function moveNode(
  nodes: SiteNavigationNode[],
  nodeId: string,
  direction: MoveDirection,
): SiteNavigationNode[] {
  const flat = flattenNodes(nodes);
  const target = flat.find((f) => f.node.nodeId === nodeId);
  if (!target) return nodes;
  const siblingsOf = (parentId: string | null): SiteNavigationNode[] =>
    parentId === null
      ? nodes
      : ((findNode(nodes, parentId)?.children ?? []) as SiteNavigationNode[]);
  const replaceSiblings = (
    parentId: string | null,
    next: SiteNavigationNode[],
  ): SiteNavigationNode[] =>
    parentId === null
      ? next
      : updateNode(nodes, parentId, (p) => ({ ...p, children: next }));
  const siblings = siblingsOf(target.parentId);
  const i = target.index;
  if (direction === "up" || direction === "down") {
    const j = direction === "up" ? i - 1 : i + 1;
    if (j < 0 || j >= siblings.length) return nodes;
    const next = [...siblings];
    [next[i], next[j]] = [next[j], next[i]];
    return replaceSiblings(target.parentId, next);
  }
  if (direction === "indent") {
    // Become the last child of the previous sibling: a group or a document
    // page (wiki hierarchy). Subtree children stay generated only.
    const previous = siblings[i - 1];
    if (!previous || previous.kind === "subtree") return nodes;
    if (target.depth + subtreeDepth(target.node) > MAX_NAVIGATION_DEPTH)
      return nodes;
    const without = siblings.filter((n) => n.nodeId !== nodeId);
    const re = without.map((n) =>
      n.nodeId === previous.nodeId
        ? { ...n, children: [...(n.children ?? []), target.node] }
        : n,
    );
    return replaceSiblings(target.parentId, re);
  }
  // outdent: move after the parent among the grandparent's children.
  if (target.parentId === null) return nodes;
  const parentFlat = flat.find((f) => f.node.nodeId === target.parentId);
  if (!parentFlat) return nodes;
  const removed = removeNode(nodes, nodeId);
  const grandSiblings =
    parentFlat.parentId === null
      ? removed
      : ((findNode(removed, parentFlat.parentId)?.children ??
          []) as SiteNavigationNode[]);
  const at = grandSiblings.findIndex((n) => n.nodeId === target.parentId);
  const next = [...grandSiblings];
  next.splice(at + 1, 0, target.node);
  return parentFlat.parentId === null
    ? next
    : updateNode(removed, parentFlat.parentId, (p) => ({
        ...p,
        children: next,
      }));
}

function subtreeDepth(node: SiteNavigationNode): number {
  if (!node.children || node.children.length === 0) return 0;
  return 1 + Math.max(...node.children.map(subtreeDepth));
}

/** Client-side preview of what the server will block as 422: duplicate
 * stored routes, the reserved home route and malformed routes. */
export type DraftIssue = { nodeId: string; message: string };

export function draftIssues(
  nodes: SiteNavigationNode[],
  maxNodes = MAX_NAVIGATION_NODES,
): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const seen = new Map<string, string>();
  const ids = new Set<string>();
  for (const { node } of flattenNodes(nodes)) {
    if (ids.has(node.nodeId))
      issues.push({ nodeId: node.nodeId, message: "节点 ID 重复" });
    ids.add(node.nodeId);
    if (!node.label.trim())
      issues.push({ nodeId: node.nodeId, message: "显示标题不能为空" });
    if (node.labels) {
      for (const [loc, val] of Object.entries(node.labels)) {
        if (!val.trim() || val.length > 200) {
          issues.push({
            nodeId: node.nodeId,
            message: `${loc} 多语言标题须为 1–200 个字符`,
          });
        }
      }
    }
    if (node.route === HOME_ROUTE)
      issues.push({ nodeId: node.nodeId, message: "首页路由 / 为站点保留" });
    else if (!ROUTE_PATTERN.test(node.route))
      issues.push({
        nodeId: node.nodeId,
        message: "路由须以 / 开头，仅含字母、数字、- 与 _",
      });
    const owner = seen.get(node.route);
    if (owner !== undefined)
      issues.push({ nodeId: node.nodeId, message: `路由与「${owner}」重复` });
    else seen.set(node.route, node.label.trim() || node.nodeId);
  }
  if (countNodes(nodes) > maxNodes)
    issues.push({
      nodeId: "",
      message: `导航节点超过 ${maxNodes} 个上限`,
    });
  if (treeDepth(nodes) > MAX_NAVIGATION_DEPTH)
    issues.push({
      nodeId: "",
      message: `导航层级超过 ${MAX_NAVIGATION_DEPTH} 层上限`,
    });
  return issues;
}

/** Resolved nodes keyed by nodeId, including generated children. */
export function indexResolved(
  resolution: SiteNavigationResolution | null,
): Map<string, ResolvedNavigationNode> {
  const map = new Map<string, ResolvedNavigationNode>();
  const walk = (list: ResolvedNavigationNode[]) => {
    for (const node of list) {
      map.set(node.nodeId, node);
      if (node.children) walk(node.children);
    }
  };
  if (resolution) walk(resolution.nodes);
  return map;
}

export function conflictsByNode(
  resolution: SiteNavigationResolution | null,
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const conflict of resolution?.conflicts ?? [])
    for (const nodeId of conflict.nodeIds)
      map.set(nodeId, [...(map.get(nodeId) ?? []), conflict.route]);
  return map;
}

export function lostByNode(
  resolution: SiteNavigationResolution | null,
): Map<string, NavigationLostSource> {
  return new Map(
    (resolution?.lostSources ?? []).map((lost) => [lost.nodeId, lost]),
  );
}

/** Converting a dynamic subtree reference materializes its generated children as
 * manual group/page nodes with fresh stable ids. Space tree structure stays untouched. */
function convertResolvedChild(
  child: ResolvedNavigationNode,
  nextId: () => string,
): SiteNavigationNode {
  const nested = (child.children ?? []).map((item) =>
    convertResolvedChild(item, nextId),
  );
  const labels =
    child.labels && Object.keys(child.labels).length > 0
      ? { ...child.labels }
      : undefined;
  if (child.documentId) {
    return makePage(
      nextId(),
      child.label,
      child.route,
      child.documentId,
      nested,
      labels,
    );
  }
  return makeGroup(nextId(), child.label, child.route, nested, labels);
}

export function convertToManual(
  node: SiteNavigationNode,
  resolved: ResolvedNavigationNode | undefined,
  nextId: () => string,
): SiteNavigationNode {
  const children = (resolved?.children ?? []).map((child) =>
    convertResolvedChild(child, nextId),
  );
  const labels =
    node.labels && Object.keys(node.labels).length > 0
      ? { ...node.labels }
      : undefined;
  return makeGroup(node.nodeId, node.label, node.route, children, labels);
}

export type PaletteDocument = {
  documentId: string;
  label: string;
  slug?: string;
  publishable: boolean;
  fallback: boolean;
  unusableReason: NavigationUnusableReason | null;
  sources: string[];
};

/** Identity-deduplicated picker list across source scopes; the same document
 * may be referenced from several places without becoming a copy. */
export function paletteDocuments(
  resolution: SiteNavigationResolution | null,
): PaletteDocument[] {
  const map = new Map<string, PaletteDocument>();
  for (const entry of resolution?.available ?? [])
    for (const document of entry.documents) {
      const existing = map.get(document.documentId);
      if (existing) existing.sources.push(entry.label);
      else
        map.set(document.documentId, {
          documentId: document.documentId,
          label: document.label,
          slug: document.slug,
          publishable: document.publishable,
          fallback: document.fallback,
          unusableReason: document.unusableReason ?? null,
          sources: [entry.label],
        });
    }
  return [...map.values()];
}

/** Subtree scopes the site sources cover, usable as dynamic references. */
type SubtreeNodeOption = {
  id: string;
  name: string;
  slug?: string;
  displayLabel?: string;
};
type SubtreeScope = {
  spaceId: string;
  rootNodeId: string;
  label: string;
  optionLabel: string;
  slug?: string;
};

export function subtreeScopes(
  resolution: SiteNavigationResolution | null,
  nodesBySpace: Record<string, SubtreeNodeOption[]>,
): SubtreeScope[] {
  const out: SubtreeScope[] = [];
  const seen = new Set<string>();
  for (const entry of resolution?.available ?? []) {
    if (entry.archivedSpace) continue;
    if (entry.kind === "subtree" && entry.rootNodeId) {
      const key = `${entry.spaceId}:${entry.rootNodeId}`;
      if (!seen.has(key)) {
        seen.add(key);
        const match = nodesBySpace[entry.spaceId]?.find(
          (n) => n.id === entry.rootNodeId,
        );
        out.push({
          spaceId: entry.spaceId,
          rootNodeId: entry.rootNodeId,
          label: entry.label,
          optionLabel: match?.displayLabel
            ? `${entry.label}（${match.displayLabel}）`
            : entry.label,
          slug: match?.slug,
        });
      }
      continue;
    }
    for (const n of nodesBySpace[entry.spaceId] ?? []) {
      const key = `${entry.spaceId}:${n.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        spaceId: entry.spaceId,
        rootNodeId: n.id,
        label: `${entry.label} / ${n.name}`,
        optionLabel: `${entry.label} / ${n.displayLabel ?? n.name}`,
        slug: n.slug,
      });
    }
  }
  return out;
}

/** Resolve a human-readable `Space / Subtree` scope label for a dynamic
 * subtree navigation node from loaded resolution, tree nodes, or spaces. */
export function resolveSubtreeScopeLabel(
  spaceId: string | null | undefined,
  rootNodeId: string | null | undefined,
  resolution: SiteNavigationResolution | null,
  nodesBySpace: Record<string, { id: string; name: string }[]>,
  spaces: readonly { id: string; name: string }[] = [],
): string | null {
  if (!spaceId && !rootNodeId) return null;
  const resolvedSpaceName =
    (spaceId ? spaces.find((s) => s.id === spaceId)?.name : undefined) ??
    resolution?.available.find(
      (entry) => entry.kind === "space" && entry.spaceId === spaceId,
    )?.label ??
    null;
  const resolvedNodeName =
    (spaceId && rootNodeId
      ? nodesBySpace[spaceId]?.find((n) => n.id === rootNodeId)?.name
      : undefined) ??
    resolution?.available.find(
      (entry) =>
        entry.kind === "subtree" &&
        entry.spaceId === spaceId &&
        entry.rootNodeId === rootNodeId,
    )?.label ??
    null;
  if (resolvedSpaceName && resolvedNodeName) {
    if (resolvedNodeName.startsWith(`${resolvedSpaceName} /`)) {
      return resolvedNodeName;
    }
    return `${resolvedSpaceName} / ${resolvedNodeName}`;
  }
  if (resolvedNodeName) return resolvedNodeName;
  if (resolvedSpaceName) return resolvedSpaceName;
  return null;
}

const MAX_SLUG_LENGTH = 64;

function clampSlug(value: string): string {
  if (value.length <= MAX_SLUG_LENGTH) return value;
  const sliced = value.slice(0, MAX_SLUG_LENGTH);
  const lastDash = sliced.lastIndexOf("-");
  const trimmed = lastDash > 16 ? sliced.slice(0, lastDash) : sliced;
  return trimmed.replace(/-+$/g, "") || sliced;
}

/** Derive a route segment from a label (with Chinese pinyin transliteration);
 * falls back to a safe short ASCII placeholder so routes stay readable and never
 * collide with the reserved home route. */
export function slugify(label: string, fallback = "page"): string {
  const slug = transliterateToAsciiSlug(label);
  if (slug) return clampSlug(slug);
  const cleanFallback = fallback
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleanFallback || "page";
}

export function nextNavigationRoute(
  segment: string,
  nodes: SiteNavigationNode[],
  resolved: Iterable<ResolvedNavigationNode>,
): string {
  const key = (path: string) => path.replace(/\/+$/, "").toLowerCase();
  const used = new Set(["/api", "/faq"]);
  for (const { node } of flattenNodes(nodes)) used.add(key(node.route));
  for (const node of resolved) used.add(key(node.route));
  let route = `/${segment}`;
  for (let next = 2; used.has(key(route)); next++) {
    const suffix = `-${next}`;
    const base = segment
      .slice(0, MAX_SLUG_LENGTH - suffix.length)
      .replace(/-+$/, "");
    route = `/${base}${suffix}`;
  }
  return route;
}

export function nodesEqual(
  a: SiteNavigationNode[],
  b: SiteNavigationNode[],
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Update or clear a single per-locale label override on a navigation node. */
export function setNodeLocaleLabel(
  node: SiteNavigationNode,
  locale: string,
  value: string,
): SiteNavigationNode {
  const next: Record<string, string> = { ...(node.labels ?? {}) };
  if (value.trim() === "") {
    delete next[locale];
  } else {
    next[locale] = value;
  }
  if (Object.keys(next).length === 0) {
    const rest = { ...node };
    delete rest.labels;
    return rest;
  }
  return { ...node, labels: next };
}

export type SpaceTreeImportNode = {
  nodeId: string;
  kind: "folder" | "document";
  parentNodeId: string | null;
  position: number;
  name?: string | null;
  labels?: Record<string, string>;
  displayTitle?: string | null;
  slug?: string;
  documentId?: string | null;
};

/** Resolve default-locale label and per-locale labels map for an imported folder. */
export function resolveFolderNavigationLabels(
  item: Pick<
    SpaceTreeImportNode,
    "nodeId" | "name" | "displayTitle" | "labels"
  >,
  siteDefaultLocale?: string,
  spaceDefaultLocale?: string,
): { label: string; labels?: Record<string, string> } {
  const findInMap = (
    map: Record<string, string> | undefined,
    locale: string | undefined,
  ): string | undefined => {
    if (!map || !locale) return undefined;
    if (map[locale]?.trim()) return map[locale].trim();
    const match = Object.entries(map).find(
      ([k, v]) => k.toLowerCase() === locale.toLowerCase() && v.trim() !== "",
    );
    return match?.[1]?.trim();
  };

  const defaultLabel =
    findInMap(item.labels, siteDefaultLocale) ??
    item.displayTitle?.trim() ??
    item.name?.trim() ??
    item.nodeId;

  const extra: Record<string, string> = {};
  for (const [loc, val] of Object.entries(item.labels ?? {})) {
    const trimmed = val.trim();
    if (!trimmed) continue;
    if (
      siteDefaultLocale &&
      loc.toLowerCase() === siteDefaultLocale.toLowerCase()
    ) {
      continue;
    }
    extra[loc] = trimmed;
  }
  if (
    spaceDefaultLocale &&
    siteDefaultLocale &&
    spaceDefaultLocale.toLowerCase() !== siteDefaultLocale.toLowerCase() &&
    item.name?.trim() &&
    !findInMap(extra, spaceDefaultLocale)
  ) {
    extra[spaceDefaultLocale] = item.name.trim();
  }
  return {
    label: defaultLabel,
    ...(Object.keys(extra).length > 0 ? { labels: extra } : {}),
  };
}

export type SpaceNavigationImportMode = "manual" | "subtree";
export type SpaceNavigationMergeMode = "append" | "replace";

export interface SpaceNavigationImportResult {
  nodes: SiteNavigationNode[];
  addedCount: number;
  skippedDuplicates: number;
  flattenedCount: number;
  truncatedCount: number;
}

/** Import an entire Space (or configured subtree root) into Site navigation,
 * preserving folder/document hierarchy and position order up to MAX_NAVIGATION_DEPTH. */
export function importSpaceTreeToNavigation(input: {
  spaceId: string;
  rootNodeId?: string | null;
  siteDefaultLocale?: string;
  spaceDefaultLocale?: string;
  spaceNodes: readonly SpaceTreeImportNode[];
  existingNodes: SiteNavigationNode[];
  resolved: Iterable<ResolvedNavigationNode>;
  mode: SpaceNavigationImportMode;
  merge: SpaceNavigationMergeMode;
  maxNodes?: number;
  nextId: () => string;
}): SpaceNavigationImportResult {
  const baseNodes = input.merge === "replace" ? [] : input.existingNodes;
  const resolvedList =
    input.merge === "replace" ? [] : Array.from(input.resolved);
  const existingDocIds = new Set<string>();
  const existingSubtreeKeys = new Set<string>();
  for (const { node } of flattenNodes(baseNodes)) {
    if (node.kind === "page" && node.documentId) {
      existingDocIds.add(node.documentId);
    }
    if (node.kind === "subtree" && node.spaceId && node.rootNodeId) {
      existingSubtreeKeys.add(`${node.spaceId}:${node.rootNodeId}`);
    }
  }

  const byId = new Map<string, SpaceTreeImportNode>();
  const childrenByParent = new Map<string | null, SpaceTreeImportNode[]>();
  for (const n of input.spaceNodes) {
    byId.set(n.nodeId, n);
  }
  for (const n of input.spaceNodes) {
    const parentKey =
      n.parentNodeId && byId.has(n.parentNodeId) ? n.parentNodeId : null;
    const list = childrenByParent.get(parentKey) ?? [];
    list.push(n);
    childrenByParent.set(parentKey, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort(
      (a, b) => a.position - b.position || a.nodeId.localeCompare(b.nodeId),
    );
  }

  const hasDescendantDoc = (node: SpaceTreeImportNode): boolean => {
    if (node.kind === "document")
      return Boolean(node.documentId ?? node.nodeId);
    return (childrenByParent.get(node.nodeId) ?? []).some(hasDescendantDoc);
  };

  let seeds: SpaceTreeImportNode[];
  if (input.rootNodeId && byId.has(input.rootNodeId)) {
    const root = byId.get(input.rootNodeId)!;
    seeds =
      root.kind === "folder"
        ? (childrenByParent.get(root.nodeId) ?? [])
        : [root];
  } else {
    seeds = childrenByParent.get(null) ?? [];
  }

  const routeKey = (path: string) => path.replace(/\/+$/, "").toLowerCase();
  const usedRoutes = new Set(["/api", "/faq"]);
  for (const { node } of flattenNodes(baseNodes)) {
    usedRoutes.add(routeKey(node.route));
  }
  for (const node of resolvedList) {
    usedRoutes.add(routeKey(node.route));
  }
  const claimUniqueRoute = (label: string, slug?: string): string => {
    const seg =
      slug && /^[A-Za-z0-9_-]+$/.test(slug) ? slug : slugify(label, "page");
    let route = `/${seg}`;
    for (let next = 2; usedRoutes.has(routeKey(route)); next++) {
      const suffix = `-${next}`;
      const base = seg
        .slice(0, MAX_SLUG_LENGTH - suffix.length)
        .replace(/-+$/, "");
      route = `/${base}${suffix}`;
    }
    usedRoutes.add(routeKey(route));
    return route;
  };

  const countTruncatedDocs = (item: SpaceTreeImportNode): number => {
    const kids = childrenByParent.get(item.nodeId) ?? [];
    let total = 0;
    if (item.kind === "document") {
      const docId = item.documentId ?? item.nodeId;
      if (!(input.merge === "append" && existingDocIds.has(docId))) {
        total += 1;
      }
    }
    for (const child of kids) {
      total += countTruncatedDocs(child);
    }
    return total;
  };

  const effectiveMaxNodes =
    input.maxNodes && input.maxNodes > 0
      ? input.maxNodes
      : MAX_NAVIGATION_NODES;
  let budget = Math.max(0, effectiveMaxNodes - countNodes(baseNodes));
  let addedCount = 0;
  let skippedDuplicates = 0;
  let flattenedCount = 0;
  let truncatedCount = 0;

  if (input.mode === "subtree") {
    const imported: SiteNavigationNode[] = [];
    for (const seed of seeds) {
      if (!hasDescendantDoc(seed)) continue;
      if (budget <= 0) {
        truncatedCount++;
        continue;
      }
      const key = `${input.spaceId}:${seed.nodeId}`;
      if (input.merge === "append" && existingSubtreeKeys.has(key)) {
        skippedDuplicates++;
        continue;
      }
      const resolvedSeed =
        seed.kind === "folder"
          ? resolveFolderNavigationLabels(
              seed,
              input.siteDefaultLocale,
              input.spaceDefaultLocale,
            )
          : {
              label: seed.displayTitle ?? seed.name ?? seed.nodeId,
            };
      const route = claimUniqueRoute(resolvedSeed.label, seed.slug);
      imported.push(
        makeSubtree(
          input.nextId(),
          resolvedSeed.label,
          route,
          input.spaceId,
          seed.nodeId,
          resolvedSeed.labels,
        ),
      );
      existingSubtreeKeys.add(key);
      budget--;
      addedCount++;
    }
    return {
      nodes: [...baseNodes, ...imported],
      addedCount,
      skippedDuplicates,
      flattenedCount,
      truncatedCount,
    };
  }

  const flattenDeepDocs = (
    list: readonly SpaceTreeImportNode[],
  ): SiteNavigationNode[] => {
    const out: SiteNavigationNode[] = [];
    for (const item of list) {
      if (item.kind === "folder") {
        out.push(...flattenDeepDocs(childrenByParent.get(item.nodeId) ?? []));
        continue;
      }
      const docId = item.documentId ?? item.nodeId;
      if (input.merge === "append" && existingDocIds.has(docId)) {
        skippedDuplicates++;
      } else if (budget <= 0) {
        truncatedCount++;
      } else {
        const label = item.displayTitle ?? item.name ?? docId;
        const route = claimUniqueRoute(label, item.slug);
        existingDocIds.add(docId);
        budget--;
        addedCount++;
        flattenedCount++;
        out.push(makePage(input.nextId(), label, route, docId));
      }
      out.push(...flattenDeepDocs(childrenByParent.get(item.nodeId) ?? []));
    }
    return out;
  };

  const buildManual = (
    list: readonly SpaceTreeImportNode[],
    depth: number,
  ): SiteNavigationNode[] => {
    if (depth >= MAX_NAVIGATION_DEPTH) {
      // Depth 4 items cannot have authored children; flatten deeper levels into depth 4.
      const out: SiteNavigationNode[] = [];
      for (const item of list) {
        if (item.kind === "folder") {
          out.push(...flattenDeepDocs(childrenByParent.get(item.nodeId) ?? []));
          continue;
        }
        const docId = item.documentId ?? item.nodeId;
        if (input.merge === "append" && existingDocIds.has(docId)) {
          skippedDuplicates++;
        } else if (budget <= 0) {
          truncatedCount++;
        } else {
          const label = item.displayTitle ?? item.name ?? docId;
          const route = claimUniqueRoute(label, item.slug);
          existingDocIds.add(docId);
          budget--;
          addedCount++;
          out.push(makePage(input.nextId(), label, route, docId));
        }
        out.push(...flattenDeepDocs(childrenByParent.get(item.nodeId) ?? []));
      }
      return out;
    }

    const out: SiteNavigationNode[] = [];
    for (const item of list) {
      if (item.kind === "folder") {
        if (!hasDescendantDoc(item)) continue;
        if (budget < 2) {
          // Not enough budget for both folder group and a child; flatten children.
          out.push(...flattenDeepDocs(childrenByParent.get(item.nodeId) ?? []));
          continue;
        }
        budget--;
        const children = buildManual(
          childrenByParent.get(item.nodeId) ?? [],
          depth + 1,
        );
        if (children.length === 0) {
          budget++;
          continue;
        }
        const resolvedFolder = resolveFolderNavigationLabels(
          item,
          input.siteDefaultLocale,
          input.spaceDefaultLocale,
        );
        const route = claimUniqueRoute(resolvedFolder.label, item.slug);
        addedCount++;
        out.push(
          makeGroup(
            input.nextId(),
            resolvedFolder.label,
            route,
            children,
            resolvedFolder.labels,
          ),
        );
        continue;
      }

      const docId = item.documentId ?? item.nodeId;
      const kidsRaw = childrenByParent.get(item.nodeId) ?? [];
      if (input.merge === "append" && existingDocIds.has(docId)) {
        skippedDuplicates++;
        // Promote non-duplicate children to current level so they aren't lost.
        out.push(...buildManual(kidsRaw, depth));
        continue;
      }
      if (budget <= 0) {
        truncatedCount += countTruncatedDocs(item);
        continue;
      }
      const label = item.displayTitle ?? item.name ?? docId;
      const route = claimUniqueRoute(label, item.slug);
      existingDocIds.add(docId);
      budget--;
      addedCount++;
      const children = buildManual(kidsRaw, depth + 1);
      out.push(makePage(input.nextId(), label, route, docId, children));
    }
    return out;
  };

  const imported = buildManual(seeds, 1);
  return {
    nodes: [...baseNodes, ...imported],
    addedCount,
    skippedDuplicates,
    flattenedCount,
    truncatedCount,
  };
}
