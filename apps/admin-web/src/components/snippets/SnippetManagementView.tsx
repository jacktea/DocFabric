import React, { useState, useEffect, useMemo } from "react";
import type { Project } from "../../types.ts";
import { FIXTURE_DOCUMENTS } from "../../fixtures/mockData.ts";
import type {
  CoreSnippet,
  SnippetBody,
  CoreSnippetReference,
  SnippetDisplayState,
  SnippetQueryOptions,
  SnippetService,
} from "../../services/snippetService.ts";
import {
  HttpSnippetService,
  snippetUpgradeState,
} from "../../services/snippetService.ts";
import { Button, ConsoleIcon } from "@docfabric/ui";
import {
  CopyableId,
  DataTable,
  ListPage,
  ModalDialog,
  Section,
  StatusBadge,
  TableRowActions,
  formatTruncatedId,
  type DataTableColumn,
} from "../patterns/index.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { HttpAssetService } from "../../services/assetService.ts";
import {
  createImageDisplayRef,
  createAttachmentDisplayRef,
} from "@docfabric/kdoc-editor/core";
import { SnippetBodyPreview } from "./SnippetBodyPreview.tsx";
import { CreateSnippetModal } from "./CreateSnippetModal.tsx";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";
import { demoServices } from "../../services/demoServices.ts";

/** 「内容构成」列最多直接显示的块类型数，其余折叠为 +N（悬停看全部）。 */
const CONTENT_KIND_LIMIT = 3;

/** 在 Snippet 实际存在的语言中选显示语种；缺省回退项目默认语种。 */
function resolveSnippetLocale(
  snippet: Pick<CoreSnippet, "locales"> | undefined,
  fallback: string,
): string {
  const locales = snippet?.locales ?? [];
  if (locales.includes(fallback)) return fallback;
  return locales[0] ?? fallback;
}

const resolveDocumentTitle = (documentId: string): string | null =>
  FIXTURE_DOCUMENTS.find((d) => d.id === documentId)?.title ?? null;

export const StatusChip: React.FC<{
  state: SnippetDisplayState;
  size?: "sm" | "xs";
}> = ({ state, size = "xs" }) => {
  const className = size === "sm" ? "text-xs" : "text-[11px]";
  if (state.stateUnavailable)
    return <StatusBadge className={className}>状态未提供</StatusBadge>;
  if (state.lifecycle === "archived")
    return <StatusBadge className={className}>已归档</StatusBadge>;
  if (state.approvedRevision === null)
    return (
      <StatusBadge tone="warning" className={className} dot>
        草稿（未批准）
      </StatusBadge>
    );
  return state.draftDirty ? (
    <StatusBadge tone="warning" className={className} dot>
      草稿 · 基于修订 #{state.approvedRevision}
    </StatusBadge>
  ) : (
    <StatusBadge tone="success" className={className} dot>
      已批准 · 修订 #{state.approvedRevision}
    </StatusBadge>
  );
};

interface SnippetManagementViewProps {
  currentProject: Project;
  snippetService?: SnippetService;
  /** `?selected=` 深链：直接打开该片段的预览。 */
  initialPreviewSnippetId?: string;
  onOpenEditor?: (snippetId: string, locale?: string) => void;
  onOpenDocument?: (documentId: string) => void;
  /** ?demo=fixture keeps the T010 offline journey; default is real Core. */
  demo?: boolean;
}

export const SnippetManagementView: React.FC<SnippetManagementViewProps> = ({
  currentProject,
  snippetService,
  initialPreviewSnippetId,
  onOpenEditor,
  onOpenDocument,
  demo = false,
}) => {
  const demoMode = demo;
  const baseService = React.useMemo(
    () =>
      snippetService ??
      (demoMode
        ? demoServices().snippet()
        : new HttpSnippetService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [snippetService, demoMode],
  );
  const service = baseService;
  const contractMode = !service.demo;
  // 预览与编辑器共用显示期上下文：图片/附件按素材服务解析为真实预览。
  const assetService = React.useMemo(
    () =>
      contractMode
        ? new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS)
        : demoServices().asset(),
    [contractMode],
  );
  const { imageDisplay, attachmentDisplay } = React.useMemo(
    () => ({
      imageDisplay: createImageDisplayRef(assetService),
      attachmentDisplay: createAttachmentDisplayRef(assetService),
    }),
    [assetService],
  );

  const [snippets, setSnippets] = useState<CoreSnippet[]>([]);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [snippetStats, setSnippetStats] = useState({
    total: 0,
    approved: 0,
    draft: 0,
    archived: 0,
  });
  const [previewSummary, setPreviewSummary] = useState<CoreSnippet | null>(
    null,
  );
  const [listTotal, setListTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursorStack, setCursorStack] = useState<(string | null)[]>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const listRequest = React.useRef<AbortController | null>(null);
  const statsRequest = React.useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);

  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [statusFilter, setStatusFilter] =
    useState<NonNullable<SnippetQueryOptions["status"]>>("all");
  const [usageFilter, setUsageFilter] = useState<
    "all" | "referenced" | "unreferenced"
  >("all");
  const serverPageSize = 20;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedSearch(search.trim());
      setCursorStack([null]);
      setPageIndex(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const activeCursor = cursorStack[pageIndex] ?? null;

  // 预览按需打开：列表默认占满宽度，只有点行内「预览」或 ?selected= 深链才
  // 加载正文与被引用位置，并在大尺寸弹窗里阅读（窄侧栏折行严重、无参考意义）。
  const [previewSnippetId, setPreviewSnippetId] = useState<string | null>(
    initialPreviewSnippetId ?? null,
  );
  const [preview, setPreview] = useState<{
    id: string;
    revision: number | null;
    body: SnippetBody;
  }>();
  const [previewFailed, setPreviewFailed] = useState(false);
  const [references, setReferences] = useState<{
    id: string;
    items: CoreSnippetReference[] | null;
  }>();
  const [referencesExpanded, setReferencesExpanded] = useState(false);
  const [referencesError, setReferencesError] = useState<string | null>(null);
  // 同路由内的 `?selected=` 变化（列表→列表导航）也打开预览；首次挂载已由
  // useState 初值覆盖，这里只跟随 prop 变化。
  useEffect(() => {
    if (initialPreviewSnippetId) setPreviewSnippetId(initialPreviewSnippetId);
  }, [initialPreviewSnippetId]);

  const [createOpen, setCreateOpen] = useState(false);
  const active = React.useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const canWrite =
    currentProject.status === "active" &&
    (demoMode ||
      Boolean(currentProject.role && currentProject.role !== "viewer"));

  const snippetState = React.useCallback(
    (snippet: CoreSnippet): SnippetDisplayState => ({
      lifecycle: snippet.lifecycle,
      approvedRevision: snippet.approvedRevision ?? null,
      latestApprovedRevision: snippet.approvedRevision ?? null,
      draftDirty: Boolean(snippet.hasUnapprovedChanges),
      contentKinds: [],
    }),
    [],
  );

  const matchesStatus = React.useCallback(
    (snippet: CoreSnippet) => {
      const approved =
        snippet.approvedRevision !== undefined && !snippet.hasUnapprovedChanges;
      if (statusFilter === "all") return true;
      if (statusFilter === "archived") return snippet.lifecycle === "archived";
      if (snippet.lifecycle === "archived") return false;
      if (statusFilter === "approved")
        return (
          Boolean(snippet.approvedRevision) && !snippet.hasUnapprovedChanges
        );
      return !approved;
    },
    [statusFilter],
  );

  const matchesUsage = React.useCallback(
    (snippet: CoreSnippet) => {
      const count = snippet.referenceCount;
      if (usageFilter === "referenced") return (count ?? 0) > 0;
      if (usageFilter === "unreferenced") return (count ?? -1) === 0;
      return true;
    },
    [usageFilter],
  );

  const loadStats = React.useCallback(
    async (signal: AbortSignal) => {
      const stats = { total: 0, approved: 0, draft: 0, archived: 0 };
      let cursor: string | undefined;
      do {
        signal.throwIfAborted();
        const page = await service.listSnippets(
          currentProject.id,
          {
            lifecycle: "all",
            includeCounts: true,
            limit: 100,
            cursor,
          },
          signal,
        );
        for (const item of page.items) {
          stats.total += 1;
          if (item.lifecycle === "archived") stats.archived += 1;
          else if (
            item.approvedRevision !== undefined &&
            !item.hasUnapprovedChanges
          )
            stats.approved += 1;
          else stats.draft += 1;
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      if (!signal.aborted) {
        setSnippetStats(stats);
        setStatsError(null);
      }
    },
    [currentProject.id, service],
  );

  const loadSnippets = React.useCallback(
    async (cursor: string | null = activeCursor) => {
      listRequest.current?.abort();
      const controller = new AbortController();
      listRequest.current = controller;
      setLoading(true);
      setError(null);
      try {
        const page = await service.listSnippets(
          currentProject.id,
          {
            search: appliedSearch || undefined,
            ...(service.capabilities.queryFilters
              ? { status: statusFilter, usage: usageFilter }
              : {}),
            ...(service.capabilities.includeCounts
              ? { includeCounts: true }
              : {}),
            lifecycle:
              statusFilter === "archived"
                ? "archived"
                : statusFilter === "all"
                  ? "all"
                  : "active",
            sort: "name",
            order: "asc",
            limit: serverPageSize,
            cursor: cursor ?? undefined,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const filteredItems = page.items.filter(
          (snippet) => matchesStatus(snippet) && matchesUsage(snippet),
        );
        setSnippets(filteredItems);
        setListTotal(page.totalCount);
        setNextCursor(page.nextCursor);
        setPreviewSnippetId((prev) =>
          prev && page.items.some((i) => i.snippetId === prev) ? prev : null,
        );
      } catch (e) {
        if (controller.signal.aborted) return;
        setSnippets([]);
        setListTotal(0);
        setNextCursor(null);
        setError(viewErrorFrom(e));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [
      appliedSearch,
      currentProject.id,
      activeCursor,
      matchesStatus,
      matchesUsage,
      service,
      serverPageSize,
      statusFilter,
      usageFilter,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    statsRequest.current?.abort();
    statsRequest.current = controller;
    void loadStats(controller.signal).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      setStatsError(optionalLoadFailure(failure, "复用内容统计") ?? null);
    });
    return () => controller.abort();
  }, [loadStats]);

  useEffect(() => {
    void loadSnippets();
    return () => listRequest.current?.abort();
  }, [loadSnippets]);

  // `?selected=` 深链目标可能不在当前页：一次轻量 summary 读取保留预览可用性。
  useEffect(() => {
    if (!initialPreviewSnippetId) return;
    if (snippets.some((item) => item.snippetId === initialPreviewSnippetId)) {
      setPreviewSummary(null);
      return;
    }
    const controller = new AbortController();
    void service
      .getSnippetSummary(
        currentProject.id,
        initialPreviewSnippetId,
        controller.signal,
      )
      .then((summary) => {
        if (!controller.signal.aborted) setPreviewSummary(summary);
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        setPreviewSummary(null);
        if (optionalLoadFailure(failure, "深链片段预览"))
          setPreviewFailed(true);
      });
    return () => controller.abort();
  }, [currentProject.id, initialPreviewSnippetId, service, snippets]);

  useEffect(() => {
    if (initialPreviewSnippetId) setPreviewSnippetId(initialPreviewSnippetId);
  }, [initialPreviewSnippetId]);

  const previewSnippet =
    snippets.find((snippet) => snippet.snippetId === previewSnippetId) ??
    (previewSummary?.snippetId === previewSnippetId
      ? previewSummary
      : undefined);
  const projectDefaultLocale = currentProject.defaultLocale || "zh-CN";
  const previewLocale = resolveSnippetLocale(
    previewSnippet,
    projectDefaultLocale,
  );
  const previewState = previewSnippet
    ? snippetState(previewSnippet)
    : undefined;
  const previewRevision =
    previewState && !previewState.draftDirty
      ? previewState.approvedRevision
      : null;
  const previewAvailable = Boolean(previewState);
  useEffect(() => {
    const id = previewSnippetId;
    if (!id || !previewAvailable) return;
    let active = true;
    setPreview(undefined);
    setPreviewFailed(false);
    setReferences(undefined);
    setReferencesExpanded(false);
    const body =
      previewRevision === null
        ? service
            .getSnippetDraft(id, previewLocale)
            .then((entry) => entry.value.body)
        : service
            .getSnippetRevision(id, previewLocale, previewRevision)
            .then((entry) => entry?.body);
    void body
      .then((value) => {
        if (active && value)
          setPreview({ id, revision: previewRevision, body: value });
      })
      .catch(() => {
        if (active) setPreviewFailed(true);
      });
    void service
      .listSnippetReferences(id)
      .then((items) => {
        if (!active) return;
        setReferencesError(null);
        setReferences({ id, items });
      })
      .catch((failure: unknown) => {
        if (!active) return;
        setReferences({ id, items: null });
        setReferencesError(
          optionalLoadFailure(failure, "片段引用位置") ?? null,
        );
      });
    return () => {
      active = false;
    };
  }, [
    previewSnippetId,
    previewAvailable,
    previewRevision,
    previewLocale,
    service,
  ]);

  const previewBody =
    preview?.id === previewSnippetId && preview?.revision === previewRevision
      ? preview?.body
      : undefined;
  const previewRefs =
    references?.id === previewSnippetId ? references?.items : undefined;
  const stats = snippetStats;

  const handleCreate = async (
    input: Parameters<SnippetService["createSnippet"]>[1],
    key: string,
  ) => {
    const created = await service.createSnippet(currentProject.id, input, key);
    notifyNavCountsChanged("snippets");
    if (!active.current) return;
    setCreateOpen(false);
    // 创建时选定的语言可能不是 zh-CN：显式带上，否则编辑器会落到不存在的工作副本。
    if (onOpenEditor) onOpenEditor(created.snippetId, input.locale);
    else void loadSnippets();
  };

  const openDocumentEditor = (documentId: string) => {
    if (onOpenDocument) {
      onOpenDocument(documentId);
      return;
    }
    window.location.hash = buildSpaceDocHash({
      projectId: currentProject.id,
      documentId,
      demo: demoMode ? "fixture" : false,
    });
  };

  const previewDialog =
    !previewSnippet || !previewState ? null : (
      <ModalDialog
        label="片段详情与内容预览"
        title="片段详情与内容预览"
        layout="panel"
        size="3xl"
        onClose={() => setPreviewSnippetId(null)}
        footer={
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPreviewSnippetId(null)}
            >
              关闭
            </Button>
            <Button
              type="button"
              disabled={!onOpenEditor}
              onClick={() => onOpenEditor?.(previewSnippet.snippetId)}
            >
              <ConsoleIcon name="edit" size={16} />
              在编辑器中打开
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
              《{previewSnippet.name}》
            </span>
            <StatusChip state={previewState} size="sm" />
          </div>

          {/* Content preview from the exact body (approved revision or draft) */}
          <div className="border border-border rounded-lg overflow-hidden bg-card">
            <div className="px-3 py-2 bg-muted/50 border-b border-border flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-muted-foreground">
                {previewState.approvedRevision !== null &&
                !previewState.draftDirty
                  ? `实时内容渲染 (不可变修订 #${previewState.approvedRevision})`
                  : previewState.approvedRevision !== null
                    ? `工作副本预览 (基于修订 #${previewState.approvedRevision} 编辑中)`
                    : "工作副本预览 (尚无已批准修订)"}
              </span>
              <span className="text-[10px] text-muted-foreground">
                {previewLocale}
              </span>
            </div>
            <div className="p-4 overflow-x-auto">
              {previewBody ? (
                <SnippetBodyPreview
                  body={previewBody}
                  imageDisplay={imageDisplay}
                  attachmentDisplay={attachmentDisplay}
                />
              ) : (
                <div className="text-xs text-muted-foreground italic">
                  {previewFailed
                    ? "该语言的预览当前不可用"
                    : "正在加载内容预览…"}
                </div>
              )}
            </div>
          </div>

          <p className="text-[11px] text-muted-foreground leading-relaxed bg-muted/40 border border-border rounded-lg px-3 py-2">
            <ConsoleIcon
              name="lock"
              size={13}
              className="inline align-[-2px] text-primary mr-1"
            />
            版本固化机制：消费者引用固定精确已批准修订；线上已发布内容严格保持不变，升级仅在消费者草稿显式进行并重新提审。
          </p>

          {/* Referenced locations (reverse lookup) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-semibold text-muted-foreground">
                被引用位置（
                {previewRefs
                  ? `${new Set(previewRefs.map((r) => r.documentId)).size} 篇文档`
                  : "数量未提供"}
                ）
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={!previewRefs?.length}
                onClick={() => setReferencesExpanded(!referencesExpanded)}
              >
                {referencesExpanded ? "全部收起" : "全部展开"}
              </Button>
            </div>
            <div className="space-y-1.5">
              {!previewRefs?.length ? (
                <div className="text-xs text-muted-foreground italic border border-dashed border-border rounded-lg p-3 text-center">
                  {referencesError
                    ? `被引用位置读取失败：${referencesError}`
                    : previewRefs
                      ? "暂无被引用位置"
                      : "被引用位置未提供"}
                </div>
              ) : (
                (referencesExpanded
                  ? previewRefs
                  : previewRefs.slice(0, 4)
                ).map((ref) => {
                  const upgrade = snippetUpgradeState(ref, previewState);
                  const title =
                    ref.documentTitle?.trim() ||
                    (contractMode
                      ? null
                      : resolveDocumentTitle(ref.documentId));
                  const excerpt = ref.blockExcerpt?.trim() || "";
                  return (
                    <div
                      key={`${ref.documentId}-${ref.locale}-${ref.source}-${ref.revision ?? "draft"}-${ref.blockId}`}
                      className={`p-2.5 rounded-lg border text-xs ${
                        upgrade.state === "upgradable"
                          ? "border-border bg-muted"
                          : "border-border bg-card"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-foreground truncate">
                          {title ?? formatTruncatedId(ref.documentId)}
                        </span>
                        {upgrade.state === "frozen" && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-border flex-shrink-0">
                            #{upgrade.revision} 已固化
                          </span>
                        )}
                        {upgrade.state === "current" && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-success-surface text-success-surface-foreground border border-border flex-shrink-0">
                            #{upgrade.revision} 固化
                          </span>
                        )}
                        {upgrade.state === "upgradable" && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-warning-surface text-warning-surface-foreground border border-border flex-shrink-0 font-medium">
                            #{upgrade.fromRevision} 待升级
                          </span>
                        )}
                        {upgrade.state === "unpublished" && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-border flex-shrink-0">
                            无已批准修订
                          </span>
                        )}
                      </div>
                      {excerpt && (
                        <div className="text-xs text-muted-foreground mt-1 truncate">
                          「{excerpt}」
                        </div>
                      )}
                      <div className="text-xs text-muted-foreground mt-1 flex flex-wrap items-center gap-1.5">
                        <span>{ref.locale}</span>·
                        <span>
                          {ref.source === "working_copy"
                            ? "消费者工作副本"
                            : `消费者不可变修订 #${ref.revision}`}
                        </span>
                        ·
                        <CopyableId
                          value={ref.documentId}
                          label="文档 ID"
                          truncate={{ head: 6, tail: 4 }}
                        />
                        ·
                        <CopyableId
                          value={ref.blockId}
                          label="块 ID"
                          truncate={{ head: 6, tail: 4 }}
                        />
                      </div>
                      {upgrade.state === "upgradable" && canWrite && (
                        <Button
                          type="button"
                          variant="link"
                          size="xs"
                          className="mt-1.5 h-auto whitespace-normal px-0 text-left"
                          onClick={() => openDocumentEditor(ref.documentId)}
                        >
                          <ConsoleIcon name="open_in_new" size={13} />
                          打开文档草稿更新引用（可用 #{upgrade.toRevision}）
                        </Button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </ModalDialog>
    );
  const hasFilter = Boolean(
    search || statusFilter !== "all" || usageFilter !== "all",
  );
  const resetFilters = () => {
    setSearch("");
    setAppliedSearch("");
    setStatusFilter("all");
    setUsageFilter("all");
    setCursorStack([null]);
    setPageIndex(0);
  };
  const columns: DataTableColumn<CoreSnippet>[] = useMemo<
    DataTableColumn<CoreSnippet>[]
  >(
    () => [
      {
        id: "name",
        header: "复用内容名称",
        cell: (snippet) => (
          <div className="min-w-48 max-w-80">
            {onOpenEditor ? (
              <Button
                variant="link"
                title="在编辑器中打开"
                onClick={() =>
                  onOpenEditor(
                    snippet.snippetId,
                    resolveSnippetLocale(snippet, projectDefaultLocale),
                  )
                }
                className="h-auto whitespace-normal px-0 py-0.5 text-left [overflow-wrap:anywhere]"
              >
                {snippet.name}
              </Button>
            ) : (
              <p className="[overflow-wrap:anywhere]">{snippet.name}</p>
            )}
          </div>
        ),
      },
      {
        id: "content",
        header: (
          <span title="根据正文包含的块类型自动识别，随编辑内容变化，无需手动选择。">
            内容构成
          </span>
        ),
        cell: (snippet) => {
          const state = snippetState(snippet);
          const kinds = state.contentKinds ?? [];
          if (!kinds.length)
            return (
              <span className="text-muted-foreground">
                {snippet.locales?.length ? snippet.locales.join(" / ") : "—"}
              </span>
            );
          const hidden = kinds.length - CONTENT_KIND_LIMIT;
          return (
            <div
              className="flex max-w-72 flex-wrap items-center gap-1"
              title={kinds.join(" · ")}
            >
              {kinds.slice(0, CONTENT_KIND_LIMIT).map((kind) => (
                <span
                  key={kind}
                  className="rounded border border-border bg-muted px-1.5 py-0.5 text-[11px] whitespace-nowrap text-muted-foreground"
                >
                  {kind}
                </span>
              ))}
              {hidden > 0 && (
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  +{hidden}
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: "state",
        header: "编校状态",
        cell: (snippet) => <StatusChip state={snippetState(snippet)} />,
      },
      {
        id: "usage",
        header: "被引用处",
        cell: (snippet) => {
          const count = snippet.referenceCount;
          return count === undefined
            ? "引用未提供"
            : count > 0
              ? `${count} 处引用`
              : "未被引用";
        },
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (snippet) => (
          <TableRowActions
            inlineActions={[
              {
                id: "preview",
                label: "预览",
                icon: "visibility",
                iconPlacement: "left",
                tooltip: "预览渲染正文与被引用位置",
                ariaLabel: `预览 ${snippet.name}`,
                onClick: () => setPreviewSnippetId(snippet.snippetId),
              },
            ]}
            overflowAriaLabel={`更多操作：${snippet.name}`}
          />
        ),
      },
    ],
    [onOpenEditor, projectDefaultLocale, snippetState],
  );
  const pagination = {
    itemCount: snippets.length,
    total: listTotal,
    pageNumber: pageIndex + 1,
    pageSize: serverPageSize,
    prevDisabled: pageIndex <= 0,
    nextDisabled: !nextCursor,
    onPrev: () => {
      if (pageIndex <= 0) return;
      setPageIndex(pageIndex - 1);
    },
    onNext: () => {
      if (!nextCursor) return;
      setCursorStack((prev) => [...prev.slice(0, pageIndex + 1), nextCursor]);
      setPageIndex(pageIndex + 1);
    },
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <ListPage<NonNullable<SnippetQueryOptions["status"]>>
        data-testid="snippet-management-view"
        header={{
          title: "复用内容",
          description: `管理 ${currentProject.name} 项目内跨文档复用的内容片段。`,
          actions: (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled
                title="片段导入暂未开放"
              >
                <ConsoleIcon name="download" size={16} />
                导入片段
              </Button>
              {canWrite && !error && (
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  <ConsoleIcon name="add" size={16} />
                  新建复用内容
                </Button>
              )}
            </>
          ),
        }}
        contextBanner={
          statsError
            ? {
                tone: "warning",
                icon: "warning",
                title: statsError,
                "data-testid": "snippets-stats-error-banner",
              }
            : currentProject.status === "archived"
              ? {
                  tone: "warning",
                  icon: "archive",
                  title: "项目已归档，只读。",
                  "data-testid": "snippets-archived-banner",
                }
              : undefined
        }
        summaryBar={
          !loading && !error
            ? {
                ariaLabel: "复用内容编校统计",
                "data-testid": "snippet-summary-bar",
                items: [
                  {
                    id: "total",
                    label: "全部片段",
                    value: stats.total,
                    emphasis: true,
                  },
                  {
                    id: "approved",
                    label: "已批准",
                    value: stats.approved,
                    tone: "success",
                  },
                  {
                    id: "draft",
                    label: "草稿",
                    value: stats.draft,
                    tone: "warning",
                  },
                  {
                    id: "archived",
                    label: "已归档",
                    value: stats.archived,
                    tone: "neutral",
                  },
                ],
              }
            : undefined
        }
        viewTabs={{
          ariaLabel: "复用内容状态视图",
          "data-testid": "snippet-status-tabs",
          activeView: statusFilter,
          onChange: (value) => {
            setStatusFilter(value);
            setCursorStack([null]);
            setPageIndex(0);
          },
          items: [
            { id: "all", label: "全部", testId: "snippet-tab-all" },
            { id: "approved", label: "已批准", testId: "snippet-tab-approved" },
            { id: "draft", label: "草稿", testId: "snippet-tab-draft" },
            { id: "archived", label: "已归档", testId: "snippet-tab-archived" },
          ],
        }}
        filterToolbar={{
          searchValue: search,
          searchAriaLabel: "搜索复用内容",
          searchPlaceholder: "搜索片段名称",
          onSearchChange: (value) => {
            setSearch(value);
          },
          hasActiveFilters: hasFilter,
          onReset: resetFilters,
          filters: [
            {
              id: "snippet-usage-filter",
              label: "引用情况过滤",
              value: usageFilter,
              onChange: (value) => {
                setUsageFilter(value as typeof usageFilter);
                setCursorStack([null]);
                setPageIndex(0);
              },
              options: [
                { value: "all", label: "全部引用情况" },
                { value: "referenced", label: "被引用" },
                { value: "unreferenced", label: "未被引用" },
              ],
            },
          ],
        }}
      >
        <Section ariaLabel="复用内容列表" variant="flush">
          <DataTable
            columns={columns}
            rows={snippets}
            getRowKey={(snippet) => snippet.snippetId}
            ariaLabel="复用内容表格"
            minWidthClassName="min-w-[720px]"
            pagination={pagination}
            loading={loading}
            loadingLabel="正在加载复用内容…"
            error={error}
            onRetry={() => void loadSnippets()}
            filtered={hasFilter}
            emptyTitle="尚无复用内容"
            noResultsTitle="没有匹配的复用内容"
            onResetFilters={resetFilters}
            emptyAction={
              canWrite
                ? {
                    label: "新建复用内容",
                    onClick: () => setCreateOpen(true),
                  }
                : undefined
            }
          />
        </Section>
        {canWrite && createOpen && !error && (
          <CreateSnippetModal
            onClose={() => setCreateOpen(false)}
            onCreate={handleCreate}
          />
        )}
      </ListPage>
      {previewDialog}
    </div>
  );
};
