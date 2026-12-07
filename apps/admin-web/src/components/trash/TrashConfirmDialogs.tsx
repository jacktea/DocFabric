import React, { useRef, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  ConsoleIcon,
  Input,
} from "@docfabric/ui";
import {
  ConfirmAction,
  FormField,
  HelpTip,
  ModalDialog,
} from "../patterns/index.ts";
import { useDialogFocus } from "../patterns/useDialogFocus.ts";

export interface PurgeConfirmDialogProps {
  open: boolean;
  itemName: string;
  itemTypeLabel: string;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  returnFocusTarget?: HTMLElement | null;
}

export const PurgeConfirmDialog: React.FC<PurgeConfirmDialogProps> = ({
  open,
  itemName,
  itemTypeLabel,
  busy = false,
  error,
  onConfirm,
  onCancel,
  returnFocusTarget,
}) => {
  return (
    <ConfirmAction
      open={open}
      ariaLabel={`彻底删除${itemTypeLabel}`}
      title={`彻底删除${itemTypeLabel}「${itemName}」？`}
      description="将永久清除该条目的草稿、全部历史修订与审校记录，无法恢复；已发布的线上站点与历史回滚不受影响。"
      details={
        error ? (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        ) : (
          <span>此操作不可逆，请确认不再需要恢复该内容。</span>
        )
      }
      confirmLabel={busy ? "正在彻底删除…" : "确认彻底删除"}
      confirming={busy}
      confirmVariant="destructive"
      onConfirm={onConfirm}
      onCancel={onCancel}
      onCloseAutoFocus={(event) => {
        if (returnFocusTarget?.isConnected) {
          event.preventDefault();
          returnFocusTarget.focus({ preventScroll: true });
        }
      }}
    />
  );
};

export interface EmptyTrashDialogProps {
  open: boolean;
  title: string;
  summaryText: string;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
  fallbackFocusElement?: HTMLElement | null;
}

const CONFIRM_PHRASE = "清空回收站";

export const EmptyTrashDialog: React.FC<EmptyTrashDialogProps> = ({
  open,
  title,
  summaryText,
  busy = false,
  error,
  onConfirm,
  onClose,
  fallbackFocusElement,
}) => {
  const [confirmInput, setConfirmInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useDialogFocus(inputRef);

  if (!open) return null;

  const matched = confirmInput.trim() === CONFIRM_PHRASE;

  return (
    <ModalDialog
      label={title}
      title={title}
      titleAction={
        <HelpTip
          label="查看彻底删除说明"
          side="bottom"
          content="将永久清除当前回收站内的所有可见且有编辑权限的条目（含历史修订与审校记录），不可恢复；已发布的线上站点与历史回滚不受影响。"
        />
      }
      layout="panel"
      size="md"
      fallbackFocusElement={fallbackFocusElement}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            loading={busy}
            disabled={!matched || busy}
            data-testid="empty-trash-confirm-btn"
            onClick={() => void onConfirm()}
          >
            {busy ? "正在清空…" : "确认清空回收站"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Alert variant="warning">
          <ConsoleIcon name="warning" size={16} />
          <AlertDescription className="text-xs leading-relaxed">
            待彻底清除范围：<strong>{summaryText}</strong>
            。无编辑权限的受限条目将被安全跳过，不会泄露其存在性。
          </AlertDescription>
        </Alert>

        {error && (
          <Alert variant="destructive" role="alert">
            <ConsoleIcon name="error" size={16} />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <FormField
          id="empty-trash-confirm-input"
          label={`请输入「${CONFIRM_PHRASE}」以确认不可逆清空`}
          required
        >
          <Input
            ref={inputRef}
            id="empty-trash-confirm-input"
            value={confirmInput}
            onChange={(e) => setConfirmInput(e.target.value)}
            placeholder={CONFIRM_PHRASE}
            disabled={busy}
            autoComplete="off"
            data-testid="empty-trash-phrase-input"
          />
        </FormField>
      </div>
    </ModalDialog>
  );
};
