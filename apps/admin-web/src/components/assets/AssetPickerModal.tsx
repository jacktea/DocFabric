import React, { useState, useEffect, useMemo } from "react";
import type { Asset, AssetService } from "../../services/assetService.ts";
import {
  FixtureAssetService,
  HttpAssetService,
} from "../../services/assetService.ts";
import { Icon } from "../common/Icon.tsx";
import { useDialogAccessibility } from "../common/dialogA11y.ts";
import { CoreConnectDialog } from "../common/CoreConnectDialog.tsx";
import {
  coreBaseUrl,
  coreHeaders,
  useCoreConnection,
} from "../common/CoreConnection.tsx";
import { errorStatus } from "../common/listStates.ts";
import { AssetPreview } from "./AssetPreview.tsx";

export interface AssetPickerResult {
  assetId: string;
  altText?: string;
  assetName: string;
  /** Exact current version at selection time (publication pins assetId+version). */
  assetVersion: number;
}

interface AssetPickerModalProps {
  projectId: string;
  assetService?: AssetService;
  initialAssetId?: string;
  initialAltText?: string;
  /** ?demo=fixture keeps the T009 offline picker; default is real Core. */
  demo?: boolean;
  onSelect: (result: AssetPickerResult) => void;
  onClose: () => void;
}

export const AssetPickerModal: React.FC<AssetPickerModalProps> = ({
  projectId,
  assetService,
  initialAssetId,
  initialAltText,
  demo = false,
  onSelect,
  onClose,
}) => {
  const { connection, connect } = useCoreConnection();
  const demoMode = demo && connection === null;
  const baseService = useMemo(
    () =>
      assetService ??
      (demoMode
        ? new FixtureAssetService()
        : new HttpAssetService(
            coreBaseUrl(connection),
            coreHeaders(connection),
          )),
    [assetService, demoMode, connection],
  );
  const [service, setService] = useState<AssetService>(baseService);
  useEffect(() => setService(baseService), [baseService]);
  const canConnect = !assetService;
  const [connectOpen, setConnectOpen] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(
    initialAssetId ?? null,
  );
  const [altText, setAltText] = useState(initialAltText ?? "");
  const [isOverridden, setIsOverridden] = useState(
    initialAltText !== undefined,
  );

  // 键盘收敛（P2-T013）：焦点移入/Tab 循环/Esc 关闭/关闭后焦点恢复。
  const overlayRef = useDialogAccessibility({ onClose });

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    service
      .listAssets(projectId, { search: search.trim() || undefined, limit: 30 })
      .then((res) => {
        if (!active) return;
        setAssets(res.items);
        if (!selectedAssetId && res.items.length > 0) {
          const first = res.items[0];
          setSelectedAssetId(first.assetId);
          if (initialAltText === undefined) {
            setAltText(first.defaultAltText);
          }
        }
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setAssets([]);
        setError(err);
        setLoading(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, search, service]);

  const selectedAsset = assets.find((a) => a.assetId === selectedAssetId);

  const handleSelectAsset = (asset: Asset) => {
    setSelectedAssetId(asset.assetId);
    if (!isOverridden) {
      setAltText(asset.defaultAltText);
    }
  };

  const handleConfirm = () => {
    if (!selectedAsset) return;
    onSelect({
      assetId: selectedAsset.assetId,
      altText:
        isOverridden && altText !== selectedAsset.defaultAltText
          ? altText
          : undefined,
      assetName: selectedAsset.name,
      assetVersion: selectedAsset.currentVersion,
    });
  };

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-label="从项目素材库插入"
    >
      <div className="w-full max-w-2xl bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px] text-indigo-600">
              photo_library
            </span>
            <h3 className="font-semibold text-slate-800 text-sm">
              从项目素材库插入
            </h3>
          </div>
          <div className="relative w-52">
            <span className="material-symbols-outlined absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 text-[14px]">
              search
            </span>
            <input
              type="text"
              className="w-full h-7 pl-6 pr-2 text-xs bg-slate-50 border border-slate-200 rounded-md outline-none focus:border-indigo-600 focus:bg-white"
              placeholder="筛选可用素材..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="筛选可用素材"
            />
          </div>
        </div>

        {/* Body Grid */}
        <div className="flex-1 overflow-y-auto p-4 min-h-[220px]">
          {loading ? (
            <div className="flex items-center justify-center h-40 text-slate-400 text-xs">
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
              {canConnect && (
                <button
                  type="button"
                  onClick={() => setConnectOpen(true)}
                  className="mt-1 text-indigo-600 hover:underline text-[11px]"
                >
                  连接 Core API
                </button>
              )}
            </div>
          ) : assets.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-40 text-slate-400 text-xs">
              <Icon
                name="search_off"
                size={24}
                className="mb-1 text-slate-300"
              />
              <span>未找到符合条件的素材</span>
            </div>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-3">
              {assets.map((asset) => {
                const isSelected = asset.assetId === selectedAssetId;
                return (
                  <button
                    key={asset.assetId}
                    type="button"
                    onClick={() => handleSelectAsset(asset)}
                    className={`relative p-1.5 rounded-lg border text-left transition-all cursor-pointer group flex flex-col justify-between ${
                      isSelected
                        ? "border-indigo-600 bg-indigo-50/50 ring-2 ring-indigo-500/20"
                        : "border-slate-200 hover:border-slate-300 bg-white"
                    }`}
                  >
                    {/* Thumbnail — real version bytes via service fetch →
                        Blob URL (P2-T016); no filename guessing. */}
                    <div className="h-20 w-full rounded bg-slate-900 overflow-hidden flex items-center justify-center relative">
                      <AssetPreview
                        assetId={asset.assetId}
                        version={asset.currentVersion}
                        mediaTypeHint={asset.mediaType}
                        alt={asset.defaultAltText || asset.name}
                        load={() =>
                          service.getAssetVersionContent(
                            asset.assetId,
                            asset.currentVersion,
                          )
                        }
                        iconClassName="text-white/80"
                        iconSize={28}
                      />
                      <span className="absolute bottom-1 right-1 text-[9px] font-mono bg-black/60 text-white px-1 rounded">
                        v{asset.currentVersion}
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
                        {asset.dimensions ??
                          (service.capabilities.dimensions
                            ? "1920 × 1080"
                            : "尺寸未提供")}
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
                selectedAsset
                  ? `默认: “${selectedAsset.defaultAltText || "无"}”`
                  : "留空为默认"
              }
              value={altText}
              onChange={(e) => {
                setAltText(e.target.value);
                setIsOverridden(true);
              }}
            />
            {isOverridden && (
              <button
                type="button"
                className="text-indigo-600 hover:underline text-[11px] shrink-0 cursor-pointer"
                onClick={() => {
                  setAltText(selectedAsset?.defaultAltText ?? "");
                  setIsOverridden(false);
                }}
              >
                恢复默认
              </button>
            )}
          </div>

          <div className="flex items-center justify-between pt-1">
            <p className="text-[11px] text-slate-400">
              {isOverridden && altText !== selectedAsset?.defaultAltText
                ? "当前为节点独立覆写，不会修改素材库元数据"
                : "继承素材库默认 AltText，节点不保存独立副本"}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="h-7 px-3 rounded border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-100"
                onClick={onClose}
              >
                取消
              </button>
              <button
                type="button"
                disabled={!selectedAsset}
                className="h-7 px-3.5 rounded bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1 shadow-xs cursor-pointer"
                onClick={handleConfirm}
              >
                <span className="material-symbols-outlined text-[14px]">
                  add
                </span>
                <span>插入图片</span>
              </button>
            </div>
          </div>
        </div>
      </div>
      {connectOpen && (
        <CoreConnectDialog
          onClose={() => setConnectOpen(false)}
          onConnect={(next) => {
            connect(next);
            setConnectOpen(false);
          }}
          note="选择器按当前项目读取授权素材；插入时使用该素材的精确 assetId，发布解析固定 (assetId, version) 快照。"
        />
      )}
    </div>
  );
};
