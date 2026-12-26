import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  ConsoleIcon,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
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
import { viewErrorFrom } from "../common/listStates.ts";
import { ReviewerPicker } from "../members/ProjectMemberPicker.tsx";
import {
  httpFileDocumentService,
  type ReviewerCandidateItem,
} from "../../services/fileDocumentService.ts";
import type {
  CoreDocument,
  CoreDocumentFileVersion,
  CoreFileEditorial,
} from "../../services/coreApiTypes.ts";
import type { EditorialState, SpaceItem } from "../../types.ts";
import {
  buildFileContentUrl,
  diffFileVersionMetadata,
  resolveFileIconName,
} from "./fileDocumentModel.ts";
import { FileImagePreview } from "./FileImagePreview.tsx";
import { FileTextPreview } from "./FileTextPreview.tsx";
import type { PdfScrollSyncTarget } from "./PdfPreviewHost.tsx";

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

const DECISION_LABELS: Record<string, string> = {
  submit: "提交审核",
  approve: "批准",
  return: "退回修改",
  archive: "归档",
  assign_reviewer: "指派审阅人",
};

export interface FileReviewViewProps {
  documentId: string;
  space: SpaceItem;
  canEdit: boolean;
  canReview: boolean;
  isArchivedContext: boolean;
  initialRevision?: number;
  initialView?: "diff" | "full";
  leftToolbarSlot?: React.ReactNode;
  onBackToDetail: () => void;
  onEditorialUpdated: () => void;
}

function renderVersionPaneBody(params: {
  version: CoreDocumentFileVersion | null;
  documentId: string;
  docTitle: string;
  emptyLabel: string;
  pageBuffer?: number;
  onScrollRatioChange?: (ratio: number) => void;
  syncScrollRatio?: PdfScrollSyncTarget | null;
}) {
  const {
    version,
    documentId,
    docTitle,
    emptyLabel,
    pageBuffer,
    onScrollRatioChange,
    syncScrollRatio,
  } = params;
  if (!version) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">
        {emptyLabel}
      </div>
    );
  }
  const previewHref = buildFileContentUrl(documentId, {
    version: version.version,
    disposition: "inline",
  });
  const downloadHref = buildFileContentUrl(documentId, {
    version: version.version,
    download: true,
  });
  const isSvg =
    version.extension.toLowerCase() === ".svg" ||
    version.mediaType.toLowerCase() === "image/svg+xml";

  if (version.previewKind === "pdf") {
    return (
      <Suspense
        fallback={
          <div className="flex h-full min-h-0 flex-1 items-center justify-center bg-card">
            <AsyncState
              state="loading"
              variant="inline"
              loadingLabel="正在准备 PDF 预览器…"
            />
          </div>
        }
      >
        <LazyPdfPreviewHost
          key={`pdf-v${version.version}`}
          src={previewHref}
          downloadHref={downloadHref}
          filename={version.originalFilename}
          pageBuffer={pageBuffer}
          onScrollRatioChange={onScrollRatioChange}
          syncScrollRatio={syncScrollRatio}
        />
      </Suspense>
    );
  }
  if (version.previewKind === "image") {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/15 p-4">
        <FileImagePreview
          key={`img-v${version.version}`}
          src={previewHref}
          downloadHref={downloadHref}
          filename={version.originalFilename}
          alt={`${docTitle} 修订 #${version.version}`}
          isSvg={isSvg}
        />
      </div>
    );
  }
  if (version.previewKind === "text") {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-auto p-4">
        <FileTextPreview
          key={`txt-v${version.version}`}
          src={previewHref}
          downloadHref={downloadHref}
          filename={version.originalFilename}
        />
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-1 items-center justify-center overflow-auto p-6">
      <Alert className="max-w-md">
        <ConsoleIcon name="info" size={16} />
        <AlertDescription>
          {version.previewDowngraded
            ? `修订 #${version.version} 未通过在线预览安全校验，请点击右上角下载按钮在本地核验。`
            : `当前文件格式不支持在线预览，请下载修订 #${version.version} 后使用本地工具核验。`}
        </AlertDescription>
      </Alert>
    </div>
  );
}

export const FileReviewView: React.FC<FileReviewViewProps> = ({
  documentId,
  space,
  canEdit,
  canReview,
  isArchivedContext,
  initialRevision,
  initialView = "diff",
  leftToolbarSlot,
  onBackToDetail,
  onEditorialUpdated,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [doc, setDoc] = useState<CoreDocument | null>(null);
  const [versions, setVersions] = useState<CoreDocumentFileVersion[]>([]);
  const [editorial, setEditorial] = useState<CoreFileEditorial | null>(null);
  const [editorialETag, setEditorialETag] = useState("");
  const [candidates, setCandidates] = useState<ReviewerCandidateItem[]>([]);

  const [viewMode, setViewMode] = useState<"diff" | "full">(initialView);
  const [layoutMode, setLayoutMode] = useState<"split" | "single">("split");
  const [singleSide, setSingleSide] = useState<"target" | "base">("target");
  const [selectedTargetNum, setSelectedTargetNum] = useState<number | null>(
    initialRevision ?? null,
  );
  const [selectedBaseNum, setSelectedBaseNum] = useState<number | null>(null);
  const [baseInitialized, setBaseInitialized] = useState(false);

  const [syncScroll, setSyncScroll] = useState(true);
  const syncSeqRef = useRef(0);
  const [baseSyncTarget, setBaseSyncTarget] =
    useState<PdfScrollSyncTarget | null>(null);
  const [targetSyncTarget, setTargetSyncTarget] =
    useState<PdfScrollSyncTarget | null>(null);

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [acting, setActing] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [returnError, setReturnError] = useState<string | null>(null);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const [docRes, verRes, edRes] = await Promise.all([
          httpFileDocumentService.getFileDocument(documentId, signal),
          httpFileDocumentService.listFileVersions(documentId, signal),
          httpFileDocumentService.getFileEditorial(documentId, signal),
        ]);
        if (signal?.aborted) return;
        setDoc(docRes.document);
        setVersions(verRes.items);
        setEditorial(edRes.editorial);
        setEditorialETag(edRes.etag);
        if (canEdit || canReview) {
          httpFileDocumentService
            .listReviewerCandidates(documentId, "", signal)
            .then((list) => {
              if (!signal?.aborted) setCandidates(list);
            })
            .catch(() => {
              // Keep reviewer picker empty rather than blocking review page.
            });
        }
      } catch (err) {
        if (signal?.aborted) return;
        setError(err instanceof Error ? err.message : "加载文件审阅信息失败");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [documentId, canEdit, canReview],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  const sortedVersionsAsc = useMemo(
    () => [...versions].sort((a, b) => a.version - b.version),
    [versions],
  );

  const targetVersion = useMemo(() => {
    if (selectedTargetNum !== null) {
      const exact = versions.find((v) => v.version === selectedTargetNum);
      if (exact) return exact;
    }
    if (!editorial) return versions[0] ?? null;
    const targetNum = editorial.reviewVersion ?? editorial.currentVersion;
    return versions.find((v) => v.version === targetNum) ?? versions[0] ?? null;
  }, [selectedTargetNum, editorial, versions]);

  useEffect(() => {
    if (!targetVersion || baseInitialized || sortedVersionsAsc.length === 0) {
      return;
    }
    const approvedNum = editorial?.approvedVersion ?? null;
    if (approvedNum !== null && approvedNum !== targetVersion.version) {
      setSelectedBaseNum(approvedNum);
    } else {
      const idx = sortedVersionsAsc.findIndex(
        (v) => v.version === targetVersion.version,
      );
      setSelectedBaseNum(idx > 0 ? sortedVersionsAsc[idx - 1].version : null);
    }
    setBaseInitialized(true);
  }, [targetVersion, baseInitialized, sortedVersionsAsc, editorial]);

  const baseVersion = useMemo(() => {
    if (selectedBaseNum === null || !targetVersion) return null;
    if (selectedBaseNum === targetVersion.version) return null;
    return versions.find((v) => v.version === selectedBaseNum) ?? null;
  }, [selectedBaseNum, targetVersion, versions]);

  const diffRows = useMemo(() => {
    if (!targetVersion) return [];
    return diffFileVersionMetadata(targetVersion, baseVersion);
  }, [targetVersion, baseVersion]);

  const changedFieldCount = useMemo(
    () => diffRows.filter((r) => r.changed).length,
    [diffRows],
  );

  const handleBaseScrollRatio = useCallback(
    (ratio: number) => {
      if (!syncScroll) return;
      syncSeqRef.current += 1;
      setTargetSyncTarget({ ratio, seq: syncSeqRef.current });
    },
    [syncScroll],
  );

  const handleTargetScrollRatio = useCallback(
    (ratio: number) => {
      if (!syncScroll) return;
      syncSeqRef.current += 1;
      setBaseSyncTarget({ ratio, seq: syncSeqRef.current });
    },
    [syncScroll],
  );

  const handleAssignReviewer = async (reviewerUserId: string | null) => {
    if (!editorial || acting || !canEdit || isArchivedContext) return;
    setActing(true);
    try {
      const updated = await httpFileDocumentService.assignFileReviewer(
        documentId,
        reviewerUserId,
        editorialETag,
      );
      setEditorial(updated.editorial);
      setEditorialETag(updated.etag);
      toast.success(reviewerUserId ? "已更新审阅人" : "已清除指派审阅人");
      onEditorialUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "指派审阅人失败");
    } finally {
      setActing(false);
    }
  };

  const handleApprove = async () => {
    if (!editorial || !editorial.reviewVersion || acting) return;
    setActing(true);
    try {
      const updated = await httpFileDocumentService.actOnFileEditorial(
        documentId,
        {
          action: "approve",
          version: editorial.reviewVersion,
          expectedApprovedVersion: editorial.approvedVersion ?? null,
        },
        editorialETag,
      );
      setEditorial(updated.editorial);
      setEditorialETag(updated.etag);
      toast.success(`已批准修订 #${editorial.reviewVersion}`);
      onEditorialUpdated();
      void loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批准失败");
    } finally {
      setActing(false);
    }
  };

  const handleReturn = async () => {
    if (!editorial || !editorial.reviewVersion || acting) return;
    const trimmed = returnReason.trim();
    if (!trimmed) {
      setReturnError("请填写退回修改理由");
      return;
    }
    setActing(true);
    setReturnError(null);
    try {
      const updated = await httpFileDocumentService.actOnFileEditorial(
        documentId,
        {
          action: "return",
          version: editorial.reviewVersion,
          expectedApprovedVersion: editorial.approvedVersion ?? null,
          reason: trimmed,
        },
        editorialETag,
      );
      setEditorial(updated.editorial);
      setEditorialETag(updated.etag);
      setReturnOpen(false);
      setReturnReason("");
      toast.success("已退回修改");
      onEditorialUpdated();
      void loadAll();
    } catch (err) {
      setReturnError(err instanceof Error ? err.message : "退回失败");
    } finally {
      setActing(false);
    }
  };

  const handleArchive = async () => {
    if (!editorial || acting) return;
    setActing(true);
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
      onEditorialUpdated();
      void loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "归档失败");
    } finally {
      setActing(false);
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
          loadingLabel="正在加载文件审阅对比…"
        />
      </div>
    );
  }

  if (error || !doc || !editorial || !targetVersion) {
    return (
      <div className="flex h-full flex-col">
        {leftToolbarSlot && (
          <div className="editor-actionbar">{leftToolbarSlot}</div>
        )}
        <AsyncState
          state="error"
          variant="page"
          error={viewErrorFrom(new Error(error ?? "无法读取审阅信息"))}
          primaryAction={{ label: "重试", onClick: () => void loadAll() }}
          secondaryAction={{ label: "返回详情", onClick: onBackToDetail }}
        />
      </div>
    );
  }

  const stateMeta =
    EDITORIAL_LABELS[editorial.editorialState] ?? EDITORIAL_LABELS.draft;
  const archived = isArchivedContext || editorial.editorialState === "archived";
  const inReview = editorial.editorialState === "in_review";
  const docTitle = doc.title ?? targetVersion.originalFilename;
  const bothPdf =
    baseVersion?.previewKind === "pdf" && targetVersion.previewKind === "pdf";
  const neitherInlinePreviewable =
    (!baseVersion || baseVersion.previewKind === "none") &&
    targetVersion.previewKind === "none";

  const baseDownloadHref = baseVersion
    ? buildFileContentUrl(documentId, {
        version: baseVersion.version,
        download: true,
      })
    : "";
  const targetDownloadHref = buildFileContentUrl(documentId, {
    version: targetVersion.version,
    download: true,
  });

  const activeSingleVersion =
    viewMode === "full" || singleSide === "target" || !baseVersion
      ? targetVersion
      : baseVersion;

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden bg-background"
      data-testid="file-review-view"
    >
      {/* 顶部操作栏（40px 对齐 kdoc editor-actionbar） */}
      <div className="editor-actionbar">
        {leftToolbarSlot && (
          <>
            {leftToolbarSlot}
            <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
          </>
        )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onBackToDetail}
          className="gap-1 text-muted-foreground hover:text-foreground"
        >
          <ConsoleIcon name="arrow_back" size={14} />
          <span>返回文件</span>
        </Button>
        <ConsoleIcon
          name={resolveFileIconName(targetVersion.extension)}
          size={14}
          className="shrink-0 text-primary"
        />
        <h2 className="editor-toolbar-title" title={`审阅：${docTitle}`}>
          {docTitle}
        </h2>
        <StatusBadge tone={stateMeta.tone}>{stateMeta.label}</StatusBadge>

        <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />

        <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5">
          <Button
            type="button"
            size="xs"
            variant={viewMode === "diff" ? "secondary" : "ghost"}
            data-testid="file-review-mode-diff"
            onClick={() => setViewMode("diff")}
          >
            <ConsoleIcon name="compare_arrows" size={13} />
            <span>审阅差异</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant={viewMode === "full" ? "secondary" : "ghost"}
            data-testid="file-review-mode-full"
            onClick={() => setViewMode("full")}
          >
            <ConsoleIcon name="visibility" size={13} />
            <span>查看全文</span>
          </Button>
        </div>

        <span className="flex-1" />

        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="file-review-details-btn"
          onClick={() => setDetailsOpen(true)}
          className="gap-1 text-muted-foreground hover:text-foreground"
        >
          <ConsoleIcon name="info" size={14} />
          <span>
            差异与记录{changedFieldCount > 0 ? ` (${changedFieldCount})` : ""}
          </span>
        </Button>

        {inReview && canReview && !archived && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={acting}
              data-testid="file-review-return-btn"
              onClick={() => setReturnOpen(true)}
              className="gap-1 text-muted-foreground hover:text-foreground"
            >
              <ConsoleIcon name="undo" size={14} />
              <span>退回修改</span>
            </Button>
            <Button
              type="button"
              size="xs"
              disabled={acting}
              data-testid="file-review-approve-btn"
              onClick={() => void handleApprove()}
            >
              <ConsoleIcon name="check_circle" size={14} />
              <span>批准 #{editorial.reviewVersion}</span>
            </Button>
          </>
        )}
        {canEdit && !archived && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={acting}
            data-testid="file-review-archive-btn"
            onClick={() => setArchiveConfirmOpen(true)}
            className="gap-1 text-muted-foreground hover:text-foreground"
          >
            <ConsoleIcon name="archive" size={14} />
            <span>归档</span>
          </Button>
        )}
      </div>

      {/* 紧凑对比控制栏：修订选择、并排/单栏、同步滚动 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          {viewMode === "diff" && (
            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground">基准修订</span>
              <Select
                value={
                  baseVersion ? String(baseVersion.version) : "__initial__"
                }
                onValueChange={(val) =>
                  setSelectedBaseNum(val === "__initial__" ? null : Number(val))
                }
              >
                <SelectTrigger
                  className="h-7 w-[148px] text-xs"
                  data-testid="file-review-base-select"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__initial__">无（首次提交）</SelectItem>
                  {sortedVersionsAsc
                    .filter((v) => v.version !== targetVersion.version)
                    .map((v) => (
                      <SelectItem key={v.version} value={String(v.version)}>
                        修订 #{v.version}
                        {v.isApproved ? "（已批准）" : ""}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <span className="text-muted-foreground">
              {viewMode === "full" ? "当前查看" : "目标修订"}
            </span>
            <Select
              value={String(targetVersion.version)}
              onValueChange={(val) => setSelectedTargetNum(Number(val))}
            >
              <SelectTrigger
                className="h-7 w-[148px] text-xs"
                data-testid="file-review-target-select"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sortedVersionsAsc
                  .slice()
                  .reverse()
                  .map((v) => (
                    <SelectItem key={v.version} value={String(v.version)}>
                      修订 #{v.version}
                      {v.isInReview
                        ? "（待审）"
                        : v.isApproved
                          ? "（已批准）"
                          : v.isCurrent
                            ? "（最新）"
                            : ""}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {viewMode === "diff" && baseVersion && !neitherInlinePreviewable && (
            <>
              <div className="hidden lg:inline-flex items-center rounded-md border border-border bg-background p-0.5">
                <Button
                  type="button"
                  size="xs"
                  variant={layoutMode === "split" ? "secondary" : "ghost"}
                  data-testid="file-review-layout-split"
                  onClick={() => setLayoutMode("split")}
                >
                  并排对比
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={layoutMode === "single" ? "secondary" : "ghost"}
                  data-testid="file-review-layout-single"
                  onClick={() => setLayoutMode("single")}
                >
                  单栏切换
                </Button>
              </div>
              {bothPdf && layoutMode === "split" && (
                <Button
                  type="button"
                  size="xs"
                  variant={syncScroll ? "secondary" : "outline"}
                  aria-pressed={syncScroll}
                  data-testid="file-review-sync-scroll-btn"
                  onClick={() => setSyncScroll((v) => !v)}
                  className="hidden lg:inline-flex gap-1"
                >
                  <ConsoleIcon
                    name={syncScroll ? "link" : "link_off"}
                    size={13}
                  />
                  <span>{syncScroll ? "同步滚动" : "独立滚动"}</span>
                </Button>
              )}
            </>
          )}

          {viewMode === "diff" &&
            baseVersion &&
            !neitherInlinePreviewable &&
            (layoutMode === "single" ? (
              <div className="inline-flex items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant={singleSide === "base" ? "default" : "outline"}
                  data-testid="file-review-tab-approved"
                  onClick={() => setSingleSide("base")}
                >
                  基准 #{baseVersion.version}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={singleSide === "target" ? "default" : "outline"}
                  data-testid="file-review-tab-candidate"
                  onClick={() => setSingleSide("target")}
                >
                  目标 #{targetVersion.version}
                </Button>
              </div>
            ) : (
              <div className="inline-flex lg:hidden items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant={singleSide === "base" ? "default" : "outline"}
                  data-testid="file-review-tab-approved"
                  onClick={() => setSingleSide("base")}
                >
                  基准 #{baseVersion.version}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={singleSide === "target" ? "default" : "outline"}
                  data-testid="file-review-tab-candidate"
                  onClick={() => setSingleSide("target")}
                >
                  目标 #{targetVersion.version}
                </Button>
              </div>
            ))}
        </div>
      </div>

      {/* 主体对比/预览区：严格固定视口高度，内部虚拟滚动，绝不撑开全量渲染整个 PDF */}
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        data-testid="file-review-preview-card"
      >
        {viewMode === "diff" && neitherInlinePreviewable ? (
          <div className="flex-1 overflow-y-auto p-6">
            <div className="mx-auto max-w-5xl space-y-5">
              <Card className="p-5" data-testid="file-review-diff-card">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ConsoleIcon
                      name="compare_arrows"
                      size={16}
                      className="text-muted-foreground"
                    />
                    <h3 className="text-sm font-semibold text-foreground">
                      元数据变更对比
                    </h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {baseVersion && (
                      <Button asChild type="button" variant="outline" size="xs">
                        <a
                          href={baseDownloadHref}
                          download={baseVersion.originalFilename}
                        >
                          <ConsoleIcon name="download" size={13} />
                          <span>下载基准 #{baseVersion.version}</span>
                        </a>
                      </Button>
                    )}
                    <Button asChild type="button" variant="outline" size="xs">
                      <a
                        href={targetDownloadHref}
                        download={targetVersion.originalFilename}
                      >
                        <ConsoleIcon name="download" size={13} />
                        <span>下载目标 #{targetVersion.version}</span>
                      </a>
                    </Button>
                  </div>
                </div>
                <div className="divide-y divide-border text-xs">
                  {diffRows.map((row) => (
                    <div
                      key={row.field}
                      className={`grid grid-cols-1 gap-2 py-2.5 sm:grid-cols-[140px_1fr_1fr] ${
                        row.changed ? "bg-accent/30 px-2 -mx-2 rounded" : ""
                      }`}
                    >
                      <div className="flex items-center gap-1.5 font-medium text-muted-foreground">
                        <span>{row.label}</span>
                        {row.changed && (
                          <StatusBadge tone="info" variant="outline">
                            变更
                          </StatusBadge>
                        )}
                      </div>
                      <div className="break-all text-muted-foreground">
                        <span className="mr-1.5 text-[11px] uppercase opacity-70">
                          旧：
                        </span>
                        <span
                          className={
                            row.field === "sha256"
                              ? "font-mono text-[11px]"
                              : ""
                          }
                        >
                          {row.previous}
                        </span>
                      </div>
                      <div className="break-all font-medium text-foreground">
                        <span className="mr-1.5 text-[11px] font-normal text-muted-foreground">
                          新：
                        </span>
                        <span
                          className={
                            row.field === "sha256"
                              ? "font-mono text-[11px]"
                              : ""
                          }
                        >
                          {row.current}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          </div>
        ) : viewMode === "full" || layoutMode === "single" || !baseVersion ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-4 py-1.5 text-xs">
              <div className="flex min-w-0 items-center gap-2">
                <StatusBadge
                  tone={
                    activeSingleVersion.version === targetVersion.version
                      ? "info"
                      : "neutral"
                  }
                  variant="outline"
                >
                  修订 #{activeSingleVersion.version}
                </StatusBadge>
                <span className="truncate font-medium text-foreground">
                  {activeSingleVersion.originalFilename}
                </span>
                {viewMode === "diff" && !baseVersion && (
                  <span className="text-muted-foreground">
                    · 首次提交，无历史基准版本
                  </span>
                )}
              </div>
              <Button asChild type="button" variant="ghost" size="xs">
                <a
                  href={buildFileContentUrl(documentId, {
                    version: activeSingleVersion.version,
                    download: true,
                  })}
                  download={activeSingleVersion.originalFilename}
                >
                  <ConsoleIcon name="download" size={13} />
                  <span>下载</span>
                </a>
              </Button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {renderVersionPaneBody({
                version: activeSingleVersion,
                documentId,
                docTitle,
                emptyLabel: "暂无可预览内容",
                pageBuffer: 2,
              })}
            </div>
          </div>
        ) : (
          /* 左右并排双栏固定高度对比（桌面端 split，窄屏自动单栏切换） */
          <>
            <div
              className="hidden lg:grid min-h-0 flex-1 grid-cols-2 divide-x divide-border overflow-hidden"
              data-testid="file-review-split-view"
            >
              <section
                className="flex min-h-0 min-w-0 flex-col overflow-hidden"
                aria-label={`基准修订 #${baseVersion.version}`}
              >
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-1.5 text-xs">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <StatusBadge tone="neutral" variant="outline">
                      {baseVersion.isApproved
                        ? `基准 · 已批准 #${baseVersion.version}`
                        : `基准 #${baseVersion.version}`}
                    </StatusBadge>
                    <span
                      className="truncate text-muted-foreground"
                      title={baseVersion.originalFilename}
                    >
                      {baseVersion.originalFilename}
                    </span>
                  </div>
                  <Button asChild type="button" variant="ghost" size="xs">
                    <a
                      href={baseDownloadHref}
                      download={baseVersion.originalFilename}
                    >
                      <ConsoleIcon name="download" size={13} />
                      <span>下载</span>
                    </a>
                  </Button>
                </div>
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  {renderVersionPaneBody({
                    version: baseVersion,
                    documentId,
                    docTitle,
                    emptyLabel: "暂无基准版本内容",
                    pageBuffer: 1,
                    onScrollRatioChange: bothPdf
                      ? handleBaseScrollRatio
                      : undefined,
                    syncScrollRatio: bothPdf ? baseSyncTarget : null,
                  })}
                </div>
              </section>

              <section
                className="flex min-h-0 min-w-0 flex-col overflow-hidden"
                aria-label={`目标修订 #${targetVersion.version}`}
              >
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-info/10 px-3 py-1.5 text-xs">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <StatusBadge tone="info">
                      {targetVersion.isInReview
                        ? `目标 · 待审 #${targetVersion.version}`
                        : `目标 #${targetVersion.version}`}
                    </StatusBadge>
                    <span
                      className="truncate font-medium text-foreground"
                      title={targetVersion.originalFilename}
                    >
                      {targetVersion.originalFilename}
                    </span>
                  </div>
                  <Button asChild type="button" variant="ghost" size="xs">
                    <a
                      href={targetDownloadHref}
                      download={targetVersion.originalFilename}
                    >
                      <ConsoleIcon name="download" size={13} />
                      <span>下载</span>
                    </a>
                  </Button>
                </div>
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  {renderVersionPaneBody({
                    version: targetVersion,
                    documentId,
                    docTitle,
                    emptyLabel: "暂无目标版本内容",
                    pageBuffer: 1,
                    onScrollRatioChange: bothPdf
                      ? handleTargetScrollRatio
                      : undefined,
                    syncScrollRatio: bothPdf ? targetSyncTarget : null,
                  })}
                </div>
              </section>
            </div>

            <div className="flex lg:hidden min-h-0 flex-1 flex-col overflow-hidden">
              {renderVersionPaneBody({
                version: singleSide === "base" ? baseVersion : targetVersion,
                documentId,
                docTitle,
                emptyLabel: "暂无可预览内容",
                pageBuffer: 1,
              })}
            </div>
          </>
        )}
      </div>

      {/* 差异详情与审校记录抽屉 */}
      <Sheet open={detailsOpen} onOpenChange={setDetailsOpen}>
        <SheetContent
          className="flex w-full flex-col gap-0 sm:max-w-lg"
          data-testid="file-review-details-sheet"
        >
          <SheetHeader className="border-b border-border">
            <SheetTitle>差异详情与审校记录</SheetTitle>
            <SheetDescription>
              所属空间：{space.name} · 基准{" "}
              {baseVersion ? `#${baseVersion.version}` : "无"} → 目标 #
              {targetVersion.version}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
            {inReview && canEdit && !archived ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 p-3">
                <span className="text-xs text-muted-foreground">
                  指派审阅人
                </span>
                <ReviewerPicker
                  id="file-review-reviewer"
                  candidates={candidates}
                  value={editorial.assignedReviewerUserId ?? ""}
                  disabled={acting}
                  onChange={(next) => void handleAssignReviewer(next || null)}
                />
              </div>
            ) : editorial.assignedReviewerUserId ? (
              <p className="text-xs text-muted-foreground">
                指派审阅人：
                {editorial.assignedReviewerDisplayName ?? "已移除成员"}
              </p>
            ) : null}

            <section
              className="space-y-2.5"
              data-testid="file-review-diff-card"
            >
              <div className="flex items-center gap-2">
                <ConsoleIcon
                  name="compare_arrows"
                  size={15}
                  className="text-muted-foreground"
                />
                <h3 className="text-sm font-semibold text-foreground">
                  元数据变更对比
                </h3>
              </div>
              <div className="divide-y divide-border rounded-lg border border-border bg-card px-3 text-xs">
                {diffRows.map((row) => (
                  <div
                    key={row.field}
                    className={`space-y-1 py-2.5 ${
                      row.changed ? "bg-accent/25 -mx-3 px-3" : ""
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-medium text-muted-foreground">
                      <span>{row.label}</span>
                      {row.changed && (
                        <StatusBadge tone="info" variant="outline">
                          变更
                        </StatusBadge>
                      )}
                    </div>
                    <div className="break-all text-muted-foreground">
                      <span className="mr-1.5 text-[11px] opacity-75">
                        旧：
                      </span>
                      <span
                        className={
                          row.field === "sha256" ? "font-mono text-[11px]" : ""
                        }
                      >
                        {row.previous}
                      </span>
                    </div>
                    <div className="break-all font-medium text-foreground">
                      <span className="mr-1.5 text-[11px] font-normal text-muted-foreground">
                        新：
                      </span>
                      <span
                        className={
                          row.field === "sha256" ? "font-mono text-[11px]" : ""
                        }
                      >
                        {row.current}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {editorial.decisions.length > 0 && (
              <section className="space-y-2.5">
                <h3 className="text-sm font-semibold text-foreground">
                  审校记录
                </h3>
                <ol className="space-y-2.5 rounded-lg border border-border bg-card p-3 text-xs">
                  {[...editorial.decisions].reverse().map((d) => (
                    <li
                      key={d.sequence}
                      className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/60 pb-2 last:border-b-0 last:pb-0"
                    >
                      <div className="space-y-0.5">
                        <span className="font-medium text-foreground">
                          {DECISION_LABELS[d.action] ?? d.action}
                        </span>
                        {d.revision !== null && (
                          <span className="ml-2 text-muted-foreground">
                            #{d.revision}
                          </span>
                        )}
                        <span className="ml-2 text-muted-foreground">
                          操作人：{d.actorDisplayName ?? d.actorId}
                        </span>
                        {d.reason && (
                          <p className="text-foreground/90">理由：{d.reason}</p>
                        )}
                      </div>
                      <span className="text-muted-foreground">
                        {new Date(d.createdAt).toLocaleString()}
                      </span>
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* 退回理由弹窗 */}
      {returnOpen && (
        <ModalDialog
          layout="panel"
          label="退回修改"
          onClose={() => {
            if (!acting) {
              setReturnOpen(false);
              setReturnError(null);
            }
          }}
          title="退回修改"
          description="退回后文件将回到草稿态（既有已批准指针保持不变），请说明需要修改的问题。"
          footer={
            <div className="flex w-full justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={acting}
                onClick={() => setReturnOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={acting}
                data-testid="file-review-confirm-return"
                onClick={() => void handleReturn()}
              >
                {acting ? "正在退回…" : "确认退回"}
              </Button>
            </div>
          }
        >
          <FormField
            id="file-return-reason"
            label="退回理由"
            error={returnError ?? undefined}
          >
            <Textarea
              id="file-return-reason"
              rows={4}
              maxLength={4000}
              value={returnReason}
              disabled={acting}
              onChange={(e) => {
                setReturnReason(e.target.value);
                if (returnError) setReturnError(null);
              }}
              placeholder="请具体指出需要调整的内容或修订问题…"
            />
          </FormField>
        </ModalDialog>
      )}

      <ConfirmAction
        open={archiveConfirmOpen}
        onOpenChange={setArchiveConfirmOpen}
        title="确认归档此文件？"
        description="归档后将冻结上传新版本、还原历史修订、提审与编辑操作，既有只读浏览、下载及已发布站点均不受影响。"
        confirmLabel="确认归档"
        onConfirm={async () => {
          await handleArchive();
        }}
      />
    </div>
  );
};
