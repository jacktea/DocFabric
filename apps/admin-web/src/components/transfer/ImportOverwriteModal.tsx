import React, { useEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@jacktea/kdoc-tiptap";
import type { KDocDocument } from "@jacktea/kdoc-tiptap";
import type {
  KdocPreviewHost,
  KdocPreviewHostRef,
} from "@jacktea/kdoc-editor/core";
import { KdocDiffView } from "@jacktea/kdoc-diff";
import "@jacktea/kdoc-diff/styles.css";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  Checkbox,
  Label,
  Switch,
  toast,
} from "@docfabric/ui";
import { FormField, HelpTip, ModalDialog } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { ContentConflictDialog } from "../editor/ContentConflictDialog.tsx";
import type { ConflictMergeOutput } from "../../editor/conflictMerge.ts";
import {
  EditorError,
  type EditorService,
  type SaveDraft,
  type WorkingCopy,
} from "../../services/editorService.ts";
import {
  type AssetService,
  type CoreAssetFolderSummary,
} from "../../services/assetService.ts";
import {
  createTransferIdempotencyKey,
  validateImportFileSelection,
  type ConflictContext,
  type DocumentImportApplyResult,
  type DocumentImportPreview,
  type NativeSnippetFallbackMode,
  type TransferService,
} from "../../services/transferService.ts";
import { ImportFileDropzone } from "./ImportFileDropzone.tsx";
import { ImportWarningsPanel } from "./ImportWarningsPanel.tsx";
import { formatTransferByteSize } from "./transferLabels.ts";
import {
  hasUnresolvedImportImages,
  isDocumentConflictError,
  resolvePreviewImageAssets,
} from "./importWizardModel.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";

const ROOT_ASSET_FOLDER_VALUE = "__asset_root__";

function kdocBlocksOf(body: unknown): JSONContent[] | null {
  const res = kdocToTiptap(body);
  if (!res.ok) return null;
  return (res.value.content ?? []) as JSONContent[];
}

export interface ImportOverwriteModalProps {
  projectId: string;
  documentId: string;
  documentTitle: string;
  locale: string;
  currentDraft: SaveDraft;
  dirty?: boolean;
  demo?: boolean;
  transferService?: TransferService;
  editorService?: EditorService;
  assetService?: AssetService;
  previewHost?: KdocPreviewHost | KdocPreviewHostRef | null;
  fallbackFocusElement?: HTMLElement | null;
  onClose: () => void;
  onApplied: (result: DocumentImportApplyResult, newEtag: string) => void;
  onApplyMergedToEditor?: (payload: {
    body: KDocDocument;
    serverDraft: WorkingCopy;
    serverEtag: string;
  }) => void;
  onReloadServerDraft: () => void;
}

export const ImportOverwriteModal: React.FC<ImportOverwriteModalProps> = ({
  projectId,
  documentId,
  documentTitle,
  locale,
  currentDraft,
  dirty = false,
  demo = false,
  transferService: injectedTransferService,
  editorService: injectedEditorService,
  assetService: injectedAssetService,
  previewHost,
  fallbackFocusElement = null,
  onClose,
  onApplied,
  onApplyMergedToEditor,
  onReloadServerDraft,
}) => {
  const consoleServices = useConsoleServices(demo);
  const transferService = useMemo(
    () => injectedTransferService ?? consoleServices.transfer,
    [injectedTransferService, consoleServices],
  );
  const editorService = useMemo(
    () => injectedEditorService ?? consoleServices.editor,
    [injectedEditorService, consoleServices],
  );
  const assetService = useMemo(
    () => injectedAssetService ?? consoleServices.asset,
    [injectedAssetService, consoleServices],
  );

  const [step, setStep] = useState<1 | 2>(1);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [preview, setPreview] = useState<DocumentImportPreview | null>(null);
  const [previewEtag, setPreviewEtag] = useState<string>("");
  const [selectedLocales, setSelectedLocales] = useState<string[]>([]);
  const [previewLocale, setPreviewLocale] = useState<string>(locale);
  const [snippetFallbackMode, setSnippetFallbackMode] =
    useState<NativeSnippetFallbackMode>("strict");

  const [assetFolders, setAssetFolders] = useState<CoreAssetFolderSummary[]>(
    [],
  );
  const [assetFolderId, setAssetFolderId] = useState<string | null>(null);
  const [importExternalImages, setImportExternalImages] = useState(true);

  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applyErrorCode, setApplyErrorCode] = useState<string | null>(null);
  const [conflictState, setConflictState] = useState<{
    message: string;
    context?: ConflictContext;
  } | null>(null);

  const previewAbortRef = useRef<AbortController | null>(null);
  const applyAbortRef = useRef<AbortController | null>(null);
  const applyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      previewAbortRef.current?.abort();
      applyAbortRef.current?.abort();
    };
  }, []);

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

  useEffect(() => {
    applyKeyRef.current = null;
  }, [
    assetFolderId,
    importExternalImages,
    preview,
    previewEtag,
    selectedLocales,
    snippetFallbackMode,
  ]);

  const currentBlocks = useMemo(
    () => kdocBlocksOf(currentDraft.body),
    [currentDraft.body],
  );
  const nativeVariants = useMemo(
    () =>
      preview?.format === "native_package"
        ? (preview.nativeVariants ?? [])
        : [],
    [preview],
  );
  const activeVariant = useMemo(
    () =>
      nativeVariants.find((variant) => variant.locale === previewLocale) ??
      nativeVariants[0] ??
      null,
    [nativeVariants, previewLocale],
  );
  const previewBlocks = useMemo(() => {
    if (!preview) return null;
    if (preview.format === "native_package" && activeVariant) {
      return kdocBlocksOf(activeVariant.body);
    }
    return kdocBlocksOf(
      resolvePreviewImageAssets(preview.body, preview.images),
    );
  }, [preview, activeVariant]);

  const handleSelectFile = async (file: File) => {
    setSelectedFile(file);
    setPreviewError(null);
    setApplyError(null);
    setApplyErrorCode(null);
    setConflictState(null);
    setSelectedLocales([]);
    setPreviewLocale(locale);
    setSnippetFallbackMode("strict");

    const check = validateImportFileSelection(
      { name: file.name, size: file.size },
      "document",
    );
    if (!check.ok) {
      setPreviewError(check.message);
      setPreview(null);
      setPreviewEtag("");
      return;
    }

    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewing(true);

    try {
      const res = await transferService.previewDocumentImport(
        documentId,
        locale,
        { file, fileName: file.name },
        createTransferIdempotencyKey("docimpprev"),
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPreview(res.preview);
      setPreviewEtag(res.etag);
      if (
        res.preview.format === "native_package" &&
        res.preview.nativeVariants?.length
      ) {
        const current = res.preview.nativeVariants.find(
          (variant) => variant.locale.toLowerCase() === locale.toLowerCase(),
        );
        setSelectedLocales([(current ?? res.preview.nativeVariants[0]).locale]);
        setPreviewLocale((current ?? res.preview.nativeVariants[0]).locale);
        setSnippetFallbackMode(
          res.preview.requiresReviewerForSnippets ? "inline_expand" : "strict",
        );
      } else {
        setSelectedLocales([]);
        setPreviewLocale(locale);
        setSnippetFallbackMode("strict");
      }
      setStep(2);
    } catch (err) {
      if (controller.signal.aborted) return;
      setPreview(null);
      setPreviewEtag("");
      setPreviewError(
        err instanceof Error
          ? err.message
          : "预检失败，请检查文件格式与权限后重试。",
      );
    } finally {
      if (!controller.signal.aborted) {
        setPreviewing(false);
      }
    }
  };

  const executeApply = async (
    ifMatchTag: string,
    fallbackOverride?: NativeSnippetFallbackMode,
  ) => {
    if (!preview || !selectedFile || applying) return;
    const isNative = preview.format === "native_package";
    if (isNative && selectedLocales.length === 0) {
      setApplyError("请至少勾选一个要覆盖或新增的语种。");
      setApplyErrorCode(null);
      return;
    }
    setApplying(true);
    setApplyError(null);
    setApplyErrorCode(null);
    const key =
      applyKeyRef.current ?? createTransferIdempotencyKey("docimpapp");
    applyKeyRef.current = key;
    const controller = new AbortController();
    applyAbortRef.current = controller;

    try {
      const res = await transferService.applyDocumentImport(
        documentId,
        locale,
        {
          file: selectedFile,
          fileName: selectedFile.name,
          sourceSha256: preview.sourceSha256,
          assetFolderId,
          importExternalImages,
          ...(isNative
            ? {
                selectedLocales,
                snippetFallbackMode: fallbackOverride ?? snippetFallbackMode,
              }
            : {}),
        },
        ifMatchTag,
        key,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setConflictState(null);
      toast.success(
        isNative
          ? `已应用原生包内容到所选语种（${res.result.appliedLocales?.join("、") || selectedLocales.join("、")}），未创建修订。`
          : "已应用导入内容覆盖当前草稿（未创建修订）。",
      );
      onApplied(res.result, res.etag);
    } catch (err) {
      if (controller.signal.aborted) return;
      const status = (err as { status?: number })?.status;
      const code = (err as { code?: string })?.code ?? null;
      if (status && status < 500) {
        applyKeyRef.current = null;
      }
      if (isDocumentConflictError(err)) {
        const conflict = (err as { conflict?: ConflictContext }).conflict;
        setConflictState({
          message:
            err instanceof Error
              ? err.message
              : "当前草稿已被他人更新（412 并发冲突），已保留本地与导入内容。",
          context: conflict,
        });
        return;
      }
      setApplyErrorCode(code);
      setApplyError(
        err instanceof Error ? err.message : "应用导入覆盖失败，请稍后重试。",
      );
    } finally {
      if (!controller.signal.aborted) {
        setApplying(false);
      }
    }
  };

  // 412 冲突发生时接入共享 ContentConflictDialog，保留本地编辑与导入预览状态；
  // 普通单篇导入且无未上传占位图片时启用两方逐块合并。
  if (conflictState) {
    const server = conflictState.context?.latestWorkingCopy;
    const latestETag = conflictState.context?.latestETag ?? "";
    const serverBlocks = server ? kdocBlocksOf(server.body) : null;
    const sameBasis = Boolean(
      conflictState.context &&
      conflictState.context.comparable &&
      server?.approvedRevision ===
        (currentDraft.expectedApprovedRevision ?? null),
    );
    const isNativeConflict = preview?.format === "native_package";
    const unresolvedImages = hasUnresolvedImportImages(preview?.images);
    const resolvedImportBody =
      preview && !isNativeConflict
        ? resolvePreviewImageAssets(preview.body, preview.images)
        : null;
    const canTwoWayMerge = Boolean(
      preview &&
      !isNativeConflict &&
      !unresolvedImages &&
      resolvedImportBody &&
      server &&
      latestETag &&
      sameBasis,
    );
    const mergeUnavailableReason = isNativeConflict
      ? "原生包导入包含多语种/关联资源，不支持逐块合并；请核对后决定是否整包覆盖。"
      : unresolvedImages
        ? "当前导入包含尚未入库的新图片占位符，不支持直接逐块合并；请核对后决定是否整篇覆盖。"
        : undefined;
    const localPayload = JSON.stringify(
      {
        documentId,
        locale,
        currentDraft,
        importedPreviewBody: preview?.body ?? null,
      },
      null,
      2,
    );

    const handleSaveMergedImport = async (output: ConflictMergeOutput) => {
      if (!server || !latestETag || !preview || applying) return;
      setApplying(true);
      try {
        const saved = await editorService.save(
          documentId,
          locale,
          {
            title: server.title,
            audience: server.audience,
            body: output.body as SaveDraft["body"],
            expectedApprovedRevision: server.approvedRevision,
          },
          latestETag,
        );
        setConflictState(null);
        toast.success("已保存导入合并结果到当前草稿（未创建修订）。");
        onApplied(
          {
            workingCopy: saved.value,
            warnings: preview.warnings ?? [],
            revisionCreated: false,
          },
          saved.etag,
        );
      } catch (err) {
        const status =
          err instanceof EditorError
            ? err.status
            : (err as { status?: number })?.status;
        if (status === 409 || status === 412) {
          let nextContext = (err as { conflict?: ConflictContext }).conflict;
          if (!nextContext) {
            try {
              const latest = await editorService.load(
                documentId,
                locale,
                projectId,
              );
              nextContext = {
                documentId,
                locale,
                expectedApprovedRevision:
                  currentDraft.expectedApprovedRevision ?? null,
                latestWorkingCopy: latest.draft.value,
                latestETag: latest.draft.etag,
                approvedBase: latest.approvedRevisionSnapshot ?? null,
                comparable:
                  latest.draft.value.approvedRevision ===
                  (currentDraft.expectedApprovedRevision ?? null),
              };
            } catch {
              nextContext = conflictState.context;
            }
          }
          setConflictState({
            message:
              "服务器草稿在合并期间再次更新，已刷新最新草稿，请重新核对合并。",
            context: nextContext,
          });
          toast.warning("服务器草稿在合并期间再次更新，已刷新最新草稿。");
          return;
        }
        setConflictState({
          message:
            err instanceof Error
              ? err.message
              : "保存合并结果失败，请稍后重试。",
          context: conflictState.context,
        });
      } finally {
        setApplying(false);
      }
    };

    return (
      <ContentConflictDialog
        open
        title={
          canTwoWayMerge
            ? "导入覆盖发生并发冲突（412），可逐块合并"
            : "覆盖草稿发生并发冲突（412），本地与预览内容已保留"
        }
        description="您预检期间服务器草稿已被其他会话保存。已保留本地未保存编辑及本次导入预览；请对比服务器最新草稿后再决定。"
        basisBadgeText={
          <>
            文档 {documentTitle} · 语言 {locale} · 当前批准基准：
            {currentDraft.expectedApprovedRevision ?? "无"} · 服务器批准基准：
            {server ? (server.approvedRevision ?? "无") : "待读取"}
          </>
        }
        statusMessage={conflictState.message}
        hasServerData={Boolean(server)}
        sameBasis={sameBasis}
        loadError={
          !server
            ? "未获取到服务器最新草稿快照，请复制本地内容或返回编辑器核对。"
            : undefined
        }
        localCard={{
          title: currentDraft.title || documentTitle,
          subtitle: dirty
            ? `导入预览（${selectedFile?.name ?? "待应用"}）· 编辑器原有未保存输入已保留`
            : `导入预览（${selectedFile?.name ?? "待应用"}）`,
          badge: "待应用导入",
        }}
        serverCard={{
          title: server?.title ?? documentTitle,
          subtitle: server
            ? `服务器最新已保存草稿 · ${latestETag || server.workingCopyVersion}`
            : "",
          badge: "已持久化",
        }}
        localSideLabel="待应用导入预览"
        serverSideLabel="服务器最新草稿"
        localBlocks={previewBlocks ?? currentBlocks}
        serverBlocks={serverBlocks}
        baseBody={null}
        localBody={canTwoWayMerge ? resolvedImportBody : null}
        serverBody={canTwoWayMerge ? server?.body : null}
        mergeUnavailableReason={mergeUnavailableReason}
        localCopyPayload={localPayload}
        previewHost={previewHost}
        busy={applying}
        canOverwrite={Boolean(latestETag) && sameBasis}
        warningNote="点击「返回编辑器（保留本地内容）」不会丢失编辑器当前草稿；仅当您点击「重新加载服务器草稿」时才会放弃本地未保存更改。"
        onClose={() => {
          setConflictState(null);
          onClose();
        }}
        onReloadServer={() => {
          setConflictState(null);
          onReloadServerDraft();
          onClose();
        }}
        onOverwriteServer={() => {
          if (latestETag) {
            applyKeyRef.current = null;
            void executeApply(latestETag);
          }
        }}
        onApplyMergedToEditor={
          canTwoWayMerge && onApplyMergedToEditor && server && latestETag
            ? (output) => {
                setConflictState(null);
                onApplyMergedToEditor({
                  body: output.body,
                  serverDraft: server,
                  serverEtag: latestETag,
                });
              }
            : undefined
        }
        onSaveMerged={canTwoWayMerge ? handleSaveMergedImport : undefined}
      />
    );
  }

  return (
    <ModalDialog
      label="导入覆盖当前草稿"
      title={
        step === 1
          ? "导入覆盖当前草稿（步骤 1/2：上传与预检）"
          : "导入覆盖当前草稿（步骤 2/2：差异对比）"
      }
      titleAction={
        <HelpTip
          label="查看覆盖导入说明"
          side="bottom"
          content={`目标文档「${documentTitle}」· 语言 ${locale}。仅替换草稿正文，不更改标题/受众，不生成修订或发布。`}
        />
      }
      layout="panel"
      size="4xl"
      showCloseButton={!previewing && !applying}
      fallbackFocusElement={fallbackFocusElement}
      onClose={() => {
        if (!previewing && !applying) onClose();
      }}
      flushBody
    >
      {step === 1 && (
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          data-testid="import-overwrite-step-1"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-6 py-5">
            {dirty && (
              <Alert variant="warning" role="status">
                <ConsoleIcon name="warning" size={16} />
                <AlertDescription className="text-xs">
                  当前编辑器中存在未保存修改。上传预检不写入服务器；确认覆盖时将用导入正文替换草稿，请务必在下一步
                  Diff 视图中仔细核对。
                </AlertDescription>
              </Alert>
            )}

            <ImportFileDropzone
              accept=".md,.markdown,.docx,.dfpkg"
              hint="覆盖草稿支持单篇 Markdown (.md/.markdown)、Word (.docx) 或 DocFabric 原生包 (.dfpkg)，单篇上限 20 MB、原生包上限 2 GB（不支持 .zip 压缩包）。"
              selectedFile={selectedFile}
              loading={previewing}
              error={previewError}
              testIdPrefix="import-overwrite-upload"
              onSelectFile={(file) => void handleSelectFile(file)}
              onCancelUpload={() => {
                previewAbortRef.current?.abort();
                setPreviewing(false);
                setPreviewError("已取消本次预检上传。");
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
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          data-testid="import-overwrite-step-2"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-6 py-5">
            {applyError && (
              <Alert
                variant="destructive"
                role="alert"
                data-testid="import-overwrite-apply-error"
              >
                <ConsoleIcon name="error" size={16} />
                <AlertDescription className="space-y-2 text-xs break-words">
                  <p>{applyError}</p>
                  {applyErrorCode === "SNIPPET_APPROVAL_FORBIDDEN" && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={applying}
                      data-testid="import-overwrite-inline-expand-retry"
                      onClick={() => {
                        setSnippetFallbackMode("inline_expand");
                        applyKeyRef.current = null;
                        void executeApply(previewEtag, "inline_expand");
                      }}
                    >
                      展开缺失片段为普通正文并重试
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            )}

            {/* 置顶降级告警与图片摘要 */}
            <ImportWarningsPanel
              warnings={preview.warnings}
              images={preview.images}
              testId="import-overwrite-warnings-panel"
            />

            {/* 元信息与导入选项 */}
            <div className="grid gap-4 rounded-xl border border-border bg-card p-3.5 sm:grid-cols-2">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Badge variant="secondary">
                    {preview.format === "docx"
                      ? "Word (.docx)"
                      : preview.format === "native_package"
                        ? "DocFabric 原生包 (.dfpkg)"
                        : "Markdown"}
                  </Badge>
                  <span className="min-w-0 font-mono text-[11px] text-muted-foreground">
                    {formatTransferByteSize(preview.byteSize)} · ETag{" "}
                    {/* 真实栈的强 ETag 是长不透明令牌：必须允许换行，否则窄视口下
                        会把 grid 单元格撑宽并让弹窗出现横向溢出（P2-T113 实测）。 */}
                    <span className="break-all">{previewEtag}</span>
                  </span>
                </div>
                <FormField
                  id="import-overwrite-asset-folder"
                  label="目标素材目录（可选）"
                >
                  {(control) => (
                    <SelectControl
                      {...control}
                      data-testid="import-overwrite-asset-folder-select"
                      value={assetFolderId ?? ROOT_ASSET_FOLDER_VALUE}
                      onChange={(v) =>
                        setAssetFolderId(
                          v === ROOT_ASSET_FOLDER_VALUE ? null : v,
                        )
                      }
                      disabled={applying}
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
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3.5 py-2.5">
                <div className="min-w-0 space-y-0.5">
                  <Label
                    htmlFor="import-overwrite-external-images"
                    className="cursor-pointer text-[13px] font-medium"
                  >
                    自动转存外链图片到素材库
                  </Label>
                  <p className="text-[11px] text-muted-foreground">
                    默认开启；失败或关闭时自动降级为普通超链接。
                  </p>
                </div>
                <Switch
                  id="import-overwrite-external-images"
                  data-testid="import-overwrite-external-images-switch"
                  checked={importExternalImages}
                  disabled={applying}
                  onCheckedChange={setImportExternalImages}
                />
              </div>
            </div>

            {preview.format === "native_package" && (
              <section
                aria-label="原生包语种与内容处理"
                data-testid="import-overwrite-native-section"
                className="space-y-3 rounded-xl border border-border bg-card p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <h3 className="text-[13px] font-semibold text-foreground">
                      选择要覆盖或新增的语种（已选 {selectedLocales.length}/
                      {nativeVariants.length}）
                    </h3>
                    <p className="text-[11px] text-muted-foreground">
                      默认仅勾选当前正在编辑的语种；可切换语种查看差异预览。
                    </p>
                  </div>
                  {preview.nativeResources && (
                    <span
                      className="text-[11px] text-muted-foreground"
                      data-testid="import-overwrite-native-resources"
                    >
                      素材复用 {preview.nativeResources.assetsReused} · 新增{" "}
                      {preview.nativeResources.assetsCreated} · 画板复用{" "}
                      {preview.nativeResources.drawingsReused} · 复用内容复用{" "}
                      {preview.nativeResources.snippetsReused}
                    </span>
                  )}
                </div>

                <ul
                  className="space-y-1.5"
                  data-testid="import-overwrite-native-variants"
                >
                  {nativeVariants.map((variant) => {
                    const checked = selectedLocales.includes(variant.locale);
                    const checkboxId = `import-overwrite-locale-${variant.locale}`;
                    const activePreview =
                      activeVariant?.locale === variant.locale;
                    return (
                      <li
                        key={variant.locale}
                        className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                          activePreview
                            ? "border-primary/60 bg-accent/35"
                            : "border-border bg-muted/15"
                        }`}
                      >
                        <Checkbox
                          id={checkboxId}
                          data-testid={`import-overwrite-locale-checkbox-${variant.locale}`}
                          checked={checked}
                          disabled={applying}
                          onCheckedChange={(next) => {
                            setSelectedLocales((prev) =>
                              next
                                ? [...new Set([...prev, variant.locale])]
                                : prev.filter((loc) => loc !== variant.locale),
                            );
                          }}
                        />
                        <Label
                          htmlFor={checkboxId}
                          className="min-w-0 flex-1 cursor-pointer truncate text-xs font-medium"
                        >
                          {variant.locale} · {variant.title}
                        </Label>
                        <Badge variant="outline" className="text-[10px]">
                          {variant.existsInTarget ? "覆盖现有语种" : "新增语种"}
                        </Badge>
                        <Button
                          type="button"
                          size="xs"
                          variant={activePreview ? "secondary" : "ghost"}
                          disabled={applying}
                          aria-pressed={activePreview}
                          data-testid={`import-overwrite-preview-locale-${variant.locale}`}
                          onClick={() => setPreviewLocale(variant.locale)}
                        >
                          预览此语种
                        </Button>
                      </li>
                    );
                  })}
                </ul>
                {previewLocale !== locale && (
                  <p
                    className="text-[11px] text-muted-foreground"
                    data-testid="import-overwrite-cross-locale-note"
                  >
                    当前正在对比预览语种「{previewLocale}
                    」；左侧为当前编辑语种「
                    {locale}」草稿，确认后按所选语种批量写入。
                  </p>
                )}

                {preview.requiresReviewerForSnippets && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning-border/70 bg-warning-surface/40 px-3 py-2.5"
                    data-testid="import-overwrite-snippet-fallback"
                  >
                    <div className="min-w-0 space-y-0.5 text-xs">
                      <p className="font-medium text-warning-surface-foreground">
                        包含当前角色无法批准的复用内容片段
                      </p>
                      <p className="text-muted-foreground">
                        可展开缺失片段为普通正文后继续覆盖，或取消后请审校员/管理员处理。
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Label
                        htmlFor="import-overwrite-inline-expand"
                        className="cursor-pointer text-xs"
                      >
                        展开为普通正文
                      </Label>
                      <Switch
                        id="import-overwrite-inline-expand"
                        data-testid="import-overwrite-inline-expand-switch"
                        checked={snippetFallbackMode === "inline_expand"}
                        disabled={applying}
                        onCheckedChange={(checked) =>
                          setSnippetFallbackMode(
                            checked ? "inline_expand" : "strict",
                          )
                        }
                      />
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* 复用差异对比组件（融合 / 并排 / 源码三视图） */}
            <div data-testid="import-overwrite-diff-container">
              {currentBlocks && previewBlocks ? (
                <KdocDiffView
                  left={{
                    label: `当前草稿（${locale}）`,
                    blocks: currentBlocks,
                  }}
                  right={{
                    label:
                      preview.format === "native_package"
                        ? `导入预览内容（${activeVariant?.locale ?? previewLocale}）`
                        : "导入预览内容",
                    blocks: previewBlocks,
                  }}
                  defaultViewMode="unified"
                  previewHost={previewHost}
                  emptyCopy="导入文档的正文与当前草稿完全一致，无需覆盖。"
                />
              ) : (
                <Alert variant="warning" role="alert">
                  <ConsoleIcon name="warning" size={16} />
                  <AlertDescription className="text-xs">
                    正文结构转换失败，无法渲染富文本对比；请返回重新上传或取消操作。
                  </AlertDescription>
                </Alert>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-6 py-3.5">
            <Button
              type="button"
              variant="outline"
              disabled={applying}
              data-testid="import-overwrite-back-btn"
              onClick={() => {
                setStep(1);
                setPreview(null);
                setPreviewEtag("");
                setApplyError(null);
                setApplyErrorCode(null);
                setSelectedLocales([]);
                setPreviewLocale(locale);
                setSnippetFallbackMode("strict");
                setConflictState(null);
              }}
            >
              <ConsoleIcon name="arrow_back" size={14} />
              <span>重新上传</span>
            </Button>

            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 text-[11px] text-muted-foreground">
                {/* 强 ETag 是长不透明令牌，必须允许断行，避免窄视口撑宽底部操作行
                    （P2-T113 实测 390px 溢出 117px）。 */}
                将携带强 If-Match（
                <span className="break-all">{previewEtag}</span>
                ）覆盖草稿
              </span>
              <Button
                type="button"
                variant="outline"
                disabled={applying}
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="default"
                disabled={
                  applying ||
                  !previewBlocks ||
                  (preview.format === "native_package" &&
                    selectedLocales.length === 0)
                }
                data-testid="import-overwrite-apply-btn"
                onClick={() => void executeApply(previewEtag)}
              >
                <ConsoleIcon
                  name={applying ? "sync" : "check_circle"}
                  size={14}
                  className={applying ? "animate-spin" : undefined}
                />
                <span>
                  {applying
                    ? "正在应用覆盖…"
                    : preview.format === "native_package"
                      ? "确认应用所选语种"
                      : "确认覆盖当前草稿"}
                </span>
              </Button>
            </div>
          </div>
        </div>
      )}
    </ModalDialog>
  );
};
