import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  Button,
  ConsoleIcon,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@docfabric/ui";
import type {
  AssetQueryItem,
  AssetService,
  CoreAssetFolderSummary,
  CoreAssetVersionDetails,
} from "../../services/assetService.ts";
import { OverlayFocusRestorer } from "../patterns/index.ts";
import { SelectControl } from "../patterns/SelectControl.tsx";
import { errorStatus } from "../common/listStates.ts";
import {
  ADMIN_IMAGE_TYPES,
  uploadFailureMessage,
  uploadPickerAsset,
} from "../../services/adminAssetUpload.ts";
import { useConsoleServices } from "../../services/consoleServices.ts";
import { LazyAssetPreview } from "./AssetPreview.tsx";
import { AssetViewer } from "./AssetViewer.tsx";
import {
  base64ToBlob,
  describeSourceDimensions,
  formatByteSize,
} from "./assetPreview.ts";

export interface AssetPickerResult {
  assetId: string;
  altText?: string;
  assetName: string;
  /** Exact version shown when the asset was selected. */
  assetVersion: number;
  mediaType?: string;
  width?: number;
  height?: number;
}

/** 插图只接受服务端确认可插入的图片；附件选择器按 PDF 类型筛选。 */
export type AssetPickerMode = "image" | "attachment";

const PICKER_PAGE_SIZE = 18;
const PICKER_SEARCH_DEBOUNCE_MS = 250;

interface AssetPickerModalProps {
  projectId: string;
  assetService?: AssetService;
  /** 图片（canInsertImage=true）或附件（PDF）筛选模式。 */
  mode: AssetPickerMode;
  /** 允许同时筛选并选取 `image/x-icon`（用于站点 Favicon）。 */
  allowIco?: boolean;
  /** 可选自定义对话框标题与确认按钮文案（例如「选择站点 Logo」）。 */
  title?: string;
  confirmLabel?: string;
  /** 用于 Logo / Favicon 等不保存引用级 AltText 覆写的场景。 */
  hideAltText?: boolean;
  /** 允许在弹窗内直接上传新素材（默认开启；仅选择已有素材时可关闭）。 */
  allowUpload?: boolean;
  initialAssetId?: string;
  initialAltText?: string;
  /** ?demo=fixture keeps the T009 offline picker; default is real Core. */
  demo?: boolean;
  onSelect: (result: AssetPickerResult) => void;
  onClose: () => void;
}

function isEligible(
  mode: AssetPickerMode,
  version: CoreAssetVersionDetails,
  allowIco = false,
) {
  if (mode !== "image") return version.mediaType === "application/pdf";
  return (
    version.image.inspection.canInsertImage ||
    (allowIco && version.mediaType === "image/x-icon")
  );
}

export const AssetPickerModal: React.FC<AssetPickerModalProps> = (props) => (
  <AssetPicker
    key={JSON.stringify([props.projectId, props.mode, props.initialAssetId])}
    {...props}
  />
);

const AssetPicker: React.FC<AssetPickerModalProps> = ({
  projectId,
  assetService,
  mode,
  allowIco = false,
  title,
  confirmLabel,
  hideAltText = false,
  allowUpload = true,
  initialAssetId,
  initialAltText,
  demo = false,
  onSelect,
  onClose,
}) => {
  const consoleServices = useConsoleServices(demo);
  const service = useMemo(
    () => assetService ?? consoleServices.asset,
    [assetService, consoleServices],
  );
  const canConnect = !assetService;

  const [items, setItems] = useState<AssetQueryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursorStack, setCursorStack] = useState<(string | undefined)[]>([
    undefined,
  ]);
  const [pageIndex, setPageIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");

  // 选择器只做浏览与搜索定位：可按文件夹收窄范围，不能整理素材。
  const [scope, setScope] = useState<
    { kind: "all" } | { kind: "ungrouped" } | { kind: "folder"; id: string }
  >({ kind: "all" });
  const [folders, setFolders] = useState<CoreAssetFolderSummary[]>([]);
  const [ungroupedCount, setUngroupedCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void service.listAssetFolders(projectId, signal).then(
      (list) => {
        if (signal.aborted) return;
        setFolders(list.items);
        setUngroupedCount(list.ungroupedAssetCount);
      },
      () => {
        // A folder read failure must not block picking; search still works.
        if (!signal.aborted) setFolders([]);
      },
    );
    return () => controller.abort();
  }, [service, projectId]);

  // 选中项跨页保留：翻页/继续搜索不会丢掉已选素材与 AltText 覆写。
  const [selected, setSelected] = useState<AssetQueryItem | null>(null);
  const [selectionGone, setSelectionGone] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const [altText, setAltText] = useState(initialAltText);
  const selectionTouched = useRef(false);
  const confirmation = useRef<AbortController | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const uploadedKeysRef = useRef<Set<string>>(new Set());
  const [recentUploads, setRecentUploads] = useState<AssetQueryItem[]>([]);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadDragOver, setUploadDragOver] = useState(false);
  const downloadUrlRef = useRef<string | null>(null);
  const downloadReleaseTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      confirmation.current?.abort();
      if (downloadReleaseTimerRef.current !== null) {
        window.clearTimeout(downloadReleaseTimerRef.current);
        downloadReleaseTimerRef.current = null;
      }
      if (downloadUrlRef.current) {
        URL.revokeObjectURL(downloadUrlRef.current);
        downloadUrlRef.current = null;
      }
    },
    [],
  );

  // 显式全屏查看（图片模式）与 PDF 下载；都只针对当前选中的精确版本。
  const [viewerTarget, setViewerTarget] = useState<{
    assetId: string;
    version: number;
    mediaType?: string;
    name: string;
    alt: string;
    image?: AssetQueryItem["currentVersion"]["image"];
  } | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const handleDownloadSelected = async () => {
    if (!selected || downloadBusy) return;
    setDownloadBusy(true);
    setDownloadError(null);
    try {
      const content = await service.getAssetVersionContent(
        selected.assetId,
        selected.currentVersion.version,
      );
      const url = URL.createObjectURL(
        base64ToBlob(content.content, content.mediaType),
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = selected.name;
      anchor.click();
      downloadUrlRef.current = url;
      // Let the browser start the download before releasing the blob URL.
      downloadReleaseTimerRef.current = window.setTimeout(() => {
        URL.revokeObjectURL(url);
        if (downloadUrlRef.current === url) downloadUrlRef.current = null;
        downloadReleaseTimerRef.current = null;
      }, 1000);
    } catch (err) {
      setDownloadError(
        "下载失败：" + (err instanceof Error ? err.message : String(err)),
      );
    } finally {
      setDownloadBusy(false);
    }
  };

  // 键盘收敛：Radix Dialog 负责焦点移入/Tab 循环/Esc 关闭/关闭后焦点恢复；
  // Esc 与“取消”都走 closePicker，中断在途确认。
  const closePicker = () => {
    if (uploadBusy) return;
    confirmation.current?.abort();
    onClose();
  };

  useEffect(() => {
    const timer = setTimeout(
      () => setSearch(searchInput),
      PICKER_SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [searchInput]);

  const [icoOnly, setIcoOnly] = useState(false);

  // Project / 模式 / 搜索变化：回到第一页（第一渲染即不带旧游标）。
  const scopeKey = scope.kind === "folder" ? `folder:${scope.id}` : scope.kind;
  const queryKey = `${projectId}|${mode}|${allowIco && icoOnly ? "ico" : "std"}|${search}|${scopeKey}`;
  const [cursorScope, setCursorScope] = useState(queryKey);
  useEffect(() => {
    if (cursorScope === queryKey) return;
    setCursorScope(queryKey);
    setCursorStack([undefined]);
    setPageIndex(0);
  }, [cursorScope, queryKey]);

  const queryParams = useMemo(
    () => ({
      q: search.trim() || undefined,
      ...(mode === "image"
        ? allowIco && icoOnly
          ? { mediaType: "image/x-icon" }
          : { canInsertImage: true as const }
        : { mediaType: "application/pdf" }),
      folderId: scope.kind === "folder" ? scope.id : undefined,
      scope: scope.kind === "ungrouped" ? ("ungrouped" as const) : undefined,
      sort: "updatedAt" as const,
      direction: "desc" as const,
      cursor: cursorScope === queryKey ? cursorStack[pageIndex] : undefined,
      limit: PICKER_PAGE_SIZE,
    }),
    [
      mode,
      allowIco,
      icoOnly,
      search,
      scope,
      cursorStack,
      pageIndex,
      cursorScope,
      queryKey,
    ],
  );
  const paramsRef = useRef(queryParams);
  paramsRef.current = queryParams;
  // 请求键只含规范化查询值：同一条件的重复渲染不再发请求。
  const requestKey = JSON.stringify(queryParams);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(null);
    void service.queryAssets(projectId, paramsRef.current, signal).then(
      (page) => {
        if (signal.aborted) return;
        setItems(page.items);
        setNextCursor(page.nextCursor);
        // 未选择时默认第一条；已选素材跨页保留。
        setSelected((previous) => previous ?? page.items[0] ?? null);
        setLoading(false);
      },
      (err: unknown) => {
        if (signal.aborted) return;
        setItems([]);
        setNextCursor(null);
        setError(err);
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [projectId, service, reloadToken, requestKey]);

  // 替换入口：预选可能不在当前页；用户主动选择后，迟到的预选不覆盖它。
  useEffect(() => {
    if (!initialAssetId) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const asset = (await service.getAsset(initialAssetId, signal)).value;
        if (
          signal.aborted ||
          selectionTouched.current ||
          asset.projectId !== projectId
        )
          return;
        const version = await service.getAssetVersion(
          initialAssetId,
          asset.currentVersion,
          signal,
        );
        if (
          signal.aborted ||
          selectionTouched.current ||
          !isEligible(mode, version, allowIco)
        )
          return;
        setSelected({
          assetId: asset.assetId,
          name: asset.name,
          defaultAltText: asset.defaultAltText,
          addedAt: version.createdAt,
          metadataVersion: `preselected-${asset.assetId}`,
          folderId: null,
          folderName: null,
          currentVersion: {
            version: version.version,
            mediaType: version.mediaType,
            byteSize: version.byteSize,
            createdAt: version.createdAt,
            image: version.image,
          },
        });
      } catch {
        // 预选不可访问时仍可浏览并选取其他素材。
      }
    })();
    return () => controller.abort();
  }, [initialAssetId, projectId, mode, allowIco, service]);

  const handleSelectAsset = (asset: AssetQueryItem) => {
    selectionTouched.current = true;
    setSelected(asset);
    setSelectionGone(false);
    setConfirmError(null);
  };

  const handleNextPage = () => {
    if (!nextCursor) return;
    setCursorStack((stack) => {
      const next = stack.slice(0, pageIndex + 1);
      next[pageIndex + 1] = nextCursor;
      return next;
    });
    setPageIndex((index) => index + 1);
  };

  const handlePreviousPage = () => {
    if (pageIndex === 0) return;
    setPageIndex((index) => Math.max(0, index - 1));
  };

  /** 复核选中时的精确版本，包含 Project 归属和当前访问权限。 */
  const handleConfirm = async () => {
    if (!selected || selectionGone || confirmation.current) return;
    selectionTouched.current = true;
    const controller = new AbortController();
    const { signal } = controller;
    confirmation.current = controller;
    setConfirming(true);
    setConfirmError(null);
    const {
      assetId,
      currentVersion: { version },
    } = selected;
    try {
      const asset = (await service.getAsset(assetId, signal)).value;
      if (signal.aborted) return;
      if (asset.projectId !== projectId) {
        setSelectionGone(true);
        setConfirmError("该素材不属于当前项目，请重新选择。");
        return;
      }
      const details = await service.getAssetVersion(assetId, version, signal);
      if (signal.aborted) return;
      const uploadedHere = uploadedKeysRef.current.has(`${assetId}:${version}`);
      const eligible =
        isEligible(mode, details, allowIco) ||
        (mode === "image" &&
          uploadedHere &&
          (ADMIN_IMAGE_TYPES as readonly string[]).includes(
            details.mediaType,
          ) &&
          (details.image.inspection.contentStatus === "pending" ||
            details.image.inspection.contentStatus === "verified"));
      if (!eligible) {
        setSelectionGone(true);
        setConfirmError(
          mode === "image"
            ? "选中的版本已不可用于图片外观，请重新选择。"
            : "选中的版本不是 PDF 附件，请重新选择。",
        );
        return;
      }
      onSelect({
        assetId,
        altText,
        assetName: asset.name,
        assetVersion: version,
        mediaType: details.mediaType,
        width: details.image.inspection.width,
        height: details.image.inspection.height,
      });
    } catch (err) {
      if (signal.aborted) return;
      const status = errorStatus(err);
      const unavailable = status === 403 || status === 404;
      setSelectionGone(unavailable);
      setConfirmError(
        unavailable
          ? "选中的版本已不可用或你已无访问权限，请重新选择。"
          : `无法确认素材可用性（${
              err instanceof Error ? err.message : String(err)
            }），请重试或重新选择。`,
      );
    } finally {
      confirmation.current = null;
      if (!signal.aborted) setConfirming(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | null | undefined) => {
    const files = Array.from(fileList ?? []);
    if (!allowUpload || files.length === 0 || uploadBusy || confirming) return;
    setUploadBusy(true);
    setUploadProgress(0);
    setUploadError(null);
    const targetFolderId = scope.kind === "folder" ? scope.id : null;
    const targetFolderName =
      scope.kind === "folder"
        ? (folders.find((f) => f.assetFolderId === scope.id)?.name ?? null)
        : null;
    let uploadedCount = 0;
    try {
      for (const file of files) {
        setUploadProgress(0);
        const { asset, version } = await uploadPickerAsset(
          service,
          projectId,
          file,
          {
            mode,
            folderId: targetFolderId,
            onProgress: (fraction) => setUploadProgress(fraction),
          },
        );
        uploadedCount += 1;
        const newItem: AssetQueryItem = {
          assetId: asset.assetId,
          name: asset.name,
          defaultAltText: asset.defaultAltText,
          addedAt: version.createdAt,
          metadataVersion: `uploaded-${asset.assetId}-${version.version}`,
          folderId: targetFolderId,
          folderName: targetFolderName,
          currentVersion: {
            version: version.version,
            mediaType: version.mediaType,
            byteSize: version.byteSize,
            createdAt: version.createdAt,
            image: version.image,
          },
        };
        uploadedKeysRef.current.add(`${asset.assetId}:${version.version}`);
        setRecentUploads((prev) => [
          newItem,
          ...prev.filter((entry) => entry.assetId !== newItem.assetId),
        ]);
        selectionTouched.current = true;
        setSelected(newItem);
        setSelectionGone(false);
        setConfirmError(null);
      }
      if (uploadedCount > 0) {
        if (targetFolderId === null) {
          setUngroupedCount((count) => count + uploadedCount);
        } else {
          setFolders((prev) =>
            prev.map((folder) =>
              folder.assetFolderId === targetFolderId
                ? { ...folder, assetCount: folder.assetCount + uploadedCount }
                : folder,
            ),
          );
        }
        if (icoOnly) setIcoOnly(false);
        if (searchInput) setSearchInput("");
        if (search) setSearch("");
        setCursorStack([undefined]);
        setPageIndex(0);
        setReloadToken((token) => token + 1);
      }
    } catch (err) {
      setUploadError(uploadFailureMessage(err));
    } finally {
      setUploadBusy(false);
      setUploadProgress(0);
    }
  };

  const displayedItems = useMemo(() => {
    if (pageIndex !== 0 || search.trim() || (allowIco && icoOnly)) return items;
    const matchesScope = (item: AssetQueryItem) =>
      scope.kind === "all"
        ? true
        : scope.kind === "ungrouped"
          ? item.folderId === null
          : item.folderId === scope.id;
    const existingIds = new Set(items.map((item) => item.assetId));
    const pendingLocal = recentUploads.filter(
      (item) => matchesScope(item) && !existingIds.has(item.assetId),
    );
    return pendingLocal.length > 0 ? [...pendingLocal, ...items] : items;
  }, [items, recentUploads, pageIndex, search, allowIco, icoOnly, scope]);

  const showAltText = !hideAltText && mode === "image";
  const modeLabel = mode === "image" ? "图片" : "PDF 附件";
  const pageLabel = `第 ${pageIndex + 1} 页`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closePicker();
      }}
    >
      <DialogContent
        layout="panel"
        size="2xl"
        showCloseButton={!confirming && !uploadBusy}
        className="h-[min(700px,88dvh)]"
        aria-label={mode === "image" ? "选择图片素材" : "选择附件素材"}
        // Esc/取消之外不因误触遮罩关闭：未提交的 AltText 覆写必须保留。
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (confirming || uploadBusy) event.preventDefault();
        }}
      >
        <OverlayFocusRestorer />
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ConsoleIcon
              name={mode === "image" ? "photo_library" : "attach_file"}
              size={18}
              className="text-primary"
            />
            <span className="truncate">
              {title ?? `从项目素材库插入${modeLabel}`}
            </span>
          </DialogTitle>
        </DialogHeader>

        {/* 文件夹定位与搜索：选择器只浏览与搜索，整理动作留在素材库。 */}
        <div className="px-6 py-2.5 border-b border-border flex flex-wrap items-center justify-between gap-2 text-xs bg-secondary/30 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground shrink-0">范围</span>
            <div className="w-52">
              <SelectControl
                aria-label="素材范围"
                value={
                  scope.kind === "all"
                    ? "all"
                    : scope.kind === "ungrouped"
                      ? "ungrouped"
                      : scope.id
                }
                onChange={(value) =>
                  setScope(
                    value === "all"
                      ? { kind: "all" }
                      : value === "ungrouped"
                        ? { kind: "ungrouped" }
                        : { kind: "folder", id: value },
                  )
                }
                options={[
                  { value: "all", label: "全部素材" },
                  { value: "ungrouped", label: `未分组（${ungroupedCount}）` },
                  ...folders.map((folder) => ({
                    value: folder.assetFolderId,
                    label: folder.name,
                  })),
                ]}
              />
            </div>
            {allowIco && mode === "image" && (
              <Button
                type="button"
                size="xs"
                variant={icoOnly ? "secondary" : "outline"}
                aria-pressed={icoOnly}
                onClick={() => setIcoOnly((prev) => !prev)}
              >
                仅 .ico 图标
              </Button>
            )}
            <span className="text-muted-foreground truncate">
              {scope.kind === "all"
                ? `本页 ${displayedItems.length} 项`
                : "文件夹只用于定位"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="relative w-52 max-w-full shrink-0">
              <ConsoleIcon
                name="search"
                size={14}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
              />
              <input
                type="text"
                className="w-full h-8 pl-7 pr-2.5 text-xs bg-surface border border-input rounded-lg outline-none focus:border-ring"
                placeholder="筛选可用素材（服务端）..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                aria-label="筛选可用素材"
              />
            </div>
            {allowUpload && (
              <>
                <input
                  ref={uploadInputRef}
                  type="file"
                  accept={
                    mode === "image"
                      ? ".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml"
                      : ".pdf,application/pdf"
                  }
                  disabled={uploadBusy || confirming}
                  className="hidden"
                  aria-hidden="true"
                  tabIndex={-1}
                  data-asset-picker-upload-input="true"
                  onChange={(e) => {
                    const files = e.target.files;
                    if (files && files.length > 0) {
                      void handleUploadFiles(files);
                    }
                    e.target.value = "";
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={uploadBusy || confirming}
                  data-asset-picker-upload="true"
                  onClick={() => uploadInputRef.current?.click()}
                >
                  <ConsoleIcon name="upload" size={14} />
                  <span>
                    {uploadBusy
                      ? `上传中 ${Math.round(uploadProgress * 100)}%`
                      : mode === "image"
                        ? "上传图片"
                        : "上传附件"}
                  </span>
                </Button>
              </>
            )}
          </div>
        </div>

        {uploadError && (
          <div
            className="px-6 py-2 border-b border-destructive-border bg-destructive-surface text-destructive text-xs flex items-center justify-between gap-2 shrink-0"
            role="alert"
          >
            <span>{uploadError}</span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-auto px-1.5 py-0.5 text-destructive"
              onClick={() => setUploadError(null)}
            >
              关闭
            </Button>
          </div>
        )}

        {/* Body Grid：固定弹窗高度下自适应滚动，避免翻页/切范围抖动；支持拖入直传。 */}
        <div
          className={`flex-1 min-h-0 overflow-y-auto px-6 py-5 transition-colors ${
            uploadDragOver
              ? "bg-primary/5 ring-2 ring-inset ring-primary/30"
              : ""
          }`}
          onDragOver={
            allowUpload
              ? (e) => {
                  if (uploadBusy || confirming) return;
                  if (e.dataTransfer?.types?.includes("Files")) {
                    e.preventDefault();
                    setUploadDragOver(true);
                  }
                }
              : undefined
          }
          onDragLeave={
            allowUpload
              ? (e) => {
                  if (
                    !e.currentTarget.contains(e.relatedTarget as Node | null)
                  ) {
                    setUploadDragOver(false);
                  }
                }
              : undefined
          }
          onDrop={
            allowUpload
              ? (e) => {
                  setUploadDragOver(false);
                  if (uploadBusy || confirming) return;
                  if (e.dataTransfer?.files?.length) {
                    e.preventDefault();
                    void handleUploadFiles(e.dataTransfer.files);
                  }
                }
              : undefined
          }
        >
          {loading ? (
            <div
              className="flex items-center justify-center h-full min-h-[220px] text-muted-foreground text-xs"
              role="status"
            >
              正在加载素材库…
            </div>
          ) : error ? (
            <div
              className="flex flex-col items-center justify-center h-full min-h-[220px] text-muted-foreground text-xs gap-2"
              role="alert"
            >
              <ConsoleIcon
                name={errorStatus(error) === 403 ? "lock" : "error"}
                size={24}
                className="text-muted-foreground/50"
              />
              <span>
                {errorStatus(error) === 401
                  ? "需要登录以读取素材库（401）"
                  : errorStatus(error) === 403
                    ? "当前账号无权读取素材库（403）"
                    : error instanceof Error
                      ? error.message
                      : "读取素材库失败"}
              </span>
              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  className="h-auto p-0"
                  onClick={() => setReloadToken((token) => token + 1)}
                >
                  重试
                </Button>
                {canConnect && errorStatus(error) === 401 && (
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    className="h-auto p-0"
                    onClick={() => (window.location.hash = "#/login")}
                  >
                    重新登录
                  </Button>
                )}
              </div>
            </div>
          ) : displayedItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full min-h-[220px] text-muted-foreground text-xs gap-2">
              <ConsoleIcon
                name={mode === "image" ? "search_off" : "picture_as_pdf"}
                size={24}
                className="text-muted-foreground/50"
              />
              <span>
                {mode === "image"
                  ? "未找到可插入的图片素材"
                  : "未找到 PDF 附件素材"}
              </span>
              <div className="flex items-center gap-3">
                {search && (
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    className="h-auto p-0"
                    onClick={() => {
                      setSearchInput("");
                      setSearch("");
                    }}
                  >
                    清空搜索
                  </Button>
                )}
                {allowUpload && (
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    className="h-auto p-0"
                    disabled={uploadBusy || confirming}
                    onClick={() => uploadInputRef.current?.click()}
                  >
                    {mode === "image" ? "立即上传图片" : "立即上传 PDF"}
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {displayedItems.map((asset) => {
                const isSelected =
                  asset.assetId === selected?.assetId &&
                  asset.currentVersion.version ===
                    selected.currentVersion.version;
                const version = asset.currentVersion;
                return (
                  <button
                    key={asset.assetId}
                    type="button"
                    data-asset-picker-item={asset.assetId}
                    data-asset-picker-selected={isSelected ? "true" : "false"}
                    disabled={confirming}
                    onClick={() => handleSelectAsset(asset)}
                    className={`relative p-1.5 rounded-lg border text-left transition-[border-color,background-color,box-shadow] cursor-pointer group flex flex-col justify-between ${
                      isSelected
                        ? "border-primary bg-primary/5 ring-2 ring-primary/20"
                        : "border-border hover:border-muted-foreground/40 bg-card"
                    }`}
                  >
                    <div className="h-20 w-full rounded bg-secondary/40 border border-border/60 overflow-hidden flex items-center justify-center relative">
                      <LazyAssetPreview
                        assetId={asset.assetId}
                        version={version.version}
                        mediaType={version.mediaType}
                        image={version.image}
                        alt={asset.defaultAltText || asset.name}
                        loadPreview={(signal) =>
                          service.getAssetVersionPreview(
                            asset.assetId,
                            version.version,
                            "thumbnail",
                            signal,
                          )
                        }
                        loadVector={(signal) =>
                          service.getAssetVersionContent(
                            asset.assetId,
                            version.version,
                            signal,
                          )
                        }
                        imageClassName="w-full h-full object-contain"
                        iconClassName="text-muted-foreground"
                        iconSize={28}
                      />
                      <span className="absolute bottom-1 right-1 text-[9px] font-mono bg-slate-900/85 backdrop-blur-xs text-white px-1 rounded shadow-xs">
                        v{version.version}
                      </span>
                    </div>

                    <div className="mt-1.5 min-w-0">
                      <span
                        className="text-[11px] font-medium text-foreground truncate block"
                        title={asset.name}
                      >
                        {asset.name}
                      </span>
                      <span className="text-[10px] text-muted-foreground truncate block">
                        {scope.kind !== "folder" && asset.folderName
                          ? `📁 ${asset.folderName}`
                          : describeSourceDimensions(version.image)}
                      </span>
                    </div>

                    {isSelected && (
                      <span className="absolute top-2 right-2 w-4 h-4 bg-primary rounded-full text-primary-foreground flex items-center justify-center shadow-xs">
                        <ConsoleIcon name="check" size={12} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Cursor paging */}
        <div className="px-4 py-2 border-t border-border flex items-center justify-between text-[11px] text-muted-foreground bg-card shrink-0">
          <span>
            {pageLabel} · 本页 {displayedItems.length} 项
            <span className="text-muted-foreground">
              （服务端未提供同范围总数，仅按游标翻页）
            </span>
          </span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handlePreviousPage}
              disabled={pageIndex === 0 || loading}
            >
              <ConsoleIcon name="chevron_left" size={14} />
              上一页
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleNextPage}
              disabled={!nextCursor || loading}
            >
              下一页
              <ConsoleIcon name="chevron_right" size={14} />
            </Button>
          </div>
        </div>

        {/* AltText override & selected asset summary */}
        <div className="px-6 py-3 bg-secondary/20 border-t border-border space-y-2.5 shrink-0">
          {showAltText && (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted-foreground font-medium shrink-0">
                已配 Alt:
              </span>
              <input
                type="text"
                aria-label="已配 Alt"
                className="flex-1 h-8 px-2.5 text-xs bg-surface border border-input rounded-lg outline-none focus:border-ring"
                placeholder={
                  selected
                    ? `默认: “${selected.defaultAltText || "无"}”`
                    : "留空为默认"
                }
                value={altText ?? selected?.defaultAltText ?? ""}
                disabled={confirming}
                onChange={(e) => setAltText(e.target.value)}
              />
              {altText !== undefined && (
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  className="h-auto shrink-0 p-0"
                  disabled={confirming}
                  onClick={() => setAltText(undefined)}
                >
                  恢复默认
                </Button>
              )}
            </div>
          )}

          {confirmError && (
            <p className="text-xs text-destructive" role="alert">
              {confirmError}
            </p>
          )}

          {selected && !selectionGone && (
            <div className="flex items-center justify-between gap-2 p-2 rounded-lg border border-border bg-card">
              <div className="min-w-0 text-xs text-muted-foreground">
                <p
                  className="font-medium text-foreground truncate"
                  title={selected.name}
                >
                  {selected.name}
                </p>
                <p className="font-mono text-[11px] text-muted-foreground">
                  精确版本 v{selected.currentVersion.version} ·{" "}
                  {selected.currentVersion.mediaType} ·{" "}
                  {formatByteSize(selected.currentVersion.byteSize)} ·{" "}
                  {describeSourceDimensions(selected.currentVersion.image)}
                </p>
              </div>
              {mode === "image" ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setDownloadError(null);
                    setViewerTarget({
                      assetId: selected.assetId,
                      version: selected.currentVersion.version,
                      mediaType: selected.currentVersion.mediaType,
                      name: selected.name,
                      alt:
                        altText ?? (selected.defaultAltText || selected.name),
                      image: selected.currentVersion.image,
                    });
                  }}
                  data-asset-viewer-trigger={selected.assetId}
                  aria-label="查看大图"
                  className="shrink-0"
                >
                  <ConsoleIcon name="open_in_full" size={14} />
                  查看大图
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleDownloadSelected()}
                  disabled={downloadBusy}
                  data-asset-download={selected.assetId}
                  className="shrink-0"
                >
                  <ConsoleIcon name="download" size={14} />
                  {downloadBusy ? "下载中…" : "下载附件"}
                </Button>
              )}
            </div>
          )}
          {downloadError && (
            <p className="text-xs text-destructive" role="alert">
              {downloadError}
            </p>
          )}
        </div>

        <DialogFooter className="sm:justify-between">
          <p className="text-xs text-muted-foreground">
            {!showAltText
              ? mode === "image"
                ? "选择项目素材库中的安全图片，构建快照时将冻结当前精确版本"
                : "选择项目素材库中的 PDF 附件，构建快照时将冻结当前精确版本"
              : altText !== undefined
                ? "当前为节点独立覆写，不会修改素材库元数据"
                : "继承素材库默认 AltText，节点不保存独立副本"}
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={confirming || uploadBusy}
              onClick={closePicker}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={!selected || selectionGone || confirming || uploadBusy}
              onClick={() => void handleConfirm()}
            >
              <ConsoleIcon name="add" size={16} />
              <span>
                {confirmLabel ?? (mode === "image" ? "插入图片" : "插入附件")}
                {confirming ? "…" : ""}
              </span>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>

      {viewerTarget && (
        <AssetViewer
          assetId={viewerTarget.assetId}
          version={viewerTarget.version}
          mediaType={viewerTarget.mediaType}
          name={viewerTarget.name}
          alt={viewerTarget.alt}
          image={viewerTarget.image}
          service={service}
          onClose={() => setViewerTarget(null)}
        />
      )}
    </Dialog>
  );
};
