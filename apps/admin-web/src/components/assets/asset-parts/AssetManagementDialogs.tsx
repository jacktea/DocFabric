import type { Dispatch, SetStateAction } from "react";
import {
  Button,
  ConsoleIcon,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Progress,
} from "@docfabric/ui";
import { CopyableId, OverlayFocusRestorer } from "../../patterns/index.ts";
import { SelectControl } from "../../patterns/SelectControl.tsx";
import type {
  AssetQueryItem,
  AssetVersion,
} from "../../../services/assetService.ts";
import type { CoreAssetFolderSummary } from "../../../services/assetService.ts";
import {
  ADMIN_IMAGE_TYPES,
  MAX_UPLOAD_BYTES,
  adminMediaTypeOf,
  type AdminMediaType,
} from "../../../services/adminAssetUpload.ts";
import { formatByteSize } from "../assetPreview.ts";
import {
  acceptForMediaTypes,
  mediaTypeLabel,
  type UploadQueueItem,
} from "./assetShared.ts";

export interface AssetManagementDialogsProps {
  demo: boolean;
  loading: boolean;
  modal: "upload" | "replace" | "edit_alt" | "versions" | "move" | null;
  setModal: Dispatch<
    SetStateAction<
      "upload" | "replace" | "edit_alt" | "versions" | "move" | null
    >
  >;
  canOrganize: boolean;
  folders: CoreAssetFolderSummary[];
  selectedAsset: AssetQueryItem | null;
  selectedIds: Set<string>;
  createFolderId: string | null;
  selectedVersion: number | null;
  currentVersionNumber: number;
  versionHistory: AssetVersion[];
  setViewedVersion: Dispatch<SetStateAction<AssetVersion | null>>;
  folderDialog:
    | { kind: "create" }
    | { kind: "rename"; folder: CoreAssetFolderSummary }
    | { kind: "delete"; folder: CoreAssetFolderSummary }
    | null;
  folderNameInput: string;
  setFolderNameInput: Dispatch<SetStateAction<string>>;
  folderRenameETag: string;
  folderFormError: string | null;
  folderBusy: boolean;
  handleFolderSubmit: (
    event: React.FormEvent<HTMLFormElement>,
  ) => Promise<void>;
  closeFolderDialog: () => void;
  uploadQueue: UploadQueueItem[];
  uploadBusy: boolean;
  uploadSummary: string | null;
  addUploadFiles: (files: FileList | null | undefined) => void;
  changeUploadDestination: (folderId: string | null, opening?: boolean) => void;
  bindUploadReplacement: (itemId: string) => void;
  keepUploadIndependent: (itemId: string) => void;
  removeUploadItem: (itemId: string) => void;
  handleUploadStart: () => void;
  handleUploadRetry: (itemId: string) => void;
  createAltText: string;
  setCreateAltText: Dispatch<SetStateAction<string>>;
  replaceMediaType: AdminMediaType;
  setReplaceMediaType: Dispatch<SetStateAction<AdminMediaType>>;
  replaceProgress: number | null;
  replaceError: string | null;
  replaceAllowedMediaTypes: readonly AdminMediaType[];
  handleReplaceSubmit: (
    event: React.FormEvent<HTMLFormElement>,
  ) => Promise<void>;
  handleEditAltSubmit: (
    event: React.FormEvent<HTMLFormElement>,
  ) => Promise<void>;
  moveTarget: string | null;
  setMoveTarget: Dispatch<SetStateAction<string | null>>;
  moveBusy: boolean;
  moveError: string | null;
  moveSelectionChanged: boolean;
  validMoveTarget: boolean;
  canSubmitMove: boolean;
  handleMoveSubmit: () => Promise<void>;
  closeMoveDialog: () => void;
}

export function AssetManagementDialogs(props: AssetManagementDialogsProps) {
  const {
    demo,
    loading,
    modal,
    setModal,
    canOrganize,
    folders,
    selectedAsset,
    selectedIds,
    createFolderId,
    selectedVersion,
    currentVersionNumber,
    versionHistory,
    setViewedVersion,
    folderDialog,
    folderNameInput,
    setFolderNameInput,
    folderRenameETag,
    folderFormError,
    folderBusy,
    handleFolderSubmit,
    closeFolderDialog,
    uploadQueue,
    uploadBusy,
    uploadSummary,
    addUploadFiles,
    changeUploadDestination,
    bindUploadReplacement,
    keepUploadIndependent,
    removeUploadItem,
    handleUploadStart,
    handleUploadRetry,
    createAltText,
    setCreateAltText,
    replaceMediaType,
    setReplaceMediaType,
    replaceProgress,
    replaceError,
    replaceAllowedMediaTypes,
    handleReplaceSubmit,
    handleEditAltSubmit,
    moveTarget,
    setMoveTarget,
    moveBusy,
    moveError,
    moveSelectionChanged,
    validMoveTarget,
    canSubmitMove,
    handleMoveSubmit,
    closeMoveDialog,
  } = props;
  return (
    <>
      {/* Upload New Asset Modal */}
      {modal === "upload" && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setModal(null);
          }}
        >
          <DialogContent layout="panel" size="lg" aria-label="上传新素材">
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon name="upload" size={18} className="text-primary" />
                <span>上传新素材</span>
              </DialogTitle>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-1.5">
                <Label htmlFor="asset-upload-files">源文件 *（可多选）</Label>
                <input
                  id="asset-upload-files"
                  name="files"
                  type="file"
                  multiple
                  disabled={uploadBusy}
                  accept=".png,.jpg,.jpeg,.webp,.svg,.pdf,image/png,image/jpeg,image/webp,image/svg+xml,application/pdf"
                  onChange={(e) => {
                    addUploadFiles(e.target.files);
                    e.target.value = "";
                  }}
                  aria-label="选择上传文件"
                  className="w-full text-[13px] border border-border rounded-lg p-1.5 bg-surface"
                />
                <span className="text-xs text-muted-foreground block">
                  明确支持 PNG、JPEG、WebP、SVG 与 PDF，单个文件上限 8
                  MiB；类型与内容由服务端严格校验。
                </span>
              </div>

              {uploadQueue.length > 0 && (
                <div className="space-y-2" data-upload-queue="true">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>本批 {uploadQueue.length} 个文件</span>
                    {uploadSummary && (
                      <span className="text-success">{uploadSummary}</span>
                    )}
                  </div>
                  {uploadQueue.map((task) => (
                    <div
                      key={task.id}
                      data-upload-queue-item={task.fileName}
                      data-upload-status={task.status}
                      className={`p-2.5 rounded-lg border space-y-1.5 ${
                        task.status === "failed"
                          ? "bg-destructive-surface border-destructive-border"
                          : task.status === "completed"
                            ? "bg-success-surface border-success-border"
                            : "bg-secondary/40 border-border"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[13px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <ConsoleIcon
                            name={
                              task.status === "failed"
                                ? "error"
                                : task.status === "completed"
                                  ? "check_circle"
                                  : "sync"
                            }
                            size={16}
                            className={
                              task.status === "failed"
                                ? "text-destructive"
                                : task.status === "completed"
                                  ? "text-success"
                                  : "text-primary"
                            }
                          />
                          <span
                            className="font-medium text-foreground truncate"
                            title={task.fileName}
                          >
                            {task.fileName}
                          </span>
                          <span className="text-[11px] font-mono text-muted-foreground shrink-0">
                            {task.mediaType
                              ? mediaTypeLabel[task.mediaType]
                              : "不支持"}{" "}
                            · {formatByteSize(task.fileSize)}
                          </span>
                        </div>
                        <span className="text-[11px] font-mono text-muted-foreground shrink-0">
                          {task.status === "uploading" ||
                          task.status === "reading"
                            ? `${Math.round(task.progress * 100)}%`
                            : task.status === "completed"
                              ? task.replaceTargetId
                                ? `已替换 v${task.resultVersion ?? ""}`
                                : "已创建"
                              : task.status === "failed"
                                ? "失败"
                                : "等待"}
                        </span>
                      </div>
                      <Progress
                        value={Math.round(task.progress * 100)}
                        aria-label={`${task.fileName} 上传进度`}
                        className={
                          task.status === "failed"
                            ? "bg-destructive/20 [&>[data-slot=progress-indicator]]:bg-destructive"
                            : task.status === "completed"
                              ? "bg-success/20 [&>[data-slot=progress-indicator]]:bg-success"
                              : undefined
                        }
                      />
                      {task.error && (
                        <p className="text-xs text-destructive" role="alert">
                          {task.error}
                        </p>
                      )}
                      {task.duplicateId && task.status !== "completed" && (
                        <div className="p-2 rounded bg-warning-surface border border-warning-border text-xs text-warning-surface-foreground space-y-1">
                          <p>
                            同一位置已有同名素材「{task.duplicateName}
                            」。默认会保留为独立素材；如需更新该素材请显式替换。
                          </p>
                          {task.replaceTargetId ? (
                            <div className="flex items-center gap-2">
                              <span className="font-medium">
                                将替换既有素材 ID: {task.replaceTargetId}
                              </span>
                              <Button
                                type="button"
                                variant="link"
                                size="xs"
                                className="h-auto p-0 underline"
                                onClick={() => keepUploadIndependent(task.id)}
                                disabled={uploadBusy || !!task.submission}
                              >
                                改为独立新建
                              </Button>
                            </div>
                          ) : task.duplicateCanReplace && !task.submission ? (
                            <Button
                              type="button"
                              variant="link"
                              size="xs"
                              className="h-auto p-0 underline font-medium"
                              onClick={() => bindUploadReplacement(task.id)}
                              disabled={uploadBusy}
                            >
                              替换已有素材（绑定 ID）
                            </Button>
                          ) : null}
                        </div>
                      )}
                      {task.status === "failed" && (
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="link"
                            size="xs"
                            className="h-auto p-0 font-semibold"
                            onClick={() => handleUploadRetry(task.id)}
                            disabled={
                              uploadBusy ||
                              !task.mediaType ||
                              task.fileSize <= 0 ||
                              task.fileSize > MAX_UPLOAD_BYTES
                            }
                          >
                            只重试此项
                          </Button>
                          <Button
                            type="button"
                            variant="link"
                            size="xs"
                            className="h-auto p-0 text-muted-foreground"
                            onClick={() => removeUploadItem(task.id)}
                            disabled={uploadBusy}
                          >
                            移除
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="asset-upload-folder">归属文件夹</Label>
                <SelectControl
                  id="asset-upload-folder"
                  aria-label="上传归属文件夹"
                  value={createFolderId ?? ""}
                  disabled={uploadBusy}
                  onChange={(val) => changeUploadDestination(val || null)}
                  options={[
                    { value: "", label: "未分组" },
                    ...folders.map((folder) => ({
                      value: folder.assetFolderId,
                      label: folder.name,
                    })),
                  ]}
                />
                <span className="text-xs text-muted-foreground block">
                  从具体文件夹上传默认归入该文件夹；系统视图上传默认「未分组」。
                </span>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="asset-upload-alt">
                  默认 AltText（单文件时生效）
                </Label>
                <Input
                  id="asset-upload-alt"
                  name="defaultAltText"
                  type="text"
                  placeholder="留空时使用文件名"
                  value={createAltText}
                  disabled={uploadBusy}
                  onChange={(e) => setCreateAltText(e.target.value)}
                />
                <span className="text-xs text-muted-foreground block">
                  多文件上传时逐文件使用文件名作为默认值；文档引用仍可独立覆写。
                </span>
              </div>
            </DialogBody>

            <DialogFooter className="sm:justify-between">
              <span className="text-xs text-muted-foreground">
                失败重试复用同一幂等键，不会重复创建素材。
              </span>
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setModal(null)}
                >
                  {uploadBusy ? "后台继续上传" : "关闭"}
                </Button>
                <Button
                  type="button"
                  onClick={handleUploadStart}
                  disabled={
                    uploadBusy ||
                    !uploadQueue.some(
                      (item) =>
                        item.status === "pending" || item.status === "failed",
                    )
                  }
                >
                  {uploadBusy
                    ? "上传中…"
                    : uploadQueue.some((item) => item.status === "failed")
                      ? "重试失败项"
                      : `开始上传 (${uploadQueue.length})`}
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Replace Asset Version Modal */}
      {modal === "replace" && selectedAsset && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && replaceProgress === null) setModal(null);
          }}
        >
          <DialogContent
            layout="panel"
            size="md"
            showCloseButton={replaceProgress === null}
            aria-label="替换素材生成新版本"
            onEscapeKeyDown={(event) => {
              if (replaceProgress !== null) event.preventDefault();
            }}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon
                  name="published_with_changes"
                  size={18}
                  className="text-primary"
                />
                <span>替换素材 · 生成 v{currentVersionNumber + 1} 版本</span>
              </DialogTitle>
            </DialogHeader>
            <form
              onSubmit={handleReplaceSubmit}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <DialogBody>
                <div className="p-3 bg-warning-surface border border-warning-border rounded-lg text-warning-surface-foreground text-xs space-y-1">
                  <div className="font-semibold flex items-center gap-1">
                    <ConsoleIcon name="lock" size={16} />
                    版本不可变性规则
                  </div>
                  <p className="leading-relaxed">
                    当前素材为 v{currentVersionNumber}。替换将追加 新版本 v
                    {currentVersionNumber + 1}
                    。既有文档和已发布站点引用的历史版本保持不变。
                  </p>
                  <p className="leading-relaxed">
                    {replaceAllowedMediaTypes[0] === "application/pdf"
                      ? "当前是 PDF 附件，替换文件必须仍是 PDF。"
                      : replaceAllowedMediaTypes === ADMIN_IMAGE_TYPES
                        ? "当前是图片，替换文件必须仍是图片类型；改用途请新建素材。"
                        : "当前是既有其他类型；管理端只接受 PNG、JPEG、WebP、SVG 与 PDF。"}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="asset-replace-file">替换文件 *</Label>
                  <input
                    id="asset-replace-file"
                    name="file"
                    type="file"
                    accept={acceptForMediaTypes(replaceAllowedMediaTypes)}
                    required={!demo}
                    disabled={replaceProgress !== null}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      const detected = file ? adminMediaTypeOf(file) : null;
                      if (detected) setReplaceMediaType(detected);
                    }}
                    className="w-full text-[13px] border border-border rounded-lg p-1.5 bg-surface"
                  />
                  <span className="text-xs text-muted-foreground block">
                    新版本使用所选文件的精确字节；服务端会核对内容与声明类型。
                  </span>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="asset-replace-name">替换文件名</Label>
                  <Input
                    id="asset-replace-name"
                    type="text"
                    readOnly
                    value={selectedAsset.name}
                    className="font-mono"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="asset-replace-media-type">媒体类型</Label>
                  <SelectControl
                    id="asset-replace-media-type"
                    aria-label="替换媒体类型"
                    disabled={replaceProgress !== null}
                    value={replaceMediaType}
                    onChange={(value) =>
                      setReplaceMediaType(value as AdminMediaType)
                    }
                    options={replaceAllowedMediaTypes.map((type) => ({
                      value: type,
                      label: type,
                    }))}
                  />
                </div>

                {replaceProgress !== null && (
                  <div>
                    <Progress
                      value={Math.round(replaceProgress * 100)}
                      aria-label="替换上传进度"
                    />
                    <span className="text-xs text-muted-foreground">
                      上传中 {Math.round(replaceProgress * 100)}%
                    </span>
                  </div>
                )}
                {replaceError && (
                  <p
                    role="alert"
                    className="p-2.5 rounded-lg border border-destructive-border bg-destructive-surface text-[13px] text-destructive-surface-foreground"
                  >
                    {replaceError}
                  </p>
                )}
              </DialogBody>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setModal(null)}
                  disabled={replaceProgress !== null}
                >
                  取消
                </Button>
                <Button type="submit" disabled={replaceProgress !== null}>
                  {replaceProgress !== null
                    ? "上传中…"
                    : `生成 v${currentVersionNumber + 1}`}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {/* Edit Default AltText Modal */}
      {modal === "edit_alt" && selectedAsset && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setModal(null);
          }}
        >
          <DialogContent layout="panel" size="md" aria-label="编辑默认替代文本">
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon name="edit" size={18} className="text-primary" />
                <span>编辑素材默认元数据</span>
              </DialogTitle>
            </DialogHeader>
            <form
              onSubmit={handleEditAltSubmit}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <DialogBody>
                <div className="space-y-1.5">
                  <Label htmlFor="asset-edit-name">素材名称</Label>
                  <Input
                    id="asset-edit-name"
                    name="name"
                    type="text"
                    required
                    defaultValue={selectedAsset.name}
                    className="font-mono"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="asset-edit-default-alt">
                    默认 AltText (替代文本)
                  </Label>
                  <textarea
                    id="asset-edit-default-alt"
                    name="defaultAltText"
                    rows={3}
                    defaultValue={selectedAsset.defaultAltText}
                    className="flex min-h-20 w-full rounded-lg border border-input bg-surface px-3 py-2 text-[13px] text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/20"
                  />
                  <span className="text-xs text-muted-foreground block">
                    注意：修改素材库默认 AltText
                    不会重写已在文档节点中自定义覆写的 AltText。
                  </span>
                </div>
              </DialogBody>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setModal(null)}
                >
                  取消
                </Button>
                <Button type="submit">保存更新</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {/* Version History Modal */}
      {modal === "versions" && selectedAsset && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setModal(null);
          }}
        >
          <DialogContent layout="panel" size="lg" aria-label="版本历史">
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon
                  name="history"
                  size={18}
                  className="text-primary"
                />
                <span className="truncate">
                  不可变版本历史 · {selectedAsset.name}
                </span>
              </DialogTitle>
            </DialogHeader>
            <DialogBody className="space-y-3">
              {versionHistory.length === 0 ? (
                <div className="p-3 text-center text-[13px] text-muted-foreground">
                  版本历史加载中或不可用
                </div>
              ) : (
                versionHistory
                  .slice()
                  .sort((a, b) => b.version - a.version)
                  .map((ver) => (
                    <div
                      key={ver.version}
                      data-asset-version-row={ver.version}
                      className={`p-3 rounded-lg border space-y-1 ${
                        ver.version === selectedVersion
                          ? "border-primary/40 bg-accent/60"
                          : "border-border bg-secondary/40"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-foreground text-[13px]">
                          版本 #{ver.version}{" "}
                          {ver.version === currentVersionNumber && (
                            <span className="text-[11px] bg-accent text-accent-foreground font-semibold px-1.5 py-0.5 rounded ml-1">
                              当前最新
                            </span>
                          )}
                          {ver.version === selectedVersion &&
                            ver.version !== currentVersionNumber && (
                              <span className="text-[11px] bg-warning-surface text-warning-surface-foreground font-semibold px-1.5 py-0.5 rounded ml-1">
                                正在查看
                              </span>
                            )}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setViewedVersion(ver);
                            setModal(null);
                          }}
                          className="text-primary hover:underline text-xs font-medium"
                        >
                          {/* 可访问名来自内容本身（WCAG 2.5.3 label-in-name）；
                              正在查看的状态由行内徽标表达。 */}
                          查看版本 {ver.version}
                        </button>
                      </div>
                      <div className="text-xs text-muted-foreground font-mono">
                        {ver.mediaType} · {formatByteSize(ver.byteSize)}
                      </div>
                      <CopyableId
                        value={ver.sha256}
                        label={`版本 ${ver.version} SHA-256`}
                        prefix="sha256:"
                        className="mt-0.5"
                      />
                    </div>
                  ))
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setModal(null)}
              >
                关闭
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Move selected Assets (current page only) */}
      {modal === "move" && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) closeMoveDialog();
          }}
        >
          <DialogContent
            layout="panel"
            size="md"
            showCloseButton={!moveBusy}
            aria-label="移动素材到文件夹"
            onEscapeKeyDown={(event) => {
              if (moveBusy) event.preventDefault();
            }}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon
                  name="drive_file_move"
                  size={18}
                  className="text-primary"
                />
                <span>移动已选 {selectedIds.size} 项素材</span>
              </DialogTitle>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-1.5">
                <Label htmlFor="asset-move-target">目标文件夹 *</Label>
                <SelectControl
                  id="asset-move-target"
                  aria-label="移动目标文件夹"
                  value={validMoveTarget ? (moveTarget ?? "") : "__choose__"}
                  onChange={setMoveTarget}
                  disabled={moveBusy || loading}
                  options={[
                    {
                      value: "__choose__",
                      label: "请选择目标",
                      disabled: true,
                    },
                    { value: "", label: "未分组" },
                    ...folders.map((folder) => ({
                      value: folder.assetFolderId,
                      label: folder.name,
                    })),
                  ]}
                />
              </div>
              {(moveError || moveSelectionChanged) && (
                <p
                  className="p-2.5 rounded-lg border border-warning-border bg-warning-surface text-[13px] text-warning-surface-foreground"
                  role="alert"
                >
                  {moveSelectionChanged && !loading
                    ? "部分所选素材已不在当前页。请关闭对话框并重新选择素材。"
                    : moveError}
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={closeMoveDialog}
                disabled={moveBusy}
              >
                取消
              </Button>
              <Button
                type="button"
                onClick={() => void handleMoveSubmit()}
                disabled={!canSubmitMove}
              >
                {moveBusy ? "移动中…" : moveError ? "重试移动" : "确认移动"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Create / rename / delete one flat folder */}
      {folderDialog && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) closeFolderDialog();
          }}
        >
          <DialogContent
            layout="panel"
            size="md"
            showCloseButton={!folderBusy}
            aria-label={
              folderDialog.kind === "create"
                ? "新建文件夹"
                : folderDialog.kind === "rename"
                  ? "重命名文件夹"
                  : "删除文件夹"
            }
            onEscapeKeyDown={(event) => {
              if (folderBusy) event.preventDefault();
            }}
          >
            <OverlayFocusRestorer />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <ConsoleIcon
                  name={folderDialog.kind === "delete" ? "delete" : "folder"}
                  size={18}
                  className="text-primary"
                />
                <span>
                  {folderDialog.kind === "create"
                    ? "新建文件夹"
                    : folderDialog.kind === "rename"
                      ? `重命名「${folderDialog.folder.name}」`
                      : `删除「${folderDialog.folder.name}」`}
                </span>
              </DialogTitle>
            </DialogHeader>
            <form
              onSubmit={handleFolderSubmit}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              <DialogBody>
                {folderDialog.kind === "delete" ? (
                  <p className="p-3 rounded-lg border border-warning-border bg-warning-surface text-[13px] text-warning-surface-foreground leading-relaxed">
                    只删除空文件夹，不会删除或移动其中的素材。若文件夹里仍有素材，服务端会拒绝并提示先移动。
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    <Label htmlFor="asset-folder-name-input">
                      文件夹名称 *
                    </Label>
                    <Input
                      id="asset-folder-name-input"
                      type="text"
                      required
                      readOnly={folderBusy}
                      value={folderNameInput}
                      onChange={(event) =>
                        setFolderNameInput(event.target.value)
                      }
                      aria-label="文件夹名称"
                      maxLength={120}
                    />
                    <span className="text-xs text-muted-foreground block">
                      项目内名称唯一（忽略大小写与首尾空白）；一级平铺，不创建子目录。
                    </span>
                  </div>
                )}
                {folderFormError && (
                  <p
                    className="p-2.5 rounded-lg border border-destructive-border bg-destructive-surface text-[13px] text-destructive-surface-foreground"
                    role="alert"
                  >
                    {folderFormError}
                  </p>
                )}
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={closeFolderDialog}
                  disabled={folderBusy}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  variant={
                    folderDialog.kind === "delete" ? "destructive" : "default"
                  }
                  disabled={folderBusy || !canOrganize}
                >
                  {folderBusy
                    ? "提交中…"
                    : folderDialog.kind === "create"
                      ? "创建"
                      : folderDialog.kind === "delete"
                        ? "确认删除"
                        : folderRenameETag
                          ? "保存名称"
                          : "重新读取"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
