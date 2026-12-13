import React, { useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogContent } from "@docfabric/ui";
import type {
  AssetService,
  CoreAssetImageInfo,
} from "../../services/assetService.ts";
import { OverlayFocusRestorer } from "../patterns/index.ts";
import { AssetPreview } from "./AssetPreview.tsx";
import { base64ToBlob, isDirectVectorPreview } from "./assetPreview.ts";
import { startAdaptivePoll } from "../../utils/adaptivePoll.ts";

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
 * - 适应窗口 / 放大 / 缩小 / 拖动 / 复位 / Esc；关闭后焦点回到触发控件
 *   （由 Radix Dialog 的 onCloseAutoFocus 保证，嵌套时只有栈顶响应 Esc）。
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
  const contentRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [mode, setMode] = useState<"preview" | "original">("preview");
  const [refreshedImage, setRefreshedImage] = useState<CoreAssetImageInfo>();
  const [previewStatusError, setPreviewStatusError] = useState(false);
  const [previewRetry, setPreviewRetry] = useState(0);
  const originalRequest = useRef<AbortController | null>(null);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const releaseTimersRef = useRef<number[]>([]);
  const releaseObjectUrl = (url: string, delayMs = 0) => {
    const release = () => {
      if (!objectUrlsRef.current.delete(url)) return;
      URL.revokeObjectURL(url);
    };
    if (delayMs > 0) {
      const timer = window.setTimeout(() => {
        releaseTimersRef.current = releaseTimersRef.current.filter(
          (item) => item !== timer,
        );
        release();
      }, delayMs);
      releaseTimersRef.current.push(timer);
    } else {
      release();
    }
  };
  useEffect(
    () => () => {
      // Closing the viewer must abort an in-flight original read and revoke
      // every URL created by this instance, including URLs created just
      // before unmount but never committed to state.
      originalRequest.current?.abort();
      for (const timer of releaseTimersRef.current) window.clearTimeout(timer);
      releaseTimersRef.current = [];
      for (const url of objectUrlsRef.current) URL.revokeObjectURL(url);
      objectUrlsRef.current.clear();
    },
    [],
  );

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
      if (originalUrl) releaseObjectUrl(originalUrl);
    },
    // releaseObjectUrl is a stable instance-local helper; only url changes
    // should release the previous URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [originalUrl],
  );

  // An open viewer keeps its exact version while the Worker finishes it.
  // Poll metadata only while this exact version is awaiting inspection or
  // preview, with a hard attempt budget and visibility-aware backoff.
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
    const stop = startAdaptivePoll({
      signal,
      initialDelayMs: 1000,
      maxDelayMs: 5000,
      maxAttempts: 120,
      poll: async () => {
        const exact = await service.getAssetVersion(assetId, version, signal);
        if (signal.aborted) return false;
        setRefreshedImage(exact.image);
        return (
          exact.image.previewState === "pending" ||
          exact.image.previewState === "retrying"
        );
      },
      onError: () => {
        if (!signal.aborted) setPreviewStatusError(true);
      },
    });
    return () => {
      controller.abort();
      stop();
    };
  }, [assetId, version, initialPreviewState, previewRetry, service]);

  // 滚轮缩放：仅查看器内生效，不泄漏给背景页面（Radix Dialog 负责滚动锁）。
  useEffect(() => {
    const host = contentRef.current;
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
  }, []);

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
      objectUrlsRef.current.add(url);
      if (action === "view") {
        setOriginalUrl(url);
        setMode("original");
        reset();
      } else {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        // Let the browser start the download before releasing the blob URL.
        releaseObjectUrl(url, 1000);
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
    // Esc 由 Radix Dialog 处理（仅栈顶）；这里只处理查看器的缩放键。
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
  const directVector =
    effectiveImage?.previewState !== "ready" &&
    isDirectVectorPreview(effectiveImage, mediaType);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        ref={contentRef}
        showCloseButton={false}
        unpositioned
        size="full"
        overlayClassName="p-0 bg-slate-950/95"
        onKeyDown={onKeyDown}
        aria-label="全屏查看素材"
        data-asset-viewer="true"
        data-asset-viewer-version={version}
        data-asset-viewer-mode={mode}
        data-asset-viewer-scale={scale.toFixed(2)}
        className="flex h-screen w-screen max-w-none flex-col gap-0 rounded-none border-0 bg-transparent p-0 text-white"
      >
        <OverlayFocusRestorer />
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
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => zoom(scale / ZOOM_STEP)}
            disabled={scale <= MIN_SCALE}
            aria-label="缩小"
            data-asset-viewer-action="zoom-out"
            className="border-white/20 bg-transparent text-white hover:bg-white/10 hover:text-white"
          >
            缩小
          </Button>
          <span className="text-[11px] font-mono text-slate-300 w-12 text-center">
            {Math.round(scale * 100)}%
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => zoom(scale * ZOOM_STEP)}
            disabled={scale >= MAX_SCALE}
            aria-label="放大"
            data-asset-viewer-action="zoom-in"
            className="border-white/20 bg-transparent text-white hover:bg-white/10 hover:text-white"
          >
            放大
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={reset}
            data-asset-viewer-action="reset"
            className="border-white/20 bg-transparent text-white hover:bg-white/10 hover:text-white"
          >
            适应窗口
          </Button>
          {!directVector && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void readOriginal("view")}
              disabled={originalBusy}
              aria-label={mode === "original" ? "返回大图预览" : "查看原图"}
              data-asset-viewer-action="original"
              className="border-emerald-400/50 bg-transparent text-emerald-200 hover:bg-emerald-500/10 hover:text-emerald-100"
            >
              {originalBusy && !originalUrl
                ? "读取原图中…"
                : mode === "original"
                  ? "返回预览"
                  : "查看原图"}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void readOriginal("download")}
            disabled={originalBusy}
            aria-label="下载"
            data-asset-viewer-action="download"
            className="border-white/20 bg-transparent text-white hover:bg-white/10 hover:text-white"
          >
            下载
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onClose}
            aria-label="关闭大图"
            data-asset-viewer-action="close"
            className="bg-white/10 text-white hover:bg-white/20 hover:text-white"
          >
            关闭 (Esc)
          </Button>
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
                  setOriginalError(
                    "浏览器无法显示该版本的原图，可下载源文件。",
                  );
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
      </DialogContent>
    </Dialog>
  );
};
