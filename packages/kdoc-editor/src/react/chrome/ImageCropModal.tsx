import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Button,
} from "./EditorPrimitives.tsx";
import { resolveImageDisplay, type ImageDisplayRef } from "../../core/index.ts";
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

const CROP_RATIOS = [
  ["free", "自由"],
  ["1:1", "1:1"],
  ["4:3", "4:3"],
  ["16:9", "16:9"],
] as const;

export function ImageCropModal({
  target,
  imageDisplay,
  onClose,
  onCropComplete,
}: ImageCropModalProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [acquiredKey, setAcquiredKey] = useState<string | null>(null);
  const [aspect, setAspect] = useState<"free" | "1:1" | "4:3" | "16:9">("free");
  const imgRef = useRef<HTMLImageElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // 裁剪框归一化坐标 [0..1]
  const [crop, setCrop] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  }>({
    x: 0.1,
    y: 0.1,
    w: 0.8,
    h: 0.8,
  });

  const draggingRef = useRef<{
    type: "move" | "nw" | "ne" | "se" | "sw";
    startX: number;
    startY: number;
    startCrop: { x: number; y: number; w: number; h: number };
  } | null>(null);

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

  // 当选择不同固定比例时，自动重设 crop 比例
  useEffect(() => {
    if (aspect === "free") return;
    const targetRatio =
      aspect === "1:1" ? 1 : aspect === "4:3" ? 4 / 3 : 16 / 9;
    setCrop((prev) => {
      let nw = prev.w;
      let nh = nw / targetRatio;
      if (nh > 0.9) {
        nh = 0.8;
        nw = nh * targetRatio;
      }
      return {
        x: Math.max(0, Math.min(1 - nw, prev.x)),
        y: Math.max(0, Math.min(1 - nh, prev.y)),
        w: Math.min(1, nw),
        h: Math.min(1, nh),
      };
    });
  }, [aspect]);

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
    };

    const handlePointerMove = (me: PointerEvent) => {
      if (!draggingRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dx = (me.clientX - draggingRef.current.startX) / rect.width;
      const dy = (me.clientY - draggingRef.current.startY) / rect.height;
      const sc = draggingRef.current.startCrop;

      if (draggingRef.current.type === "move") {
        const nx = Math.max(0, Math.min(1 - sc.w, sc.x + dx));
        const ny = Math.max(0, Math.min(1 - sc.h, sc.y + dy));
        setCrop((prev) => ({ ...prev, x: nx, y: ny }));
      } else {
        let nx = sc.x;
        let ny = sc.y;
        let nw = sc.w;
        let nh = sc.h;

        if (draggingRef.current.type === "se") {
          nw = Math.max(0.1, Math.min(1 - sc.x, sc.w + dx));
          nh = Math.max(0.1, Math.min(1 - sc.y, sc.h + dy));
        } else if (draggingRef.current.type === "sw") {
          const right = sc.x + sc.w;
          nx = Math.max(0, Math.min(right - 0.1, sc.x + dx));
          nw = right - nx;
          nh = Math.max(0.1, Math.min(1 - sc.y, sc.h + dy));
        } else if (draggingRef.current.type === "ne") {
          const bottom = sc.y + sc.h;
          ny = Math.max(0, Math.min(bottom - 0.1, sc.y + dy));
          nh = bottom - ny;
          nw = Math.max(0.1, Math.min(1 - sc.x, sc.w + dx));
        } else if (draggingRef.current.type === "nw") {
          const right = sc.x + sc.w;
          const bottom = sc.y + sc.h;
          nx = Math.max(0, Math.min(right - 0.1, sc.x + dx));
          ny = Math.max(0, Math.min(bottom - 0.1, sc.y + dy));
          nw = right - nx;
          nh = bottom - ny;
        }

        setCrop({ x: nx, y: ny, w: nw, h: nh });
      }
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
      <DialogContent size="2xl" layout="panel">
        <DialogHeader>
          <DialogTitle>裁剪图片</DialogTitle>
          <DialogDescription>
            拖动裁剪框或四角手柄调整保留区域；应用后将用裁剪结果替换当前图片。
          </DialogDescription>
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
