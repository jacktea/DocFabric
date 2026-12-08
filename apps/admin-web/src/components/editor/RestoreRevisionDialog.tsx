import React from "react";
import { Alert, AlertDescription, Button, ConsoleIcon } from "@docfabric/ui";
import { ModalDialog } from "../patterns/index.ts";

export interface RestoreRevisionDialogProps {
  open: boolean;
  revision: number | null;
  revisionTitle?: string | null;
  dirty?: boolean;
  busy?: boolean;
  error?: string;
  extraNote?: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}

/**
 * Shared confirmation dialog for restoring an immutable historical Revision
 * into the current mutable WorkingCopy draft across Document, FAQ, and Snippet.
 */
export const RestoreRevisionDialog: React.FC<RestoreRevisionDialogProps> = ({
  open,
  revision,
  revisionTitle,
  dirty = false,
  busy = false,
  error,
  extraNote,
  onConfirm,
  onClose,
}) => {
  if (!open || revision === null) return null;

  return (
    <ModalDialog
      label={`还原修订 #${revision} 为当前草稿`}
      title={`还原修订 #${revision} 为当前草稿`}
      layout="panel"
      size="md"
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            data-testid="restore-revision-cancel-btn"
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="default"
            disabled={busy}
            data-testid="restore-revision-confirm-btn"
            onClick={() => void onConfirm()}
          >
            <ConsoleIcon name="restore" size={14} />
            <span>{busy ? "正在还原…" : "确认还原为草稿"}</span>
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="restore-revision-dialog">
        <p className="text-[13px] leading-relaxed text-foreground">
          将修订 #{revision}
          {revisionTitle ? `（${revisionTitle}）` : ""}
          的内容恢复为当前可编辑草稿（WorkingCopy）。
        </p>

        {dirty && (
          <Alert variant="warning" role="status">
            <ConsoleIcon name="warning" size={16} />
            <AlertDescription className="text-xs leading-relaxed">
              当前草稿存在尚未保存的本地修改；确认还原后，本地未保存内容将被修订
              #{revision} 替换。
            </AlertDescription>
          </Alert>
        )}

        <Alert variant="info" role="status">
          <ConsoleIcon name="info" size={16} />
          <AlertDescription className="text-xs leading-relaxed">
            此操作只覆盖写入当前工作副本，不会创建新的修订（Revision），也不会改变当前批准指针或线上已激活发布版本。
            {extraNote ? ` ${extraNote}` : ""}
          </AlertDescription>
        </Alert>

        {error && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription className="text-xs leading-relaxed">
              {error}
            </AlertDescription>
          </Alert>
        )}
      </div>
    </ModalDialog>
  );
};
