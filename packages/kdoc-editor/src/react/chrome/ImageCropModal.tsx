import { useEffect, useId, useRef, useState } from "react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Button,
} from "./EditorPrimitives.tsx";
import { EditorIcon } from "./EditorIcon.tsx";
import {
  cropNormalizedRatio,
  fitCropToAspect,
  resizeCropCorner,
  resolveImageDisplay,
  type ImageCropAspect,
  type ImageCropRect,
  type ImageDisplayRef,
} from "../../core/index.ts";
import { assetPreviews } from "../../core/assetPreviewStore.ts";

export interface ImageCropTarget {
  assetId: string;
  altText?: string;
  blockId: string;
}

interface ImageCropModalProps {
  target: ImageCropTarget;
  imageDisplay?: ImageDisplayRef;
  onClose: () => void;
  onCropComplete: (croppedDataUrl: string) => void;
}

const CROP_RATIOS: readonly (readonly [ImageCropAspect, string])[] = [
  ["free", "自由"],
  ["1:1", "1:1"],
  ["4:3", "4:3"],
  ["16:9", "16:9"],
];

export function ImageCropModal({
  target,
  imageDisplay,
  onClose,
  onCropComplete,
}: ImageCropModalProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [acquiredKey, setAcquiredKey] = useState<string | null>(null);
  const [aspect, setAspect] = useState<ImageCropAspect>("free");
  const imgRef = useRef<HTMLImageElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const freeRatioRef = useRef<HTMLButtonElement>(null);
  const helpTipId = useId();

  // 裁剪框归一化坐标 [0..1]
  const [crop, setCrop] = useState<ImageCropRect>({
    x: 0.1,
    y: 0.1,
    w: 0.8,
    h: 0.8,
  });

  const draggingRef = useRef<{
    type: "move" | "nw" | "ne" | "se" | "sw";
    startX: number;
    startY: number;
    startCrop: ImageCropRect;
    frameAspect: number;
  } | null>(null);

  /** 图片显示宽高比（与原始宽高比一致）；布局未就绪时回退到自然尺寸。 */
  const measureDisplayAspect = () => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      return rect.width / rect.height;
    }
    const img = imgRef.current;
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      return img.naturalWidth / img.naturalHeight;
    }
    return 1;
  };

  useEffect(() => {
    if (!imageDisplay) return;
    let canceled = false;
    void (async () => {
      const res = await resolveImageDisplay(
        imageDisplay.current,
        target.assetId,
        target.altText,
        target.blockId || null,
      );
      if (canceled) return;
      if (res.kind === "image") {
        setImageUrl(res.url);
        setAcquiredKey(`${target.assetId}:${res.version}`);
      }
    })();
    return () => {
      canceled = true;
    };
  }, [target.assetId, target.altText, target.blockId, imageDisplay]);

  useEffect(() => {
    return () => {
      if (acquiredKey) {
        assetPreviews.release(acquiredKey);
      }
    };
  }, [acquiredKey]);

  // 切换固定比例或图片尺寸就绪后，以当前裁剪框中心为锚点适配目标比例。
  useEffect(() => {
    if (aspect === "free") return;
    setCrop((prev) => fitCropToAspect(prev, aspect, measureDisplayAspect()));
    // measureDisplayAspect 只在布局/图片变化后变化；由 imageUrl 与 aspect 驱动重算。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aspect, imageUrl]);

  const handlePointerDown = (
    e: React.PointerEvent,
    type: "move" | "nw" | "ne" | "se" | "sw",
  ) => {
    e.preventDefault();
    e.stopPropagation();
    draggingRef.current = {
      type,
      startX: e.clientX,
      startY: e.clientY,
      startCrop: { ...crop },
      frameAspect: measureDisplayAspect(),
    };

    const handlePointerMove = (me: PointerEvent) => {
      const dragging = draggingRef.current;
      if (!dragging || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dx = (me.clientX - dragging.startX) / rect.width;
      const dy = (me.clientY - dragging.startY) / rect.height;
      const sc = dragging.startCrop;

      if (dragging.type === "move") {
        const nx = Math.max(0, Math.min(1 - sc.w, sc.x + dx));
        const ny = Math.max(0, Math.min(1 - sc.h, sc.y + dy));
        setCrop((prev) => ({ ...prev, x: nx, y: ny }));
        return;
      }

      const lockedRatio =
        aspect === "free"
          ? null
          : cropNormalizedRatio(aspect, dragging.frameAspect);
      setCrop(resizeCropCorner(sc, dragging.type, dx, dy, lockedRatio));
    };

    const handlePointerUp = () => {
      draggingRef.current = null;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
  };

  const handleApply = () => {
    if (!imgRef.current) return;
    const img = imgRef.current;
    const canvas = document.createElement("canvas");
    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;

    const sx = crop.x * naturalW;
    const sy = crop.y * naturalH;
    const sw = crop.w * naturalW;
    const sh = crop.h * naturalH;

    canvas.width = Math.max(1, Math.round(sw));
    canvas.height = Math.max(1, Math.round(sh));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/png");
    onCropComplete(dataUrl);
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent size="2xl" layout="panel" initialFocusRef={freeRatioRef}>
        <DialogHeader>
          <div className="kdoc-crop-title-row">
            <DialogTitle>裁剪图片</DialogTitle>
            <span className="kdoc-crop-help">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="kdoc-crop-help-trigger"
                aria-label="查看裁剪说明"
                aria-describedby={helpTipId}
              >
                <EditorIcon name="help" size={14} />
              </Button>
              <span
                id={helpTipId}
                role="tooltip"
                className="kdoc-crop-help-tip"
              >
                拖动裁剪框或四角手柄调整保留区域；自由比例可任意调整，固定比例拖拽角点时锁定比例。应用后将用裁剪结果替换当前图片。
              </span>
            </span>
          </div>
        </DialogHeader>
        <DialogBody className="kdoc-crop-body">
          <div className="kdoc-crop-ratios">
            <span className="kdoc-crop-label">比例</span>
            <div
              className="kdoc-crop-ratio-group"
              role="group"
              aria-label="裁剪比例"
            >
              {CROP_RATIOS.map(([value, label]) => (
                <Button
                  key={value}
                  ref={value === "free" ? freeRatioRef : undefined}
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-pressed={aspect === value}
                  className={`kdoc-crop-ratio${
                    aspect === value ? " is-active" : ""
                  }`}
                  onClick={() => setAspect(value)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>

          <div className="kdoc-crop-stage">
            {imageUrl ? (
              <div ref={containerRef} className="kdoc-crop-frame">
                <img
                  ref={imgRef}
                  src={imageUrl}
                  alt="裁剪预览"
                  className="kdoc-crop-img"
                  onLoad={() => {
                    if (aspect !== "free") {
                      setCrop((prev) =>
                        fitCropToAspect(prev, aspect, measureDisplayAspect()),
                      );
                    }
                  }}
                />

                {/* 裁剪遮罩与选择框：坐标相对图片本身，保证非全宽图片裁切准确 */}
                <div
                  className="kdoc-crop-selection"
                  style={{
                    left: `${crop.x * 100}%`,
                    top: `${crop.y * 100}%`,
                    width: `${crop.w * 100}%`,
                    height: `${crop.h * 100}%`,
                  }}
                  onPointerDown={(e) => handlePointerDown(e, "move")}
                >
                  {/* 四个顶角调整手柄 */}
                  <span
                    className="kdoc-crop-handle kdoc-crop-handle--nw"
                    onPointerDown={(e) => handlePointerDown(e, "nw")}
                  />
                  <span
                    className="kdoc-crop-handle kdoc-crop-handle--ne"
                    onPointerDown={(e) => handlePointerDown(e, "ne")}
                  />
                  <span
                    className="kdoc-crop-handle kdoc-crop-handle--sw"
                    onPointerDown={(e) => handlePointerDown(e, "sw")}
                  />
                  <span
                    className="kdoc-crop-handle kdoc-crop-handle--se"
                    onPointerDown={(e) => handlePointerDown(e, "se")}
                  />
                </div>
              </div>
            ) : (
              <div className="kdoc-crop-loading">正在加载图片…</div>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button type="button" onClick={handleApply} disabled={!imageUrl}>
            应用裁剪
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
