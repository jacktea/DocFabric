// 图片 lightbox（P2-T025）。能力吸收自 air-editor 的 ImagePreview
// （portal 浮层 + Esc + body 滚动锁 + 焦点还原），实现走 DocFabric 自研
// 组件约定：自研无障碍 Dialog 承担焦点循环/Esc/焦点恢复（支持 Shadow DOM Portal）；字节经共享
// assetPreviews store 的 (assetId, version) 引用计数取 Blob URL，关闭即
// release，绝不把端点 URL 直接塞进 <img src>。解析逻辑复用 imageDisplay
// 的 resolveImageDisplay（会话 pin 版本口径与 NodeView 一致）。
import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  Button,
} from "./EditorPrimitives.tsx";
import { assetPreviews } from "../../core/assetPreviewStore.ts";
import { resolveImageDisplay, type ImageDisplayRef } from "../../core/index.ts";

export interface ImageLightboxTarget {
  assetId: string;
  altText?: string;
  blockId: string;
  /** 可选直出预览 URL（用于画板等非 Asset 资源的 Lightbox 放大查看）。 */
  directSrc?: string;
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
  const [state, setState] = useState<{
    url?: string;
    version?: number;
    pinned?: boolean;
    alt?: string;
    error?: string;
  }>({});
  const [acquired, setAcquired] = useState<string | null>(null);

  useEffect(() => {
    if (target.directSrc) {
      setAcquired(null);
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
    let generation = 0;
    void (async () => {
      const resolved = await resolveImageDisplay(
        imageDisplay.current,
        target.assetId,
        target.altText,
        target.blockId || null,
      );
      if (generation !== 0) return;
      if (resolved.kind === "image") {
        const key = `${target.assetId}:${resolved.version}`;
        // resolveImageDisplay 内部已 acquire 一份引用（自审 F3：不再二次
        // acquire，只记录该键，关闭时释放它——净引用计数不变）。
        setAcquired(key);
        setState({
          url: resolved.url,
          version: resolved.version,
          pinned: resolved.pinned,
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
    })();
    return () => {
      generation += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    target.assetId,
    target.blockId,
    target.directSrc,
    target.altText,
    imageDisplay,
  ]);

  // 关闭即释放共享引用（引用计数归零后缓存可回收）。
  useEffect(() => {
    return () => {
      if (acquired) assetPreviews.release(acquired);
    };
  }, [acquired]);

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
        <DialogTitle className="kdoc-sr-only">图片预览</DialogTitle>
        <Button
          type="button"
          variant="ghost"
          className="image-lightbox-backdrop"
          aria-label="关闭图片预览"
          onClick={onClose}
        />
        <figure className="image-lightbox-stage">
          {state.url ? (
            <img
              src={state.url}
              alt={state.alt ?? ""}
              className={
                target.lightSurface
                  ? "image-lightbox-img image-lightbox-img-surface"
                  : "image-lightbox-img"
              }
              data-image-lightbox-version={state.version}
            />
          ) : (
            <div className="image-lightbox-fallback" role="status">
              {state.error ?? "正在读取图片…"}
            </div>
          )}
          <figcaption className="image-lightbox-caption">
            <span>
              {state.alt || (target.directSrc ? "画板" : "(无 AltText)")}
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
