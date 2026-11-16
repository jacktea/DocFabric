import React, { useState, useEffect, useCallback, useRef } from "react";
import type { Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
import { UiSelect } from "../common/Select.tsx";
import {
  ConsolePageHeader,
  ConsolePaginationBar,
  ConsoleStatusBadge,
} from "../common/ConsoleLayout.tsx";
import {
  ViewSkeleton,
  ViewErrorState,
  ViewNoResults,
} from "../common/ListStates.tsx";
import {
  viewErrorFrom,
  errorStatus,
  type ViewError,
} from "../common/listStates.ts";
import {
  projectSearchService,
  type ProjectSearchResult,
  type ProjectSearchHit,
} from "../../services/searchService.ts";
import { projectSearchHitHref, searchKindCopy } from "./searchNavigation.ts";
import { HighlightText } from "./HighlightText.tsx";

interface ProjectSearchViewProps {
  currentProject: Project;
  demo?: boolean;
  initialSearchTerm?: string;
  focusRequest: number;
}

export const ProjectSearchView: React.FC<ProjectSearchViewProps> = ({
  currentProject,
  demo = false,
  initialSearchTerm = "",
  focusRequest,
}) => {
  const searchInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusRequest > 0) searchInputRef.current?.focus();
  }, [focusRequest]);

  const searchService = projectSearchService(demo);

  const [inputQ, setInputQ] = useState(initialSearchTerm);
  const [activeQ, setActiveQ] = useState(initialSearchTerm);
  const [activeKind, setActiveKind] = useState<
    "document" | "faq" | "api_contract" | "snippet" | undefined
  >(undefined);
  const [activeSpaceId, setActiveSpaceId] = useState<string | undefined>(
    undefined,
  );
  const [activeLocale, setActiveLocale] = useState<string | undefined>(
    undefined,
  );
  const [activeState, setActiveState] = useState<
    "draft" | "in_review" | "approved" | "archived" | undefined
  >(undefined);
  const [activeVersion, setActiveVersion] = useState<string | undefined>(
    undefined,
  );
  const [offset, setOffset] = useState(0);
  const limit = 20;

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ViewError | null>(null);
  const [result, setResult] = useState<ProjectSearchResult | null>(null);
  const latestSearch = useRef(0);

  const doSearch = useCallback(
    async (
      qVal: string,
      kindVal?: "document" | "faq" | "api_contract" | "snippet",
      spaceVal?: string,
      localeVal?: string,
      stateVal?: "draft" | "in_review" | "approved" | "archived",
      versionVal?: string,
      offsetVal: number = 0,
    ) => {
      if (!currentProject.id) return;
      // The initial browse can still be in flight when the focused form is submitted.
      const request = ++latestSearch.current;
      setLoading(true);
      setError(null);
      try {
        const res = await searchService.search(currentProject.id, {
          q: qVal,
          kind: kindVal,
          spaceId: spaceVal,
          locale: localeVal,
          editorialState: stateVal,
          productVersionId: versionVal,
          offset: offsetVal,
          limit,
        });
        if (request === latestSearch.current) setResult(res);
      } catch (err) {
        if (request === latestSearch.current) setError(viewErrorFrom(err));
      } finally {
        if (request === latestSearch.current) setLoading(false);
      }
    },
    [searchService, currentProject.id, limit],
  );

  useEffect(() => {
    doSearch(
      activeQ,
      activeKind,
      activeSpaceId,
      activeLocale,
      activeState,
      activeVersion,
      offset,
    );
  }, [
    doSearch,
    activeQ,
    activeKind,
    activeSpaceId,
    activeLocale,
    activeState,
    activeVersion,
    offset,
  ]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setActiveQ(inputQ.trim());
    setOffset(0);
  };

  const handleClearInput = () => {
    setInputQ("");
    setActiveQ("");
    setOffset(0);
  };

  const handleResetFilters = () => {
    setActiveKind(undefined);
    setActiveSpaceId(undefined);
    setActiveLocale(undefined);
    setActiveState(undefined);
    setActiveVersion(undefined);
    setOffset(0);
  };

  const handleResetAll = () => {
    handleClearInput();
    handleResetFilters();
  };

  const hasFilters = Boolean(
    activeKind || activeSpaceId || activeLocale || activeState || activeVersion,
  );
  const hasConditions = Boolean(activeQ || hasFilters);

  const totalHits = result?.total ?? 0;
  const startItem = totalHits === 0 ? 0 : offset + 1;
  const endItem = Math.min(offset + limit, totalHits);

  return (
    <main
      className="console-page console-management flex-1 flex flex-col overflow-hidden"
      data-testid="project-search-view"
    >
      <div className="flex-1 overflow-y-auto">
        <div className="console-container">
          {/* 1. Header & Project Scope Info */}
          <ConsolePageHeader
            title="项目全局搜索"
            description={`${currentProject.name} 项目作用域 · 仅检索当前用户有权访问的已授权内容`}
            meta={
              <ConsoleStatusBadge tone="accent">
                <Icon name="verified_user" size={13} />
                <span>已授权内容范围</span>
              </ConsoleStatusBadge>
            }
          />

          {/* 2. Prominent Search Bar & Scope Chips */}
          <div className="console-panel p-4 space-y-3">
            <form
              onSubmit={handleSearchSubmit}
              className="relative flex items-center"
            >
              <span className="absolute inset-y-0 left-3 flex items-center pointer-events-none console-muted">
                <Icon name="search" size={18} />
              </span>
              <input
                ref={searchInputRef}
                type="text"
                data-testid="project-search-input"
                className="console-input w-full h-10 pl-10 pr-24 text-sm text-[var(--console-ink)] focus:outline-none focus:border-[var(--console-accent)] focus:ring-1 focus:ring-[var(--console-accent)] transition-colors placeholder:text-[var(--console-muted)]"
                placeholder="输入关键词在项目中检索内容（支持中文分词与高亮）..."
                value={inputQ}
                onChange={(e) => setInputQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                    handleClearInput();
                  }
                }}
                aria-label="搜索关键词"
              />
              <div className="absolute inset-y-0 right-1.5 flex items-center gap-1.5">
                {inputQ && (
                  <button
                    type="button"
                    onClick={handleClearInput}
                    className="w-7 h-7 rounded-md flex items-center justify-center console-muted hover:text-[var(--console-ink)] hover:bg-[var(--console-hover)] transition-colors"
                    title="清空输入"
                    aria-label="清空输入"
                  >
                    <Icon name="close" size={14} />
                  </button>
                )}
                <button
                  type="submit"
                  className="console-button console-button-primary min-h-7 h-7 px-3 text-xs"
                >
                  <span>搜索</span>
                </button>
              </div>
            </form>

            {/* Quick Scope Type Tags */}
            <div className="flex items-center gap-2 pt-1 overflow-x-auto whitespace-nowrap text-xs">
              <span className="console-muted text-xs font-medium mr-1 shrink-0">
                类型范围:
              </span>
              {[
                {
                  kind: undefined,
                  testId: "kind-chip-all",
                  label: "全部类型",
                  count: result?.total ?? 0,
                  icon: null as string | null,
                },
                {
                  kind: "document" as const,
                  testId: "kind-chip-document",
                  label: "文档",
                  count: result?.facets.kinds.document ?? 0,
                  icon: "description",
                },
                {
                  kind: "faq" as const,
                  testId: "kind-chip-faq",
                  label: "FAQ",
                  count: result?.facets.kinds.faq ?? 0,
                  icon: "quiz",
                },
                {
                  kind: "api_contract" as const,
                  testId: "kind-chip-api_contract",
                  label: "API 契约",
                  count: result?.facets.kinds.api_contract ?? 0,
                  icon: "api",
                },
                {
                  kind: "snippet" as const,
                  testId: "kind-chip-snippet",
                  label: "复用内容",
                  count: result?.facets.kinds.snippet ?? 0,
                  icon: "token",
                },
              ].map((chip) => {
                const active = activeKind === chip.kind;
                return (
                  <button
                    key={chip.testId}
                    type="button"
                    data-testid={chip.testId}
                    aria-pressed={active}
                    onClick={() => {
                      setActiveKind(chip.kind);
                      setOffset(0);
                    }}
                    className={`min-h-8 px-2.5 py-1 rounded-lg border font-medium flex items-center gap-1.5 transition-colors ${
                      active
                        ? "bg-[var(--console-selected)] text-[var(--console-accent)] border-[var(--console-selection-line)]"
                        : "bg-[var(--console-surface)] hover:bg-[var(--console-hover)] text-[var(--console-secondary)] border-[var(--console-line)]"
                    }`}
                  >
                    {chip.icon && <Icon name={chip.icon} size={14} />}
                    <span>{chip.label}</span>
                    <span className="font-mono text-[11px] tabular-nums opacity-80">
                      ({chip.count})
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Attribute Filters Bar */}
          <div className="console-panel flex flex-wrap items-center justify-between gap-3 p-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              {/* Locale Filter */}
              <div className="flex items-center gap-1.5">
                <label
                  htmlFor="filter-locale"
                  className="console-muted text-xs shrink-0"
                >
                  语言:
                </label>
                <div className="w-36">
                  <UiSelect
                    id="filter-locale"
                    value={activeLocale ?? ""}
                    onChange={(val) => {
                      setActiveLocale(val ? val : undefined);
                      setOffset(0);
                    }}
                    options={[
                      { value: "", label: "全部语言" },
                      { value: "zh-CN", label: "zh-CN (简体中文)" },
                      { value: "en-US", label: "en-US (英语)" },
                    ]}
                  />
                </div>
              </div>

              {/* Editorial State Filter */}
              <div className="flex items-center gap-1.5">
                <label
                  htmlFor="filter-state"
                  className="console-muted text-xs shrink-0"
                >
                  编校状态:
                </label>
                <div className="w-36">
                  <UiSelect
                    id="filter-state"
                    value={activeState ?? ""}
                    onChange={(val) => {
                      setActiveState(val ? (val as any) : undefined);
                      setOffset(0);
                    }}
                    options={[
                      { value: "", label: "全部状态" },
                      { value: "draft", label: "草稿 (工作副本)" },
                      { value: "in_review", label: "审核中" },
                      { value: "approved", label: "已批准" },
                      { value: "archived", label: "已归档" },
                    ]}
                  />
                </div>
              </div>

              {/* Reset Filters */}
              {hasFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="console-button min-h-8 px-2.5 text-xs"
                >
                  重置筛选
                </button>
              )}
            </div>

            <div className="text-[11px] console-muted">按相关度优先排序</div>
          </div>

          {/* 4. Results Area with 4 States */}
          {loading ? (
            <ViewSkeleton variant="compact" label="正在检索已授权知识资产..." />
          ) : error ? (
            <ViewErrorState
              error={error}
              title={
                errorStatus(error.err) === 503 ? "检索服务不可用" : "检索失败"
              }
              retryLabel="重试检索"
              onRetry={() =>
                doSearch(
                  activeQ,
                  activeKind,
                  activeSpaceId,
                  activeLocale,
                  activeState,
                  activeVersion,
                  offset,
                )
              }
            />
          ) : result && result.items.length === 0 ? (
            <ViewNoResults
              title={
                activeQ
                  ? `未找到与“${activeQ}”匹配的已授权内容`
                  : "未找到匹配的内容"
              }
              hint="请调整搜索关键词或清除部分筛选条件后重试。"
              onReset={hasConditions ? handleResetAll : undefined}
              resetLabel="清空搜索与筛选条件"
            />
          ) : result ? (
            <div className="space-y-4">
              {/* Hit Cards */}
              <div className="space-y-3">
                {result.items.map((hit) => (
                  <HitCard
                    key={hit.documentKey}
                    hit={hit}
                    href={projectSearchHitHref(currentProject.id, hit, demo)}
                  />
                ))}
              </div>

              {/* Pagination Footer */}
              <div className="console-panel overflow-hidden">
                <ConsolePaginationBar
                  summary={
                    <>
                      显示{" "}
                      <span className="font-medium text-[var(--console-ink)]">
                        {startItem}–{endItem}
                      </span>{" "}
                      / 共{" "}
                      <span className="font-mono font-medium text-[var(--console-ink)]">
                        {totalHits}
                      </span>{" "}
                      条已授权内容 · 每页 {limit} 条（第{" "}
                      {Math.floor(offset / limit) + 1} 页）
                    </>
                  }
                  onPrev={() => setOffset(Math.max(0, offset - limit))}
                  onNext={() => setOffset(offset + limit)}
                  prevDisabled={offset === 0}
                  nextDisabled={offset + limit >= totalHits}
                />
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
};

interface HitCardProps {
  hit: ProjectSearchHit;
  href?: string;
}

const HitCard: React.FC<HitCardProps> = ({ hit, href }) => {
  const kind = searchKindCopy[hit.kind] || { label: hit.kind, icon: "article" };
  const isApi = hit.kind === "api_contract";

  const stateCopy: Record<string, { label: string; badge: string }> = {
    draft: {
      label: "草稿 · 工作副本",
      badge: "bg-blue-50 text-blue-700 border-blue-200",
    },
    in_review: {
      label: "审核中",
      badge: "bg-amber-50 text-amber-700 border-amber-200",
    },
    approved: {
      label: `已批准${hit.approvedRevision ? ` · #${hit.approvedRevision}` : ""}`,
      badge: "bg-emerald-50 text-emerald-700 border-emerald-200",
    },
    archived: {
      label: "已归档",
      badge: "bg-slate-100 text-slate-600 border-slate-200",
    },
  };
  // API definitions have a lifecycle, not an editorial state: the admin
  // projection keeps archived definitions because it covers every state.
  const state = isApi
    ? hit.lifecycle === "archived"
      ? {
          label: "定义已归档",
          badge: "bg-slate-100 text-slate-600 border-slate-200",
        }
      : {
          label: "定义已启用",
          badge: "bg-emerald-50 text-emerald-700 border-emerald-200",
        }
    : stateCopy[hit.editorialState ?? ""] || {
        label: hit.editorialState ?? "",
        badge: "bg-slate-100 text-slate-600 border-slate-200",
      };
  const validationCopy: Record<string, { label: string; badge: string }> = {
    valid: {
      label: "校验通过",
      badge: "bg-emerald-50 text-emerald-700 border-emerald-200",
    },
    warning: {
      label: "校验告警",
      badge: "bg-amber-50 text-amber-700 border-amber-200",
    },
    invalid: {
      label: "校验无效",
      badge: "bg-rose-50 text-rose-700 border-rose-200",
    },
  };
  const validation = hit.validationState
    ? validationCopy[hit.validationState]
    : undefined;

  const title = <HighlightText text={hit.highlights.title || hit.title} />;
  const bodySnippetText =
    hit.highlights.bodyText?.trim() || hit.bodySnippet?.trim() || "";

  return (
    <div
      data-testid="search-hit-card"
      className="console-panel hover:border-[var(--console-selection-line)] p-4 transition-colors space-y-2 group"
    >
      <div className="flex items-start justify-between">
        <div className="flex items-center space-x-2 flex-wrap gap-y-1">
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-700 flex items-center space-x-1">
            <Icon name={kind.icon} size={13} />
            <span>{kind.label}</span>
          </span>
          <span
            className={`px-2 py-0.5 rounded text-[11px] font-medium border ${state.badge}`}
          >
            {state.label}
          </span>
          {validation && (
            <span
              data-testid="search-hit-validation"
              className={`px-2 py-0.5 rounded text-[11px] font-medium border ${validation.badge}`}
            >
              {validation.label}
            </span>
          )}
          <h2 className="text-sm font-semibold text-brand-700">
            {href ? (
              <a
                href={href}
                className="rounded hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                {title}
              </a>
            ) : (
              title
            )}
          </h2>
        </div>
        {href && (
          <a
            href={href}
            className="shrink-0 h-7 px-2.5 inline-flex items-center text-xs bg-brand-50 text-brand-700 hover:bg-brand-100 rounded font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            查看详情
          </a>
        )}
      </div>

      {/* Metadata attributes row. API definitions are Project-owned and
          locale-neutral, so they never borrow Space/locale/audience fields. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
        {isApi ? (
          <>
            <span>
              定义:{" "}
              <code className="bg-slate-100 px-1 py-0.5 rounded font-mono text-[11px] text-slate-700">
                {hit.apiDefinitionId}
              </code>
            </span>
            {hit.definitionRevision !== null &&
              hit.definitionRevision !== undefined && (
                <>
                  <span className="text-slate-300">•</span>
                  <span>
                    修订:{" "}
                    <span className="font-mono text-slate-700">
                      #{hit.definitionRevision}
                    </span>
                  </span>
                </>
              )}
            {hit.apiVersion && (
              <>
                <span className="text-slate-300">•</span>
                <span>
                  API 版本:{" "}
                  <span className="font-mono text-slate-700">
                    {hit.apiVersion}
                  </span>
                </span>
              </>
            )}
            {hit.openapiVersion && (
              <>
                <span className="text-slate-300">•</span>
                <span>
                  OpenAPI:{" "}
                  <span className="font-mono text-slate-700">
                    {hit.openapiVersion}
                  </span>
                </span>
              </>
            )}
          </>
        ) : (
          <>
            {hit.kind === "faq" ? (
              <>
                <span>
                  范围:{" "}
                  <strong className="font-normal text-slate-700">
                    项目 FAQ
                  </strong>
                </span>
                <span className="text-slate-300">•</span>
              </>
            ) : (
              <>
                <span>
                  空间:{" "}
                  <strong className="break-all font-normal text-slate-700">
                    {hit.spaceId}
                  </strong>
                </span>
                <span className="text-slate-300">•</span>
              </>
            )}
            <span>
              语言:{" "}
              <span className="font-mono text-slate-700">{hit.locale}</span>
            </span>
            <span className="text-slate-300">•</span>
            <span>
              受众: <span className="text-slate-700">{hit.audience}</span>
            </span>
          </>
        )}
        {hit.applicableProductVersionIds &&
          hit.applicableProductVersionIds.length > 0 && (
            <>
              <span className="text-slate-300">•</span>
              <span>
                适用版本:{" "}
                <code className="bg-slate-100 px-1 py-0.5 rounded font-mono text-[11px]">
                  {hit.applicableProductVersionIds.join(", ")}
                </code>
              </span>
            </>
          )}
      </div>

      {/* Snippet with marks */}
      {hit.kind === "faq" &&
        hit.faqCategoryIds &&
        hit.faqCategoryIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-500">
            {hit.faqCategoryIds.map((categoryId) => (
              <code
                key={categoryId}
                className="bg-slate-100 px-1 py-0.5 rounded font-mono text-[10px]"
              >
                {categoryId}
              </code>
            ))}
          </div>
        )}

      {bodySnippetText && (
        <div className="text-xs text-[var(--console-secondary)] bg-[var(--console-sidebar)]/60 p-2.5 rounded-lg border border-[var(--console-line)] leading-relaxed">
          <HighlightText text={bodySnippetText} />
        </div>
      )}
    </div>
  );
};
