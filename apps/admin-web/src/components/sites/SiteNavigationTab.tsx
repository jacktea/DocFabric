import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Tagged } from "../../services/editorService.ts";
import {
  type Site,
  type SiteNavigationNode,
  type SiteNavigationResolution,
  type SiteService,
} from "../../services/siteService.ts";
import {
  SiteDistributionError,
  detectNavigationSlugChanges,
  type NavigationSlugChangeCandidate,
  type SiteDistributionService,
} from "../../services/siteDistributionService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { randomId } from "../../utils/randomId.ts";
import { viewErrorFrom } from "../common/listStates.ts";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Input,
  RadioGroup,
  RadioGroupItem,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@docfabric/ui";
import {
  AsyncState,
  CopyableId,
  DialogTitleWithHelp,
  OverlayFocusRestorer,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { AuxiliaryNotice } from "../common/AuxiliaryNotice.tsx";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
import {
  flattenSpaceTreeOptions,
  type SpaceSubtreeOption,
} from "./siteSources.ts";
import {
  HOME_ROUTE,
  MAX_NAVIGATION_DEPTH,
  MAX_NAVIGATION_NODES,
  STATE_LABELS,
  UNUSABLE_LABELS,
  subtreeScopes,
  conflictsByNode,
  convertToManual,
  countNodes,
  draftIssues,
  findNode,
  flattenNodes,
  importSpaceTreeToNavigation,
  indexResolved,
  insertNode,
  kindLabel,
  lostByNode,
  makeSubtree,
  makeGroup,
  makePage,
  moveNode,
  nextNavigationNodeId,
  nextNavigationRoute,
  nodesEqual,
  paletteDocuments,
  removeNode,
  resolveFolderNavigationLabels,
  resolveSubtreeScopeLabel,
  setNodeLocaleLabel,
  slugify,
  treeDepth,
  updateNode,
  type ResolvedNavigationNode,
  type SpaceNavigationImportMode,
  type SpaceNavigationMergeMode,
  type SpaceTreeImportNode,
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
  canWrite,
  frozen = false,
  demo = false,
  service,
  distributionService,
}: {
  projectId: string;
  site: Tagged<Site>;
  canWrite?: boolean;
  frozen?: boolean;
  demo?: boolean;
  service?: SiteService;
  distributionService?: SiteDistributionService;
}) {
  const consoleServices = useConsoleServices(demo);
  const client: SiteService = useMemo(
    () => service ?? consoleServices.site,
    [service, consoleServices],
  );
  const effectiveDistributionService: SiteDistributionService = useMemo(
    () =>
      distributionService ??
      consoleServices.createSiteDistribution({ siteId: site.value.siteId }),
    [consoleServices, distributionService, site.value.siteId],
  );
  const writable =
    canWrite !== undefined
      ? canWrite && !frozen && site.value.lifecycle !== "archived"
      : !frozen &&
        site.value.lifecycle !== "archived" &&
        (site.value.authorization.role === "administrator" ||
          site.value.ownerUserId === site.value.authorization.principalId);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"success" | "warning">(
    "success",
  );
  const [nodes, setNodes] = useState<SiteNavigationNode[]>([]);
  const [saved, setSaved] = useState<SiteNavigationNode[]>([]);
  const [etag, setEtag] = useState("");
  const [maxNodes, setMaxNodes] = useState(MAX_NAVIGATION_NODES);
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
  const [rawTreesBySpace, setRawTreesBySpace] = useState<
    Record<string, SpaceTreeImportNode[]>
  >({});
  const [spaceDefaultLocales, setSpaceDefaultLocales] = useState<
    Record<string, string>
  >({});
  const [spaces, setSpaces] = useState<{ id: string; name: string }[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [importSourceKey, setImportSourceKey] = useState("");
  const [importMode, setImportMode] =
    useState<SpaceNavigationImportMode>("manual");
  const [importMerge, setImportMerge] =
    useState<SpaceNavigationMergeMode>("append");
  const [redirectSuggestions, setRedirectSuggestions] = useState<
    NavigationSlugChangeCandidate[]
  >([]);
  const [redirectCreating, setRedirectCreating] = useState(false);
  const [redirectSuggestionError, setRedirectSuggestionError] = useState("");
  const [auxError, setAuxError] = useState<string | null>(null);
  const importTriggerRef = useRef<HTMLButtonElement | null>(null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    setError(null);
    setAuxError(null);
    setRedirectSuggestions([]);
    setRedirectSuggestionError("");
    const auxiliaryFailures: string[] = [];
    try {
      const [tree, preview, spaceList] = await Promise.all([
        client.navigation(site.value.siteId),
        client.navigationResolution(site.value.siteId),
        client.spaces(projectId).catch((failure: unknown) => {
          const message = optionalLoadFailure(failure, "项目空间目录");
          if (message) auxiliaryFailures.push(message);
          return [];
        }),
      ]);
      const needed = new Set(
        preview.value.available.map((entry) => entry.spaceId),
      );
      const perSpace = await Promise.all(
        [...needed].map(async (id) => {
          try {
            return [
              id,
              await client.spaceTree(
                id,
                undefined,
                site.value.draft.defaultLocale,
              ),
            ] as const;
          } catch (failure) {
            const message = optionalLoadFailure(failure, "空间导航目录树");
            if (message) auxiliaryFailures.push(message);
            return [id, null] as const;
          }
        }),
      );
      if (n !== seq.current) return;
      setAuxError(
        auxiliaryFailures.length > 0 ? auxiliaryFailures.join("；") : null,
      );
      setNodes(tree.value.nodes);
      setSaved(tree.value.nodes);
      setEtag(tree.etag);
      setMaxNodes(
        tree.value.maxNodes ?? preview.value.maxNodes ?? MAX_NAVIGATION_NODES,
      );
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
      setRawTreesBySpace(
        Object.fromEntries(
          perSpace.map(([id, spaceTree]) => [id, spaceTree?.nodes ?? []]),
        ),
      );
      setSpaceDefaultLocales(
        Object.fromEntries(
          perSpace
            .filter(
              (
                entry,
              ): entry is readonly [string, NonNullable<(typeof entry)[1]>] =>
                Boolean(entry[1]),
            )
            .map(([id, spaceTree]) => [id, spaceTree.defaultLocale]),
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
  const importSources = useMemo(() => {
    if (!resolution) return [];
    const seen = new Set<string>();
    return resolution.available
      .filter((entry) => !entry.archivedSpace)
      .map((entry) => ({
        key: `${entry.kind}:${entry.spaceId}:${entry.rootNodeId ?? "root"}`,
        kind: entry.kind,
        spaceId: entry.spaceId,
        rootNodeId: entry.rootNodeId ?? null,
        label: entry.label,
        docCount: entry.documents.length,
        treeCount: rawTreesBySpace[entry.spaceId]?.length ?? 0,
      }))
      .filter((item) => {
        if (seen.has(item.key)) return false;
        seen.add(item.key);
        return item.treeCount > 0;
      });
  }, [rawTreesBySpace, resolution]);
  const extraLocales = useMemo(
    () =>
      site.value.draft.enabledLocales.filter(
        (loc) => loc !== site.value.draft.defaultLocale,
      ),
    [site.value.draft.defaultLocale, site.value.draft.enabledLocales],
  );
  const linkedDocIds = useMemo(() => {
    const ids = new Set<string>();
    const walk = (items: SiteNavigationNode[]) => {
      for (const item of items) {
        if (item.documentId) ids.add(item.documentId);
        if (item.children?.length) walk(item.children);
      }
    };
    walk(nodes);
    return ids;
  }, [nodes]);
  const openImportDialog = () => {
    if (importSources.length === 0) return;
    if (!importSources.some((item) => item.key === importSourceKey)) {
      setImportSourceKey(importSources[0].key);
    }
    setImportMerge(nodes.length > 0 ? "append" : "replace");
    setImportOpen(true);
  };
  const executeImport = () => {
    const source =
      importSources.find((item) => item.key === importSourceKey) ??
      importSources[0];
    if (!source) return;
    const spaceNodes = rawTreesBySpace[source.spaceId] ?? [];
    const result = importSpaceTreeToNavigation({
      spaceId: source.spaceId,
      rootNodeId: source.rootNodeId,
      siteDefaultLocale: site.value.draft.defaultLocale,
      spaceDefaultLocale: spaceDefaultLocales[source.spaceId],
      spaceNodes,
      existingNodes: nodes,
      resolved: resolved.values(),
      mode: importMode,
      merge: importMerge,
      maxNodes,
      nextId,
    });
    setNodes(result.nodes);
    setImportOpen(false);
    const notes: string[] = [
      `已从「${source.label}」导入 ${result.addedCount} 个导航节点`,
    ];
    if (result.skippedDuplicates > 0) {
      notes.push(`跳过 ${result.skippedDuplicates} 个已存在项`);
    }
    if (result.flattenedCount > 0) {
      notes.push(
        `超过 ${MAX_NAVIGATION_DEPTH} 层的 ${result.flattenedCount} 项已自动拍平`,
      );
    }
    if (result.truncatedCount > 0) {
      notes.push(`因达到 ${maxNodes} 节点上限截断 ${result.truncatedCount} 项`);
    }
    setMessageTone(
      result.truncatedCount > 0 || result.flattenedCount > 0
        ? "warning"
        : "success",
    );
    setMessage(`${notes.join("，")}；请核对后点击「保存导航草稿」。`);
  };
  const dirty = !nodesEqual(nodes, saved);
  const issues = useMemo(() => draftIssues(nodes, maxNodes), [nodes, maxNodes]);
  const conflict =
    (error as (Error & { status?: number }) | null)?.status === 412;
  const status = (error as (Error & { status?: number }) | null)?.status;
  const nextId = nextNavigationNodeId;
  const addGroup = () => {
    const id = nextId();
    const route = `/section-${countNodes(nodes) + 1}`;
    setNodes((list) =>
      insertNode(list, null, makeGroup(id, "新分组", route, [])),
    );
    setSelected(id);
  };
  const addPage = (documentId: string) => {
    const doc = palette.find((d) => d.documentId === documentId);
    if (!doc) return;
    const id = nextId();
    setNodes((list) => {
      const nextIndex = countNodes(list) + 1;
      const segment = doc.slug ?? `${slugify(doc.label, "page")}-${nextIndex}`;
      const route = nextNavigationRoute(segment, list, resolved.values());
      return insertNode(list, null, makePage(id, doc.label, route, documentId));
    });
    setSelected(id);
  };
  const addSubtree = (spaceId: string, rootNodeId: string) => {
    const scope = scopes.find(
      (s) => s.spaceId === spaceId && s.rootNodeId === rootNodeId,
    );
    if (!scope) return;
    const rawNode = (rawTreesBySpace[spaceId] ?? []).find(
      (n) => n.nodeId === rootNodeId,
    );
    const folderLabels =
      rawNode?.kind === "folder"
        ? resolveFolderNavigationLabels(
            rawNode,
            site.value.draft.defaultLocale,
            spaceDefaultLocales[spaceId],
          ).labels
        : undefined;
    const id = nextId();
    setNodes((list) =>
      insertNode(
        list,
        null,
        makeSubtree(
          id,
          scope.label,
          nextNavigationRoute(
            scope.slug ?? `subtree-${countNodes(list) + 1}`,
            list,
            resolved.values(),
          ),
          spaceId,
          rootNodeId,
          folderLabels,
        ),
      ),
    );
    setSelected(id);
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
      setMessageTone("success");
      setMessage("");
      setRedirectSuggestionError("");
      const previousSavedNodes = saved;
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
        if (result.value.maxNodes ?? preview.value.maxNodes) {
          setMaxNodes(
            result.value.maxNodes ??
              preview.value.maxNodes ??
              MAX_NAVIGATION_NODES,
          );
        }
        setResolution(preview.value);
        setMessageTone("success");
        setMessage("导航已保存到站点草稿；当前发布版本保持不变。");
        if (writable) {
          const existingRedirects = await effectiveDistributionService
            .listAllSiteRedirects(site.value.siteId)
            .catch((failure: unknown) => {
              setAuxError(
                optionalLoadFailure(failure, "现有路径重定向") ??
                  "现有路径重定向暂不可用，无法自动检测改路径候选。",
              );
              return null;
            });
          if (existingRedirects) {
            const candidates = detectNavigationSlugChanges(
              previousSavedNodes,
              result.value.nodes,
              existingRedirects,
              site.value.draft.enabledLocales,
            );
            if (candidates.length > 0) {
              setRedirectSuggestions(candidates);
            }
          }
        }
      } catch (e) {
        setError(e instanceof Error ? e : new Error("保存失败"));
      } finally {
        setBusy(false);
      }
    })();

  const createSuggestedRedirects = async () => {
    const selectedItems = redirectSuggestions.filter((item) => item.selected);
    if (!writable || selectedItems.length === 0 || redirectCreating) return;
    setRedirectCreating(true);
    setRedirectSuggestionError("");
    let createdCount = 0;
    const failedIds = new Set<string>();
    const candidateIdentity = (item: NavigationSlugChangeCandidate) =>
      `${item.nodeId}:${item.locale ?? ""}`;
    let firstFailureMessage = "";
    for (const item of selectedItems) {
      try {
        await effectiveDistributionService.createSiteRedirect(
          site.value.siteId,
          {
            sourcePath: item.oldRoute,
            targetPath: item.newRoute,
            statusCode: 301,
            note: "导航改路径自动补建 301",
          },
          randomId(),
        );
        createdCount += 1;
      } catch (err) {
        failedIds.add(candidateIdentity(item));
        if (!firstFailureMessage) {
          firstFailureMessage =
            err instanceof SiteDistributionError
              ? err.message
              : err instanceof Error
                ? err.message
                : "创建重定向失败";
        }
      }
    }
    setRedirectCreating(false);
    if (failedIds.size === 0) {
      setRedirectSuggestions([]);
      setMessage(
        `已批量创建 ${createdCount} 条 301 重定向规则（可在「域名与入口 → 路径重定向」管理或导出）。`,
      );
      return;
    }
    setRedirectSuggestions((prev) =>
      prev.filter((item) => failedIds.has(candidateIdentity(item))),
    );
    setRedirectSuggestionError(
      createdCount > 0
        ? `已成功创建 ${createdCount} 条 301 规则，仍有 ${failedIds.size} 条失败：${firstFailureMessage}`
        : `创建 301 重定向失败：${firstFailureMessage}`,
    );
  };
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
    <div className="space-y-3.5">
      {message && (
        <div
          role={messageTone === "warning" ? "alert" : "status"}
          className={
            messageTone === "warning"
              ? "rounded-xl border border-warning-border bg-warning-surface px-4 py-2.5 text-[13px] text-warning-surface-foreground"
              : "rounded-xl border border-success-border bg-success-surface px-4 py-2.5 text-[13px] text-success-surface-foreground"
          }
        >
          {message}
        </div>
      )}
      {auxError && (
        <AuxiliaryNotice message={auxError} onRetry={() => void load()} />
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
      {writable && redirectSuggestions.length > 0 && (
        <Alert
          variant="info"
          role="region"
          aria-label="改路径一键补建 301 重定向建议"
          data-testid="nav-slug-redirect-suggestion"
        >
          <ConsoleIcon name="compare_arrows" size={16} />
          <div className="min-w-0 flex-1 space-y-2.5">
            <AlertTitle>
              检测到 {redirectSuggestions.length} 个页面路径变更，是否自动补建
              301 重定向？
            </AlertTitle>
            <AlertDescription className="space-y-2.5">
              <p>
                为旧路径创建 301 重定向可避免外部书签或搜索引擎访问
                404；此建议非阻断，可随时跳过。
              </p>
              {redirectSuggestionError && (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive-border bg-destructive-surface px-2.5 py-1.5 text-xs text-destructive-surface-foreground"
                >
                  {redirectSuggestionError}
                </p>
              )}
              <ul className="space-y-1.5">
                {redirectSuggestions.map((item) => {
                  const identity = `${item.nodeId}:${item.locale ?? ""}`;
                  return (
                    <li
                      key={identity}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background/70 px-2.5 py-1.5 text-xs"
                    >
                      <Checkbox
                        id={`nav-redirect-suggest-${identity.replace(/[^A-Za-z0-9_-]/g, "-")}`}
                        aria-label={`为 ${item.oldRoute} 补建 301 重定向`}
                        checked={item.selected}
                        disabled={redirectCreating}
                        onCheckedChange={(checked) =>
                          setRedirectSuggestions((prev) =>
                            prev.map((row) =>
                              row.nodeId === item.nodeId &&
                              (row.locale ?? "") === (item.locale ?? "")
                                ? { ...row, selected: checked === true }
                                : row,
                            ),
                          )
                        }
                      />
                      <label
                        htmlFor={`nav-redirect-suggest-${identity.replace(/[^A-Za-z0-9_-]/g, "-")}`}
                        className="min-w-0 flex-1 cursor-pointer break-words font-medium text-foreground"
                      >
                        {item.label}
                        {item.locale ? `（${item.locale}）` : ""}
                      </label>
                      <span className="break-all font-mono text-[11px] text-muted-foreground">
                        {item.oldRoute} → {item.newRoute}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  data-testid="nav-slug-redirect-create-btn"
                  disabled={
                    redirectCreating ||
                    redirectSuggestions.every((item) => !item.selected)
                  }
                  onClick={() => void createSuggestedRedirects()}
                >
                  {redirectCreating
                    ? "正在创建…"
                    : `一键创建所选 301 重定向 (${
                        redirectSuggestions.filter((item) => item.selected)
                          .length
                      })`}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid="nav-slug-redirect-skip-btn"
                  disabled={redirectCreating}
                  onClick={() => {
                    setRedirectSuggestions([]);
                    setRedirectSuggestionError("");
                  }}
                >
                  跳过
                </Button>
              </div>
            </AlertDescription>
          </div>
        </Alert>
      )}
      <Section
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>站点导航</span>
            <span className="text-xs font-normal text-muted-foreground">
              {countNodes(nodes)} 个节点 · 深度 {treeDepth(nodes)}/
              {MAX_NAVIGATION_DEPTH}
            </span>
            {dirty && (
              <StatusBadge tone="warning" variant="outline">
                有未保存更改
              </StatusBadge>
            )}
          </span>
        }
        description="编排站点目录层级、访问路径与多语言显示标题；保存仅更新导航草稿，发布后在线上生效。"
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
            className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface"
          >
            <div
              data-testid="site-nav-toolbar"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-2"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  ref={importTriggerRef}
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="site-nav-import-space-btn"
                  disabled={busy || importSources.length === 0}
                  title={
                    importSources.length === 0
                      ? "请先在「内容来源」中配置知识空间或目录子树"
                      : "按知识空间现有目录结构一键导入导航"
                  }
                  onClick={openImportDialog}
                >
                  <ConsoleIcon name="account_tree" size={14} />
                  <span>导入知识库结构</span>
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
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="w-40 sm:w-44">
                  <SelectControl
                    aria-label="选择要链接的文档"
                    placeholder="添加文档页面…"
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
                <div className="w-40 sm:w-44">
                  <SelectControl
                    aria-label="选择要引用的目录子树"
                    placeholder="引用目录子树…"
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
              </div>
            </div>
            <div className="p-2">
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
                    导航为空。从可用内容添加文档链接或子树引用开始，也可一键导入知识库结构。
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
                            : "hover:bg-muted/60"
                        }`}
                        style={{ paddingLeft: `${(depth - 1) * 18 + 8}px` }}
                      >
                        <span className="inline-flex size-5 shrink-0 items-center justify-center">
                          {hasAuthoredChildren || isDynamic ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              className="size-5 text-muted-foreground"
                              aria-label={
                                collapsed.has(node.nodeId) ? "展开" : "折叠"
                              }
                              aria-expanded={!collapsed.has(node.nodeId)}
                              onClick={() => toggle(node.nodeId)}
                            >
                              {collapsed.has(node.nodeId) ? "▸" : "▾"}
                            </Button>
                          ) : (
                            <ConsoleIcon
                              name={
                                node.kind === "group" ? "folder" : "description"
                              }
                              size={13}
                              className="text-muted-foreground/75"
                            />
                          )}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="min-w-0 flex-1 justify-start px-0 text-left hover:bg-transparent"
                          onClick={() => setSelected(node.nodeId)}
                          aria-current={
                            selected === node.nodeId ? "true" : undefined
                          }
                        >
                          <span className="truncate font-medium text-foreground">
                            {node.label}
                          </span>
                          <code className="ml-2 shrink-0 text-xs text-muted-foreground">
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
                        <span className="flex items-center gap-0.5 rounded-md border border-transparent px-0.5 transition-colors group-hover:border-border/60 group-hover:bg-background/70">
                          {[
                            ["↑", "上移", "up"],
                            ["↓", "下移", "down"],
                            ["←", "升级", "outdent"],
                            ["→", "降级", "indent"],
                          ].map(([glyph, action, direction]) => (
                            <Button
                              key={action}
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              className="text-muted-foreground hover:text-foreground"
                              aria-label={`${action} ${node.label}`}
                              title={action}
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
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted-foreground hover:text-destructive"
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
                      {generatedChildSelected.labels &&
                      Object.keys(generatedChildSelected.labels).length > 0 ? (
                        <div>
                          <dt className="text-[11px] text-muted-foreground">
                            多语言显示标题
                          </dt>
                          <dd className="mt-1 space-y-0.5 text-foreground">
                            {Object.entries(generatedChildSelected.labels)
                              .sort(([a], [b]) => a.localeCompare(b))
                              .map(([loc, val]) => (
                                <div key={loc} className="flex gap-1.5">
                                  <span className="font-mono text-[11px] text-muted-foreground">
                                    {loc}:
                                  </span>
                                  <span>{val}</span>
                                </div>
                              ))}
                          </dd>
                        </div>
                      ) : null}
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
                {extraLocales.length > 0 && (
                  <fieldset
                    disabled={busy}
                    className="space-y-2 rounded-xl border border-border bg-muted/30 p-2.5"
                  >
                    <legend className="px-1 text-[11px] font-medium text-muted-foreground">
                      多语言显示标题
                    </legend>
                    {extraLocales.map((loc) => (
                      <div key={loc} className="space-y-1">
                        <label
                          className="block text-[11px] text-secondary-foreground"
                          htmlFor={`navigation-node-label-${loc}`}
                        >
                          {loc}
                        </label>
                        <Input
                          id={`navigation-node-label-${loc}`}
                          size="sm"
                          value={selectedNode.labels?.[loc] ?? ""}
                          maxLength={200}
                          placeholder={
                            selectedNode.kind === "page"
                              ? `留空则自动使用 ${loc} 文档标题`
                              : `留空则沿用「${selectedNode.label}」`
                          }
                          onChange={(e) =>
                            setNodes((l) =>
                              updateNode(l, selectedNode.nodeId, (n) =>
                                setNodeLocaleLabel(n, loc, e.target.value),
                              ),
                            )
                          }
                        />
                      </div>
                    ))}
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
                    {entry.documents.map((d) => {
                      const alreadyLinked = linkedDocIds.has(d.documentId);
                      return (
                        <li
                          key={d.documentId}
                          className="flex items-center justify-between gap-2 text-xs text-secondary-foreground"
                        >
                          <span className="min-w-0 flex-1 truncate">
                            {d.label}
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <PublishBadge
                              publishable={d.publishable}
                              fallback={d.fallback}
                              reason={d.unusableReason ?? null}
                            />
                            <Button
                              type="button"
                              size="xs"
                              variant={alreadyLinked ? "ghost" : "outline"}
                              disabled={busy}
                              title={
                                alreadyLinked
                                  ? "该文档已在导航中，点击可再次引用"
                                  : "添加到导航末尾"
                              }
                              onClick={() => {
                                addPage(d.documentId);
                                setMessage(
                                  `已将「${d.label}」添加到导航草稿。`,
                                );
                              }}
                            >
                              {alreadyLinked ? "已添加" : "＋ 添加"}
                            </Button>
                          </div>
                        </li>
                      );
                    })}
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

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent
          layout="panel"
          size="md"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            importTriggerRef.current?.focus({ preventScroll: true });
          }}
        >
          <OverlayFocusRestorer />
          <DialogHeader>
            <DialogTitleWithHelp help="按知识空间中已组织的文件夹与文档层级一键导入站点导航，导入后仍可在站点中自由调整顺序、改名或重组。">
              导入知识库结构
            </DialogTitleWithHelp>
          </DialogHeader>
          <DialogBody className="space-y-4 text-sm">
            <div className="space-y-1.5">
              <label
                htmlFor="import-space-source"
                className="block text-xs font-medium text-foreground"
              >
                来源知识库
              </label>
              <SelectControl
                id="import-space-source"
                aria-label="选择要导入的知识库来源"
                size="sm"
                value={importSourceKey}
                onChange={setImportSourceKey}
                options={importSources.map((src) => ({
                  value: src.key,
                  label: `${src.label}（${src.docCount} 篇候选文档）`,
                }))}
              />
            </div>
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-foreground">
                导入方式
              </span>
              <RadioGroup
                value={importMode}
                onValueChange={(value) =>
                  setImportMode(value as SpaceNavigationImportMode)
                }
                className="grid gap-2"
              >
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border p-3 text-xs hover:bg-muted/40">
                  <RadioGroupItem value="manual" className="mt-0.5" />
                  <span>
                    <span className="block font-medium text-foreground">
                      按当前结构导入为可编辑导航（推荐）
                    </span>
                    <span className="mt-0.5 block text-muted-foreground">
                      将文件夹导入为分组、文档导入为页面并保留嵌套层级；多语言切换时自动取各语言已批准文档标题，且可随时在站点内重新组织。
                    </span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border p-3 text-xs hover:bg-muted/40">
                  <RadioGroupItem value="subtree" className="mt-0.5" />
                  <span>
                    <span className="block font-medium text-foreground">
                      按动态子树引用导入
                    </span>
                    <span className="mt-0.5 block text-muted-foreground">
                      将根级目录/文档作为动态子树挂接，知识库结构后续增删文档时解析自动同步，也可随时「转换为手动导航」。
                    </span>
                  </span>
                </label>
              </RadioGroup>
            </div>
            {nodes.length > 0 && (
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-foreground">
                  与现有导航合并方式
                </span>
                <RadioGroup
                  value={importMerge}
                  onValueChange={(value) =>
                    setImportMerge(value as SpaceNavigationMergeMode)
                  }
                  className="grid grid-cols-2 gap-2 text-xs"
                >
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-2 hover:bg-muted/40">
                    <RadioGroupItem value="append" />
                    <span>追加（自动去重）</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-2 hover:bg-muted/40">
                    <RadioGroupItem value="replace" />
                    <span>替换现有导航</span>
                  </label>
                </RadioGroup>
              </div>
            )}
            {(() => {
              const selectedSource =
                importSources.find((item) => item.key === importSourceKey) ??
                importSources[0];
              if (!selectedSource || selectedSource.treeCount <= maxNodes) {
                return null;
              }
              return (
                <div
                  role="alert"
                  className="rounded-lg border border-warning-border bg-warning-surface px-3 py-2 text-xs text-warning-surface-foreground"
                >
                  当前来源共 {selectedSource.treeCount} 个节点，超过站点导航{" "}
                  {maxNodes} 节点上限，超出部分将被截断。
                </div>
              );
            })()}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setImportOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              data-testid="site-nav-import-confirm-btn"
              onClick={executeImport}
            >
              确认导入
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
