import React, { useState, useEffect, useCallback, useMemo } from "react";
import type {
  Project,
  DocumentItem,
  SpaceItem,
  DocumentFilterParams,
  DocumentSummaryCounts,
  SavedViewType,
} from "../../types.ts";
import { buildSpaceDocHash } from "../../utils/projectRoutes.ts";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
import { type DocumentService } from "../../services/documentService.ts";
import { buildDocumentFilterToolbarProps } from "./DocumentToolbar.tsx";
import { DocumentTable } from "./DocumentTable.tsx";
import { DocumentBulkActionBar } from "./DocumentBulkActionBar.tsx";
import { DocumentEmptyState } from "./DocumentEmptyState.tsx";
import { CreateDocumentModal } from "./CreateDocumentModal.tsx";
import { TemplateLibraryView } from "../templates/TemplateLibraryView.tsx";
import { DeleteDocumentModal } from "../trash/DeleteDocumentModal.tsx";
import { ImportSpaceWizardModal } from "../transfer/ImportSpaceWizardModal.tsx";
import {
  canRoleImport,
  filterImportableSpaces,
} from "../transfer/importWizardModel.ts";
import {
  IMPORT_COMPLETED_EVENT,
  type ImportCompletedDetail,
} from "../../services/transferService.ts";
import {
  type AiService,
  type ProjectAiSettings,
} from "../../services/aiService.ts";
import { type AiCrossEntityService } from "../../services/aiCrossEntityService.ts";
import { type FaqService } from "../../services/faqService.ts";
import { GenerateFaqDraftsModal } from "../ai/GenerateFaqDraftsModal.tsx";
import { canUseFaqDraftGeneration } from "../ai/faqDraftGenerationModel.ts";
import {
  Button,
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from "@docfabric/ui";
import { ListPage, PaginationBar, Section } from "../patterns/index.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import type { CoreProjectCounts } from "../../services/projectService.ts";

interface DocumentManagementViewProps {
  currentProject: Project;
  initialCreateOpen?: boolean;
  initialCreateMode?: "blank" | "template";
  service?: DocumentService;
  aiService?: AiService;
  aiCrossEntityService?: AiCrossEntityService;
  faqService?: FaqService;
  projectAiSettings?: ProjectAiSettings | null;
  /** Offline fixture mode (mirrors the editor's demo switch). */
  demo?: boolean;
}

export const DocumentManagementView: React.FC<DocumentManagementViewProps> = ({
  currentProject,
  initialCreateOpen = false,
  initialCreateMode = "blank",
  service,
  aiService: injectedAiService,
  aiCrossEntityService: injectedAiCrossEntityService,
  faqService: injectedFaqService,
  projectAiSettings: injectedProjectAiSettings,
  demo = false,
}) => {
  const demoMode = demo;
  const consoleServices = useConsoleServices(demoMode);
  const docService = useMemo(
    () => service ?? consoleServices.document,
    [service, consoleServices],
  );
  const effectiveAiService = useMemo<AiService>(
    () => injectedAiService ?? consoleServices.ai,
    [injectedAiService, consoleServices],
  );
  const effectiveAiCrossEntityService = useMemo<AiCrossEntityService>(
    () => injectedAiCrossEntityService ?? consoleServices.aiCrossEntity,
    [injectedAiCrossEntityService, consoleServices],
  );
  const effectiveFaqService = useMemo<FaqService>(
    () => injectedFaqService ?? consoleServices.faq,
    [injectedFaqService, consoleServices],
  );
  const [aiSettingsError, setAiSettingsError] = useState<string | null>(null);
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
  const docRuntimeServices = useConsoleServices(docService.demo);
  const trashService = docRuntimeServices.trash;
  const editorService = docRuntimeServices.editor;

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<DocumentItem | null>(null);
  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [summary, setSummary] = useState<DocumentSummaryCounts | null>(null);
  // 快捷页签实时计数来自 ProjectCounts；加载或失败时保持 null 显示占位，绝不伪造 0。
  const [projectCounts, setProjectCounts] = useState<CoreProjectCounts | null>(
    null,
  );

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  // 乱序响应守卫：筛选切换或重连并发时，迟到的旧响应不得覆盖新状态。
  const listRequest = React.useRef<AbortController | null>(null);
  const summaryRequest = React.useRef<AbortController | null>(null);
  const countsRequest = React.useRef<AbortController | null>(null);

  // 筛选与视图状态
  const [filters, setFilters] = useState<DocumentFilterParams>({
    search: "",
    spaceId: "all",
    editorialState: "all",
    audience: "all",
    locale: "all",
    owner: "all",
    view: "all",
  });
  const [appliedSearch, setAppliedSearch] = useState("");

  // 表格多选
  const [selectedDocIds, setSelectedDocIds] = useState<Set<string>>(new Set());

  // 弹窗状态
  const [createModalOpen, setCreateModalOpen] = useState(initialCreateOpen);
  const [createInitialMode, setCreateInitialMode] = useState<
    "blank" | "template"
  >(initialCreateMode);
  useEffect(() => {
    if (!initialCreateOpen) return;
    setCreateInitialMode(initialCreateMode);
    setCreateModalOpen(true);
  }, [initialCreateOpen, initialCreateMode]);
  const [showTemplates, setShowTemplates] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [faqGenDocs, setFaqGenDocs] = useState<DocumentItem[] | null>(null);
  const faqGenTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const importDropdownTriggerRef = React.useRef<HTMLButtonElement | null>(null);

  const writableSpaces = spaces.filter(
    (space) =>
      space.lifecycle === "active" &&
      (docService.demo || (space.role && space.role !== "viewer")),
  );
  const canCreate =
    currentProject.status === "active" &&
    (docService.demo || writableSpaces.length > 0);
  const importableSpaces = filterImportableSpaces(spaces, docService.demo);
  const hasImportRoleInAnySpace =
    docService.demo || spaces.some((space) => canRoleImport(space.role, false));
  const importDisabledReason =
    currentProject.status === "archived"
      ? "当前项目已归档，导入操作已冻结。"
      : importableSpaces.length === 0 && hasImportRoleInAnySpace
        ? "当前项目下暂无处于活跃态的可导入知识空间（已归档空间禁止导入）。"
        : null;

  // 分页状态（服务端游标；cursorStack 记录每页起始游标）
  const [pageSize, setPageSize] = useState(50);
  const [cursorStack, setCursorStack] = useState<(string | null)[]>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listTotal, setListTotal] = useState(0);
  const activeCursor = cursorStack[pageIndex] ?? null;

  // 300ms 搜索防抖：输入停顿后才发起单页服务端请求。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedSearch(filters.search?.trim() ?? "");
      setCursorStack([null]);
      setPageIndex(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [filters.search]);

  // 顶部统计使用项目级口径，不随单空间筛选分裂（P8-T017）。
  const loadSummary = useCallback(async () => {
    summaryRequest.current?.abort();
    const controller = new AbortController();
    summaryRequest.current = controller;
    try {
      const next = await docService.getDocumentSummary(
        currentProject.id,
        controller.signal,
      );
      if (!controller.signal.aborted) setSummary(next);
    } catch {
      // 统计读取失败不阻断列表；保持未知占位而不是伪造 0。
      if (!controller.signal.aborted) setSummary(null);
    }
  }, [docService, currentProject.id]);

  useEffect(() => {
    void loadSummary();
    return () => summaryRequest.current?.abort();
  }, [loadSummary]);

  const loadProjectCounts = useCallback(async () => {
    countsRequest.current?.abort();
    const controller = new AbortController();
    countsRequest.current = controller;
    try {
      const next = await consoleServices.project.getProjectCounts(
        currentProject.id,
        controller.signal,
      );
      if (!controller.signal.aborted) setProjectCounts(next);
    } catch {
      if (!controller.signal.aborted) setProjectCounts(null);
    }
  }, [consoleServices.project, currentProject.id]);

  useEffect(() => {
    setProjectCounts(null);
    void loadProjectCounts();
    return () => countsRequest.current?.abort();
  }, [loadProjectCounts]);

  // 加载文档列表与知识空间（真实模式读取正式契约）
  const load = useCallback(async () => {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setLoading(true);
    setError(null);
    try {
      const [result, spaceList] = await Promise.all([
        docService.listDocumentsPage(
          currentProject.id,
          {
            ...filters,
            search: appliedSearch || undefined,
            cursor: activeCursor ?? undefined,
            limit: pageSize,
            sort: "id",
            order: "asc",
          },
          controller.signal,
        ),
        docService.listSpaces(currentProject.id, controller.signal),
      ]);
      if (controller.signal.aborted) return;
      setDocuments(result.documents);
      setSpaces(spaceList);
      setNextCursor(result.nextCursor);
      setListTotal(result.total ?? result.documents.length);
    } catch (err) {
      if (controller.signal.aborted) return;
      setDocuments([]);
      setSpaces([]);
      setNextCursor(null);
      setListTotal(0);
      setError(viewErrorFrom(err));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [
    docService,
    currentProject.id,
    filters.spaceId,
    filters.editorialState,
    filters.audience,
    filters.locale,
    filters.owner,
    filters.assignedReviewerUserId,
    filters.hasOpenAnnotations,
    filters.view,
    appliedSearch,
    activeCursor,
    pageSize,
  ]);

  useEffect(() => {
    void load();
    return () => listRequest.current?.abort();
  }, [load]);

  useEffect(() => {
    const onImportDone = (event: Event) => {
      const detail = (event as CustomEvent<ImportCompletedDetail>).detail;
      if (detail?.projectId && detail.projectId !== currentProject.id) return;
      void load();
    };
    window.addEventListener(IMPORT_COMPLETED_EVENT, onImportDone);
    return () =>
      window.removeEventListener(IMPORT_COMPLETED_EVENT, onImportDone);
  }, [currentProject.id, load]);

  // 快捷视图统计指标：实时页签消费 ProjectCounts，加载/错误态为 null 而非假 0。
  const savedViewCounts = useMemo(() => {
    return {
      total: projectCounts ? projectCounts.documents : null,
      assignedToMe:
        projectCounts && projectCounts.assignedToMeDocuments !== undefined
          ? projectCounts.assignedToMeDocuments
          : null,
      ownedByMe:
        projectCounts && projectCounts.ownedByMeDocuments !== undefined
          ? projectCounts.ownedByMeDocuments
          : null,
      inReview:
        projectCounts && projectCounts.pendingReviewDocuments !== undefined
          ? projectCounts.pendingReviewDocuments
          : null,
      staleDraft: docService.capabilities.timestamps
        ? documents.filter(
            (d) =>
              d.editorialState === "draft" &&
              (d.lastUpdated.includes("天前") || d.lastUpdated.includes("-")),
          ).length
        : null,
    };
  }, [projectCounts, documents, docService]);

  // 语言筛选只展示项目默认语种与当前已加载文档实际存在的变体，不再写死
  // zh-CN/en-US；负责人目录同样来自真实文档/空间数据，禁止假名单。
  const toolbarLocales = useMemo(() => {
    const seen = new Set<string>();
    if (currentProject.defaultLocale) seen.add(currentProject.defaultLocale);
    for (const doc of documents) {
      for (const locale of doc.locales) seen.add(locale);
    }
    return [...seen].sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [currentProject.defaultLocale, documents]);

  const toolbarOwners = useMemo(() => {
    const seen = new Set<string>();
    for (const doc of documents) {
      if (doc.ownerName && doc.ownerName !== "未分配") seen.add(doc.ownerName);
      if (doc.ownerTeam) seen.add(doc.ownerTeam);
    }
    for (const space of spaces) {
      if (space.ownerName) seen.add(space.ownerName);
      if (space.ownerTeam) seen.add(space.ownerTeam);
    }
    return [...seen].sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [documents, spaces]);

  const unavailableViews: SavedViewType[] = docService.capabilities.timestamps
    ? []
    : ["recent", "stale_draft"];

  const resetPage = () => {
    setCursorStack([null]);
    setPageIndex(0);
    setSelectedDocIds(new Set());
  };
  const filtered = Object.values(filters).some(
    (value) =>
      value !== undefined && value !== null && value !== "" && value !== "all",
  );
  const canMutate = (doc: DocumentItem) =>
    currentProject.status === "active" &&
    doc.editorialState !== "archived" &&
    (doc.spaceLifecycle ??
      spaces.find((space) => space.id === doc.spaceId)?.lifecycle) !==
      "archived";
  const canEdit = (doc: DocumentItem) =>
    canMutate(doc) && (docService.demo || doc.authorization?.canEdit === true);
  const canReview = (doc: DocumentItem) =>
    canMutate(doc) &&
    (docService.demo || doc.authorization?.canReview === true);
  const page = pageIndex + 1;
  const pageDocuments = documents;

  // 筛选器变更处理器
  const handleFilterChange = (newFilters: Partial<DocumentFilterParams>) => {
    setFilters((prev) => {
      const next = { ...prev, ...newFilters };
      if (
        next.view === "assigned_to_me" &&
        next.assignedReviewerUserId &&
        next.assignedReviewerUserId !== "me"
      ) {
        next.view = "all";
      }
      if (
        newFilters.assignedReviewerUserId === "all" &&
        prev.view === "assigned_to_me"
      ) {
        next.view = "all";
      }
      return next;
    });
    resetPage();
  };

  // 重置筛选
  const handleResetFilters = () => {
    setFilters({
      search: "",
      spaceId: "all",
      editorialState: "all",
      audience: "all",
      locale: "all",
      owner: "all",
      assignedReviewerUserId: "all",
      hasOpenAnnotations: undefined,
      view: "all",
    });
    resetPage();
  };

  // 切换快捷视图：待我审阅同步服务端 assignedReviewerUserId=me，其余页签清理该视图默认值。
  const handleSelectView = (view: SavedViewType) => {
    setFilters((prev) => ({
      ...prev,
      view,
      assignedReviewerUserId:
        view === "assigned_to_me"
          ? "me"
          : prev.assignedReviewerUserId === "me"
            ? "all"
            : prev.assignedReviewerUserId,
    }));
    resetPage();
  };

  // 选择行
  const handleToggleSelect = (id: string) => {
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // 全选/取消全选
  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedDocIds(
        new Set(pageDocuments.filter(canEdit).map((d) => d.id)),
      );
    } else {
      setSelectedDocIds(new Set());
    }
  };

  // 打开文档：跳转到所属知识空间的左树右编工作台
  const openDocument = (doc: DocumentItem, review = false) => {
    const displayedLocale =
      doc.variants.find(
        (variant) => variant.locale === currentProject.defaultLocale,
      )?.locale ??
      doc.locales[0] ??
      "zh-CN";
    window.location.hash = buildSpaceDocHash({
      projectId: currentProject.id,
      spaceId: doc.spaceId,
      documentId: doc.id,
      locale: displayedLocale,
      review,
      revision: review ? doc.reviewRevision : undefined,
      demo: docService.demo ? "editor" : false,
    });
  };

  const openCreate = (mode: "blank" | "template" = "blank") => {
    setCreateInitialMode(mode);
    setCreateModalOpen(true);
  };

  if (showTemplates) {
    return (
      <TemplateLibraryView
        currentProject={currentProject}
        spaces={spaces}
        demo={demoMode}
        onBack={() => setShowTemplates(false)}
        onOpenDocument={openDocument}
      />
    );
  }

  return (
    <ListPage<SavedViewType>
      header={{
        title: "全部文档",
        description: `跨知识空间查看、筛选与批量排查 ${currentProject.name} 的文档，主写作入口位于各知识空间工作台。`,
        actions: (
          <>
            {hasImportRoleInAnySpace && !error && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    ref={importDropdownTriggerRef}
                    size="sm"
                    variant="outline"
                    disabled={
                      Boolean(importDisabledReason) ||
                      importableSpaces.length === 0
                    }
                    title={
                      importDisabledReason ??
                      "导入 Markdown / Word / Markdown 压缩包"
                    }
                    data-testid="doc-import-dropdown-btn"
                  >
                    <ConsoleIcon name="file_upload" size={14} />
                    <span>导入文档</span>
                    <ConsoleIcon name="expand_more" size={14} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <DropdownMenuItem
                    data-testid="doc-create-import-item"
                    onSelect={() => setImportModalOpen(true)}
                  >
                    <ConsoleIcon name="file_upload" size={14} />
                    <span>导入单篇 (.md/.docx) 或压缩包 (.zip)…</span>
                  </DropdownMenuItem>
                  {canCreate && (
                    <>
                      <DropdownMenuItem
                        data-testid="doc-create-blank-item"
                        onSelect={() => openCreate("blank")}
                      >
                        <ConsoleIcon name="add" size={14} />
                        <span>新建空白文档</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        data-testid="doc-create-from-template-item"
                        onSelect={() => openCreate("template")}
                      >
                        <ConsoleIcon name="auto_stories" size={14} />
                        <span>从模板新建</span>
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {!error && (
              <Button
                size="sm"
                variant="outline"
                data-testid="documents-templates-btn"
                onClick={() => setShowTemplates(true)}
              >
                <ConsoleIcon name="auto_stories" size={14} />
                文档模板
              </Button>
            )}
            {canCreate && !error && (
              <Button
                size="sm"
                variant="default"
                onClick={() => openCreate("blank")}
              >
                <ConsoleIcon name="add" size={14} />
                新建文档
              </Button>
            )}
          </>
        ),
      }}
      contextBanner={
        aiSettingsError
          ? {
              tone: "warning",
              icon: "warning",
              title: aiSettingsError,
              "data-testid": "documents-ai-settings-error-banner",
            }
          : currentProject.status === "archived"
            ? {
                tone: "warning",
                icon: "archive",
                title: "项目已归档，只读。",
                "data-testid": "documents-archived-banner",
              }
            : undefined
      }
      summaryBar={
        !error
          ? {
              ariaLabel: "文档编校统计",
              "data-testid": "documents-summary-bar",
              items: [
                {
                  id: "total",
                  label: "全部文档",
                  value: summary ? summary.total : null,
                  emphasis: true,
                  testId: "summary-total",
                },
                {
                  id: "draft",
                  label: "草稿",
                  value: summary ? summary.draft : null,
                  tone: "warning",
                  testId: "summary-draft",
                },
                {
                  id: "in-review",
                  label: "审核中",
                  value: summary ? summary.inReview : null,
                  tone: "info",
                  testId: "summary-in-review",
                },
                {
                  id: "approved",
                  label: "已批准",
                  value: summary ? summary.approved : null,
                  tone: "success",
                  testId: "summary-approved",
                },
                {
                  id: "archived",
                  label: "已归档",
                  value: summary ? summary.archived : null,
                  tone: "neutral",
                  testId: "summary-archived",
                },
              ],
              hint: "文档状态反映编校阶段；发布状态由发布站点独立管理",
            }
          : undefined
      }
      viewTabs={
        !error
          ? {
              ariaLabel: "文档视图",
              "data-testid": "documents-view-tabs",
              activeView: filters.view ?? "all",
              onChange: handleSelectView,
              items: [
                {
                  id: "all",
                  label: "全部",
                  count: savedViewCounts.total,
                  testId: "doc-view-all",
                },
                {
                  id: "assigned_to_me",
                  label: "待我审阅",
                  count: savedViewCounts.assignedToMe,
                  testId: "doc-view-assigned-to-me",
                },
                {
                  id: "owned_by_me",
                  label: "我负责的",
                  count: savedViewCounts.ownedByMe,
                  testId: "doc-view-owned-by-me",
                },
                {
                  id: "in_review",
                  label: "审核中",
                  count: savedViewCounts.inReview,
                  testId: "doc-view-in-review",
                },
                {
                  id: "recent",
                  label: "最近更新",
                  disabled: unavailableViews.includes("recent"),
                  disabledReason: unavailableViews.includes("recent")
                    ? "当前数据未提供更新时间，无法使用此视图"
                    : undefined,
                  disabledLabel: unavailableViews.includes("recent")
                    ? "未开放"
                    : undefined,
                  testId: "doc-view-recent",
                },
                {
                  id: "stale_draft",
                  label: "长期草稿",
                  count: unavailableViews.includes("stale_draft")
                    ? undefined
                    : savedViewCounts.staleDraft,
                  disabled: unavailableViews.includes("stale_draft"),
                  disabledReason: unavailableViews.includes("stale_draft")
                    ? "当前数据未提供更新时间，无法使用此视图"
                    : undefined,
                  disabledLabel: unavailableViews.includes("stale_draft")
                    ? "未开放"
                    : undefined,
                  testId: "doc-view-stale-draft",
                },
              ],
            }
          : undefined
      }
      filterToolbar={
        !error
          ? buildDocumentFilterToolbarProps({
              spaces,
              filters,
              onFilterChange: handleFilterChange,
              onResetFilters: handleResetFilters,
              ownerDirectory: docService.capabilities.ownerDirectory,
              locales: toolbarLocales,
              owners: toolbarOwners,
              reviewFilters: true,
            })
          : undefined
      }
    >
      <Section ariaLabel="文档列表" variant="flush">
        {!error && currentProject.status === "active" && (
          <DocumentBulkActionBar
            key={JSON.stringify(filters)}
            documents={documents.filter(
              (doc) => selectedDocIds.has(doc.id) && canEdit(doc),
            )}
            spaces={spaces}
            defaultLocale={currentProject.defaultLocale}
            documentService={docService}
            supported
            canGenerateFaq={canGenerateFaq}
            onGenerateFaq={(docs, triggerEl) => {
              faqGenTriggerRef.current = triggerEl;
              setFaqGenDocs(docs);
            }}
            onClearSelection={() => setSelectedDocIds(new Set())}
            onSettled={(failedIds) => {
              setSelectedDocIds(new Set(failedIds));
              void load();
              void loadSummary();
              void loadProjectCounts();
            }}
          />
        )}
        {loading || error || documents.length === 0 ? (
          <DocumentEmptyState
            loading={loading}
            error={error}
            filtered={filtered}
            onRetry={() => void load()}
            onResetFilters={handleResetFilters}
            onCreateDocument={canCreate ? () => openCreate("blank") : undefined}
          />
        ) : (
          <>
            <DocumentTable
              documents={pageDocuments}
              selectedDocIds={selectedDocIds}
              onToggleSelect={handleToggleSelect}
              onSelectAll={handleSelectAll}
              onOpenDocument={openDocument}
              onDeleteDocument={(doc) => setDeleteTarget(doc)}
              canEdit={canEdit}
              canReview={canReview}
            />
            <PaginationBar
              itemCount={pageDocuments.length}
              total={listTotal}
              pageNumber={page}
              pageSize={pageSize}
              prevDisabled={pageIndex <= 0}
              nextDisabled={!nextCursor}
              onPrev={() => {
                if (pageIndex <= 0) return;
                setSelectedDocIds(new Set());
                setPageIndex(pageIndex - 1);
              }}
              onNext={() => {
                if (!nextCursor) return;
                setSelectedDocIds(new Set());
                setCursorStack((prev) => [
                  ...prev.slice(0, pageIndex + 1),
                  nextCursor,
                ]);
                setPageIndex(pageIndex + 1);
              }}
              extra={
                <Select
                  value={String(pageSize)}
                  onValueChange={(value) => {
                    setPageSize(Number(value));
                    resetPage();
                  }}
                >
                  <SelectTrigger size="sm" aria-label="每页文档数">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[20, 50, 100].map((size) => (
                      <SelectItem key={size} value={String(size)}>
                        {size} 条/页
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              }
            />
          </>
        )}
      </Section>
      {createModalOpen && canCreate && !error && (
        <CreateDocumentModal
          projectId={currentProject.id}
          spaces={writableSpaces}
          initialMode={createInitialMode}
          onClose={() => setCreateModalOpen(false)}
          onSuccess={() => {
            resetPage();
            void load();
            void loadSummary();
          }}
          service={docService}
        />
      )}
      {importModalOpen &&
        hasImportRoleInAnySpace &&
        !importDisabledReason &&
        importableSpaces.length > 0 &&
        !error && (
          <ImportSpaceWizardModal
            projectId={currentProject.id}
            spaces={importableSpaces}
            defaultSpaceId={
              filters.spaceId &&
              filters.spaceId !== "all" &&
              importableSpaces.some((s) => s.id === filters.spaceId)
                ? filters.spaceId
                : importableSpaces[0]?.id
            }
            demo={docService.demo}
            fallbackFocusElement={importDropdownTriggerRef.current}
            onClose={() => setImportModalOpen(false)}
            onSingleImported={() => {
              resetPage();
              void load();
            }}
            onNavigateDocument={(spcId, docId, loc) => {
              window.location.hash = buildSpaceDocHash({
                projectId: currentProject.id,
                spaceId: spcId,
                documentId: docId,
                locale: loc,
                demo: docService.demo ? "editor" : false,
              });
            }}
          />
        )}
      {faqGenDocs && canGenerateFaq && !error && (
        <GenerateFaqDraftsModal
          projectId={currentProject.id}
          projectName={currentProject.name}
          defaultLocale={
            filters.locale && filters.locale !== "all"
              ? filters.locale
              : currentProject.defaultLocale ||
                faqGenDocs[0]?.locales[0] ||
                "zh-CN"
          }
          initialSourceDocuments={faqGenDocs.map((doc) => ({
            id: doc.id,
            title: doc.title,
            spaceName: doc.spaceName,
            locales: doc.locales,
            hasApprovedRevision: doc.variants.some(
              (v) => v.approvedRevision !== null,
            ),
          }))}
          allowDocumentPicker={false}
          aiCrossEntityService={effectiveAiCrossEntityService}
          faqService={effectiveFaqService}
          documentService={docService}
          fallbackFocusElement={faqGenTriggerRef.current}
          onClose={() => setFaqGenDocs(null)}
          onCommitted={() => {
            setSelectedDocIds(new Set());
          }}
          onNavigateFaqList={() => {
            window.location.hash = `/projects/${encodeURIComponent(currentProject.id)}/faq${demoMode ? "?demo=fixture" : ""}`;
          }}
          onNavigateFaqEditor={(faqId, faqLocale) => {
            window.location.hash = `/projects/${encodeURIComponent(currentProject.id)}/faq?faqId=${encodeURIComponent(faqId)}&locale=${encodeURIComponent(faqLocale)}${demoMode ? "&demo=fixture" : ""}`;
          }}
        />
      )}
      {deleteTarget && (
        <DeleteDocumentModal
          open
          documentId={deleteTarget.id}
          documentTitle={deleteTarget.title}
          slug={deleteTarget.slug}
          locales={deleteTarget.locales}
          hasHistory={deleteTarget.variants.some(
            (v) => v.approvedRevision !== null || v.reviewRevision !== null,
          )}
          loadLatestEtag={() =>
            editorService
              .getDocument(deleteTarget.id, { projectId: currentProject.id })
              .then((res) => res.etag)
          }
          trashService={trashService}
          onClose={() => setDeleteTarget(null)}
          onDeleted={() => {
            const title = deleteTarget.title;
            setDeleteTarget(null);
            toast.success(`已将文档「${title}」移入空间回收站`);
            void load();
          }}
        />
      )}
    </ListPage>
  );
};
