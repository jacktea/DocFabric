import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Button,
  ConsoleIcon,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from "@docfabric/ui";
import type {
  DocumentFilterParams,
  DocumentItem,
  Project,
  SavedViewType,
  SpaceItem,
  SpaceStats,
  SpaceTreeNodeItem,
} from "../../types.ts";
import { optionalLoadFailure } from "../../utils/optionalLoad.ts";
import { invalidateHttpCache } from "../../services/http.ts";
import { type DocumentService } from "../../services/documentService.ts";
import {
  type AiService,
  type ProjectAiSettings,
} from "../../services/aiService.ts";
import { type AiCrossEntityService } from "../../services/aiCrossEntityService.ts";
import { type FaqService } from "../../services/faqService.ts";
import {
  IMPORT_COMPLETED_EVENT,
  type ImportCompletedDetail,
} from "../../services/transferService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import {
  ContextBanner,
  FilterToolbar,
  PaginationBar,
  Section,
  SummaryBar,
  ViewTabs,
} from "../patterns/index.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { buildDocumentFilterToolbarProps } from "../documents/DocumentToolbar.tsx";
import { SpaceDocumentTreeTable } from "./SpaceDocumentTreeTable.tsx";
import { buildSpaceDocumentTreeRows } from "./spaceDocumentTreeModel.ts";
import { DocumentBulkActionBar } from "../documents/DocumentBulkActionBar.tsx";
import { DocumentEmptyState } from "../documents/DocumentEmptyState.tsx";
import { DeleteDocumentModal } from "../trash/DeleteDocumentModal.tsx";
import { GenerateFaqDraftsModal } from "../ai/GenerateFaqDraftsModal.tsx";
import { filterKdocDocuments } from "./fileDocumentModel.ts";
import { canUseFaqDraftGeneration } from "../ai/faqDraftGenerationModel.ts";
import { flattenSpaceTreeOptions } from "../sites/siteSources.ts";
import { useProjectMembers } from "../members/useProjectMembers.ts";

export interface SpaceDocumentsTabProps {
  currentProject: Project;
  space: SpaceItem;
  treeNodes: SpaceTreeNodeItem[];
  stats: SpaceStats;
  availableLocales: string[];
  effectiveLocale: string;
  canAuthor: boolean;
  initialSubtreeRootNodeId?: string;
  projectAiSettings?: ProjectAiSettings | null;
  documentService?: DocumentService;
  aiService?: AiService;
  aiCrossEntityService?: AiCrossEntityService;
  faqService?: FaqService;
  demo?: boolean;
  onOpenDocument: (
    documentId: string,
    options?: { locale?: string; reviewMode?: boolean; revision?: number },
  ) => void;
  onOpenFolder?: (folderId: string) => void;
  onCreateDocument?: () => void;
  onSpaceMutated: () => void;
}

export const SpaceDocumentsTab: React.FC<SpaceDocumentsTabProps> = ({
  currentProject,
  space,
  treeNodes,
  stats,
  availableLocales,
  effectiveLocale,
  canAuthor,
  initialSubtreeRootNodeId,
  projectAiSettings: injectedProjectAiSettings,
  documentService: injectedDocumentService,
  aiService: injectedAiService,
  aiCrossEntityService: injectedAiCrossEntityService,
  faqService: injectedFaqService,
  demo = false,
  onOpenDocument,
  onOpenFolder,
  onCreateDocument,
  onSpaceMutated,
}) => {
  const consoleServices = useConsoleServices(demo);
  const docService = useMemo(
    () => injectedDocumentService ?? consoleServices.document,
    [injectedDocumentService, consoleServices],
  );
  const runtimeServices = useConsoleServices(docService.demo);
  const effectiveAiService = useMemo<AiService>(
    () => injectedAiService ?? runtimeServices.ai,
    [injectedAiService, runtimeServices],
  );
  const effectiveAiCrossEntityService = useMemo<AiCrossEntityService>(
    () => injectedAiCrossEntityService ?? runtimeServices.aiCrossEntity,
    [injectedAiCrossEntityService, runtimeServices],
  );
  const effectiveFaqService = useMemo<FaqService>(
    () => injectedFaqService ?? runtimeServices.faq,
    [injectedFaqService, runtimeServices],
  );
  const trashService = runtimeServices.trash;
  const editorService = runtimeServices.editor;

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
    demo,
  });

  const membersResult = useProjectMembers(
    currentProject.id,
    runtimeServices.team,
    Boolean(currentProject.id),
  );
  const ownerDisplayMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of membersResult.members) {
      map.set(member.userId, member.displayName || member.userId);
    }
    return map;
  }, [membersResult.members]);
  const ownerOptions = useMemo(
    () =>
      membersResult.members.map((member) => ({
        value: member.userId,
        label: member.displayName || member.userId,
      })),
    [membersResult.members],
  );

  const subtreeOptions = useMemo(
    () =>
      flattenSpaceTreeOptions(treeNodes).map((opt) => ({
        value: opt.id,
        label: opt.displayLabel,
      })),
    [treeNodes],
  );

  const validInitialSubtree = useMemo(() => {
    if (!initialSubtreeRootNodeId) return undefined;
    return treeNodes.some((node) => node.nodeId === initialSubtreeRootNodeId)
      ? initialSubtreeRootNodeId
      : undefined;
  }, [initialSubtreeRootNodeId, treeNodes]);

  const [filters, setFilters] = useState<DocumentFilterParams>(() => ({
    search: "",
    spaceId: space.id,
    subtreeRootNodeId: validInitialSubtree,
    editorialState: "all",
    audience: "all",
    locale: "all",
    owner: "all",
    view: "all",
  }));
  const [appliedSearch, setAppliedSearch] = useState("");
  const lastSyncedInitialSubtreeRef = useRef<string | undefined>(
    validInitialSubtree,
  );

  useEffect(() => {
    if (validInitialSubtree === lastSyncedInitialSubtreeRef.current) return;
    lastSyncedInitialSubtreeRef.current = validInitialSubtree;
    setFilters((prev) => ({
      ...prev,
      spaceId: space.id,
      subtreeRootNodeId: validInitialSubtree,
    }));
    setCursorStack([null]);
    setPageIndex(0);
    setSelectedDocIds(new Set());
  }, [validInitialSubtree, space.id]);

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [selectedDocIds, setSelectedDocIds] = useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<DocumentItem | null>(null);
  const [faqGenDocs, setFaqGenDocs] = useState<DocumentItem[] | null>(null);
  const faqGenTriggerRef = useRef<HTMLButtonElement | null>(null);
  const listRequestRef = useRef<AbortController | null>(null);

  const [pageSize, setPageSize] = useState(100);
  const [cursorStack, setCursorStack] = useState<(string | null)[]>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listTotal, setListTotal] = useState(0);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(
    () => new Set(),
  );
  const activeCursor = cursorStack[pageIndex] ?? null;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedSearch(filters.search?.trim() ?? "");
      setCursorStack([null]);
      setPageIndex(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [filters.search]);

  const load = useCallback(async () => {
    listRequestRef.current?.abort();
    const controller = new AbortController();
    listRequestRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const result = await docService.listDocumentsPage(
        currentProject.id,
        {
          ...filters,
          spaceId: space.id,
          search: appliedSearch || undefined,
          cursor: activeCursor ?? undefined,
          limit: pageSize,
          sort: "id",
          order: "asc",
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setDocuments(result.documents);
      setNextCursor(result.nextCursor);
      setListTotal(result.total ?? result.documents.length);
    } catch (err) {
      if (controller.signal.aborted) return;
      setDocuments([]);
      setNextCursor(null);
      setListTotal(0);
      setError(viewErrorFrom(err));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [
    docService,
    currentProject.id,
    space.id,
    filters.subtreeRootNodeId,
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
    return () => listRequestRef.current?.abort();
  }, [load]);

  useEffect(() => {
    const onImportDone = (event: Event) => {
      const detail = (event as CustomEvent<ImportCompletedDetail>).detail;
      if (detail?.projectId && detail.projectId !== currentProject.id) return;
      if (detail?.spaceId && detail.spaceId !== space.id) return;
      invalidateHttpCache({ projectId: currentProject.id });
      void load();
    };
    window.addEventListener(IMPORT_COMPLETED_EVENT, onImportDone);
    return () =>
      window.removeEventListener(IMPORT_COMPLETED_EVENT, onImportDone);
  }, [currentProject.id, space.id, load]);

  const projectedDocuments = useMemo(
    () =>
      documents.map((doc) => {
        if (!doc.ownerUserId) return doc;
        const resolvedName = ownerDisplayMap.get(doc.ownerUserId);
        if (!resolvedName || resolvedName === doc.ownerName) return doc;
        return { ...doc, ownerName: resolvedName };
      }),
    [documents, ownerDisplayMap],
  );

  const toolbarLocales = useMemo(() => {
    const seen = new Set<string>();
    if (currentProject.defaultLocale) seen.add(currentProject.defaultLocale);
    for (const locale of availableLocales) seen.add(locale);
    for (const doc of documents) {
      for (const locale of doc.locales) seen.add(locale);
    }
    return [...seen].sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [currentProject.defaultLocale, availableLocales, documents]);

  const resetPage = () => {
    setCursorStack([null]);
    setPageIndex(0);
    setSelectedDocIds(new Set());
  };

  const isArchivedContext =
    currentProject.status === "archived" || space.lifecycle === "archived";

  const canMutate = (doc: DocumentItem) =>
    !isArchivedContext && doc.editorialState !== "archived";
  const canEdit = (doc: DocumentItem) =>
    canMutate(doc) && (docService.demo || doc.authorization?.canEdit === true);
  const canReview = (doc: DocumentItem) =>
    canMutate(doc) &&
    (docService.demo || doc.authorization?.canReview === true);

  const filtered = Boolean(
    filters.search ||
    filters.subtreeRootNodeId ||
    (filters.editorialState && filters.editorialState !== "all") ||
    (filters.audience && filters.audience !== "all") ||
    (filters.locale && filters.locale !== "all") ||
    (filters.owner && filters.owner !== "all") ||
    (filters.assignedReviewerUserId &&
      filters.assignedReviewerUserId !== "all") ||
    filters.hasOpenAnnotations !== undefined ||
    (filters.view && filters.view !== "all"),
  );

  const handleFilterChange = (newFilters: Partial<DocumentFilterParams>) => {
    setFilters((prev) => {
      const next: DocumentFilterParams = {
        ...prev,
        ...newFilters,
        spaceId: space.id,
      };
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

  const handleResetFilters = () => {
    setFilters({
      search: "",
      spaceId: space.id,
      subtreeRootNodeId: undefined,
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

  const handleSelectView = (view: SavedViewType) => {
    setFilters((prev) => ({
      ...prev,
      spaceId: space.id,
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

  const handleToggleSelect = (id: string) => {
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedDocIds(
        new Set(projectedDocuments.filter(canEdit).map((d) => d.id)),
      );
    } else {
      setSelectedDocIds(new Set());
    }
  };

  const handleToggleFolderSelection = useCallback((docIds: string[]) => {
    if (docIds.length === 0) return;
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      const allInFolderSelected = docIds.every((id) => next.has(id));
      if (allInFolderSelected) {
        for (const id of docIds) next.delete(id);
      } else {
        for (const id of docIds) next.add(id);
      }
      return next;
    });
  }, []);

  const handleToggleExpand = useCallback((nodeId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  const selectableDocuments = useMemo(
    () => projectedDocuments.filter(canEdit),
    [projectedDocuments, isArchivedContext, docService.demo],
  );

  const showEmptyFolders = !filtered && pageIndex === 0 && !nextCursor;

  const { expandableNodeIds } = useMemo(
    () =>
      buildSpaceDocumentTreeRows({
        treeNodes,
        documents: projectedDocuments,
        filtered,
        showEmptyFolders,
        expandedIds: new Set(treeNodes.map((n) => n.nodeId)),
        canEdit,
        selectedDocIds,
        subtreeRootNodeId: filters.subtreeRootNodeId,
      }),
    [
      treeNodes,
      projectedDocuments,
      filtered,
      showEmptyFolders,
      isArchivedContext,
      docService.demo,
      selectedDocIds,
      filters.subtreeRootNodeId,
    ],
  );

  const expandedIds = useMemo(() => {
    const next = new Set<string>();
    for (const id of expandableNodeIds) {
      if (!collapsedIds.has(id)) next.add(id);
    }
    return next;
  }, [expandableNodeIds, collapsedIds]);

  const { rows: treeRows } = useMemo(
    () =>
      buildSpaceDocumentTreeRows({
        treeNodes,
        documents: projectedDocuments,
        filtered,
        showEmptyFolders,
        expandedIds,
        canEdit,
        selectedDocIds,
        subtreeRootNodeId: filters.subtreeRootNodeId,
      }),
    [
      treeNodes,
      projectedDocuments,
      filtered,
      showEmptyFolders,
      expandedIds,
      isArchivedContext,
      docService.demo,
      selectedDocIds,
      filters.subtreeRootNodeId,
    ],
  );

  const allExpanded =
    expandableNodeIds.length > 0 &&
    expandableNodeIds.every((id) => !collapsedIds.has(id));

  const handleToggleExpandAll = () => {
    if (allExpanded) {
      setCollapsedIds(new Set(expandableNodeIds));
    } else {
      setCollapsedIds(new Set());
    }
  };

  const openDocument = (doc: DocumentItem, review = false) => {
    const displayedLocale =
      doc.variants.find(
        (variant) => variant.locale === currentProject.defaultLocale,
      )?.locale ??
      doc.locales[0] ??
      effectiveLocale;
    onOpenDocument(doc.id, {
      locale: displayedLocale,
      reviewMode: review,
      revision: review ? (doc.reviewRevision ?? undefined) : undefined,
    });
  };

  const page = pageIndex + 1;
  const toolbarProps = buildDocumentFilterToolbarProps({
    spaces: [space],
    filters,
    onFilterChange: handleFilterChange,
    onResetFilters: handleResetFilters,
    ownerDirectory: docService.capabilities.ownerDirectory,
    ownerOptions: ownerOptions.length > 0 ? ownerOptions : undefined,
    hideSpaceFilter: true,
    subtreeOptions,
    locales: toolbarLocales,
    reviewFilters: true,
  });
  const filterToolbarWithExpand = {
    ...toolbarProps,
    trailing:
      expandableNodeIds.length > 0 ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-testid="space-documents-toggle-expand-all"
          onClick={handleToggleExpandAll}
        >
          <ConsoleIcon
            name={allExpanded ? "unfold_less" : "unfold_more"}
            size={14}
          />
          {allExpanded ? "全部收起" : "全部展开"}
        </Button>
      ) : undefined,
  };

  return (
    <div className="space-y-3.5" data-testid="space-documents-tab">
      {currentProject.status === "archived" ? (
        <ContextBanner
          tone="warning"
          icon="archive"
          title="项目已归档，空间文档管理为只读状态。"
          data-testid="space-documents-archived-banner"
        />
      ) : space.lifecycle === "archived" ? (
        <ContextBanner
          tone="warning"
          icon="archive"
          title="当前知识空间已归档，文档批量变更已冻结。"
          data-testid="space-documents-archived-banner"
        />
      ) : aiSettingsError ? (
        <ContextBanner
          tone="warning"
          icon="warning"
          title={aiSettingsError}
          data-testid="space-documents-ai-settings-error-banner"
        />
      ) : null}

      {!error && (
        <div
          data-list-meta-row=""
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border/60 pb-2"
        >
          <ViewTabs<SavedViewType>
            ariaLabel="空间文档视图"
            data-testid="space-documents-view-tabs"
            activeView={filters.view ?? "all"}
            onChange={handleSelectView}
            items={[
              {
                id: "all",
                label: "全部",
                count: stats.totalDocs,
                testId: "space-doc-view-all",
              },
              {
                id: "assigned_to_me",
                label: "待我审阅",
                testId: "space-doc-view-assigned-to-me",
              },
              {
                id: "owned_by_me",
                label: "我负责的",
                testId: "space-doc-view-owned-by-me",
              },
              {
                id: "in_review",
                label: "审核中",
                count: stats.inReviewDocs,
                testId: "space-doc-view-in-review",
              },
            ]}
          />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <SummaryBar
              ariaLabel="空间文档编校统计"
              data-testid="space-documents-summary-bar"
              compact
              items={[
                {
                  id: "total",
                  label: "空间文档",
                  value: stats.totalDocs,
                  emphasis: true,
                  testId: "space-summary-total",
                },
                {
                  id: "draft",
                  label: "草稿",
                  value: stats.draftDocs,
                  tone: "warning",
                  testId: "space-summary-draft",
                },
                {
                  id: "in-review",
                  label: "审核中",
                  value: stats.inReviewDocs,
                  tone: "info",
                  testId: "space-summary-in-review",
                },
                {
                  id: "approved",
                  label: "已批准",
                  value: stats.approvedDocs,
                  tone: "success",
                  testId: "space-summary-approved",
                },
              ]}
              hint="文档状态反映编校阶段；发布状态由发布站点独立管理"
            />
            {canAuthor && onCreateDocument && (
              <Button
                type="button"
                size="sm"
                data-testid="space-documents-create-btn"
                onClick={onCreateDocument}
              >
                <ConsoleIcon name="add" size={14} />
                新建文档
              </Button>
            )}
          </div>
        </div>
      )}

      {!error && <FilterToolbar {...filterToolbarWithExpand} />}

      <Section ariaLabel="空间文档列表" variant="flush">
        {!error && !isArchivedContext && (
          <DocumentBulkActionBar
            key={JSON.stringify(filters)}
            documents={projectedDocuments.filter(
              (doc) => selectedDocIds.has(doc.id) && canEdit(doc),
            )}
            spaces={[space]}
            defaultLocale={effectiveLocale}
            documentService={docService}
            supported
            canGenerateFaq={canGenerateFaq}
            onGenerateFaq={(docs, triggerEl) => {
              const kdocs = filterKdocDocuments(docs);
              if (kdocs.length === 0) return;
              faqGenTriggerRef.current = triggerEl;
              setFaqGenDocs(kdocs);
            }}
            onClearSelection={() => setSelectedDocIds(new Set())}
            onSettled={(failedIds) => {
              setSelectedDocIds(new Set(failedIds));
              invalidateHttpCache({ projectId: currentProject.id });
              void load();
              onSpaceMutated();
            }}
          />
        )}
        {loading || error || projectedDocuments.length === 0 ? (
          <DocumentEmptyState
            loading={loading}
            error={error}
            filtered={filtered}
            onRetry={() => void load()}
            onResetFilters={handleResetFilters}
            onCreateDocument={
              canAuthor && onCreateDocument ? onCreateDocument : undefined
            }
          />
        ) : (
          <>
            <SpaceDocumentTreeTable
              rows={treeRows}
              selectableDocuments={selectableDocuments}
              selectedDocIds={selectedDocIds}
              onToggleSelect={handleToggleSelect}
              onToggleFolderSelection={handleToggleFolderSelection}
              onSelectAll={handleSelectAll}
              onToggleExpand={handleToggleExpand}
              onOpenDocument={openDocument}
              onOpenAncestorDocument={(docId) =>
                onOpenDocument(docId, { locale: effectiveLocale })
              }
              onOpenFolder={onOpenFolder}
              onDeleteDocument={(doc) => setDeleteTarget(doc)}
              canEdit={canEdit}
              canReview={canReview}
            />
            <PaginationBar
              itemCount={projectedDocuments.length}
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
                    {[50, 100].map((size) => (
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

      {faqGenDocs && canGenerateFaq && !error && (
        <GenerateFaqDraftsModal
          projectId={currentProject.id}
          projectName={currentProject.name}
          defaultLocale={
            filters.locale && filters.locale !== "all"
              ? filters.locale
              : effectiveLocale || faqGenDocs[0]?.locales[0] || "zh-CN"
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
            window.location.hash = `/projects/${encodeURIComponent(currentProject.id)}/faq${demo ? "?demo=fixture" : ""}`;
          }}
          onNavigateFaqEditor={(faqId, faqLocale) => {
            window.location.hash = `/projects/${encodeURIComponent(currentProject.id)}/faq?faqId=${encodeURIComponent(faqId)}&locale=${encodeURIComponent(faqLocale)}${demo ? "&demo=fixture" : ""}`;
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
            invalidateHttpCache({ projectId: currentProject.id });
            void load();
            onSpaceMutated();
          }}
        />
      )}
    </div>
  );
};
