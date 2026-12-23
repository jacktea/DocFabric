import React, { useEffect, useState } from "react";
import { Button, ConsoleIcon, toast } from "@docfabric/ui";
import { AsyncState } from "../patterns/index.ts";
import { validateTextPreviewPayload } from "./fileDocumentModel.ts";

export interface FileTextPreviewProps {
  src: string;
  downloadHref: string;
  filename: string;
}

/**
 * Read-only monospace text/config/code preview capped at 2 MiB and strictly
 * validated as safe UTF-8 before display.
 */
export const FileTextPreview: React.FC<FileTextPreviewProps> = ({
  src,
  downloadHref,
  filename,
}) => {
  const [loading, setLoading] = useState(true);
  const [content, setContent] = useState<string | null>(null);
  const [errorReason, setErrorReason] = useState<string | null>(null);
  const [wrapLines, setWrapLines] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setContent(null);
    setErrorReason(null);

    const load = async () => {
      try {
        const res = await fetch(src, {
          credentials: "include",
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(
            res.status === 404
              ? "文件不存在或已无权访问"
              : "文本预览加载失败，请下载后查看",
          );
        }
        const contentType = (
          res.headers.get("Content-Type") ?? ""
        ).toLowerCase();
        if (!contentType.startsWith("text/plain")) {
          throw new Error("该文件未通过安全文本预览校验，已切换为仅下载模式。");
        }
        const buffer = await res.arrayBuffer();
        if (controller.signal.aborted) return;
        const checked = validateTextPreviewPayload(new Uint8Array(buffer));
        if (!checked.ok) {
          throw new Error(checked.reason);
        }
        setContent(checked.text);
      } catch (err) {
        if (controller.signal.aborted) return;
        setErrorReason(
          err instanceof Error && err.message
            ? err.message
            : "文本内容暂无法在线预览，请下载后使用本地编辑器打开。",
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    void load();
    return () => controller.abort();
  }, [src]);

  const handleCopy = async () => {
    if (content === null) return;
    try {
      await navigator.clipboard.writeText(content);
      toast.success("已复制文本内容");
    } catch {
      toast.error("复制失败，请手动选中复制");
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-border bg-card p-6">
        <AsyncState
          state="loading"
          variant="inline"
          loadingLabel="正在读取文本内容…"
        />
      </div>
    );
  }

  if (errorReason !== null || content === null) {
    return (
      <div
        className="flex min-h-[200px] flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card p-6 text-center"
        data-testid="text-preview-fallback"
      >
        <ConsoleIcon name="code" size={24} className="text-muted-foreground" />
        <div className="max-w-md space-y-1">
          <p className="text-sm font-medium text-foreground">
            无法在线预览该文本文件
          </p>
          <p className="text-xs text-muted-foreground">
            {errorReason ?? "请下载后使用本地编辑器打开。"}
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

  const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length;

  return (
    <div
      className="overflow-hidden rounded-xl border border-border bg-card"
      data-testid="text-preview-container"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <ConsoleIcon name="code" size={14} className="text-primary" />
          <span>纯文本只读预览</span>
          <span>· {lineCount} 行</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setWrapLines((prev) => !prev)}
          >
            <span>{wrapLines ? "取消换行" : "自动换行"}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleCopy()}
          >
            <ConsoleIcon name="content_copy" size={14} />
            <span>复制</span>
          </Button>
        </div>
      </div>
      <pre
        className={`max-h-[65vh] overflow-auto bg-muted/20 p-4 font-mono text-xs leading-relaxed text-foreground ${wrapLines ? "whitespace-pre-wrap break-words" : "whitespace-pre"}`}
        data-testid="file-text-preview-pre"
      >
        <code>{content}</code>
      </pre>
    </div>
  );
};
