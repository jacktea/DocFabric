import React, { useState, useEffect } from "react";
import type { Project } from "../../types.ts";
import { FIXTURE_DOCUMENTS } from "../../fixtures/mockData.ts";
import type {
  CoreSnippet,
  CoreSnippetDraft,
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
  ViewEmptyState,
  ViewErrorState,
  ViewNoResults,
  ViewSkeleton,
} from "../common/ListStates.tsx";
import {
  errorStatus,
  viewErrorFrom,
  type ViewError,
} from "../common/listStates.ts";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { SnippetBodyPreview } from "./SnippetBodyPreview.tsx";
import { CreateSnippetModal } from "./CreateSnippetModal.tsx";
import { Icon } from "../common/Icon.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";

const DISPLAY_LOCALE = "zh-CN";

const resolveDocumentTitle = (documentId: string): string | null =>
  FIXTURE_DOCUMENTS.find((d) => d.id === documentId)?.title ?? null;

export const StatusChip: React.FC<{
  state: SnippetDisplayState;
  size?: "sm" | "xs";
}> = ({ state, size = "xs" }) => {
  const pad =
    size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-1.5 py-0.5 text-[10px]";
  if (state.stateUnavailable)
    return (
      <span
        className={`inline-flex items-center gap-1 rounded font-medium bg-slate-50 text-slate-500 border border-slate-200 ${pad}`}
      >
        状态未提供
      </span>
    );
  if (state.lifecycle === "archived")
    return (
      <span
        className={`inline-flex items-center gap-1 rounded font-medium bg-slate-100 text-slate-600 border border-slate-200 ${pad}`}
      >
        已归档
      </span>
    );
  if (state.approvedRevision === null)
    return (
      <span
        className={`inline-flex items-center gap-1 rounded font-medium bg-amber-50 text-amber-700 border border-amber-200 ${pad}`}
      >
        ● 草稿（未批准）
      </span>
    );
  if (state.draftDirty)
    return (
      <span
        className={`inline-flex items-center gap-1 rounded font-medium bg-amber-50 text-amber-700 border border-amber-200 ${pad}`}
      >
        ● 草稿 · 基于修订 #{state.approvedRevision}
      </span>
    );
  return (
    <span
      className={`inline-flex items-center gap-1 rounded font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 ${pad}`}
    >
      ● 已批准 · 修订 #{state.approvedRevision}
    </span>
  );
};

interface SnippetManagementViewProps {
  currentProject: Project;
  snippetService?: SnippetService;
  initialSelectedSnippetId?: string;
  onOpenEditor?: (snippetId: string) => void;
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
  const [service, setService] = useState<SnippetService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  const contractMode = !service.demo;

  const [snippets, setSnippets] = useState<CoreSnippet[]>([]);
  const [states, setStates] = useState<Record<string, SnippetDisplayState>>({});
  const [refCounts, setRefCounts] = useState<Record<string, number>>({});
  const [totalCount, setTotalCount] = useState(0);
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
  const closeInspector = () => setInspectorOpen(false);
  const selectSnippet = (snippetId: string) => {
    setSelectedSnippetId(snippetId);
    if (!showInlineInspector) setInspectorOpen(true);
  };
  const [selectedDraft, setSelectedDraft] = useState<CoreSnippetDraft | null>(
    null,
  );
  const [references, setReferences] = useState<CoreSnippetReference[]>([]);
  const [referencesExpanded, setReferencesExpanded] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const loadSnippets = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await service.listSnippets(currentProject.id, {
        search: search.trim() || undefined,
        ...(service.capabilities.queryFilters
          ? { status: statusFilter, usage: usageFilter }
          : {}),
        limit: 100,
      });
      const nextStates: Record<string, SnippetDisplayState> = {};
      await Promise.all(
        res.items.map(async (s) => {
          try {
            nextStates[s.snippetId] = await service.getSnippetDisplayState(
              s.snippetId,
              DISPLAY_LOCALE,
            );
          } catch {
            nextStates[s.snippetId] = {
              lifecycle: s.lifecycle,
              approvedRevision: null,
              latestApprovedRevision: null,
              draftDirty: false,
              typeLabel: "未提供",
              stateUnavailable: true,
            };
          }
        }),
      );
      setStates(nextStates);
      const counts: Record<string, number> = {};
      const countsUnavailable: Record<string, boolean> = {};
      await Promise.all(
        res.items.map(async (s) => {
          try {
            const refs = await service.listSnippetReferences(s.snippetId);
            counts[s.snippetId] = new Set(refs.map((r) => r.documentId)).size;
          } catch {
            // -1 marks "unavailable" rather than a false zero.
            counts[s.snippetId] = -1;
            countsUnavailable[s.snippetId] = true;
          }
        }),
      );
      setRefCounts(counts);
      // No status/usage query parameters exist in the contract: derive the
      // two filters over the loaded authorized page instead of claiming the
      // server filtered them.
      let items = res.items;
      if (!service.capabilities.queryFilters) {
        items = items.filter((s) => {
          const st = nextStates[s.snippetId];
          if (statusFilter === "approved")
            return (
              st.lifecycle !== "archived" &&
              st.approvedRevision !== null &&
              !st.draftDirty
            );
          if (statusFilter === "draft")
            return (
              st.lifecycle !== "archived" &&
              (st.approvedRevision === null || st.draftDirty)
            );
          if (statusFilter === "archived") return st.lifecycle === "archived";
          if (usageFilter === "referenced")
            return (
              !countsUnavailable[s.snippetId] && (counts[s.snippetId] ?? 0) > 0
            );
          if (usageFilter === "unreferenced")
            return (
              !countsUnavailable[s.snippetId] &&
              (counts[s.snippetId] ?? 0) === 0
            );
          return true;
        });
      }
      setSnippets(items);
      setTotalCount(items.length);
      setSelectedSnippetId((prev) => {
        if (prev && items.some((i) => i.snippetId === prev)) return prev;
        return items[0]?.snippetId ?? null;
      });
    } catch (e) {
      setError(viewErrorFrom(e));
    } finally {
      setLoading(false);
    }
  }, [currentProject.id, search, statusFilter, usageFilter, service]);

  useEffect(() => {
    loadSnippets();
  }, [loadSnippets]);

  // Load selected snippet's draft + references (reverse lookup)
  useEffect(() => {
    if (!selectedSnippetId) {
      setSelectedDraft(null);
      setReferences([]);
      return;
    }
    let active = true;
    service
      .getSnippetDraft(selectedSnippetId, DISPLAY_LOCALE)
      .then((t) => {
        if (active) setSelectedDraft(t.value);
      })
      .catch(() => {
        if (active) setSelectedDraft(null);
      });
    service
      .listSnippetReferences(selectedSnippetId)
      .then((refs) => {
        if (active) setReferences(refs);
      })
      .catch(() => {
        if (active) setReferences([]);
      });
    return () => {
      active = false;
    };
  }, [selectedSnippetId, service]);

  const selectedSnippet = snippets.find(
    (s) => s.snippetId === selectedSnippetId,
  );
  const selectedState = selectedSnippetId
    ? states[selectedSnippetId]
    : undefined;
  const drawerOpen = !showInlineInspector && inspectorOpen && !!selectedSnippet;
  const inspectorRef = useDialogAccessibility({
    active: drawerOpen,
    onClose: closeInspector,
  });

  const stats = {
    total: totalCount,
    approved: snippets.filter(
      (s) =>
        states[s.snippetId]?.lifecycle !== "archived" &&
        states[s.snippetId]?.approvedRevision !== null &&
        !states[s.snippetId]?.draftDirty,
    ).length,
    draft: snippets.filter(
      (s) =>
        states[s.snippetId]?.lifecycle !== "archived" &&
        (states[s.snippetId]?.approvedRevision === null ||
          states[s.snippetId]?.draftDirty),
    ).length,
    archived: snippets.filter(
      (s) => states[s.snippetId]?.lifecycle === "archived",
    ).length,
  };

  const totalPages = Math.max(1, Math.ceil(snippets.length / pageSize));
  const currentSnippets = snippets.slice(
    (page - 1) * pageSize,
    page * pageSize,
  );

  const handleCreate = async (
    input: Parameters<SnippetService["createSnippet"]>[1],
  ) => {
    try {
      const created = await service.createSnippet(currentProject.id, input);
      setCreateOpen(false);
      setFeedbackMsg(
        `复用内容「${created.name}」已创建；工作副本已就绪，尚未生成任何已批准修订`,
      );
      setTimeout(() => setFeedbackMsg(null), 4000);
      await loadSnippets();
      setSelectedSnippetId(created.snippetId);
      onOpenEditor?.(created.snippetId);
    } catch (err) {
      setError(viewErrorFrom(err));
    }
  };

  const openDocumentEditor = (documentId: string) => {
    if (onOpenDocument) {
      onOpenDocument(documentId);
      return;
    }
    window.location.hash = `/project/${currentProject.name.toLowerCase()}/documents?documentId=${documentId}`;
  };

  return (
    <div className="console-management flex flex-1 h-full overflow-hidden">
      {/* Center Main Canvas */}
      <main className="flex-1 flex flex-col bg-white overflow-hidden min-w-0 border-r border-slate-200">
        <div className="px-4 pt-4 pb-3 sm:px-6 sm:pt-6 border-b border-slate-200 flex-shrink-0 bg-white">
          <div className="console-management-header mb-4">
            <div>
              <div className="flex flex-wrap items-baseline gap-2">
                <h1 className="console-page-title break-words">复用内容</h1>
                <span className="console-count">
                  {service.capabilities.totalCount
                    ? `${totalCount} 个片段`
                    : `已载入 ${snippets.length} 项（契约未提供总数）`}
                </span>
              </div>
              <p className="console-management-copy">
                管理 {currentProject.name}{" "}
                项目内跨文档共享的结构化内容片段与合规条款；不可变已批准修订供站点稳定解析。
              </p>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <button
                type="button"
                disabled
                title="片段导入为后续开放能力，当前仅保留入口"
                className="console-button"
              >
                <span className="material-symbols-outlined text-[16px]">
                  download
                </span>
                <span>导入片段</span>
              </button>
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="console-button console-button-primary"
              >
                <span
                  aria-hidden="true"
                  className="material-symbols-outlined text-[16px]"
                >
                  add
                </span>
                <span>新建复用内容</span>
              </button>
            </div>
          </div>

          {/* Stats bar */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-y border-slate-200 py-2">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-semibold text-slate-700">
                全部片段: {stats.total}
              </span>
              <span className="text-emerald-700">
                ● 已批准: {stats.approved}
              </span>
              <span className="text-amber-800">● 草稿: {stats.draft}</span>
              <span className="text-slate-500">● 已归档: {stats.archived}</span>
            </div>
            <div className="text-xs text-slate-500 flex items-center gap-2">
              <span className="material-symbols-outlined text-[14px] text-slate-400">
                info
              </span>
              草稿改动仅保存在工作副本；消费者按精确已批准修订解析，绝不静默升级。
            </div>
          </div>

          {/* Filter & Search Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
            <div className="relative flex-1 min-w-40 max-w-md">
              <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-[16px]">
                search
              </span>
              <input
                type="text"
                aria-label="搜索复用内容"
                className="console-input w-full pl-8"
                placeholder="搜索片段名称或内容关键字..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
              />
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <select
                aria-label="编校状态过滤"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as typeof statusFilter);
                  setPage(1);
                }}
                className="console-input"
              >
                <option value="all">编校状态 (全部)</option>
                <option value="approved">已批准</option>
                <option value="draft">草稿</option>
                <option value="archived">已归档</option>
              </select>
              <select
                aria-label="引用情况过滤"
                value={usageFilter}
                onChange={(e) => {
                  setUsageFilter(e.target.value as typeof usageFilter);
                  setPage(1);
                }}
                className="console-input"
              >
                <option value="all">引用情况 (全部)</option>
                <option value="referenced">被引用</option>
                <option value="unreferenced">未被引用</option>
              </select>
              <div className="flex items-center border border-slate-200 rounded-md p-0.5 bg-slate-100 ml-1">
                <button
                  type="button"
                  onClick={() => setViewMode("list")}
                  className={`h-6 px-2 rounded text-xs flex items-center gap-1 ${
                    viewMode === "list"
                      ? "bg-white text-indigo-700 font-semibold shadow-xs"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                  aria-label="列表视图"
                >
                  <span className="material-symbols-outlined text-[15px]">
                    format_list_bulleted
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("grid")}
                  className={`h-6 px-2 rounded text-xs flex items-center gap-1 ${
                    viewMode === "grid"
                      ? "bg-white text-indigo-700 font-semibold shadow-xs"
                      : "text-slate-500 hover:text-slate-900"
                  }`}
                  aria-label="网格视图"
                >
                  <span className="material-symbols-outlined text-[15px]">
                    grid_view
                  </span>
                </button>
              </div>
            </div>
          </div>
          <div className="text-right text-[10px] text-slate-400 pt-1.5">
            显示 {snippets.length === 0 ? 0 : (page - 1) * pageSize + 1}-
            {Math.min(page * pageSize, snippets.length)} / 共 {totalCount} 条
          </div>
        </div>

        {/* Feedback / error banners */}
        {feedbackMsg && (
          <div className="mx-6 mt-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-3 py-2">
            {feedbackMsg}
          </div>
        )}
        {error && snippets.length > 0 && (
          <div
            role="alert"
            className="mx-6 mt-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md px-3 py-2 flex items-center justify-between"
          >
            <span>{error.message}</span>
            <div className="flex items-center gap-3">
              {(errorStatus(error.err) === 401 ||
                errorStatus(error.err) === 403) && (
                <button
                  type="button"
                  className="underline hover:no-underline"
                  onClick={() => (window.location.hash = "#/login")}
                >
                  重新登录
                </button>
              )}
              <button
                type="button"
                className="underline hover:no-underline"
                onClick={() => void loadSnippets()}
              >
                重试
              </button>
            </div>
          </div>
        )}
        {loading ? (
          <ViewSkeleton variant="compact" label="正在加载复用内容…" />
        ) : error && snippets.length === 0 ? (
          <ViewErrorState
            error={error}
            title="无法加载复用内容库"
            onRetry={() => void loadSnippets()}
            secondary={{
              label: "重新登录",
              onClick: () => (window.location.hash = "#/login"),
            }}
          />
        ) : snippets.length === 0 ? (
          search || statusFilter !== "all" || usageFilter !== "all" ? (
            <ViewNoResults
              title="没有匹配的复用内容"
              hint="请调整搜索关键字或过滤器"
              onReset={() => {
                setSearch("");
                setStatusFilter("all");
                setUsageFilter("all");
              }}
            />
          ) : (
            <ViewEmptyState
              icon="token"
              title="尚无复用内容"
              hint="新建第一个跨文档共享的内容片段"
            />
          )
        ) : viewMode === "list" ? (
          <div
            className="console-management-table flex-1 overflow-auto"
            role="region"
            aria-label="复用内容表格"
            tabIndex={0}
          >
            <table className="w-full min-w-[640px] text-xs">
              <thead className="text-slate-400 bg-slate-50/80 sticky top-0">
                <tr className="text-left">
                  <th className="px-6 py-2.5 font-medium">复用内容名称</th>
                  <th className="px-3 py-2.5 font-medium">类型</th>
                  <th className="px-3 py-2.5 font-medium">编校状态</th>
                  <th className="px-3 py-2.5 font-medium">被引用处</th>
                </tr>
              </thead>
              <tbody>
                {currentSnippets.map((snippet) => {
                  const state = states[snippet.snippetId];
                  const active = snippet.snippetId === selectedSnippetId;
                  return (
                    <tr
                      key={snippet.snippetId}
                      tabIndex={0}
                      aria-selected={active}
                      className={`border-t border-slate-100 cursor-pointer transition-colors hover:bg-slate-50 ${
                        active
                          ? "bg-indigo-50/40 border-l-2 border-l-indigo-600"
                          : ""
                      }`}
                      onClick={() => selectSnippet(snippet.snippetId)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          selectSnippet(snippet.snippetId);
                        }
                      }}
                    >
                      <td className="px-6 py-3">
                        <div className="flex items-center gap-2">
                          <span className="material-symbols-outlined text-[16px] text-slate-400">
                            token
                          </span>
                          <div>
                            <div className="font-semibold text-slate-800">
                              {snippet.name}
                            </div>
                            <div className="font-mono text-[10px] text-slate-400">
                              {snippet.snippetId}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-slate-600">
                        {state?.typeLabel ?? "—"}
                      </td>
                      <td className="px-3 py-3">
                        {state ? <StatusChip state={state} /> : "—"}
                      </td>
                      <td className="px-3 py-3 text-slate-600">
                        {(refCounts[snippet.snippetId] ?? 0) < 0 ? (
                          <span className="text-slate-400 italic">
                            引用未提供
                          </span>
                        ) : (refCounts[snippet.snippetId] ?? 0) > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <span className="material-symbols-outlined text-[14px] text-indigo-500">
                              link
                            </span>
                            {refCounts[snippet.snippetId]} 篇文档
                          </span>
                        ) : (
                          <span className="text-slate-400 italic">
                            未被引用
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="flex-1 overflow-auto p-4 grid grid-cols-1 sm:grid-cols-2 2xl:grid-cols-3 gap-3 content-start">
            {currentSnippets.map((snippet) => {
              const state = states[snippet.snippetId];
              const active = snippet.snippetId === selectedSnippetId;
              return (
                <button
                  type="button"
                  key={snippet.snippetId}
                  aria-pressed={active}
                  onClick={() => selectSnippet(snippet.snippetId)}
                  className={`text-left p-3 rounded-lg border bg-white transition-colors ${
                    active
                      ? "border-indigo-500 ring-1 ring-indigo-300"
                      : "border-slate-200 hover:border-indigo-300"
                  }`}
                >
                  <div className="font-semibold text-slate-800 text-xs truncate">
                    {snippet.name}
                  </div>
                  <div className="font-mono text-[10px] text-slate-400 truncate">
                    {snippet.snippetId}
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    {state ? <StatusChip state={state} /> : null}
                    <span className="text-[10px] text-slate-500">
                      {(refCounts[snippet.snippetId] ?? 0) < 0
                        ? "引用未提供"
                        : `${refCounts[snippet.snippetId] ?? 0} 篇文档引用`}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* Pagination */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-6 border-t border-slate-200 text-xs text-slate-500 flex-shrink-0">
          <span>
            显示 {snippets.length === 0 ? 0 : (page - 1) * pageSize + 1}-
            {Math.min(page * pageSize, snippets.length)} 条 · 每页 {pageSize} 条
            · 共 {totalPages} 页
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
              className="px-2 h-7 rounded border border-slate-200 bg-white disabled:opacity-40 hover:bg-slate-50"
            >
              上一页
            </button>
            {Array.from({ length: totalPages }, (_, i) => i + 1).map((n) => (
              <button
                type="button"
                key={n}
                aria-current={n === page ? "page" : undefined}
                onClick={() => setPage(n)}
                className={`w-7 h-7 rounded border ${
                  n === page
                    ? "bg-indigo-600 text-white border-indigo-600"
                    : "bg-white border-slate-200 hover:bg-slate-50"
                }`}
              >
                {n}
              </button>
            ))}
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage(page + 1)}
              className="px-2 h-7 rounded border border-slate-200 bg-white disabled:opacity-40 hover:bg-slate-50"
            >
              下一页
            </button>
          </div>
        </div>
      </main>

      {/* Right Inspector */}
      {drawerOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-40 bg-slate-900/40"
          onClick={closeInspector}
        />
      )}
      <div
        ref={inspectorRef}
        role={drawerOpen ? "dialog" : "complementary"}
        aria-modal={drawerOpen || undefined}
        className={`w-[330px] max-w-full shrink-0 bg-white overflow-y-auto ${
          drawerOpen
            ? "fixed inset-y-0 right-0 z-40 shadow-xl"
            : showInlineInspector
              ? ""
              : "hidden"
        }`}
        aria-label="片段详情与内容预览"
      >
        {drawerOpen && (
          <div className="sticky top-0 z-10 flex justify-end border-b border-slate-200 bg-white px-4 py-2">
            <button
              type="button"
              aria-label="关闭片段详情"
              className="console-button h-9 w-9 p-0"
              onClick={closeInspector}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        )}
        {!selectedSnippet || !selectedState ? (
          <div className="p-8 text-center text-xs text-slate-400">
            在左侧选择一个片段以查看详情与被引用位置
          </div>
        ) : (
          <div className="p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="console-section-title flex items-center gap-2">
                <span className="material-symbols-outlined text-[18px] text-indigo-600">
                  token
                </span>
                片段详情与内容预览
              </h2>
              <StatusChip state={selectedState} />
            </div>

            {/* Content preview from exact body */}
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-3 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-600">
                  {selectedState.approvedRevision !== null &&
                  !selectedState.draftDirty
                    ? `实时内容渲染 (不可变修订 #${selectedState.approvedRevision})`
                    : selectedState.approvedRevision !== null
                      ? `工作副本预览 (基于修订 #${selectedState.approvedRevision} 编辑中)`
                      : "工作副本预览 (尚无已批准修订)"}
                </span>
                <span className="text-[10px] text-slate-400">
                  {DISPLAY_LOCALE}
                </span>
              </div>
              <div className="p-3">
                {selectedDraft ? (
                  <SnippetBodyPreview body={selectedDraft.body} />
                ) : (
                  <div className="text-xs text-slate-400 italic">
                    该语言尚无工作副本
                  </div>
                )}
              </div>
            </div>

            <p className="text-[10px] text-slate-500 leading-relaxed bg-slate-50 border border-slate-100 rounded-md px-3 py-2">
              <span className="material-symbols-outlined text-[13px] align-[-2px] text-indigo-500">
                lock
              </span>{" "}
              版本固化机制：消费者引用固定精确已批准修订；线上已发布内容严格保持不变，升级仅在消费者草稿显式进行并重新提审。
            </p>

            {/* Referenced locations (reverse lookup) */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  被引用位置（
                  {new Set(references.map((r) => r.documentId)).size} 篇文档）
                </span>
                <button
                  type="button"
                  className="text-[10px] text-indigo-600 hover:underline"
                  onClick={() => setReferencesExpanded(!referencesExpanded)}
                >
                  {referencesExpanded ? "全部收起" : "全部展开"}
                </button>
              </div>
              <div className="space-y-1.5">
                {references.length === 0 ? (
                  <div className="text-xs text-slate-400 italic border border-dashed border-slate-200 rounded-md p-3 text-center">
                    暂无被引用位置
                  </div>
                ) : (
                  (referencesExpanded
                    ? references
                    : references.slice(0, 4)
                  ).map((ref) => {
                    const upgrade = snippetUpgradeState(ref, selectedState);
                    const title = contractMode
                      ? null
                      : resolveDocumentTitle(ref.documentId);
                    return (
                      <div
                        key={`${ref.documentId}-${ref.locale}-${ref.source}-${ref.revision ?? "draft"}-${ref.blockId}`}
                        className={`p-2.5 rounded-md border text-xs ${
                          upgrade.state === "upgradable"
                            ? "border-amber-300 bg-amber-50/60"
                            : "border-slate-200 bg-slate-50"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-700 truncate">
                            {title ?? ref.documentId}
                          </span>
                          {upgrade.state === "frozen" && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 text-slate-600 flex-shrink-0">
                              #{upgrade.revision} 已固化
                            </span>
                          )}
                          {upgrade.state === "current" && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 flex-shrink-0">
                              #{upgrade.revision} 固化
                            </span>
                          )}
                          {upgrade.state === "upgradable" && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 flex-shrink-0 font-medium">
                              #{upgrade.fromRevision} 待升级
                            </span>
                          )}
                          {upgrade.state === "unpublished" && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 flex-shrink-0">
                              无已批准修订
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-1.5">
                          <span>{ref.locale}</span>·
                          <span>
                            {ref.source === "working_copy"
                              ? "消费者工作副本"
                              : `消费者不可变修订 #${ref.revision}`}
                          </span>
                          ·<span className="font-mono">{ref.blockId}</span>
                        </div>
                        {upgrade.state === "upgradable" && (
                          <button
                            type="button"
                            className="mt-1.5 text-[11px] text-indigo-700 hover:underline flex items-center gap-1"
                            onClick={() => openDocumentEditor(ref.documentId)}
                          >
                            <span className="material-symbols-outlined text-[13px]">
                              open_in_new
                            </span>
                            打开文档草稿更新引用（可用 #{upgrade.toRevision}）
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() => onOpenEditor?.(selectedSnippet.snippetId)}
                className="w-full h-9 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-sm"
              >
                <span className="material-symbols-outlined text-[16px]">
                  edit
                </span>
                在编辑器中打开
              </button>
              <button
                type="button"
                onClick={() => onOpenEditor?.(selectedSnippet.snippetId)}
                className="w-full h-9 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium flex items-center justify-center gap-1.5"
              >
                <span className="material-symbols-outlined text-[16px]">
                  history
                </span>
                查看修订历史
              </button>
            </div>
          </div>
        )}
      </div>

      <CreateSnippetModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreate={handleCreate}
      />
    </div>
  );
};
