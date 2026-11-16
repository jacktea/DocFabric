import React, { useState, useEffect, useMemo } from "react";
import type { Project } from "../../types.ts";
import type {
  CoreFaq,
  CoreFaqCategory,
  FaqVariantDisplayState,
  FaqService,
} from "../../services/faqService.ts";
import {
  FixtureFaqService,
  HttpFaqService,
  FAQ_STATE_LABELS,
  idempotencyKey,
} from "../../services/faqService.ts";
import {
  faqRows,
  faqStatusStats,
  filterFaqRows,
  sortCategoriesForDisplay,
  splitCategoriesByLifecycle,
  type FaqRow,
} from "./faqList.ts";
import {
  ViewEmptyState,
  ViewErrorState,
  ViewNoResults,
  ViewSkeleton,
} from "../common/ListStates.tsx";
import { Icon } from "../common/Icon.tsx";
import { UiSelect } from "../common/Select.tsx";
import {
  errorStatus,
  viewErrorFrom,
  type ViewError,
} from "../common/listStates.ts";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { OverlayDialog } from "../common/OverlayDialog.tsx";
import {
  type ProjectSearchResult,
  defaultSearchService,
  HttpSearchService,
  type SearchService,
} from "../../services/searchService.ts";
import { CreateFaqModal } from "./CreateFaqModal.tsx";

const DISPLAY_LOCALE = "zh-CN";
const PAGE_SIZE = 50;
// Server FAQ search page size. The list page stays 50 for the unqueried list.
const SEARCH_PAGE_SIZE = 20;

const AUDIENCE_OPTIONS = [
  "Customer",
  "Partner",
  "Internal",
  "Public",
  "Private",
] as const;

/** 编校状态 chip（冻结口径：四种编校状态；无“已发布/已索引”）。 */
export const FaqStateChip: React.FC<{
  state: FaqVariantDisplayState;
  revision?: number | null;
  reviewRevision?: number | null;
}> = ({ state, revision, reviewRevision }) => {
  const styles: Record<FaqVariantDisplayState, string> = {
    draft: "bg-amber-50 text-amber-700 border-amber-200",
    in_review: "bg-sky-50 text-sky-700 border-sky-200",
    approved: "bg-emerald-50 text-emerald-700 border-emerald-200",
    archived: "bg-slate-100 text-slate-600 border-slate-200",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded font-medium px-1.5 py-0.5 text-[10px] border ${styles[state]}`}
    >
      ● {FAQ_STATE_LABELS[state]}
      {state === "in_review" && reviewRevision != null && (
        <span className="text-[9px]">·审核 #{reviewRevision}</span>
      )}
      {state !== "in_review" && revision != null && (
        <span className="text-[9px]">·修订 #{revision}</span>
      )}
    </span>
  );
};

interface FaqManagementViewProps {
  currentProject: Project;
  faqService?: FaqService;
  demo?: boolean;
  onOpenEditor: (faqId: string) => void;
}

/**
 * P5-T003 FAQ 管理（对应选定原型 ada5d4798422499096023a1174c57049 + 冻结修正）：
 * canonical ProjectAppShell 内的项目级 FAQ 列表；不归 Space、无 Primary 分类、
 * 分类列是普通 chips；站点使用在 P5-T004 前显式「未接入」，不读取 Publication。
 */
export const FaqManagementView: React.FC<FaqManagementViewProps> = ({
  currentProject,
  faqService,
  demo = false,
  onOpenEditor,
}) => {
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      faqService ??
      (demoMode
        ? new FixtureFaqService()
        : new HttpFaqService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [faqService, demoMode],
  );
  const [service, setService] = useState<FaqService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  const searchService = useMemo<SearchService>(
    () =>
      demoMode
        ? defaultSearchService
        : new HttpSearchService(DEFAULT_API_BASE_URL, NO_HEADERS),
    [demoMode],
  );

  const [faqs, setFaqs] = useState<CoreFaq[]>([]);
  const [categories, setCategories] = useState<CoreFaqCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [feedback, setFeedback] = useState("");

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "all" | FaqVariantDisplayState
  >("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [audienceFilter, setAudienceFilter] = useState<string>("all");
  const [localeFilter, setLocaleFilter] = useState<string>("all");
  const [displayLocale, setDisplayLocale] = useState(DISPLAY_LOCALE);
  const [page, setPage] = useState(1);

  const [createOpen, setCreateOpen] = useState(false);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);

  // P5-T005: a non-empty applied query switches the table to the admin search
  // projection, which covers every editorial state and the WorkingCopy text
  // instead of filtering only the first list page.
  const [appliedSearch, setAppliedSearch] = useState("");
  const [searchOffset, setSearchOffset] = useState(0);
  const [searchReload, setSearchReload] = useState(0);
  const [searchResult, setSearchResult] = useState<ProjectSearchResult | null>(
    null,
  );
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<ViewError | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const filter =
        categoryFilter === "all"
          ? {}
          : categoryFilter === "uncategorized"
            ? { uncategorized: true as const }
            : { categoryId: categoryFilter };
      const [faqRes, categoryRes] = await Promise.all([
        service.listFaqs(currentProject.id, { limit: PAGE_SIZE, ...filter }),
        service.listFaqCategories(currentProject.id),
      ]);
      setFaqs(faqRes.items);
      setCategories(categoryRes);
    } catch (e) {
      setError(viewErrorFrom(e));
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, currentProject.id, service]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (appliedSearch === "") {
      setSearchResult(null);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    setSearchLoading(true);
    setSearchError(null);
    const categoryId =
      categoryFilter !== "all" && categoryFilter !== "uncategorized"
        ? categoryFilter
        : undefined;
    searchService
      .search(currentProject.id, {
        q: appliedSearch,
        kind: "faq",
        categoryId,
        locale: localeFilter !== "all" ? localeFilter : undefined,
        editorialState: statusFilter !== "all" ? statusFilter : undefined,
        offset: searchOffset,
        limit: SEARCH_PAGE_SIZE,
      })
      .then((result) => {
        if (!cancelled) setSearchResult(result);
      })
      .catch((error) => {
        if (!cancelled) setSearchError(viewErrorFrom(error));
      })
      .finally(() => {
        if (!cancelled) setSearchLoading(false);
      });
    return () => {
      cancelled = true;
      setSearchLoading(false);
    };
  }, [
    appliedSearch,
    categoryFilter,
    localeFilter,
    searchOffset,
    statusFilter,
    currentProject.id,
    searchReload,
    searchService,
  ]);

  const rows = useMemo(
    () => faqRows(faqs, displayLocale),
    [faqs, displayLocale],
  );
  const stats = useMemo(() => faqStatusStats(rows), [rows]);
  const filtered = useMemo(
    () =>
      filterFaqRows(rows, {
        search,
        status: statusFilter,
        audience: audienceFilter,
        locale: localeFilter,
      }),
    [rows, search, statusFilter, audienceFilter, localeFilter],
  );

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const searchMode = appliedSearch !== "";
  const categoryNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const category of categories) {
      names.set(category.categoryId, category.name);
    }
    return names;
  }, [categories]);
  // Uncategorized has no server query parameter: it is a documented client
  // filter over the returned page (the server categoryId filter is the only
  // server-side category selector in V1).
  const searchRows = useMemo(() => {
    const items = (searchResult?.items ?? []).filter((hit) => {
      if (
        categoryFilter === "uncategorized" &&
        hit.faqCategoryIds &&
        hit.faqCategoryIds.length > 0
      ) {
        return false;
      }
      if (audienceFilter !== "all" && hit.audience !== audienceFilter) {
        return false;
      }
      return true;
    });
    return items;
  }, [searchResult, categoryFilter, audienceFilter]);

  const audienceOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const row of rows) {
      if (row.variant?.audience) seen.add(row.variant.audience);
    }
    return [...AUDIENCE_OPTIONS].filter((a) => seen.has(a));
  }, [rows]);

  const localeOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const row of rows) for (const l of row.locales) seen.add(l);
    return [...seen].sort();
  }, [rows]);

  const handleCreate = async (
    input: Parameters<FaqService["createFaq"]>[1],
  ) => {
    try {
      const created = await service.createFaq(
        currentProject.id,
        input,
        idempotencyKey("faqcreate"),
      );
      setCreateOpen(false);
      setFeedback(
        `FAQ「${input.question}」已创建（${input.locale}）；工作副本已就绪，尚无修订。`,
      );
      setTimeout(() => setFeedback(""), 4000);
      await load();
      onOpenEditor(created.faqId);
    } catch (e) {
      setError(viewErrorFrom(e));
      setCreateOpen(false);
    }
  };

  const hasFilter =
    search.trim() !== "" ||
    appliedSearch !== "" ||
    statusFilter !== "all" ||
    categoryFilter !== "all" ||
    audienceFilter !== "all" ||
    localeFilter !== "all";

  const resetFilters = () => {
    setSearch("");
    setAppliedSearch("");
    setSearchOffset(0);
    setStatusFilter("all");
    setCategoryFilter("all");
    setAudienceFilter("all");
    setLocaleFilter("all");
    setPage(1);
  };

  return (
    <main className="console-page console-management flex-1 min-h-0 overflow-y-auto">
      <div className="console-container">
        {/* Header */}
        <div className="console-management-header">
          <div>
            <div className="flex flex-wrap items-baseline gap-2.5">
              <h1 className="console-page-title break-words">FAQ</h1>
              <span className="console-count">
                {searchMode
                  ? `检索到 ${searchResult?.total ?? 0} 条（服务端全状态）`
                  : `已载入 ${stats.total} 条（契约未提供总数）`}
              </span>
            </div>
            <p className="console-management-copy">
              集中维护 {currentProject.name} 项目内常见问题与答案；FAQ
              属项目级内容，不归知识空间，分类仅用于组织与筛选。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCategoryManagerOpen(true)}
              className="console-button"
            >
              <Icon name="category" size={16} />
              分类管理
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="console-button console-button-primary"
            >
              <Icon name="add" size={16} />
              新建 FAQ
            </button>
          </div>
        </div>

        {/* Status summary + filter card */}
        <section className="console-panel p-4 space-y-3">
          {!searchMode && (
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 pb-3 border-b border-[var(--console-line)]">
              <div className="flex items-center gap-3 text-xs flex-wrap tabular-nums">
                <span className="font-semibold text-[var(--console-ink)]">
                  全部 FAQ: {stats.total}
                </span>
                <span className="text-amber-700">● 草稿: {stats.draft}</span>
                <span className="text-sky-700">
                  ● 审核中: {stats.in_review}
                </span>
                <span className="text-emerald-700">
                  ● 已批准: {stats.approved}
                </span>
                <span className="text-[var(--console-muted)]">
                  ● 已归档: {stats.archived}
                </span>
                <span className="text-[var(--console-muted)]">
                  ○ 未分类: {stats.uncategorized}
                </span>
                {stats.stateUnavailable > 0 && (
                  <span className="text-[11px] text-[var(--console-muted)]">
                    （{stats.stateUnavailable} 条状态未提供）
                  </span>
                )}
              </div>
              <div className="text-xs text-[var(--console-muted)] flex items-center gap-1.5">
                <Icon
                  name="info"
                  size={15}
                  className="console-muted shrink-0"
                />
                <span>
                  草稿变更仅保留在工作副本；只有已批准的修订可被发布站点解析引用。
                </span>
              </div>
            </div>
          )}

          {searchMode && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--console-line)] bg-[var(--console-canvas)] px-3 py-2 text-xs text-[var(--console-secondary)] tabular-nums">
              <span>
                检索「{appliedSearch}」：草稿{" "}
                {searchResult?.facets.editorialStates.draft ?? 0}
                {" · "}审核中{" "}
                {searchResult?.facets.editorialStates.in_review ?? 0}
                {" · "}已批准{" "}
                {searchResult?.facets.editorialStates.approved ?? 0}
                {" · "}已归档{" "}
                {searchResult?.facets.editorialStates.archived ?? 0}
              </span>
              <span className="text-[var(--console-muted)]">
                检索覆盖未提审工作副本；受众过滤在返回页上客户端派生。
              </span>
            </div>
          )}

          {/* Filter row */}
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative flex-1 min-w-[180px] max-w-xs">
              <Icon
                name="search"
                size={16}
                className="console-muted pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
              />
              <input
                type="text"
                aria-label="搜索问题"
                className="console-input w-full pl-8"
                placeholder="搜索问题与答案"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    setAppliedSearch(search.trim());
                    setSearchOffset(0);
                  }
                  if (e.key === "Escape") {
                    setSearch("");
                    setAppliedSearch("");
                    setSearchOffset(0);
                  }
                }}
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setAppliedSearch(search.trim());
                setSearchOffset(0);
              }}
              className="console-button"
            >
              检索
            </button>
            <div className="w-36">
              <UiSelect
                aria-label="编校状态过滤"
                value={statusFilter}
                onChange={(val) => {
                  setStatusFilter(val as typeof statusFilter);
                  setPage(1);
                  setSearchOffset(0);
                }}
                options={[
                  { value: "all", label: "编校状态: 全部" },
                  { value: "draft", label: "草稿" },
                  { value: "in_review", label: "审核中" },
                  { value: "approved", label: "已批准" },
                  { value: "archived", label: "已归档" },
                ]}
              />
            </div>

            <div className="w-44">
              <UiSelect
                aria-label="分类过滤"
                value={categoryFilter}
                onChange={(val) => {
                  setCategoryFilter(val);
                  setPage(1);
                  setSearchOffset(0);
                }}
                options={[
                  { value: "all", label: "分类: 全部 FAQ 分类" },
                  { value: "uncategorized", label: "未分类" },
                  ...sortCategoriesForDisplay(
                    splitCategoriesByLifecycle(categories).active,
                  ).map((c) => ({
                    value: c.categoryId,
                    label: c.name,
                  })),
                ]}
              />
            </div>

            <div className="w-32">
              <UiSelect
                aria-label="受众过滤"
                value={audienceFilter}
                onChange={(val) => {
                  setAudienceFilter(val);
                  setPage(1);
                  setSearchOffset(0);
                }}
                disabled={audienceOptions.length === 0}
                options={[
                  { value: "all", label: "受众: 全部" },
                  ...audienceOptions.map((a) => ({ value: a, label: a })),
                ]}
              />
            </div>

            <div className="w-32">
              <UiSelect
                aria-label="语言过滤"
                value={localeFilter}
                onChange={(val) => {
                  setLocaleFilter(val);
                  setPage(1);
                  setSearchOffset(0);
                }}
                disabled={localeOptions.length === 0}
                options={[
                  { value: "all", label: "语言: 全部" },
                  ...localeOptions.map((l) => ({ value: l, label: l })),
                ]}
              />
            </div>

            <div className="w-36">
              <UiSelect
                aria-label="显示语言"
                value={displayLocale}
                onChange={(val) => setDisplayLocale(val)}
                options={[
                  { value: "zh-CN", label: "显示语言: zh-CN" },
                  { value: "en-US", label: "显示语言: en-US" },
                ]}
              />
            </div>
            {hasFilter && (
              <button
                type="button"
                onClick={resetFilters}
                className="console-button min-h-8 px-2.5 text-xs"
              >
                <Icon name="restart_alt" size={14} />
                重置筛选
              </button>
            )}
            <div className="text-right text-xs text-[var(--console-muted)] ml-auto tabular-nums">
              显示 {filtered.length === 0 ? 0 : (page - 1) * PAGE_SIZE + 1}-
              {Math.min(page * PAGE_SIZE, filtered.length)} / 共{" "}
              {filtered.length} 条
            </div>
          </div>
        </section>

        {feedback && (
          <div
            role="status"
            className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5"
          >
            {feedback}
          </div>
        )}
        {error && faqs.length > 0 && (
          <div
            role="alert"
            className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-xl px-4 py-2.5 flex items-center justify-between"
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
                onClick={() => void load()}
              >
                重试
              </button>
            </div>
          </div>
        )}

        {searchMode ? (
          searchLoading ? (
            <ViewSkeleton variant="compact" label="正在检索全部编校状态…" />
          ) : searchError ? (
            <ViewErrorState
              error={searchError}
              title="FAQ 检索失败"
              onRetry={() => setSearchReload((value) => value + 1)}
            />
          ) : searchRows.length === 0 ? (
            <div className="console-panel">
              <ViewNoResults
                title="没有匹配的 FAQ"
                hint="请调整检索关键字或过滤器；检索覆盖全部编校状态与未提审工作副本。"
                onReset={resetFilters}
              />
            </div>
          ) : (
            <div className="console-panel overflow-hidden">
              <div
                className="console-management-table"
                role="region"
                aria-label="FAQ 检索结果表格"
                tabIndex={0}
              >
                <table className="w-full min-w-[720px] text-xs">
                  <thead>
                    <tr className="text-left border-b border-[var(--console-line)]">
                      <th className="px-4 py-2.5 font-medium">问题</th>
                      <th className="px-3 py-2.5 font-medium">编校状态</th>
                      <th className="px-3 py-2.5 font-medium">FAQ 分类</th>
                      <th className="px-3 py-2.5 font-medium">语言</th>
                      <th className="px-3 py-2.5 font-medium">站点使用</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--console-line)]">
                    {searchRows.map((hit) => (
                      <tr
                        key={hit.documentKey}
                        tabIndex={0}
                        className="cursor-pointer transition-colors hover:bg-[var(--console-hover)]"
                        onClick={() => {
                          if (hit.faqId) onOpenEditor(hit.faqId);
                        }}
                        onKeyDown={(e) => {
                          if (
                            (e.key === "Enter" || e.key === " ") &&
                            hit.faqId
                          ) {
                            e.preventDefault();
                            onOpenEditor(hit.faqId);
                          }
                        }}
                      >
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[var(--console-ink)]">
                            Q: {hit.title}
                          </div>
                          <div className="text-[11px] text-[var(--console-muted)] mt-0.5 line-clamp-2">
                            {hit.bodySnippet.slice(0, 160)}
                            {` · 受众 ${hit.audience}`}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <FaqStateChip
                            state={hit.editorialState as FaqVariantDisplayState}
                            revision={hit.approvedRevision as number | null}
                            reviewRevision={hit.reviewRevision as number | null}
                          />
                        </td>
                        <td className="px-3 py-3">
                          {hit.faqCategoryIds &&
                          hit.faqCategoryIds.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {hit.faqCategoryIds.map((categoryId) => (
                                <span
                                  key={categoryId}
                                  className="px-1.5 py-0.5 rounded bg-[var(--console-hover)] text-[var(--console-secondary)] border border-[var(--console-line)] text-[10px]"
                                >
                                  {categoryNames.get(categoryId) ?? categoryId}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="console-muted italic">未分类</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-[var(--console-secondary)]">
                          {hit.locale}
                        </td>
                        <td className="px-3 py-3">
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--console-canvas)] text-[var(--console-muted)] border border-[var(--console-line)]">
                            未接入
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <FaqPaginationBar
                searchMode={searchMode}
                searchOffset={searchOffset}
                searchPageSize={SEARCH_PAGE_SIZE}
                searchTotal={searchResult?.total ?? 0}
                page={page}
                pageSize={PAGE_SIZE}
                filteredLength={filtered.length}
                totalPages={totalPages}
                onPrev={() =>
                  setSearchOffset(Math.max(0, searchOffset - SEARCH_PAGE_SIZE))
                }
                onNext={() => setSearchOffset(searchOffset + SEARCH_PAGE_SIZE)}
              />
            </div>
          )
        ) : loading ? (
          <ViewSkeleton variant="compact" label="正在加载 FAQ…" />
        ) : error && faqs.length === 0 ? (
          <ViewErrorState
            error={error}
            title="无法加载 FAQ 列表"
            onRetry={() => void load()}
            secondary={{
              label: "重新登录",
              onClick: () => (window.location.hash = "#/login"),
            }}
          />
        ) : faqs.length === 0 ? (
          hasFilter ? (
            <div className="console-panel">
              <ViewNoResults
                title="没有匹配的 FAQ"
                hint="请调整搜索关键字或过滤器"
                onReset={resetFilters}
              />
            </div>
          ) : (
            <div className="console-panel">
              <ViewEmptyState
                icon="quiz"
                title="尚无 FAQ"
                hint="新建第一个项目级常见问题；FAQ 不归属知识空间。"
              />
            </div>
          )
        ) : filtered.length === 0 ? (
          <div className="console-panel">
            <ViewNoResults
              title="没有匹配的 FAQ"
              hint="请调整搜索关键字或过滤器"
              onReset={resetFilters}
            />
          </div>
        ) : (
          <div className="console-panel overflow-hidden">
            <div
              className="console-management-table"
              role="region"
              aria-label="FAQ 表格"
              tabIndex={0}
            >
              <table className="w-full min-w-[720px] text-xs">
                <thead>
                  <tr className="text-left border-b border-[var(--console-line)]">
                    <th className="px-4 py-2.5 font-medium">问题</th>
                    <th className="px-3 py-2.5 font-medium">编校状态</th>
                    <th className="px-3 py-2.5 font-medium">FAQ 分类</th>
                    <th className="px-3 py-2.5 font-medium">语言</th>
                    <th className="px-3 py-2.5 font-medium">站点使用</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--console-line)]">
                  {pageRows.map((row) => (
                    <FaqRowRow
                      key={row.faqId}
                      row={row}
                      onOpen={() => onOpenEditor(row.faqId)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <FaqPaginationBar
              searchMode={false}
              searchOffset={searchOffset}
              searchPageSize={SEARCH_PAGE_SIZE}
              searchTotal={searchResult?.total ?? 0}
              page={page}
              pageSize={PAGE_SIZE}
              filteredLength={filtered.length}
              totalPages={totalPages}
              onPrev={() => setPage(page - 1)}
              onNext={() => setPage(page + 1)}
            />
          </div>
        )}
      </div>

      {createOpen && (
        <CreateFaqModal
          projectId={currentProject.id}
          onCreate={handleCreate}
          onClose={() => setCreateOpen(false)}
        />
      )}
      {categoryManagerOpen && (
        <CategoryManagerDialog
          projectId={currentProject.id}
          service={service}
          onClose={() => setCategoryManagerOpen(false)}
          onChanged={() => void load()}
        />
      )}
    </main>
  );
};

const FaqPaginationBar: React.FC<{
  searchMode: boolean;
  searchOffset: number;
  searchPageSize: number;
  searchTotal: number;
  page: number;
  pageSize: number;
  filteredLength: number;
  totalPages: number;
  onPrev: () => void;
  onNext: () => void;
}> = ({
  searchMode,
  searchOffset,
  searchPageSize,
  searchTotal,
  page,
  pageSize,
  filteredLength,
  totalPages,
  onPrev,
  onNext,
}) => (
  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-[var(--console-line)] text-xs text-[var(--console-muted)] tabular-nums">
    {searchMode ? (
      <span>
        显示{" "}
        {searchTotal > 0
          ? `${searchOffset + 1}-${Math.min(
              searchOffset + searchPageSize,
              searchTotal,
            )}`
          : "0"}{" "}
        条 · 每页 {searchPageSize} 条 · 共 {searchTotal} 条（服务端检索）
      </span>
    ) : (
      <span>
        显示 {filteredLength === 0 ? 0 : (page - 1) * pageSize + 1}-
        {Math.min(page * pageSize, filteredLength)} 条 · 每页 {pageSize} 条 · 共{" "}
        {totalPages} 页
      </span>
    )}
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        disabled={searchMode ? searchOffset <= 0 : page <= 1}
        onClick={onPrev}
        className="console-button min-h-7 px-2.5 text-xs"
      >
        上一页
      </button>
      <span
        aria-current="page"
        className="px-2 font-medium text-[var(--console-ink)]"
      >
        {searchMode ? Math.floor(searchOffset / searchPageSize) + 1 : page}
      </span>
      <button
        type="button"
        disabled={
          searchMode
            ? searchOffset + searchPageSize >= searchTotal
            : page >= totalPages
        }
        onClick={onNext}
        className="console-button min-h-7 px-2.5 text-xs"
      >
        下一页
      </button>
    </div>
  </div>
);

const FaqRowRow: React.FC<{ row: FaqRow; onOpen: () => void }> = ({
  row,
  onOpen,
}) => (
  <tr
    tabIndex={0}
    className="cursor-pointer transition-colors hover:bg-[var(--console-hover)]"
    onClick={onOpen}
    onKeyDown={(e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onOpen();
      }
    }}
  >
    <td className="px-4 py-3">
      {row.variant ? (
        <div>
          <div className="font-semibold text-[var(--console-ink)]">
            Q: {row.variant.question}
          </div>
          <div className="text-[11px] text-[var(--console-muted)] mt-0.5">
            受众 {row.variant.audience ?? "未设置"}
            {row.otherLocales.length > 0 &&
              ` · 其他语言 ${row.otherLocales.join(" / ")}`}
          </div>
        </div>
      ) : (
        <div className="console-muted italic">
          该语言（{row.locales.join(" / ")}）无对应摘要
        </div>
      )}
    </td>
    <td className="px-3 py-3">
      {row.variant ? (
        <FaqStateChip
          state={row.variant.editorialState}
          revision={row.variant.approvedRevision}
          reviewRevision={row.variant.reviewRevision}
        />
      ) : (
        <span className="text-slate-400 italic">状态未提供</span>
      )}
    </td>
    <td className="px-3 py-3">
      {row.categories.length === 0 ? (
        <span className="text-slate-400 italic">未分类</span>
      ) : (
        <div className="flex flex-wrap gap-1">
          {row.categories.map((c) => (
            <span
              key={c.categoryId}
              className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 text-[10px]"
            >
              {c.name}
            </span>
          ))}
        </div>
      )}
    </td>
    <td className="px-3 py-3 text-slate-600">{row.locales.join(" / ")}</td>
    <td className="px-3 py-3">
      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-50 text-slate-400 border border-slate-200">
        未接入
      </span>
    </td>
  </tr>
);

/**
 * 分类管理（P5-T002 已交付契约的 UI 面）：创建 / 重命名 / 排序提示 / 归档终态。
 * 归档会解除该分类的全部 FAQ 关联（ADR-033），确认文案必须明示；已归档只读；
 * 不做层级、权限或站点导航。
 */
const CategoryManagerDialog: React.FC<{
  projectId: string;
  service: FaqService;
  onClose: () => void;
  onChanged: () => void;
}> = ({ projectId, service, onClose, onChanged }) => {
  const [categories, setCategories] = useState<CoreFaqCategory[]>([]);
  const [includeArchived, setIncludeArchived] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [archiveTarget, setArchiveTarget] = useState<CoreFaqCategory | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  const reload = React.useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setCategories(
        await service.listFaqCategories(projectId, { includeArchived }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载分类失败");
    } finally {
      setLoading(false);
    }
  }, [includeArchived, projectId, service]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const create = async () => {
    if (!newName.trim() || creating) return;
    setCreating(true);
    setError("");
    try {
      await service.createFaqCategory(
        projectId,
        { name: newName.trim() },
        idempotencyKey("faqcatnew"),
      );
      setNewName("");
      await reload();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建失败");
    } finally {
      setCreating(false);
    }
  };

  const rename = async (categoryId: string) => {
    if (!editName.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      // 契约口径：updateFaqCategory 的 If-Match 必须是当前分类表示的强 ETag
      // （列表响应不携带逐项 ETag），编辑前先读一次精确表示。
      const tagged = await service.getFaqCategory(categoryId);
      await service.updateFaqCategory(
        categoryId,
        { name: editName.trim() },
        tagged.etag,
      );
      setEditingId(null);
      await reload();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "重命名失败");
    } finally {
      setBusy(false);
    }
  };

  const reorder = async (categoryId: string, sortOrder: number) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const tagged = await service.getFaqCategory(categoryId);
      await service.updateFaqCategory(categoryId, { sortOrder }, tagged.etag);
      await reload();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "排序失败");
    } finally {
      setBusy(false);
    }
  };

  const archive = async () => {
    if (!archiveTarget || busy) return;
    setBusy(true);
    setError("");
    try {
      await service.archiveFaqCategory(
        archiveTarget.categoryId,
        idempotencyKey("faqcatarch"),
      );
      setArchiveTarget(null);
      await reload();
      onChanged();
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(
        status === 412
          ? "归档失败 (412)：分类标识已变化，请刷新后重试。"
          : e instanceof Error
            ? e.message
            : "归档失败",
      );
    } finally {
      setBusy(false);
    }
  };

  const { active, archived } = splitCategoriesByLifecycle(categories);
  const displayed = sortCategoriesForDisplay(active);

  return (
    <OverlayDialog
      label="FAQ 分类管理"
      onClose={onClose}
      panelClassName="w-full max-w-lg max-h-[85vh] bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col"
    >
      <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between flex-shrink-0">
        <h3 className="font-semibold text-slate-800 text-sm">FAQ 分类管理</h3>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-400 hover:text-slate-600"
          aria-label="关闭分类管理"
        >
          <span className="material-symbols-outlined text-[18px]">close</span>
        </button>
      </div>
      <div className="p-4 space-y-3 overflow-y-auto">
        <p className="text-[10px] text-slate-400 leading-relaxed">
          分类是 Project 组织元数据：0..N 普通关联、无
          Primary、不控制权限、不是空间/站点导航。
          展示顺序按排序提示值；列表接口按 categoryId
          升序返回，排序由客户端呈现。
        </p>
        {/* 创建 */}
        <div className="flex gap-2">
          <input
            type="text"
            aria-label="新分类名称"
            value={newName}
            maxLength={200}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void create();
            }}
            placeholder="新分类名称（1..200 字，项目内唯一）"
            className="flex-1 h-8 px-2 border border-slate-200 rounded-md bg-white outline-none focus:border-brand-600"
          />
          <button
            type="button"
            disabled={!newName.trim() || creating}
            onClick={() => void create()}
            className="h-8 px-3 rounded-md bg-brand-600 hover:bg-brand-700 text-white text-xs font-semibold disabled:opacity-40"
          >
            创建
          </button>
        </div>
        {error && (
          <div
            role="alert"
            className="text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-2 text-xs"
          >
            {error}
          </div>
        )}
        {loading ? (
          <div className="text-xs text-slate-400 text-center py-6">
            正在加载分类…
          </div>
        ) : (
          <ul className="space-y-1.5" aria-label="分类列表">
            {displayed.map((category) => (
              <li
                key={category.categoryId}
                className="flex items-center gap-2 border border-slate-200 rounded-md px-2.5 py-1.5"
              >
                {editingId === category.categoryId ? (
                  <>
                    <input
                      type="text"
                      aria-label="重命名分类"
                      value={editName}
                      maxLength={200}
                      onChange={(e) => setEditName(e.target.value)}
                      className="flex-1 h-7 px-2 border border-slate-200 rounded-md outline-none focus:border-brand-600"
                    />
                    <button
                      type="button"
                      disabled={busy || !editName.trim()}
                      onClick={() => void rename(category.categoryId)}
                      className="h-7 px-2 rounded bg-brand-600 text-white text-[11px] disabled:opacity-40"
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="h-7 px-2 text-slate-500 text-[11px]"
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <>
                    <div className="flex-1">
                      <span className="text-xs font-medium text-slate-800">
                        {category.name}
                      </span>
                    </div>
                    <label className="flex items-center gap-1 text-[10px] text-slate-400">
                      排序提示
                      <input
                        type="number"
                        aria-label={`排序提示 ${category.name}`}
                        defaultValue={category.sortOrder}
                        min={0}
                        max={2147483647}
                        className="w-16 h-6 px-1 border border-slate-200 rounded outline-none focus:border-brand-600 text-[11px]"
                        onBlur={(e) => {
                          const value = Number(e.target.value);
                          if (
                            Number.isInteger(value) &&
                            value >= 0 &&
                            value <= 2147483647 &&
                            value !== category.sortOrder
                          ) {
                            void reorder(category.categoryId, value);
                          } else {
                            e.target.value = String(category.sortOrder);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter")
                            (e.target as HTMLInputElement).blur();
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(category.categoryId);
                        setEditName(category.name);
                      }}
                      className="h-7 px-2 rounded border border-slate-200 bg-white hover:bg-slate-50 text-[11px]"
                    >
                      重命名
                    </button>
                    <button
                      type="button"
                      onClick={() => setArchiveTarget(category)}
                      className="h-7 px-2 rounded border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-[11px]"
                    >
                      归档
                    </button>
                  </>
                )}
              </li>
            ))}
            {displayed.length === 0 && (
              <li className="text-xs text-slate-400 italic text-center py-4">
                尚无活动分类
              </li>
            )}
          </ul>
        )}
        {/* 已归档（只读终态） */}
        {includeArchived && archived.length > 0 && (
          <div className="pt-1">
            <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1.5">
              已归档（只读，不可恢复）
            </div>
            <ul className="space-y-1" aria-label="已归档分类">
              {archived.map((category) => (
                <li
                  key={category.categoryId}
                  className="flex items-center justify-between border border-slate-100 rounded-md px-2.5 py-1.5 bg-slate-50"
                >
                  <span className="text-xs text-slate-500 line-through">
                    {category.name}
                  </span>
                  <span className="text-[10px] text-slate-400">已归档</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <label className="flex items-center gap-2 text-[11px] text-slate-500">
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(e) => setIncludeArchived(e.target.checked)}
          />
          显示已归档分类
        </label>
      </div>
      {/* 归档确认：明确说明解除全部 FAQ 关联 */}
      {archiveTarget && (
        <OverlayDialog
          label="归档分类确认"
          onClose={() => setArchiveTarget(null)}
        >
          <div className="px-5 py-3.5 border-b border-slate-100">
            <h3 className="font-semibold text-slate-800 text-sm">
              归档分类「{archiveTarget.name}」（单向操作）
            </h3>
          </div>
          <div className="p-5 text-xs text-slate-600 space-y-3">
            <p className="text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-2">
              归档将在同一事务内解除该分类的<strong>全部 FAQ 关联</strong>
              （FAQ 内容与修订不变，仅解除组织关系）；已归档分类只读，V1
              无恢复或删除。
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setArchiveTarget(null)}
                className="h-8 px-3 border border-slate-200 rounded-md bg-white text-slate-700 hover:bg-slate-50 font-medium"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void archive()}
                className="h-8 px-3.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white font-semibold disabled:opacity-40"
              >
                确认归档并解除关联
              </button>
            </div>
          </div>
        </OverlayDialog>
      )}
    </OverlayDialog>
  );
};
