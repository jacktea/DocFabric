import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  Input,
  toast,
} from "@docfabric/ui";
import { HelpTip, ModalDialog } from "../patterns/index.ts";
import {
  createTransferIdempotencyKey,
  emitOpenTransferDrawer,
  emitTransferJobsChanged,
  type NativePackageImportPreview,
  type NativeSnippetFallbackMode,
  type TransferJob,
  type TransferService,
  validateImportFileSelection,
} from "../../services/transferService.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import {
  contentSlugHint,
  isContentSlug,
  maxContentSlugLength,
} from "../../services/contentSlug.ts";
import { ImportFileDropzone } from "./ImportFileDropzone.tsx";
import {
  ImportBlockingErrorsBanner,
  ImportWarningsPanel,
} from "./ImportWarningsPanel.tsx";
import { formatTransferByteSize } from "./transferLabels.ts";
import {
  isImportPreviewExpiredError,
  isNativePackagePreviewBlocked,
} from "./importWizardModel.ts";

export interface ImportNewSpaceModalProps {
  projectId: string;
  projectName: string;
  demo?: boolean;
  transferService?: TransferService;
  fallbackFocusElement?: HTMLElement | null;
  onClose: () => void;
  onCommitted?: (job: TransferJob, name: string, slug: string) => void;
}

/**
 * 两步式「导入为新知识空间」弹窗：上传 .dfpkg 预检 → 调整名称/路径标识并提交。
 * 仅项目管理员入口可见；提交后由传输任务抽屉跟踪异步任务。
 */
export const ImportNewSpaceModal: React.FC<ImportNewSpaceModalProps> = ({
  projectId,
  projectName,
  demo = false,
  transferService: injectedTransferService,
  fallbackFocusElement = null,
  onClose,
  onCommitted,
}) => {
  const consoleServices = useConsoleServices(demo);
  const transferService = useMemo(
    () => injectedTransferService ?? consoleServices.transfer,
    [injectedTransferService, consoleServices],
  );

  const [step, setStep] = useState<1 | 2>(1);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [preview, setPreview] = useState<NativePackageImportPreview | null>(
    null,
  );
  const [previewExpired, setPreviewExpired] = useState(false);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [snippetFallbackMode, setSnippetFallbackMode] =
    useState<NativeSnippetFallbackMode>("strict");
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitErrorCode, setCommitErrorCode] = useState<string | null>(null);

  const previewAbortRef = useRef<AbortController | null>(null);
  const commitAbortRef = useRef<AbortController | null>(null);
  const previewKeyRef = useRef<string | null>(null);
  const commitKeyRef = useRef<string | null>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    return () => {
      previewAbortRef.current?.abort();
      commitAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (step === 2) {
      requestAnimationFrame(() => stepHeadingRef.current?.focus());
    }
  }, [step]);

  const blocked = preview ? isNativePackagePreviewBlocked(preview) : false;

  const handleSelectFile = async (file: File) => {
    setSelectedFile(file);
    setPreviewError(null);
    setCommitError(null);
    setCommitErrorCode(null);
    setPreviewExpired(false);
    previewKeyRef.current = null;

    const check = validateImportFileSelection(
      { name: file.name, size: file.size },
      "space",
    );
    if (!check.ok || check.format !== "native_package") {
      setPreviewError(
        check.ok
          ? "「导入为新知识空间」仅支持 DocFabric 原生包（.dfpkg）。"
          : check.message,
      );
      setPreview(null);
      return;
    }

    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewing(true);
    const key =
      previewKeyRef.current ?? createTransferIdempotencyKey("prjimpprev");
    previewKeyRef.current = key;

    try {
      const result = await transferService.previewProjectSpaceImport(
        projectId,
        { file, fileName: file.name },
        key,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPreview(result);
      setName(result.spaceSummary?.name ?? "");
      setSlug(
        result.spaceSummary?.resolvedSlug ??
          result.spaceSummary?.requestedSlug ??
          "",
      );
      setSnippetFallbackMode(
        result.requiresReviewerForSnippets ? "inline_expand" : "strict",
      );
      setStep(2);
    } catch (err) {
      if (controller.signal.aborted) return;
      previewKeyRef.current = null;
      setPreview(null);
      setPreviewError(
        err instanceof Error
          ? err.message
          : "预检失败，请检查原生包与权限后重试。",
      );
    } finally {
      if (!controller.signal.aborted) setPreviewing(false);
    }
  };

  const resetToUploadStep = (clearFile = false) => {
    previewAbortRef.current?.abort();
    setPreviewing(false);
    setStep(1);
    setPreview(null);
    setPreviewError(null);
    setCommitError(null);
    setCommitErrorCode(null);
    setPreviewExpired(false);
    previewKeyRef.current = null;
    commitKeyRef.current = null;
    if (clearFile) setSelectedFile(null);
  };

  const nameError = useMemo(() => {
    const trimmed = name.trim();
    if (!trimmed) return "请输入新知识空间名称。";
    if ([...trimmed].length > 200) return "名称长度不能超过 200 个字符。";
    return null;
  }, [name]);

  const slugError = useMemo(() => {
    const trimmed = slug.trim();
    if (!trimmed) return null;
    if (trimmed.length < 3 || trimmed.length > maxContentSlugLength) {
      return "访问路径标识长度需为 3–64 个字符：" + contentSlugHint;
    }
    if (!isContentSlug(trimmed)) return contentSlugHint;
    return null;
  }, [slug]);

  const canSubmit =
    Boolean(preview) &&
    !blocked &&
    !committing &&
    !previewExpired &&
    !nameError &&
    !slugError;

  const handleCommit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!preview || committing || previewExpired) return;
    if (nameError) {
      setCommitError(nameError);
      return;
    }
    if (slugError) {
      setCommitError(slugError);
      return;
    }
    if (blocked || !preview.previewJobId) {
      setCommitError("存在阻断性错误，无法提交当前原生包。");
      return;
    }
    setCommitError(null);
    setCommitErrorCode(null);
    setCommitting(true);
    commitKeyRef.current ??= createTransferIdempotencyKey("prjimpcom");
    const controller = new AbortController();
    commitAbortRef.current = controller;
    const chosenName = name.trim();
    const chosenSlug = slug.trim();
    try {
      const job = await transferService.commitProjectSpaceImport(
        projectId,
        {
          previewJobId: preview.previewJobId,
          name: chosenName,
          slug: chosenSlug || null,
          snippetFallbackMode,
        },
        commitKeyRef.current,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      emitTransferJobsChanged({ projectId, job });
      toast.success(
        job.status === "succeeded"
          ? `已将 DocFabric 原生包导入为新知识空间「${chosenName}」。`
          : "已提交新建知识空间导入任务，可在任务抽屉查看进度。",
      );
      onCommitted?.(job, chosenName, chosenSlug);
      onClose();
      emitOpenTransferDrawer({ projectId, jobId: job.jobId });
    } catch (err) {
      if (controller.signal.aborted) return;
      const status = (err as { status?: number })?.status;
      if (status && status < 500) commitKeyRef.current = null;
      if (isImportPreviewExpiredError(err)) setPreviewExpired(true);
      setCommitErrorCode((err as { code?: string })?.code ?? null);
      setCommitError(
        err instanceof Error
          ? err.message
          : "导入为新知识空间失败，请稍后重试。",
      );
    } finally {
      if (!controller.signal.aborted) setCommitting(false);
    }
  };

  return (
    <ModalDialog
      label="导入为新知识空间"
      title={
        step === 1
          ? "导入为新知识空间（步骤 1/2：上传原生包并预检）"
          : "导入为新知识空间（步骤 2/2：确认空间信息）"
      }
      titleAction={
        <HelpTip
          label="查看导入为新知识空间说明"
          side="bottom"
          content="仅项目管理员可导入 DocFabric 原生包（.dfpkg）以新建知识空间；预检不会写入任何数据，确认后由后台任务完成导入。"
        />
      }
      layout="panel"
      size="3xl"
      showCloseButton={!previewing && !committing}
      fallbackFocusElement={fallbackFocusElement}
      onClose={() => {
        if (!previewing && !committing) onClose();
      }}
      flushBody
    >
      {step === 1 && (
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          data-testid="import-new-space-step-1"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-6 py-5">
            <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5 text-xs text-muted-foreground">
              目标项目：
              <span className="font-medium text-foreground">{projectName}</span>
            </div>

            <ImportFileDropzone
              accept=".dfpkg"
              hint="仅支持 DocFabric 原生包（.dfpkg，知识空间类型），浏览器单次上传上限 2 GB，可随时取消上传。"
              selectedFile={selectedFile}
              loading={previewing}
              error={previewError}
              testIdPrefix="import-new-space-upload"
              onSelectFile={(file) => void handleSelectFile(file)}
              onCancelUpload={() => {
                previewAbortRef.current?.abort();
                setPreviewing(false);
                setPreviewError("已取消本次预检上传。");
                previewKeyRef.current = null;
              }}
              onClearFile={() => {
                setSelectedFile(null);
                setPreviewError(null);
              }}
            />
          </div>
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-muted/20 px-6 py-3.5">
            <Button
              type="button"
              variant="outline"
              disabled={previewing}
              onClick={onClose}
            >
              取消
            </Button>
          </div>
        </div>
      )}

      {step === 2 && preview && (
        <form
          onSubmit={(e) => void handleCommit(e)}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          data-testid="import-new-space-step-2"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-6 py-5">
            <h3
              ref={stepHeadingRef}
              tabIndex={-1}
              className="text-[13px] font-semibold text-foreground focus:outline-none"
            >
              确认新知识空间信息
            </h3>

            {commitError && (
              <Alert
                variant="destructive"
                role="alert"
                data-testid="import-new-space-commit-error"
              >
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="space-y-2 text-xs">
                  <p className="break-words">{commitError}</p>
                  {commitErrorCode === "SNIPPET_APPROVAL_FORBIDDEN" && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={committing}
                      data-testid="import-new-space-snippet-retry-btn"
                      onClick={() => {
                        setSnippetFallbackMode("inline_expand");
                        setCommitError(null);
                        setCommitErrorCode(null);
                        commitKeyRef.current = null;
                      }}
                    >
                      改用展开缺失片段方式后重试
                    </Button>
                  )}
                  {previewExpired && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={committing}
                      data-testid="import-new-space-reupload-btn"
                      onClick={() => resetToUploadStep(true)}
                    >
                      <ConsoleIcon name="file_upload" size={13} />
                      <span>重新上传文件</span>
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            )}

            <ImportBlockingErrorsBanner
              errors={preview.blockingErrors}
              testId="import-new-space-blocking-errors"
            />

            <div className="space-y-2 rounded-xl border border-border bg-card p-3.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary" className="text-[11px]">
                  DocFabric 原生包 (.dfpkg)
                </Badge>
                <span className="font-semibold text-foreground">
                  {preview.spaceSummary?.name || "待导入知识空间"}
                </span>
                <span className="text-muted-foreground">
                  {formatTransferByteSize(preview.byteSize)} · 语种{" "}
                  {preview.locales.join("、") || "全部"}
                </span>
              </div>
              <div className="grid gap-2 sm:grid-cols-4">
                <div>
                  <span className="text-muted-foreground">待建文档：</span>
                  <span className="font-semibold text-foreground">
                    {preview.documentCount} 篇
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground">语种变体：</span>
                  <span className="font-semibold text-foreground">
                    {preview.variantCount} 个
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground">待建文件夹：</span>
                  <span className="font-semibold text-foreground">
                    {preview.folderCount} 个
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground">内容版本：</span>
                  <span className="text-foreground">
                    {preview.contentMode === "approved"
                      ? "已批准版本"
                      : "当前草稿"}
                  </span>
                </div>
              </div>
              <div
                className="grid gap-2 border-t border-border/70 pt-2 sm:grid-cols-3"
                data-testid="import-new-space-resources"
              >
                <span>
                  素材复用 {preview.resources.assetsReused} · 新建{" "}
                  {preview.resources.assetsCreated}
                </span>
                <span>
                  画板复用 {preview.resources.drawingsReused} · 新建{" "}
                  {preview.resources.drawingsCreated}
                </span>
                <span>
                  复用内容复用 {preview.resources.snippetsReused} · 新建{" "}
                  {preview.resources.snippetsCreated}
                </span>
              </div>
            </div>

            {preview.slugAdjustments.length > 0 && (
              <div
                className="rounded-xl border border-warning-border/70 bg-warning-surface/35 px-3.5 py-2.5 text-xs"
                data-testid="import-new-space-slug-adjustments"
              >
                <p className="font-medium text-warning-surface-foreground">
                  路径标识避让预览（{preview.slugAdjustments.length} 项）
                </p>
                <ul className="mt-1 space-y-1 text-[11px] text-muted-foreground">
                  {preview.slugAdjustments.map((item, idx) => (
                    <li key={`${item.kind}-${idx}`} className="break-all">
                      ·{" "}
                      {item.kind === "space"
                        ? "知识空间"
                        : item.kind === "folder"
                          ? "文件夹"
                          : "文档"}
                      ：{item.originalSlug} →{" "}
                      <span className="font-medium text-foreground">
                        {item.resolvedSlug}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {preview.missingSnippets.length > 0 && (
              <div
                className="space-y-3 rounded-xl border border-border bg-card p-3.5 text-xs"
                data-testid="import-new-space-missing-snippets"
              >
                <p className="font-medium text-foreground">
                  包含 {preview.missingSnippets.length}{" "}
                  项目标环境缺失的复用内容片段
                </p>
                <ul className="space-y-1 text-[11px] text-muted-foreground">
                  {preview.missingSnippets.map((item, idx) => (
                    <li key={`${item.originalId}-${idx}`} className="break-all">
                      · {item.name}（修订 #{item.revision} · 语种{" "}
                      {item.locales.join("、") || "全部"}）
                    </li>
                  ))}
                </ul>
                <div
                  className="flex flex-wrap gap-2"
                  role="group"
                  aria-label="缺失复用内容片段处理方式"
                >
                  <Button
                    type="button"
                    size="xs"
                    variant={
                      snippetFallbackMode === "strict" ? "secondary" : "outline"
                    }
                    aria-pressed={snippetFallbackMode === "strict"}
                    disabled={committing}
                    data-testid="import-new-space-snippet-mode-strict"
                    onClick={() => setSnippetFallbackMode("strict")}
                  >
                    保留引用（需审校员批准）
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={
                      snippetFallbackMode === "inline_expand"
                        ? "secondary"
                        : "outline"
                    }
                    aria-pressed={snippetFallbackMode === "inline_expand"}
                    disabled={committing}
                    data-testid="import-new-space-snippet-mode-inline-expand"
                    onClick={() => setSnippetFallbackMode("inline_expand")}
                  >
                    展开为普通正文
                  </Button>
                </div>
              </div>
            )}

            <ImportWarningsPanel
              warnings={preview.warnings}
              testId="import-new-space-warnings-panel"
            />

            <section
              aria-label="新知识空间信息"
              className="space-y-4 rounded-xl border border-border bg-card p-4"
            >
              <h3 className="text-[13px] font-semibold text-foreground">
                新知识空间名称与访问路径
              </h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="import-new-space-name"
                    className="text-xs font-medium text-foreground"
                  >
                    知识空间名称
                  </label>
                  <Input
                    id="import-new-space-name"
                    data-testid="import-new-space-name-input"
                    value={name}
                    maxLength={200}
                    required
                    disabled={committing}
                    aria-invalid={Boolean(nameError)}
                    onChange={(e) => {
                      setName(e.target.value);
                      setCommitError(null);
                    }}
                  />
                  {nameError && (
                    <p className="text-[11px] text-destructive-surface-foreground">
                      {nameError}
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <label
                    htmlFor="import-new-space-slug"
                    className="text-xs font-medium text-foreground"
                  >
                    访问路径标识（可微调）
                  </label>
                  <Input
                    id="import-new-space-slug"
                    data-testid="import-new-space-slug-input"
                    className="font-mono"
                    value={slug}
                    maxLength={maxContentSlugLength}
                    disabled={committing}
                    aria-invalid={Boolean(slugError)}
                    aria-describedby="import-new-space-slug-help"
                    onChange={(e) => {
                      setSlug(e.target.value);
                      setCommitError(null);
                    }}
                  />
                  <p
                    id="import-new-space-slug-help"
                    className="text-[11px] text-muted-foreground"
                  >
                    {slugError ?? contentSlugHint}
                  </p>
                </div>
              </div>
              {preview.expiresAt && (
                <p className="text-[11px] text-muted-foreground">
                  预检暂存有效期至：
                  {new Date(preview.expiresAt).toLocaleString("zh-CN")}
                </p>
              )}
            </section>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-6 py-3.5">
            <Button
              type="button"
              variant="outline"
              disabled={committing}
              data-testid="import-new-space-back-btn"
              onClick={() => resetToUploadStep(false)}
            >
              <ConsoleIcon name="arrow_back" size={14} />
              <span>上一步</span>
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-muted-foreground">
                导入仅生成草稿，不自动提审或发布
              </span>
              <Button
                type="button"
                variant="outline"
                disabled={committing}
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={!canSubmit}
                data-testid="import-new-space-submit-btn"
              >
                <ConsoleIcon
                  name={committing ? "sync" : "check_circle"}
                  size={14}
                  className={committing ? "animate-spin" : undefined}
                />
                <span>{committing ? "正在提交…" : "确认导入为新知识空间"}</span>
              </Button>
            </div>
          </div>
        </form>
      )}
    </ModalDialog>
  );
};
