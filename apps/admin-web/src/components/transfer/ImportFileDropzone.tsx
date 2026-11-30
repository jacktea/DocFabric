import React, { useId, useRef, useState } from "react";
import { Alert, AlertDescription, Button, ConsoleIcon } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";
import { formatTransferByteSize } from "./transferLabels.ts";

export interface ImportFileDropzoneProps {
  accept: string;
  hint: string;
  selectedFile: File | null;
  loading?: boolean;
  disabled?: boolean;
  error?: string | null;
  testIdPrefix?: string;
  onSelectFile: (file: File) => void;
  onCancelUpload?: () => void;
  onClearFile?: () => void;
}

/**
 * Shared accessible drag-and-drop / file picker surface for import Step 1.
 * Native `<input type="file">` is whitelisted in `check-ui-boundaries.mjs`.
 */
export const ImportFileDropzone: React.FC<ImportFileDropzoneProps> = ({
  accept,
  hint,
  selectedFile,
  loading = false,
  disabled = false,
  error = null,
  testIdPrefix = "import-upload",
  onSelectFile,
  onCancelUpload,
  onClearFile,
}) => {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = (fileList: FileList | null) => {
    const first = fileList?.[0];
    if (!first || disabled || loading) return;
    onSelectFile(first);
  };

  return (
    <div className="space-y-3">
      <div
        role="region"
        aria-label="选择或拖拽导入文件"
        data-testid={`${testIdPrefix}-dropzone`}
        onDragOver={(e) => {
          if (disabled || loading) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
        className={cn(
          "rounded-xl border-2 border-dashed px-4 py-7 text-center transition-colors",
          dragging
            ? "border-primary bg-accent/50"
            : "border-border bg-muted/25 hover:bg-muted/40",
          (disabled || loading) && "opacity-75",
        )}
      >
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          accept={accept}
          disabled={disabled || loading}
          data-testid={`${testIdPrefix}-input`}
          className="sr-only"
          aria-label="选择导入文件"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl bg-accent text-primary">
          <ConsoleIcon
            name={loading ? "sync" : "file_upload"}
            size={20}
            className={loading ? "animate-spin" : undefined}
          />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">
            {loading
              ? "正在上传并解析预检…"
              : "拖拽文件到此区域，或点击按钮选择本地文件"}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {hint}
          </p>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || loading}
            data-testid={`${testIdPrefix}-pick-btn`}
            onClick={() => inputRef.current?.click()}
          >
            <ConsoleIcon name="upload" size={14} />
            <span>{selectedFile ? "重新选择文件" : "选择文件"}</span>
          </Button>
          {loading && onCancelUpload && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid={`${testIdPrefix}-cancel-btn`}
              onClick={onCancelUpload}
            >
              <ConsoleIcon name="close" size={14} />
              <span>取消预检</span>
            </Button>
          )}
          {!loading && selectedFile && onClearFile && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              data-testid={`${testIdPrefix}-clear-btn`}
              onClick={onClearFile}
            >
              清除已选
            </Button>
          )}
        </div>
        {selectedFile && (
          <div
            data-testid={`${testIdPrefix}-selected-file`}
            className="mt-3 inline-flex max-w-full items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-foreground"
          >
            <ConsoleIcon name="article" size={14} className="text-primary" />
            <span className="truncate font-medium">{selectedFile.name}</span>
            <span className="shrink-0 font-mono text-muted-foreground">
              {formatTransferByteSize(selectedFile.size)}
            </span>
          </div>
        )}
      </div>

      {error && (
        <Alert
          variant="destructive"
          role="alert"
          data-testid={`${testIdPrefix}-error`}
        >
          <ConsoleIcon name="error" size={15} />
          <AlertDescription className="text-xs leading-relaxed break-words">
            {error}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
};
