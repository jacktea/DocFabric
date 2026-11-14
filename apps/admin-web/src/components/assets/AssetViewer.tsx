import React, { useEffect, useRef, useState } from "react";
import type {
  AssetService,
  CoreAssetImageInfo,
} from "../../services/assetService.ts";
import { useDialogAccessibility } from "../common/dialogA11y.ts";
import { AssetPreview } from "./AssetPreview.tsx";
import { base64ToBlob, isDirectVectorPreview } from "./assetPreview.ts";

const MIN_SCALE = 1;
const MAX_SCALE = 8;
const ZOOM_STEP = 1.25;

export interface AssetViewerProps {
  assetId: string;
  /** 打开查看器时捕获的精确版本；并发替换不会改变它。 */
  version: number;
  /** 当前最新版本（仅用于提示“已有新版本”，不切换查看目标）。 */
  latestVersion?: number;
  mediaType?: string;
  name: string;
  alt: string;
  image?: CoreAssetImageInfo | null;
  service: AssetService;
  onClose: () => void;
}

/**
 * 管理详情与选择器共用的显式全屏查看器（P2-T040）。
 *
 * - 默认适应窗口并读取 large 衍生预览，绝不隐式读取精确版本原件。
 * - 适应窗口 / 放大 / 缩小 / 拖动 / 复位 / Esc；关闭后焦点回到触发控件。
 * - 查看目标在打开时固定为精确版本；替换或刷新列表不会把已打开的预览
 *   切到别的版本。只有用户点“查看原图”或“下载”才请求 /content。
 */
export const AssetViewer: React.FC<AssetViewerProps> = ({
  assetId,
  version,
  latestVersion,
  mediaType,
  name,
  alt,
  image,
  service,
  onClose,
}) => {
  const overlayRef = useDialogAccessibility({ onClose });
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [mode, setMode] = useState<"preview" | "original">("preview");
  const [refreshedImage, setRefreshedImage] = useState<CoreAssetImageInfo>();
  const [previewStatusError, setPreviewStatusError] = useState(false);
  const [previewRetry, setPreviewRetry] = useState(0);
  const originalRequest = useRef<AbortController | null>(null);
  useEffect(() => () => originalRequest.current?.abort(), []);

  const [originalUrl, setOriginalUrl] = useState<string | null>(null);
  const [originalBusy, setOriginalBusy] = useState(false);
  const [originalError, setOriginalError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const reset = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  const zoom = (next: number) => {
    const bounded = Math.min(MAX_SCALE, Math.max(MIN_SCALE, next));
    setScale(bounded);
    if (bounded === MIN_SCALE) setOffset({ x: 0, y: 0 });
  };

  // 原图 object URL 只在本查看器存续期间有效。
  useEffect(
    () => () => {
      if (originalUrl) URL.revokeObjectURL(originalUrl);
    },
    [originalUrl],
  );

  // An open viewer keeps its exact version while the Worker finishes it.
  // Poll metadata while this exact version is awaiting inspection or preview.
  const initialPreviewState = image?.previewState;
  useEffect(() => {
    if (
      initialPreviewState &&
      initialPreviewState !== "pending" &&
      initialPreviewState !== "retrying"
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const exact = await service.getAssetVersion(assetId, version, signal);
        if (signal.aborted) return;
        setRefreshedImage(exact.image);
        if (
          exact.image.previewState === "pending" ||
          exact.image.previewState === "retrying"
        )
          timer = setTimeout(() => void refresh(), 1000);
      } catch {
        if (!signal.aborted) setPreviewStatusError(true);
      }
    };
    timer = setTimeout(() => void refresh(), 1000);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [assetId, version, initialPreviewState, previewRetry, service]);

  // body 滚动锁：查看器存续期间页面不可滚动（关闭还原）。
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  // 滚轮缩放：仅查看器内生效，不泄漏给背景页面。
  useEffect(() => {
    const host = overlayRef.current;
    if (!host) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const direction = event.deltaY < 0 ? 1 : -1;
      setScale((current) => {
        const next = Math.min(
          MAX_SCALE,
          Math.max(
            MIN_SCALE,
            current * (direction > 0 ? ZOOM_STEP : 1 / ZOOM_STEP),
          ),
        );
        if (next === MIN_SCALE) setOffset({ x: 0, y: 0 });
        return next;
      });
    };
    host.addEventListener("wheel", onWheel, { passive: false });
    return () => host.removeEventListener("wheel", onWheel);
  }, [overlayRef]);

  const readOriginal = async (action: "view" | "download") => {
    if (originalRequest.current) return;
    if (action === "view" && originalUrl) {
      setMode((current) => (current === "original" ? "preview" : "original"));
      reset();
      return;
    }
    const controller = new AbortController();
    originalRequest.current = controller;
    setOriginalBusy(true);
    setOriginalError(null);
    try {
      const content = await service.getAssetVersionContent(
        assetId,
        version,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(
        base64ToBlob(content.content, content.mediaType),
      );
      if (action === "view") {
        setOriginalUrl(url);
        setMode("original");
        reset();
      } else {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      if (!controller.signal.aborted)
        setOriginalError(
          (action === "view" ? "原图读取失败：" : "下载失败：") +
            (err instanceof Error ? err.message : String(err)),
        );
    } finally {
      if (!controller.signal.aborted) setOriginalBusy(false);
      originalRequest.current = null;
    }
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (scale <= MIN_SCALE) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setOffset({
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    });
  };
  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // Esc 由 useDialogAccessibility 处理；这里只处理查看器的缩放键。
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoom(scale * ZOOM_STEP);
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      zoom(scale / ZOOM_STEP);
    } else if (event.key === "0") {
      event.preventDefault();
      reset();
    }
  };

  const hasNewerVersion =
    latestVersion !== undefined && latestVersion > version;
  const effectiveImage = refreshedImage ?? image;
  const directVector = isDirectVectorPreview(effectiveImage, mediaType);

  return (
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-label="全屏查看素材"
      data-asset-viewer="true"
      data-asset-viewer-version={version}
      data-asset-viewer-mode={mode}
      data-asset-viewer-scale={scale.toFixed(2)}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-[70] flex flex-col bg-slate-950/95 text-white"
    >
      <header className="flex flex-wrap items-center gap-2 px-4 py-2 border-b border-white/10 bg-slate-900/80">
        <div className="min-w-0 mr-auto">
          <p className="text-sm font-medium truncate" title={name}>
            {name}
          </p>
          <p className="text-[11px] text-slate-400 font-mono">
            精确版本 v{version}
            {mode === "original"
              ? " · 原图字节"
              : directVector
                ? " · SVG 原图直览"
                : " · 大图预览"}
            {hasNewerVersion ? ` · 最新已到 v${latestVersion}` : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={() => zoom(scale / ZOOM_STEP)}
          disabled={scale <= MIN_SCALE}
          aria-label="缩小"
          data-asset-viewer-action="zoom-out"
          className="h-8 px-2.5 rounded border border-white/20 hover:bg-white/10 disabled:opacity-40 text-xs"
        >
          缩小
        </button>
        <span className="text-[11px] font-mono text-slate-300 w-12 text-center">
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          onClick={() => zoom(scale * ZOOM_STEP)}
          disabled={scale >= MAX_SCALE}
          aria-label="放大"
          data-asset-viewer-action="zoom-in"
          className="h-8 px-2.5 rounded border border-white/20 hover:bg-white/10 disabled:opacity-40 text-xs"
        >
          放大
        </button>
        <button
          type="button"
          onClick={reset}
          aria-label="复位"
          data-asset-viewer-action="reset"
          className="h-8 px-2.5 rounded border border-white/20 hover:bg-white/10 text-xs"
        >
          适应窗口
        </button>
        {!directVector && (
          <button
            type="button"
            onClick={() => void readOriginal("view")}
            disabled={originalBusy}
            aria-label={mode === "original" ? "返回大图预览" : "查看原图"}
            data-asset-viewer-action="original"
            className="h-8 px-2.5 rounded border border-emerald-400/50 text-emerald-200 hover:bg-emerald-500/10 disabled:opacity-40 text-xs"
          >
            {originalBusy && !originalUrl
              ? "读取原图中…"
              : mode === "original"
                ? "返回预览"
                : "查看原图"}
          </button>
        )}
        <button
          type="button"
          onClick={() => void readOriginal("download")}
          disabled={originalBusy}
          aria-label="下载"
          data-asset-viewer-action="download"
          className="h-8 px-2.5 rounded border border-white/20 hover:bg-white/10 disabled:opacity-40 text-xs"
        >
          下载
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭大图"
          data-asset-viewer-action="close"
          className="h-8 px-3 rounded bg-white/10 hover:bg-white/20 text-xs font-medium"
        >
          关闭 (Esc)
        </button>
      </header>

      {originalError && (
        <p
          role="alert"
          className="px-4 py-2 text-xs text-rose-200 bg-rose-950/60 border-b border-rose-500/30"
        >
          {originalError}
        </p>
      )}

      <div
        className={`relative min-h-0 flex-1 touch-none overflow-hidden flex items-center justify-center p-6 select-none ${
          scale > MIN_SCALE
            ? dragging
              ? "cursor-grabbing"
              : "cursor-grab"
            : "cursor-default"
        }`}
        data-asset-viewer-stage="true"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div
          className={dragging ? "" : "transition-transform duration-150"}
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
            transformOrigin: "center center",
            width: "100%",
            height: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {mode === "original" && originalUrl ? (
            <img
              src={originalUrl}
              alt={alt}
              data-asset-viewer-image="original"
              className="max-h-full max-w-full object-contain"
              draggable={false}
              onError={() => {
                setMode("preview");
                setOriginalUrl(null);
                setOriginalError("浏览器无法显示该版本的原图，可下载源文件。");
              }}
            />
          ) : previewStatusError ? (
            <button
              type="button"
              className="text-sm underline"
              onClick={() => {
                setPreviewStatusError(false);
                setPreviewRetry((retry) => retry + 1);
              }}
            >
              预览状态读取失败，重试
            </button>
          ) : (
            <AssetPreview
              assetId={assetId}
              version={version}
              mediaType={mediaType}
              image={effectiveImage}
              alt={alt}
              variant="large"
              loadPreview={(signal) =>
                service.getAssetVersionPreview(
                  assetId,
                  version,
                  "large",
                  signal,
                )
              }
              loadVector={(signal) =>
                service.getAssetVersionContent(assetId, version, signal)
              }
              imageClassName={
                directVector
                  ? "w-full h-full object-contain"
                  : "max-h-full max-w-full object-contain"
              }
              iconClassName="text-slate-400"
              iconSize={72}
            />
          )}
        </div>
      </div>

      <footer className="px-4 py-1.5 border-t border-white/10 text-[10px] text-slate-400 flex items-center gap-3">
        <span>滚轮或 + / − 缩放，拖动平移，0 适应窗口，Esc 关闭。</span>
        <span className="ml-auto font-mono">
          {directVector
            ? "SVG 无需转换，直接读取精确版本原图预览与下载。"
            : "默认只读衍生预览；只有“查看原图”或“下载”读取精确版本原件。"}
        </span>
      </footer>
    </div>
  );
};
