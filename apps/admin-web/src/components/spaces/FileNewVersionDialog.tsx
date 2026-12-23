import React, { useId, useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Textarea,
} from "@docfabric/ui";
import { FormField, ModalDialog } from "../patterns/index.ts";
import { httpFileDocumentService } from "../../services/fileDocumentService.ts";
import type { CoreDocument } from "../../services/coreApiTypes.ts";
import type { DocumentFileSummary } from "../../types.ts";
import {
  DEFAULT_MAX_FILE_BYTES,
  MAX_FILE_VERSION_NOTE_LENGTH,
  fileExtensionOf,
  formatFileSize,
  isFileExtensionChanged,
  resolveFileIconName,
  validateFileVersionNote,
  validateUploadCandidate,
} from "./fileDocumentModel.ts";

export interface FileNewVersionDialogProps {
  open: boolean;
  documentId: string;
  currentFile: Pick<
    DocumentFileSummary,
    "currentVersion" | "originalFilename" | "extension"
  >;
  etag: string;
  maxBytes?: number;
  onClose: () => void;
  onUploaded: (document: CoreDocument, etag: string) => void;
}

export const FileNewVersionDialog: React.FC<FileNewVersionDialogProps> = ({
  open,
  documentId,
  currentFile,
  etag,
  maxBytes = DEFAULT_MAX_FILE_BYTES,
  onClose,
  onUploaded,
}) => {
  const inputId = useId();
  const noteId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmExtChange, setConfirmExtChange] = useState(false);
  const [uploading, setUploading] = useState(false);

  const resetState = () => {
    setSelectedFile(null);
    setFileError(null);
    setNote("");
    setNoteError(null);
    setSubmitError(null);
    setConfirmExtChange(false);
    setUploading(false);
  };

  const handleClose = () => {
    if (uploading) return;
    resetState();
    onClose();
  };

  const handlePickFile = (file: File | null) => {
    setSubmitError(null);
    setConfirmExtChange(false);
    if (!file) {
      setSelectedFile(null);
      setFileError(null);
      return;
    }
    const err = validateUploadCandidate(file, maxBytes);
    setSelectedFile(file);
    setFileError(err);
  };

  const extChanged = selectedFile
    ? isFileExtensionChanged(currentFile.extension, selectedFile.name)
    : false;
  const nextExt = selectedFile ? fileExtensionOf(selectedFile.name) : "";
  const noteCount = [...note.trim()].length;

  const performUpload = async () => {
    if (!selectedFile || uploading) return;
    setUploading(true);
    setSubmitError(null);
    try {
      const res = await httpFileDocumentService.uploadFileVersion(
        documentId,
        selectedFile,
        { note },
        etag,
      );
      resetState();
      onUploaded(res.document, res.etag);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "上传新版本失败，请稍后重试",
      );
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = () => {
    if (!selectedFile || fileError || uploading) return;
    const nErr = validateFileVersionNote(note);
    if (nErr) {
      setNoteError(nErr);
      return;
    }
    setNoteError(null);
    if (extChanged && !confirmExtChange) {
      setConfirmExtChange(true);
      return;
    }
    void performUpload();
  };

  if (!open) return null;

  return (
    <ModalDialog
      layout="panel"
      label={`上传新版本（当前 v${currentFile.currentVersion}）`}
      onClose={handleClose}
      title={`上传新版本（当前 v${currentFile.currentVersion}）`}
      description="上传后会追加生成新的不可变版本，不会覆盖历史记录，也不会自动触发审核。"
      footer={
        confirmExtChange ? (
          <div className="flex w-full items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={uploading}
              onClick={() => setConfirmExtChange(false)}
            >
              返回修改
            </Button>
            <Button
              type="button"
              data-testid="file-version-confirm-ext-change"
              disabled={uploading}
              onClick={() => void performUpload()}
            >
              <ConsoleIcon
                name={uploading ? "sync" : "check"}
                size={14}
                className={uploading ? "animate-spin" : undefined}
              />
              <span>{uploading ? "正在上传…" : "确认变更扩展名并上传"}</span>
            </Button>
          </div>
        ) : (
          <div className="flex w-full items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={uploading}
              onClick={handleClose}
            >
              取消
            </Button>
            <Button
              type="button"
              data-testid="file-version-submit-btn"
              disabled={!selectedFile || Boolean(fileError) || uploading}
              onClick={handleSubmit}
            >
              <ConsoleIcon
                name={uploading ? "sync" : "file_upload"}
                size={14}
                className={uploading ? "animate-spin" : undefined}
              />
              <span>{uploading ? "正在上传…" : "上传新版本"}</span>
            </Button>
          </div>
        )
      }
    >
      <div className="space-y-4">
        <div className="rounded-lg border border-dashed border-border bg-muted/20 p-4">
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            className="sr-only"
            disabled={uploading}
            onChange={(e) => {
              const f = e.target.files?.item(0) ?? null;
              handlePickFile(f);
            }}
          />
          {selectedFile ? (
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                  <ConsoleIcon name={resolveFileIconName(nextExt)} size={20} />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">
                    {selectedFile.name}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatFileSize(selectedFile.size)}
                    {nextExt ? ` · ${nextExt}` : " · 无扩展名"}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={uploading}
                onClick={() => inputRef.current?.click()}
              >
                重新选择
              </Button>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center gap-2 py-2 text-center">
              <ConsoleIcon
                name="file_upload"
                size={24}
                className="text-muted-foreground"
              />
              <p className="text-xs text-muted-foreground">
                选择要作为 v{currentFile.currentVersion + 1} 上传的文件（上限{" "}
                {formatFileSize(maxBytes)}）
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => inputRef.current?.click()}
              >
                选择文件
              </Button>
            </div>
          )}
        </div>

        {fileError && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={15} />
            <AlertDescription>{fileError}</AlertDescription>
          </Alert>
        )}

        {confirmExtChange && selectedFile && (
          <Alert data-testid="file-ext-change-warning">
            <ConsoleIcon name="warning" size={16} />
            <AlertDescription className="space-y-1">
              <p className="font-medium text-foreground">
                检测到文件扩展名发生变化
              </p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                上一版本扩展名为{" "}
                <strong className="font-semibold text-foreground">
                  {currentFile.extension || "（无）"}
                </strong>
                ，新文件扩展名为{" "}
                <strong className="font-semibold text-foreground">
                  {nextExt || "（无）"}
                </strong>
                。请确认没有误选其他格式的文件，确认后将生成不可变新版本 v
                {currentFile.currentVersion + 1}。
              </p>
            </AlertDescription>
          </Alert>
        )}

        <FormField
          id={noteId}
          label="版本说明（可选）"
          description={`简要记录本次更新要点（${noteCount}/${MAX_FILE_VERSION_NOTE_LENGTH} 字）`}
          error={noteError ?? undefined}
        >
          <Textarea
            id={noteId}
            rows={3}
            value={note}
            disabled={uploading || confirmExtChange}
            onChange={(e) => {
              setNote(e.target.value);
              if (noteError) setNoteError(null);
            }}
            placeholder="例如：补充第四章部署架构说明，修正图表数据…"
          />
        </FormField>

        {submitError && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={15} />
            <AlertDescription>{submitError}</AlertDescription>
          </Alert>
        )}
      </div>
    </ModalDialog>
  );
};
