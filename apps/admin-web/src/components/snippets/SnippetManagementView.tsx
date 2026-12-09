import React, { useState, useEffect } from "react";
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
  FixtureSnippetService,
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
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  FixtureAssetService,
  HttpAssetService,
} from "../../services/assetService.ts";
import {
  createImageDisplayRef,
  createAttachmentDisplayRef,
} from "@docfabric/kdoc-editor/core";
import { SnippetBodyPreview } from "./SnippetBodyPreview.tsx";
import { CreateSnippetModal } from "./CreateSnippetModal.tsx";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";

const DISPLAY_LOCALE = "zh-CN";
/** 「内容构成」列最多直接显示的块类型数，其余折叠为 +N（悬停看全部）。 */
const CONTENT_KIND_LIMIT = 3;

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
        ? new FixtureSnippetService()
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
        : new FixtureAssetService(),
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
  const [states, setStates] = useState<Record<string, SnippetDisplayState>>({});
  const [refCounts, setRefCounts] = useState<Record<string, number>>({});
  const listSeq = React.useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] =
    useState<NonNullable<SnippetQueryOptions["status"]>>("all");
  const [usageFilter, setUsageFilter] = useState<
    "all" | "referenced" | "unreferenced"
  >("all");
  const [page, setPage] = useState(1);
  const pageSize = 6;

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

  const loadSnippets = React.useCallback(async () => {
    const seq = ++listSeq.current;
    setLoading(true);
    setError(null);
    try {
      const available: CoreSnippet[] = [];
      let cursor: string | undefined;
      do {
        const page = await service.listSnippets(currentProject.id, {
          search: search.trim() || undefined,
          ...(service.capabilities.queryFilters
            ? { status: statusFilter, usage: usageFilter }
            : {}),
          limit: 100,
          cursor,
        });
        if (seq !== listSeq.current) return;
        available.push(...page.items);
        cursor = page.nextCursor || undefined;
      } while (cursor);
      const nextStates: Record<string, SnippetDisplayState> = {};
      const counts: Record<string, number> = {};
      // Limit concurrent per-identity reads while resolving filters over the
      // complete authorized list. A failed reference read is an unknown count.
      for (let offset = 0; offset < available.length; offset += 12) {
        await Promise.all(
          available.slice(offset, offset + 12).map(async (snippet) => {
            const id = snippet.snippetId;
            const [state, refs] = await Promise.allSettled([
              service.getSnippetDisplayState(id, DISPLAY_LOCALE),
              service.listSnippetReferences(id),
            ]);
            nextStates[id] =
              state.status === "fulfilled"
                ? state.value
                : {
                    lifecycle: snippet.lifecycle,
                    approvedRevision: null,
                    latestApprovedRevision: null,
                    draftDirty: false,
                    contentKinds: [],
                    stateUnavailable: true,
                  };
            counts[id] =
              refs.status === "fulfilled"
                ? new Set(refs.value.map((ref) => ref.documentId)).size
                : -1;
          }),
        );
        if (seq !== listSeq.current) return;
      }
      const items = service.capabilities.queryFilters
        ? available
        : available.filter((snippet) => {
            const state = nextStates[snippet.snippetId];
            const count = counts[snippet.snippetId];
            const matchesStatus =
              statusFilter === "all" ||
              (statusFilter === "archived" && state.lifecycle === "archived") ||
              (state.lifecycle !== "archived" &&
                !state.stateUnavailable &&
                (statusFilter === "approved"
                  ? state.approvedRevision !== null && !state.draftDirty
                  : statusFilter === "draft" &&
                    (state.approvedRevision === null || state.draftDirty)));
            const matchesUsage =
              usageFilter === "all" ||
              (usageFilter === "referenced" ? count > 0 : count === 0);
            return matchesStatus && matchesUsage;
          });
      setStates(nextStates);
      setRefCounts(counts);
      setSnippets(items);
      // 不在当前结果集里的预览目标直接关闭；不自动选中任何行。
      setPreviewSnippetId((prev) =>
        prev && items.some((i) => i.snippetId === prev) ? prev : null,
      );
    } catch (e) {
      if (seq !== listSeq.current) return;
      setSnippets([]);
      setStates({});
      setRefCounts({});
      setPreviewSnippetId(null);
      setError(viewErrorFrom(e));
    } finally {
      if (seq === listSeq.current) setLoading(false);
    }
  }, [currentProject.id, search, statusFilter, usageFilter, service]);

  useEffect(() => {
    void loadSnippets();
    return () => {
      listSeq.current++;
    };
  }, [loadSnippets]);

  const previewSnippet = snippets.find(
    (snippet) => snippet.snippetId === previewSnippetId,
  );
  const previewState = previewSnippet
    ? states[previewSnippet.snippetId]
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
            .getSnippetDraft(id, DISPLAY_LOCALE)
            .then((entry) => entry.value.body)
        : service
            .getSnippetRevision(id, DISPLAY_LOCALE, previewRevision)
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
        if (active) setReferences({ id, items });
      })
      .catch(() => {
        if (active) setReferences({ id, items: null });
      });
    return () => {
      active = false;
    };
  }, [previewSnippetId, previewAvailable, previewRevision, service]);

  const previewBody =
    preview?.id === previewSnippetId && preview?.revision === previewRevision
      ? preview?.body
      : undefined;
  const previewRefs =
    references?.id === previewSnippetId ? references?.items : undefined;
  const stats = {
    total: snippets.length,
    approved: snippets.filter(
      (s) =>
        !states[s.snippetId]?.stateUnavailable &&
        states[s.snippetId]?.lifecycle !== "archived" &&
        states[s.snippetId]?.approvedRevision !== null &&
        !states[s.snippetId]?.draftDirty,
    ).length,
    draft: snippets.filter(
      (s) =>
        !states[s.snippetId]?.stateUnavailable &&
        states[s.snippetId]?.lifecycle !== "archived" &&
        (states[s.snippetId]?.approvedRevision === null ||
          states[s.snippetId]?.draftDirty),
    ).length,
    archived: snippets.filter(
      (s) => states[s.snippetId]?.lifecycle === "archived",
    ).length,
  };

  const totalPages = Math.max(1, Math.ceil(snippets.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const currentSnippets = snippets.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );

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
    window.location.hash = `/project/${currentProject.name.toLowerCase()}/documents?documentId=${documentId}`;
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
                {DISPLAY_LOCALE}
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
                  {previewRefs ? "暂无被引用位置" : "被引用位置未提供"}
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
    setStatusFilter("all");
    setUsageFilter("all");
    setPage(1);
  };
  const columns: DataTableColumn<CoreSnippet>[] = [
    {
      id: "name",
      header: "复用内容名称",
      cell: (snippet) => (
        <div className="min-w-48 max-w-80">
          {onOpenEditor ? (
            <Button
              variant="link"
              title="在编辑器中打开"
              onClick={() => onOpenEditor(snippet.snippetId)}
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
        const state = states[snippet.snippetId];
        const kinds = state?.contentKinds ?? [];
        if (!kinds.length)
          return (
            <span className="text-muted-foreground">
              {state?.stateUnavailable ? "未提供" : "—"}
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
      cell: (snippet) => <StatusChip state={states[snippet.snippetId]} />,
    },
    {
      id: "usage",
      header: "被引用处",
      cell: (snippet) => {
        const count = refCounts[snippet.snippetId];
        return count < 0
          ? "引用未提供"
          : count > 0
            ? `${count} 篇文档`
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
  ];
  const pagination = {
    itemCount: currentSnippets.length,
    total: snippets.length,
    pageNumber: currentPage,
    pageSize,
    prevDisabled: currentPage <= 1,
    nextDisabled: currentPage >= totalPages,
    onPrev: () => setPage(currentPage - 1),
    onNext: () => setPage(currentPage + 1),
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
          currentProject.status === "archived"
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
            setPage(1);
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
            setPage(1);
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
                setPage(1);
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
            rows={currentSnippets}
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
