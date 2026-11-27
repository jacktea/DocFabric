import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button, Card, CardContent, ConsoleIcon } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import type { Project } from "../../types.ts";
import {
  errorStatus,
  viewErrorFrom,
  type ViewError,
} from "../common/listStates.ts";
import { AsyncState } from "../patterns/AsyncState.tsx";
import { FilterToolbar } from "../patterns/FilterToolbar.tsx";
import { ListPage } from "../patterns/PageHeader.tsx";
import { PaginationBar } from "../patterns/PaginationBar.tsx";
import { StatusBadge, type StatusTone } from "../patterns/StatusBadge.tsx";
import { formatTruncatedId } from "../patterns/patternHelpers.ts";
import {
  projectSearchService,
  type ProjectSearchHit,
  type ProjectSearchResult,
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
  const [offset, setOffset] = useState(0);
  const limit = 20;

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ViewError | null>(null);
  const [result, setResult] = useState<ProjectSearchResult | null>(null);
  const latestSearch = useRef(0);
  const pendingController = useRef<AbortController | null>(null);

  const doSearch = useCallback(
    async (
      qVal: string,
      kindVal?: "document" | "faq" | "api_contract" | "snippet",
      spaceVal?: string,
      localeVal?: string,
      stateVal?: "draft" | "in_review" | "approved" | "archived",
      offsetVal: number = 0,
    ) => {
      if (!currentProject.id) return;
      pendingController.current?.abort();
      const controller = new AbortController();
      pendingController.current = controller;
      // The initial browse can still be in flight when the focused form is submitted.
      const request = ++latestSearch.current;
      setLoading(true);
      setError(null);
      try {
        const res = await searchService.search(
          currentProject.id,
          {
            q: qVal,
            kind: kindVal,
            spaceId: spaceVal,
            locale: localeVal,
            editorialState: stateVal,
            offset: offsetVal,
            limit,
          },
          controller.signal,
        );
        if (!controller.signal.aborted && request === latestSearch.current) {
          setResult(res);
        }
      } catch (err) {
        if (!controller.signal.aborted && request === latestSearch.current) {
          setError(viewErrorFrom(err));
        }
      } finally {
        if (!controller.signal.aborted && request === latestSearch.current) {
          setLoading(false);
        }
      }
    },
    [searchService, currentProject.id, limit],
  );

  useEffect(() => {
    void doSearch(
      activeQ,
      activeKind,
      activeSpaceId,
      activeLocale,
      activeState,
      offset,
    );
    return () => {
      pendingController.current?.abort();
    };
  }, [
    doSearch,
    activeQ,
    activeKind,
    activeSpaceId,
    activeLocale,
    activeState,
    offset,
  ]);

  const handleSearchSubmit = () => {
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
    setOffset(0);
  };

  const handleResetAll = () => {
    handleClearInput();
    handleResetFilters();
  };

  const hasFilters = Boolean(
    activeKind || activeSpaceId || activeLocale || activeState,
  );
  const hasConditions = Boolean(activeQ || hasFilters);

  const totalHits = result?.total ?? 0;
  const startItem = totalHits === 0 ? 0 : offset + 1;
  const endItem = Math.min(offset + limit, totalHits);

  const kindChips: Array<{
    kind: "document" | "faq" | "api_contract" | "snippet" | undefined;
    testId: string;
    label: string;
    count: number;
    icon: string | null;
  }> = [
    {
      kind: undefined,
      testId: "kind-chip-all",
      label: "全部类型",
      count: result?.total ?? 0,
      icon: null,
    },
    {
      kind: "document",
      testId: "kind-chip-document",
      label: "文档",
      count: result?.facets.kinds.document ?? 0,
      icon: "description",
    },
    {
      kind: "faq",
      testId: "kind-chip-faq",
      label: "FAQ",
      count: result?.facets.kinds.faq ?? 0,
      icon: "quiz",
    },
    {
      kind: "api_contract",
      testId: "kind-chip-api_contract",
      label: "API 契约",
      count: result?.facets.kinds.api_contract ?? 0,
      icon: "api",
    },
    {
      kind: "snippet",
      testId: "kind-chip-snippet",
      label: "复用内容",
      count: result?.facets.kinds.snippet ?? 0,
      icon: "token",
    },
  ];

  return (
    <ListPage
      data-testid="project-search-view"
      header={{
        title: "项目全局搜索",
        description: `${currentProject.name} 项目作用域 · 仅检索当前用户有权访问的已授权内容`,
        meta: (
          <StatusBadge tone="accent" icon="verified_user">
            已授权内容范围
          </StatusBadge>
        ),
      }}
      toolbar={
        <div className="space-y-3">
          <FilterToolbar
            searchValue={inputQ}
            onSearchChange={setInputQ}
            onSearchSubmit={handleSearchSubmit}
            onSearchClear={handleClearInput}
            searchInputRef={searchInputRef}
            searchInputTestId="project-search-input"
            searchPlaceholder="输入关键词在项目中检索内容（支持中文分词与高亮）..."
            searchAriaLabel="搜索关键词"
            submitLabel="搜索"
            hasActiveFilters={hasFilters}
            onReset={handleResetFilters}
            trailing="按相关度优先排序"
            filters={[
              {
                id: "filter-locale",
                label: "语言",
                value: activeLocale ?? "",
                onChange: (val) => {
                  setActiveLocale(val || undefined);
                  setOffset(0);
                },
                className: "w-36",
                options: [
                  { value: "", label: "全部语言" },
                  { value: "zh-CN", label: "zh-CN (简体中文)" },
                  { value: "en-US", label: "en-US (英语)" },
                ],
              },
              {
                id: "filter-state",
                label: "编校状态",
                value: activeState ?? "",
                onChange: (val) => {
                  setActiveState(
                    val
                      ? (val as "draft" | "in_review" | "approved" | "archived")
                      : undefined,
                  );
                  setOffset(0);
                },
                className: "w-36",
                options: [
                  { value: "", label: "全部状态" },
                  { value: "draft", label: "草稿 (工作副本)" },
                  { value: "in_review", label: "审核中" },
                  { value: "approved", label: "已批准" },
                  { value: "archived", label: "已归档" },
                ],
              },
            ]}
          />

          <Card className="gap-0 py-0 shadow-xs">
            <CardContent className="flex items-center gap-2 overflow-x-auto px-4 py-2.5 text-xs whitespace-nowrap">
              <span className="mr-1 shrink-0 text-xs font-medium text-muted-foreground">
                类型范围:
              </span>
              {kindChips.map((chip) => {
                const active = activeKind === chip.kind;
                return (
                  <Button
                    key={chip.testId}
                    type="button"
                    size="sm"
                    variant={active ? "secondary" : "outline"}
                    data-testid={chip.testId}
                    aria-pressed={active}
                    onClick={() => {
                      setActiveKind(chip.kind);
                      setOffset(0);
                    }}
                    className={cn(
                      "gap-1.5",
                      active &&
                        "border-primary/35 bg-accent text-accent-foreground",
                    )}
                  >
                    {chip.icon && <ConsoleIcon name={chip.icon} size={14} />}
                    <span>{chip.label}</span>
                    <span className="font-mono text-[11px] tabular-nums opacity-80">
                      ({chip.count})
                    </span>
                  </Button>
                );
              })}
            </CardContent>
          </Card>
        </div>
      }
      footer={
        !loading && !error && result && result.items.length > 0 ? (
          <Card className="gap-0 overflow-hidden py-0 shadow-xs">
            <PaginationBar
              className="border-t-0"
              summary={
                <>
                  显示{" "}
                  <span className="font-medium text-foreground">
                    {startItem}–{endItem}
                  </span>{" "}
                  / 共{" "}
                  <span className="font-mono font-medium text-foreground">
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
          </Card>
        ) : undefined
      }
    >
      {loading ? (
        <AsyncState
          state="loading"
          variant="compact"
          loadingLabel="正在检索已授权知识资产..."
        />
      ) : error ? (
        <AsyncState
          error={error}
          title={errorStatus(error.err) === 503 ? "检索服务不可用" : "检索失败"}
          primaryAction={{
            label: "重试检索",
            onClick: () =>
              void doSearch(
                activeQ,
                activeKind,
                activeSpaceId,
                activeLocale,
                activeState,
                offset,
              ),
          }}
        />
      ) : result && result.items.length === 0 ? (
        <Card className="shadow-xs">
          <CardContent className="p-0">
            <AsyncState
              state="no-results"
              title={
                activeQ
                  ? `未找到与“${activeQ}”匹配的已授权内容`
                  : "未找到匹配的内容"
              }
              description="请调整搜索关键词或清除部分筛选条件后重试。"
              primaryAction={
                hasConditions
                  ? {
                      label: "清空搜索与筛选条件",
                      onClick: handleResetAll,
                    }
                  : undefined
              }
            />
          </CardContent>
        </Card>
      ) : result ? (
        <div className="space-y-3">
          {result.searchMode && (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>当前检索方式</span>
              <StatusBadge
                tone={result.searchMode === "hybrid" ? "info" : "neutral"}
                data-testid="search-mode-badge"
              >
                {result.searchMode === "hybrid"
                  ? "混合语义检索"
                  : "关键词回退检索"}
              </StatusBadge>
            </div>
          )}
          {result.items.map((hit) => (
            <HitCard
              key={hit.documentKey}
              hit={hit}
              href={projectSearchHitHref(currentProject.id, hit, demo)}
            />
          ))}
        </div>
      ) : null}
    </ListPage>
  );
};

interface HitCardProps {
  hit: ProjectSearchHit;
  href?: string;
}

const HitCard: React.FC<HitCardProps> = ({ hit, href }) => {
  const kind = searchKindCopy[hit.kind] || { label: hit.kind, icon: "article" };
  const isApi = hit.kind === "api_contract";

  const stateCopy: Record<string, { label: string; tone: StatusTone }> = {
    draft: { label: "草稿 · 工作副本", tone: "info" },
    in_review: { label: "审核中", tone: "warning" },
    approved: {
      label: `已批准${hit.approvedRevision ? ` · #${hit.approvedRevision}` : ""}`,
      tone: "success",
    },
    archived: { label: "已归档", tone: "neutral" },
  };
  // API definitions have a lifecycle, not an editorial state: the admin
  // projection keeps archived definitions because it covers every state.
  const state = isApi
    ? hit.lifecycle === "archived"
      ? { label: "定义已归档", tone: "neutral" as const }
      : { label: "定义已启用", tone: "success" as const }
    : stateCopy[hit.editorialState ?? ""] || {
        label: hit.editorialState ?? "",
        tone: "neutral" as const,
      };
  const validationCopy: Record<string, { label: string; tone: StatusTone }> = {
    valid: { label: "校验通过", tone: "success" },
    warning: { label: "校验告警", tone: "warning" },
    invalid: { label: "校验无效", tone: "danger" },
  };
  const validation = hit.validationState
    ? validationCopy[hit.validationState]
    : undefined;

  const title = <HighlightText text={hit.highlights.title || hit.title} />;
  const bodySnippetText =
    hit.highlights.bodyText?.trim() || hit.bodySnippet?.trim() || "";

  return (
    <Card
      data-testid="search-hit-card"
      className="group gap-0 py-0 shadow-xs transition-colors hover:border-primary/35"
    >
      <CardContent className="space-y-2 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="neutral" icon={kind.icon}>
              {kind.label}
            </StatusBadge>
            <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
            {validation && (
              <StatusBadge
                data-testid="search-hit-validation"
                tone={validation.tone}
              >
                {validation.label}
              </StatusBadge>
            )}
            <h2 className="text-sm font-semibold text-primary">
              {href ? (
                <a
                  href={href}
                  className="rounded hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {title}
                </a>
              ) : (
                title
              )}
            </h2>
          </div>
          {href && (
            <Button
              asChild
              variant="secondary"
              size="xs"
              className="h-7 shrink-0 bg-accent px-2.5 text-primary hover:bg-accent/80"
            >
              <a href={href}>查看详情</a>
            </Button>
          )}
        </div>

        {hit.headingPath && hit.headingPath.length > 0 && (
          <div
            data-testid="search-hit-heading-path"
            className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
          >
            <span>章节:</span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-foreground">
              {hit.headingPath.join(" › ")}
            </span>
            {hit.blockId && (
              <span className="font-mono text-[11px] text-muted-foreground">
                #{hit.blockId}
              </span>
            )}
          </div>
        )}

        {/* Metadata attributes row. API definitions are Project-owned and
            locale-neutral, so they never borrow Space/locale/audience fields. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {isApi ? (
            <>
              <span>
                定义:{" "}
                <span className="font-medium text-foreground">
                  {hit.apiDefinitionName || hit.title}
                </span>
              </span>
              {hit.definitionRevision !== null &&
                hit.definitionRevision !== undefined && (
                  <>
                    <span className="text-border">•</span>
                    <span>
                      修订:{" "}
                      <span className="font-mono text-foreground">
                        #{hit.definitionRevision}
                      </span>
                    </span>
                  </>
                )}
              {hit.apiVersion && (
                <>
                  <span className="text-border">•</span>
                  <span>
                    API 版本:{" "}
                    <span className="font-mono text-foreground">
                      {hit.apiVersion}
                    </span>
                  </span>
                </>
              )}
              {hit.openapiVersion && (
                <>
                  <span className="text-border">•</span>
                  <span>
                    OpenAPI:{" "}
                    <span className="font-mono text-foreground">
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
                    <strong className="font-normal text-foreground">
                      项目 FAQ
                    </strong>
                  </span>
                  <span className="text-border">•</span>
                </>
              ) : (
                <>
                  <span>
                    空间:{" "}
                    <strong className="font-normal text-foreground">
                      {hit.spaceName ??
                        (hit.spaceId
                          ? formatTruncatedId(hit.spaceId)
                          : "未知空间")}
                    </strong>
                  </span>
                  <span className="text-border">•</span>
                </>
              )}
              <span>
                语言:{" "}
                <span className="font-mono text-foreground">{hit.locale}</span>
              </span>
              <span className="text-border">•</span>
              <span>
                受众: <span className="text-foreground">{hit.audience}</span>
              </span>
            </>
          )}
        </div>

        {/* Snippet with marks */}
        {hit.kind === "faq" &&
          ((hit.faqCategoryNames && hit.faqCategoryNames.length > 0) ||
            (hit.faqCategoryIds && hit.faqCategoryIds.length > 0)) && (
            <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
              {(hit.faqCategoryNames?.length
                ? hit.faqCategoryNames
                : (hit.faqCategoryIds ?? []).map((id) => formatTruncatedId(id))
              ).map((label, idx) => (
                <span
                  key={`${hit.faqCategoryIds?.[idx] ?? label}-${idx}`}
                  className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground"
                >
                  {label}
                </span>
              ))}
            </div>
          )}

        {bodySnippetText && (
          <div className="rounded-lg border border-border bg-muted/60 p-2.5 text-xs leading-relaxed text-secondary-foreground">
            <HighlightText text={bodySnippetText} />
          </div>
        )}
      </CardContent>
    </Card>
  );
};
