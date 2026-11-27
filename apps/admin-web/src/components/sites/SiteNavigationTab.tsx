import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpSiteService,
  type Site,
  type SiteNavigationNode,
  type SiteNavigationResolution,
  type SiteService,
} from "../../services/siteService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  Button,
  ConsoleIcon,
  Input,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@docfabric/ui";
import {
  AsyncState,
  CopyableId,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import {
  flattenSpaceTreeOptions,
  type SpaceSubtreeOption,
} from "./siteSources.ts";
import {
  HOME_ROUTE,
  MAX_NAVIGATION_DEPTH,
  STATE_LABELS,
  UNUSABLE_LABELS,
  subtreeScopes,
  conflictsByNode,
  convertToManual,
  countNodes,
  draftIssues,
  findNode,
  flattenNodes,
  indexResolved,
  insertNode,
  kindLabel,
  lostByNode,
  makeSubtree,
  makeGroup,
  makePage,
  moveNode,
  nextNavigationRoute,
  nodesEqual,
  paletteDocuments,
  removeNode,
  resolveSubtreeScopeLabel,
  slugify,
  treeDepth,
  updateNode,
  type ResolvedNavigationNode,
} from "./siteNavigation.ts";

function PublishBadge({
  publishable,
  fallback,
  reason,
}: {
  publishable: boolean;
  fallback: boolean;
  reason: string | null;
}) {
  if (publishable)
    return (
      <StatusBadge
        tone={fallback ? "warning" : "success"}
        title={fallback ? "通过显式回退语言解析" : "默认语言可直接发布"}
      >
        {fallback ? "回退可发布" : "可发布"}
      </StatusBadge>
    );
  return (
    <StatusBadge
      tone="neutral"
      title={
        reason
          ? (UNUSABLE_LABELS[reason as keyof typeof UNUSABLE_LABELS] ?? reason)
          : undefined
      }
    >
      {reason
        ? (UNUSABLE_LABELS[reason as keyof typeof UNUSABLE_LABELS] ?? reason)
        : "不可发布"}
    </StatusBadge>
  );
}

/** Draft navigation builder (P3-T003): manual nodes and dynamic subtree
 * references whose children are generated read-only. Saving only writes the
 * Site navigation draft; it never mutates Spaces or the current Publication. */
export function SiteNavigationTab({
  projectId,
  site,
}: {
  projectId: string;
  site: Tagged<Site>;
}) {
  const client: SiteService = useMemo(
    () => new HttpSiteService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [],
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [message, setMessage] = useState("");
  const [nodes, setNodes] = useState<SiteNavigationNode[]>([]);
  const [saved, setSaved] = useState<SiteNavigationNode[]>([]);
  const [etag, setEtag] = useState("");
  const [resolution, setResolution] = useState<SiteNavigationResolution | null>(
    null,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [availableOpen, setAvailableOpen] = useState(false);
  const availableTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [treeNodesBySpace, setTreeNodesBySpace] = useState<
    Record<string, SpaceSubtreeOption[]>
  >({});
  const [spaces, setSpaces] = useState<{ id: string; name: string }[]>([]);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const [tree, preview, spaceList] = await Promise.all([
        client.navigation(site.value.siteId),
        client.navigationResolution(site.value.siteId),
        client.spaces(projectId).catch(() => []),
      ]);
      const needed = new Set(
        preview.value.available.map((entry) => entry.spaceId),
      );
      const perSpace = await Promise.all(
        [...needed].map(
          async (id) =>
            [id, await client.spaceTree(id).catch(() => null)] as const,
        ),
      );
      if (n !== seq.current) return;
      setNodes(tree.value.nodes);
      setSaved(tree.value.nodes);
      setEtag(tree.etag);
      setResolution(preview.value);
      setSpaces(spaceList.map((s) => ({ id: s.spaceId, name: s.name })));
      setTreeNodesBySpace(
        Object.fromEntries(
          perSpace.map(([id, spaceTree]) => [
            id,
            spaceTree ? flattenSpaceTreeOptions(spaceTree.nodes) : [],
          ]),
        ),
      );
      setSelected(null);
    } catch (e) {
      if (n === seq.current)
        setError(e instanceof Error ? e : new Error("加载失败"));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [client, projectId, site.value.siteId]);
  useEffect(() => {
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);
  const resolved = useMemo(() => indexResolved(resolution), [resolution]);
  const conflicts = useMemo(() => conflictsByNode(resolution), [resolution]);
  const lost = useMemo(() => lostByNode(resolution), [resolution]);
  const palette = useMemo(() => paletteDocuments(resolution), [resolution]);
  const availableCount = useMemo(
    () =>
      resolution?.available.reduce(
        (sum, entry) => sum + entry.documents.length,
        0,
      ) ?? 0,
    [resolution],
  );
  const scopes = useMemo(
    () => subtreeScopes(resolution, treeNodesBySpace),
    [resolution, treeNodesBySpace],
  );
  const dirty = !nodesEqual(nodes, saved);
  const issues = useMemo(() => draftIssues(nodes), [nodes]);
  const conflict =
    (error as (Error & { status?: number }) | null)?.status === 412;
  const status = (error as (Error & { status?: number }) | null)?.status;
  const nextId = () =>
    `nav-${globalThis.crypto?.randomUUID?.().slice(0, 13) ?? Date.now().toString(36)}`;
  const addGroup = () => {
    const route = `/section-${countNodes(nodes) + 1}`;
    setNodes((list) =>
      insertNode(list, null, makeGroup(nextId(), "新分组", route, [])),
    );
  };
  const addPage = (documentId: string) => {
    const doc = palette.find((d) => d.documentId === documentId);
    if (!doc) return;
    setNodes((list) => {
      const nextIndex = countNodes(list) + 1;
      const segment = doc.slug ?? `${slugify(doc.label, "page")}-${nextIndex}`;
      const route = nextNavigationRoute(segment, list, resolved.values());
      return insertNode(
        list,
        null,
        makePage(nextId(), doc.label, route, documentId),
      );
    });
  };
  const addSubtree = (spaceId: string, rootNodeId: string) => {
    const scope = scopes.find(
      (s) => s.spaceId === spaceId && s.rootNodeId === rootNodeId,
    );
    if (!scope) return;
    setNodes((list) =>
      insertNode(
        list,
        null,
        makeSubtree(
          nextId(),
          scope.label,
          nextNavigationRoute(
            scope.slug ?? `subtree-${countNodes(list) + 1}`,
            list,
            resolved.values(),
          ),
          spaceId,
          rootNodeId,
        ),
      ),
    );
  };
  const convert = (nodeId: string) => {
    const node = findNode(nodes, nodeId);
    if (!node || node.kind !== "subtree") return;
    setNodes((list) =>
      updateNode(list, nodeId, (current) =>
        convertToManual(current, resolved.get(nodeId), nextId),
      ),
    );
  };
  const toggle = (nodeId: string) =>
    setCollapsed((set) => {
      const next = new Set(set);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  const save = () =>
    (async () => {
      setBusy(true);
      setError(null);
      setMessage("");
      try {
        const result = await client.replaceNavigation(
          site.value.siteId,
          nodes,
          etag,
        );
        const preview = await client.navigationResolution(site.value.siteId);
        setEtag(result.etag);
        setNodes(result.value.nodes);
        setSaved(result.value.nodes);
        setResolution(preview.value);
        setMessage("导航已保存到站点草稿；当前发布版本保持不变。");
      } catch (e) {
        setError(e instanceof Error ? e : new Error("保存失败"));
      } finally {
        setBusy(false);
      }
    })();
  if (loading)
    return (
      <AsyncState
        state="loading"
        variant="compact"
        loadingLabel="正在加载站点导航…"
      />
    );
  if (status === 403)
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={viewErrorFrom(error ?? new Error("无权"))}
        title="无权查看站点导航"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  if (!resolution)
    return (
      <AsyncState
        state="error"
        variant="compact"
        error={viewErrorFrom(error ?? new Error("加载失败"))}
        title="无法加载站点导航"
        primaryAction={{ label: "重试加载", onClick: () => void load() }}
      />
    );
  const authoredParents = new Set(
    flattenNodes(nodes)
      .filter(
        ({ node }) =>
          node.kind !== "subtree" && (node.children?.length ?? 0) > 0,
      )
      .map(({ node }) => node.nodeId),
  );
  const flat = flattenNodes(
    collapsed.size === 0 ? nodes : pruneCollapsed(nodes, collapsed),
  );
  const selectedNode = selected ? findNode(nodes, selected) : null;
  const selectedResolved = selected ? resolved.get(selected) : undefined;
  const generatedChildSelected =
    selectedNode === null && selected ? (resolved.get(selected) ?? null) : null;

  const renderResolvedChildren = (
    items: ResolvedNavigationNode[],
    level: number,
  ): React.ReactNode =>
    items.map((child) => (
      <li
        key={child.nodeId}
        role="treeitem"
        aria-level={level}
        aria-selected={selected === child.nodeId}
      >
        <div
          className={`flex flex-wrap items-center gap-2 rounded-lg px-2 py-1 ${
            selected === child.nodeId ? "bg-accent" : ""
          }`}
          style={{ paddingLeft: `${(level - 1) * 18 + 8}px` }}
        >
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="flex-1 justify-start px-0 text-left text-muted-foreground"
            onClick={() => setSelected(child.nodeId)}
            aria-current={selected === child.nodeId ? "true" : undefined}
          >
            <ConsoleIcon
              name={child.documentId ? "description" : "folder"}
              size={13}
            />
            {child.label}
            <code className="ml-2 text-xs text-muted-foreground">
              {child.route}
            </code>
          </Button>
          <StatusBadge tone="neutral">只读生成</StatusBadge>
          <PublishBadge
            publishable={child.publishable}
            fallback={child.fallback}
            reason={child.unusableReason ?? null}
          />
        </div>
        {child.children && child.children.length > 0 && (
          <ul role="group">
            {renderResolvedChildren(child.children, level + 1)}
          </ul>
        )}
      </li>
    ));
  return (
    <div className="space-y-5">
      {message && (
        <div
          role="status"
          className="rounded-xl border border-success-border bg-success-surface px-4 py-2.5 text-[13px] text-success-surface-foreground"
        >
          {message}
        </div>
      )}
      {error && !conflict && (
        <div
          role="alert"
          className="rounded-xl border border-destructive-border bg-destructive-surface px-4 py-2.5 text-[13px] text-destructive-surface-foreground"
        >
          {status === 409
            ? "项目或站点已归档，导航草稿已冻结；读取仍可用。"
            : status === 422
              ? "导航未保存：节点结构、路由或引用范围未通过服务器校验。"
              : (error as Error).message}
        </div>
      )}
      {conflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-warning-border bg-warning-surface px-4 py-2.5 text-[13px] text-warning-surface-foreground"
        >
          <span className="min-w-0 flex-1">
            服务器上的导航草稿已变化，本地输入已保留。请先重新加载核对，再保存。
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void load()}
          >
            重新加载
          </Button>
        </div>
      )}
      <Section
        title={
          <>
            站点导航
            <span className="ml-3 text-xs font-normal text-muted-foreground">
              {countNodes(nodes)} 个节点 · 深度 {treeDepth(nodes)}/
              {MAX_NAVIGATION_DEPTH}
              {dirty ? " · 有未发布更改" : ""}
            </span>
          </>
        }
        description="导航属于站点草稿：只影响读者访问路径的规划，不修改知识空间树或文档本身，保存不改变当前发布版本。子树引用的子节点在解析时只读生成，如需自定义请先转换为手动导航。"
        actions={
          <>
            <Button
              ref={availableTriggerRef}
              type="button"
              variant="outline"
              size="sm"
              data-testid="site-nav-available-btn"
              aria-haspopup="dialog"
              aria-expanded={availableOpen}
              onClick={() => setAvailableOpen(true)}
            >
              <ConsoleIcon name="description" size={14} />
              <span>可用内容 ({availableCount})</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={addGroup}
            >
              ＋ 添加分组
            </Button>
            <div className="w-52">
              <SelectControl
                aria-label="选择要链接的文档"
                placeholder="＋ 文档链接 选择文档…"
                size="sm"
                disabled={busy || palette.length === 0}
                value=""
                onChange={(val) => {
                  if (val) addPage(val);
                }}
                options={palette.map((d) => ({
                  value: d.documentId,
                  label: `${d.label}${
                    d.fallback
                      ? "（回退）"
                      : d.publishable
                        ? ""
                        : "（不可发布）"
                  }`,
                }))}
              />
            </div>
            <div className="w-52">
              <SelectControl
                aria-label="选择要引用的目录子树"
                placeholder="＋ 子树引用 选择子树…"
                size="sm"
                disabled={busy || scopes.length === 0}
                value=""
                onChange={(val) => {
                  const sep = val.indexOf(":");
                  if (sep > 0) {
                    addSubtree(val.slice(0, sep), val.slice(sep + 1));
                  }
                }}
                options={scopes.map((s) => ({
                  value: `${s.spaceId}:${s.rootNodeId}`,
                  label: s.optionLabel,
                }))}
              />
            </div>
            <Button
              type="button"
              size="sm"
              disabled={busy || (!dirty && etag !== "") || issues.length > 0}
              onClick={() => void save()}
            >
              保存导航草稿
            </Button>
          </>
        }
      >
        {issues.length > 0 && (
          <ul
            role="alert"
            className="mb-4 list-disc rounded-xl border border-warning-border bg-warning-surface p-3 pl-6 text-xs text-warning-surface-foreground"
          >
            {issues.map((issue, i) => {
              const issueOwner = issue.nodeId
                ? findNode(nodes, issue.nodeId)?.label || "导航节点"
                : "";
              return (
                <li key={i}>
                  {issueOwner ? `${issueOwner}：` : ""}
                  {issue.message}
                </li>
              );
            })}
            <li className="list-none">修复以上问题后才能保存。</li>
          </ul>
        )}
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_288px]">
          <div
            data-testid="site-nav-tree-pane"
            className="min-w-0 rounded-xl border border-border bg-surface p-2"
          >
            <ul role="tree" aria-label="站点导航树">
              <li role="treeitem" aria-level={1} aria-selected={false}>
                <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
                  <ConsoleIcon name="home" size={14} className="shrink-0" />
                  <span className="font-medium text-foreground">首页</span>
                  <code className="text-xs text-muted-foreground">
                    {HOME_ROUTE}
                  </code>
                  <StatusBadge tone="neutral">
                    生成页面 · 站点主页面 · 只读
                  </StatusBadge>
                </div>
              </li>
              {flat.length === 0 && (
                <li
                  role="treeitem"
                  aria-level={1}
                  aria-selected={false}
                  className="px-3 py-6 text-center text-sm text-muted-foreground"
                >
                  导航为空。从可用内容添加文档链接或子树引用开始。
                </li>
              )}
              {flat.map(({ node, depth }) => {
                const r = resolved.get(node.nodeId);
                const nodeConflicts = conflicts.get(node.nodeId);
                const nodeLost = lost.get(node.nodeId);
                const isDynamic = node.kind === "subtree";
                const children = r?.children ?? [];
                const hasAuthoredChildren = authoredParents.has(node.nodeId);
                return (
                  <li
                    key={node.nodeId}
                    role="treeitem"
                    aria-level={depth}
                    aria-selected={selected === node.nodeId}
                    aria-expanded={
                      isDynamic || hasAuthoredChildren
                        ? !collapsed.has(node.nodeId)
                        : undefined
                    }
                  >
                    <div
                      className={`group flex flex-wrap items-center gap-2 rounded-lg px-2 py-1.5 ${
                        selected === node.nodeId
                          ? "bg-accent"
                          : "hover:bg-muted"
                      }`}
                      style={{ paddingLeft: `${(depth - 1) * 18 + 8}px` }}
                    >
                      {hasAuthoredChildren && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="text-muted-foreground"
                          aria-label={
                            collapsed.has(node.nodeId) ? "展开" : "折叠"
                          }
                          aria-expanded={!collapsed.has(node.nodeId)}
                          onClick={() => toggle(node.nodeId)}
                        >
                          {collapsed.has(node.nodeId) ? "▸" : "▾"}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="flex-1 justify-start px-0 text-left"
                        onClick={() => setSelected(node.nodeId)}
                        aria-current={
                          selected === node.nodeId ? "true" : undefined
                        }
                      >
                        <span className="font-medium text-foreground">
                          {node.label}
                        </span>
                        <code className="ml-2 text-xs text-muted-foreground">
                          {node.route}
                        </code>
                      </Button>
                      {isDynamic && (
                        <StatusBadge tone="accent">
                          按子树动态解析 {r?.generatedCount ?? 0} 篇 · 可发布{" "}
                          {r?.publishableCount ?? 0}
                        </StatusBadge>
                      )}
                      {isDynamic && nodeLost && (
                        <StatusBadge tone="danger">
                          {STATE_LABELS[r?.state ?? "ok"]}
                        </StatusBadge>
                      )}
                      {nodeConflicts && (
                        <StatusBadge tone="warning">路由冲突</StatusBadge>
                      )}
                      {node.kind === "page" && r && (
                        <PublishBadge
                          publishable={r.publishable}
                          fallback={r.fallback}
                          reason={r.unusableReason ?? null}
                        />
                      )}
                      <span className="flex gap-1">
                        {[
                          ["↑", "上移", "up"],
                          ["↓", "下移", "down"],
                          ["←", "升级", "outdent"],
                          ["→", "降级", "indent"],
                        ].map(([glyph, action, direction]) => (
                          <Button
                            key={action}
                            type="button"
                            variant="outline"
                            size="icon-xs"
                            aria-label={`${action} ${node.label}`}
                            disabled={busy}
                            onClick={() =>
                              setNodes((l) =>
                                moveNode(
                                  l,
                                  node.nodeId,
                                  direction as
                                    "up" | "down" | "outdent" | "indent",
                                ),
                              )
                            }
                          >
                            {glyph}
                          </Button>
                        ))}
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-xs"
                          aria-label={`删除 ${node.label}`}
                          title="删除"
                          disabled={busy}
                          onClick={() => {
                            setNodes((l) => removeNode(l, node.nodeId));
                            if (selected === node.nodeId) setSelected(null);
                          }}
                        >
                          <ConsoleIcon name="delete" size={13} />
                        </Button>
                      </span>
                    </div>
                    {isDynamic && !collapsed.has(node.nodeId) && (
                      <ul role="group">
                        {renderResolvedChildren(children, depth + 1)}
                        {(nodeLost || r?.state !== "ok") &&
                          children.length === 0 && (
                            <li
                              className="px-2 py-1 text-xs text-destructive"
                              style={{ paddingLeft: `${depth * 18 + 26}px` }}
                            >
                              {nodeLost
                                ? `来源丢失：${STATE_LABELS[r?.state ?? "ok"]}`
                                : ""}
                            </li>
                          )}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
          <aside className="rounded-xl border border-border bg-surface p-3 text-sm">
            <h3 className="text-xs font-semibold text-muted-foreground">
              节点属性
            </h3>
            {!selected && (
              <p className="mt-2 text-xs text-muted-foreground">
                在导航树中选择一个节点查看与编辑配置。
              </p>
            )}
            {generatedChildSelected &&
              (() => {
                const linkedGeneratedDoc = generatedChildSelected.documentId
                  ? palette.find(
                      (p) => p.documentId === generatedChildSelected.documentId,
                    )
                  : undefined;
                return (
                  <div className="mt-2 space-y-3 text-xs text-secondary-foreground">
                    <p className="rounded-lg border border-warning-border bg-warning-surface p-2 text-warning-surface-foreground">
                      当前节点由子树引用动态生成，不可直接修改标题、路由或排序；如需自定义，请转换上级子树引用为手动导航。
                    </p>
                    <dl className="space-y-1.5">
                      <div>
                        <dt className="text-[11px] text-muted-foreground">
                          标题
                        </dt>
                        <dd className="font-medium text-foreground">
                          {generatedChildSelected.label}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-muted-foreground">
                          路由
                        </dt>
                        <dd className="break-all font-mono text-foreground">
                          {generatedChildSelected.route}
                        </dd>
                      </div>
                      {generatedChildSelected.documentId ? (
                        <div>
                          <dt className="text-[11px] text-muted-foreground">
                            链接文档
                          </dt>
                          <dd className="break-words text-foreground">
                            {linkedGeneratedDoc?.label ||
                              generatedChildSelected.label}
                          </dd>
                        </div>
                      ) : null}
                    </dl>
                    <PublishBadge
                      publishable={generatedChildSelected.publishable}
                      fallback={generatedChildSelected.fallback}
                      reason={generatedChildSelected.unusableReason ?? null}
                    />
                    <details className="pt-1 text-[11px] text-muted-foreground">
                      <summary className="cursor-pointer font-medium">
                        技术信息
                      </summary>
                      <div className="mt-2 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>节点</span>
                          <CopyableId
                            value={generatedChildSelected.nodeId}
                            label="节点 ID"
                            truncate={{ head: 8, tail: 4 }}
                          />
                        </div>
                        {generatedChildSelected.documentId ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>文档</span>
                            <CopyableId
                              value={generatedChildSelected.documentId}
                              label="文档 ID"
                              truncate={{ head: 8, tail: 4 }}
                            />
                          </div>
                        ) : null}
                      </div>
                    </details>
                  </div>
                );
              })()}
            {selectedNode && (
              <div className="mt-2 space-y-3">
                <p className="text-xs font-medium text-muted-foreground">
                  {kindLabel(selectedNode.kind)}
                </p>
                {selectedNode.kind === "subtree" ? (
                  <>
                    <p className="rounded-lg border border-warning-border bg-warning-surface p-2 text-xs text-warning-surface-foreground">
                      当前节点由子树引用动态生成，不可在此直接修改标题、路由或子节点；转换为手动导航后即可自定义。
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => convert(selectedNode.nodeId)}
                    >
                      转换为手动导航
                    </Button>
                    {lost.get(selectedNode.nodeId) && (
                      <p className="rounded-lg border border-destructive-border bg-destructive-surface p-2 text-xs text-destructive-surface-foreground">
                        来源丢失：
                        {STATE_LABELS[selectedResolved?.state ?? "ok"]}
                      </p>
                    )}
                  </>
                ) : (
                  <fieldset disabled={busy} className="space-y-3">
                    <div className="space-y-1">
                      <label
                        className="block text-xs text-secondary-foreground"
                        htmlFor="navigation-node-label"
                      >
                        导航显示标题
                      </label>
                      <Input
                        id="navigation-node-label"
                        size="sm"
                        value={selectedNode.label}
                        maxLength={200}
                        onChange={(e) =>
                          setNodes((l) =>
                            updateNode(l, selectedNode.nodeId, (n) => ({
                              ...n,
                              label: e.target.value,
                            })),
                          )
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        className="block text-xs text-secondary-foreground"
                        htmlFor="navigation-node-route"
                      >
                        访问路径（Route / Slug）
                      </label>
                      <Input
                        id="navigation-node-route"
                        size="sm"
                        value={selectedNode.route}
                        onChange={(e) =>
                          setNodes((l) =>
                            updateNode(l, selectedNode.nodeId, (n) => ({
                              ...n,
                              route: e.target.value,
                            })),
                          )
                        }
                      />
                    </div>
                  </fieldset>
                )}
                {selectedNode.kind === "page" &&
                  (() => {
                    const linkedDoc = palette.find(
                      (p) => p.documentId === selectedNode.documentId,
                    );
                    return (
                      <div className="space-y-2.5 rounded-xl border border-border bg-muted/40 p-2.5 text-xs text-secondary-foreground">
                        <div>
                          <span className="mb-0.5 block text-[11px] text-muted-foreground">
                            链接文档
                          </span>
                          <div className="break-words font-semibold text-foreground">
                            {linkedDoc?.label ||
                              selectedNode.label ||
                              "未命名文档"}
                          </div>
                        </div>
                        {selectedResolved && (
                          <div>
                            <span className="mb-1 block text-[11px] text-muted-foreground">
                              发布状态解析
                            </span>
                            <PublishBadge
                              publishable={selectedResolved.publishable}
                              fallback={selectedResolved.fallback}
                              reason={selectedResolved.unusableReason ?? null}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })()}
                {selectedNode.kind === "subtree" &&
                  (() => {
                    const scopeLabel = resolveSubtreeScopeLabel(
                      selectedNode.spaceId,
                      selectedNode.rootNodeId,
                      resolution,
                      treeNodesBySpace,
                      spaces,
                    );
                    return (
                      <div className="space-y-1.5 rounded-xl border border-border bg-muted/40 p-2.5 text-xs text-secondary-foreground">
                        <div>
                          <span className="mb-0.5 block text-[11px] text-muted-foreground">
                            引用范围
                          </span>
                          <div className="break-words font-semibold text-foreground">
                            {scopeLabel ?? "未解析子树来源"}
                          </div>
                        </div>
                        {resolved.get(selectedNode.nodeId) && (
                          <p className="text-[11px] text-muted-foreground">
                            生成{" "}
                            {resolved.get(selectedNode.nodeId)?.generatedCount}{" "}
                            篇 · 可发布{" "}
                            {
                              resolved.get(selectedNode.nodeId)
                                ?.publishableCount
                            }{" "}
                            篇
                          </p>
                        )}
                      </div>
                    );
                  })()}
                {selected && conflicts.get(selected) && (
                  <p className="rounded-lg border border-warning-border bg-warning-surface p-2 text-xs text-warning-surface-foreground">
                    路由冲突：{conflicts.get(selected)?.join("、")}
                  </p>
                )}
                <details className="pt-1 text-[11px] text-muted-foreground">
                  <summary className="cursor-pointer font-medium">
                    技术信息
                  </summary>
                  <div className="mt-2 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>节点</span>
                      <CopyableId
                        value={selectedNode.nodeId}
                        label="节点 ID"
                        truncate={{ head: 8, tail: 4 }}
                      />
                    </div>
                    {selectedNode.documentId ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>文档</span>
                        <CopyableId
                          value={selectedNode.documentId}
                          label="文档 ID"
                          truncate={{ head: 8, tail: 4 }}
                        />
                      </div>
                    ) : null}
                    {selectedNode.spaceId ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>空间</span>
                        <CopyableId
                          value={selectedNode.spaceId}
                          label="空间 ID"
                          truncate={{ head: 8, tail: 4 }}
                        />
                      </div>
                    ) : null}
                    {selectedNode.rootNodeId ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>根节点</span>
                        <CopyableId
                          value={selectedNode.rootNodeId}
                          label="子树根节点 ID"
                          truncate={{ head: 8, tail: 4 }}
                        />
                      </div>
                    ) : null}
                  </div>
                </details>
              </div>
            )}
          </aside>
        </div>
      </Section>

      <Sheet open={availableOpen} onOpenChange={setAvailableOpen}>
        <SheetContent
          side="right"
          aria-label="可用内容列表"
          className="flex w-80 max-w-full flex-col gap-0 p-0 sm:max-w-sm"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            availableTriggerRef.current?.focus({ preventScroll: true });
          }}
        >
          <OverlayFocusRestorer />
          <SheetHeader className="border-b border-border px-4 py-3 text-left">
            <SheetTitle className="text-sm font-semibold">
              可用内容 ({availableCount})
            </SheetTitle>
            <SheetDescription className="text-xs text-muted-foreground">
              来自当前站点已配置的内容来源；同一文档可在多处引用，不产生重复副本。
            </SheetDescription>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto p-4 text-sm">
            <ul className="space-y-3">
              {resolution.available.length === 0 && (
                <li className="text-xs text-muted-foreground">
                  尚未配置内容来源，请先在「内容来源」页添加。
                </li>
              )}
              {resolution.available.map((entry) => (
                <li
                  key={`${entry.kind}:${entry.spaceId}:${entry.rootNodeId ?? "root"}`}
                >
                  <span className="text-xs font-medium text-secondary-foreground">
                    {entry.label}
                    {entry.archivedSpace ? "（已归档 · 排除）" : ""}
                  </span>
                  <ul className="mt-1.5 ml-2 space-y-1">
                    {entry.documents.map((d) => (
                      <li
                        key={d.documentId}
                        className="flex items-center justify-between gap-2 text-xs text-secondary-foreground"
                      >
                        <span className="truncate">{d.label}</span>
                        <PublishBadge
                          publishable={d.publishable}
                          fallback={d.fallback}
                          reason={d.unusableReason ?? null}
                        />
                      </li>
                    ))}
                    {entry.documents.length === 0 && (
                      <li className="text-[11px] text-muted-foreground">
                        无候选文档
                      </li>
                    )}
                  </ul>
                </li>
              ))}
            </ul>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function pruneCollapsed(
  nodes: SiteNavigationNode[],
  collapsed: Set<string>,
): SiteNavigationNode[] {
  return nodes.map((node) =>
    node.kind !== "subtree" && node.children
      ? collapsed.has(node.nodeId)
        ? { ...node, children: [] }
        : { ...node, children: pruneCollapsed(node.children, collapsed) }
      : node,
  );
}
