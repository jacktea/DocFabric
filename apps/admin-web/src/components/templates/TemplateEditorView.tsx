import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
  Input,
  Textarea,
  toast,
} from "@docfabric/ui";
import {
  KdocEditor,
  type KdocAssetRequest,
  type KdocEditorHandle,
  type KdocEditorVariant,
} from "@docfabric/kdoc-editor";
import {
  createAttachmentDisplayRef,
  createImageDisplayRef,
  downloadAssetContent,
  insertKinds as coreInsertKinds,
  type AttachmentActions,
  type KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import { tiptapToKdoc } from "@docfabric/kdoc-tiptap";
import { renderKdocHtml, type KDocNode } from "@docfabric/kdoc-renderer";
import "@docfabric/kdoc-editor/styles.css";
import "@docfabric/kdoc-renderer/styles.css";
import {
  AsyncState,
  ConfirmAction,
  ContextBanner,
  CopyableId,
  FormField,
  StatusBadge,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import {
  EditorProperties,
  EditorPropertiesToggle,
  useEditorProperties,
} from "../editor/EditorProperties.tsx";
import { EditorVariantToggle } from "../editor/EditorVariantToggle.tsx";
import { EditorWidthToggle } from "../editor/EditorWidthToggle.tsx";
import { EditorZenControls } from "../editor/EditorZenControls.tsx";
import { useInlineDocumentLinks } from "../editor/useInlineDocumentLinks.tsx";
import { useDrawingEditorHost } from "../editor/useDrawingEditorHost.tsx";
import {
  getEditorPageWidthClass,
  loadEditorVariantPreference,
  saveEditorVariantPreference,
  useLayoutPreferencesOptional,
  type EditorWidthMode,
} from "../layout/layoutPreferences.tsx";
import { AssetPickerModal } from "../assets/AssetPickerModal.tsx";
import {
  importEditorExternalImage,
  uploadEditorImage,
} from "../../services/adminAssetUpload.ts";
import { createPreviewHost } from "../../editor/previewHost.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import {
  downloadTemplatePackage,
  DocumentTemplateServiceError,
  type DocumentTemplate,
  type DocumentTemplateCategoryItem,
  type DocumentTemplateService,
} from "../../services/documentTemplateService.ts";
import type { DocumentService } from "../../services/documentService.ts";
import type { DocumentItem, Project, SpaceItem } from "../../types.ts";
import {
  audienceOptions,
  localePattern,
} from "../spaces/SpaceMetadataFields.tsx";
import { CreateDocumentFromTemplateModal } from "./CreateDocumentFromTemplateModal.tsx";
import { CreateTemplateModal } from "./CreateTemplateModal.tsx";
import { TemplateCategoryManagerModal } from "./TemplateCategoryManagerModal.tsx";
import {
  buildTemplateCategoryOptions,
  projectCanWriteTemplate,
  resolveTemplateCategoryLabel,
  templateCanCreateInScope,
  templateReadOnlyReason,
  templateScopeLabel,
  templateSourceLabel,
  templateWarningsSummary,
  titlePatternPreview,
  writableTemplateSpaces,
  type TemplateWriteContext,
} from "./templateModels.ts";

export interface TemplateEditorViewProps {
  currentProject: Project;
  templateId: string;
  spaces?: readonly SpaceItem[];
  service?: DocumentTemplateService;
  documentService?: DocumentService;
  demo?: boolean;
  registerLeave?: (check: (() => boolean) | null) => void;
  onBack: () => void;
  onOpenTemplate: (templateId: string) => void;
  onOpenDocument?: (document: DocumentItem) => void;
}

interface TemplateDraftMeta {
  name: string;
  description: string;
  category: string;
  locale: string;
  defaultAudience: DocumentTemplate["defaultAudience"];
  titlePattern: string;
}

function metaFromTemplate(tpl: DocumentTemplate): TemplateDraftMeta {
  return {
    name: tpl.name,
    description: tpl.description,
    category: tpl.category,
    locale: tpl.locale,
    defaultAudience: tpl.defaultAudience,
    titlePattern: tpl.titlePattern,
  };
}

function serializeTemplateSnapshot(
  meta: TemplateDraftMeta,
  body: DocumentTemplate["body"],
): string {
  return JSON.stringify({
    name: meta.name,
    description: meta.description,
    category: meta.category,
    locale: meta.locale,
    defaultAudience: meta.defaultAudience,
    titlePattern: meta.titlePattern,
    body,
  });
}

function formatUpdatedAt(iso: string): string {
  try {
    return new Date(iso).toLocaleString("zh-CN");
  } catch {
    return iso;
  }
}

export const TemplateEditorView: React.FC<TemplateEditorViewProps> = ({
  currentProject,
  templateId,
  spaces,
  service: injectedService,
  documentService: injectedDocumentService,
  demo = false,
  registerLeave,
  onBack,
  onOpenTemplate,
  onOpenDocument,
}) => {
  const services = useConsoleServices(demo);
  const service = injectedService ?? services.documentTemplate;
  const documentService = injectedDocumentService ?? services.document;
  const spaceService = services.space;
  const runtimeServices = useConsoleServices(service.demo);
  const assetService = runtimeServices.asset;
  const editorService = runtimeServices.editor;
  const snippetService = runtimeServices.snippet;
  const real = !service.demo;

  const [loadedSpaces, setLoadedSpaces] = useState<SpaceItem[]>([]);
  const hasInjectedSpaces = Boolean(spaces && spaces.length > 0);
  useEffect(() => {
    if (hasInjectedSpaces) return;
    const controller = new AbortController();
    void spaceService
      .listSpaces(
        currentProject.id,
        undefined,
        { includeCounts: false },
        controller.signal,
      )
      .then((res) => {
        if (!controller.signal.aborted) setLoadedSpaces(res.spaces);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadedSpaces([]);
      });
    return () => controller.abort();
  }, [hasInjectedSpaces, spaceService, currentProject.id]);

  const effectiveSpaces = useMemo<readonly SpaceItem[]>(
    () => (hasInjectedSpaces ? spaces! : loadedSpaces),
    [hasInjectedSpaces, spaces, loadedSpaces],
  );

  const [categories, setCategories] = useState<DocumentTemplateCategoryItem[]>(
    [],
  );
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
  }, [loadCategories]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [template, setTemplate] = useState<DocumentTemplate | null>(null);
  const [etag, setEtag] = useState("");
  const [meta, setMeta] = useState<TemplateDraftMeta>({
    name: "",
    description: "",
    category: "custom",
    locale: currentProject.defaultLocale ?? "zh-CN",
    defaultAudience: "Internal",
    titlePattern: "",
  });
  const [body, setBody] = useState<DocumentTemplate["body"] | null>(null);
  const [editorInitialBody, setEditorInitialBody] = useState<
    DocumentTemplate["body"] | null
  >(null);
  const [bodyError, setBodyError] = useState("");
  const [savedSnapshot, setSavedSnapshot] = useState("");
  const [reloadToken, setReloadToken] = useState(0);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [createDocOpen, setCreateDocOpen] = useState(false);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [assetPickerRequest, setAssetPickerRequest] =
    useState<KdocAssetRequest | null>(null);

  const kdocRef = useRef<KdocEditorHandle>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const attachmentActionsRef = useRef<AttachmentActions | null>(null);
  const layoutPrefs = useLayoutPreferencesOptional();
  const [fallbackZen, setFallbackZen] = useState(false);
  const [fallbackWidthMode, setFallbackWidthMode] =
    useState<EditorWidthMode>("standard");
  const [fallbackEditorVariant, setFallbackEditorVariant] =
    useState<KdocEditorVariant>(() => loadEditorVariantPreference());

  const zenMode = layoutPrefs ? layoutPrefs.zenMode : fallbackZen;
  const setZenMode = layoutPrefs ? layoutPrefs.setZenMode : setFallbackZen;
  const editorWidthMode = layoutPrefs
    ? layoutPrefs.editorWidthMode
    : fallbackWidthMode;
  const setEditorWidthMode = layoutPrefs
    ? layoutPrefs.setEditorWidthMode
    : setFallbackWidthMode;
  const editorVariant = layoutPrefs
    ? layoutPrefs.editorVariant
    : fallbackEditorVariant;
  const setEditorVariant = useCallback(
    (next: KdocEditorVariant) => {
      if (layoutPrefs) {
        layoutPrefs.setEditorVariant(next);
      } else {
        setFallbackEditorVariant(next);
        saveEditorVariantPreference(next);
      }
    },
    [layoutPrefs],
  );
  const properties = useEditorProperties(!zenMode, true, workspaceRef);

  const loadTemplate = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError("");
      setConflict(false);
      setSaveError("");
      try {
        const tagged = await service.getTemplate(
          currentProject.id,
          templateId,
          signal,
        );
        if (signal?.aborted) return;
        const nextMeta = metaFromTemplate(tagged.value);
        const clonedBody = structuredClone(
          tagged.value.body,
        ) as DocumentTemplate["body"];
        setTemplate(tagged.value);
        setEtag(tagged.etag);
        setMeta(nextMeta);
        setBody(clonedBody);
        setEditorInitialBody(structuredClone(clonedBody));
        setBodyError("");
        setSavedSnapshot(serializeTemplateSnapshot(nextMeta, clonedBody));
        setReloadToken((n) => n + 1);
      } catch (err) {
        if (signal?.aborted) return;
        setTemplate(null);
        setLoadError(err instanceof Error ? err.message : "无法读取模板详情。");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [service, currentProject.id, templateId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadTemplate(controller.signal);
    return () => controller.abort();
  }, [loadTemplate]);

  const writeContext = useMemo<TemplateWriteContext>(
    () => ({
      projectArchived: currentProject.status === "archived",
      projectRole: currentProject.role,
      spaces: effectiveSpaces,
      demo,
    }),
    [currentProject.status, currentProject.role, effectiveSpaces, demo],
  );

  const readOnlyReason = template
    ? templateReadOnlyReason(template, writeContext)
    : null;
  const canWrite = Boolean(template && !readOnlyReason);
  const canCreateDoc =
    templateCanCreateInScope(writeContext) &&
    writableTemplateSpaces(writeContext).length > 0;
  const canClone = templateCanCreateInScope(writeContext);
  const canManageCategories = projectCanWriteTemplate(writeContext);

  const isDirty = useMemo(() => {
    if (!template || !body || !canWrite) return false;
    return serializeTemplateSnapshot(meta, body) !== savedSnapshot;
  }, [template, body, canWrite, meta, savedSnapshot]);

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  useEffect(() => {
    if (!registerLeave) return;
    registerLeave(() => {
      if (!isDirtyRef.current) return true;
      return window.confirm("当前模板有未保存修改，确定离开并放弃更改吗？");
    });
    return () => registerLeave(null);
  }, [registerLeave]);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const { imageDisplay, attachmentDisplay } = useMemo(
    () => ({
      imageDisplay: createImageDisplayRef(assetService),
      attachmentDisplay: createAttachmentDisplayRef(assetService),
    }),
    [assetService],
  );

  const drawingHost = useDrawingEditorHost({
    projectId: currentProject.id,
    demo: service.demo,
  });
  const previewHost = useMemo<KdocPreviewHostRef>(
    () => ({ current: null }),
    [],
  );
  previewHost.current = useMemo(
    () =>
      createPreviewHost({
        locale: meta.locale,
        projectId: currentProject.id,
        assetService,
        drawings: drawingHost.kdocDrawingService,
        editorService,
        snippetService,
      }),
    [
      assetService,
      currentProject.id,
      drawingHost.kdocDrawingService,
      editorService,
      meta.locale,
      snippetService,
    ],
  );

  const inlineLinks = useInlineDocumentLinks(
    editorService,
    currentProject.id,
    meta.locale,
    canWrite && !previewMode && real,
    undefined,
    previewHost,
  );

  const handleSave = useCallback(async () => {
    if (!template || !body || !canWrite || saving) return;
    const trimmedName = meta.name.trim();
    if (!trimmedName) {
      setSaveError("请输入模板名称。");
      return;
    }
    if (!new RegExp(`^${localePattern}$`).test(meta.locale.trim())) {
      setSaveError("请输入有效的默认语言代码，例如 zh-CN 或 en-US。");
      return;
    }
    if (bodyError) {
      setSaveError(bodyError);
      return;
    }
    setSaving(true);
    setSaveError("");
    setConflict(false);
    try {
      const nextPayload = {
        name: trimmedName,
        description: meta.description,
        category: meta.category,
        locale: meta.locale.trim(),
        defaultAudience: meta.defaultAudience,
        titlePattern: meta.titlePattern,
        body,
      };
      const updated = await service.updateTemplate(
        currentProject.id,
        template.templateId,
        nextPayload,
        etag,
      );
      const nextMeta = metaFromTemplate(updated.value);
      const nextBody = structuredClone(
        updated.value.body,
      ) as DocumentTemplate["body"];
      setTemplate(updated.value);
      setEtag(updated.etag);
      setMeta(nextMeta);
      setBody(nextBody);
      setSavedSnapshot(serializeTemplateSnapshot(nextMeta, nextBody));
      toast.success(`已保存模板「${updated.value.name}」`);
      void loadCategories();
    } catch (err) {
      if (
        err instanceof DocumentTemplateServiceError &&
        (err.status === 412 || err.code === "RESOURCE_CONFLICT")
      ) {
        setConflict(true);
        setSaveError(
          "该模板已被其他人修改，本地编辑内容已保留；请重新加载最新模板后再保存。",
        );
      } else {
        setSaveError(
          err instanceof Error ? err.message : "模板保存失败，请重试。",
        );
      }
    } finally {
      setSaving(false);
    }
  }, [
    template,
    body,
    canWrite,
    saving,
    meta,
    bodyError,
    service,
    currentProject.id,
    etag,
    loadCategories,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        if (!canWrite || !isDirty || saving) return;
        event.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canWrite, isDirty, saving, handleSave]);

  const handleRequestBack = () => {
    if (isDirty) {
      setLeaveConfirmOpen(true);
    } else {
      onBack();
    }
  };

  const handleExport = async () => {
    if (!template || exportBusy) return;
    setExportBusy(true);
    try {
      const result = await service.exportTemplatePackage(
        currentProject.id,
        template.templateId,
      );
      downloadTemplatePackage(result);
      toast.success(`已导出模板「${template.name}」：${result.filename}`);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "导出模板失败，请重试。",
      );
    } finally {
      setExportBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!template || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await service.deleteTemplate(
        currentProject.id,
        template.templateId,
        etag,
      );
      toast.success(`已删除模板「${template.name}」`);
      setDeleteOpen(false);
      onBack();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "删除模板失败，请重试。",
      );
    } finally {
      setDeleteBusy(false);
    }
  };

  const categoryOptions = useMemo(
    () => buildTemplateCategoryOptions(categories),
    [categories],
  );
  const resolvedCategoryName = template
    ? resolveTemplateCategoryLabel(
        { category: meta.category, categoryName: template.categoryName },
        categories,
      )
    : "";

  const previewHtml = useMemo(() => {
    if (!previewMode || !body) return "";
    try {
      return renderKdocHtml((body.content ?? []) as KDocNode[], {
        emitIds: false,
      });
    } catch {
      return "";
    }
  }, [previewMode, body]);

  const warnings = templateWarningsSummary(template?.warnings);
  const hasOpenOverlay = Boolean(
    cloneOpen ||
    createDocOpen ||
    categoryManagerOpen ||
    deleteOpen ||
    leaveConfirmOpen ||
    assetPickerRequest,
  );

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <AsyncState
          state="loading"
          variant="compact"
          loadingLabel="正在加载文档模板…"
        />
      </div>
    );
  }

  if (loadError || !template || !body || !editorInitialBody) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
        <AsyncState
          state="error"
          variant="compact"
          error={{
            message: loadError || "模板不存在或无权访问。",
            err: loadError,
          }}
          primaryAction={{
            label: "重试加载",
            onClick: () => void loadTemplate(),
          }}
        />
        <Button type="button" variant="outline" size="sm" onClick={onBack}>
          返回模板库
        </Button>
      </div>
    );
  }

  const sourceTone =
    template.source === "builtin"
      ? "info"
      : template.source === "space"
        ? "accent"
        : "neutral";
  const saveStatusText = !canWrite
    ? "只读"
    : saving
      ? "保存中…"
      : conflict
        ? "存在并发冲突"
        : isDirty
          ? "未保存"
          : "已保存";

  return (
    <div
      ref={workspaceRef}
      data-testid="template-editor-view"
      className="editor-workspace console-palette flex min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
    >
      {/* 40px 共享编辑工具栏 */}
      <div className="editor-actionbar">
        {!zenMode && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="template-editor-back"
              onClick={handleRequestBack}
            >
              <ConsoleIcon name="arrow_back" size={14} />
              返回模板库
            </Button>
            <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
          </>
        )}
        {!previewMode && canWrite && (
          <>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              aria-label="撤销"
              title="撤销"
              onClick={() => kdocRef.current?.undo()}
            >
              <ConsoleIcon name="undo" size={14} className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              aria-label="重做"
              title="重做"
              onClick={() => kdocRef.current?.redo()}
            >
              <ConsoleIcon name="redo" size={14} className="size-3.5" />
            </Button>
          </>
        )}
        <EditorWidthToggle
          mode={editorWidthMode}
          onModeChange={setEditorWidthMode}
        />
        {!previewMode && canWrite && (
          <EditorVariantToggle
            variant={editorVariant}
            onVariantChange={setEditorVariant}
          />
        )}
        <EditorZenControls
          zenMode={zenMode}
          onZenModeChange={setZenMode}
          previewMode={previewMode}
          hasOpenOverlay={hasOpenOverlay}
        />
        <Button
          type="button"
          variant={previewMode ? "secondary" : "ghost"}
          size="xs"
          data-testid="template-editor-preview-toggle"
          onClick={() => {
            if (body) setEditorInitialBody(structuredClone(body));
            setPreviewMode((prev) => !prev);
          }}
        >
          <ConsoleIcon name="visibility" size={14} />
          {previewMode ? "返回编辑" : "预览"}
        </Button>

        <div className="ml-auto flex items-center gap-1.5">
          <span
            className="hidden text-xs text-muted-foreground sm:inline"
            data-testid="template-editor-save-status"
            aria-live="polite"
          >
            {saveStatusText}
          </span>
          {canWrite && (
            <Button
              type="button"
              size="xs"
              loading={saving}
              disabled={!isDirty || saving}
              data-testid="template-editor-save-btn"
              onClick={() => void handleSave()}
            >
              保存
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!canCreateDoc}
            data-testid="template-editor-create-doc-btn"
            onClick={() => setCreateDocOpen(true)}
          >
            <ConsoleIcon name="add" size={14} />
            使用模板新建文档
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="更多模板操作"
                data-testid="template-editor-more-menu"
              >
                <ConsoleIcon name="more_horiz" size={14} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={!canClone}
                data-testid="template-editor-clone-item"
                onSelect={() => setCloneOpen(true)}
              >
                <ConsoleIcon name="content_copy" size={14} />
                克隆为自定义模板
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={exportBusy}
                data-testid="template-editor-export-item"
                onSelect={() => void handleExport()}
              >
                <ConsoleIcon name="download" size={14} />
                {exportBusy ? "导出中…" : "导出 .dfpkg"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={!canWrite || template.source === "builtin"}
                data-testid="template-editor-delete-item"
                onSelect={() => setDeleteOpen(true)}
              >
                <ConsoleIcon name="delete" size={14} />
                删除模板
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <EditorPropertiesToggle panel={properties} />
        </div>
      </div>

      {/* 主编辑工作区：中央画布 + 右侧属性面板 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="editor-canvas flex-1 overflow-y-auto min-w-0">
          <div
            className={`mx-auto w-full px-6 py-6 sm:px-10 ${getEditorPageWidthClass(editorWidthMode)}`}
          >
            {readOnlyReason && (
              <div className="mb-4">
                <ContextBanner
                  tone="info"
                  icon="lock"
                  title={readOnlyReason}
                  data-testid="template-editor-readonly-banner"
                  actions={
                    canClone ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => setCloneOpen(true)}
                      >
                        克隆为自定义模板
                      </Button>
                    ) : undefined
                  }
                />
              </div>
            )}

            {conflict && (
              <Alert
                variant="warning"
                role="alert"
                className="mb-4"
                data-testid="template-editor-conflict-banner"
              >
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span>{saveError}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void loadTemplate()}
                  >
                    重新加载最新模板
                  </Button>
                </AlertDescription>
              </Alert>
            )}

            {saveError && !conflict && (
              <Alert
                variant="destructive"
                role="alert"
                className="mb-4"
                data-testid="template-editor-save-error"
              >
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="text-xs">
                  {saveError}
                </AlertDescription>
              </Alert>
            )}

            {warnings.length > 0 && (
              <Alert variant="warning" role="status" className="mb-4">
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription className="space-y-1 text-xs">
                  {warnings.map((warning, index) => (
                    <p key={`${warning}-${index}`}>{warning}</p>
                  ))}
                </AlertDescription>
              </Alert>
            )}

            <header className="mb-5 border-b border-border pb-4">
              <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <StatusBadge tone={sourceTone}>
                  {templateSourceLabel(template.source)}
                </StatusBadge>
                <Badge variant="outline">{resolvedCategoryName}</Badge>
                <Badge variant="outline">{meta.locale}</Badge>
                <Badge variant="outline">{meta.defaultAudience}</Badge>
                <span className="text-muted-foreground/60">·</span>
                <span>{saveStatusText}</span>
              </div>
              <Input
                type="text"
                aria-label="模板名称"
                data-testid="template-editor-name-input"
                value={meta.name}
                maxLength={120}
                disabled={!canWrite || previewMode}
                onChange={(event) =>
                  setMeta((prev) => ({ ...prev, name: event.target.value }))
                }
                placeholder="输入模板名称"
                className="editor-title h-auto w-full border-0 bg-transparent px-0 text-3xl font-bold tracking-tight text-foreground shadow-none outline-none disabled:opacity-100 disabled:cursor-default"
              />
              {meta.description && (
                <p className="mt-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  {meta.description}
                </p>
              )}
            </header>

            {previewMode ? (
              <article
                className="rounded-lg border border-border bg-surface px-5 py-4"
                aria-label="模板正文预览"
                data-testid="template-editor-preview"
              >
                {previewHtml ? (
                  <div
                    className="kdoc-body"
                    dangerouslySetInnerHTML={{ __html: previewHtml }}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    模板正文为空或暂无可预览内容。
                  </p>
                )}
              </article>
            ) : (
              <div data-testid="template-editor-canvas">
                <KdocEditor
                  key={`${template.templateId}-${reloadToken}`}
                  ref={kdocRef}
                  {...(real && canWrite ? inlineLinks.editorProps : {})}
                  value={editorInitialBody}
                  editable={canWrite}
                  mode={canWrite ? "edit" : "preview"}
                  variant={editorVariant}
                  preset="classic-full"
                  imageSourceMode="asset-only"
                  chrome={{ toc: false }}
                  insertKinds={coreInsertKinds}
                  ariaLabel="模板正文"
                  locale={meta.locale}
                  imageDisplay={imageDisplay}
                  attachmentDisplay={attachmentDisplay}
                  attachmentActions={attachmentActionsRef}
                  previewHost={previewHost}
                  uploadImage={(file) =>
                    uploadEditorImage(assetService, currentProject.id, file)
                  }
                  importExternalImage={(input) =>
                    importEditorExternalImage(
                      assetService,
                      currentProject.id,
                      input,
                    )
                  }
                  onRequestAsset={setAssetPickerRequest}
                  onDownloadAttachment={(assetId) => {
                    void downloadAssetContent(assetService, assetId);
                  }}
                  onChange={(value) => {
                    const result = tiptapToKdoc(value);
                    if (!result.ok) {
                      setBodyError(
                        "模板正文包含暂不支持的结构，请调整后再保存。",
                      );
                      return;
                    }
                    setBodyError("");
                    setBody(
                      result.value as unknown as DocumentTemplate["body"],
                    );
                  }}
                />
                {inlineLinks.picker}
                {bodyError && (
                  <p className="mt-2 text-xs text-destructive" role="alert">
                    {bodyError}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 右侧属性面板 */}
        <EditorProperties panel={properties} title="模板属性">
          <div className="space-y-4" data-testid="template-properties-panel">
            <section className="space-y-3">
              <h3 className="editor-properties-label">基础属性</h3>
              <FormField
                id="tpl-prop-category"
                label={
                  <span className="inline-flex items-center gap-2">
                    <span>模板分类</span>
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      className="h-auto p-0 text-xs font-normal"
                      data-testid="template-prop-manage-categories"
                      onClick={() => setCategoryManagerOpen(true)}
                    >
                      管理分类
                    </Button>
                  </span>
                }
              >
                {() => (
                  <SelectControl
                    id="tpl-prop-category"
                    value={meta.category}
                    disabled={!canWrite || saving}
                    onChange={(value) =>
                      setMeta((prev) => ({ ...prev, category: value }))
                    }
                    options={categoryOptions}
                  />
                )}
              </FormField>

              <FormField id="tpl-prop-description" label="模板说明">
                {(control) => (
                  <Textarea
                    {...control}
                    value={meta.description}
                    maxLength={500}
                    rows={3}
                    disabled={!canWrite || saving}
                    onChange={(event) =>
                      setMeta((prev) => ({
                        ...prev,
                        description: event.target.value,
                      }))
                    }
                    placeholder="说明适用场景与使用建议（最多 500 字）"
                  />
                )}
              </FormField>

              <FormField id="tpl-prop-locale" label="默认语言" required>
                {(control) => (
                  <Input
                    {...control}
                    value={meta.locale}
                    disabled={!canWrite || saving}
                    onChange={(event) =>
                      setMeta((prev) => ({
                        ...prev,
                        locale: event.target.value,
                      }))
                    }
                    placeholder="zh-CN"
                  />
                )}
              </FormField>

              <FormField id="tpl-prop-audience" label="默认受众">
                {() => (
                  <SelectControl
                    id="tpl-prop-audience"
                    value={meta.defaultAudience}
                    disabled={!canWrite || saving}
                    onChange={(value) =>
                      setMeta((prev) => ({
                        ...prev,
                        defaultAudience:
                          value as DocumentTemplate["defaultAudience"],
                      }))
                    }
                    options={audienceOptions}
                  />
                )}
              </FormField>

              <FormField
                id="tpl-prop-title-pattern"
                label="标题模式"
                description={
                  meta.titlePattern.trim()
                    ? `预览：${titlePatternPreview(meta.titlePattern, "示例文档")}`
                    : "可使用 {title} 占位。"
                }
              >
                {(control) => (
                  <Input
                    {...control}
                    value={meta.titlePattern}
                    maxLength={200}
                    disabled={!canWrite || saving}
                    onChange={(event) =>
                      setMeta((prev) => ({
                        ...prev,
                        titlePattern: event.target.value,
                      }))
                    }
                    placeholder="例如：PRD — {title}"
                  />
                )}
              </FormField>
            </section>

            <section className="space-y-2 border-t border-border pt-4">
              <h3 className="editor-properties-label">模板信息</h3>
              <dl className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted-foreground">作用域</dt>
                  <dd className="text-right font-medium text-foreground">
                    {templateScopeLabel(template, effectiveSpaces)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted-foreground">来源</dt>
                  <dd className="font-medium text-foreground">
                    {templateSourceLabel(template.source)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted-foreground">模板 ID</dt>
                  <dd>
                    <CopyableId value={template.templateId} />
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted-foreground">最近更新</dt>
                  <dd className="text-right text-muted-foreground">
                    {formatUpdatedAt(template.updatedAt)}
                  </dd>
                </div>
              </dl>
            </section>

            <section className="space-y-2 border-t border-border pt-4">
              <h3 className="editor-properties-label">快捷操作</h3>
              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canCreateDoc}
                  onClick={() => setCreateDocOpen(true)}
                >
                  <ConsoleIcon name="add" size={14} />
                  从模板新建文档
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canClone}
                  onClick={() => setCloneOpen(true)}
                >
                  <ConsoleIcon name="content_copy" size={14} />
                  克隆为自定义模板
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={exportBusy}
                  onClick={() => void handleExport()}
                >
                  <ConsoleIcon name="download" size={14} />
                  {exportBusy ? "导出中…" : "导出 .dfpkg"}
                </Button>
                {canWrite && template.source !== "builtin" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setDeleteOpen(true)}
                  >
                    <ConsoleIcon name="delete" size={14} />
                    删除模板
                  </Button>
                )}
              </div>
            </section>
          </div>
        </EditorProperties>
      </div>

      {assetPickerRequest && (
        <AssetPickerModal
          projectId={currentProject.id}
          assetService={assetService}
          demo={service.demo}
          mode={assetPickerRequest.kind === "image" ? "image" : "attachment"}
          initialAssetId={
            assetPickerRequest.mode === "replace"
              ? assetPickerRequest.assetId
              : undefined
          }
          initialAltText={
            assetPickerRequest.mode === "replace"
              ? assetPickerRequest.altText
              : undefined
          }
          onSelect={(result) => {
            const request = assetPickerRequest;
            setAssetPickerRequest(null);
            const handle = kdocRef.current;
            const sizeHint = {
              mediaType: result.mediaType,
              width: result.width,
              height: result.height,
            };
            if (request.mode === "insert") {
              if (request.kind === "image") {
                handle?.insertImage(
                  result.assetId,
                  result.altText,
                  result.assetVersion,
                  sizeHint,
                );
              } else {
                handle?.insertAttachment(result.assetId);
              }
              return;
            }
            if (!request.blockId) return;
            if (request.kind === "image") {
              handle?.replaceAsset(
                request.blockId,
                result.assetId,
                result.altText,
                result.assetVersion,
                sizeHint,
              );
            } else {
              handle?.replaceAsset(request.blockId, result.assetId);
            }
          }}
          onClose={() => setAssetPickerRequest(null)}
        />
      )}

      {createDocOpen && (
        <CreateDocumentFromTemplateModal
          projectId={currentProject.id}
          spaces={writableTemplateSpaces(writeContext)}
          defaultTemplateId={template.templateId}
          service={service}
          documentService={documentService}
          onClose={() => setCreateDocOpen(false)}
          onSuccess={(created) => {
            toast.success(`已从模板创建草稿文档「${created.title}」`);
            if (onOpenDocument) onOpenDocument(created);
          }}
        />
      )}

      {cloneOpen && (
        <CreateTemplateModal
          projectId={currentProject.id}
          defaultLocale={currentProject.defaultLocale}
          sourceTemplate={template}
          categories={categories}
          writeContext={writeContext}
          service={service}
          onClose={() => setCloneOpen(false)}
          onCreated={({ template: created }) => {
            setCloneOpen(false);
            toast.success(`已克隆为自定义模板「${created.name}」`);
            onOpenTemplate(created.templateId);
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
          onClose={() => setCategoryManagerOpen(false)}
          onChanged={() => {
            void loadCategories();
          }}
        />
      )}

      <ConfirmAction
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) setDeleteOpen(false);
        }}
        title="删除文档模板"
        description={`确认删除模板「${template.name}」？已从该模板创建的文档不会被删除，也不会受影响。`}
        confirmLabel="确认删除"
        confirmVariant="destructive"
        confirming={deleteBusy}
        onConfirm={() => void handleDelete()}
      />

      <ConfirmAction
        open={leaveConfirmOpen}
        onOpenChange={setLeaveConfirmOpen}
        title="放弃未保存更改并返回模板库？"
        description="当前模板有未保存修改，返回模板库后将丢失这些更改。"
        confirmLabel="确认离开"
        cancelLabel="继续编辑"
        confirmVariant="destructive"
        onConfirm={() => {
          setLeaveConfirmOpen(false);
          onBack();
        }}
      />

      {drawingHost.drawingModal}
    </div>
  );
};
