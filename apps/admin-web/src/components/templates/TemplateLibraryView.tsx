import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  toast,
} from "@docfabric/ui";
import {
  AsyncState,
  ConfirmAction,
  ListPage,
  Section,
  StatusBadge,
} from "../patterns/index.ts";
import { viewErrorFrom, type ViewError } from "../common/listStates.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import {
  downloadTemplatePackage,
  type DocumentTemplate,
  type DocumentTemplateCategory,
  type DocumentTemplateCategoryItem,
  type DocumentTemplateService,
  type DocumentTemplateSummary,
} from "../../services/documentTemplateService.ts";
import type { DocumentService } from "../../services/documentService.ts";
import type { DocumentItem, Project, SpaceItem } from "../../types.ts";
import { CreateDocumentFromTemplateModal } from "./CreateDocumentFromTemplateModal.tsx";
import { CreateTemplateModal } from "./CreateTemplateModal.tsx";
import { TemplateCategoryManagerModal } from "./TemplateCategoryManagerModal.tsx";
import { TemplateImportModal } from "./TemplateImportModal.tsx";
import { TemplatePreviewModal } from "./TemplatePreviewModal.tsx";
import {
  buildTemplateCategoryOptions,
  filterTemplatesByViewSource,
  listAllDocumentTemplates,
  projectCanWriteTemplate,
  resolveTemplateCategoryLabel,
  templateCreateReadOnlyReason,
  templateListQueryForView,
  templateReadOnlyReason,
  templateScopeLabel,
  templateSourceLabel,
  templateWarningsSummary,
  templateCanCreateInScope,
  writableTemplateSpaces,
  type TemplateSourceFilter,
  type TemplateWriteContext,
} from "./templateModels.ts";

export interface TemplateLibraryViewProps {
  currentProject: Project;
  spaces?: readonly SpaceItem[];
  service?: DocumentTemplateService;
  documentService?: DocumentService;
  demo?: boolean;
  initialCreateDocOpen?: boolean;
  onBack?: () => void;
  onOpenTemplate?: (templateId: string) => void;
  onOpenDocument?: (document: DocumentItem) => void;
}

export function TemplateLibraryView({
  currentProject,
  spaces,
  service: injectedService,
  documentService: injectedDocumentService,
  demo = false,
  initialCreateDocOpen = false,
  onBack,
  onOpenTemplate,
  onOpenDocument,
}: TemplateLibraryViewProps) {
  const services = useConsoleServices(demo);
  const service = injectedService ?? services.documentTemplate;
  const documentService = injectedDocumentService ?? services.document;
  const spaceService = services.space;
  const [loadedSpaces, setLoadedSpaces] = useState<SpaceItem[]>([]);
  const [spacesLoadError, setSpacesLoadError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [appliedQ, setAppliedQ] = useState("");
  const [scope, setScope] = useState<TemplateSourceFilter>("all");
  const [category, setCategory] = useState<DocumentTemplateCategory | "all">(
    "all",
  );
  const [spaceId, setSpaceId] = useState("all");
  const [categories, setCategories] = useState<DocumentTemplateCategoryItem[]>(
    [],
  );
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [templates, setTemplates] = useState<DocumentTemplateSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ViewError | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [createDocDialog, setCreateDocDialog] = useState<{
    open: boolean;
    templateId?: string;
  } | null>(null);
  const autoOpenedCreateDocRef = useRef(false);
  const [createModalState, setCreateModalState] = useState<{
    sourceTemplate?: DocumentTemplate;
  } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [deleteState, setDeleteState] = useState<{
    template: DocumentTemplate;
    etag: string;
  } | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [exportBusyId, setExportBusyId] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<{
    name: string;
    warnings: string[];
  } | null>(null);
  const categoryButtonRef = useRef<HTMLButtonElement | null>(null);
  const createTemplateButtonRef = useRef<HTMLButtonElement | null>(null);
  const importButtonRef = useRef<HTMLButtonElement | null>(null);
  const listAbortRef = useRef<AbortController | null>(null);

  const loadCategories = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const items = await service.listCategories(currentProject.id, signal);
        if (!signal?.aborted) setCategories(items);
      } catch {
        if (!signal?.aborted) setCategories([]);
      }
    },
    [service, currentProject.id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadCategories(controller.signal);
    return () => controller.abort();
  }, [loadCategories, refreshKey]);

  const categoryOptions = useMemo(
    () => buildTemplateCategoryOptions(categories),
    [categories],
  );

  const openTemplatePage = useCallback(
    (templateId: string) => {
      if (onOpenTemplate) {
        onOpenTemplate(templateId);
      } else if (typeof window !== "undefined") {
        window.location.hash = `/projects/${encodeURIComponent(currentProject.id)}/templates/${encodeURIComponent(templateId)}${demo ? "?demo=fixture" : ""}`;
      }
    },
    [onOpenTemplate, currentProject.id, demo],
  );

  const hasInjectedSpaces = Boolean(spaces && spaces.length > 0);
  useEffect(() => {
    if (hasInjectedSpaces) {
      setSpacesLoadError(null);
      return;
    }
    const controller = new AbortController();
    void spaceService
      .listSpaces(
        currentProject.id,
        undefined,
        { includeCounts: false },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setLoadedSpaces(res.spaces);
        setSpacesLoadError(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadedSpaces([]);
        setSpacesLoadError(
          err instanceof Error
            ? `无法读取知识空间列表：${err.message}`
            : "无法读取知识空间列表，部分空间模板操作可能不可用。",
        );
      });
    return () => controller.abort();
  }, [hasInjectedSpaces, spaceService, currentProject.id]);

  const effectiveSpaces = useMemo<readonly SpaceItem[]>(
    () => (hasInjectedSpaces ? spaces! : loadedSpaces),
    [hasInjectedSpaces, spaces, loadedSpaces],
  );

  useEffect(() => {
    if (initialCreateDocOpen && !autoOpenedCreateDocRef.current) {
      autoOpenedCreateDocRef.current = true;
      setCreateDocDialog({ open: true });
    }
    if (!initialCreateDocOpen) {
      autoOpenedCreateDocRef.current = false;
    }
  }, [initialCreateDocOpen]);

  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedQ(q), 300);
    return () => window.clearTimeout(timer);
  }, [q]);

  const writeContext = useMemo<TemplateWriteContext>(
    () => ({
      projectArchived: currentProject.status === "archived",
      projectRole: currentProject.role,
      spaces: effectiveSpaces,
      demo,
    }),
    [currentProject.status, currentProject.role, effectiveSpaces, demo],
  );
  const readOnlyReason = templateCreateReadOnlyReason(writeContext);
  const canManageCategories = projectCanWriteTemplate(writeContext);
  const writableSpaces = useMemo(
    () => writableTemplateSpaces(writeContext),
    [writeContext],
  );

  const load = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const query = templateListQueryForView({
        q: appliedQ,
        scope,
        category,
        spaceId,
      });
      const items = await listAllDocumentTemplates(
        service,
        currentProject.id,
        query,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setTemplates(filterTemplatesByViewSource(items, scope));
    } catch (err) {
      if (controller.signal.aborted) return;
      setTemplates([]);
      setError(viewErrorFrom(err));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [
    service,
    currentProject.id,
    appliedQ,
    scope,
    category,
    spaceId,
    refreshKey,
  ]);

  useEffect(() => {
    void load();
    return () => {
      listAbortRef.current?.abort();
    };
  }, [load]);

  const refresh = () => setRefreshKey((n) => n + 1);

  const resetFilters = () => {
    setQ("");
    setAppliedQ("");
    setScope("all");
    setCategory("all");
    setSpaceId("all");
  };

  const filteredActive =
    Boolean(q.trim()) ||
    scope !== "all" ||
    category !== "all" ||
    spaceId !== "all";

  const openClone = async (summary: DocumentTemplateSummary) => {
    if (actionBusyId) return;
    setActionBusyId(summary.templateId);
    try {
      const tagged = await service.getTemplate(
        currentProject.id,
        summary.templateId,
      );
      setCreateModalState({ sourceTemplate: tagged.value });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "无法读取模板详情。");
    } finally {
      setActionBusyId(null);
    }
  };

  const openDelete = async (summary: DocumentTemplateSummary) => {
    if (actionBusyId) return;
    setActionBusyId(summary.templateId);
    try {
      const tagged = await service.getTemplate(
        currentProject.id,
        summary.templateId,
      );
      setDeleteError("");
      setDeleteState({ template: tagged.value, etag: tagged.etag });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "无法读取模板详情。");
    } finally {
      setActionBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteState || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError("");
    try {
      await service.deleteTemplate(
        currentProject.id,
        deleteState.template.templateId,
        deleteState.etag,
      );
      toast.success(`已删除模板「${deleteState.template.name}」`);
      setDeleteState(null);
      refresh();
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : "删除模板失败，请重试。",
      );
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleExport = async (summary: DocumentTemplateSummary) => {
    if (exportBusyId) return;
    setExportBusyId(summary.templateId);
    try {
      const result = await service.exportTemplatePackage(
        currentProject.id,
        summary.templateId,
      );
      downloadTemplatePackage(result);
      toast.success(`已导出模板「${summary.name}」：${result.filename}`);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "导出模板失败，请重试。",
      );
    } finally {
      setExportBusyId(null);
    }
  };

  const headerActions = (
    <>
      {onBack && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="templates-back-btn"
          onClick={onBack}
        >
          <ConsoleIcon name="arrow_back" size={14} />
          返回
        </Button>
      )}
      {readOnlyReason && (
        <span
          data-testid="templates-write-disabled-reason"
          className="self-center text-xs text-muted-foreground"
        >
          {readOnlyReason}
        </span>
      )}
      <Button
        ref={categoryButtonRef}
        type="button"
        size="sm"
        variant="outline"
        data-testid="templates-categories-btn"
        onClick={() => setCategoryManagerOpen(true)}
      >
        <ConsoleIcon name="category" size={14} />
        分类管理
      </Button>
      <Button
        ref={createTemplateButtonRef}
        type="button"
        size="sm"
        variant="outline"
        disabled={Boolean(readOnlyReason)}
        title={readOnlyReason ?? "新建项目或空间模板"}
        data-testid="templates-create-btn"
        onClick={() => setCreateModalState({})}
      >
        <ConsoleIcon name="add" size={14} />
        新建模板
      </Button>
      <Button
        ref={importButtonRef}
        type="button"
        size="sm"
        variant="default"
        disabled={Boolean(readOnlyReason)}
        title={readOnlyReason ?? "从 .dfpkg 原生包导入模板"}
        data-testid="templates-import-btn"
        onClick={() => setImportOpen(true)}
      >
        <ConsoleIcon name="file_upload" size={14} />
        导入 .dfpkg
      </Button>
    </>
  );

  return (
    <>
      <ListPage
        header={{
          title: "模板库",
          description: `管理 ${currentProject.name} 的内置、项目共享与知识空间专属文档模板；模板建文只生成草稿，不会自动提审、批准或发布。`,
          actions: headerActions,
        }}
        contextBanner={
          readOnlyReason
            ? {
                tone: "warning",
                icon: "lock",
                title: readOnlyReason,
                "data-testid": "templates-readonly-banner",
              }
            : spacesLoadError
              ? {
                  tone: "warning",
                  icon: "warning",
                  title: spacesLoadError,
                  "data-testid": "templates-spaces-error-banner",
                }
              : undefined
        }
        banners={
          importNotice && importNotice.warnings.length > 0 ? (
            <Alert
              role="status"
              variant="warning"
              data-testid="templates-import-warnings"
            >
              <ConsoleIcon name="warning" size={16} />
              <AlertDescription className="space-y-1 text-xs">
                <p>模板「{importNotice.name}」已导入，存在以下提示：</p>
                {importNotice.warnings.map((warning, index) => (
                  <p key={`${warning}-${index}`}>{warning}</p>
                ))}
              </AlertDescription>
            </Alert>
          ) : undefined
        }
        filterToolbar={{
          searchValue: q,
          onSearchChange: setQ,
          searchPlaceholder: "搜索模板名称或说明",
          searchAriaLabel: "搜索模板名称或说明",
          searchInputTestId: "templates-search-input",
          filters: [
            {
              id: "template-filter-scope",
              label: "模板范围",
              value: scope,
              onChange: (value) => setScope(value as TemplateSourceFilter),
              options: [
                { value: "all", label: "全部模板" },
                { value: "builtin", label: "内置模板" },
                { value: "project", label: "项目模板" },
                { value: "space", label: "空间模板" },
              ],
            },
            {
              id: "template-filter-category",
              label: "分类",
              value: category,
              onChange: (value) =>
                setCategory(value as DocumentTemplateCategory | "all"),
              options: [
                { value: "all", label: "全部分类" },
                ...categoryOptions,
              ],
            },
            {
              id: "template-filter-space",
              label: "知识空间",
              value: spaceId,
              onChange: setSpaceId,
              options: [
                { value: "all", label: "全部空间" },
                ...effectiveSpaces.map((space) => ({
                  value: space.id,
                  label: space.name,
                })),
              ],
            },
          ],
          hasActiveFilters: filteredActive,
          onReset: resetFilters,
          trailing: (
            <span className="text-xs text-muted-foreground" role="status">
              {loading ? "加载中…" : `共 ${templates.length} 个模板`}
            </span>
          ),
        }}
        data-testid="template-library-view"
      >
        <Section
          ariaLabel="文档模板列表"
          variant="flush"
          contentClassName="p-0"
        >
          {loading ? (
            <AsyncState
              state="loading"
              variant="compact"
              loadingLabel="正在加载文档模板…"
            />
          ) : error ? (
            <AsyncState
              state="error"
              variant="compact"
              error={error}
              primaryAction={{ label: "重试加载", onClick: () => void load() }}
            />
          ) : templates.length === 0 ? (
            <AsyncState
              state="empty"
              variant="inline"
              surface="dashed"
              icon="auto_stories"
              title={
                filteredActive ? "未找到匹配的文档模板" : "暂无自定义文档模板"
              }
              description={
                filteredActive
                  ? "请调整搜索关键词或筛选条件后重试。"
                  : "内置 4 套模板（PRD / SOP / 故障复盘 / Release Notes）开箱即用，可直接从模板新建文档或克隆为自定义模板。"
              }
              primaryAction={
                filteredActive
                  ? { label: "重置筛选", onClick: resetFilters }
                  : readOnlyReason
                    ? undefined
                    : {
                        label: "新建模板",
                        onClick: () => setCreateModalState({}),
                      }
              }
            />
          ) : (
            <ul className="divide-y divide-border" data-testid="template-list">
              {templates.map((template) => {
                const rowReadOnlyReason = templateReadOnlyReason(
                  template,
                  writeContext,
                );
                const canUseTemplate = templateCanCreateInScope(writeContext);
                const canEditRow = !rowReadOnlyReason;
                const deleteDisabled =
                  Boolean(rowReadOnlyReason) ||
                  template.source === "builtin" ||
                  Boolean(actionBusyId);
                const createDocDisabled =
                  writableSpaces.length === 0 || !canUseTemplate;
                const cloneDisabled = !canUseTemplate || Boolean(actionBusyId);
                const sourceTone =
                  template.source === "builtin"
                    ? "info"
                    : template.source === "space"
                      ? "accent"
                      : "neutral";
                return (
                  <li
                    key={template.templateId}
                    data-testid={`template-row-${template.templateId}`}
                    className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="link"
                          className="h-auto p-0 text-left text-sm font-semibold text-foreground [overflow-wrap:anywhere]"
                          data-testid={`template-open-${template.templateId}`}
                          onClick={() => openTemplatePage(template.templateId)}
                        >
                          {template.name}
                        </Button>
                        <StatusBadge tone={sourceTone}>
                          {templateSourceLabel(template.source)}
                        </StatusBadge>
                        <Badge variant="outline">
                          {resolveTemplateCategoryLabel(template, categories)}
                        </Badge>
                        <Badge variant="outline">{template.locale}</Badge>
                        <Badge variant="outline">
                          {template.defaultAudience}
                        </Badge>
                        <span className="text-xs text-muted-foreground">
                          {templateScopeLabel(template, effectiveSpaces)}
                        </span>
                        {template.source === "builtin" && (
                          <Badge variant="secondary">只读</Badge>
                        )}
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                        {template.description || "暂无模板说明"}
                      </p>
                      {template.titlePattern && (
                        <p className="text-xs text-muted-foreground">
                          标题模式：{template.titlePattern}
                        </p>
                      )}
                      {rowReadOnlyReason && (
                        <p
                          className="text-xs text-muted-foreground"
                          data-testid={`template-readonly-reason-${template.templateId}`}
                        >
                          {rowReadOnlyReason}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={createDocDisabled}
                        title={
                          createDocDisabled
                            ? "当前没有可创建文档的活跃知识空间，或账号无编辑权限"
                            : "从该模板创建草稿文档"
                        }
                        data-testid={`template-create-doc-${template.templateId}`}
                        onClick={() =>
                          setCreateDocDialog({
                            open: true,
                            templateId: template.templateId,
                          })
                        }
                      >
                        <ConsoleIcon name="add" size={12} />
                        新建文档
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        data-testid={`template-edit-${template.templateId}`}
                        onClick={() => openTemplatePage(template.templateId)}
                      >
                        <ConsoleIcon
                          name={canEditRow ? "edit" : "visibility"}
                          size={12}
                        />
                        {canEditRow ? "编辑" : "查看"}
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            aria-label="更多模板操作"
                            data-testid={`template-more-${template.templateId}`}
                          >
                            <ConsoleIcon name="more_horiz" size={12} />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            data-testid={`template-preview-${template.templateId}`}
                            onSelect={() => setPreviewId(template.templateId)}
                          >
                            <ConsoleIcon name="visibility" size={14} />
                            快速预览
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={cloneDisabled}
                            title={
                              cloneDisabled
                                ? "当前没有可写入的模板作用域"
                                : "克隆为自定义模板"
                            }
                            data-testid={`template-clone-${template.templateId}`}
                            onSelect={() => void openClone(template)}
                          >
                            <ConsoleIcon name="content_copy" size={14} />
                            克隆
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={exportBusyId === template.templateId}
                            title="导出 .dfpkg 原生包"
                            data-testid={`template-export-${template.templateId}`}
                            onSelect={() => void handleExport(template)}
                          >
                            <ConsoleIcon name="download" size={14} />
                            {exportBusyId === template.templateId
                              ? "导出中…"
                              : "导出 .dfpkg"}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={deleteDisabled}
                            title={
                              rowReadOnlyReason ??
                              (template.source === "builtin"
                                ? "内置模板为只读，可克隆后删除自定义副本"
                                : "删除自定义模板")
                            }
                            data-testid={`template-delete-${template.templateId}`}
                            onSelect={() => void openDelete(template)}
                          >
                            <ConsoleIcon name="delete" size={14} />
                            删除
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </ListPage>

      {previewId && (
        <TemplatePreviewModal
          projectId={currentProject.id}
          templateId={previewId}
          spaces={effectiveSpaces}
          categories={categories}
          service={service}
          onOpenEditor={(tplId) => openTemplatePage(tplId)}
          onClose={() => setPreviewId(null)}
        />
      )}
      {createDocDialog?.open && (
        <CreateDocumentFromTemplateModal
          projectId={currentProject.id}
          spaces={writableSpaces}
          defaultTemplateId={createDocDialog.templateId}
          service={service}
          documentService={documentService}
          onClose={() => {
            setCreateDocDialog(null);
            if (typeof window !== "undefined") {
              const raw = window.location.hash;
              const [pathPart, queryPart] = raw.split("?");
              if (queryPart) {
                const params = new URLSearchParams(queryPart);
                if (params.has("createDoc")) {
                  params.delete("createDoc");
                  const nextQs = params.toString();
                  window.history.replaceState(
                    window.history.state,
                    "",
                    `${pathPart}${nextQs ? `?${nextQs}` : ""}`,
                  );
                }
              }
            }
          }}
          onSuccess={(created) => {
            toast.success(`已从模板创建草稿文档「${created.title}」`);
            if (onOpenDocument) onOpenDocument(created);
          }}
        />
      )}
      {createModalState && (
        <CreateTemplateModal
          projectId={currentProject.id}
          defaultLocale={currentProject.defaultLocale}
          sourceTemplate={createModalState.sourceTemplate}
          categories={categories}
          writeContext={writeContext}
          service={service}
          fallbackFocusElement={createTemplateButtonRef.current}
          onClose={() => setCreateModalState(null)}
          onCreated={({ template }) => {
            setCreateModalState(null);
            toast.success(`已创建模板「${template.name}」，正在打开编辑器`);
            openTemplatePage(template.templateId);
          }}
          onOpenCategoryManager={() => setCategoryManagerOpen(true)}
        />
      )}
      {categoryManagerOpen && (
        <TemplateCategoryManagerModal
          projectId={currentProject.id}
          canManage={canManageCategories}
          readOnlyReason={
            currentProject.status === "archived"
              ? "项目已归档，模板分类只读。"
              : "当前账号没有项目编辑权限，模板分类只读。"
          }
          service={service}
          fallbackFocusElement={categoryButtonRef.current}
          onClose={() => setCategoryManagerOpen(false)}
          onChanged={() => {
            refresh();
          }}
        />
      )}
      {importOpen && (
        <TemplateImportModal
          projectId={currentProject.id}
          spaces={effectiveSpaces}
          categories={categories}
          writeContext={writeContext}
          service={service}
          fallbackFocusElement={importButtonRef.current}
          onClose={() => setImportOpen(false)}
          onImported={({ template }) => {
            setImportOpen(false);
            const warnings = templateWarningsSummary(template.warnings);
            setImportNotice({ name: template.name, warnings });
            toast.success(`已导入模板「${template.name}」`);
            refresh();
          }}
        />
      )}
      <ConfirmAction
        open={deleteState !== null}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) {
            setDeleteState(null);
            setDeleteError("");
          }
        }}
        title="删除文档模板"
        description={
          deleteState
            ? `确认删除模板「${deleteState.template.name}」？已从该模板创建的文档不会被删除，也不会受影响。`
            : ""
        }
        confirmLabel="确认删除"
        confirmVariant="destructive"
        confirming={deleteBusy}
        onConfirm={confirmDelete}
        details={
          deleteError ? (
            <span role="alert" className="text-destructive-surface-foreground">
              {deleteError}
            </span>
          ) : (
            <span>删除后不可恢复；此操作仅移除模板本身。</span>
          )
        }
      />
    </>
  );
}
