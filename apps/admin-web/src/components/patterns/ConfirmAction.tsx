import * as React from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@docfabric/ui";

export interface ConfirmActionProps {
  /** Controlled open state (omit when using `trigger`). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Optional uncontrolled trigger button/element. */
  trigger?: React.ReactNode;
  title: React.ReactNode;
  /** Optional accessible label override for `AlertDialogContent`. */
  ariaLabel?: string;
  description: React.ReactNode;
  details?: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  confirmVariant?: "default" | "destructive";
  confirming?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
  /** Optional initial-focus observer for controlled dialogs. */
  onOpenAutoFocus?: (event: Event) => void;
  /** Optional close-auto-focus hook (e.g. moving focus to page heading after confirmed reload). */
  onCloseAutoFocus?: (event: Event) => void;
}

/**
 * Confirmation dialog pattern built on `@docfabric/ui` `AlertDialog`.
 * Focus lands on Cancel first by default so accidental Enter/dismiss never drops unsaved edits.
 */
export const ConfirmAction: React.FC<ConfirmActionProps> = ({
  open,
  onOpenChange,
  trigger,
  title,
  ariaLabel,
  description,
  details,
  confirmLabel,
  cancelLabel = "取消",
  confirmVariant = "destructive",
  confirming = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  onOpenAutoFocus,
  onCloseAutoFocus,
}) => {
  const handleConfirm = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (confirming || confirmDisabled) {
      event.preventDefault();
      return;
    }
    const result = onConfirm();
    if (result && typeof (result as Promise<unknown>).then === "function") {
      event.preventDefault();
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && confirming) return;
        if (!nextOpen) onCancel?.();
        onOpenChange?.(nextOpen);
      }}
    >
      {trigger && <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>}
      <AlertDialogContent
        {...(ariaLabel
          ? { "aria-label": ariaLabel, "aria-labelledby": undefined }
          : {})}
        onEscapeKeyDown={(event) => {
          if (confirming) event.preventDefault();
        }}
        onOpenAutoFocus={onOpenAutoFocus}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {details && (
          <div className="rounded-lg border border-border bg-muted/50 px-3 py-2.5 text-xs text-muted-foreground">
            {details}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={confirming} onClick={() => onCancel?.()}>
            {cancelLabel}
          </AlertDialogCancel>
          <AlertDialogAction
            variant={confirmVariant}
            disabled={confirming || confirmDisabled}
            onClick={handleConfirm}
          >
            {confirming ? "处理中…" : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
