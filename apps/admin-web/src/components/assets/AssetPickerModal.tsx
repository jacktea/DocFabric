import React, { useState, useEffect, useMemo, useRef } from "react";
import type {
  AssetQueryItem,
  AssetService,
  CoreAssetFolderSummary,
  CoreAssetVersionDetails,
} from "../../services/assetService.ts";
import {
  FixtureAssetService,
  HttpAssetService,
} from "../../services/assetService.ts";
import { Icon } from "../common/Icon.tsx";
import { UiSelect } from "../common/Select.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";

import { DEFAULT_API_BASE_URL, NO_HEADERS } from "../../services/http";
import { errorStatus } from "../common/listStates.ts";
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
  initialAssetId?: string;
  initialAltText?: string;
  /** ?demo=fixture keeps the T009 offline picker; default is real Core. */
  demo?: boolean;
  onSelect: (result: AssetPickerResult) => void;
  onClose: () => void;
}

function isEligible(mode: AssetPickerMode, version: CoreAssetVersionDetails) {
  return mode === "image"
    ? version.image.inspection.canInsertImage
    : version.mediaType === "application/pdf";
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
  initialAssetId,
  initialAltText,
  demo = false,
  onSelect,
  onClose,
}) => {
  const demoMode = demo;
  const service = useMemo(
    () =>
      assetService ??
      (demoMode
        ? new FixtureAssetService()
        : new HttpAssetService(DEFAULT_API_BASE_URL, NO_HEADERS)),
    [assetService, demoMode],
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
  useEffect(() => () => confirmation.current?.abort(), []);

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
      URL.revokeObjectURL(url);
    } catch (err) {
      setDownloadError(
        "下载失败：" + (err instanceof Error ? err.message : String(err)),
      );
    } finally {
      setDownloadBusy(false);
    }
  };

  // 键盘收敛（P2-T013）：焦点移入/Tab 循环/Esc 关闭/关闭后焦点恢复。
  const closePicker = () => {
    confirmation.current?.abort();
    onClose();
  };
  const overlayRef = useDialogAccessibility({ onClose: closePicker });

  useEffect(() => {
    const timer = setTimeout(
      () => setSearch(searchInput),
      PICKER_SEARCH_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Project / 模式 / 搜索变化：回到第一页（第一渲染即不带旧游标）。
  const scopeKey = scope.kind === "folder" ? `folder:${scope.id}` : scope.kind;
  const queryKey = `${projectId}|${mode}|${search}|${scopeKey}`;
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
        ? { canInsertImage: true as const }
        : { mediaType: "application/pdf" }),
      folderId: scope.kind === "folder" ? scope.id : undefined,
      scope: scope.kind === "ungrouped" ? ("ungrouped" as const) : undefined,
      sort: "updatedAt" as const,
      direction: "desc" as const,
      cursor: cursorScope === queryKey ? cursorStack[pageIndex] : undefined,
      limit: PICKER_PAGE_SIZE,
    }),
    [mode, search, scope, cursorStack, pageIndex, cursorScope, queryKey],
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
          !isEligible(mode, version)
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
  }, [initialAssetId, projectId, mode, service]);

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
      if (!isEligible(mode, details)) {
        setSelectionGone(true);
        setConfirmError(
          mode === "image"
            ? "选中的版本已不可插入图片，请重新选择。"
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

  const modeLabel = mode === "image" ? "图片" : "PDF 附件";
  const pageLabel = `第 ${pageIndex + 1} 页`;

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === "image" ? "选择图片素材" : "选择附件素材"}
    >
      <div className="w-full max-w-2xl bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="material-symbols-outlined text-[18px] text-indigo-600">
              {mode === "image" ? "photo_library" : "attach_file"}
            </span>
            <h3 className="font-semibold text-slate-800 text-sm truncate">
              从项目素材库插入{modeLabel}
            </h3>
          </div>
          <div className="relative w-52 shrink-0">
            <span className="material-symbols-outlined absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 text-[14px]">
              search
            </span>
            <input
              type="text"
              className="w-full h-7 pl-6 pr-2 text-xs bg-slate-50 border border-slate-200 rounded-md outline-none focus:border-indigo-600 focus:bg-white"
              placeholder="筛选可用素材（服务端）..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              aria-label="筛选可用素材"
            />
          </div>
        </div>

        {/* 文件夹定位：选择器只浏览与搜索，整理动作留在素材库。 */}
        <div className="px-4 py-2 border-b border-slate-100 flex items-center gap-2 text-[11px] bg-slate-50/60">
          <span className="text-slate-500 shrink-0">范围</span>
          <div className="w-52">
            <UiSelect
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
          <span className="text-slate-400 truncate">
            文件夹只用于定位；请到素材库整理
          </span>
        </div>

        {/* Body Grid：只按当前页渲染，缩略图由可视范围懒加载。 */}
        <div className="flex-1 overflow-y-auto p-4 min-h-[220px]">
          {loading ? (
            <div
              className="flex items-center justify-center h-40 text-slate-400 text-xs"
              role="status"
            >
              正在加载素材库…
            </div>
          ) : error ? (
            <div
              className="flex flex-col items-center justify-center h-40 text-slate-500 text-xs gap-2"
              role="alert"
            >
              <Icon
                name={errorStatus(error) === 403 ? "lock" : "error"}
                size={24}
                className="text-slate-300"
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
                <button
                  type="button"
                  onClick={() => setReloadToken((token) => token + 1)}
                  className="mt-1 text-indigo-600 hover:underline text-[11px]"
                >
                  重试
                </button>
                {canConnect && errorStatus(error) === 401 && (
                  <button
                    type="button"
                    onClick={() => (window.location.hash = "#/login")}
                    className="mt-1 text-indigo-600 hover:underline text-[11px]"
                  >
                    重新登录
                  </button>
                )}
              </div>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-40 text-slate-400 text-xs">
              <Icon
                name={mode === "image" ? "search_off" : "picture_as_pdf"}
                size={24}
                className="mb-1 text-slate-300"
              />
              <span>
                {mode === "image"
                  ? "未找到可插入的图片素材"
                  : "未找到 PDF 附件素材"}
              </span>
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput("");
                    setSearch("");
                  }}
                  className="mt-1 text-indigo-600 hover:underline text-[11px]"
                >
                  清空搜索
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {items.map((asset) => {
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
                    className={`relative p-1.5 rounded-lg border text-left transition-all cursor-pointer group flex flex-col justify-between ${
                      isSelected
                        ? "border-indigo-600 bg-indigo-50/50 ring-2 ring-indigo-500/20"
                        : "border-slate-200 hover:border-slate-300 bg-white"
                    }`}
                  >
                    <div className="h-20 w-full rounded bg-slate-50 border border-slate-100 overflow-hidden flex items-center justify-center relative">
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
                        iconClassName="text-slate-400"
                        iconSize={28}
                      />
                      <span className="absolute bottom-1 right-1 text-[9px] font-mono bg-slate-900/60 backdrop-blur-xs text-white px-1 rounded shadow-xs">
                        v{version.version}
                      </span>
                    </div>

                    <div className="mt-1.5 min-w-0">
                      <span
                        className="text-[11px] font-medium text-slate-800 truncate block"
                        title={asset.name}
                      >
                        {asset.name}
                      </span>
                      <span className="text-[10px] text-slate-400 truncate block">
                        {scope.kind !== "folder" && asset.folderName
                          ? `📁 ${asset.folderName}`
                          : describeSourceDimensions(version.image)}
                      </span>
                    </div>

                    {isSelected && (
                      <span className="absolute top-2 right-2 w-4 h-4 bg-indigo-600 rounded-full text-white flex items-center justify-center shadow-xs">
                        <span className="material-symbols-outlined text-[12px]">
                          check
                        </span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Cursor paging */}
        <div className="px-4 py-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 bg-white">
          <span>
            {pageLabel} · 本页 {items.length} 项
            <span className="text-slate-400">
              （服务端未提供同范围总数，仅按游标翻页）
            </span>
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handlePreviousPage}
              disabled={pageIndex === 0 || loading}
              className="h-7 px-2 border border-slate-200 rounded text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed bg-white flex items-center gap-0.5"
            >
              <span className="material-symbols-outlined text-[14px]">
                chevron_left
              </span>
              上一页
            </button>
            <button
              type="button"
              onClick={handleNextPage}
              disabled={!nextCursor || loading}
              className="h-7 px-2 border border-slate-200 rounded text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed bg-white flex items-center gap-0.5"
            >
              下一页
              <span className="material-symbols-outlined text-[14px]">
                chevron_right
              </span>
            </button>
          </div>
        </div>

        {/* Footer AltText override & Action controls */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 space-y-3">
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-600 font-medium shrink-0">
              已配 Alt:
            </span>
            <input
              type="text"
              aria-label="已配 Alt"
              className="flex-1 h-7 px-2.5 text-xs bg-white border border-slate-200 rounded-md outline-none focus:border-indigo-600"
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
              <button
                type="button"
                className="text-indigo-600 hover:underline text-[11px] shrink-0 cursor-pointer"
                disabled={confirming}
                onClick={() => setAltText(undefined)}
              >
                恢复默认
              </button>
            )}
          </div>

          {confirmError && (
            <p className="text-[11px] text-rose-600" role="alert">
              {confirmError}
            </p>
          )}

          {selected && !selectionGone && (
            <div className="flex items-center justify-between gap-2 p-2 rounded border border-slate-200 bg-white">
              <div className="min-w-0 text-[11px] text-slate-500">
                <p
                  className="font-medium text-slate-800 truncate"
                  title={selected.name}
                >
                  {selected.name}
                </p>
                <p className="font-mono text-[10px] text-slate-500">
                  精确版本 v{selected.currentVersion.version} ·{" "}
                  {selected.currentVersion.mediaType} ·{" "}
                  {formatByteSize(selected.currentVersion.byteSize)} ·{" "}
                  {describeSourceDimensions(selected.currentVersion.image)}
                </p>
              </div>
              {mode === "image" ? (
                <button
                  type="button"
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
                  className="h-7 px-2.5 rounded border border-slate-300 text-[11px] text-slate-700 hover:bg-slate-100 flex items-center gap-1 shrink-0"
                >
                  <span className="material-symbols-outlined text-[14px]">
                    open_in_full
                  </span>
                  查看大图
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleDownloadSelected()}
                  disabled={downloadBusy}
                  data-asset-download={selected.assetId}
                  className="h-7 px-2.5 rounded border border-slate-300 text-[11px] text-slate-700 hover:bg-slate-100 disabled:opacity-40 flex items-center gap-1 shrink-0"
                >
                  <span className="material-symbols-outlined text-[14px]">
                    download
                  </span>
                  {downloadBusy ? "下载中…" : "下载附件"}
                </button>
              )}
            </div>
          )}
          {downloadError && (
            <p className="text-[11px] text-rose-600" role="alert">
              {downloadError}
            </p>
          )}

          <div className="flex items-center justify-between pt-1">
            <p className="text-[11px] text-slate-400">
              {altText !== undefined
                ? "当前为节点独立覆写，不会修改素材库元数据"
                : "继承素材库默认 AltText，节点不保存独立副本"}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="h-7 px-3 rounded border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-100"
                onClick={closePicker}
              >
                取消
              </button>
              <button
                type="button"
                disabled={!selected || selectionGone || confirming}
                className="h-7 px-3.5 rounded bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1 shadow-xs cursor-pointer"
                onClick={() => void handleConfirm()}
              >
                <span className="material-symbols-outlined text-[14px]">
                  add
                </span>
                <span>
                  {mode === "image" ? "插入图片" : "插入附件"}
                  {confirming ? "…" : ""}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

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
    </div>
  );
};
