// 图片与 Mermaid 图表全屏预览 lightbox（P2-T025）。能力吸收自 air-editor 的 ImagePreview
// （portal 浮层 + Esc + body 滚动锁 + 焦点还原），实现走 DocFabric 自研
// 组件约定：自研无障碍 Dialog 承担焦点循环/Esc/焦点恢复（支持 Shadow DOM Portal）；
// 图片解析复用 imageDisplay 的 resolveImageNodeDisplay（双轨支持 assetService +
// 共享 assetPreviews 引用计数，以及 resourceAdapter / external-allowed），
// 关闭或切换目标即释放对应资源，绝不把端点 URL 直接塞进 <img src>。
// 支持缩放、平移（拖拽）、旋转（顺/逆时针 90°）、重置、滚轮缩放、双击缩放与快捷键。
import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import {
  mountSanitizedMermaidSvg,
  renderMermaidInBrowser,
  renderMermaidToHtml,
} from "@docfabric/kdoc-renderer";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  Button,
  KdocEditorThemeContext,
} from "./EditorPrimitives.tsx";
import { EditorIcon } from "./EditorIcon.tsx";
import { assetPreviews } from "../../core/assetPreviewStore.ts";
import {
  resolveImageNodeDisplay,
  type ImageDisplayRef,
} from "../../core/index.ts";

export const LIGHTBOX_MIN_ZOOM = 0.25;
export const LIGHTBOX_MAX_ZOOM = 5;
export const LIGHTBOX_ZOOM_STEPS = [
  0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5,
] as const;
const LIGHTBOX_WHEEL_FACTOR = 1.15;
const LIGHTBOX_PAN_KEY_STEP = 40;

export interface LightboxTransformState {
  scale: number;
  offsetX: number;
  offsetY: number;
  rotation: number;
}

export const DEFAULT_LIGHTBOX_TRANSFORM: LightboxTransformState = {
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  rotation: 0,
};

export function clampLightboxScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  const clamped = Math.min(
    LIGHTBOX_MAX_ZOOM,
    Math.max(LIGHTBOX_MIN_ZOOM, scale),
  );
  return Math.round(clamped * 100) / 100;
}

export function normalizeRotationDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

export function stepLightboxZoom(
  state: LightboxTransformState,
  direction: 1 | -1,
): LightboxTransformState {
  const current = clampLightboxScale(state.scale);
  let nextScale = current;
  if (direction === 1) {
    const higher = LIGHTBOX_ZOOM_STEPS.find((step) => step > current + 0.001);
    nextScale = higher ?? LIGHTBOX_MAX_ZOOM;
  } else {
    const lower = [...LIGHTBOX_ZOOM_STEPS]
      .reverse()
      .find((step) => step < current - 0.001);
    nextScale = lower ?? LIGHTBOX_MIN_ZOOM;
  }
  if (nextScale === current) return state;
  const ratio = nextScale / current;
  return {
    ...state,
    scale: nextScale,
    offsetX: Math.round(state.offsetX * ratio),
    offsetY: Math.round(state.offsetY * ratio),
  };
}

export function zoomLightboxAtPoint(
  state: LightboxTransformState,
  nextScale: number,
  cursorOffsetX: number,
  cursorOffsetY: number,
): LightboxTransformState {
  const prevScale = clampLightboxScale(state.scale);
  const clampedNext = clampLightboxScale(nextScale);
  if (clampedNext === prevScale) return state;
  const ratio = clampedNext / prevScale;
  return {
    ...state,
    scale: clampedNext,
    offsetX: Math.round(
      cursorOffsetX - (cursorOffsetX - state.offsetX) * ratio,
    ),
    offsetY: Math.round(
      cursorOffsetY - (cursorOffsetY - state.offsetY) * ratio,
    ),
  };
}

export function rotateLightbox(
  state: LightboxTransformState,
  deltaDeg: 90 | -90,
): LightboxTransformState {
  return {
    ...state,
    rotation: state.rotation + deltaDeg,
  };
}

export function panLightbox(
  state: LightboxTransformState,
  dx: number,
  dy: number,
): LightboxTransformState {
  return {
    ...state,
    offsetX: Math.round(state.offsetX + dx),
    offsetY: Math.round(state.offsetY + dy),
  };
}

export function resetLightboxTransform(): LightboxTransformState {
  return { ...DEFAULT_LIGHTBOX_TRANSFORM };
}

export interface ImageLightboxTarget {
  assetId: string;
  altText?: string;
  blockId: string;
  /** 可选直出预览 URL（用于画板等非 Asset 资源的 Lightbox 放大查看）。 */
  directSrc?: string;
  /** 可选 Mermaid 源码（用于 Mermaid 图表的全屏 SVG 预览）。 */
  mermaidCode?: string;
  /** 可选版本口径文案（覆盖默认素材版本文案）。 */
  caliberLabel?: string;
  /** 浅色画布托底（暗黑模式下保证画板 SVG 清晰可读）。 */
  lightSurface?: boolean;
}

interface ImageLightboxProps {
  target: ImageLightboxTarget;
  imageDisplay?: ImageDisplayRef;
  onClose: () => void;
}

export function ImageLightbox({
  target,
  imageDisplay,
  onClose,
}: ImageLightboxProps) {
  const editorTheme = useContext(KdocEditorThemeContext);
  const isMermaid = target.mermaidCode !== undefined;
  const [state, setState] = useState<{
    url?: string;
    mermaidSvg?: string;
    version?: number;
    pinned?: boolean;
    alt?: string;
    error?: string;
  }>({});
  const [transform, setTransform] = useState<LightboxTransformState>(
    DEFAULT_LIGHTBOX_TRANSFORM,
  );
  const [isPanning, setIsPanning] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const mermaidHostRef = useRef<HTMLDivElement>(null);
  const panCleanupRef = useRef<(() => void) | null>(null);

  // 切换目标时重置缩放、平移与旋转
  useEffect(() => {
    setTransform(resetLightboxTransform());
  }, [target.assetId, target.blockId, target.directSrc, target.mermaidCode]);

  // 组件卸载时确保清理残留的全局拖拽监听
  useEffect(() => {
    return () => {
      panCleanupRef.current?.();
      panCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (isMermaid) {
      const code = target.mermaidCode ?? "";
      if (!code.trim()) {
        setState({
          alt: target.altText ?? "Mermaid 图表",
          error: "当前图表源码为空",
        });
        return;
      }
      const sync = renderMermaidToHtml(code);
      if (sync.ok && sync.svg) {
        setState({
          mermaidSvg: sync.svg,
          alt: target.altText || sync.diagramType.labelZh,
        });
        return;
      }
      if (!sync.pendingBrowser) {
        setState({
          alt: target.altText || sync.diagramType.labelZh,
          error: sync.error || "Mermaid 图表渲染失败",
        });
        return;
      }
      let cancelled = false;
      setState({
        alt: target.altText || sync.diagramType.labelZh,
      });
      const dark =
        editorTheme === "dark" ||
        (typeof document !== "undefined" &&
          (document.documentElement.getAttribute("data-mode") === "dark" ||
            document.documentElement.getAttribute("data-console-appearance") ===
              "dark" ||
            document.documentElement.classList.contains("dark")));
      void renderMermaidInBrowser(code, { dark }).then((asyncRes) => {
        if (cancelled) return;
        if (asyncRes.ok && asyncRes.svg) {
          setState({
            mermaidSvg: asyncRes.svg,
            alt: target.altText || asyncRes.diagramType.labelZh,
          });
        } else {
          setState({
            alt: target.altText || asyncRes.diagramType.labelZh,
            error: asyncRes.error || "Mermaid 图表渲染失败",
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    if (target.directSrc) {
      setState({
        url: target.directSrc,
        alt: target.altText ?? "",
      });
      return;
    }
    if (!imageDisplay) {
      setState({ error: "未配置图片资源读取适配器" });
      return;
    }
    let cancelled = false;
    let releaseCurrent: (() => void) | null = null;
    const invokeRelease = (fn: (() => void) | null | undefined) => {
      if (!fn) return;
      try {
        fn();
      } catch {
        // ignore cleanup errors from host resourceAdapter
      }
    };

    setState({});
    void (async () => {
      try {
        const resolved = await resolveImageNodeDisplay(
          imageDisplay.current,
          {
            assetId: target.assetId || undefined,
            src: target.directSrc,
            altText:
              typeof target.altText === "string" ? target.altText : undefined,
          },
          target.blockId || null,
        );
        const resolvedRelease: (() => void) | null =
          resolved.kind === "image"
            ? resolved.source === "asset-service"
              ? target.assetId
                ? () =>
                    assetPreviews.release(
                      `${target.assetId}:${resolved.version}`,
                    )
                : null
              : (resolved.release ?? null)
            : null;

        if (cancelled) {
          invokeRelease(resolvedRelease);
          return;
        }
        releaseCurrent = resolvedRelease;
        if (resolved.kind === "image") {
          const isAssetService = resolved.source === "asset-service";
          setState({
            url: resolved.url,
            ...(isAssetService
              ? { version: resolved.version, pinned: resolved.pinned }
              : {}),
            alt: resolved.alt,
          });
        } else if (resolved.kind === "placeholder") {
          setState({
            error:
              resolved.reason === "denied"
                ? "图片需要登录或当前账号无访问权限"
                : resolved.reason === "unavailable"
                  ? "素材不存在或不可见"
                  : resolved.reason === "non-image"
                    ? "该素材不是可显示的图片类型"
                    : "图片加载失败",
          });
        }
      } catch {
        if (!cancelled) {
          setState({ error: "图片加载失败" });
        }
      }
    })();

    return () => {
      cancelled = true;
      const fn = releaseCurrent;
      releaseCurrent = null;
      invokeRelease(fn);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isMermaid,
    editorTheme,
    target.assetId,
    target.blockId,
    target.directSrc,
    target.mermaidCode,
    target.altText,
    imageDisplay,
  ]);

  // 安全挂载净化后的 Mermaid 内联 SVG
  useEffect(() => {
    const host = mermaidHostRef.current;
    if (!host) return;
    if (!state.mermaidSvg) {
      host.replaceChildren();
      return;
    }
    mountSanitizedMermaidSvg(host, state.mermaidSvg);
  }, [state.mermaidSvg]);

  const hasContent = Boolean(isMermaid ? state.mermaidSvg : state.url);

  const handleZoomIn = useCallback(() => {
    setTransform((prev) => stepLightboxZoom(prev, 1));
  }, []);

  const handleZoomOut = useCallback(() => {
    setTransform((prev) => stepLightboxZoom(prev, -1));
  }, []);

  const handleRotateCcw = useCallback(() => {
    setTransform((prev) => rotateLightbox(prev, -90));
  }, []);

  const handleRotateCw = useCallback(() => {
    setTransform((prev) => rotateLightbox(prev, 90));
  }, []);

  const handleReset = useCallback(() => {
    setTransform(resetLightboxTransform());
  }, []);

  // 键盘快捷键：+ / - / 0 / [ / ] / R / 方向键微调平移
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const targetEl = event.target as HTMLElement | null;
      if (
        targetEl &&
        (targetEl.tagName === "INPUT" ||
          targetEl.tagName === "TEXTAREA" ||
          targetEl.tagName === "SELECT" ||
          targetEl.closest?.('[role="textbox"]'))
      ) {
        return;
      }
      if (!hasContent) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      switch (event.key) {
        case "+":
        case "=":
          event.preventDefault();
          handleZoomIn();
          break;
        case "-":
        case "_":
          event.preventDefault();
          handleZoomOut();
          break;
        case "0":
          event.preventDefault();
          handleReset();
          break;
        case "[":
          event.preventDefault();
          handleRotateCcw();
          break;
        case "]":
          event.preventDefault();
          handleRotateCw();
          break;
        case "r":
        case "R":
          event.preventDefault();
          if (event.shiftKey) {
            handleRotateCcw();
          } else {
            handleRotateCw();
          }
          break;
        case "ArrowLeft":
          event.preventDefault();
          setTransform((prev) => panLightbox(prev, -LIGHTBOX_PAN_KEY_STEP, 0));
          break;
        case "ArrowRight":
          event.preventDefault();
          setTransform((prev) => panLightbox(prev, LIGHTBOX_PAN_KEY_STEP, 0));
          break;
        case "ArrowUp":
          event.preventDefault();
          setTransform((prev) => panLightbox(prev, 0, -LIGHTBOX_PAN_KEY_STEP));
          break;
        case "ArrowDown":
          event.preventDefault();
          setTransform((prev) => panLightbox(prev, 0, LIGHTBOX_PAN_KEY_STEP));
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    hasContent,
    handleZoomIn,
    handleZoomOut,
    handleReset,
    handleRotateCcw,
    handleRotateCw,
  ]);

  const handleViewportPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (!hasContent || event.button !== 0) return;
    event.preventDefault();
    panCleanupRef.current?.();
    const startX = event.clientX;
    const startY = event.clientY;
    let lastX = startX;
    let lastY = startY;
    setIsPanning(true);

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - lastX;
      const dy = moveEvent.clientY - lastY;
      lastX = moveEvent.clientX;
      lastY = moveEvent.clientY;
      if (dx === 0 && dy === 0) return;
      setTransform((prev) => panLightbox(prev, dx, dy));
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      panCleanupRef.current = null;
      setIsPanning(false);
    };

    const onUp = () => {
      cleanup();
    };

    panCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handleViewportWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!hasContent) return;
    event.preventDefault();
    const viewport = viewportRef.current;
    let cursorOffsetX = 0;
    let cursorOffsetY = 0;
    if (viewport) {
      const rect = viewport.getBoundingClientRect();
      cursorOffsetX = event.clientX - (rect.left + rect.width / 2);
      cursorOffsetY = event.clientY - (rect.top + rect.height / 2);
    }
    const factor =
      event.deltaY < 0 ? LIGHTBOX_WHEEL_FACTOR : 1 / LIGHTBOX_WHEEL_FACTOR;
    setTransform((prev) =>
      zoomLightboxAtPoint(
        prev,
        prev.scale * factor,
        cursorOffsetX,
        cursorOffsetY,
      ),
    );
  };

  const handleViewportDoubleClick = () => {
    if (!hasContent) return;
    setTransform((prev) => {
      if (Math.abs(prev.scale - 1) > 0.05) {
        return { ...prev, scale: 1, offsetX: 0, offsetY: 0 };
      }
      return { ...prev, scale: 2, offsetX: 0, offsetY: 0 };
    });
  };

  const isDefaultTransform =
    transform.scale === DEFAULT_LIGHTBOX_TRANSFORM.scale &&
    transform.offsetX === DEFAULT_LIGHTBOX_TRANSFORM.offsetX &&
    transform.offsetY === DEFAULT_LIGHTBOX_TRANSFORM.offsetY &&
    transform.rotation === DEFAULT_LIGHTBOX_TRANSFORM.rotation;
  const normalizedRotation = normalizeRotationDeg(transform.rotation);
  const transformCss = `translate3d(${transform.offsetX}px, ${transform.offsetY}px, 0) scale(${transform.scale}) rotate(${transform.rotation}deg)`;

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent
        unpositioned
        size="full"
        showCloseButton={false}
        overlayClassName="kdoc-lightbox-overlay"
        className="image-lightbox kdoc-lightbox-content"
        aria-describedby={undefined}
      >
        <DialogTitle className="kdoc-sr-only">
          {isMermaid ? "Mermaid 图表全屏预览" : "图片预览"}
        </DialogTitle>
        <button
          type="button"
          className="image-lightbox-backdrop"
          aria-label="关闭图片预览"
          onClick={onClose}
        />
        <figure className="image-lightbox-stage">
          <div
            ref={viewportRef}
            className="image-lightbox-viewport"
            data-lightbox-viewport=""
            data-panning={isPanning ? "true" : undefined}
            onPointerDown={handleViewportPointerDown}
            onWheel={handleViewportWheel}
            onDoubleClick={handleViewportDoubleClick}
          >
            {hasContent ? (
              <div
                className="image-lightbox-transform-layer"
                data-lightbox-transform=""
                data-scale={String(transform.scale)}
                data-rotation={String(normalizedRotation)}
                data-offset-x={String(transform.offsetX)}
                data-offset-y={String(transform.offsetY)}
                style={{ transform: transformCss }}
              >
                {isMermaid ? (
                  <div
                    ref={mermaidHostRef}
                    className="kdoc-body image-lightbox-mermaid-surface"
                    data-lightbox-mermaid=""
                  />
                ) : (
                  <img
                    src={state.url}
                    alt={state.alt ?? ""}
                    draggable={false}
                    className={
                      target.lightSurface
                        ? "image-lightbox-img image-lightbox-img-surface"
                        : "image-lightbox-img"
                    }
                    data-image-lightbox-version={state.version}
                  />
                )}
              </div>
            ) : (
              <div className="image-lightbox-fallback" role="status">
                {state.error ?? (isMermaid ? "正在渲染图表…" : "正在读取图片…")}
              </div>
            )}
          </div>
          <div
            className="image-lightbox-toolbar"
            role="toolbar"
            aria-label="预览缩放与旋转控制"
            data-testid="image-lightbox-toolbar"
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="image-lightbox-tool-btn"
              data-lightbox-action="zoom-out"
              aria-label="缩小"
              title="缩小 (-)"
              disabled={!hasContent || transform.scale <= LIGHTBOX_MIN_ZOOM}
              onClick={handleZoomOut}
            >
              <EditorIcon name="zoom-out" size={16} />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="image-lightbox-tool-btn image-lightbox-zoom-label"
              data-lightbox-action="zoom-label"
              aria-label="重置大小"
              title="点击重置大小与位置 (0)"
              disabled={!hasContent}
              onClick={handleReset}
            >
              {Math.round(transform.scale * 100)}%
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="image-lightbox-tool-btn"
              data-lightbox-action="zoom-in"
              aria-label="放大"
              title="放大 (+)"
              disabled={!hasContent || transform.scale >= LIGHTBOX_MAX_ZOOM}
              onClick={handleZoomIn}
            >
              <EditorIcon name="zoom-in" size={16} />
            </Button>
            <span className="image-lightbox-toolbar-sep" aria-hidden="true" />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="image-lightbox-tool-btn"
              data-lightbox-action="rotate-ccw"
              aria-label="向左旋转 90°"
              title="向左旋转 90° ([)"
              disabled={!hasContent}
              onClick={handleRotateCcw}
            >
              <EditorIcon name="rotate-ccw" size={16} />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="image-lightbox-tool-btn"
              data-lightbox-action="rotate-cw"
              aria-label="向右旋转 90°"
              title="向右旋转 90° (])"
              disabled={!hasContent}
              onClick={handleRotateCw}
            >
              <EditorIcon name="rotate-cw" size={16} />
            </Button>
            <span className="image-lightbox-toolbar-sep" aria-hidden="true" />
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="image-lightbox-tool-btn image-lightbox-reset-btn"
              data-lightbox-action="reset"
              aria-label="重置视图"
              title="重置大小、位置与旋转 (0)"
              disabled={!hasContent || isDefaultTransform}
              onClick={handleReset}
            >
              <EditorIcon name="refresh" size={14} />
              <span>重置</span>
            </Button>
          </div>
          <figcaption className="image-lightbox-caption">
            <span>
              {state.alt ||
                (isMermaid
                  ? "Mermaid 图表"
                  : target.directSrc
                    ? "画板"
                    : "(无 AltText)")}
            </span>
            <span className="image-lightbox-caliber">
              {target.caliberLabel ??
                (state.version !== undefined
                  ? `素材版本 v${state.version}${state.pinned ? "（本次所选）" : "（最新版本口径）"}`
                  : "")}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              className="image-lightbox-close"
            >
              关闭 (Esc)
            </Button>
          </figcaption>
        </figure>
      </DialogContent>
    </Dialog>
  );
}
