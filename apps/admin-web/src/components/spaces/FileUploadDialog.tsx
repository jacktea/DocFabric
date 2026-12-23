import React, { useId, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription, Button, ConsoleIcon } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import { ModalDialog, StatusBadge } from "../patterns/index.ts";
import { httpFileDocumentService } from "../../services/fileDocumentService.ts";
import type { CoreDocument } from "../../services/coreApiTypes.ts";
import {
  DEFAULT_MAX_FILE_BYTES,
  defaultTitleFromFilename,
  fileExtensionOf,
  formatFileSize,
  resolveFileIconName,
  validateUploadCandidate,
} from "./fileDocumentModel.ts";

interface QueuedFileItem {
  id: string;
  file: File;
  title: string;
  extension: string;
  status: "ready" | "invalid" | "uploading" | "done" | "error";
  error?: string;
  createdDocument?: CoreDocument;
}

export interface FileUploadDialogProps {
  open?: boolean;
  spaceId: string;
  parentNodeId: string | null;
  parentLabel: string;
  maxBytes?: number;
  onClose: () => void;
  onUploaded: (created: CoreDocument[]) => void;
}

export const FileUploadDialog: React.FC<FileUploadDialogProps> = ({
  open = true,
  spaceId,
  parentNodeId,
  parentLabel,
  maxBytes = DEFAULT_MAX_FILE_BYTES,
  onClose,
  onUploaded,
}) => {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<QueuedFileItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [summaryMessage, setSummaryMessage] = useState<string | null>(null);

  const appendFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const next: QueuedFileItem[] = [];
    for (let i = 0; i < fileList.length; i += 1) {
      const file = fileList.item(i);
      if (!file) continue;
      const err = validateUploadCandidate(file, maxBytes);
      next.push({
        id: `${Date.now()}-${i}-${file.name}`,
        file,
        title: defaultTitleFromFilename(file.name),
        extension: fileExtensionOf(file.name),
        status: err ? "invalid" : "ready",
        ...(err ? { error: err } : {}),
      });
    }
    setSummaryMessage(null);
    setItems((prev) => [...prev, ...next]);
  };

  const readyCount = useMemo(
    () =>
      items.filter((item) => item.status === "ready" || item.status === "error")
        .length,
    [items],
  );
  const doneCount = useMemo(
    () => items.filter((item) => item.status === "done").length,
    [items],
  );

  const handleStartUpload = async () => {
    if (uploading) return;
    const targets = items.filter(
      (item) => item.status === "ready" || item.status === "error",
    );
    if (targets.length === 0) return;
    setUploading(true);
    setSummaryMessage(null);
    const created: CoreDocument[] = [];
    let failed = 0;

    for (const target of targets) {
      setItems((prev) =>
        prev.map((row) =>
          row.id === target.id
            ? { ...row, status: "uploading", error: undefined }
            : row,
        ),
      );
      try {
        const res = await httpFileDocumentService.uploadSpaceFile(
          spaceId,
          target.file,
          {
            parentNodeId,
            title: target.title,
          },
        );
        created.push(res.document);
        setItems((prev) =>
          prev.map((row) =>
            row.id === target.id
              ? { ...row, status: "done", createdDocument: res.document }
              : row,
          ),
        );
      } catch (err) {
        failed += 1;
        const message =
          err instanceof Error ? err.message : "上传失败，请稍后重试";
        setItems((prev) =>
          prev.map((row) =>
            row.id === target.id
              ? { ...row, status: "error", error: message }
              : row,
          ),
        );
      }
    }

    setUploading(false);
    if (created.length > 0) {
      onUploaded(created);
    }
    if (failed === 0 && created.length > 0) {
      setSummaryMessage(`已成功上传 ${created.length} 个文件`);
    } else if (created.length > 0) {
      setSummaryMessage(`成功上传 ${created.length} 个文件，${failed} 个失败`);
    } else if (failed > 0) {
      setSummaryMessage(`本次 ${failed} 个文件均上传失败，请检查提示后重试`);
    }
  };

  const handleClose = () => {
    if (uploading) return;
    setItems([]);
    setSummaryMessage(null);
    onClose();
  };

  if (!open) return null;

  return (
    <ModalDialog
      layout="panel"
      label="上传文件"
      onClose={handleClose}
      title="上传文件"
      description={`文件将作为独立条目保存到「${parentLabel}」下。默认以去除后缀的文件名作为标题并保留原文件名；同名文件会自动新建独立条目，不会覆盖已有文件。`}
      size="lg"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            单文件上限 {formatFileSize(maxBytes)}；支持批量多选或拖拽
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={uploading}
              onClick={handleClose}
            >
              {doneCount > 0 && readyCount === 0 ? "完成" : "关闭"}
            </Button>
            <Button
              type="button"
              disabled={uploading || readyCount === 0}
              data-testid="file-upload-submit"
              onClick={() => void handleStartUpload()}
            >
              <ConsoleIcon
                name={uploading ? "sync" : "upload"}
                size={14}
                className={uploading ? "animate-spin" : undefined}
              />
              <span>
                {uploading
                  ? "正在上传…"
                  : readyCount > 0
                    ? `开始上传（${readyCount}）`
                    : "开始上传"}
              </span>
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <div
          role="region"
          aria-label="拖拽或选择要上传的文件"
          data-testid="file-upload-dropzone"
          onDragOver={(e) => {
            if (uploading) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!uploading) appendFiles(e.dataTransfer.files);
          }}
          className={cn(
            "rounded-xl border-2 border-dashed px-5 py-7 text-center transition-colors",
            dragging
              ? "border-primary bg-accent/50"
              : "border-border bg-muted/25 hover:bg-muted/40",
          )}
        >
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            multiple
            disabled={uploading}
            className="sr-only"
            aria-label="选择本地文件"
            data-testid="file-upload-input"
            onChange={(e) => {
              appendFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl bg-accent text-primary">
            <ConsoleIcon name="file_upload" size={20} />
          </div>
          <p className="text-sm font-medium text-foreground">
            拖拽一个或多个文件到此处，或点击选择
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            支持
            PDF、Word、Excel、PPT、思维导图、流程图、压缩包与常见办公文件；自动拦截危险可执行程序。
          </p>
          <div className="mt-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uploading}
              data-testid="file-upload-pick-btn"
              onClick={() => inputRef.current?.click()}
            >
              <ConsoleIcon name="add" size={14} />
              <span>选择文件</span>
            </Button>
          </div>
        </div>

        {summaryMessage && (
          <Alert role="status">
            <ConsoleIcon name="info" size={15} />
            <AlertDescription>{summaryMessage}</AlertDescription>
          </Alert>
        )}

        {items.length > 0 && (
          <ul
            aria-label="待上传文件队列"
            className="max-h-64 space-y-2 overflow-y-auto pr-1"
          >
            {items.map((item) => (
              <li
                key={item.id}
                className="flex items-start justify-between gap-3 rounded-lg border border-border bg-background px-3 py-2.5 text-sm"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <ConsoleIcon
                    name={resolveFileIconName(item.extension)}
                    size={16}
                    className="mt-0.5 shrink-0 text-muted-foreground"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium text-foreground">
                        {item.title}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {formatFileSize(item.file.size)}
                      </span>
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      原文件名：{item.file.name}
                    </p>
                    {item.error && (
                      <p className="text-xs text-destructive" role="alert">
                        {item.error}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {item.status === "ready" && (
                    <StatusBadge tone="neutral">待上传</StatusBadge>
                  )}
                  {item.status === "uploading" && (
                    <StatusBadge tone="info">上传中</StatusBadge>
                  )}
                  {item.status === "done" && (
                    <StatusBadge tone="success">已上传</StatusBadge>
                  )}
                  {item.status === "invalid" && (
                    <StatusBadge tone="danger">不可上传</StatusBadge>
                  )}
                  {item.status === "error" && (
                    <StatusBadge tone="danger">失败</StatusBadge>
                  )}
                  {!uploading && item.status !== "done" && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`移除 ${item.file.name}`}
                      onClick={() =>
                        setItems((prev) =>
                          prev.filter((row) => row.id !== item.id),
                        )
                      }
                    >
                      <ConsoleIcon name="close" size={13} />
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ModalDialog>
  );
};
