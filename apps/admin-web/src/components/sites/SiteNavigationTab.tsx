import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  HttpSiteService,
  type Site,
  type SiteService,
  type SiteNavigationNode,
  type SiteNavigationResolution,
} from "../../services/siteService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { ViewErrorState, ViewSkeleton } from "../common/ListStates.tsx";
import { viewErrorFrom } from "../common/listStates.ts";
import { UiSelect } from "../common/Select.tsx";
import {
  HOME_ROUTE,
  MAX_NAVIGATION_DEPTH,
  STATE_LABELS,
  UNUSABLE_LABELS,
  collectionScopes,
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
  makeCollection,
  makeGroup,
  makePage,
  moveNode,
  nodesEqual,
  paletteDocuments,
  removeNode,
  slugify,
  treeDepth,
  updateNode,
} from "./siteNavigation.ts";

const buttonClass =
  "rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap";
const primaryClass =
  "rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap";
const fieldClass =
  "mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm";

const badge =
  "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] leading-4 border whitespace-nowrap";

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
      <span
        className={`${badge} border-emerald-200 bg-emerald-50 text-emerald-700`}
        title={fallback ? "通过显式回退语言解析" : "默认语言可直接发布"}
      >
        {fallback ? "回退可发布" : "可发布"}
      </span>
    );
  return (
    <span className={`${badge} border-slate-200 bg-slate-50 text-slate-500`}>
      {reason
        ? (UNUSABLE_LABELS[reason as keyof typeof UNUSABLE_LABELS] ?? reason)
        : "不可发布"}
    </span>
  );
}

/** Draft navigation builder (P3-T003): manual nodes and dynamic Collection
 * references whose children are generated read-only. Saving only writes the
 * Site navigation draft; it never mutates Spaces, Collections or the current
 * Publication. */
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
  const [collections, setCollections] = useState<
    Record<string, { id: string; name: string }[]>
  >({});
  const seq = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const [tree, preview] = await Promise.all([
        client.navigation(site.value.siteId),
        client.navigationResolution(site.value.siteId),
      ]);
      const needed = new Set(
        preview.value.available.map((entry) => entry.spaceId),
      );
      const perSpace = await Promise.all(
        [...needed].map(
          async (id) => [id, await client.collections(id)] as const,
        ),
      );
      if (n !== seq.current) return;
      setNodes(tree.value.nodes);
      setSaved(tree.value.nodes);
      setEtag(tree.etag);
      setResolution(preview.value);
      setCollections(
        Object.fromEntries(
          perSpace.map(([id, list]) => [
            id,
            list.map((c) => ({ id: c.collectionId, name: c.name })),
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
    heading.current?.focus();
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);
  const resolved = useMemo(() => indexResolved(resolution), [resolution]);
  const conflicts = useMemo(() => conflictsByNode(resolution), [resolution]);
  const lost = useMemo(() => lostByNode(resolution), [resolution]);
  const palette = useMemo(() => paletteDocuments(resolution), [resolution]);
  const scopes = useMemo(
    () => collectionScopes(resolution, collections),
    [resolution, collections],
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
    setNodes((list) =>
      insertNode(
        list,
        null,
        makePage(
          nextId(),
          doc.label,
          `/${slugify(doc.label, doc.documentId)}-${countNodes(list) + 1}`,
          documentId,
        ),
      ),
    );
  };
  const addCollection = (spaceId: string, collectionId: string) => {
    const scope = scopes.find(
      (s) => s.spaceId === spaceId && s.collectionId === collectionId,
    );
    if (!scope) return;
    setNodes((list) =>
      insertNode(
        list,
        null,
        makeCollection(
          nextId(),
          scope.label,
          `/collection-${countNodes(list) + 1}`,
          spaceId,
          collectionId,
        ),
      ),
    );
  };
  const convert = (nodeId: string) => {
    const node = findNode(nodes, nodeId);
    if (!node || node.kind !== "collection") return;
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
        setMessage("导航已保存到站点草稿；当前 Publication 保持不变。");
      } catch (e) {
        setError(e instanceof Error ? e : new Error("保存失败"));
      } finally {
        setBusy(false);
      }
    })();
  if (loading) return <ViewSkeleton label="正在加载站点导航…" />;
  if (status === 403)
    return (
      <ViewErrorState
        title="无权查看站点导航"
        error={viewErrorFrom(error ?? new Error("无权"))}
        onRetry={() => void load()}
      />
    );
  if (!resolution)
    return (
      <ViewErrorState
        title="无法加载站点导航"
        error={viewErrorFrom(error ?? new Error("加载失败"))}
        onRetry={() => void load()}
      />
    );
  const flat = flattenNodes(
    collapsed.size === 0 ? nodes : pruneCollapsed(nodes, collapsed),
  );
  const selectedNode = selected ? findNode(nodes, selected) : null;
  const selectedResolved = selected ? resolved.get(selected) : undefined;
  const generatedChildSelected =
    selectedNode === null && selected ? (resolved.get(selected) ?? null) : null;
  return (
    <div className="space-y-5">
      <div className="rounded-lg bg-brand-50 p-3 text-xs leading-relaxed text-brand-800">
        导航属于站点草稿：只影响读者访问路径的规划，不修改知识空间、集合或文档，
        保存不改变当前
        Publication。集合引用的子节点在解析时只读生成，如需自定义请先转换为手动导航。
      </div>
      {message && (
        <p
          role="status"
          className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"
        >
          {message}
        </p>
      )}
      {error && !conflict && (
        <p
          role="alert"
          className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700"
        >
          {status === 409
            ? "项目或站点已归档，导航草稿已冻结；读取仍可用。"
            : status === 422
              ? "导航未保存：节点结构、路由或引用范围未通过服务器校验。"
              : (error as Error).message}
        </p>
      )}
      {conflict && (
        <div
          role="alert"
          className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800"
        >
          服务器上的导航草稿已变化，本地输入已保留。请先重新加载核对，再保存。
          <button
            className={`${buttonClass} ml-3`}
            disabled={busy}
            onClick={() => void load()}
          >
            重新加载
          </button>
        </div>
      )}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold text-slate-800 outline-none"
          >
            站点导航
            <span className="ml-3 text-xs font-normal text-slate-400">
              {countNodes(nodes)} 个节点 · 深度 {treeDepth(nodes)}/
              {MAX_NAVIGATION_DEPTH}
              {dirty ? " · 有未发布更改" : ""}
            </span>
          </h2>
          <div className="flex flex-wrap gap-2">
            <button className={buttonClass} disabled={busy} onClick={addGroup}>
              ＋ 添加分组
            </button>
            <div className="w-48">
              <UiSelect
                aria-label="选择要链接的文档"
                placeholder="＋ 文档链接 选择文档…"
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
            <div className="w-48">
              <UiSelect
                aria-label="选择要引用的集合"
                placeholder="＋ 集合引用 选择集合…"
                disabled={busy || scopes.length === 0}
                value=""
                onChange={(val) => {
                  const [spaceId, collectionId] = val.split(":");
                  if (spaceId && collectionId)
                    addCollection(spaceId, collectionId);
                }}
                options={scopes.map((s) => ({
                  value: `${s.spaceId}:${s.collectionId}`,
                  label: s.label,
                }))}
              />
            </div>
            <button
              className={primaryClass}
              disabled={busy || (!dirty && etag !== "") || issues.length > 0}
              onClick={() => void save()}
            >
              保存导航草稿
            </button>
          </div>
        </div>
        {issues.length > 0 && (
          <ul
            role="alert"
            className="mt-3 list-disc rounded-lg bg-amber-50 p-3 pl-6 text-xs text-amber-800"
          >
            {issues.map((issue, i) => (
              <li key={i}>
                {issue.nodeId ? `${issue.nodeId}：` : ""}
                {issue.message}
              </li>
            ))}
            <li className="list-none">修复以上问题后才能保存。</li>
          </ul>
        )}
        <div className="mt-4 grid gap-4 xl:grid-cols-[220px_minmax(0,1fr)_270px]">
          <aside className="rounded-lg border border-slate-200 p-3 text-sm">
            <h3 className="text-xs font-semibold text-slate-500">可用内容</h3>
            <p className="mt-1 text-[11px] leading-4 text-slate-400">
              来自当前站点已配置的内容来源；同一文档可在多处引用，不产生重复副本。
            </p>
            <ul className="mt-2 space-y-1">
              {resolution.available.length === 0 && (
                <li className="text-xs text-slate-400">
                  尚未配置内容来源，请先在「内容来源」页添加。
                </li>
              )}
              {resolution.available.map((entry) => (
                <li
                  key={`${entry.kind}:${entry.spaceId}:${entry.collectionId}`}
                >
                  <span className="text-xs font-medium text-slate-600">
                    {entry.label}
                    {entry.archivedSpace ? "（已归档 · 排除）" : ""}
                  </span>
                  <ul className="ml-2 mt-1 space-y-0.5">
                    {entry.documents.map((d) => (
                      <li
                        key={d.documentId}
                        className="flex items-center justify-between gap-1 text-xs text-slate-600"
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
                      <li className="text-[11px] text-slate-400">无候选文档</li>
                    )}
                  </ul>
                </li>
              ))}
            </ul>
          </aside>
          <div
            className="rounded-lg border border-slate-200 p-2"
            role="tree"
            aria-label="站点导航树"
          >
            <div className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-500">
              <span aria-hidden>🏠</span>
              <span className="font-medium text-slate-700">首页</span>
              <code className="text-xs text-slate-400">{HOME_ROUTE}</code>
              <span
                className={`${badge} border-slate-200 bg-white text-slate-400`}
              >
                生成页面 · 站点主页面 · 只读
              </span>
            </div>
            <ul className="mt-1">
              {flat.length === 0 && (
                <li className="px-3 py-6 text-center text-sm text-slate-400">
                  导航为空。从可用内容添加文档链接或集合引用开始。
                </li>
              )}
              {flat.map(({ node, depth }) => {
                const r = resolved.get(node.nodeId);
                const nodeConflicts = conflicts.get(node.nodeId);
                const nodeLost = lost.get(node.nodeId);
                const isDynamic = node.kind === "collection";
                const children = r?.children ?? [];
                return (
                  <li key={node.nodeId}>
                    <div
                      className={`group flex flex-wrap items-center gap-2 rounded-lg px-2 py-1.5 ${
                        selected === node.nodeId
                          ? "bg-brand-50"
                          : "hover:bg-slate-50"
                      }`}
                      style={{ paddingLeft: `${(depth - 1) * 18 + 8}px` }}
                    >
                      {node.kind === "group" && (
                        <button
                          className="text-xs text-slate-400"
                          aria-label={
                            collapsed.has(node.nodeId) ? "展开" : "折叠"
                          }
                          aria-expanded={!collapsed.has(node.nodeId)}
                          onClick={() => toggle(node.nodeId)}
                        >
                          {collapsed.has(node.nodeId) ? "▸" : "▾"}
                        </button>
                      )}
                      <button
                        className="flex-1 truncate text-left text-sm"
                        onClick={() => setSelected(node.nodeId)}
                        aria-current={
                          selected === node.nodeId ? "true" : undefined
                        }
                      >
                        <span className="font-medium text-slate-700">
                          {node.label}
                        </span>
                        <code className="ml-2 text-xs text-slate-400">
                          {node.route}
                        </code>
                      </button>
                      {isDynamic && (
                        <span
                          className={`${badge} border-brand-200 bg-brand-50 text-brand-700`}
                        >
                          按集合动态解析 {r?.generatedCount ?? 0} 篇 · 可发布{" "}
                          {r?.publishableCount ?? 0}
                        </span>
                      )}
                      {isDynamic && nodeLost && (
                        <span
                          className={`${badge} border-rose-200 bg-rose-50 text-rose-700`}
                        >
                          {STATE_LABELS[r?.state ?? "ok"]}
                        </span>
                      )}
                      {nodeConflicts && (
                        <span
                          className={`${badge} border-amber-300 bg-amber-50 text-amber-700`}
                        >
                          路由冲突
                        </span>
                      )}
                      {node.kind === "page" && r && (
                        <PublishBadge
                          publishable={r.publishable}
                          fallback={r.fallback}
                          reason={r.unusableReason ?? null}
                        />
                      )}
                      <span className="flex gap-1 opacity-60 group-hover:opacity-100">
                        <button
                          className={buttonClass}
                          aria-label={`上移 ${node.label}`}
                          disabled={busy}
                          onClick={() =>
                            setNodes((l) => moveNode(l, node.nodeId, "up"))
                          }
                        >
                          ↑
                        </button>
                        <button
                          className={buttonClass}
                          aria-label={`下移 ${node.label}`}
                          disabled={busy}
                          onClick={() =>
                            setNodes((l) => moveNode(l, node.nodeId, "down"))
                          }
                        >
                          ↓
                        </button>
                        <button
                          className={buttonClass}
                          aria-label={`升级 ${node.label}`}
                          disabled={busy}
                          onClick={() =>
                            setNodes((l) => moveNode(l, node.nodeId, "outdent"))
                          }
                        >
                          ←
                        </button>
                        <button
                          className={buttonClass}
                          aria-label={`降级 ${node.label}`}
                          disabled={busy}
                          onClick={() =>
                            setNodes((l) => moveNode(l, node.nodeId, "indent"))
                          }
                        >
                          →
                        </button>
                        <button
                          className={buttonClass}
                          aria-label={`删除 ${node.label}`}
                          disabled={busy}
                          onClick={() => {
                            setNodes((l) => removeNode(l, node.nodeId));
                            if (selected === node.nodeId) setSelected(null);
                          }}
                        >
                          删除
                        </button>
                      </span>
                    </div>
                    {isDynamic && !collapsed.has(node.nodeId) && (
                      <ul>
                        {children.map((child) => (
                          <li key={child.nodeId}>
                            <div
                              className={`flex flex-wrap items-center gap-2 rounded-lg px-2 py-1 ${
                                selected === child.nodeId ? "bg-brand-50" : ""
                              }`}
                              style={{ paddingLeft: `${depth * 18 + 26}px` }}
                            >
                              <button
                                className="flex-1 truncate text-left text-sm text-slate-500"
                                onClick={() => setSelected(child.nodeId)}
                                aria-current={
                                  selected === child.nodeId ? "true" : undefined
                                }
                              >
                                <span aria-hidden>📄</span> {child.label}
                                <code className="ml-2 text-xs text-slate-400">
                                  {child.route}
                                </code>
                              </button>
                              <span
                                className={`${badge} border-slate-200 bg-slate-50 text-slate-400`}
                              >
                                只读生成
                              </span>
                              <PublishBadge
                                publishable={child.publishable}
                                fallback={child.fallback}
                                reason={child.unusableReason ?? null}
                              />
                            </div>
                          </li>
                        ))}
                        {(nodeLost || r?.state !== "ok") &&
                          children.length === 0 && (
                            <li
                              className="px-2 py-1 text-xs text-rose-600"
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
          <aside className="rounded-lg border border-slate-200 p-3 text-sm">
            <h3 className="text-xs font-semibold text-slate-500">节点属性</h3>
            {!selected && (
              <p className="mt-2 text-xs text-slate-400">
                在导航树中选择一个节点查看与编辑配置。
              </p>
            )}
            {generatedChildSelected && (
              <div className="mt-2 space-y-3 text-xs text-slate-600">
                <p className="rounded-lg bg-amber-50 p-2 text-amber-800">
                  当前节点由集合引用动态生成，不可直接修改标题、路由或排序；如需自定义，请转换上级集合引用为手动导航。
                </p>
                <p>
                  标题：{generatedChildSelected.label}
                  <br />
                  路由：{generatedChildSelected.route}
                  <br />
                  文档：{generatedChildSelected.documentId}
                </p>
                <PublishBadge
                  publishable={generatedChildSelected.publishable}
                  fallback={generatedChildSelected.fallback}
                  reason={generatedChildSelected.unusableReason ?? null}
                />
              </div>
            )}
            {selectedNode && (
              <div className="mt-2 space-y-3">
                <p className="text-xs text-slate-500">
                  {kindLabel(selectedNode.kind)} · {selectedNode.nodeId}
                </p>
                {selectedNode.kind === "collection" ? (
                  <>
                    <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800">
                      当前节点由集合引用动态生成，不可在此直接修改标题、路由或子节点；转换为手动导航后即可自定义。
                    </p>
                    <button
                      className={primaryClass}
                      disabled={busy}
                      onClick={() => convert(selectedNode.nodeId)}
                    >
                      转换为手动导航
                    </button>
                    {lost.get(selectedNode.nodeId) && (
                      <p className="rounded-lg bg-rose-50 p-2 text-xs text-rose-700">
                        来源丢失：
                        {STATE_LABELS[selectedResolved?.state ?? "ok"]}
                      </p>
                    )}
                  </>
                ) : (
                  <fieldset disabled={busy} className="space-y-3">
                    <label className="block text-xs text-slate-600">
                      导航显示标题
                      <input
                        className={fieldClass}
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
                    </label>
                    <label className="block text-xs text-slate-600">
                      访问路径（Route / Slug）
                      <input
                        className={fieldClass}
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
                    </label>
                  </fieldset>
                )}
                {selectedNode.kind === "page" &&
                  (() => {
                    const linkedDoc = palette.find(
                      (p) => p.documentId === selectedNode.documentId,
                    );
                    return (
                      <div className="space-y-2.5 rounded-lg border border-slate-200/70 bg-slate-50/80 p-2.5 text-xs text-slate-600">
                        <div>
                          <span className="text-slate-400 block text-[11px] mb-0.5">
                            链接文档
                          </span>
                          <div className="font-semibold text-slate-800 break-words">
                            {linkedDoc?.label ||
                              selectedNode.label ||
                              "未命名文档"}
                          </div>
                          <div
                            className="mt-1 font-mono text-[10px] text-slate-400 truncate select-all"
                            title={selectedNode.documentId ?? undefined}
                          >
                            ID: {selectedNode.documentId}
                          </div>
                        </div>
                        {selectedResolved && (
                          <div>
                            <span className="text-slate-400 block text-[11px] mb-1">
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
                {selectedNode.kind === "collection" && (
                  <p className="text-xs text-slate-500">
                    引用范围：{selectedNode.spaceId} /{" "}
                    {selectedNode.collectionId}
                    {resolved.get(selectedNode.nodeId) && (
                      <>
                        <br />
                        生成 {
                          resolved.get(selectedNode.nodeId)?.generatedCount
                        }{" "}
                        篇 · 可发布{" "}
                        {resolved.get(selectedNode.nodeId)?.publishableCount} 篇
                      </>
                    )}
                  </p>
                )}
                {selected && conflicts.get(selected) && (
                  <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800">
                    路由冲突：{conflicts.get(selected)?.join("、")}
                  </p>
                )}
              </div>
            )}
          </aside>
        </div>
      </section>
    </div>
  );
}

function pruneCollapsed(
  nodes: SiteNavigationNode[],
  collapsed: Set<string>,
): SiteNavigationNode[] {
  return nodes.map((node) =>
    node.kind === "group" && node.children
      ? collapsed.has(node.nodeId)
        ? { ...node, children: [] }
        : { ...node, children: pruneCollapsed(node.children, collapsed) }
      : node,
  );
}
