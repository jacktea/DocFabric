import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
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
  AsyncState,
  ConfirmAction,
  FormField,
  ModalDialog,
  StatusBadge,
  type StatusTone,
} from "../patterns/index.ts";
import { RevisionHistoryModal } from "../editor/RevisionHistoryModal.tsx";
import { viewErrorFrom } from "../common/listStates.ts";
import { ReviewerPicker } from "../members/ProjectMemberPicker.tsx";
import {
  httpFileDocumentService,
  type ReviewerCandidateItem,
} from "../../services/fileDocumentService.ts";
import { httpTransferService } from "../../services/transferService.ts";
import { DocumentExportMenu } from "../transfer/DocumentExportMenu.tsx";
import type {
  CoreDocument,
  CoreDocumentFileVersion,
  CoreFileEditorial,
} from "../../services/coreApiTypes.ts";
import type { EditorialState, SpaceItem } from "../../types.ts";
import {
  EditorProperties,
  EditorPropertiesToggle,
  useEditorProperties,
} from "../editor/EditorProperties.tsx";
import {
  buildFileContentUrl,
  formatFileSize,
  isFileConvertibleToKdoc,
  resolveFileIconName,
  resolveFileTypeLabel,
  shortSha256,
} from "./fileDocumentModel.ts";
import { FileImagePreview } from "./FileImagePreview.tsx";
import { FileNewVersionDialog } from "./FileNewVersionDialog.tsx";
import { FileTextPreview } from "./FileTextPreview.tsx";

const LazyPdfPreviewHost = lazy(() => import("./PdfPreviewHost.tsx"));

const EDITORIAL_LABELS: Record<
  EditorialState,
  { label: string; tone: StatusTone }
> = {
  draft: { label: "草稿", tone: "warning" },
  in_review: { label: "审核中", tone: "info" },
  approved: { label: "已批准", tone: "success" },
  archived: { label: "已归档", tone: "neutral" },
};

export interface FileDocumentViewProps {
  documentId: string;
  space: SpaceItem;
  canEdit: boolean;
  canReview?: boolean;
  projectArchived?: boolean;
  defaultLocale: string;
  leftToolbarSlot?: React.ReactNode;
  onMetadataUpdated: () => void;
  onOpenReview?: (options?: {
    revision?: number;
    view?: "diff" | "full";
  }) => void;
  onConvertedToOnlineDoc?: (newDocumentId: string, locale: string) => void;
  onOpenMoveModal?: () => void;
  onDeleteFile?: () => void;
}

export const FileDocumentView: React.FC<FileDocumentViewProps> = ({
  documentId,
  space,
  canEdit,
  canReview = false,
  projectArchived = false,
  defaultLocale,
  leftToolbarSlot,
  onMetadataUpdated,
  onOpenReview,
  onConvertedToOnlineDoc,
  onOpenMoveModal,
  onDeleteFile,
}) => {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const properties = useEditorProperties(true, false, workspaceRef);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [doc, setDoc] = useState<CoreDocument | null>(null);
  const [etag, setEtag] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [converting, setConverting] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [versions, setVersions] = useState<CoreDocumentFileVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [editorial, setEditorial] = useState<CoreFileEditorial | null>(null);
  const [editorialETag, setEditorialETag] = useState("");
  const [reviewerCandidates, setReviewerCandidates] = useState<
    ReviewerCandidateItem[]
  >([]);
  const [newVersionOpen, setNewVersionOpen] = useState(false);
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);
  const [restoreConfirmTarget, setRestoreConfirmTarget] =
    useState<CoreDocumentFileVersion | null>(null);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitReviewerId, setSubmitReviewerId] = useState<string | null>(null);
  const [editorialActing, setEditorialActing] = useState(false);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);

  const loadVersionsAndEditorial = useCallback(
    async (signal?: AbortSignal) => {
      setVersionsLoading(true);
      setVersionsError(null);
      try {
        const [verRes, edRes] = await Promise.all([
          httpFileDocumentService.listFileVersions(documentId, signal),
          httpFileDocumentService.getFileEditorial(documentId, signal),
        ]);
        if (signal?.aborted) return;
        setVersions(verRes.items);
        setEditorial(edRes.editorial);
        setEditorialETag(edRes.etag);
      } catch (err) {
        if (signal?.aborted) return;
        setVersionsError(
          err instanceof Error ? err.message : "加载版本历史失败，请重试",
        );
      } finally {
        if (!signal?.aborted) setVersionsLoading(false);
      }
      if (canEdit || canReview) {
        httpFileDocumentService
          .listReviewerCandidates(documentId, "", signal)
          .then((list) => {
            if (!signal?.aborted) setReviewerCandidates(list);
          })
          .catch(() => {
            // Optional directory lookup; ignore failures silently.
          });
      }
    },
    [documentId, canEdit, canReview],
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await httpFileDocumentService.getFileDocument(
          documentId,
          signal,
        );
        if (signal?.aborted) return;
        setDoc(res.document);
        setEtag(res.etag);
        setTitle(
          res.document.title ??
            res.document.file?.originalFilename ??
            res.document.documentId,
        );
        setDescription(res.document.description ?? "");
        void loadVersionsAndEditorial(signal);
      } catch (err) {
        if (signal?.aborted) return;
        setLoadError(
          err instanceof Error ? err.message : "加载文件详情失败，请稍后重试",
        );
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [documentId, loadVersionsAndEditorial],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const file = doc?.file;
  const isArchivedContext =
    projectArchived ||
    space.lifecycle === "archived" ||
    file?.editorialState === "archived";
  const effectiveCanEdit = canEdit && !isArchivedContext;
  const canSubmitForReview =
    effectiveCanEdit &&
    file !== undefined &&
    (file.editorialState === "draft" || file.editorialState === "approved");

  const handleRestoreVersion = async (version: number) => {
    if (!doc || !effectiveCanEdit || restoringVersion !== null) return;
    setRestoringVersion(version);
    setSaveError(null);
    try {
      const res = await httpFileDocumentService.restoreFileVersion(
        documentId,
        version,
        {},
        etag,
      );
      setDoc(res.document);
      setEtag(res.etag);
      toast.success(
        `已将 v${version} 恢复为最新版 v${res.document.file?.currentVersion}`,
      );
      void loadVersionsAndEditorial();
      onMetadataUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "恢复版本失败");
    } finally {
      setRestoringVersion(null);
    }
  };

  const handleSubmitForReview = async () => {
    if (!doc || !file || !editorial || editorialActing) return;
    setEditorialActing(true);
    try {
      const updated = await httpFileDocumentService.actOnFileEditorial(
        documentId,
        {
          action: "submit",
          version: file.currentVersion,
          expectedApprovedVersion: editorial.approvedVersion ?? null,
          reviewerUserId: submitReviewerId,
        },
        editorialETag,
      );
      setEditorial(updated.editorial);
      setEditorialETag(updated.etag);
      setSubmitOpen(false);
      setSubmitReviewerId(null);
      toast.success(`已提交 v${file.currentVersion} 进入审核`);
      void load();
      onMetadataUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交审核失败");
    } finally {
      setEditorialActing(false);
    }
  };

  const handleArchiveFile = async () => {
    if (!editorial || editorialActing) return;
    setEditorialActing(true);
    try {
      const updated = await httpFileDocumentService.actOnFileEditorial(
        documentId,
        {
          action: "archive",
          version: null,
          expectedApprovedVersion: editorial.approvedVersion ?? null,
        },
        editorialETag,
      );
      setEditorial(updated.editorial);
      setEditorialETag(updated.etag);
      setArchiveConfirmOpen(false);
      toast.success("已归档该文件");
      void load();
      onMetadataUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "归档失败");
    } finally {
      setEditorialActing(false);
    }
  };

  const dirty =
    doc !== null &&
    (title.trim() !== (doc.title ?? file?.originalFilename ?? "").trim() ||
      description !== (doc.description ?? ""));

  const handleSave = async () => {
    if (!doc || !canEdit || saving) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setSaveError("文件标题不能为空");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await httpFileDocumentService.updateFileDocument(
        documentId,
        {
          title: trimmedTitle,
          description,
        },
        etag,
      );
      setDoc(updated.document);
      setEtag(updated.etag);
      setTitle(updated.document.title ?? trimmedTitle);
      setDescription(updated.document.description ?? "");
      toast.success("已保存文件信息");
      onMetadataUpdated();
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : "保存失败，请刷新后重试",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleConvertToOnlineDoc = async () => {
    if (!doc || !file || converting || !canEdit) return;
    setConverting(true);
    setConvertError(null);
    try {
      const blob = await httpFileDocumentService.downloadFileBytes(
        documentId,
        file.currentVersion,
      );
      const preview = await httpTransferService.previewSpaceImport(space.id, {
        file: blob,
        fileName: file.originalFilename,
      });
      if (preview.mode !== "single") {
        throw new Error("当前文件暂不支持一键转换为在线文档");
      }
      const targetLocale = defaultLocale || space.defaultLocale || "zh-CN";
      const committed = await httpTransferService.commitSpaceImport(space.id, {
        source: "single_file",
        file: blob,
        fileName: file.originalFilename,
        sourceSha256: preview.sourceSha256,
        locale: targetLocale,
        audience: "Internal",
        parentNodeId: doc.parentNodeId ?? null,
        title:
          (doc.title ?? preview.suggestedTitle).trim() ||
          preview.suggestedTitle,
      });
      if (committed.kind !== "single") {
        throw new Error("转换未生成在线文档，请重试");
      }
      toast.success("已转换为在线文档");
      onMetadataUpdated();
      onConvertedToOnlineDoc?.(committed.document.documentId, targetLocale);
    } catch (err) {
      setConvertError(
        err instanceof Error
          ? err.message
          : "转换为在线文档失败，请确认文件格式完整后重试",
      );
    } finally {
      setConverting(false);
    }
  };

  const handleCopySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      toast.success("已复制校验指纹");
    } catch {
      toast.error("复制失败，请手动选中复制");
    }
  };

  if (loading) {
    return (
      <div className="flex h-full flex-col">
        {leftToolbarSlot && (
          <div className="editor-actionbar">{leftToolbarSlot}</div>
        )}
        <AsyncState
          state="loading"
          variant="page"
          loadingLabel="正在加载文件详情…"
        />
      </div>
    );
  }

  if (loadError || !doc || !file) {
    return (
      <div className="flex h-full flex-col">
        {leftToolbarSlot && (
          <div className="editor-actionbar">{leftToolbarSlot}</div>
        )}
        <AsyncState
          state="error"
          variant="page"
          error={viewErrorFrom(new Error(loadError ?? "无法加载该文件"))}
          primaryAction={{ label: "重试", onClick: () => void load() }}
        />
      </div>
    );
  }

  const stateMeta =
    EDITORIAL_LABELS[file.editorialState] ?? EDITORIAL_LABELS.draft;
  const typeLabel = resolveFileTypeLabel(file.extension);
  const iconName = resolveFileIconName(file.extension);
  const downloadHref = buildFileContentUrl(documentId, {
    version: file.currentVersion,
    download: true,
  });
  const previewHref = buildFileContentUrl(documentId, {
    version: file.currentVersion,
    disposition: "inline",
  });
  const previewKind = file.previewKind ?? "none";
  const previewDowngraded = file.previewDowngraded === true;
  const hasInlinePreview =
    previewKind === "pdf" || previewKind === "image" || previewKind === "text";
  const isSvgFile =
    file.extension.toLowerCase() === ".svg" ||
    file.mediaType.toLowerCase() === "image/svg+xml";
  const convertible =
    canEdit &&
    (file.canConvertToKdoc || isFileConvertibleToKdoc(file.extension));

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="editor-actionbar">
        {leftToolbarSlot && (
          <>
            {leftToolbarSlot}
            <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
          </>
        )}
        <ConsoleIcon
          name={iconName}
          size={14}
          className="shrink-0 text-primary"
        />
        <h2
          className="editor-toolbar-title"
          title={doc.title ?? file.originalFilename}
        >
          {doc.title ?? file.originalFilename}
        </h2>
        <StatusBadge tone={stateMeta.tone}>{stateMeta.label}</StatusBadge>
        <StatusBadge tone="neutral" variant="outline">
          v{file.currentVersion}
        </StatusBadge>

        <span className="flex-1" />

        {hasInlinePreview && (
          <Button
            asChild
            variant="ghost"
            size="xs"
            data-testid="file-download-btn"
            className="gap-1 text-muted-foreground hover:text-foreground"
          >
            <a href={downloadHref} download={file.originalFilename}>
              <ConsoleIcon name="download" size={14} />
              <span>下载</span>
            </a>
          </Button>
        )}
        {hasInlinePreview && convertible && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={converting}
            data-testid="file-convert-kdoc-btn"
            onClick={() => void handleConvertToOnlineDoc()}
            className="gap-1 text-muted-foreground hover:text-foreground"
          >
            <ConsoleIcon
              name={converting ? "sync" : "edit_document"}
              size={14}
              className={converting ? "animate-spin" : undefined}
            />
            <span>{converting ? "转换中…" : "转为在线文档"}</span>
          </Button>
        )}
        {effectiveCanEdit && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid="file-toolbar-new-version-btn"
            onClick={() => setNewVersionOpen(true)}
            className="gap-1 text-muted-foreground hover:text-foreground"
          >
            <ConsoleIcon name="file_upload" size={14} />
            <span>上传新版本</span>
          </Button>
        )}
        {canSubmitForReview && (
          <Button
            type="button"
            size="xs"
            data-testid="file-submit-review-btn"
            onClick={() => setSubmitOpen(true)}
          >
            <ConsoleIcon name="send" size={14} />
            <span>提交审核</span>
          </Button>
        )}
        {onOpenReview &&
          (file.editorialState === "in_review" ||
            file.approvedVersion !== null) && (
            <Button
              type="button"
              variant={
                file.editorialState === "in_review" && canReview
                  ? "default"
                  : "ghost"
              }
              size="xs"
              data-testid="file-open-review-btn"
              onClick={() => onOpenReview()}
              className={
                file.editorialState === "in_review" && canReview
                  ? undefined
                  : "gap-1 text-muted-foreground hover:text-foreground"
              }
            >
              <ConsoleIcon name="compare_arrows" size={14} />
              <span>
                {file.editorialState === "in_review" && canReview
                  ? "进入审阅"
                  : "查看审阅对比"}
              </span>
            </Button>
          )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="file-history-btn"
          onClick={() => setHistoryOpen(true)}
        >
          <ConsoleIcon name="history" size={14} />
          <span>修订历史</span>
        </Button>
        <DocumentExportMenu
          projectId={space.projectId}
          documentId={documentId}
          documentTitle={doc.title ?? file.originalFilename}
          documentKind="file"
          locale={defaultLocale}
          source={file.approvedVersion !== null ? "approved" : "working_copy"}
          variant="ghost"
          size="xs"
          testId="file-export-native-menu"
        />
        <EditorPropertiesToggle panel={properties} />
        {(effectiveCanEdit || onOpenMoveModal || onDeleteFile) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label="更多文件操作"
                className="gap-1 text-muted-foreground hover:text-foreground"
              >
                <ConsoleIcon name="more_horiz" size={14} />
                <span>更多</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              {onOpenMoveModal && effectiveCanEdit && (
                <DropdownMenuItem onSelect={onOpenMoveModal}>
                  <ConsoleIcon name="drive_file_move" size={14} />
                  移动
                </DropdownMenuItem>
              )}
              {effectiveCanEdit && (
                <DropdownMenuItem
                  data-testid="file-archive-btn"
                  onSelect={() => setArchiveConfirmOpen(true)}
                >
                  <ConsoleIcon name="archive" size={14} />
                  归档
                </DropdownMenuItem>
              )}
              {onDeleteFile && effectiveCanEdit && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onSelect={onDeleteFile}
                  >
                    <ConsoleIcon name="delete" size={14} />
                    移入回收站
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div ref={workspaceRef} className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {previewKind === "pdf" ? (
            <Suspense
              fallback={
                <div className="flex h-full min-h-[360px] flex-1 items-center justify-center bg-card">
                  <AsyncState
                    state="loading"
                    variant="inline"
                    loadingLabel="正在准备 PDF 预览器…"
                  />
                </div>
              }
            >
              <LazyPdfPreviewHost
                src={previewHref}
                downloadHref={downloadHref}
                filename={file.originalFilename}
              />
            </Suspense>
          ) : previewKind === "image" ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-6">
              <div className="mx-auto w-full max-w-6xl space-y-3">
                {convertError && (
                  <Alert variant="destructive" role="alert">
                    <ConsoleIcon name="error" size={15} />
                    <AlertDescription>{convertError}</AlertDescription>
                  </Alert>
                )}
                <FileImagePreview
                  src={previewHref}
                  downloadHref={downloadHref}
                  filename={file.originalFilename}
                  alt={doc.title ?? file.originalFilename}
                  isSvg={isSvgFile}
                />
              </div>
            </div>
          ) : previewKind === "text" ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-6">
              <div className="mx-auto w-full max-w-6xl space-y-3">
                {convertError && (
                  <Alert variant="destructive" role="alert">
                    <ConsoleIcon name="error" size={15} />
                    <AlertDescription>{convertError}</AlertDescription>
                  </Alert>
                )}
                <FileTextPreview
                  src={previewHref}
                  downloadHref={downloadHref}
                  filename={file.originalFilename}
                />
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
              <Card className="w-full max-w-2xl space-y-4 p-6">
                <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 items-start gap-4">
                    <div className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-accent text-primary">
                      <ConsoleIcon name={iconName} size={28} />
                    </div>
                    <div className="min-w-0 space-y-1.5">
                      <h1 className="break-words text-lg font-semibold text-foreground">
                        {doc.title ?? file.originalFilename}
                      </h1>
                      <p className="break-all text-sm text-muted-foreground">
                        {file.originalFilename}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span>类型：{typeLabel}</span>
                        <span>大小：{formatFileSize(file.byteSize)}</span>
                        <span>当前版本：v{file.currentVersion}</span>
                        {doc.slug && <span>地址标识：{doc.slug}</span>}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Button asChild size="sm" data-testid="file-download-btn">
                      <a href={downloadHref} download={file.originalFilename}>
                        <ConsoleIcon name="download" size={14} />
                        <span>下载文件</span>
                      </a>
                    </Button>
                    {convertible && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={converting}
                        data-testid="file-convert-kdoc-btn"
                        onClick={() => void handleConvertToOnlineDoc()}
                      >
                        <ConsoleIcon
                          name={converting ? "sync" : "edit_document"}
                          size={14}
                          className={converting ? "animate-spin" : undefined}
                        />
                        <span>
                          {converting ? "正在转换…" : "转换为在线文档"}
                        </span>
                      </Button>
                    )}
                  </div>
                </div>

                {previewDowngraded && (
                  <Alert data-testid="file-preview-downgraded-banner">
                    <ConsoleIcon name="warning" size={16} />
                    <AlertDescription className="space-y-1">
                      <p className="font-medium text-foreground">
                        已自动切换为安全下载模式
                      </p>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        该文件内容未通过在线预览安全校验、已损坏或超过预览大小限制。为保障浏览安全，系统已禁用在线预览，请点击上方「下载文件」后使用本地工具查看。
                      </p>
                    </AlertDescription>
                  </Alert>
                )}

                {convertError && (
                  <Alert variant="destructive" role="alert">
                    <ConsoleIcon name="error" size={15} />
                    <AlertDescription>{convertError}</AlertDescription>
                  </Alert>
                )}
              </Card>
            </div>
          )}
        </div>

        <EditorProperties panel={properties} title="文件属性">
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="editor-properties-label">基本信息与简介</span>
              {!canEdit && (
                <StatusBadge tone="neutral" variant="outline">
                  只读
                </StatusBadge>
              )}
            </div>

            <FormField id="file-doc-title" label="显示标题">
              <Input
                id="file-doc-title"
                value={title}
                disabled={!effectiveCanEdit || saving}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="输入便于团队识别的标题"
              />
            </FormField>

            <FormField
              id="file-doc-description"
              label="文件简介"
              description="用于说明文件用途、适用范围或注意事项（最多 2000 字）"
            >
              <Textarea
                id="file-doc-description"
                rows={4}
                value={description}
                disabled={!effectiveCanEdit || saving}
                maxLength={2000}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="简要描述这份文件包含什么内容、面向哪些读者…"
              />
            </FormField>

            {saveError && (
              <Alert variant="destructive" role="alert">
                <ConsoleIcon name="error" size={15} />
                <AlertDescription>{saveError}</AlertDescription>
              </Alert>
            )}

            {effectiveCanEdit && (
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  disabled={!dirty || saving}
                  data-testid="file-save-meta-btn"
                  onClick={() => void handleSave()}
                >
                  <ConsoleIcon
                    name={saving ? "sync" : "check"}
                    size={14}
                    className={saving ? "animate-spin" : undefined}
                  />
                  <span>{saving ? "正在保存…" : "保存修改"}</span>
                </Button>
              </div>
            )}
          </section>

          <section className="space-y-3">
            <span className="editor-properties-label block">
              文件指纹与记录
            </span>
            <dl className="space-y-2.5 text-xs">
              <div>
                <dt className="text-muted-foreground">原始文件名</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  {file.originalFilename}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">扩展名 / 类型</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  {file.extension || "无"} · {typeLabel}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">文件大小</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  {formatFileSize(file.byteSize)}
                </dd>
              </div>
              {doc.slug && (
                <div>
                  <dt className="text-muted-foreground">地址标识</dt>
                  <dd className="mt-0.5 font-mono text-[11px] text-foreground">
                    {doc.slug}
                  </dd>
                </div>
              )}
              <div>
                <dt className="text-muted-foreground">上传时间</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  {new Date(file.createdAt).toLocaleString()}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">校验指纹（SHA-256）</dt>
                <dd className="mt-0.5 flex items-center gap-1.5">
                  <span
                    className="font-mono text-[11px] text-foreground"
                    title={file.sha256}
                  >
                    {shortSha256(file.sha256)}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="复制完整 SHA-256 指纹"
                    title="复制完整 SHA-256 指纹"
                    onClick={() => void handleCopySha(file.sha256)}
                  >
                    <ConsoleIcon name="content_copy" size={12} />
                  </Button>
                </dd>
              </div>
              {file.note && (
                <div>
                  <dt className="text-muted-foreground">版本说明</dt>
                  <dd className="mt-0.5 text-foreground">{file.note}</dd>
                </div>
              )}
              {file.approvedVersion !== null && (
                <div>
                  <dt className="text-muted-foreground">已批准版本</dt>
                  <dd className="mt-0.5 font-medium text-foreground">
                    v{file.approvedVersion}
                  </dd>
                </div>
              )}
              {file.reviewVersion !== null && (
                <div>
                  <dt className="text-muted-foreground">当前待审版本</dt>
                  <dd className="mt-0.5 font-medium text-foreground">
                    v{file.reviewVersion}
                  </dd>
                </div>
              )}
            </dl>
          </section>

          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="editor-properties-label">修订历史</span>
              <StatusBadge tone="neutral" variant="outline">
                {versions.length} 个修订
              </StatusBadge>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => setHistoryOpen(true)}
            >
              <ConsoleIcon name="history" size={14} />
              <span>查看修订历史</span>
            </Button>
          </section>
        </EditorProperties>
      </div>

      {/* 修订历史（对齐 kdoc RevisionHistoryModal） */}
      <RevisionHistoryModal
        open={historyOpen}
        title="修订历史"
        loading={versionsLoading}
        loadingLabel="正在加载修订历史…"
        error={versionsError ?? undefined}
        onRetry={() => void loadVersionsAndEditorial()}
        items={versions.map((item) => ({
          revision: item.version,
          title: item.originalFilename,
          subtitle: (
            <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>{formatFileSize(item.byteSize)}</span>
              <span>{item.extension || "无扩展名"}</span>
              <span>
                上传人：
                {item.createdByDisplayName ??
                  (item.createdByUserId ? "已移除成员" : "系统")}
              </span>
              <span>{new Date(item.createdAt).toLocaleString()}</span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-auto px-1 py-0 font-mono text-[11px] text-muted-foreground hover:text-foreground"
                title={`点击复制完整 SHA-256：${item.sha256}`}
                onClick={() => void handleCopySha(item.sha256)}
              >
                <span>{shortSha256(item.sha256)}</span>
                <ConsoleIcon name="content_copy" size={11} />
              </Button>
              {item.note && (
                <span className="w-full text-foreground/85">{item.note}</span>
              )}
            </span>
          ),
          badges: [
            ...(item.isApproved
              ? [{ label: "当前批准指针", tone: "success" as const }]
              : []),
            ...(item.isInReview
              ? [{ label: "待审目标", tone: "warning" as const, dot: true }]
              : []),
            ...(item.isCurrent && !item.isApproved && !item.isInReview
              ? [{ label: "当前最新", tone: "info" as const }]
              : []),
            ...(item.restoredFromVersion
              ? [
                  {
                    label: `恢复自 #${item.restoredFromVersion}`,
                    tone: "neutral" as const,
                  },
                ]
              : []),
            ...(item.previewDowngraded
              ? [{ label: "仅下载", tone: "warning" as const }]
              : []),
          ],
        }))}
        emptyTitle="暂无修订记录"
        emptyDescription="上传文件后将自动生成不可变修订。"
        footerNote="所有修订均为不可变历史快照；点击「审阅差异」或「查看全文」进入全页审阅工作台。"
        onSelectDiff={
          onOpenReview
            ? (rev) => {
                setHistoryOpen(false);
                onOpenReview({ revision: rev, view: "diff" });
              }
            : undefined
        }
        onSelectFull={
          onOpenReview
            ? (rev) => {
                setHistoryOpen(false);
                onOpenReview({ revision: rev, view: "full" });
              }
            : undefined
        }
        canRestore={effectiveCanEdit}
        canRestoreItem={(item) => {
          const found = versions.find((v) => v.version === item.revision);
          return found ? !found.isCurrent : false;
        }}
        restoreDisabledReason={
          isArchivedContext
            ? "当前文件、空间或项目已归档冻结，无法还原修订。"
            : !canEdit
              ? "当前账号只有只读权限，无法还原修订。"
              : "该修订已是当前最新修订。"
        }
        restoringRevision={restoringVersion}
        onRestoreRevision={(rev) => {
          const found = versions.find((v) => v.version === rev) ?? null;
          if (!found || found.isCurrent) return;
          setRestoreConfirmTarget(found);
        }}
        headerActions={
          effectiveCanEdit ? (
            <Button
              type="button"
              variant="outline"
              data-testid="file-upload-new-version-btn"
              onClick={() => {
                setHistoryOpen(false);
                setNewVersionOpen(true);
              }}
            >
              <ConsoleIcon name="file_upload" size={14} />
              <span>上传新版本</span>
            </Button>
          ) : undefined
        }
        renderItemActions={(item) => {
          const ver = versions.find((v) => v.version === item.revision);
          if (!ver) return null;
          const href = buildFileContentUrl(documentId, {
            version: ver.version,
            download: true,
          });
          return (
            <Button asChild type="button" variant="outline" size="xs">
              <a href={href} download={ver.originalFilename}>
                <ConsoleIcon name="download" size={13} />
                <span>下载</span>
              </a>
            </Button>
          );
        }}
        onClose={() => setHistoryOpen(false)}
      />

      <ConfirmAction
        open={restoreConfirmTarget !== null}
        onOpenChange={(next) => {
          if (!next && restoringVersion === null) {
            setRestoreConfirmTarget(null);
          }
        }}
        title={
          restoreConfirmTarget
            ? `将修订 #${restoreConfirmTarget.version} 恢复为最新版？`
            : "还原历史修订"
        }
        description={
          restoreConfirmTarget
            ? `系统将追加生成新的不可变修订号并引用修订 #${restoreConfirmTarget.version}（${restoreConfirmTarget.originalFilename}）的内容。既有历史记录与已批准指针均保持不变，且不会自动触发审核。`
            : ""
        }
        confirmLabel="确认还原"
        confirmVariant="default"
        onConfirm={async () => {
          if (!restoreConfirmTarget) return;
          const ver = restoreConfirmTarget.version;
          setRestoreConfirmTarget(null);
          setHistoryOpen(false);
          await handleRestoreVersion(ver);
        }}
      />

      <FileNewVersionDialog
        open={newVersionOpen}
        documentId={documentId}
        currentFile={file}
        etag={etag}
        onClose={() => setNewVersionOpen(false)}
        onUploaded={(nextDoc, nextETag) => {
          setDoc(nextDoc);
          setEtag(nextETag);
          setNewVersionOpen(false);
          toast.success(`已上传新版本 v${nextDoc.file?.currentVersion}`);
          void loadVersionsAndEditorial();
          onMetadataUpdated();
        }}
      />

      {submitOpen && (
        <ModalDialog
          layout="panel"
          label={`提交 v${file.currentVersion} 进入审核`}
          onClose={() => {
            if (!editorialActing) setSubmitOpen(false);
          }}
          title={`提交 v${file.currentVersion} 进入审核`}
          description="提交审核将锁定当前精确版本号，之后继续上传新版本不会改动本次待审目标或已批准版本指针。"
          footer={
            <div className="flex w-full justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={editorialActing}
                onClick={() => setSubmitOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                disabled={editorialActing}
                data-testid="file-confirm-submit-review-btn"
                onClick={() => void handleSubmitForReview()}
              >
                {editorialActing ? "正在提交…" : "确认提交审核"}
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              可选指派一位具备审核权限的项目成员：
            </p>
            <ReviewerPicker
              id="file-submit-reviewer"
              candidates={reviewerCandidates}
              value={submitReviewerId ?? ""}
              disabled={editorialActing}
              onChange={(next) => setSubmitReviewerId(next || null)}
            />
          </div>
        </ModalDialog>
      )}

      <ConfirmAction
        open={archiveConfirmOpen}
        onOpenChange={setArchiveConfirmOpen}
        title="确认归档此文件？"
        description="归档后将冻结上传新版本、恢复历史版本、提审与编辑操作，既有只读浏览、下载及已发布站点均不受影响。"
        confirmLabel="确认归档"
        onConfirm={async () => {
          await handleArchiveFile();
        }}
      />
    </div>
  );
};
