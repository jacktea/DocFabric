import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  ConsoleIcon,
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
  leftToolbarSlot?: React.ReactNode;
  onBackToDetail: () => void;
  onEditorialUpdated: () => void;
}

export const FileReviewView: React.FC<FileReviewViewProps> = ({
  documentId,
  space,
  canEdit,
  canReview,
  isArchivedContext,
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
  const [previewSide, setPreviewSide] = useState<"candidate" | "approved">(
    "candidate",
  );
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

  const candidateVersion = useMemo(() => {
    if (!editorial) return null;
    const targetNum = editorial.reviewVersion ?? editorial.currentVersion;
    return versions.find((v) => v.version === targetNum) ?? versions[0] ?? null;
  }, [editorial, versions]);

  const approvedVersion = useMemo(() => {
    if (!editorial || !editorial.approvedVersion) return null;
    return (
      versions.find((v) => v.version === editorial.approvedVersion) ?? null
    );
  }, [editorial, versions]);

  const activeVersion =
    previewSide === "approved" && approvedVersion
      ? approvedVersion
      : candidateVersion;

  const diffRows = useMemo(() => {
    if (!candidateVersion) return [];
    return diffFileVersionMetadata(candidateVersion, approvedVersion);
  }, [candidateVersion, approvedVersion]);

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
      toast.success(`已批准 v${editorial.reviewVersion}`);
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

  if (error || !doc || !editorial || !candidateVersion) {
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
  const activePreviewHref = activeVersion
    ? buildFileContentUrl(documentId, {
        version: activeVersion.version,
        disposition: "inline",
      })
    : "";
  const activeDownloadHref = activeVersion
    ? buildFileContentUrl(documentId, {
        version: activeVersion.version,
        download: true,
      })
    : "";
  const activeIsSvg =
    activeVersion?.extension.toLowerCase() === ".svg" ||
    activeVersion?.mediaType.toLowerCase() === "image/svg+xml";

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-testid="file-review-view"
    >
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
          name={resolveFileIconName(candidateVersion.extension)}
          size={14}
          className="shrink-0 text-primary"
        />
        <h2
          className="editor-toolbar-title"
          title={`审阅对比：${doc.title ?? candidateVersion.originalFilename}`}
        >
          审阅对比：{doc.title ?? candidateVersion.originalFilename}
        </h2>
        <StatusBadge tone={stateMeta.tone}>{stateMeta.label}</StatusBadge>

        <span className="flex-1" />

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
              <span>批准 v{editorial.reviewVersion}</span>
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

      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-6xl space-y-5">
          {/* 审阅上下文与审阅人指派 */}
          <Card className="flex flex-wrap items-center justify-between gap-4 p-4">
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span>所属空间：{space.name}</span>
              <span>·</span>
              <span>
                待审版本：
                <strong className="font-semibold text-foreground">
                  v{candidateVersion.version}
                </strong>
              </span>
              <span>·</span>
              <span>
                上次已批准版本：
                <strong className="font-semibold text-foreground">
                  {approvedVersion ? `v${approvedVersion.version}` : "无"}
                </strong>
              </span>
            </div>

            {inReview && canEdit && !archived ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">审阅人</span>
                <ReviewerPicker
                  id="file-review-reviewer"
                  candidates={candidates}
                  value={editorial.assignedReviewerUserId ?? ""}
                  disabled={acting}
                  onChange={(next) => void handleAssignReviewer(next || null)}
                />
              </div>
            ) : editorial.assignedReviewerUserId ? (
              <span className="text-xs text-muted-foreground">
                指派审阅人：
                {editorial.assignedReviewerDisplayName ?? "已移除成员"}
              </span>
            ) : null}
          </Card>

          {/* 元数据变更对比 */}
          <Card className="p-5" data-testid="file-review-diff-card">
            <div className="mb-3 flex items-center gap-2">
              <ConsoleIcon
                name="compare_arrows"
                size={16}
                className="text-muted-foreground"
              />
              <h3 className="text-sm font-semibold text-foreground">
                元数据变更对比
              </h3>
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
          </Card>

          {/* 双版本预览与下载切换 */}
          <Card
            className="space-y-4 p-5"
            data-testid="file-review-preview-card"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={previewSide === "candidate" ? "default" : "outline"}
                  data-testid="file-review-tab-candidate"
                  onClick={() => setPreviewSide("candidate")}
                >
                  {inReview ? "待审版本" : "当前版本"} v
                  {candidateVersion.version}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={previewSide === "approved" ? "default" : "outline"}
                  disabled={!approvedVersion}
                  data-testid="file-review-tab-approved"
                  onClick={() => setPreviewSide("approved")}
                >
                  {approvedVersion
                    ? `上次已批准版本 v${approvedVersion.version}`
                    : "尚无已批准版本"}
                </Button>
              </div>
              {activeVersion && (
                <Button asChild type="button" variant="outline" size="sm">
                  <a
                    href={activeDownloadHref}
                    download={activeVersion.originalFilename}
                  >
                    <ConsoleIcon name="download" size={14} />
                    <span>下载 v{activeVersion.version}</span>
                  </a>
                </Button>
              )}
            </div>

            {activeVersion ? (
              activeVersion.previewKind === "pdf" ? (
                <Suspense
                  fallback={
                    <div className="flex min-h-[360px] items-center justify-center rounded-xl border border-border bg-card">
                      <AsyncState
                        state="loading"
                        variant="inline"
                        loadingLabel="正在准备 PDF 预览器…"
                      />
                    </div>
                  }
                >
                  <LazyPdfPreviewHost
                    key={`pdf-v${activeVersion.version}`}
                    src={activePreviewHref}
                    downloadHref={activeDownloadHref}
                    filename={activeVersion.originalFilename}
                  />
                </Suspense>
              ) : activeVersion.previewKind === "image" ? (
                <FileImagePreview
                  key={`img-v${activeVersion.version}`}
                  src={activePreviewHref}
                  downloadHref={activeDownloadHref}
                  filename={activeVersion.originalFilename}
                  alt={`${doc.title ?? activeVersion.originalFilename} v${activeVersion.version}`}
                  isSvg={activeIsSvg}
                />
              ) : activeVersion.previewKind === "text" ? (
                <FileTextPreview
                  key={`txt-v${activeVersion.version}`}
                  src={activePreviewHref}
                  downloadHref={activeDownloadHref}
                  filename={activeVersion.originalFilename}
                />
              ) : (
                <Alert>
                  <ConsoleIcon name="info" size={16} />
                  <AlertDescription>
                    {activeVersion.previewDowngraded
                      ? `v${activeVersion.version} 未通过在线预览安全校验，请点击右上角「下载 v${activeVersion.version}」在本地核验。`
                      : `当前文件格式不支持在线预览，请下载 v${activeVersion.version} 后使用本地工具核验。`}
                  </AlertDescription>
                </Alert>
              )
            ) : null}
          </Card>

          {/* 不可变决策流水 */}
          {editorial.decisions.length > 0 && (
            <Card className="p-5">
              <h3 className="mb-3 text-sm font-semibold text-foreground">
                审校记录
              </h3>
              <ol className="space-y-2.5 text-xs">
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
                          v{d.revision}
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
            </Card>
          )}
        </div>
      </div>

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
          description="退回后文件将回到草稿态（既有已批准版本指针保持不变），请说明需要修改的问题。"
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
              placeholder="请具体指出需要调整的内容或版本问题…"
            />
          </FormField>
        </ModalDialog>
      )}

      <ConfirmAction
        open={archiveConfirmOpen}
        onOpenChange={setArchiveConfirmOpen}
        title="确认归档此文件？"
        description="归档后将冻结上传新版本、恢复历史版本、提审与编辑操作，既有只读浏览、下载及已发布站点均不受影响。"
        confirmLabel="确认归档"
        onConfirm={async () => {
          await handleArchive();
        }}
      />
    </div>
  );
};
