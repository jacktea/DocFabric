import React, { useState, useEffect, useCallback, useMemo } from "react";
import type { Project } from "../../types.ts";
import { Icon } from "../common/Icon.tsx";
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
  useCoreConnection,
  coreBaseUrl,
  coreHeaders,
} from "../common/CoreConnection.tsx";
import {
  type SearchService,
  type ProjectSearchResult,
  type ProjectSearchHit,
  HttpSearchService,
  defaultSearchService,
} from "../../services/searchService.ts";

interface ProjectSearchViewProps {
  currentProject: Project;
  demo?: boolean;
  initialSearchTerm?: string;
  onNavigateToDocument?: (docId: string, spaceId: string) => void;
  onNavigateToFaq?: (faqId: string) => void;
  onNavigateToApi?: (apiDefinitionId: string) => void;
}

export const ProjectSearchView: React.FC<ProjectSearchViewProps> = ({
  currentProject,
  demo = false,
  initialSearchTerm = "",
  onNavigateToDocument,
  onNavigateToFaq,
  onNavigateToApi,
}) => {
  const { connection } = useCoreConnection();
  const searchService = useMemo<SearchService>(() => {
    if (demo || connection === null) {
      return defaultSearchService;
    }
    return new HttpSearchService(
      coreBaseUrl(connection),
      coreHeaders(connection),
    );
  }, [demo, connection]);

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
        setResult(res);
      } catch (err) {
        setError(viewErrorFrom(err));
      } finally {
        setLoading(false);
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

  const handleSearchSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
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
      className="flex-1 flex flex-col bg-slate-50 overflow-hidden"
      data-testid="project-search-view"
    >
      <div className="flex-1 overflow-y-auto px-6 py-6 flex flex-col space-y-5 max-w-6xl w-full mx-auto">
        {/* 1. Header & Project Scope Info */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <h1 className="text-xl font-bold text-slate-800 tracking-tight">
                项目全局搜索
              </h1>
              <span className="px-2 py-0.5 bg-brand-50 text-brand-700 font-mono text-xs rounded border border-brand-200">
                {currentProject.name} Scope
              </span>
            </div>
          </div>
          <div className="flex items-center space-x-2 text-xs text-slate-600 bg-white px-3 py-2 rounded-lg border border-slate-200 shadow-xs">
            <Icon
              name="verified_user"
              size={16}
              className="text-brand-600 shrink-0"
            />
            <span>
              {currentProject.name} 项目作用域 ·
              仅检索当前用户有权访问的已授权内容
            </span>
          </div>
        </div>

        {/* 2. Prominent Search Bar & Scope Chips */}
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm space-y-3">
          <form
            onSubmit={handleSearchSubmit}
            className="relative flex items-center"
          >
            <span className="absolute inset-y-0 left-3 flex items-center pointer-events-none text-slate-400">
              <Icon name="search" size={20} />
            </span>
            <input
              type="text"
              data-testid="project-search-input"
              className="w-full h-10 pl-10 pr-24 text-sm text-slate-800 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-brand-500 focus:bg-white focus:ring-1 focus:ring-brand-500 transition-all placeholder:text-slate-400"
              placeholder="输入关键词在项目中检索内容（支持中文分词与高亮）..."
              value={inputQ}
              onChange={(e) => setInputQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  handleClearInput();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  handleSearchSubmit();
                }
              }}
              aria-label="搜索关键词"
            />
            <div className="absolute inset-y-0 right-2 flex items-center space-x-1.5">
              {inputQ && (
                <button
                  type="button"
                  onClick={handleClearInput}
                  className="w-6 h-6 rounded flex items-center justify-center text-slate-400 hover:text-slate-600 hover:bg-slate-200 transition-colors"
                  title="清空输入"
                  aria-label="清空输入"
                >
                  <Icon name="close" size={14} />
                </button>
              )}
              <button
                type="submit"
                className="h-8 px-3 bg-brand-600 text-white rounded text-xs font-semibold hover:bg-brand-700 transition-colors flex items-center space-x-1 shadow-xs active:scale-[0.98]"
              >
                <span>搜索</span>
              </button>
            </div>
          </form>

          {/* Quick Scope Type Tags */}
          <div className="flex items-center space-x-2 pt-1 overflow-x-auto text-xs">
            <span className="text-slate-500 text-[11px] font-medium mr-1 shrink-0">
              类型范围:
            </span>
            <button
              type="button"
              data-testid="kind-chip-all"
              onClick={() => {
                setActiveKind(undefined);
                setOffset(0);
              }}
              className={`px-2.5 py-1 rounded-lg font-medium flex items-center space-x-1 transition-colors ${
                activeKind === undefined
                  ? "bg-brand-600 text-white shadow-xs"
                  : "bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200"
              }`}
            >
              <span>全部类型</span>
              <span className="font-mono text-[11px] opacity-80">
                ({result?.total ?? 0})
              </span>
            </button>

            <button
              type="button"
              data-testid="kind-chip-document"
              onClick={() => {
                setActiveKind("document");
                setOffset(0);
              }}
              className={`px-2.5 py-1 rounded-lg font-medium flex items-center space-x-1 transition-colors ${
                activeKind === "document"
                  ? "bg-brand-600 text-white shadow-xs"
                  : "bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200"
              }`}
            >
              <Icon name="description" size={14} />
              <span>文档</span>
              <span className="font-mono text-[11px] opacity-80">
                ({result?.facets.kinds.document ?? 0})
              </span>
            </button>

            <button
              type="button"
              data-testid="kind-chip-faq"
              onClick={() => {
                setActiveKind("faq");
                setOffset(0);
              }}
              className={`px-2.5 py-1 rounded-lg font-medium flex items-center space-x-1 transition-colors ${
                activeKind === "faq"
                  ? "bg-brand-600 text-white shadow-xs"
                  : "bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200"
              }`}
            >
              <Icon name="quiz" size={14} />
              <span>FAQ</span>
              <span className="font-mono text-[11px] opacity-80">
                ({result?.facets.kinds.faq ?? 0})
              </span>
            </button>

            <button
              type="button"
              data-testid="kind-chip-api_contract"
              onClick={() => {
                setActiveKind("api_contract");
                setOffset(0);
              }}
              className={`px-2.5 py-1 rounded-lg font-medium flex items-center space-x-1 transition-colors ${
                activeKind === "api_contract"
                  ? "bg-brand-600 text-white shadow-xs"
                  : "bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200"
              }`}
            >
              <Icon name="api" size={14} />
              <span>API 契约</span>
              <span className="font-mono text-[11px] opacity-80">
                ({result?.facets.kinds.api_contract ?? 0})
              </span>
            </button>

            <button
              type="button"
              data-testid="kind-chip-snippet"
              onClick={() => {
                setActiveKind("snippet");
                setOffset(0);
              }}
              className={`px-2.5 py-1 rounded-lg font-medium flex items-center space-x-1 transition-colors ${
                activeKind === "snippet"
                  ? "bg-brand-600 text-white shadow-xs"
                  : "bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200"
              }`}
            >
              <Icon name="token" size={14} />
              <span>复用内容</span>
              <span className="font-mono text-[11px] opacity-80">
                ({result?.facets.kinds.snippet ?? 0})
              </span>
            </button>
          </div>
        </div>

        {/* 3. Attribute Filters Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-3 rounded-lg border border-slate-200 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {/* Locale Filter */}
            <div className="flex items-center space-x-1">
              <label
                htmlFor="filter-locale"
                className="text-slate-500 text-[11px]"
              >
                语言:
              </label>
              <select
                id="filter-locale"
                className="h-7 px-2 bg-slate-50 border border-slate-200 rounded text-slate-700 text-xs focus:ring-1 focus:ring-brand-500 focus:outline-none"
                value={activeLocale ?? ""}
                onChange={(e) => {
                  setActiveLocale(e.target.value ? e.target.value : undefined);
                  setOffset(0);
                }}
              >
                <option value="">全部语言</option>
                <option value="zh-CN">zh-CN (简体中文)</option>
                <option value="en-US">en-US (英语)</option>
              </select>
            </div>

            {/* Editorial State Filter */}
            <div className="flex items-center space-x-1">
              <label
                htmlFor="filter-state"
                className="text-slate-500 text-[11px]"
              >
                编校状态:
              </label>
              <select
                id="filter-state"
                className="h-7 px-2 bg-slate-50 border border-slate-200 rounded text-slate-700 text-xs focus:ring-1 focus:ring-brand-500 focus:outline-none"
                value={activeState ?? ""}
                onChange={(e) => {
                  const v = e.target.value as any;
                  setActiveState(v ? v : undefined);
                  setOffset(0);
                }}
              >
                <option value="">全部状态</option>
                <option value="draft">草稿 (工作副本)</option>
                <option value="in_review">审核中</option>
                <option value="approved">已批准</option>
                <option value="archived">已归档</option>
              </select>
            </div>

            {/* Reset Filters */}
            {hasFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="text-xs text-brand-600 hover:text-brand-800 font-medium ml-2 transition-colors"
              >
                重置筛选
              </button>
            )}
          </div>

          <div className="text-[11px] text-slate-400">按相关度优先排序</div>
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
              {result.items.map((hit: ProjectSearchHit) => {
                const openable =
                  hit.kind === "faq"
                    ? Boolean(hit.faqId)
                    : hit.kind === "api_contract"
                      ? Boolean(hit.apiDefinitionId)
                      : Boolean(hit.documentId && hit.spaceId);
                return (
                  <HitCard
                    key={hit.documentKey}
                    hit={hit}
                    openable={openable}
                    onOpen={() => {
                      if (hit.kind === "api_contract") {
                        if (hit.apiDefinitionId) {
                          onNavigateToApi?.(hit.apiDefinitionId);
                        }
                        return;
                      }
                      if (hit.kind === "faq") {
                        if (hit.faqId) onNavigateToFaq?.(hit.faqId);
                        return;
                      }
                      if (
                        onNavigateToDocument &&
                        hit.documentId &&
                        hit.spaceId
                      ) {
                        onNavigateToDocument(hit.documentId, hit.spaceId);
                      }
                    }}
                  />
                );
              })}
            </div>

            {/* Pagination Footer */}
            <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between text-xs text-slate-500 gap-3">
              <div>
                显示{" "}
                <span className="font-medium text-slate-800">
                  {startItem}–{endItem}
                </span>{" "}
                / 共{" "}
                <span className="font-mono font-medium text-slate-800">
                  {totalHits}
                </span>{" "}
                条已授权内容 · 每页 {limit} 条
              </div>

              <div className="flex items-center space-x-1">
                <button
                  type="button"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - limit))}
                  className="h-8 px-2.5 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:pointer-events-none flex items-center space-x-1 shadow-2xs"
                  aria-label="上一页"
                >
                  <Icon name="chevron_left" size={16} />
                  <span>上一页</span>
                </button>
                <span className="px-2 font-mono text-xs text-slate-600">
                  第 {Math.floor(offset / limit) + 1} 页
                </span>
                <button
                  type="button"
                  disabled={offset + limit >= totalHits}
                  onClick={() => setOffset(offset + limit)}
                  className="h-8 px-2.5 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:pointer-events-none flex items-center space-x-1 shadow-2xs"
                  aria-label="下一页"
                >
                  <span>下一页</span>
                  <Icon name="chevron_right" size={16} />
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </main>
  );
};

interface HitCardProps {
  hit: ProjectSearchHit;
  openable: boolean;
  onOpen?: () => void;
}

const HitCard: React.FC<HitCardProps> = ({ hit, openable, onOpen }) => {
  const kindCopy: Record<string, { label: string; icon: string }> = {
    document: { label: "文档", icon: "description" },
    faq: { label: "FAQ", icon: "quiz" },
    api_contract: { label: "API 契约", icon: "api" },
    snippet: { label: "复用内容", icon: "token" },
  };
  const kind = kindCopy[hit.kind] || { label: hit.kind, icon: "article" };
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

  const highlightedTitle = hit.highlights.title || hit.title;

  return (
    <div
      data-testid="search-hit-card"
      className="bg-white border border-slate-200 hover:border-brand-300 rounded-xl p-4 transition-all duration-150 space-y-2 shadow-xs group"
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
          <h2
            className={`text-sm font-semibold text-brand-700 ${
              openable ? "hover:underline cursor-pointer" : ""
            }`}
            onClick={openable ? onOpen : undefined}
            dangerouslySetInnerHTML={{ __html: highlightedTitle }}
          />
        </div>
        {openable && (
          <button
            type="button"
            onClick={onOpen}
            className="h-7 px-2.5 text-xs bg-brand-50 text-brand-700 hover:bg-brand-100 rounded font-medium transition-colors opacity-0 group-hover:opacity-100"
          >
            查看详情
          </button>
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
                  <strong className="font-normal text-slate-700">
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

      {hit.bodySnippet && (
        <div
          className="text-xs text-slate-600 bg-slate-50 p-2.5 rounded-lg border border-slate-100 leading-relaxed font-mono"
          dangerouslySetInnerHTML={{ __html: hit.bodySnippet }}
        />
      )}
    </div>
  );
};
