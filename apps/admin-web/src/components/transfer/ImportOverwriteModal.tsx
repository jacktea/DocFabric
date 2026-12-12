import React, { useEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { kdocToTiptap } from "@docfabric/kdoc-tiptap";
import type {
  KdocPreviewHost,
  KdocPreviewHostRef,
} from "@docfabric/kdoc-editor/core";
import { KdocDiffView } from "@docfabric/kdoc-diff";
import "@docfabric/kdoc-diff/styles.css";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  ConsoleIcon,
  Label,
  Switch,
  toast,
} from "@docfabric/ui";
import { FormField, HelpTip, ModalDialog } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { ContentConflictDialog } from "../editor/ContentConflictDialog.tsx";
import type { SaveDraft } from "../../services/editorService.ts";
import {
  HttpAssetService,
  type AssetService,
  type CoreAssetFolderSummary,
} from "../../services/assetService.ts";
import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http.ts";
import {
  createTransferIdempotencyKey,
  createTransferService,
  validateImportFileSelection,
  type ConflictContext,
  type DocumentImportApplyResult,
  type DocumentImportPreview,
  type TransferService,
} from "../../services/transferService.ts";
import { ImportFileDropzone } from "./ImportFileDropzone.tsx";
import { ImportWarningsPanel } from "./ImportWarningsPanel.tsx";
import { formatTransferByteSize } from "./transferLabels.ts";
import { isDocumentConflictError } from "./importWizardModel.ts";
import { demoServices } from "../../services/demoServices.ts";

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
  assetService?: AssetService;
  previewHost?: KdocPreviewHost | KdocPreviewHostRef | null;
  fallbackFocusElement?: HTMLElement | null;
  onClose: () => void;
  onApplied: (result: DocumentImportApplyResult, newEtag: string) => void;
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
  assetService: injectedAssetService,
  previewHost,
  fallbackFocusElement = null,
  onClose,
  onApplied,
  onReloadServerDraft,
}) => {
  const transferService = useMemo(
    () => injectedTransferService ?? createTransferService(demo),
    [injectedTransferService, demo],
  );
  const assetService = useMemo(
    () =>
      injectedAssetService ??
      (demo
        ? demoServices().asset()
        : new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [injectedAssetService, demo],
  );

  const [step, setStep] = useState<1 | 2>(1);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [preview, setPreview] = useState<DocumentImportPreview | null>(null);
  const [previewEtag, setPreviewEtag] = useState<string>("");

  const [assetFolders, setAssetFolders] = useState<CoreAssetFolderSummary[]>(
    [],
  );
  const [assetFolderId, setAssetFolderId] = useState<string | null>(null);
  const [importExternalImages, setImportExternalImages] = useState(true);

  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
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
  }, [assetFolderId, importExternalImages, preview, previewEtag]);

  const currentBlocks = useMemo(
    () => kdocBlocksOf(currentDraft.body),
    [currentDraft.body],
  );
  const previewBlocks = useMemo(
    () => (preview ? kdocBlocksOf(preview.body) : null),
    [preview],
  );

  const handleSelectFile = async (file: File) => {
    setSelectedFile(file);
    setPreviewError(null);
    setApplyError(null);
    setConflictState(null);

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

  const executeApply = async (ifMatchTag: string) => {
    if (!preview || !selectedFile || applying) return;
    setApplying(true);
    setApplyError(null);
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
        },
        ifMatchTag,
        key,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setConflictState(null);
      toast.success("已应用导入内容覆盖当前草稿（未创建修订）。");
      onApplied(res.result, res.etag);
    } catch (err) {
      if (controller.signal.aborted) return;
      const status = (err as { status?: number })?.status;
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
      setApplyError(
        err instanceof Error ? err.message : "应用导入覆盖失败，请稍后重试。",
      );
    } finally {
      if (!controller.signal.aborted) {
        setApplying(false);
      }
    }
  };

  // 412 冲突发生时接入共享 ContentConflictDialog，保留本地编辑与导入预览状态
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

    return (
      <ContentConflictDialog
        open
        title="覆盖草稿发生并发冲突（412），本地与预览内容已保留"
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
            ? `服务器最新 WorkingCopy · ${latestETag || server.workingCopyVersion}`
            : "",
          badge: "已持久化",
        }}
        localBlocks={previewBlocks ?? currentBlocks}
        serverBlocks={serverBlocks}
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
      />
    );
  }

  return (
    <ModalDialog
      label="导入覆盖当前草稿"
      title={
        step === 1
          ? "导入覆盖当前草稿（步骤 1/2：上传与预检）"
          : "导入覆盖当前草稿（步骤 2/2：KdocDiffView 差异对比）"
      }
      titleAction={
        <HelpTip
          label="查看覆盖导入说明"
          side="bottom"
          content={`目标文档「${documentTitle}」· 语言 ${locale}。仅替换草稿正文（WorkingCopy body），不更改标题/受众，不生成修订或发布。`}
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
              accept=".md,.markdown,.docx"
              hint="覆盖草稿仅支持单篇 Markdown (.md/.markdown) 或 Word (.docx)，上限 20 MB（不支持 .zip 压缩包）。"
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
                <AlertDescription className="text-xs break-words">
                  {applyError}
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
                    {preview.format === "docx" ? "Word (.docx)" : "Markdown"}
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

            {/* 复用 KdocDiffView（融合 / 并排 / 源码三视图） */}
            <div data-testid="import-overwrite-diff-container">
              {currentBlocks && previewBlocks ? (
                <KdocDiffView
                  left={{ label: "当前草稿", blocks: currentBlocks }}
                  right={{ label: "导入预览内容", blocks: previewBlocks }}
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
                disabled={applying || !previewBlocks}
                data-testid="import-overwrite-apply-btn"
                onClick={() => void executeApply(previewEtag)}
              >
                <ConsoleIcon
                  name={applying ? "sync" : "check_circle"}
                  size={14}
                  className={applying ? "animate-spin" : undefined}
                />
                <span>{applying ? "正在应用覆盖…" : "确认覆盖当前草稿"}</span>
              </Button>
            </div>
          </div>
        </div>
      )}
    </ModalDialog>
  );
};
