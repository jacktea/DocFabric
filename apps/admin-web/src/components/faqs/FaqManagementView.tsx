import React, { useState, useEffect, useMemo, useRef } from "react";
import type { Project } from "../../types.ts";
import type {
  CoreFaq,
  CoreFaqCategory,
  FaqVariantDisplayState,
  FaqService,
} from "../../services/faqService.ts";
import {
  HttpFaqService,
  FAQ_STATE_LABELS,
  idempotencyKey,
} from "../../services/faqService.ts";
import {
  FAQ_SEARCH_DEBOUNCE_MS,
  faqRows,
  faqStatusStats,
  filterFaqRows,
  sortCategoriesForDisplay,
  splitCategoriesByLifecycle,
  type FaqRow,
} from "./faqList.ts";
import { notifyNavCountsChanged } from "../../utils/navCounts.ts";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
} from "@docfabric/ui";
import {
  AsyncState,
  ConfirmAction,
  DataTable,
  DialogTitleWithHelp,
  FormActions,
  FormField,
  ListPage,
  PaginationBar,
  Section,
  StatusBadge,
  TableRowActions,
  type ContextBannerProps,
  type DataTableColumn,
  type StatusTone,
} from "../patterns/index.ts";
import {
  HttpTrashService,
  type ProjectFaqTrashList,
  type TrashService,
  type TrashedFaqItem,
  type TrashedFaqVariantItem,
} from "../../services/trashService.ts";
import { DeleteFaqModal } from "../trash/DeleteDocumentModal.tsx";
import {
  EmptyTrashDialog,
  PurgeConfirmDialog,
} from "../trash/TrashConfirmDialogs.tsx";
import {
  faqTrashCount,
  formatTrashDateTime,
} from "../trash/trashFormatters.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import {
  type ProjectSearchResult,
  type ProjectSearchHit,
  defaultSearchService,
  HttpSearchService,
  type SearchService,
} from "../../services/searchService.ts";
import { CreateFaqModal } from "./CreateFaqModal.tsx";
import { AUDIENCE_LABELS } from "../sites/siteAccess.ts";
import {
  aiService as defaultAiService,
  type AiJob,
  type AiService,
  type ProjectAiSettings,
} from "../../services/aiService.ts";
import {
  createAiCrossEntityService,
  type AiCrossEntityService,
} from "../../services/aiCrossEntityService.ts";
import {
  HttpDocumentService,
  type DocumentService,
} from "../../services/documentService.ts";
import { GenerateFaqDraftsModal } from "../ai/GenerateFaqDraftsModal.tsx";
import {
  FaqAiJobsBanner,
  hasVisibleFaqAiJobs,
} from "../ai/FaqAiJobsBanner.tsx";
import { canUseFaqDraftGeneration } from "../ai/faqDraftGenerationModel.ts";
import { demoServices } from "../../services/demoServices.ts";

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
  const tones: Record<FaqVariantDisplayState, StatusTone> = {
    draft: "warning",
    in_review: "info",
    approved: "success",
    archived: "neutral",
  };
  return (
    <StatusBadge tone={tones[state]} dot>
      {FAQ_STATE_LABELS[state]}
      {state === "in_review" && reviewRevision != null && (
        <span className="text-[9px]">·审核 #{reviewRevision}</span>
      )}
      {state !== "in_review" && revision != null && (
        <span className="text-[9px]">·修订 #{revision}</span>
      )}
    </StatusBadge>
  );
};

interface FaqManagementViewProps {
  currentProject: Project;
  faqService?: FaqService;
  trashService?: TrashService;
  searchService?: SearchService;
  aiService?: AiService;
  aiCrossEntityService?: AiCrossEntityService;
  documentService?: DocumentService;
  projectAiSettings?: ProjectAiSettings | null;
  demo?: boolean;
  onOpenEditor: (faqId: string, locale?: string) => void;
}

/**
 * P5-T003 FAQ 管理（对应选定原型 ada5d4798422499096023a1174c57049 + 冻结修正）：
 * canonical ProjectAppShell 内的项目级 FAQ 列表；不归 Space、无 Primary 分类、
 * 分类列是普通 chips；站点使用在 P5-T004 前显式「未接入」，不读取 Publication。
 */
export const FaqManagementView: React.FC<FaqManagementViewProps> = ({
  currentProject,
  faqService,
  trashService: injectedTrashService,
  searchService: injectedSearchService,
  aiService: injectedAiService,
  aiCrossEntityService: injectedAiCrossEntityService,
  documentService: injectedDocumentService,
  projectAiSettings: injectedProjectAiSettings,
  demo = false,
  onOpenEditor,
}) => {
  const demoMode = demo;
  const baseService = useMemo(
    () =>
      faqService ??
      (demoMode
        ? demoServices().faq()
        : new HttpFaqService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [faqService, demoMode],
  );
  const service = baseService;
  const trashService = useMemo<TrashService>(
    () =>
      injectedTrashService ??
      (demoMode
        ? demoServices().trash()
        : new HttpTrashService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedTrashService, demoMode],
  );
  const searchService = useMemo<SearchService>(
    () =>
      injectedSearchService ??
      (demoMode
        ? defaultSearchService
        : new HttpSearchService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedSearchService, demoMode],
  );
  const effectiveAiService = useMemo<AiService>(
    () =>
      injectedAiService ?? (demoMode ? demoServices().ai() : defaultAiService),
    [injectedAiService, demoMode],
  );
  const effectiveAiCrossEntityService = useMemo<AiCrossEntityService>(
    () => injectedAiCrossEntityService ?? createAiCrossEntityService(demoMode),
    [injectedAiCrossEntityService, demoMode],
  );
  const effectiveDocumentService = useMemo<DocumentService>(
    () =>
      injectedDocumentService ??
      (demoMode
        ? demoServices().document()
        : new HttpDocumentService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedDocumentService, demoMode],
  );

  const [faqs, setFaqs] = useState<CoreFaq[]>([]);
  const [categories, setCategories] = useState<CoreFaqCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const listSeq = useRef(0);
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

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "all" | FaqVariantDisplayState
  >("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [audienceFilter, setAudienceFilter] = useState<string>("all");
  const [localeFilter, setLocaleFilter] = useState<string>("all");
  const [displayLocale, setDisplayLocale] = useState(
    currentProject.defaultLocale || "zh-CN",
  );
  const [cursorStack, setCursorStack] = useState<(string | null)[]>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listTotal, setListTotal] = useState(0);
  const [faqStats, setFaqStats] = useState<ReturnType<typeof faqStatusStats>>(
    () => ({
      total: 0,
      draft: 0,
      in_review: 0,
      approved: 0,
      archived: 0,
      uncategorized: 0,
      stateUnavailable: 0,
    }),
  );
  const activeCursor = cursorStack[pageIndex] ?? null;

  const [createOpen, setCreateOpen] = useState(false);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [aiSettingsError, setAiSettingsError] = useState<string | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [loadedProjectAiSettings, setLoadedProjectAiSettings] =
    useState<ProjectAiSettings | null>(injectedProjectAiSettings ?? null);

  useEffect(() => {
    if (injectedProjectAiSettings !== undefined) {
      setLoadedProjectAiSettings(injectedProjectAiSettings);
      return;
    }
    let live = true;
    void effectiveAiService
      .getProjectAiSettings(currentProject.id)
      .then((res) => {
        if (!live) return;
        setAiSettingsError(null);
        setLoadedProjectAiSettings(res.value);
      })
      .catch((failure: unknown) => {
        if (!live) return;
        setLoadedProjectAiSettings(null);
        setAiSettingsError(optionalLoadFailure(failure, "项目 AI 设置"));
      });
    return () => {
      live = false;
    };
  }, [currentProject.id, effectiveAiService, injectedProjectAiSettings]);
  const effectiveProjectAiSettings =
    injectedProjectAiSettings ?? loadedProjectAiSettings;
  const canGenerateFaq = canUseFaqDraftGeneration({
    projectStatus: currentProject.status,
    projectRole: currentProject.role,
    organizationAiEnabled: effectiveProjectAiSettings?.organizationAiEnabled,
    authoringEnabled: effectiveProjectAiSettings?.authoringEnabled,
    demo: demoMode,
  });
  const [faqAiJobs, setFaqAiJobs] = useState<AiJob[]>([]);
  const [faqGenModalState, setFaqGenModalState] = useState<{
    open: boolean;
    initialJob: AiJob | null;
  }>({ open: false, initialJob: null });
  const faqGenBtnRef = useRef<HTMLButtonElement | null>(null);
  const loadFaqAiJobs = React.useCallback(async () => {
    if (!canGenerateFaq) {
      setFaqAiJobs([]);
      return;
    }
    try {
      const res = await effectiveAiCrossEntityService.listProjectAiJobs(
        currentProject.id,
        { jobType: "generate_faq_drafts", limit: 20 },
      );
      if (active.current) setFaqAiJobs(res.items);
    } catch {
      /* 任务列表读取失败不阻断 FAQ 主列表 */
    }
  }, [canGenerateFaq, currentProject.id, effectiveAiCrossEntityService]);

  useEffect(() => {
    void loadFaqAiJobs();
  }, [loadFaqAiJobs]);
  const [viewTab, setViewTab] = useState<"list" | "trash">("list");
  const [trashSubTab, setTrashSubTab] = useState<"faqs" | "variants">("faqs");
  const [trash, setTrash] = useState<ProjectFaqTrashList | null>(null);
  const [trashLoading, setTrashLoading] = useState(false);
  const [trashError, setTrashError] = useState<string | null>(null);
  const [trashFeedback, setTrashFeedback] = useState<string | null>(null);
  const [trashBusyKey, setTrashBusyKey] = useState<string | null>(null);
  const [deleteFaqTarget, setDeleteFaqTarget] = useState<{
    faq: CoreFaq;
    question: string;
  } | null>(null);
  const [purgeFaqTarget, setPurgeFaqTarget] = useState<TrashedFaqItem | null>(
    null,
  );
  const [purgeFaqVariantTarget, setPurgeFaqVariantTarget] =
    useState<TrashedFaqVariantItem | null>(null);
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false);
  const [emptyTrashBusy, setEmptyTrashBusy] = useState(false);
  const [emptyTrashError, setEmptyTrashError] = useState<string | null>(null);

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

  const loadTrash = React.useCallback(async () => {
    setTrashLoading(true);
    setTrashError(null);
    try {
      const list = await trashService.listProjectFaqTrash(currentProject.id);
      setTrash(list);
    } catch (err) {
      setTrashError(err instanceof Error ? err.message : "加载 FAQ 回收站失败");
    } finally {
      setTrashLoading(false);
    }
  }, [currentProject.id, trashService]);

  const loadCategories = React.useCallback(async () => {
    try {
      setCategories(await service.listFaqCategories(currentProject.id));
    } catch {
      if (active.current) setCategories([]);
    }
  }, [currentProject.id, service]);

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  useEffect(() => {
    void loadTrash();
  }, [loadTrash]);

  // 统计口径独立于当前页：用完整游标读取逐条计数（不渲染、不固定 50 条截断）。
  const loadStats = React.useCallback(
    async (signal: AbortSignal) => {
      let cursor: string | undefined;
      const rows: FaqRow[] = [];
      do {
        signal.throwIfAborted();
        const page = await service.listFaqs(
          currentProject.id,
          { limit: 100, cursor },
          signal,
        );
        rows.push(...faqRows(page.items, displayLocale));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      if (!signal.aborted) {
        setFaqStats(faqStatusStats(rows));
        setStatsError(null);
      }
    },
    [currentProject.id, displayLocale, service],
  );

  const load = React.useCallback(async () => {
    const seq = ++listSeq.current;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    try {
      const filter =
        categoryFilter === "all"
          ? {}
          : categoryFilter === "uncategorized"
            ? { uncategorized: true as const }
            : { categoryId: categoryFilter };
      const page = await service.listFaqs(
        currentProject.id,
        {
          limit: PAGE_SIZE,
          cursor: activeCursor ?? undefined,
          ...filter,
          ...(statusFilter !== "all" && statusFilter !== "archived"
            ? { editorialState: statusFilter }
            : {}),
          ...(audienceFilter !== "all" ? { audience: audienceFilter } : {}),
          ...(localeFilter !== "all" ? { locale: localeFilter } : {}),
          sort: "id",
          order: "asc",
        },
        controller.signal,
      );
      if (seq !== listSeq.current || controller.signal.aborted) return;
      setFaqs(page.items);
      setNextCursor(page.nextCursor);
      setListTotal(page.total ?? page.items.length);
    } catch (e) {
      if (seq !== listSeq.current || controller.signal.aborted) return;
      setFaqs([]);
      setNextCursor(null);
      setListTotal(0);
      setError(viewErrorFrom(e));
    } finally {
      if (seq === listSeq.current) setLoading(false);
    }
  }, [
    activeCursor,
    audienceFilter,
    categoryFilter,
    currentProject.id,
    localeFilter,
    service,
    statusFilter,
  ]);

  useEffect(() => {
    void load();
    return () => {
      listSeq.current++;
    };
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    void loadStats(controller.signal).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      setStatsError(optionalLoadFailure(failure, "FAQ 编校统计") ?? null);
    });
    return () => controller.abort();
  }, [loadStats]);

  useEffect(() => {
    const trimmed = search.trim();
    if (trimmed === "") {
      setAppliedSearch("");
      setSearchOffset(0);
      return;
    }
    const timer = window.setTimeout(() => {
      setAppliedSearch(trimmed);
      setSearchOffset(0);
    }, FAQ_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (appliedSearch === "") {
      setSearchResult(null);
      setSearchError(null);
      setSearchLoading(false);
      return;
    }
    const controller = new AbortController();
    setSearchResult(null);
    setSearchLoading(true);
    setSearchError(null);
    const categoryId =
      categoryFilter !== "all" && categoryFilter !== "uncategorized"
        ? categoryFilter
        : undefined;
    searchService
      .search(
        currentProject.id,
        {
          q: appliedSearch,
          kind: "faq",
          categoryId,
          locale: localeFilter !== "all" ? localeFilter : undefined,
          editorialState: statusFilter !== "all" ? statusFilter : undefined,
          offset: searchOffset,
          limit: SEARCH_PAGE_SIZE,
        },
        controller.signal,
      )
      .then((result) => {
        if (!controller.signal.aborted) setSearchResult(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setSearchError(viewErrorFrom(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setSearchLoading(false);
      });
    return () => controller.abort();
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
  const stats = faqStats;
  // The list page already applied editorialState/audience/locale/category on
  // the server; archived has no query parameter and remains a page-local
  // projection, so every row stays reachable by paging.
  const filtered = useMemo(
    () =>
      filterFaqRows(rows, {
        status: statusFilter,
        ...(statusFilter === "archived"
          ? { audience: audienceFilter, locale: localeFilter }
          : {}),
      }),
    [rows, statusFilter, audienceFilter, localeFilter],
  );

  const pageRows = filtered;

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

  // 显示语言只列项目默认语种与 FAQ 实际存在的语言，不维护固定白名单。
  const displayLocaleOptions = useMemo(() => {
    const seen = new Set(localeOptions);
    seen.add(currentProject.defaultLocale || "zh-CN");
    return [...seen].sort();
  }, [localeOptions, currentProject.defaultLocale]);

  const handleCreate = async (
    input: Parameters<FaqService["createFaq"]>[1],
    key: string,
  ) => {
    const created = await service.createFaq(currentProject.id, input, key);
    // 侧栏 FAQ 徽标读取全量列表；创建成功后局部刷新，不要求整页刷新。
    notifyNavCountsChanged("faq");
    if (!active.current) return;
    setCreateOpen(false);
    onOpenEditor(created.faqId);
  };

  const hasFilter =
    search.trim() !== "" ||
    appliedSearch !== "" ||
    statusFilter !== "all" ||
    categoryFilter !== "all" ||
    audienceFilter !== "all" ||
    localeFilter !== "all";

  const resetFilters = React.useCallback(() => {
    setSearch("");
    setAppliedSearch("");
    setSearchOffset(0);
    setStatusFilter("all");
    setCategoryFilter("all");
    setAudienceFilter("all");
    setLocaleFilter("all");
    setCursorStack([null]);
    setPageIndex(0);
  }, []);

  const onOpenEditorRef = useRef(onOpenEditor);
  onOpenEditorRef.current = onOpenEditor;
  const faqsRef = useRef(faqs);
  faqsRef.current = faqs;
  const loadRef = useRef(load);
  loadRef.current = load;
  const loadTrashRef = useRef(loadTrash);
  loadTrashRef.current = loadTrash;
  const getFaqRowKey = React.useCallback((row: FaqRow) => row.faqId, []);
  const getSearchHitRowKey = React.useCallback(
    (hit: ProjectSearchHit) => hit.documentKey,
    [],
  );
  const getTrashedFaqRowKey = React.useCallback(
    (item: TrashedFaqItem) => item.faqId,
    [],
  );
  const getTrashedFaqVariantRowKey = React.useCallback(
    (item: TrashedFaqVariantItem) => `${item.faqId}:${item.locale}`,
    [],
  );

  const categoryChips = React.useCallback(
    (items: { id: string; label: string }[]) =>
      items.length ? (
        <div className="flex min-w-32 flex-wrap gap-1">
          {items.map(({ id, label }) => (
            <StatusBadge key={id}>{label}</StatusBadge>
          ))}
        </div>
      ) : (
        <span className="text-muted-foreground">未分类</span>
      ),
    [],
  );

  const questionCell = React.useCallback(
    (title: string, detail: string, id?: string | null) => (
      <div className="min-w-56 max-w-96 whitespace-normal">
        {id ? (
          <Button
            variant="link"
            onClick={() => onOpenEditorRef.current(id)}
            className="h-auto justify-start whitespace-normal px-0 py-0.5 text-left [overflow-wrap:anywhere]"
          >
            Q: {title}
          </Button>
        ) : (
          <p className="[overflow-wrap:anywhere]">{title}</p>
        )}
        {detail && (
          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {detail}
          </p>
        )}
      </div>
    ),
    [],
  );

  const columns: DataTableColumn<FaqRow>[] = useMemo<DataTableColumn<FaqRow>[]>(
    () => [
      {
        id: "question",
        header: "问题",
        cell: (row) =>
          row.variant
            ? questionCell(
                row.variant.question,
                `受众 ${row.variant.audience ? (AUDIENCE_LABELS[row.variant.audience] ?? row.variant.audience) : "未设置"}${row.otherLocales.length ? ` · 其他语言 ${row.otherLocales.join(" / ")}` : ""}`,
                row.faqId,
              )
            : questionCell(
                `该语言（${row.locales.join(" / ")}）无对应摘要`,
                "",
                row.faqId,
              ),
      },
      {
        id: "status",
        header: "编校状态",
        cell: (row) =>
          row.variant ? (
            <FaqStateChip
              state={row.variant.editorialState}
              revision={row.variant.approvedRevision}
              reviewRevision={row.variant.reviewRevision}
            />
          ) : (
            <StatusBadge>状态未提供</StatusBadge>
          ),
      },
      {
        id: "categories",
        header: "FAQ 分类",
        cell: (row) =>
          categoryChips(
            row.categories.map((category) => ({
              id: category.categoryId,
              label: category.name,
            })),
          ),
      },
      { id: "locale", header: "语言", cell: (row) => row.locales.join(" / ") },
      {
        id: "site",
        header: "站点使用",
        cell: () => <StatusBadge>未接入</StatusBadge>,
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (row) => {
          const question = row.variant?.question ?? row.faqId;
          const disabledReason = !canWrite
            ? currentProject.status === "archived"
              ? "项目已归档，不可删除 FAQ"
              : "当前角色仅有只读权限，不可删除 FAQ"
            : undefined;
          return (
            <TableRowActions
              inlineActions={[
                {
                  id: "open-faq",
                  label: "编辑",
                  onClick: () => onOpenEditorRef.current(row.faqId),
                },
              ]}
              overflowAriaLabel={`更多操作：${question}`}
              overflowTestId={`faq-more-${row.faqId}`}
              overflowActions={[
                {
                  id: "edit-faq",
                  label: "编辑 FAQ",
                  icon: "edit",
                  onSelect: () => onOpenEditorRef.current(row.faqId),
                },
                {
                  id: "delete-faq",
                  label: "删除 FAQ",
                  icon: "delete",
                  variant: "destructive",
                  disabled: !canWrite,
                  disabledReason,
                  dataTestId: `faq-delete-${row.faqId}`,
                  onSelect: () => {
                    const found = faqsRef.current.find(
                      (f) => f.faqId === row.faqId,
                    );
                    if (found) {
                      setDeleteFaqTarget({ faq: found, question });
                    }
                  },
                },
              ]}
            />
          );
        },
      },
    ],
    [canWrite, categoryChips, currentProject.status, questionCell],
  );
  const searchColumns: DataTableColumn<ProjectSearchHit>[] = useMemo<
    DataTableColumn<ProjectSearchHit>[]
  >(
    () => [
      {
        id: "question",
        header: "问题",
        cell: (hit) =>
          questionCell(
            hit.title,
            `${hit.bodySnippet.slice(0, 160)} · 受众 ${hit.audience ? (AUDIENCE_LABELS[hit.audience] ?? hit.audience) : "未设置"}`,
            hit.faqId,
          ),
      },
      {
        id: "status",
        header: "编校状态",
        cell: (hit) => (
          <FaqStateChip
            state={hit.editorialState as FaqVariantDisplayState}
            revision={hit.approvedRevision}
            reviewRevision={hit.reviewRevision}
          />
        ),
      },
      {
        id: "categories",
        header: "FAQ 分类",
        cell: (hit) =>
          categoryChips(
            (hit.faqCategoryIds ?? []).map((id, idx) => ({
              id,
              label: categoryNames.get(id) ?? hit.faqCategoryNames?.[idx] ?? id,
            })),
          ),
      },
      { id: "locale", header: "语言", cell: (hit) => hit.locale },
      {
        id: "site",
        header: "站点使用",
        cell: () => <StatusBadge>未接入</StatusBadge>,
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (row) => {
          const targetFaqId = row.faqId ?? row.documentKey;
          const question = row.title || targetFaqId;
          const disabledReason = !canWrite
            ? currentProject.status === "archived"
              ? "项目已归档，不可删除 FAQ"
              : "当前角色仅有只读权限，不可删除 FAQ"
            : undefined;
          return (
            <TableRowActions
              inlineActions={[
                {
                  id: "open-faq",
                  label: "编辑",
                  onClick: () => onOpenEditorRef.current(targetFaqId),
                },
              ]}
              overflowAriaLabel={`更多操作：${question}`}
              overflowTestId={`faq-more-${targetFaqId}`}
              overflowActions={[
                {
                  id: "edit-faq",
                  label: "编辑 FAQ",
                  icon: "edit",
                  onSelect: () => onOpenEditorRef.current(targetFaqId),
                },
                {
                  id: "delete-faq",
                  label: "删除 FAQ",
                  icon: "delete",
                  variant: "destructive",
                  disabled: !canWrite,
                  disabledReason,
                  dataTestId: `faq-delete-${targetFaqId}`,
                  onSelect: () => {
                    const found = faqsRef.current.find(
                      (f) => f.faqId === targetFaqId,
                    );
                    if (found) {
                      setDeleteFaqTarget({ faq: found, question });
                    }
                  },
                },
              ]}
            />
          );
        },
      },
    ],
    [
      canWrite,
      categoryChips,
      categoryNames,
      currentProject.status,
      questionCell,
    ],
  );

  const changeFilter = (setter: (value: string) => void) => (value: string) => {
    setter(value);
    setCursorStack([null]);
    setPageIndex(0);
    setSearchOffset(0);
  };
  const currentError = error ?? (searchMode ? searchError : null);
  const trimmedSearch = search.trim();
  const isSearchDebouncing =
    trimmedSearch !== "" && trimmedSearch !== appliedSearch;

  const totalFaqTrash = faqTrashCount(trash);
  const trashedFaqColumns: DataTableColumn<TrashedFaqItem>[] = useMemo<
    DataTableColumn<TrashedFaqItem>[]
  >(
    () => [
      {
        id: "question",
        header: "问题",
        cell: (item) => (
          <div className="min-w-48 max-w-96 font-medium text-foreground [overflow-wrap:anywhere]">
            Q: {item.question}
          </div>
        ),
      },
      {
        id: "locales",
        header: "语言",
        cell: (item) => (
          <span className="text-xs text-muted-foreground">
            {item.localeCount} 个（{item.locales.join(" / ")}）
          </span>
        ),
      },
      {
        id: "deletedBy",
        header: "删除人",
        cell: (item) => (
          <span className="text-xs text-foreground">
            {item.deletedByName || item.deletedBy}
          </span>
        ),
      },
      {
        id: "deletedAt",
        header: "删除时间",
        cell: (item) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
            {formatTrashDateTime(item.deletedAt)}
          </span>
        ),
      },
      {
        id: "actions",
        header: "操作",
        align: "right",
        cell: (item) => {
          const restoring = trashBusyKey === `restore-faq:${item.faqId}`;
          return (
            <TableRowActions
              inlineActions={
                canWrite
                  ? [
                      {
                        id: "restore-faq",
                        label: "还原",
                        loading: restoring,
                        loadingText: "还原中…",
                        disabled: Boolean(trashBusyKey),
                        dataTestId: `restore-faq-${item.faqId}`,
                        onClick: () => {
                          setTrashBusyKey(`restore-faq:${item.faqId}`);
                          setTrashError(null);
                          void (async () => {
                            try {
                              await trashService.restoreFaq(
                                item.faqId,
                                item.etag,
                              );
                              const msg = `已还原 FAQ「${item.question}」。`;
                              setTrashFeedback(msg);
                              toast.success(msg);
                              notifyNavCountsChanged("faq");
                              await Promise.all([load(), loadTrash()]);
                            } catch (err) {
                              setTrashError(
                                err instanceof Error
                                  ? err.message
                                  : "还原 FAQ 失败",
                              );
                            } finally {
                              setTrashBusyKey(null);
                            }
                          })();
                        },
                      },
                      {
                        id: "purge-faq",
                        label: "彻底删除",
                        tone: "destructive",
                        disabled: Boolean(trashBusyKey),
                        dataTestId: `purge-faq-${item.faqId}`,
                        onClick: () => {
                          setPurgeError(null);
                          setPurgeFaqTarget(item);
                        },
                      },
                    ]
                  : []
              }
            />
          );
        },
      },
    ],
    [canWrite, trashService],
  );

  const trashedFaqVariantColumns: DataTableColumn<TrashedFaqVariantItem>[] =
    useMemo<DataTableColumn<TrashedFaqVariantItem>[]>(
      () => [
        {
          id: "question",
          header: "所属 FAQ",
          cell: (item) => (
            <div className="min-w-44 max-w-80 space-y-0.5">
              <div className="font-medium text-foreground [overflow-wrap:anywhere]">
                Q: {item.faqQuestion}
              </div>
              <div className="text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
                原语种问题：{item.question}
              </div>
            </div>
          ),
        },
        {
          id: "locale",
          header: "语种",
          cell: (item) => (
            <StatusBadge tone="neutral">{item.locale}</StatusBadge>
          ),
        },
        {
          id: "deletedBy",
          header: "删除人",
          cell: (item) => (
            <span className="text-xs text-foreground">
              {item.deletedByName || item.deletedBy}
            </span>
          ),
        },
        {
          id: "deletedAt",
          header: "删除时间",
          cell: (item) => (
            <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
              {formatTrashDateTime(item.deletedAt)}
            </span>
          ),
        },
        {
          id: "actions",
          header: "操作",
          align: "right",
          cell: (item) => {
            const restoring =
              trashBusyKey === `restore-faq-var:${item.faqId}:${item.locale}`;
            return (
              <TableRowActions
                inlineActions={
                  canWrite
                    ? [
                        {
                          id: "restore-faq-variant",
                          label: "恢复语种",
                          loading: restoring,
                          loadingText: "恢复中…",
                          disabled: Boolean(trashBusyKey),
                          dataTestId: `restore-faq-variant-${item.faqId}-${item.locale}`,
                          onClick: () => {
                            setTrashBusyKey(
                              `restore-faq-var:${item.faqId}:${item.locale}`,
                            );
                            setTrashError(null);
                            void (async () => {
                              try {
                                await trashService.restoreFaqVariant(
                                  item.faqId,
                                  item.locale,
                                  item.etag,
                                );
                                const msg = `已恢复 FAQ 语种 ${item.locale}（状态已回落为草稿）。`;
                                setTrashFeedback(msg);
                                toast.success(msg);
                                await Promise.all([
                                  loadRef.current(),
                                  loadTrashRef.current(),
                                ]);
                              } catch (err) {
                                setTrashError(
                                  err instanceof Error
                                    ? err.message
                                    : "恢复 FAQ 语种失败",
                                );
                              } finally {
                                setTrashBusyKey(null);
                              }
                            })();
                          },
                        },
                        {
                          id: "purge-faq-variant",
                          label: "彻底删除",
                          tone: "destructive",
                          disabled: Boolean(trashBusyKey),
                          dataTestId: `purge-faq-variant-${item.faqId}-${item.locale}`,
                          onClick: () => {
                            setPurgeError(null);
                            setPurgeFaqVariantTarget(item);
                          },
                        },
                      ]
                    : []
                }
              />
            );
          },
        },
      ],
      [canWrite, load, loadTrash, trashService],
    );

  const listPagination = useMemo(
    () => ({
      itemCount: pageRows.length,
      total: listTotal,
      pageNumber: pageIndex + 1,
      pageSize: PAGE_SIZE,
      prevDisabled: pageIndex <= 0,
      nextDisabled: !nextCursor,
      onPrev: () => {
        if (pageIndex > 0) setPageIndex(pageIndex - 1);
      },
      onNext: () => {
        if (!nextCursor) return;
        setCursorStack((prev) => [...prev.slice(0, pageIndex + 1), nextCursor]);
        setPageIndex(pageIndex + 1);
      },
    }),
    [listTotal, nextCursor, pageIndex, pageRows.length],
  );

  const contextBanners: ContextBannerProps[] = [];
  if (aiSettingsError) {
    contextBanners.push({
      tone: "warning",
      icon: "warning",
      title: aiSettingsError,
      "data-testid": "faq-ai-settings-error-banner",
    });
  }
  if (statsError) {
    contextBanners.push({
      tone: "warning",
      icon: "warning",
      title: statsError,
      "data-testid": "faq-stats-error-banner",
    });
  }
  if (currentProject.status === "archived") {
    contextBanners.push({
      tone: "warning",
      icon: "archive",
      title: "项目已归档，只读。",
      "data-testid": "faq-archived-banner",
    });
  }
  if (
    viewTab === "list" &&
    canGenerateFaq &&
    !currentError &&
    hasVisibleFaqAiJobs(faqAiJobs)
  ) {
    contextBanners.push({
      tone: "neutral",
      icon: null,
      "data-testid": "faq-ai-jobs-context-banner",
      children: (
        <FaqAiJobsBanner
          embedded
          jobs={faqAiJobs}
          onOpenJob={(job) =>
            setFaqGenModalState({ open: true, initialJob: job })
          }
        />
      ),
    });
  }

  return (
    <ListPage<"list" | "trash">
      className="min-w-0"
      header={{
        title: "FAQ",
        description: `维护 ${currentProject.name} 的常见问题与答案。`,
        actions: !currentError && (
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setCategoryManagerOpen(true)}
            >
              <ConsoleIcon name="category" size={14} />
              分类管理
            </Button>
            {canGenerateFaq && (
              <Button
                ref={faqGenBtnRef}
                size="sm"
                variant="outline"
                data-testid="faq-ai-generate-btn"
                onClick={() =>
                  setFaqGenModalState({ open: true, initialJob: null })
                }
              >
                <ConsoleIcon name="snippet" size={14} />
                从文档 AI 生成 FAQ
              </Button>
            )}
            {canWrite && (
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <ConsoleIcon name="add" size={14} />
                新建 FAQ
              </Button>
            )}
          </>
        ),
      }}
      contextBanner={contextBanners.length > 0 ? contextBanners : undefined}
      summaryBar={
        viewTab === "list" &&
        !loading &&
        !currentError &&
        (!searchMode || searchResult)
          ? {
              ariaLabel: "FAQ 编校统计",
              "data-testid": "faq-summary-bar",
              items: [
                {
                  id: "total",
                  label: searchMode ? "检索结果" : "全部 FAQ",
                  value: searchMode ? (searchResult?.total ?? 0) : stats.total,
                  emphasis: true,
                },
                {
                  id: "draft",
                  label: "草稿",
                  value:
                    searchResult?.facets.editorialStates.draft ?? stats.draft,
                  tone: "warning",
                },
                {
                  id: "in-review",
                  label: "审核中",
                  value:
                    searchResult?.facets.editorialStates.in_review ??
                    stats.in_review,
                  tone: "info",
                },
                {
                  id: "approved",
                  label: "已批准",
                  value:
                    searchResult?.facets.editorialStates.approved ??
                    stats.approved,
                  tone: "success",
                },
                {
                  id: "archived",
                  label: "已归档",
                  value:
                    searchResult?.facets.editorialStates.archived ??
                    stats.archived,
                  tone: "neutral",
                },
                ...(!searchMode
                  ? [
                      {
                        id: "uncategorized",
                        label: "未分类",
                        value: stats.uncategorized,
                        tone: "neutral" as const,
                      },
                    ]
                  : []),
                ...(!searchMode && stats.stateUnavailable > 0
                  ? [
                      {
                        id: "state-unavailable",
                        label: "状态未提供",
                        value: stats.stateUnavailable,
                        tone: "warning" as const,
                      },
                    ]
                  : []),
              ],
              hint: searchMode
                ? "检索覆盖未提交审核草稿与答案正文；受众与未分类条件在列表页筛选"
                : "检索覆盖未提交审核草稿与答案正文；编校状态按当前显示语言统计",
            }
          : undefined
      }
      viewTabs={{
        ariaLabel: "FAQ 视图切换",
        "data-testid": "faq-view-tabs",
        activeView: viewTab,
        onChange: (nextView) => {
          setViewTab(nextView);
          if (nextView === "trash") {
            void loadTrash();
          }
        },
        items: [
          {
            id: "list",
            label: "FAQ 列表",
            testId: "faq-tab-list",
          },
          {
            id: "trash",
            label: "回收站",
            count: totalFaqTrash > 0 ? totalFaqTrash : undefined,
            testId: "faq-tab-trash",
          },
        ],
      }}
      filterToolbar={
        viewTab === "list" && !error
          ? {
              searchValue: search,
              searchInputTestId: "faq-search-input",
              searchPlaceholder: "搜索问题与答案",
              searchAriaLabel: "搜索问题",
              onSearchChange: (value) => {
                setSearch(value);
              },
              onSearchClear: () => {
                setSearch("");
                setAppliedSearch("");
                setSearchOffset(0);
                setCursorStack([null]);
                setPageIndex(0);
              },
              hasActiveFilters: hasFilter,
              onReset: resetFilters,
              resetLabel: "重置筛选",
              trailing:
                isSearchDebouncing || searchLoading ? (
                  <span
                    data-testid="faq-search-status"
                    className="text-xs text-muted-foreground"
                  >
                    {searchLoading ? "正在检索…" : "即将检索…"}
                  </span>
                ) : undefined,
              notice:
                trimmedSearch !== ""
                  ? isSearchDebouncing
                    ? "输入停顿 350ms 后自动触发服务端全文检索：检索覆盖未提交审核草稿与答案正文。"
                    : searchLoading
                      ? "正在服务端全文检索：检索覆盖未提交审核草稿与答案正文…"
                      : "检索覆盖未提交审核草稿与答案正文；受众与未分类条件在列表页筛选。"
                  : undefined,
              filters: [
                {
                  id: "faq-state-filter",
                  label: "编校状态过滤",
                  value: statusFilter,
                  onChange: changeFilter((value) =>
                    setStatusFilter(value as typeof statusFilter),
                  ),
                  options: [
                    { value: "all", label: "全部状态" },
                    ...Object.entries(FAQ_STATE_LABELS).map(
                      ([value, label]) => ({
                        value,
                        label,
                      }),
                    ),
                  ],
                },
                {
                  id: "faq-category-filter",
                  label: "分类过滤",
                  value: categoryFilter,
                  onChange: changeFilter(setCategoryFilter),
                  options: [
                    { value: "all", label: "全部 FAQ 分类" },
                    { value: "uncategorized", label: "未分类" },
                    ...sortCategoriesForDisplay(
                      splitCategoriesByLifecycle(categories).active,
                    ).map((category) => ({
                      value: category.categoryId,
                      label: category.name,
                    })),
                  ],
                },
                {
                  id: "faq-audience-filter",
                  label: "受众过滤",
                  value: audienceFilter,
                  onChange: changeFilter(setAudienceFilter),
                  options: [
                    { value: "all", label: "全部受众" },
                    ...audienceOptions.map((value) => ({
                      value,
                      label: AUDIENCE_LABELS[value] ?? value,
                    })),
                  ],
                },
                {
                  id: "faq-locale-filter",
                  label: "语言过滤",
                  value: localeFilter,
                  onChange: changeFilter(setLocaleFilter),
                  options: [
                    { value: "all", label: "全部语言" },
                    ...localeOptions.map((value) => ({ value, label: value })),
                  ],
                },
                {
                  id: "faq-display-locale",
                  label: "显示语言",
                  value: displayLocale,
                  onChange: changeFilter(setDisplayLocale),
                  options: displayLocaleOptions.map((value) => ({
                    value,
                    label: `显示语言 ${value}`,
                  })),
                },
              ],
            }
          : undefined
      }
    >
      {viewTab === "trash" ? (
        <Section
          title="FAQ 回收站"
          description="移入回收站的 FAQ 与语言变体不影响已激活的线上站点；支持还原为活跃条目，或不可逆彻底删除。"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void loadTrash()}
                disabled={trashLoading}
              >
                <ConsoleIcon name="refresh" size={14} />
                刷新
              </Button>
              {canWrite && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={trashLoading || totalFaqTrash === 0}
                  data-testid="empty-faq-trash-btn"
                  onClick={() => {
                    setEmptyTrashError(null);
                    setEmptyTrashOpen(true);
                  }}
                >
                  <ConsoleIcon name="delete" size={14} />
                  清空回收站
                </Button>
              )}
            </div>
          }
        >
          {trashFeedback && (
            <Alert role="status" className="mb-3 bg-accent/40">
              <ConsoleIcon name="check_circle" size={16} />
              <AlertDescription className="text-xs">
                {trashFeedback}
              </AlertDescription>
            </Alert>
          )}
          {trashError && (
            <Alert variant="destructive" role="alert" className="mb-3">
              <ConsoleIcon name="error" size={16} />
              <AlertDescription className="text-xs">
                {trashError}
              </AlertDescription>
            </Alert>
          )}
          {trashLoading ? (
            <AsyncState
              state="loading"
              variant="compact"
              loadingLabel="正在加载 FAQ 回收站…"
            />
          ) : (
            <Tabs
              value={trashSubTab}
              onValueChange={(value) =>
                setTrashSubTab(value as "faqs" | "variants")
              }
            >
              <TabsList className="mb-3">
                <TabsTrigger value="faqs" data-testid="faq-trash-subtab-faqs">
                  已删除 FAQ（{trash?.faqs.length ?? 0}）
                </TabsTrigger>
                <TabsTrigger
                  value="variants"
                  data-testid="faq-trash-subtab-variants"
                >
                  已删除语种（{trash?.variants.length ?? 0}）
                </TabsTrigger>
              </TabsList>
              <TabsContent value="faqs">
                <DataTable
                  columns={trashedFaqColumns}
                  rows={trash?.faqs ?? []}
                  getRowKey={getTrashedFaqRowKey}
                  ariaLabel="已删除 FAQ 表格"
                  minWidthClassName="min-w-[680px]"
                  emptyTitle="回收站暂无已删除 FAQ"
                />
              </TabsContent>
              <TabsContent value="variants">
                <DataTable
                  columns={trashedFaqVariantColumns}
                  rows={trash?.variants ?? []}
                  getRowKey={getTrashedFaqVariantRowKey}
                  ariaLabel="已删除 FAQ 语种表格"
                  minWidthClassName="min-w-[680px]"
                  emptyTitle="暂无已删除 FAQ 语种"
                />
              </TabsContent>
            </Tabs>
          )}
        </Section>
      ) : (
        <Section ariaLabel="FAQ 列表" variant="flush">
          {currentError ? (
            <AsyncState
              state="error"
              title="无法加载 FAQ 列表"
              error={currentError}
              primaryAction={{
                label: "重试加载",
                onClick: () =>
                  error ? void load() : setSearchReload((value) => value + 1),
              }}
            />
          ) : searchMode ? (
            <>
              <DataTable
                columns={searchColumns}
                rows={searchRows}
                getRowKey={getSearchHitRowKey}
                ariaLabel="FAQ 检索结果表格"
                minWidthClassName="min-w-[720px]"
                loading={searchLoading || !searchResult}
                loadingLabel="正在检索全部编校状态…"
                filtered
                noResultsTitle="没有匹配的 FAQ"
                onResetFilters={resetFilters}
              />
              {!searchLoading && searchResult && searchResult.total > 0 && (
                <PaginationBar
                  summary={`当前页匹配 ${searchRows.length} 条 · 检索共 ${searchResult.total} 条`}
                  prevDisabled={searchOffset === 0}
                  nextDisabled={
                    searchOffset + SEARCH_PAGE_SIZE >= searchResult.total
                  }
                  onPrev={() =>
                    setSearchOffset(
                      Math.max(0, searchOffset - SEARCH_PAGE_SIZE),
                    )
                  }
                  onNext={() =>
                    setSearchOffset(searchOffset + SEARCH_PAGE_SIZE)
                  }
                />
              )}
            </>
          ) : (
            <DataTable
              columns={columns}
              rows={pageRows}
              getRowKey={getFaqRowKey}
              ariaLabel="FAQ 表格"
              minWidthClassName="min-w-[720px]"
              loading={loading}
              loadingLabel="正在加载 FAQ…"
              filtered={hasFilter}
              emptyTitle="尚无 FAQ"
              noResultsTitle="没有匹配的 FAQ"
              onResetFilters={resetFilters}
              pagination={listPagination}
            />
          )}
        </Section>
      )}
      {deleteFaqTarget && (
        <DeleteFaqModal
          open
          faq={deleteFaqTarget.faq}
          question={deleteFaqTarget.question}
          loadLatestEtag={() =>
            service.getFaq(deleteFaqTarget.faq.faqId).then((res) => res.etag)
          }
          trashService={trashService}
          onClose={() => setDeleteFaqTarget(null)}
          onDeleted={() => {
            const q = deleteFaqTarget.question;
            setDeleteFaqTarget(null);
            toast.success(`已将 FAQ「${q}」移入回收站`);
            void load();
          }}
        />
      )}
      <PurgeConfirmDialog
        open={purgeFaqTarget !== null}
        itemName={purgeFaqTarget?.question ?? ""}
        itemTypeLabel="FAQ"
        busy={purgeBusy}
        error={purgeError}
        onCancel={() => {
          if (!purgeBusy) setPurgeFaqTarget(null);
        }}
        onConfirm={async () => {
          if (!purgeFaqTarget || purgeBusy) return;
          setPurgeBusy(true);
          setPurgeError(null);
          try {
            await trashService.purgeFaq(
              purgeFaqTarget.faqId,
              purgeFaqTarget.etag,
            );
            const msg = `已彻底删除 FAQ「${purgeFaqTarget.question}」。`;
            setPurgeFaqTarget(null);
            setTrashFeedback(msg);
            toast.success(msg);
            await loadTrash();
          } catch (err) {
            setPurgeError(
              err instanceof Error ? err.message : "彻底删除 FAQ 失败",
            );
          } finally {
            setPurgeBusy(false);
          }
        }}
      />
      <PurgeConfirmDialog
        open={purgeFaqVariantTarget !== null}
        itemName={
          purgeFaqVariantTarget
            ? `${purgeFaqVariantTarget.faqQuestion} (${purgeFaqVariantTarget.locale})`
            : ""
        }
        itemTypeLabel="FAQ 语言变体"
        busy={purgeBusy}
        error={purgeError}
        onCancel={() => {
          if (!purgeBusy) setPurgeFaqVariantTarget(null);
        }}
        onConfirm={async () => {
          if (!purgeFaqVariantTarget || purgeBusy) return;
          setPurgeBusy(true);
          setPurgeError(null);
          try {
            await trashService.purgeFaqVariant(
              purgeFaqVariantTarget.faqId,
              purgeFaqVariantTarget.locale,
              purgeFaqVariantTarget.etag,
            );
            const msg = `已彻底删除 FAQ 语种 ${purgeFaqVariantTarget.locale}。`;
            setPurgeFaqVariantTarget(null);
            setTrashFeedback(msg);
            toast.success(msg);
            await loadTrash();
          } catch (err) {
            setPurgeError(
              err instanceof Error ? err.message : "彻底删除 FAQ 语种失败",
            );
          } finally {
            setPurgeBusy(false);
          }
        }}
      />
      <EmptyTrashDialog
        open={emptyTrashOpen}
        title="清空 FAQ 回收站"
        summaryText={`${trash?.faqs.length ?? 0} 条 FAQ 与 ${trash?.variants.length ?? 0} 个语言变体`}
        busy={emptyTrashBusy}
        error={emptyTrashError}
        onClose={() => setEmptyTrashOpen(false)}
        onConfirm={async () => {
          if (emptyTrashBusy) return;
          setEmptyTrashBusy(true);
          setEmptyTrashError(null);
          try {
            const res = await trashService.emptyProjectFaqTrash(
              currentProject.id,
            );
            setEmptyTrashOpen(false);
            const msg = `已清空 FAQ 回收站（共彻底删除 ${res.purgedFaqs} 条 FAQ 与 ${res.purgedVariants} 个语言变体）。`;
            setTrashFeedback(msg);
            toast.success(msg);
            await loadTrash();
          } catch (err) {
            setEmptyTrashError(
              err instanceof Error ? err.message : "清空 FAQ 回收站失败",
            );
          } finally {
            setEmptyTrashBusy(false);
          }
        }}
      />
      {canWrite && createOpen && (
        <CreateFaqModal
          onCreate={handleCreate}
          onClose={() => setCreateOpen(false)}
        />
      )}
      {categoryManagerOpen && !currentError && (
        <CategoryManagerDialog
          projectId={currentProject.id}
          service={service}
          writable={canWrite}
          onClose={() => setCategoryManagerOpen(false)}
          onChanged={() => void load()}
        />
      )}
      {faqGenModalState.open && canGenerateFaq && !currentError && (
        <GenerateFaqDraftsModal
          projectId={currentProject.id}
          projectName={currentProject.name}
          defaultLocale={currentProject.defaultLocale || displayLocale}
          allowDocumentPicker={faqGenModalState.initialJob === null}
          initialJob={faqGenModalState.initialJob}
          categories={categories}
          aiCrossEntityService={effectiveAiCrossEntityService}
          faqService={service}
          documentService={effectiveDocumentService}
          fallbackFocusElement={faqGenBtnRef.current}
          onClose={() => setFaqGenModalState({ open: false, initialJob: null })}
          onJobUpdated={(updatedJob) => {
            setFaqAiJobs((prev) => {
              const exists = prev.some((j) => j.jobId === updatedJob.jobId);
              return exists
                ? prev.map((j) =>
                    j.jobId === updatedJob.jobId ? updatedJob : j,
                  )
                : [updatedJob, ...prev];
            });
          }}
          onCommitted={() => {
            notifyNavCountsChanged("faq");
            void load();
            void loadFaqAiJobs();
          }}
          onNavigateFaqList={() => {
            void load();
          }}
          onNavigateFaqEditor={(faqId, faqLocale) => {
            onOpenEditor(faqId, faqLocale);
          }}
        />
      )}
    </ListPage>
  );
};

/**
 * 分类管理（P5-T002 已交付契约的 UI 面）：创建 / 重命名 / 排序值 / 归档终态。
 * 归档会解除该分类的全部 FAQ 关联（ADR-033），确认文案必须明示；已归档只读；
 * 不做层级、权限或站点导航。
 */
export const CategoryManagerDialog: React.FC<{
  projectId: string;
  service: FaqService;
  onClose: () => void;
  writable: boolean;
  onChanged: () => void;
}> = ({ projectId, service, onClose, onChanged, writable }) => {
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
  const mutating = useRef(false);
  const reloadSeq = useRef(0);
  const dialogFocus = useDialogFocus();
  const archiveFocus = useRef<HTMLButtonElement | null>(null);

  const reload = React.useCallback(async () => {
    const seq = ++reloadSeq.current;
    setLoading(true);
    setError("");
    try {
      const result = await service.listFaqCategories(projectId, {
        includeArchived,
      });
      if (seq === reloadSeq.current) setCategories(result);
    } catch (e) {
      if (seq === reloadSeq.current) {
        setCategories([]);
        setError(e instanceof Error ? e.message : "加载分类失败");
      }
    } finally {
      if (seq === reloadSeq.current) setLoading(false);
    }
  }, [includeArchived, projectId, service]);

  useEffect(() => {
    void reload();
    return () => {
      reloadSeq.current++;
    };
  }, [reload]);

  const create = async () => {
    if (!writable || !newName.trim() || mutating.current) return;
    mutating.current = true;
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
      mutating.current = false;
      setCreating(false);
    }
  };

  const rename = async (categoryId: string) => {
    if (!writable || !editName.trim() || mutating.current) return;
    mutating.current = true;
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
      mutating.current = false;
      setBusy(false);
    }
  };

  const reorder = async (categoryId: string, sortOrder: number) => {
    if (!writable || mutating.current) return;
    mutating.current = true;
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
      mutating.current = false;
      setBusy(false);
    }
  };

  const archive = async () => {
    if (!writable || !archiveTarget || mutating.current) return;
    mutating.current = true;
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
      mutating.current = false;
      setBusy(false);
    }
  };

  const { active, archived } = splitCategoriesByLifecycle(categories);
  const displayed = sortCategoriesForDisplay(active);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutating.current) onClose();
      }}
    >
      <DialogContent
        {...dialogFocus}
        layout="panel"
        size="lg"
        showCloseButton={!busy && !creating}
      >
        <DialogHeader>
          <DialogTitleWithHelp help="每条 FAQ 可归入多个分类，用于组织与筛选。">
            FAQ 分类管理
          </DialogTitleWithHelp>
        </DialogHeader>
        <DialogBody>
          {writable && (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                void create();
              }}
            >
              <FormField id="faq-category-name" label="新分类名称" required>
                {(control) => (
                  <Input
                    {...control}
                    required
                    value={newName}
                    maxLength={200}
                    disabled={creating || busy}
                    onChange={(event) => setNewName(event.target.value)}
                  />
                )}
              </FormField>
              <FormActions
                saving={creating}
                submitDisabled={busy || !newName.trim()}
                submitLabel="创建"
                borderless
              />
            </form>
          )}
          {error && !archiveTarget && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div tabIndex={-1} id="faq-category-list-heading">
            <h3 className="text-[13px] font-semibold text-foreground">
              可用分类
            </h3>
          </div>
          {loading ? (
            <AsyncState
              state="loading"
              variant="compact"
              loadingLabel="正在加载分类…"
            />
          ) : (
            <ul className="space-y-2" aria-label="分类列表">
              {displayed.map((category) => (
                <li
                  key={category.categoryId}
                  className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-[13px]"
                >
                  {editingId === category.categoryId && writable ? (
                    <>
                      <Input
                        aria-label="重命名分类"
                        className="flex-1 min-w-24"
                        value={editName}
                        maxLength={200}
                        disabled={busy}
                        onChange={(event) => setEditName(event.target.value)}
                      />
                      <Button
                        size="sm"
                        disabled={busy || !editName.trim()}
                        onClick={() => void rename(category.categoryId)}
                      >
                        保存
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setEditingId(null)}
                      >
                        取消
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="min-w-24 flex-1 [overflow-wrap:anywhere]">
                        {category.name}
                      </span>
                      {writable && (
                        <>
                          <label className="flex items-center gap-1 text-xs text-muted-foreground">
                            排序值
                            <Input
                              type="number"
                              aria-label={`排序值 ${category.name}`}
                              className="w-20"
                              key={category.sortOrder}
                              disabled={busy || creating}
                              defaultValue={category.sortOrder}
                              min={0}
                              max={2147483647}
                              onBlur={(event) => {
                                const value = event.target.valueAsNumber;
                                if (
                                  Number.isInteger(value) &&
                                  value >= 0 &&
                                  value <= 2147483647 &&
                                  value !== category.sortOrder
                                ) {
                                  void reorder(category.categoryId, value);
                                } else
                                  event.target.value = String(
                                    category.sortOrder,
                                  );
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter")
                                  event.currentTarget.blur();
                              }}
                            />
                          </label>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy || creating}
                            onClick={() => {
                              setEditingId(category.categoryId);
                              setEditName(category.name);
                            }}
                          >
                            重命名
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy || creating}
                            onClick={(event) => {
                              archiveFocus.current = event.currentTarget;
                              setError("");
                              setArchiveTarget(category);
                            }}
                          >
                            归档
                          </Button>
                        </>
                      )}
                    </>
                  )}
                </li>
              ))}
              {!displayed.length && (
                <li className="text-[13px] text-muted-foreground">尚无分类</li>
              )}
            </ul>
          )}
          {includeArchived && archived.length > 0 && (
            <Section title="已归档分类" headingLevel="h3">
              <ul className="space-y-2">
                {archived.map((category) => (
                  <li
                    key={category.categoryId}
                    className="flex flex-wrap items-center justify-between gap-2 text-[13px]"
                  >
                    <span className="[overflow-wrap:anywhere]">
                      {category.name}
                    </span>
                    <StatusBadge>已归档</StatusBadge>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox
              checked={includeArchived}
              onCheckedChange={(checked) =>
                setIncludeArchived(checked === true)
              }
            />
            显示已归档分类
          </label>
          <ConfirmAction
            open={!!archiveTarget}
            onOpenChange={(open) => {
              if (!open) setArchiveTarget(null);
            }}
            title={`归档分类「${archiveTarget?.name ?? ""}」`}
            description="归档会解除该分类的全部 FAQ 关联；FAQ 内容与修订保留，归档分类只读。"
            confirmLabel="确认归档并解除关联"
            confirming={busy}
            onConfirm={archive}
            details={
              error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )
            }
            onCloseAutoFocus={(event) => {
              const target = archiveFocus.current?.isConnected
                ? archiveFocus.current
                : document.getElementById("faq-category-list-heading");
              if (target) {
                event.preventDefault();
                target.focus();
              }
            }}
          />
        </DialogBody>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy || creating}
            onClick={onClose}
          >
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
