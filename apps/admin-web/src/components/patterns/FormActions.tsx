import * as React from "react";
import { Button } from "@docfabric/ui";
import { cn } from "@docfabric/ui/lib/utils";

export interface FormActionsProps {
  /** Live status text (saving/saved/clipboard feedback) announced via `role="status"`. */
  status?: React.ReactNode;
  dirty?: boolean;
  dirtyHint?: string;
  saving?: boolean;
  submitLabel?: string;
  cancelLabel?: string;
  submitDisabled?: boolean;
  cancelDisabled?: boolean;
  submitType?: "submit" | "button";
  onSubmit?: () => void;
  onCancel?: () => void;
  /** Hides write actions (e.g. read-only / viewer role) while keeping status output if present. */
  hideActions?: boolean;
  extraActions?: React.ReactNode;
  borderless?: boolean;
  className?: string;
}

/**
 * Form footer actions pattern built on `@docfabric/ui` `Button`.
 * Preserves accessible button labels during `loading` while blocking duplicate submissions.
 */
export const FormActions: React.FC<FormActionsProps> = ({
  status,
  dirty = false,
  dirtyHint,
  saving = false,
  submitLabel = "保存修改",
  cancelLabel = "取消修改",
  submitDisabled = false,
  cancelDisabled = false,
  submitType = "submit",
  onSubmit,
  onCancel,
  hideActions = false,
  extraActions,
  borderless = false,
  className,
}) => {
  const showStatus = Boolean(status || (dirty && dirtyHint));

  if (hideActions && !showStatus && !extraActions) {
    return null;
  }

  return (
    <div
      className={cn(
        "flex flex-col gap-3 sm:flex-row sm:items-center",
        showStatus ? "sm:justify-between" : "sm:justify-end",
        !borderless && "border-t border-border pt-4",
        className,
      )}
    >
      {showStatus && (
        <div className="min-h-5 text-xs text-muted-foreground">
          {status && <div role="status">{status}</div>}
          {!status && dirty && dirtyHint && (
            <div role="status" className="text-warning-surface-foreground">
              {dirtyHint}
            </div>
          )}
        </div>
      )}

      {!hideActions && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {extraActions}
          {onCancel && (
            <Button
              type="button"
              variant="outline"
              disabled={cancelDisabled || saving}
              onClick={onCancel}
            >
              {cancelLabel}
            </Button>
          )}
          <Button
            type={submitType}
            variant="default"
            loading={saving}
            disabled={submitDisabled}
            onClick={submitType === "button" ? onSubmit : undefined}
          >
            {submitLabel}
          </Button>
        </div>
      )}
    </div>
  );
};
