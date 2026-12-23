import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  Input,
  Label,
  Switch,
  toast,
} from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import {
  FormField,
  HelpTip,
  ModalDialog,
  StatusBadge,
} from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import {
  contentSlugHint,
  contentSlugPattern,
  maxContentSlugLength,
} from "../../services/contentSlug.ts";
import {
  type AssetService,
  type CoreAssetFolderSummary,
} from "../../services/assetService.ts";
import { type SpaceService } from "../../services/spaceService.ts";
import {
  createTransferIdempotencyKey,
  emitImportCompleted,
  emitOpenTransferDrawer,
  emitTransferJobsChanged,
  validateImportFileSelection,
  type ArchiveImportPreview,
  type Audience,
  type ImportedDocument,
  type NativePackageImportPreview,
  type NativeSnippetFallbackMode,
  type SingleDocumentImportPreview,
  type SpaceImportPreview,
  type TransferJob,
  type TransferService,
} from "../../services/transferService.ts";
import type { SpaceItem, SpaceTreeNodeItem } from "../../types.ts";
import {
  audienceOptions,
  localePattern,
} from "../spaces/SpaceMetadataFields.tsx";
import { ImportFileDropzone } from "./ImportFileDropzone.tsx";
import {
  ImportBlockingErrorsBanner,
  ImportWarningsPanel,
} from "./ImportWarningsPanel.tsx";
import { formatTransferByteSize } from "./transferLabels.ts";
import {
  buildArchiveCommitPayload,
  buildImportParentOptions,
  buildNativeCommitPayload,
  buildSingleCommitPayload,
  flattenImportPreviewTree,
  isArchivePreviewBlocked,
  isImportLocaleValid,
  isImportPreviewExpiredError,
  isImportSlugValid,
  isNativePackagePreviewBlocked,
  normalizeImportAudience,
} from "./importWizardModel.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";

const ROOT_PARENT_VALUE = "__space_root__";
const ROOT_ASSET_FOLDER_VALUE = "__asset_root__";

export interface ImportSpaceWizardModalProps {
  projectId: string;
  spaces: SpaceItem[];
  defaultSpaceId?: string;
  lockSpace?: boolean;
  defaultParentNodeId?: string | null;
  initialTreeNodes?: SpaceTreeNodeItem[];
  demo?: boolean;
  transferService?: TransferService;
  spaceService?: SpaceService;
  assetService?: AssetService;
  fallbackFocusElement?: HTMLElement | null;
  onClose: () => void;
  onSingleImported?: (doc: ImportedDocument) => void;
  onNavigateDocument?: (
    spaceId: string,
    documentId: string,
    locale: string,
  ) => void;
  onArchiveQueued?: (job: TransferJob, spaceId: string) => void;
}

export const ImportSpaceWizardModal: React.FC<ImportSpaceWizardModalProps> = ({
  projectId,
  spaces,
  defaultSpaceId,
  lockSpace = false,
  defaultParentNodeId = null,
  initialTreeNodes,
  demo = false,
  transferService: injectedTransferService,
  spaceService: injectedSpaceService,
  assetService: injectedAssetService,
  fallbackFocusElement = null,
  onClose,
  onSingleImported,
  onNavigateDocument,
  onArchiveQueued,
}) => {
  const consoleServices = useConsoleServices(demo);
  const transferService = useMemo(
    () => injectedTransferService ?? consoleServices.transfer,
    [injectedTransferService, consoleServices],
  );
  const spaceService = useMemo(
    () => injectedSpaceService ?? consoleServices.space,
    [injectedSpaceService, consoleServices],
  );
  const assetService = useMemo(
    () => injectedAssetService ?? consoleServices.asset,
    [injectedAssetService, consoleServices],
  );

  const [step, setStep] = useState<1 | 2 | "done">(1);
  const [targetSpaceId, setTargetSpaceId] = useState<string>(
    defaultSpaceId || spaces[0]?.id || "",
  );
  const activeSpace = useMemo(
    () => spaces.find((s) => s.id === targetSpaceId) ?? spaces[0],
    [spaces, targetSpaceId],
  );

  // Step 1 upload & preview state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SpaceImportPreview | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);

  // Context data (tree nodes + asset folders)
  const [treeNodes, setTreeNodes] = useState<SpaceTreeNodeItem[]>(
    initialTreeNodes ?? [],
  );
  const [loadingTree, setLoadingTree] = useState(false);
  const [assetFolders, setAssetFolders] = useState<CoreAssetFolderSummary[]>(
    [],
  );

  // Step 2 commit form state
  const [parentNodeId, setParentNodeId] = useState<string | null>(
    defaultParentNodeId ?? null,
  );
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [locale, setLocale] = useState<string>(
    activeSpace?.defaultLocale || "zh-CN",
  );
  const [audience, setAudience] = useState<Audience>(() =>
    normalizeImportAudience(activeSpace?.defaultAudience, "Customer"),
  );
  const [assetFolderId, setAssetFolderId] = useState<string | null>(null);
  const [importExternalImages, setImportExternalImages] = useState(true);
  const [snippetFallbackMode, setSnippetFallbackMode] =
    useState<NativeSnippetFallbackMode>("strict");

  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitErrorCode, setCommitErrorCode] = useState<string | null>(null);
  const [previewExpired, setPreviewExpired] = useState(false);
  const [createdDoc, setCreatedDoc] = useState<ImportedDocument | null>(null);

  const commitKeyRef = useRef<string | null>(null);
  const commitAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      previewAbortRef.current?.abort();
      commitAbortRef.current?.abort();
    };
  }, []);

  // Load asset folders once per project
  useEffect(() => {
    const controller = new AbortController();
    void assetService
      .listAssetFolders(projectId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setAssetFolders(res.items ?? []);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAssetFolders([]);
        }
      });
    return () => controller.abort();
  }, [assetService, projectId]);

  // Load Space tree when targetSpaceId changes (or use initialTreeNodes when matching defaultSpaceId)
  useEffect(() => {
    if (!targetSpaceId) return;
    if (initialTreeNodes && targetSpaceId === defaultSpaceId) {
      setTreeNodes(initialTreeNodes);
      return;
    }
    const controller = new AbortController();
    setLoadingTree(true);
    void spaceService
      .getSpaceTree(targetSpaceId, undefined, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setTreeNodes(res.nodes);
          setParentNodeId((prev) =>
            prev && res.nodes.some((n) => n.nodeId === prev) ? prev : null,
          );
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setTreeNodes([]);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingTree(false);
        }
      });
    return () => controller.abort();
  }, [targetSpaceId, defaultSpaceId, initialTreeNodes, spaceService]);

  // Reset idempotency key when commit form inputs change
  useEffect(() => {
    commitKeyRef.current = null;
  }, [
    targetSpaceId,
    parentNodeId,
    title,
    slug,
    locale,
    audience,
    assetFolderId,
    importExternalImages,
    snippetFallbackMode,
    preview,
  ]);

  const parentOptions = useMemo(
    () => buildImportParentOptions(treeNodes),
    [treeNodes],
  );

  const handleSpaceChange = (nextSpaceId: string) => {
    if (nextSpaceId === targetSpaceId) return;
    setTargetSpaceId(nextSpaceId);
    const nextSpace = spaces.find((s) => s.id === nextSpaceId);
    if (nextSpace?.defaultLocale) {
      setLocale(nextSpace.defaultLocale);
    }
    if (nextSpace?.defaultAudience) {
      setAudience(normalizeImportAudience(nextSpace.defaultAudience));
    }
    setParentNodeId(null);
    setPreview(null);
    setStep(1);
    setPreviewError(null);
    setCommitError(null);
    setCommitErrorCode(null);
    setPreviewExpired(false);
    setSnippetFallbackMode("strict");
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
    setSnippetFallbackMode("strict");
    commitKeyRef.current = null;
    if (clearFile) {
      setSelectedFile(null);
    }
  };

  const handleSelectFile = async (file: File) => {
    setSelectedFile(file);
    setPreviewError(null);
    setCommitError(null);
    setPreviewExpired(false);

    if (!targetSpaceId) {
      setPreviewError("请先选择目标知识空间。");
      return;
    }

    const check = validateImportFileSelection(
      { name: file.name, size: file.size },
      "space",
    );
    if (!check.ok) {
      setPreviewError(check.message);
      setPreview(null);
      return;
    }

    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewing(true);

    try {
      const result = await transferService.previewSpaceImport(
        targetSpaceId,
        { file, fileName: file.name },
        createTransferIdempotencyKey("spcimpprev"),
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPreview(result);
      if (result.mode === "single") {
        setTitle(result.suggestedTitle);
        setSlug("");
      }
      if (result.mode === "native_package") {
        setSnippetFallbackMode(
          result.requiresReviewerForSnippets ? "inline_expand" : "strict",
        );
      } else {
        setSnippetFallbackMode("strict");
      }
      if (activeSpace?.defaultLocale) {
        setLocale(activeSpace.defaultLocale);
      }
      if (activeSpace?.defaultAudience) {
        setAudience(normalizeImportAudience(activeSpace.defaultAudience));
      }
      setStep(2);
    } catch (err) {
      if (controller.signal.aborted) return;
      setPreview(null);
      setPreviewError(
        err instanceof Error
          ? err.message
          : "预检解析失败，请检查文件格式与大小后重试。",
      );
    } finally {
      if (!controller.signal.aborted) {
        setPreviewing(false);
      }
    }
  };

  const handleCancelPreview = () => {
    previewAbortRef.current?.abort();
    setPreviewing(false);
    setPreviewError("已取消本次预检上传。");
  };

  const archiveBlocked =
    preview?.mode === "archive"
      ? isArchivePreviewBlocked(preview)
      : preview?.mode === "native_package"
        ? isNativePackagePreviewBlocked(preview)
        : false;

  const canSubmit = useMemo(() => {
    if (!preview || committing || previewExpired) return false;
    if (!targetSpaceId) return false;
    if (preview.mode === "native_package") {
      return (
        preview.state === "ready" &&
        preview.blockingErrors.length === 0 &&
        Boolean(preview.previewJobId)
      );
    }
    if (!isImportLocaleValid(locale)) return false;
    if (preview.mode === "single") {
      if (!selectedFile) return false;
      if (!title.trim() || title.trim().length > 200) return false;
      if (!isImportSlugValid(slug)) return false;
      return true;
    }
    return !archiveBlocked;
  }, [
    preview,
    committing,
    previewExpired,
    targetSpaceId,
    locale,
    selectedFile,
    title,
    slug,
    archiveBlocked,
  ]);

  const handleCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!preview || committing || previewExpired) return;
    if (preview.mode !== "native_package" && !isImportLocaleValid(locale)) {
      setCommitError("请提供合法的目标语言标签（如 zh-CN 或 en-US）。");
      return;
    }
    if (preview.mode === "single") {
      if (!title.trim()) {
        setCommitError("请输入文档标题。");
        return;
      }
      if (!isImportSlugValid(slug)) {
        setCommitError(`Slug 格式无效：${contentSlugHint}`);
        return;
      }
      if (!selectedFile) {
        setCommitError("原始文件引用已丢失，请返回上一步重新选择文件。");
        return;
      }
    } else if (preview.mode === "native_package") {
      if (archiveBlocked || !preview.previewJobId) {
        setCommitError("存在阻断性错误，无法提交当前原生包。");
        return;
      }
    } else if (archiveBlocked || !preview.previewJobId) {
      setCommitError("存在阻断性错误，无法提交当前压缩包。");
      return;
    }

    setCommitError(null);
    setCommitErrorCode(null);
    setPreviewExpired(false);
    setCommitting(true);
    commitKeyRef.current ??= createTransferIdempotencyKey("spcimpcom");
    const controller = new AbortController();
    commitAbortRef.current = controller;

    try {
      const payload =
        preview.mode === "single"
          ? buildSingleCommitPayload({
              file: selectedFile!,
              fileName: selectedFile!.name,
              sourceSha256: preview.sourceSha256,
              title,
              slug,
              locale,
              audience,
              parentNodeId,
              assetFolderId,
              importExternalImages,
            })
          : preview.mode === "native_package"
            ? buildNativeCommitPayload({
                previewJobId: preview.previewJobId!,
                parentNodeId,
                assetFolderId,
                snippetFallbackMode,
              })
            : buildArchiveCommitPayload({
                previewJobId: preview.previewJobId!,
                locale,
                audience,
                parentNodeId,
                assetFolderId,
                importExternalImages,
              });

      const res = await transferService.commitSpaceImport(
        targetSpaceId,
        payload,
        commitKeyRef.current,
        controller.signal,
      );
      if (controller.signal.aborted) return;

      if (res.kind === "single") {
        setCreatedDoc(res.document);
        setStep("done");
        emitImportCompleted({
          projectId,
          spaceId: res.document.spaceId,
          documentId: res.document.documentId,
        });
        toast.success(`已导入新建草稿文档「${res.document.title}」`);
        onSingleImported?.(res.document);
      } else {
        emitTransferJobsChanged({ projectId, job: res.job });
        if (res.job.status === "succeeded") {
          emitImportCompleted({
            projectId,
            spaceId: targetSpaceId,
            jobId: res.job.jobId,
          });
        }
        toast.success("已提交批量导入任务，请在任务抽屉查看进度。");
        onArchiveQueued?.(res.job, targetSpaceId);
        onClose();
        emitOpenTransferDrawer({ projectId, jobId: res.job.jobId });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      const status = (err as { status?: number })?.status;
      if (status && status < 500) {
        commitKeyRef.current = null;
      }
      if (isImportPreviewExpiredError(err)) {
        setPreviewExpired(true);
      }
      setCommitErrorCode((err as { code?: string })?.code ?? null);
      setCommitError(
        err instanceof Error ? err.message : "导入提交失败，请稍后重试。",
      );
    } finally {
      if (!controller.signal.aborted) {
        setCommitting(false);
      }
    }
  };

  return (
    <ModalDialog
      label="导入文档、压缩包或 DocFabric 原生包"
      title={
        step === 1
          ? "导入文档（步骤 1/2：上传与预检）"
          : step === 2
            ? preview?.mode === "archive"
              ? "导入 Markdown 压缩包（步骤 2/2：目录树预览与确认）"
              : preview?.mode === "native_package"
                ? "导入 DocFabric 原生包（步骤 2/2：预检统计与确认）"
                : "导入新建文档（步骤 2/2：校验告警与元数据确认）"
            : "导入完成"
      }
      titleAction={
        <HelpTip
          label="查看导入支持范围"
          side="bottom"
          content="支持单篇 Markdown (.md)、Word (.docx)、Markdown 压缩包 (.zip) 与 DocFabric 原生包 (.dfpkg，含单文档包)；导入后仅生成草稿，不会自动提审或发布。"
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
          data-testid="import-space-step-1"
        >
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overflow-x-hidden px-6 py-5">
            <FormField id="import-space-select" label="目标知识空间" required>
              {(control) => (
                <SelectControl
                  {...control}
                  data-testid="import-space-target-select"
                  value={targetSpaceId}
                  onChange={handleSpaceChange}
                  disabled={lockSpace || previewing || spaces.length === 0}
                  options={spaces.map((s) => ({
                    value: s.id,
                    label: s.name,
                  }))}
                />
              )}
            </FormField>

            <ImportFileDropzone
              accept=".md,.markdown,.docx,.dfpkg,.zip"
              hint="单篇 .md / .docx 上限 20 MB；Markdown 压缩包 .zip 与 DocFabric 原生包 .dfpkg（含单文档包）浏览器单次上传上限 2 GB，可随时取消；最多 10 层目录，文档数受系统配置上限控制（默认 10000 篇），更大包请使用 docfabric CLI 流式同步。"
              selectedFile={selectedFile}
              loading={previewing}
              disabled={!targetSpaceId}
              error={previewError}
              testIdPrefix="import-space-upload"
              onSelectFile={(file) => void handleSelectFile(file)}
              onCancelUpload={handleCancelPreview}
              onClearFile={() => {
                setSelectedFile(null);
                setPreviewError(null);
              }}
            />

            <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5 text-xs text-muted-foreground space-y-1">
              <p className="font-medium text-foreground">导入规则说明</p>
              <p>
                · 单篇文档预检不写入任何数据；压缩包与 DocFabric
                原生包预检后在隔离存储暂存 1 小时，确认后由后台异步导入。
              </p>
              <p>
                · 目录内含同名{" "}
                <code className="font-mono">&lt;目录名&gt;.md</code>、
                <code className="font-mono">index.md</code> 或{" "}
                <code className="font-mono">README.md</code>{" "}
                时，自动折叠为「带子文档的目录文档节点」。
              </p>
            </div>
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
          data-testid="import-space-step-2"
        >
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overflow-x-hidden px-6 py-5">
            {commitError && (
              <Alert
                variant="destructive"
                role="alert"
                data-testid="import-space-commit-error"
              >
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="space-y-2 text-xs">
                  <p className="break-words">{commitError}</p>
                  {commitErrorCode === "SNIPPET_APPROVAL_FORBIDDEN" &&
                    preview.mode === "native_package" && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={committing}
                        data-testid="import-native-snippet-retry-btn"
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
                      data-testid="import-space-reupload-btn"
                      onClick={() => resetToUploadStep(true)}
                    >
                      <ConsoleIcon name="file_upload" size={13} />
                      <span>重新上传文件</span>
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            )}

            {preview.mode === "single" ? (
              <SinglePreviewSummary preview={preview} />
            ) : preview.mode === "archive" ? (
              <ArchivePreviewSection preview={preview} />
            ) : preview.mode === "native_package" ? (
              <NativePreviewSection
                preview={preview}
                snippetFallbackMode={snippetFallbackMode}
                onSnippetFallbackChange={setSnippetFallbackMode}
                disabled={committing}
              />
            ) : null}

            {/* 公共元数据与落盘选项 */}
            <section
              aria-label="导入目标位置与元数据"
              className="space-y-4 rounded-xl border border-border bg-card p-4"
            >
              <h3 className="text-[13px] font-semibold text-foreground">
                目标位置与新建参数
              </h3>

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  id="import-commit-space"
                  label="目标知识空间"
                  required
                >
                  {(control) => (
                    <SelectControl
                      {...control}
                      data-testid="import-commit-space-select"
                      value={targetSpaceId}
                      onChange={handleSpaceChange}
                      disabled={lockSpace || committing}
                      options={spaces.map((s) => ({
                        value: s.id,
                        label: s.name,
                      }))}
                    />
                  )}
                </FormField>

                <FormField
                  id="import-commit-parent"
                  label="目标父节点"
                  description="新建文档或压缩包第一级节点将置于此处。"
                >
                  {(control) => (
                    <SelectControl
                      {...control}
                      data-testid="import-commit-parent-select"
                      value={parentNodeId ?? ROOT_PARENT_VALUE}
                      onChange={(v) =>
                        setParentNodeId(v === ROOT_PARENT_VALUE ? null : v)
                      }
                      disabled={committing || loadingTree}
                      options={[
                        { value: ROOT_PARENT_VALUE, label: "空间根目录" },
                        ...parentOptions.map((opt) => ({
                          value: opt.nodeId,
                          label: `${"　".repeat(Math.max(0, opt.depth - 1))}${opt.depth > 1 ? "└ " : ""}${opt.kind === "folder" ? "[文件夹] " : "[文档] "}${opt.label}`,
                        })),
                      ]}
                    />
                  )}
                </FormField>
              </div>

              {preview.mode === "single" && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField id="import-commit-title" label="文档标题" required>
                    {(control) => (
                      <Input
                        {...control}
                        data-testid="import-commit-title-input"
                        required
                        maxLength={200}
                        disabled={committing}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                      />
                    )}
                  </FormField>

                  <FormField
                    id="import-commit-slug"
                    label="文档 Slug（可选）"
                    description={contentSlugHint}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        data-testid="import-commit-slug-input"
                        value={slug}
                        pattern={contentSlugPattern}
                        maxLength={maxContentSlugLength}
                        placeholder="留空时根据标题自动生成"
                        disabled={committing}
                        onChange={(e) => setSlug(e.target.value)}
                      />
                    )}
                  </FormField>
                </div>
              )}

              {preview.mode !== "native_package" && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField
                    id="import-commit-locale"
                    label="目标语言"
                    required
                  >
                    {(control) => (
                      <Input
                        {...control}
                        data-testid="import-commit-locale-input"
                        required
                        pattern={localePattern}
                        disabled={committing}
                        value={locale}
                        placeholder="例如 zh-CN"
                        onChange={(e) => setLocale(e.target.value)}
                      />
                    )}
                  </FormField>

                  <FormField
                    id="import-commit-audience"
                    label="受众分类"
                    required
                  >
                    {(control) => (
                      <SelectControl
                        {...control}
                        data-testid="import-commit-audience-select"
                        value={audience}
                        onChange={(v) => setAudience(v as Audience)}
                        disabled={committing}
                        options={audienceOptions.map((opt) => ({
                          value: opt.value,
                          label: opt.label,
                        }))}
                      />
                    )}
                  </FormField>
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  id="import-commit-asset-folder"
                  label="目标素材目录（可选）"
                  description="导入的图片将上传并在项目内按内容自动去重复用。"
                >
                  {(control) => (
                    <SelectControl
                      {...control}
                      data-testid="import-commit-asset-folder-select"
                      value={assetFolderId ?? ROOT_ASSET_FOLDER_VALUE}
                      onChange={(v) =>
                        setAssetFolderId(
                          v === ROOT_ASSET_FOLDER_VALUE ? null : v,
                        )
                      }
                      disabled={committing}
                      options={[
                        {
                          value: ROOT_ASSET_FOLDER_VALUE,
                          label: "项目素材库根目录",
                        },
                        ...assetFolders.map((f) => ({
                          value: f.assetFolderId,
                          label: f.name,
                        })),
                      ]}
                    />
                  )}
                </FormField>

                {preview.mode !== "native_package" && (
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3.5 py-2.5">
                    <div className="min-w-0 space-y-0.5">
                      <Label
                        htmlFor="import-external-images-switch"
                        className="cursor-pointer text-[13px] font-medium"
                      >
                        自动转存外链图片到素材库
                      </Label>
                      <p className="text-[11px] text-muted-foreground">
                        默认开启；关闭或抓取失败时安全降级为超链接，不阻断导入。
                      </p>
                    </div>
                    <Switch
                      id="import-external-images-switch"
                      data-testid="import-commit-external-images-switch"
                      checked={importExternalImages}
                      disabled={committing}
                      onCheckedChange={setImportExternalImages}
                    />
                  </div>
                )}
              </div>
            </section>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-6 py-3.5">
            <Button
              type="button"
              variant="outline"
              disabled={committing}
              data-testid="import-space-back-btn"
              onClick={() => resetToUploadStep(false)}
            >
              <ConsoleIcon name="arrow_back" size={14} />
              <span>上一步</span>
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-muted-foreground">
                导入只创建草稿，不自动提审或发布
              </span>
              <Button
                type="submit"
                disabled={!canSubmit}
                data-testid="import-space-submit-btn"
              >
                <ConsoleIcon
                  name={committing ? "sync" : "check_circle"}
                  size={14}
                  className={committing ? "animate-spin" : undefined}
                />
                <span>
                  {committing
                    ? "正在导入…"
                    : preview.mode === "archive"
                      ? "确认并启动批量导入"
                      : preview.mode === "native_package"
                        ? preview.kind === "document"
                          ? "确认导入原生包文档"
                          : "确认并启动原生包导入"
                        : "确认创建草稿文档"}
                </span>
              </Button>
            </div>
          </div>
        </form>
      )}

      {step === "done" && createdDoc && (
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          data-testid="import-space-done"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-6 py-5">
            <Alert role="status" className="border-success/40 bg-success/10">
              <ConsoleIcon
                name="check_circle"
                size={16}
                className="text-success"
              />
              <AlertDescription className="space-y-1 text-xs">
                <p className="text-sm font-semibold text-foreground">
                  已创建草稿文档「{createdDoc.title}」
                </p>
                <p className="text-muted-foreground">
                  语言：{createdDoc.locale} · Slug：
                  <span className="font-mono">{createdDoc.slug}</span> ·
                  目录树已自动刷新。
                </p>
              </AlertDescription>
            </Alert>

            <ImportWarningsPanel
              warnings={createdDoc.warnings}
              testId="import-space-done-warnings"
            />
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/20 px-6 py-3.5">
            <Button
              type="button"
              variant="outline"
              onClick={() => resetToUploadStep(true)}
            >
              继续导入下一篇
            </Button>
            <Button type="button" variant="secondary" onClick={onClose}>
              留在此页
            </Button>
            {onNavigateDocument && (
              <Button
                type="button"
                variant="default"
                data-testid="import-space-jump-doc-btn"
                onClick={() => {
                  onClose();
                  onNavigateDocument(
                    createdDoc.spaceId,
                    createdDoc.documentId,
                    createdDoc.locale,
                  );
                }}
              >
                <ConsoleIcon name="open_in_new" size={14} />
                <span>打开新建文档</span>
              </Button>
            )}
          </div>
        </div>
      )}
    </ModalDialog>
  );
};

function NativePreviewSection({
  preview,
  snippetFallbackMode,
  onSnippetFallbackChange,
  disabled,
}: {
  preview: NativePackageImportPreview;
  snippetFallbackMode: NativeSnippetFallbackMode;
  onSnippetFallbackChange: (mode: NativeSnippetFallbackMode) => void;
  disabled: boolean;
}) {
  const blocked = isNativePackagePreviewBlocked(preview);
  return (
    <div className="space-y-4" data-testid="import-native-preview">
      <ImportBlockingErrorsBanner
        errors={preview.blockingErrors}
        testId="import-native-blocking-errors"
      />

      <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" className="text-[11px]">
            DocFabric 原生包 (.dfpkg)
          </Badge>
          <span className="font-semibold text-foreground">
            {preview.kind === "document"
              ? "单文档原生包（兼容新建草稿文档）"
              : "知识空间原生包"}
          </span>
          <span className="text-muted-foreground">
            内容范围：
            {preview.scope === "full"
              ? "完整知识空间"
              : preview.scope === "subtree"
                ? "子树"
                : "单文档"}{" "}
            · 内容版本：
            {preview.contentMode === "approved" ? "已批准版本" : "当前草稿"}
          </span>
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          大小 {formatTransferByteSize(preview.byteSize)} · 内容摘要{" "}
          {preview.sourceSha256.slice(0, 12)}…
        </p>
      </div>

      {preview.spaceSummary && (
        <div
          className="rounded-xl border border-border bg-card p-3.5 text-xs"
          data-testid="import-native-space-summary"
        >
          <h3 className="mb-2 text-[13px] font-semibold text-foreground">
            包内知识空间信息
          </h3>
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <span className="text-muted-foreground">名称：</span>
              <span className="font-medium text-foreground">
                {preview.spaceSummary.name}
              </span>
            </div>
            <div>
              <span className="text-muted-foreground">路径标识：</span>
              <span className="font-mono text-foreground">
                {preview.spaceSummary.requestedSlug}
              </span>
              {preview.spaceSummary.resolvedSlug !==
                preview.spaceSummary.requestedSlug && (
                <span className="ml-1 text-warning-surface-foreground">
                  → {preview.spaceSummary.resolvedSlug}
                </span>
              )}
            </div>
            <div>
              <span className="text-muted-foreground">默认受众：</span>
              <span className="text-foreground">
                {preview.spaceSummary.defaultAudience}
              </span>
            </div>
            <div>
              <span className="text-muted-foreground">默认语种：</span>
              <span className="text-foreground">
                {preview.spaceSummary.defaultLocale ?? "跟随目标"}
              </span>
            </div>
          </div>
        </div>
      )}

      <div className="grid gap-2.5 sm:grid-cols-4">
        <div className="rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
          <div className="text-muted-foreground">待建文档</div>
          <div className="mt-0.5 text-base font-semibold text-foreground">
            {preview.documentCount} 篇
          </div>
          {((preview.fileCount ?? 0) > 0 || (preview.boardCount ?? 0) > 0) && (
            <div
              className="mt-0.5 text-[11px] text-muted-foreground"
              data-testid="import-native-non-kdoc-counts"
            >
              {[
                (preview.fileCount ?? 0) > 0
                  ? `${preview.fileCount} 个文件`
                  : "",
                (preview.boardCount ?? 0) > 0
                  ? `${preview.boardCount} 个画板`
                  : "",
              ]
                .filter(Boolean)
                .join("、")}
            </div>
          )}
        </div>
        <div className="rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
          <div className="text-muted-foreground">语种变体</div>
          <div className="mt-0.5 text-base font-semibold text-foreground">
            {preview.variantCount} 个
          </div>
        </div>
        <div className="rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
          <div className="text-muted-foreground">待建文件夹</div>
          <div className="mt-0.5 text-base font-semibold text-foreground">
            {preview.folderCount} 个
          </div>
        </div>
        <div className="rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
          <div className="text-muted-foreground">包内语种</div>
          <div className="mt-0.5 text-xs font-medium text-foreground">
            {preview.locales.join("、") || "全部"}
          </div>
        </div>
      </div>

      <div
        className="grid gap-2.5 rounded-xl border border-border bg-card p-3.5 text-xs sm:grid-cols-3"
        data-testid="import-native-resources"
      >
        <div>
          <div className="text-muted-foreground">素材处理</div>
          <div className="mt-0.5 font-medium text-foreground">
            复用 {preview.resources.assetsReused} · 新建{" "}
            {preview.resources.assetsCreated}
          </div>
        </div>
        <div>
          <div className="text-muted-foreground">画板处理</div>
          <div className="mt-0.5 font-medium text-foreground">
            复用 {preview.resources.drawingsReused} · 新建{" "}
            {preview.resources.drawingsCreated}
          </div>
        </div>
        <div>
          <div className="text-muted-foreground">复用内容片段处理</div>
          <div className="mt-0.5 font-medium text-foreground">
            复用 {preview.resources.snippetsReused} · 新建{" "}
            {preview.resources.snippetsCreated}
          </div>
        </div>
      </div>

      {preview.slugAdjustments.length > 0 && (
        <div
          className="rounded-xl border border-warning-border/70 bg-warning-surface/35 px-3.5 py-2.5 text-xs"
          data-testid="import-native-slug-adjustments"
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
          data-testid="import-native-missing-snippets"
        >
          <div className="space-y-1">
            <p className="font-medium text-foreground">
              包含 {preview.missingSnippets.length} 项目标环境缺失的复用内容片段
            </p>
            <ul className="space-y-1 text-[11px] text-muted-foreground">
              {preview.missingSnippets.map((item, idx) => (
                <li key={`${item.originalId}-${idx}`} className="break-all">
                  · {item.name}（修订 #{item.revision} · 语种{" "}
                  {item.locales.join("、") || "全部"}）
                </li>
              ))}
            </ul>
          </div>
          {preview.requiresReviewerForSnippets && (
            <Alert variant="warning" role="status">
              <ConsoleIcon name="warning" size={15} />
              <AlertDescription className="text-xs">
                当前角色无权批准缺失的复用内容片段；可选择「展开为普通正文」继续导入，或取消后请审校员/管理员处理。
              </AlertDescription>
            </Alert>
          )}
          <div
            className="space-y-2"
            role="group"
            aria-label="缺失复用内容片段处理方式"
          >
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="xs"
                variant={
                  snippetFallbackMode === "strict" ? "secondary" : "outline"
                }
                aria-pressed={snippetFallbackMode === "strict"}
                disabled={disabled}
                data-testid="import-native-snippet-mode-strict"
                onClick={() => onSnippetFallbackChange("strict")}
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
                disabled={disabled}
                data-testid="import-native-snippet-mode-inline-expand"
                onClick={() => onSnippetFallbackChange("inline_expand")}
              >
                展开为普通正文
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {snippetFallbackMode === "inline_expand"
                ? "缺失片段将展开为普通正文块，保证导入后可直接编辑。"
                : "保留复用内容引用；若当前角色无批准权限，提交时将被拒绝并提示切换。"}
            </p>
          </div>
        </div>
      )}

      {!blocked && preview.expiresAt && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
          <span>
            预检编号：
            <code className="font-mono">{preview.previewJobId}</code>
          </span>
          <span>
            暂存有效期至：{new Date(preview.expiresAt).toLocaleString("zh-CN")}
          </span>
        </div>
      )}

      <ImportWarningsPanel
        warnings={preview.warnings}
        testId="import-native-warnings-panel"
      />
    </div>
  );
}

function SinglePreviewSummary({
  preview,
}: {
  preview: SingleDocumentImportPreview;
}) {
  return (
    <div className="space-y-3" data-testid="import-single-preview">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3.5 py-2.5 text-xs">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" className="text-[11px]">
              {preview.format === "docx" ? "Word (.docx)" : "Markdown (.md)"}
            </Badge>
            <span className="font-semibold text-foreground break-words">
              建议标题：{preview.suggestedTitle}
            </span>
          </div>
          <p className="font-mono text-[11px] text-muted-foreground">
            大小 {formatTransferByteSize(preview.byteSize)} · 内容摘要{" "}
            {preview.sourceSha256.slice(0, 12)}…
          </p>
        </div>
      </div>

      <ImportWarningsPanel
        warnings={preview.warnings}
        images={preview.images}
        testId="import-single-preview-panel"
      />
    </div>
  );
}

function ArchivePreviewSection({ preview }: { preview: ArchiveImportPreview }) {
  const flatRows = useMemo(
    () => flattenImportPreviewTree(preview.tree),
    [preview.tree],
  );
  const blocked = isArchivePreviewBlocked(preview);

  return (
    <div className="space-y-4" data-testid="import-archive-preview">
      <ImportBlockingErrorsBanner errors={preview.blockingErrors} />

      {/* 汇总统计条 */}
      <div className="grid gap-2.5 sm:grid-cols-4">
        <div className="rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
          <div className="text-muted-foreground">待建文档</div>
          <div className="mt-0.5 text-base font-semibold text-foreground">
            {preview.documentCount} 篇
          </div>
        </div>
        <div className="rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
          <div className="text-muted-foreground">目录文件夹</div>
          <div className="mt-0.5 text-base font-semibold text-foreground">
            {preview.folderCount} 个
          </div>
        </div>
        <div className="rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
          <div className="text-muted-foreground">引用图片</div>
          <div className="mt-0.5 text-base font-semibold text-foreground">
            {preview.imageCount} 张
          </div>
        </div>
        <div className="rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
          <div className="text-muted-foreground">同包内链解析</div>
          <div
            className="mt-0.5 text-xs font-medium text-foreground"
            data-testid="import-archive-link-stats"
          >
            可重写 {preview.linkStats.resolved} / 相对{" "}
            {preview.linkStats.relativeTotal}
            {preview.linkStats.unresolved > 0 && (
              <span className="ml-1 text-warning-surface-foreground">
                （未解析 {preview.linkStats.unresolved}）
              </span>
            )}
          </div>
        </div>
      </div>

      {!blocked && preview.expiresAt && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
          <span>
            暂存预检 ID：
            <code className="font-mono">{preview.previewJobId}</code>
          </span>
          <span>
            暂存有效期至：{new Date(preview.expiresAt).toLocaleString("zh-CN")}
          </span>
        </div>
      )}

      {/* 待建树预览 */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-foreground">
            待建空间目录树预览
          </h3>
          <span className="text-[11px] text-muted-foreground">
            共 {flatRows.length} 个节点 · 最大深度不超过 10 层
          </span>
        </div>

        {flatRows.length === 0 ? (
          <div
            data-testid="import-archive-empty-tree"
            className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground"
          >
            未在压缩包中检测到可导入的 Markdown 文档或目录节点。
          </div>
        ) : (
          <div
            className="max-h-64 overflow-y-auto overflow-x-hidden rounded-xl border border-border bg-muted/15 p-2"
            tabIndex={0}
            role="group"
            aria-label="待导入目录树预览滚动区"
          >
            <ul
              role="tree"
              aria-label="待导入目录树预览"
              className="space-y-1"
              data-testid="import-archive-tree"
            >
              {flatRows.map(({ node, depth, hasChildren }) => {
                const isFolder = node.kind === "folder";
                const indentPx = Math.min(depth - 1, 6) * 14;
                return (
                  <li
                    key={node.path}
                    role="treeitem"
                    aria-level={depth}
                    aria-expanded={hasChildren ? true : undefined}
                    data-testid={`import-tree-node-${node.path}`}
                    style={{ paddingLeft: `${indentPx + 8}px` }}
                    className={cn(
                      "flex flex-wrap items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs",
                      node.directoryFolded
                        ? "border border-primary/30 bg-accent/35"
                        : "hover:bg-muted/40",
                    )}
                  >
                    <ConsoleIcon
                      name={isFolder ? "folder" : "article"}
                      size={14}
                      className={
                        isFolder ? "text-primary" : "text-muted-foreground"
                      }
                    />
                    <span className="min-w-0 font-medium text-foreground break-words">
                      {node.title}
                    </span>
                    {node.directoryFolded && (
                      <StatusBadge
                        tone="accent"
                        className="px-1.5 py-0 text-[10px]"
                        data-testid={`import-tree-folded-${node.path}`}
                      >
                        目录文档折叠
                      </StatusBadge>
                    )}
                    <span className="min-w-0 truncate font-mono text-[10px] text-muted-foreground">
                      {node.entryPath ?? node.path}
                    </span>
                    <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground">
                      L{depth} · {node.documentCount} 篇 ·{" "}
                      {formatTransferByteSize(node.byteSize)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      <ImportWarningsPanel
        warnings={preview.warnings}
        testId="import-archive-warnings-panel"
      />
    </div>
  );
}
