import React, { useState } from "react";
import {
  Button,
  ConsoleIcon,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@docfabric/ui";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;

export interface FileImagePreviewProps {
  src: string;
  downloadHref: string;
  filename: string;
  alt: string;
  isSvg?: boolean;
}

/**
 * Isolated image preview (PNG / JPEG / WebP / GIF / sanitized SVG).
 * Always renders via <img> so SVG documents remain isolated from the console
 * DOM and scripting context.
 */
export const FileImagePreview: React.FC<FileImagePreviewProps> = ({
  src,
  downloadHref,
  filename,
  alt,
  isSvg = false,
}) => {
  const [failed, setFailed] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [scale, setScale] = useState(1);

  const adjustScale = (next: number) => {
    setScale(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(next.toFixed(2)))));
  };

  if (failed) {
    return (
      <div
        className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card p-6 text-center"
        data-testid="image-preview-fallback"
      >
        <ConsoleIcon
          name="broken_image"
          size={28}
          className="text-muted-foreground"
        />
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">
            图片无法在线显示
          </p>
          <p className="text-xs text-muted-foreground">
            文件可能已损坏或格式不受浏览器支持，请下载后使用本地软件查看。
          </p>
        </div>
        <Button asChild size="sm">
          <a href={downloadHref} download={filename}>
            <ConsoleIcon name="download" size={14} />
            <span>下载文件</span>
          </a>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="image-preview-container">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <ConsoleIcon name="image" size={14} className="text-primary" />
          <span>{isSvg ? "矢量图片安全预览" : "图片在线预览"}</span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="image-lightbox-open-btn"
          onClick={() => {
            setScale(1);
            setLightboxOpen(true);
          }}
        >
          <ConsoleIcon name="open_in_full" size={14} />
          <span>放大查看</span>
        </Button>
      </div>

      <div className="flex min-h-[260px] items-center justify-center overflow-auto rounded-xl border border-border bg-muted/30 p-6">
        <img
          src={src}
          alt={alt}
          className="max-h-[60vh] max-w-full rounded-md object-contain shadow-sm"
          onError={() => setFailed(true)}
          data-testid="file-image-preview-img"
        />
      </div>

      <Dialog open={lightboxOpen} onOpenChange={setLightboxOpen}>
        <DialogContent className="max-w-5xl">
          <DialogHeader>
            <DialogTitle className="truncate pr-8 text-sm">
              {filename}
            </DialogTitle>
            <DialogDescription className="text-xs">
              使用放大或缩小按钮调整显示比例，按 Esc 关闭预览窗口。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border py-2">
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => adjustScale(scale - ZOOM_STEP)}
                disabled={scale <= MIN_ZOOM}
                aria-label="缩小"
              >
                <ConsoleIcon name="remove" size={14} />
              </Button>
              <span className="min-w-[3.5rem] text-center text-xs font-medium text-foreground">
                {Math.round(scale * 100)}%
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => adjustScale(scale + ZOOM_STEP)}
                disabled={scale >= MAX_ZOOM}
                aria-label="放大"
              >
                <ConsoleIcon name="add" size={14} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setScale(1)}
              >
                <ConsoleIcon name="restart_alt" size={14} />
                <span>重置</span>
              </Button>
            </div>
            <Button asChild size="sm" variant="outline">
              <a href={downloadHref} download={filename}>
                <ConsoleIcon name="download" size={14} />
                <span>下载原文件</span>
              </a>
            </Button>
          </div>
          <div className="flex max-h-[70vh] min-h-[320px] items-center justify-center overflow-auto rounded-lg bg-muted/40 p-4">
            <img
              src={src}
              alt={alt}
              className="origin-center object-contain transition-transform duration-150"
              style={{ transform: `scale(${scale})` }}
              onError={() => {
                setLightboxOpen(false);
                setFailed(true);
              }}
            />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};
