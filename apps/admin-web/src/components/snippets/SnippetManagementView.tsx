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
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@docfabric/ui";
import {
  CopyableId,
  DataTable,
  FilterToolbar,
  ListPage,
  PaginationBar,
  Section,
  StatusBadge,
  formatTruncatedId,
  type DataTableColumn,
} from "../patterns/index.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { SnippetBodyPreview } from "./SnippetBodyPreview.tsx";
import { CreateSnippetModal } from "./CreateSnippetModal.tsx";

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
  initialSelectedSnippetId?: string;
  onOpenEditor?: (snippetId: string, locale?: string) => void;
  onOpenDocument?: (documentId: string) => void;
  /** ?demo=fixture keeps the T010 offline journey; default is real Core. */
  demo?: boolean;
}

export const SnippetManagementView: React.FC<SnippetManagementViewProps> = ({
  currentProject,
  snippetService,
  initialSelectedSnippetId,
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
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [page, setPage] = useState(1);
  const pageSize = 6;

  const [selectedSnippetId, setSelectedSnippetId] = useState<string | null>(
    initialSelectedSnippetId ?? null,
  );
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [showInlineInspector, setShowInlineInspector] = useState(
    () => window.matchMedia("(min-width: 1280px)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1280px)");
    const onResize = () => {
      setShowInlineInspector(media.matches);
      setInspectorOpen(false);
    };
    media.addEventListener("change", onResize);
    return () => media.removeEventListener("change", onResize);
  }, []);
  const selectSnippet = (snippetId: string) => {
    setSelectedSnippetId(snippetId);
    if (!showInlineInspector) setInspectorOpen(true);
  };
  const [preview, setPreview] = useState<{
    id: string;
    revision: number | null;
    body: SnippetBody;
  }>();
  const [references, setReferences] = useState<{
    id: string;
    items: CoreSnippetReference[] | null;
  }>();
  const inspectorFocus = useDialogFocus();
  const [referencesExpanded, setReferencesExpanded] = useState(false);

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
      setSelectedSnippetId((prev) => {
        if (prev && items.some((i) => i.snippetId === prev)) return prev;
        return items[0]?.snippetId ?? null;
      });
    } catch (e) {
      if (seq !== listSeq.current) return;
      setSnippets([]);
      setStates({});
      setRefCounts({});
      setSelectedSnippetId(null);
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

  const selectedSnippet =
    !loading && !error
      ? snippets.find((snippet) => snippet.snippetId === selectedSnippetId)
      : undefined;
  const selectedId = selectedSnippet?.snippetId;
  const selectedState = selectedId ? states[selectedId] : undefined;
  const revision =
    selectedState && !selectedState.draftDirty
      ? selectedState.approvedRevision
      : null;
  const drawerOpen = !showInlineInspector && inspectorOpen && !!selectedSnippet;
  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    setPreview(undefined);
    setReferences(undefined);
    setReferencesExpanded(false);
    const body =
      revision === null
        ? service
            .getSnippetDraft(selectedId, DISPLAY_LOCALE)
            .then((entry) => entry.value.body)
        : service
            .getSnippetRevision(selectedId, DISPLAY_LOCALE, revision)
            .then((entry) => entry?.body);
    void body
      .then((value) => {
        if (active && value)
          setPreview({ id: selectedId, revision, body: value });
      })
      .catch(() => {});
    void service
      .listSnippetReferences(selectedId)
      .then((items) => {
        if (active) setReferences({ id: selectedId, items });
      })
      .catch(() => {
        if (active) setReferences({ id: selectedId, items: null });
      });
    return () => {
      active = false;
    };
  }, [selectedId, revision, service]);

  const selectedBody =
    preview?.id === selectedId && preview?.revision === revision
      ? preview?.body
      : undefined;
  const selectedRefs =
    references?.id === selectedId ? references?.items : undefined;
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
    if (!active.current) return;
    setCreateOpen(false);
    setSelectedSnippetId(created.snippetId);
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

  const inspector =
    !selectedSnippet || !selectedState ? (
      <div className="p-8 text-center text-xs text-[var(--console-muted)]">
        在左侧选择一个片段以查看详情与被引用位置
      </div>
    ) : (
      <div className="p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">
            <ConsoleIcon name="token" size={18} className="text-primary" />
            片段详情与内容预览
          </h2>
          <StatusChip state={selectedState} />
        </div>

        {/* Content preview from exact body */}
        <div className="border border-[var(--console-line)] rounded-lg overflow-hidden">
          <div className="px-3 py-2 bg-[var(--console-canvas)] border-b border-[var(--console-line)] flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--console-secondary)]">
              {selectedState.approvedRevision !== null &&
              !selectedState.draftDirty
                ? `实时内容渲染 (不可变修订 #${selectedState.approvedRevision})`
                : selectedState.approvedRevision !== null
                  ? `工作副本预览 (基于修订 #${selectedState.approvedRevision} 编辑中)`
                  : "工作副本预览 (尚无已批准修订)"}
            </span>
            <span className="text-[10px] text-[var(--console-muted)]">
              {DISPLAY_LOCALE}
            </span>
          </div>
          <div className="p-3">
            {selectedBody ? (
              <SnippetBodyPreview body={selectedBody} />
            ) : (
              <div className="text-xs text-[var(--console-muted)] italic">
                该语言的预览当前不可用
              </div>
            )}
          </div>
        </div>

        <p className="text-[11px] text-[var(--console-secondary)] leading-relaxed bg-[var(--console-canvas)] border border-[var(--console-line)] rounded-lg px-3 py-2">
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
            <span className="text-[11px] font-semibold text-[var(--console-muted)]">
              被引用位置（
              {selectedRefs
                ? `${new Set(selectedRefs.map((r) => r.documentId)).size} 篇文档`
                : "数量未提供"}
              ）
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={!selectedRefs?.length}
              onClick={() => setReferencesExpanded(!referencesExpanded)}
            >
              {referencesExpanded ? "全部收起" : "全部展开"}
            </Button>
          </div>
          <div className="space-y-1.5">
            {!selectedRefs?.length ? (
              <div className="text-xs text-[var(--console-muted)] italic border border-dashed border-[var(--console-line)] rounded-lg p-3 text-center">
                {selectedRefs ? "暂无被引用位置" : "被引用位置未提供"}
              </div>
            ) : (
              (referencesExpanded
                ? selectedRefs
                : selectedRefs.slice(0, 4)
              ).map((ref) => {
                const upgrade = snippetUpgradeState(ref, selectedState);
                const title =
                  ref.documentTitle?.trim() ||
                  (contractMode ? null : resolveDocumentTitle(ref.documentId));
                const excerpt = ref.blockExcerpt?.trim() || "";
                return (
                  <div
                    key={`${ref.documentId}-${ref.locale}-${ref.source}-${ref.revision ?? "draft"}-${ref.blockId}`}
                    className={`p-2.5 rounded-lg border text-xs ${
                      upgrade.state === "upgradable"
                        ? "border-border bg-muted"
                        : "border-[var(--console-line)] bg-[var(--console-canvas)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--console-ink)] truncate">
                        {title ?? formatTruncatedId(ref.documentId)}
                      </span>
                      {upgrade.state === "frozen" && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--console-hover)] text-[var(--console-secondary)] border border-[var(--console-line)] flex-shrink-0">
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
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--console-hover)] text-[var(--console-muted)] border border-[var(--console-line)] flex-shrink-0">
                          无已批准修订
                        </span>
                      )}
                    </div>
                    {excerpt && (
                      <div className="text-xs text-[var(--console-secondary)] mt-1 truncate">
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

        <div className="space-y-2 pt-1">
          <Button
            type="button"
            onClick={() => onOpenEditor?.(selectedSnippet.snippetId)}
            className="w-full"
          >
            <ConsoleIcon name="edit" size={16} />
            在编辑器中打开
          </Button>
          <Button
            type="button"
            onClick={() => onOpenEditor?.(selectedSnippet.snippetId)}
            variant="outline"
            className="w-full"
          >
            <ConsoleIcon name="history" size={16} />
            查看修订历史
          </Button>
        </div>
      </div>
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
              onClick={(event) => {
                // 行点击只选中预览；名称是直达编辑器的入口。
                event.stopPropagation();
                onOpenEditor(snippet.snippetId);
              }}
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
      <ListPage
        header={{
          title: "复用内容",
          description: `管理 ${currentProject.name} 项目内跨文档复用的内容片段。`,
          actions: (
            <>
              <Button variant="outline" disabled title="片段导入暂未开放">
                <ConsoleIcon name="download" size={16} />
                导入片段
              </Button>
              {canWrite && !error && (
                <Button onClick={() => setCreateOpen(true)}>
                  <ConsoleIcon name="add" size={16} />
                  新建复用内容
                </Button>
              )}
            </>
          ),
        }}
        banners={
          currentProject.status === "archived" && (
            <Alert>
              <AlertDescription>项目已归档，只读。</AlertDescription>
            </Alert>
          )
        }
        summary={
          !loading &&
          !error && (
            <Section
              ariaLabel="复用内容编校统计"
              contentClassName="flex flex-wrap gap-2 tabular-nums"
            >
              <StatusBadge>全部片段 {stats.total}</StatusBadge>
              <StatusBadge tone="success">已批准 {stats.approved}</StatusBadge>
              <StatusBadge tone="warning">草稿 {stats.draft}</StatusBadge>
              <StatusBadge>已归档 {stats.archived}</StatusBadge>
            </Section>
          )
        }
        toolbar={
          <FilterToolbar
            searchValue={search}
            searchAriaLabel="搜索复用内容"
            searchPlaceholder="搜索片段名称"
            onSearchChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            hasActiveFilters={hasFilter}
            onReset={resetFilters}
            filters={[
              {
                id: "snippet-status-filter",
                label: "编校状态过滤",
                value: statusFilter,
                onChange: (value) => {
                  setStatusFilter(value as typeof statusFilter);
                  setPage(1);
                },
                options: [
                  { value: "all", label: "全部状态" },
                  { value: "approved", label: "已批准" },
                  { value: "draft", label: "草稿" },
                  { value: "archived", label: "已归档" },
                ],
              },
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
            ]}
            extraFilters={
              <div className="flex gap-1" role="group" aria-label="视图切换">
                <Button
                  size="icon-sm"
                  variant={viewMode === "list" ? "secondary" : "ghost"}
                  aria-label="列表视图"
                  aria-pressed={viewMode === "list"}
                  onClick={() => setViewMode("list")}
                >
                  <ConsoleIcon name="format_list_bulleted" size={16} />
                </Button>
                <Button
                  size="icon-sm"
                  variant={viewMode === "grid" ? "secondary" : "ghost"}
                  aria-label="网格视图"
                  aria-pressed={viewMode === "grid"}
                  onClick={() => setViewMode("grid")}
                >
                  <ConsoleIcon name="grid_view" size={16} />
                </Button>
              </div>
            }
          />
        }
      >
        <Section ariaLabel="复用内容列表" variant="flush">
          {viewMode === "list" ||
          loading ||
          error ||
          !currentSnippets.length ? (
            <DataTable
              columns={columns}
              rows={currentSnippets}
              getRowKey={(snippet) => snippet.snippetId}
              getRowProps={(snippet) => ({
                "data-state":
                  snippet.snippetId === selectedSnippetId
                    ? "selected"
                    : undefined,
                // 名称链接自行处理；行其余区域点击 = 选中并在检查器预览。
                onClick: () => selectSnippet(snippet.snippetId),
              })}
              ariaLabel="复用内容表格"
              minWidthClassName="min-w-[640px]"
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
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 2xl:grid-cols-3">
                {currentSnippets.map((snippet) => (
                  <Button
                    key={snippet.snippetId}
                    variant="outline"
                    title={onOpenEditor ? "在编辑器中打开" : "预览此复用内容"}
                    data-state={
                      selectedSnippetId === snippet.snippetId
                        ? "selected"
                        : undefined
                    }
                    onClick={() =>
                      onOpenEditor
                        ? onOpenEditor(snippet.snippetId)
                        : selectSnippet(snippet.snippetId)
                    }
                    className="group h-auto min-w-0 flex-col items-start gap-2 p-3 whitespace-normal data-[state=selected]:bg-muted"
                  >
                    <span className="text-left text-primary underline-offset-4 group-hover:underline [overflow-wrap:anywhere]">
                      {snippet.name}
                    </span>
                    <StatusChip state={states[snippet.snippetId]} />
                  </Button>
                ))}
              </div>
              <PaginationBar {...pagination} />
            </>
          )}
        </Section>
        {canWrite && createOpen && !error && (
          <CreateSnippetModal
            onClose={() => setCreateOpen(false)}
            onCreate={handleCreate}
          />
        )}
      </ListPage>
      {showInlineInspector ? (
        <aside className="console-inspector" aria-label="片段详情与内容预览">
          {inspector}
        </aside>
      ) : (
        <Sheet open={drawerOpen} onOpenChange={setInspectorOpen}>
          <SheetContent
            {...inspectorFocus}
            className="w-full overflow-y-auto sm:max-w-sm"
          >
            <SheetHeader>
              <SheetTitle>片段详情</SheetTitle>
              <SheetDescription className="sr-only">
                查看正文与被引用位置
              </SheetDescription>
            </SheetHeader>
            {inspector}
          </SheetContent>
        </Sheet>
      )}
    </div>
  );
};
